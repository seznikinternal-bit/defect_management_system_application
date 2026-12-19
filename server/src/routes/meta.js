import { Router } from 'express';
import { PRODUCT_TYPES, PRODUCT_MODELS, PRODUCT_FAMILIES, CRM_PRODUCTS, STATUSES, ISSUE_CATEGORIES, AWB_PATTERN } from '../config/constants.js';
import { listPeople } from '../services/accounts/index.js';
import { asyncHandler } from '../middleware/errors.js';

const router = Router();

router.get('/config', (req, res) => {
  res.json({
    productTypes: Object.values(PRODUCT_TYPES),
    statuses: STATUSES,
    issueCategories: ISSUE_CATEGORIES,
    productModels: PRODUCT_MODELS,
    productFamilies: PRODUCT_FAMILIES,
    crmProducts: CRM_PRODUCTS,
    awbPattern: AWB_PATTERN.source,
    // 'blob' on Vercel (uploads go through Vercel Blob), 'direct' on a normal server.
    videoUpload: process.env.BLOB_READ_WRITE_TOKEN ? 'blob' : 'direct',
    blobAccess: process.env.BLOB_ACCESS || 'private',
  });
});

// Agents list (for showing names next to IDs). No password hashes leave the server.
router.get('/agents', asyncHandler(async (req, res) => {
  // Sign-ups that were never approved have no reports, so they're left out.
  const users = (await listPeople()).filter((u) => u.status !== 'pending' && u.status !== 'rejected');
  res.json(users.map((u) => ({ id: u.id, name: u.name, role: u.role, active: u.status === 'active' })));
}));

export default router;
