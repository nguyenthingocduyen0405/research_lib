import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import * as relationService from '../services/relationService.js';

const router = Router();
router.use(requireAuth);

router.delete('/:id', async (req, res, next) => {
  try {
    const result = await relationService.deleteRelation(req.user, req.params.id);
    res.json(result);
  } catch (err) {
    next(err);
  }
});

export default router;
