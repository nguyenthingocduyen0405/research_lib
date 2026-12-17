import { Router } from 'express';
import multer from 'multer';
import { env } from '../config/env.js';
import { requireAuth } from '../middleware/auth.js';
import * as paperService from '../services/paperService.js';
import * as readingService from '../services/readingService.js';
import * as noteService from '../services/noteService.js';
import * as tagService from '../services/tagService.js';
import * as relationService from '../services/relationService.js';
import * as summaryService from '../services/summaryService.js';
import { Errors } from '../utils/errors.js';

const router = Router();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: env.maxFileSizeBytes,
    files: 10,
  },
});

router.use(requireAuth);

router.get('/', async (req, res, next) => {
  try {
    const result = await paperService.listPapers(req.user, req.query);
    res.json(result);
  } catch (err) {
    next(err);
  }
});

router.get('/trash', async (req, res, next) => {
  try {
    const result = await paperService.listTrash(req.user, req.query);
    res.json(result);
  } catch (err) {
    next(err);
  }
});

router.post('/', async (req, res, next) => {
  try {
    const paper = await paperService.createManualPaper(req.user, req.body || {});
    res.status(201).json({ paper });
  } catch (err) {
    next(err);
  }
});

router.post('/import', async (req, res, next) => {
  try {
    const paper = await paperService.importPaperByIdentifier(req.user, req.body || {});
    res.status(201).json({ paper });
  } catch (err) {
    next(err);
  }
});

router.post('/upload', upload.array('files', 10), async (req, res, next) => {
  try {
    const files = req.files || [];
    if (files.length === 0) {
      throw Errors.validation('Please upload at least one PDF file under field "files".');
    }

    if (files.length === 1) {
      const paper = await paperService.uploadPaperPdf(req.user, files[0], req.body || {});
      return res.status(201).json({ paper, items: [paper] });
    }

    const uploaded = [];
    const failed = [];
    for (const file of files) {
      try {
        const paper = await paperService.uploadPaperPdf(req.user, file, {
          collectionId: req.body?.collectionId,
        });
        uploaded.push(paper);
      } catch (err) {
        failed.push({
          filename: file.originalname,
          code: err.code || 'INTERNAL',
          message: err.message,
        });
      }
    }

    if (uploaded.length === 0 && failed.length > 0) {
      return res.status(409).json({
        code: failed[0].code,
        message: failed[0].message,
        details: { failed },
      });
    }

    return res.status(201).json({
      items: uploaded,
      failed,
    });
  } catch (err) {
    next(err);
  }
});

router.get('/:id', async (req, res, next) => {
  try {
    const paper = await paperService.getPaperById(req.user, req.params.id, {
      includeDeleted: req.query.includeDeleted === 'true',
    });
    res.json({ paper });
  } catch (err) {
    next(err);
  }
});

router.patch('/:id', async (req, res, next) => {
  try {
    const paper = await paperService.updatePaper(req.user, req.params.id, req.body || {});
    res.json({ paper });
  } catch (err) {
    next(err);
  }
});

router.post('/:id/favorite', async (req, res, next) => {
  try {
    const result = await paperService.toggleFavorite(req.user, req.params.id, req.body?.isFavorite);
    res.json(result);
  } catch (err) {
    next(err);
  }
});

router.post('/:id/versions', upload.single('file'), async (req, res, next) => {
  try {
    const paper = await paperService.uploadNewVersion(
      req.user,
      req.params.id,
      req.file,
      req.body?.changeNote
    );
    res.status(201).json({ paper });
  } catch (err) {
    next(err);
  }
});

router.post('/:id/retry', async (req, res, next) => {
  try {
    const paper = await paperService.retryPaperProcessing(req.user, req.params.id);
    res.json({ paper });
  } catch (err) {
    next(err);
  }
});

router.post('/:id/enrich', async (req, res, next) => {
  try {
    const result = await paperService.refreshPaperMetrics(req.user, req.params.id);
    res.json(result);
  } catch (err) {
    next(err);
  }
});

router.get('/:id/summary', async (req, res, next) => {
  try {
    const result = await summaryService.getPaperSummary(req.user, req.params.id, req.query.lang || 'ko');
    res.json(result);
  } catch (err) {
    next(err);
  }
});

router.post('/:id/summary', async (req, res, next) => {
  try {
    const result = await summaryService.generatePaperSummary(req.user, req.params.id, {
      language: req.body?.language || req.query.lang || 'ko',
      force: Boolean(req.body?.force),
      strict: Boolean(req.body?.strict),
    });
    res.json(result);
  } catch (err) {
    next(err);
  }
});

router.post('/:id/summary/stream', async (req, res, next) => {
  try {
    const { language } = await summaryService.assertCanStreamPaperSummary(
      req.user,
      req.params.id,
      req.body?.language || req.query.lang || 'ko'
    );

    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    if (typeof res.flushHeaders === 'function') res.flushHeaders();

    let closed = false;
    // SSE comment lines keep proxies from dropping a quiet stream and let the browser detect a dead one
    const heartbeat = setInterval(() => {
      if (!closed && !res.writableEnded) res.write(': ping\n\n');
    }, 5000);
    res.on('close', () => {
      closed = true;
      clearInterval(heartbeat);
    });

    const sendEvent = (event, data) => {
      if (closed || res.writableEnded) return;
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    try {
      const finalResult = await summaryService.generatePaperSummary(req.user, req.params.id, {
        language,
        force: Boolean(req.body?.force),
        strict: Boolean(req.body?.strict),
        stream: true,
        onPartial: (partial) => sendEvent('partial', partial),
      });
      sendEvent('done', finalResult);
    } catch (streamErr) {
      sendEvent('error', {
        code: streamErr.code || 'INTERNAL',
        message: streamErr.message || 'Summary stream failed.',
      });
    } finally {
      clearInterval(heartbeat);
      if (!closed && !res.writableEnded) res.end();
    }
  } catch (err) {
    next(err);
  }
});

router.get('/:id/pdf', async (req, res, next) => {
  try {
    const file = await paperService.getPaperPdfDownload(req.user, req.params.id, req.query.versionId);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${encodeURIComponent(file.filename)}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (file.contentLength) res.setHeader('Content-Length', String(file.contentLength));
    file.stream.pipe(res);
  } catch (err) {
    next(err);
  }
});

router.get('/:id/download', async (req, res, next) => {
  try {
    const file = await paperService.getPaperPdfDownload(req.user, req.params.id, req.query.versionId);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(file.filename)}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (file.contentLength) res.setHeader('Content-Length', String(file.contentLength));
    file.stream.pipe(res);
  } catch (err) {
    next(err);
  }
});

router.delete('/:id', async (req, res, next) => {
  try {
    const result = await paperService.softDeletePaper(req.user, req.params.id);
    res.json(result);
  } catch (err) {
    next(err);
  }
});

router.post('/:id/restore', async (req, res, next) => {
  try {
    const paper = await paperService.restorePaper(req.user, req.params.id);
    res.json({ paper });
  } catch (err) {
    next(err);
  }
});

router.delete('/:id/permanent', async (req, res, next) => {
  try {
    const result = await paperService.permanentDeletePaper(req.user, req.params.id);
    res.json(result);
  } catch (err) {
    next(err);
  }
});

router.put('/:id/reading', async (req, res, next) => {
  try {
    const reading = await readingService.updateReadingProgress(req.user, req.params.id, req.body || {});
    res.json({ reading });
  } catch (err) {
    next(err);
  }
});

router.get('/:id/notes', async (req, res, next) => {
  try {
    const result = await noteService.listNotes(req.user, req.params.id);
    res.json(result);
  } catch (err) {
    next(err);
  }
});

router.post('/:id/notes', async (req, res, next) => {
  try {
    const note = await noteService.createNote(req.user, req.params.id, req.body || {});
    res.status(201).json({ note });
  } catch (err) {
    next(err);
  }
});

router.post('/:id/tags', async (req, res, next) => {
  try {
    const result = await tagService.attachTagToPaper(req.user, req.params.id, req.body || {});
    res.status(201).json(result);
  } catch (err) {
    next(err);
  }
});

router.delete('/:id/tags/:tagId', async (req, res, next) => {
  try {
    const result = await tagService.detachTagFromPaper(req.user, req.params.id, req.params.tagId);
    res.json(result);
  } catch (err) {
    next(err);
  }
});

router.get('/:id/relations', async (req, res, next) => {
  try {
    const result = await relationService.listRelations(req.user, req.params.id);
    res.json(result);
  } catch (err) {
    next(err);
  }
});

router.post('/:id/relations', async (req, res, next) => {
  try {
    const relation = await relationService.createRelation(req.user, req.params.id, req.body || {});
    res.status(201).json({ relation });
  } catch (err) {
    next(err);
  }
});

router.get('/:id/citation', async (req, res, next) => {
  try {
    const citation = await paperService.exportCitation(req.user, req.params.id, req.query.format);
    res.json(citation);
  } catch (err) {
    next(err);
  }
});

export default router;
