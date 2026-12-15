import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import * as dashboardService from '../services/dashboardService.js';

const router = Router();
router.use(requireAuth);

router.get('/', async (req, res, next) => {
  try {
    const result = await dashboardService.getDashboard(req.user);
    res.json(result);
  } catch (err) {
    next(err);
  }
});

export default router;
