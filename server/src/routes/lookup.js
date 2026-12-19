import { Router } from 'express';
import { z } from 'zod';
import { AWB_PATTERN, crmProduct } from '../config/constants.js';
import { lookupAwb, addCustomer } from '../services/lookup.js';
import { store } from '../services/store/index.js';
import { asyncHandler, HttpError } from '../middleware/errors.js';

const router = Router();

// GET /api/lookup/awb/:awb -> { awb, details|null, existingReports: [...] }
router.get('/awb/:awb', asyncHandler(async (req, res) => {
  const awb = String(req.params.awb).trim().toUpperCase();
  if (!AWB_PATTERN.test(awb)) throw new HttpError(400, 'Invalid AWB number: use 6–25 letters or digits');

  const [details, existing] = await Promise.all([
    lookupAwb(awb).catch((err) => {
      // A CRM outage must not block the agent: fall back to manual entry.
      console.error('AWB lookup failed:', err.message);
      return null;
    }),
    store.findReportsByAwb(awb),
  ]);

  res.json({
    awb,
    details,
    existingReports: existing.map((r) => ({ id: r.ReportID, productType: r.ProductType, status: r.HandlingStatus, createdAt: r.CreatedAt })),
  });
}));

// POST /api/lookup/customer -> adds a customer that isn't in the CRM yet and returns its details.
const customerSchema = z.object({
  awb: z.string().trim().toUpperCase().regex(AWB_PATTERN, 'Invalid AWB number: use 6–25 letters or digits'),
  customerName: z.string().trim().min(1, 'Customer name is required').max(100),
  customerPhone: z.string().trim().regex(/^\+?[0-9 -]{7,15}$/, 'Enter a valid phone number').or(z.literal('')).default(''),
  serialNumber: z.string().trim().max(100).default(''),
  productName: z.string().trim().min(1, 'Product is required').max(100),
});

router.post('/customer', asyncHandler(async (req, res) => {
  if (!['agent', 'admin'].includes(req.user.role)) throw new HttpError(403, 'Only agents and admins can add a customer');
  const input = customerSchema.parse(req.body);
  // The product must be one this app knows (the same list the report form uses).
  const product = crmProduct(input.productName);
  if (!product) throw new HttpError(400, `"${input.productName}" is not a known product`);
  input.productName = product;
  try {
    res.status(201).json({ awb: input.awb, details: await addCustomer(input) });
  } catch (err) {
    if (err.status === 409) {
      const existing = await store.findReportsByAwb(input.awb);
      return res.status(409).json({ error: err.message, existingReports: existing.length });
    }
    throw err;
  }
}));

export default router;
