import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import * as paperService from '../services/paperService.js';

const router = Router();
router.use(requireAuth);

router.post('/export', async (req, res, next) => {
  try {
    const result = await paperService.exportBulkCitations(req.user, req.body || {});
    res.json(result);
  } catch (err) {
    next(err);
  }
});

export default router;
