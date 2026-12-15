import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import * as noteService from '../services/noteService.js';

const router = Router();
router.use(requireAuth);

router.patch('/:id', async (req, res, next) => {
  try {
    const note = await noteService.updateNote(req.user, req.params.id, req.body || {});
    res.json({ note });
  } catch (err) {
    next(err);
  }
});

router.delete('/:id', async (req, res, next) => {
  try {
    const result = await noteService.deleteNote(req.user, req.params.id);
    res.json(result);
  } catch (err) {
    next(err);
  }
});

export default router;
