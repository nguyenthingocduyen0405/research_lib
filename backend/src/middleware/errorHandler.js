import multer from 'multer';
import { AppError } from '../utils/errors.js';
import { env } from '../config/env.js';

export function errorHandler(err, _req, res, _next) {
  if (err instanceof multer.MulterError) {
    if (err.code === 'LIMIT_FILE_SIZE') {
      return res.status(413).json({
        code: 'FILE_TOO_LARGE',
        message: `File exceeds the maximum allowed size of ${Math.round(env.maxFileSizeBytes / (1024 * 1024))} MB.`,
      });
    }
    return res.status(400).json({
      code: 'VALIDATION',
      message: err.message,
    });
  }

  if (err instanceof AppError) {
    const body = {
      code: err.code,
      message: err.message,
    };
    if (err.details !== undefined) {
      body.details = err.details;
    }
    return res.status(err.status).json(body);
  }

  if (err?.type === 'entity.parse.failed') {
    return res.status(400).json({
      code: 'VALIDATION',
      message: 'Malformed JSON request body.',
    });
  }

  console.error('[api] Unhandled error:', err);
  return res.status(500).json({
    code: 'INTERNAL',
    message: 'An unexpected server error occurred.',
  });
}
