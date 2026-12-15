import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import * as readingService from '../services/readingService.js';

const router = Router();
router.use(requireAuth);

router.get('/history', async (req, res, next) => {
  try {
    const result = await readingService.getReadingHistory(req.user, req.query);
    res.json(result);
  } catch (err) {
    next(err);
  }
});

export default router;
