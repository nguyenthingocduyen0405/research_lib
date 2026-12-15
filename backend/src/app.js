import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import swaggerUi from 'swagger-ui-express';
import { env } from './config/env.js';
import { checkDbHealth } from './db/pool.js';
import { checkRedisHealth } from './services/queueService.js';
import { checkMinioHealth } from './services/storageService.js';
import { openApiSpec } from './docs/openapi.js';
import { errorHandler } from './middleware/errorHandler.js';
import { Errors } from './utils/errors.js';

import authRoutes from './routes/authRoutes.js';
import paperRoutes from './routes/paperRoutes.js';
import collectionRoutes from './routes/collectionRoutes.js';
import tagRoutes from './routes/tagRoutes.js';
import noteRoutes from './routes/noteRoutes.js';
import relationRoutes from './routes/relationRoutes.js';
import readingRoutes from './routes/readingRoutes.js';
import citationRoutes from './routes/citationRoutes.js';
import dashboardRoutes from './routes/dashboardRoutes.js';
import adminRoutes from './routes/adminRoutes.js';

export function createApp() {
  const app = express();

  app.set('trust proxy', 1);

  app.use(
    helmet({
      crossOriginResourcePolicy: { policy: 'cross-origin' },
      contentSecurityPolicy: false, // Swagger UI and inline PDF.js workers need flexible CSP
    })
  );

  app.use(
    cors({
      origin: env.corsOrigin === '*' ? true : env.corsOrigin.split(',').map((s) => s.trim()),
      credentials: true,
    })
  );

  app.use(express.json({ limit: '2mb' }));

  const limiter = rateLimit({
    windowMs: env.rateLimitWindowMs,
    max: env.nodeEnv === 'test' ? 10000 : env.rateLimitMax,
    standardHeaders: true,
    legacyHeaders: false,
    handler: (_req, res) => {
      res.status(429).json({
        code: 'RATE_LIMITED',
        message: 'Too many requests. Please try again shortly.',
      });
    },
  });
  app.use('/api', limiter);

  // OpenAPI 3.0 Documentation
  app.get('/api-docs.json', (_req, res) => res.json(openApiSpec));
  app.use('/api-docs', swaggerUi.serve, swaggerUi.setup(openApiSpec));

  // Health check endpoint
  app.get('/api/health', async (_req, res) => {
    const checks = { db: false, redis: false, minio: false };
    try {
      checks.db = await checkDbHealth();
    } catch {
      checks.db = false;
    }
    try {
      checks.redis = await checkRedisHealth();
    } catch {
      checks.redis = false;
    }
    try {
      checks.minio = await checkMinioHealth();
    } catch {
      checks.minio = false;
    }

    const ok = checks.db && checks.redis && checks.minio;
    res.status(ok ? 200 : 503).json({
      status: ok ? 'ok' : 'degraded',
      service: 'researchhub-api',
      checks,
      timestamp: new Date().toISOString(),
    });
  });

  app.use('/api/auth', authRoutes);
  app.use('/api/papers', paperRoutes);
  app.use('/api/collections', collectionRoutes);
  app.use('/api/tags', tagRoutes);
  app.use('/api/notes', noteRoutes);
  app.use('/api/relations', relationRoutes);
  app.use('/api/reading', readingRoutes);
  app.use('/api/citations', citationRoutes);
  app.use('/api/dashboard', dashboardRoutes);
  app.use('/api/admin', adminRoutes);

  app.use((_req, _res, next) => {
    next(Errors.notFound('API endpoint not found.'));
  });

  app.use(errorHandler);
  return app;
}
