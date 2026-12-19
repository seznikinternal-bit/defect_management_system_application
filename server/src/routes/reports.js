import { Router } from 'express';
import { z } from 'zod';
import { store } from '../services/store/index.js';
import { accounts } from '../services/accounts/index.js';
import { PRODUCT_TYPES, STATUSES, DEFAULT_STATUS, COMPLETED_STATUSES, ISSUE_CATEGORIES, AWB_PATTERN, LABEL_SIZES, WAREHOUSE_STATUS, warehouseBlockers, PRODUCT_MODELS, matchModel, sectionOf } from '../config/constants.js';
import { asyncHandler, HttpError } from '../middleware/errors.js';
import { requireRole } from '../middleware/auth.js';
import { newId, nowStamp } from '../utils/ids.js';
import { config } from '../config/env.js';
import * as crm from '../services/zoho/crm.js';
import { dayKey, todayKey } from '../utils/dates.js';

const router = Router();

const productTypeSchema = z.enum(Object.keys(PRODUCT_TYPES));

const createSchema = z.object({
  productType: productTypeSchema,
  awb: z.string().trim().toUpperCase().regex(AWB_PATTERN, 'Invalid AWB number: use 6–25 letters or digits'),
  customerName: z.string().trim().min(1, 'Customer name is required').max(100),
  customerPhone: z.string().trim().regex(/^\+?[0-9 -]{7,15}$/, 'Enter a valid phone number').or(z.literal('')),
  productName: z.string().trim().min(1, 'Product name is required').max(100),
  serialNumber: z.string().trim().max(100).optional().default(''),
  detailsSource: z.enum(['crm', 'manual']).default('manual'),
  allowDuplicate: z.boolean().optional().default(false),
});

const statusSchema = z.object({
  status: z.enum(STATUSES),
  notes: z.string().trim().max(500).optional().default(''),
});

const issueSchema = z
  .object({
    issueFound: z.enum(['Yes', 'No'], { errorMap: () => ({ message: 'Choose Yes or No' }) }),
    issueCategory: z.string().trim().optional().default(''),
    issueDescription: z.string().trim().max(2000).optional().default(''),
  })
  .superRefine((v, ctx) => {
    if (v.issueFound !== 'Yes') return;
    if (!v.issueCategory) ctx.addIssue({ code: 'custom', path: ['issueCategory'], message: 'Select an issue category' });
    if (v.issueDescription.length < 5) ctx.addIssue({ code: 'custom', path: ['issueDescription'], message: 'Describe the issue (at least 5 characters)' });
  });

async function getOr404(id) {
  const report = await store.getReport(id);
  if (!report) throw new HttpError(404, 'Report not found');
  return report;
}

// GET /api/reports?productType=printer&status=Attended&mine=1&agent=<id|unassigned>
//   &today=1 (created today) &model=<product model> &issue=yes &category=<issue category>
router.get('/', asyncHandler(async (req, res) => {
  const { productType, status, mine, agent, today, model, issue, category } = req.query;
  let rows = await store.listReports();
  if (productType) rows = rows.filter((r) => r.ProductType === productType);
  if (status) rows = rows.filter((r) => r.HandlingStatus === status);
  if (today === '1') rows = rows.filter((r) => dayKey(r.CreatedAt) === todayKey());
  if (model) rows = rows.filter((r) => Object.keys(PRODUCT_MODELS).some((t) => matchModel(t, r.ProductName) === model));
  if (issue === 'yes') rows = rows.filter((r) => r.IssueFound === 'Yes');
  if (category) rows = rows.filter((r) => r.IssueFound === 'Yes' && r.IssueCategory === category);
  // Agents only ever see their own reports (assigned to them or created by them); admins
  // (and warehouse) see everyone's. Enforced here, so it holds whatever the page asks for.
  if (mine === '1' || req.user.role === 'agent') rows = rows.filter((r) => r.AssignedAgent === req.user.id || r.CreatedBy === req.user.id);
  if (agent === 'unassigned') rows = rows.filter((r) => !r.AssignedAgent);
  else if (agent) rows = rows.filter((r) => r.AssignedAgent === agent);
  rows = [...rows].sort((a, b) => b.CreatedAt.localeCompare(a.CreatedAt));
  res.json(rows);
}));

router.get('/:id', asyncHandler(async (req, res) => {
  const report = await getOr404(req.params.id);
  const [history, assignments, labelPrints, warehouseCheck] = await Promise.all([
    store.listStatusHistory(report.ReportID),
    store.listAssignments(report.ReportID),
    store.listLabelPrints(report.ReportID),
    store.getWarehouseCheck(report.ReportID).catch((err) => {
      // The WarehouseChecks tab is newer than the others; until `npm run sheet:init`
      // creates it, reports must still open.
      console.error('Reading WarehouseChecks failed:', err.message);
      return null;
    }),
  ]);
  res.json({
    report,
    history: history.sort((a, b) => a.ChangedAt.localeCompare(b.ChangedAt)),
    assignments: assignments.sort((a, b) => a.AssignedAt.localeCompare(b.AssignedAt)),
    labelPrints: labelPrints.sort((a, b) => b.PrintedAt.localeCompare(a.PrintedAt)),
    warehouseCheck,
  });
}));

// Creating and changing reports is agent/admin work; warehouse staff only read them
// (their verdict goes through /api/warehouse).
const staffOnly = requireRole('admin', 'agent');

// POST /api/reports/:id/labels { size: '50x50' | '50x30' } — Step 9: records who printed a label.
// The browser can't confirm the paper actually came out, so this logs the Print click.
router.post('/:id/labels', staffOnly, asyncHandler(async (req, res) => {
  const { size } = z.object({ size: z.enum(LABEL_SIZES) }).parse(req.body);
  const report = await getOr404(req.params.id);
  const now = nowStamp();
  await store.addLabelPrint({ ReportID: report.ReportID, AWB: report.AWB, LabelSize: size, PrintedBy: req.user.id, PrintedAt: now });
  const updated = await store.updateReport(report.ReportID, {
    LastLabelPrintedBy: req.user.id,
    LastLabelPrintedAt: now,
    LabelPrintCount: String((Number(report.LabelPrintCount) || 0) + 1),
    UpdatedAt: now,
  });
  res.json(updated);
}));

// PATCH /api/reports/:id/assign { agentId }  (admin only) — Step 7
router.patch('/:id/assign', requireRole('admin'), asyncHandler(async (req, res) => {
  const { agentId } = z.object({ agentId: z.string().trim().min(1, 'Select an agent') }).parse(req.body);
  const report = await getOr404(req.params.id);
  const agent = await accounts.get(agentId);
  if (!agent || agent.role !== 'agent' || agent.status !== 'active') throw new HttpError(400, 'Select an active agent');
  if (report.AssignedAgent === agentId) return res.json(report);

  const now = nowStamp();
  const updated = await store.updateReport(report.ReportID, {
    AssignedAgent: agentId,
    AssignedAgentName: agent.name,
    AssignedAt: now,
    AssignedBy: req.user.id,
    UpdatedAt: now,
  });
  await store.addAssignment({ ReportID: report.ReportID, AgentID: agentId, AssignedBy: req.user.id, AssignedAt: now });
  res.json(updated);
}));

router.post('/', staffOnly, asyncHandler(async (req, res) => {
  const input = createSchema.parse(req.body);

  // Each section only takes its own products (e.g. Printers: DEV Printer).
  const model = matchModel(input.productType, input.productName);
  if (!model) {
    const section = PRODUCT_TYPES[input.productType].label;
    const other = sectionOf(input.productName);
    throw new HttpError(400, other
      ? `"${input.productName}" is a ${PRODUCT_TYPES[other].label} product. You can't create it under ${section}; use ${PRODUCT_TYPES[other].label} instead.`
      : `"${input.productName}" is not a ${section} product. Under ${section} you can only create reports for: ${PRODUCT_MODELS[input.productType].join(', ')}.`);
  }
  // The full product name is kept (e.g. "CVC – Mustangg Motor"); the family is worked out from it.

  if (!input.allowDuplicate) {
    const open = (await store.findReportsByAwb(input.awb)).filter((r) => !COMPLETED_STATUSES.includes(r.HandlingStatus));
    if (open.length) {
      return res.status(409).json({ error: 'An open report already exists for this AWB', existingReportId: open[0].ReportID });
    }
  }

  const now = nowStamp();
  const report = await store.createReport({
    ReportID: newId('R'),
    CreatedAt: now,
    CreatedBy: req.user.id,
    ProductType: input.productType,
    AWB: input.awb,
    CustomerName: input.customerName,
    CustomerPhone: input.customerPhone,
    ProductName: input.productName,
    SerialNumber: input.serialNumber,
    DetailsSource: input.detailsSource,
    HandlingStatus: DEFAULT_STATUS,
    // ASSUMPTION: the agent who creates a report owns it until an admin reassigns it (Step 7).
    AssignedAgent: req.user.role === 'agent' ? req.user.id : '',
    AssignedAgentName: req.user.role === 'agent' ? req.user.name : '',
    AssignedAt: req.user.role === 'agent' ? now : '',
    AssignedBy: req.user.role === 'agent' ? 'self' : '',
    LabelPrintCount: '0',
    UpdatedAt: now,
  });
  await store.addStatusHistory({
    ReportID: report.ReportID, AWB: report.AWB, FromStatus: '', ToStatus: DEFAULT_STATUS,
    ChangedBy: req.user.id, ChangedAt: now, Notes: 'Report created',
  });
  if (report.AssignedAgent) {
    await store.addAssignment({ ReportID: report.ReportID, AgentID: report.AssignedAgent, AssignedBy: 'self', AssignedAt: now });
  }
  // A serial number typed by the agent goes to the CRM too, when the CRM doesn't have one yet.
  // A CRM problem must not block the report, so it is only logged.
  if (input.serialNumber && config.lookupSource === 'zoho') {
    crm.saveSerialNumber(input.awb, input.serialNumber)
      .catch((err) => console.error(`Could not save the serial number to CRM (AWB ${input.awb}): ${err.message}`));
  }
  res.status(201).json(report);
}));

router.patch('/:id/status', staffOnly, asyncHandler(async (req, res) => {
  const { status, notes } = statusSchema.parse(req.body);
  const report = await getOr404(req.params.id);
  if (report.HandlingStatus === status) return res.json(report);
  if (status === WAREHOUSE_STATUS) {
    const blockers = warehouseBlockers(report);
    if (blockers.length) {
      throw new HttpError(400, `Before sending to warehouse, save: ${blockers.join(' and ')}`);
    }
  }

  const now = nowStamp();
  const updated = await store.updateReport(report.ReportID, {
    HandlingStatus: status,
    CompletedAt: COMPLETED_STATUSES.includes(status) ? now : '',
    UpdatedAt: now,
  });
  await store.addStatusHistory({
    ReportID: report.ReportID, AWB: report.AWB, FromStatus: report.HandlingStatus, ToStatus: status,
    ChangedBy: req.user.id, ChangedAt: now, Notes: notes,
  });
  res.json(updated);
}));

router.put('/:id/issue', staffOnly, asyncHandler(async (req, res) => {
  const input = issueSchema.parse(req.body);
  const report = await getOr404(req.params.id);
  const allowed = ISSUE_CATEGORIES[report.ProductType] || [];
  if (input.issueFound === 'Yes' && !allowed.includes(input.issueCategory)) {
    throw new HttpError(400, 'Unknown issue category for this product');
  }
  const updated = await store.updateReport(report.ReportID, {
    IssueFound: input.issueFound,
    IssueCategory: input.issueFound === 'Yes' ? input.issueCategory : '',
    IssueDescription: input.issueDescription,
    UpdatedAt: nowStamp(),
  });
  // Also store it in the CRM. "Issue handled by" is the agent from Agent assignment (or the
  // person saving, if nobody is assigned). A CRM problem must not block the save: it is logged.
  if (config.lookupSource === 'zoho') {
    (async () => {
      const assigned = report.AssignedAgent ? await accounts.get(report.AssignedAgent) : null;
      await crm.saveIssueDetails(report.AWB, {
        issueFound: input.issueFound,
        issueCategory: input.issueCategory,
        issueDescription: input.issueDescription,
        agentName: assigned?.name || req.user.name,
      });
    })().catch((err) => console.error(`Could not save the issue details to CRM (AWB ${report.AWB}): ${err.message}`));
  }
  res.json(updated);
}));

export default router;
