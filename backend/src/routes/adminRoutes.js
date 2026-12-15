import { Router } from 'express';
import { requireAuth, requireAdmin } from '../middleware/auth.js';
import * as adminService from '../services/adminService.js';

const router = Router();
router.use(requireAuth, requireAdmin);

router.get('/overview', async (_req, res, next) => {
  try {
    const overview = await adminService.getAdminOverview();
    res.json(overview);
  } catch (err) {
    next(err);
  }
});

router.get('/audit-logs', async (req, res, next) => {
  try {
    const logs = await adminService.listAuditLogs(req.query);
    res.json(logs);
  } catch (err) {
    next(err);
  }
});

router.post('/reconcile', async (req, res, next) => {
  try {
    const report = await adminService.runAdminReconcile(req.user, req.body?.staleMinutes);
    res.json({ report });
  } catch (err) {
    next(err);
  }
});

export default router;
