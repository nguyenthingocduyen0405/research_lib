import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import * as tagService from '../services/tagService.js';

const router = Router();
router.use(requireAuth);

router.get('/', async (req, res, next) => {
  try {
    const result = await tagService.listTags(req.user);
    res.json(result);
  } catch (err) {
    next(err);
  }
});

router.post('/', async (req, res, next) => {
  try {
    const tag = await tagService.createTag(req.user, req.body || {});
    res.status(201).json({ tag });
  } catch (err) {
    next(err);
  }
});

router.patch('/:id', async (req, res, next) => {
  try {
    const tag = await tagService.updateTag(req.user, req.params.id, req.body || {});
    res.json({ tag });
  } catch (err) {
    next(err);
  }
});

router.delete('/:id', async (req, res, next) => {
  try {
    const result = await tagService.deleteTag(req.user, req.params.id);
    res.json(result);
  } catch (err) {
    next(err);
  }
});

export default router;
