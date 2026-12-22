import express from 'express';
import cors from 'cors';
import { config } from './config/env.js';
import { requireAuth, requireRole } from './middleware/auth.js';
import { errorHandler } from './middleware/errors.js';
import authRoutes from './routes/auth.js';
import metaRoutes from './routes/meta.js';
import lookupRoutes from './routes/lookup.js';
import reportRoutes from './routes/reports.js';
import dashboardRoutes from './routes/dashboard.js';
import videoRoutes from './routes/videos.js';
import adminRoutes from './routes/admin.js';
import warehouseRoutes from './routes/warehouse.js';
import userRoutes from './routes/users.js';
import targetRoutes from './routes/targets.js';
import ocrRoutes from './routes/ocr.js';

export function createApp() {
  const app = express();
  app.use(cors({ origin: config.clientOrigin }));
  // Before the general body parser: label photos need a bigger limit than other requests.
  app.use('/api/ocr', requireAuth, ocrRoutes);
  app.use(express.json({ limit: '1mb' }));

  app.get('/api/health', (req, res) => res.json({ ok: true, dataSource: config.dataSource, lookupSource: config.lookupSource }));
  app.use('/api/auth', authRoutes);
  app.use('/api/meta', requireAuth, metaRoutes);
  app.use('/api/lookup', requireAuth, lookupRoutes);
  app.use('/api/reports', requireAuth, videoRoutes);
  app.use('/api/reports', requireAuth, reportRoutes);
  app.use('/api/dashboard', requireAuth, dashboardRoutes);
  app.use('/api/admin', requireAuth, requireRole('admin'), adminRoutes);
  app.use('/api/warehouse', requireAuth, requireRole('warehouse', 'admin'), warehouseRoutes);
  app.use('/api/users', requireAuth, requireRole('admin'), userRoutes);
  app.use('/api/targets', requireAuth, targetRoutes);

  app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));
  app.use(errorHandler);
  return app;
}
