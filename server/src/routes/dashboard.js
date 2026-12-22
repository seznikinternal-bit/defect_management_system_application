import { Router } from 'express';
import { store } from '../services/store/index.js';
import { listPeople } from '../services/accounts/index.js';
import { z } from 'zod';
import { PRODUCT_TYPES, PRODUCT_MODELS, STATUSES, matchModel, missingSteps, isReportAgent } from '../config/constants.js';
import { asyncHandler } from '../middleware/errors.js';
import { requireRole } from '../middleware/auth.js';
import { dayKey, todayKey } from '../utils/dates.js';
import { computeAgreement } from '../services/agreement.js';

const router = Router();

// The WarehouseChecks tab may not exist yet on an older Sheet: then there are no checks.
const listChecks = () => store.listWarehouseChecks().catch((err) => {
  console.error('Reading WarehouseChecks failed:', err.message);
  return [];
});

function summarize(rows, today) {
  const byStatus = Object.fromEntries(STATUSES.map((s) => [s, 0]));
  let todayCount = 0;
  let issues = 0;
  for (const r of rows) {
    if (byStatus[r.HandlingStatus] !== undefined) byStatus[r.HandlingStatus] += 1;
    if (dayKey(r.CreatedAt) === today) todayCount += 1;
    if (r.IssueFound === 'Yes') issues += 1;
  }
  return { total: rows.length, today: todayCount, issuesFound: issues, byStatus };
}

// GET /api/dashboard/summary -> overall + per-product counts
router.get('/summary', asyncHandler(async (req, res) => {
  let rows = await store.listReports();
  // Agents see only their own numbers (assigned to them, or created by them while unassigned); admins see all.
  if (req.user.role === 'agent') rows = rows.filter((r) => isReportAgent(r, req.user.id));
  const today = todayKey();
  const withCategories = (list) => {
    const categories = {};
    for (const r of list) {
      if (r.IssueFound === 'Yes' && r.IssueCategory) categories[r.IssueCategory] = (categories[r.IssueCategory] || 0) + 1;
    }
    return { ...summarize(list, today), categories };
  };
  const byProduct = {};
  for (const key of Object.keys(PRODUCT_TYPES)) {
    const productRows = rows.filter((r) => r.ProductType === key);
    // Same numbers per model (e.g. CVC – Mustangg / CVC – Stark), for the dashboard dropdown.
    const models = Object.fromEntries(
      PRODUCT_MODELS[key].map((m) => [m, withCategories(productRows.filter((r) => matchModel(key, r.ProductName) === m))])
    );
    byProduct[key] = { ...withCategories(productRows), models };
  }
  // Warehouse agreement: admins only (agents never get it).
  let agreement;
  if (req.user.role === 'admin') {
    const [checks, history, users] = await Promise.all([listChecks(), store.listStatusHistory(), listPeople()]);
    const agentIds = new Set(users.filter((u) => u.role === 'agent').map((u) => u.id));
    agreement = computeAgreement({ reports: rows, checks, history, isAgent: (id) => agentIds.has(id) }).overall;
  }
  res.json({ overall: summarize(rows, today), byProduct, ...(agreement && { agreement }) });
}));

// GET /api/dashboard/agents?from=YYYY-MM-DD&to=YYYY-MM-DD  (admins only) — Step 11
// Reports count in the period by the day they were assigned. Completed = fully documented
// (status handled + issue report + video); everything else is Pending, with what is missing.
const dayParam = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional();
router.get('/agents', requireRole('admin'), asyncHandler(async (req, res) => {
  const { from, to } = z.object({ from: dayParam, to: dayParam }).parse(req.query);
  const inRange = (stamp) => {
    const d = dayKey(stamp);
    return d && (!from || d >= from) && (!to || d <= to);
  };
  const today = todayKey();
  const [reports, users, prints, checks, history] = await Promise.all([
    store.listReports(), listPeople(), store.listLabelPrints(), listChecks(), store.listStatusHistory(),
  ]);
  const agentIds = new Set(users.filter((u) => u.role === 'agent').map((u) => u.id));
  const agreement = computeAgreement({ reports, checks, history, isAgent: (id) => agentIds.has(id), from, to });

  const agents = new Map();
  const blank = (id, name, active = true) => ({
    id, name, active,
    totalAssigned: 0, todayAssigned: 0, completed: 0, pending: 0,
    attended: 0, unattended: 0, sentToWarehouse: 0,
    videosUploaded: 0, labelsPrinted: 0, completionRate: 0, pendingReports: [],
  });
  for (const u of users) if (u.role === 'agent' && u.status !== 'pending' && u.status !== 'rejected') agents.set(u.id, blank(u.id, u.name, u.status === 'active'));

  let unassigned = 0;
  for (const r of reports) {
    const assignedDay = r.AssignedAt || r.CreatedAt;
    if (!r.AssignedAgent) {
      if (inRange(r.CreatedAt)) unassigned += 1;
      continue;
    }
    if (!agents.has(r.AssignedAgent)) agents.set(r.AssignedAgent, blank(r.AssignedAgent, r.AssignedAgent, false));
    const a = agents.get(r.AssignedAgent);
    if (dayKey(assignedDay) === today) a.todayAssigned += 1;
    if (!inRange(assignedDay)) continue;

    a.totalAssigned += 1;
    if (r.HandlingStatus === 'Attended') a.attended += 1;
    else if (r.HandlingStatus === 'Sent to Warehouse') a.sentToWarehouse += 1;
    else a.unattended += 1;
    if (r.VideoURL) a.videosUploaded += 1;

    const missing = missingSteps(r);
    if (missing.length === 0) a.completed += 1;
    else {
      a.pending += 1;
      a.pendingReports.push({ id: r.ReportID, awb: r.AWB, customer: r.CustomerName, productType: r.ProductType, status: r.HandlingStatus, assignedAt: assignedDay, missing });
    }
  }
  for (const p of prints) {
    if (agents.has(p.PrintedBy) && inRange(p.PrintedAt)) agents.get(p.PrintedBy).labelsPrinted += 1;
  }
  // Warehouse agreement per agent (an agent can have checks in the period without new reports).
  for (const id of agreement.byAgent.keys()) if (!agents.has(id)) agents.set(id, blank(id, id, false));

  const list = [...agents.values()]
    .map((a) => {
      const g = agreement.byAgent.get(a.id);
      return { ...a, agreed: g?.agreed || 0, checked: g?.checked || 0, waitingCheck: g?.waiting || 0, agreementRate: g?.rate ?? null };
    })
    .filter((a) => a.active || a.totalAssigned > 0 || a.checked > 0 || a.waitingCheck > 0)
    .map((a) => ({
      ...a,
      completionRate: a.totalAssigned ? Math.round((a.completed / a.totalAssigned) * 100) : 0,
      pendingReports: a.pendingReports.sort((x, y) => x.assignedAt.localeCompare(y.assignedAt)),
    }))
    .sort((x, y) => y.totalAssigned - x.totalAssigned || x.name.localeCompare(y.name));

  const sum = (k) => list.reduce((n, a) => n + a[k], 0);
  const totals = Object.fromEntries(
    ['totalAssigned', 'todayAssigned', 'completed', 'pending', 'attended', 'unattended', 'sentToWarehouse', 'videosUploaded', 'labelsPrinted'].map((k) => [k, sum(k)])
  );
  res.json({ from: from || null, to: to || null, today, totals: { ...totals, unassigned }, agreement: agreement.overall, agents: list });
}));

export default router;
