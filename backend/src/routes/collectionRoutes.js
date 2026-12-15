import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import * as collectionService from '../services/collectionService.js';

const router = Router();
router.use(requireAuth);

router.get('/', async (req, res, next) => {
  try {
    const result = await collectionService.listCollections(req.user);
    res.json(result);
  } catch (err) {
    next(err);
  }
});

router.post('/', async (req, res, next) => {
  try {
    const collection = await collectionService.createCollection(req.user, req.body || {});
    res.status(201).json({ collection });
  } catch (err) {
    next(err);
  }
});

router.patch('/:id', async (req, res, next) => {
  try {
    const collection = await collectionService.updateCollection(req.user, req.params.id, req.body || {});
    res.json({ collection });
  } catch (err) {
    next(err);
  }
});

router.delete('/:id', async (req, res, next) => {
  try {
    const result = await collectionService.deleteCollection(req.user, req.params.id);
    res.json(result);
  } catch (err) {
    next(err);
  }
});

router.post('/:id/papers', async (req, res, next) => {
  try {
    const result = await collectionService.addPaperToCollection(
      req.user,
      req.params.id,
      req.body?.paperId
    );
    res.status(201).json(result);
  } catch (err) {
    next(err);
  }
});

router.delete('/:id/papers/:paperId', async (req, res, next) => {
  try {
    const result = await collectionService.removePaperFromCollection(
      req.user,
      req.params.id,
      req.params.paperId
    );
    res.json(result);
  } catch (err) {
    next(err);
  }
});

export default router;
