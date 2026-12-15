import { createApp } from './app.js';
import { env } from './config/env.js';
import { ensureBucket } from './services/storageService.js';
import { pool } from './db/pool.js';
import { closeQueueResources } from './services/queueService.js';

const app = createApp();

async function start() {
  try {
    await ensureBucket();
  } catch (err) {
    console.warn('[api] Warning: could not verify MinIO bucket on startup:', err.message);
  }

  const server = app.listen(env.port, '0.0.0.0', () => {
    console.log(`[api] ResearchHub API listening on http://0.0.0.0:${env.port}`);
    console.log(`[api] Swagger UI available at http://127.0.0.1:${env.port}/api-docs`);
  });

  const shutdown = async () => {
    console.log('[api] Shutting down gracefully...');
    server.close(async () => {
      await closeQueueResources().catch(() => {});
      await pool.end().catch(() => {});
      process.exit(0);
    });
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

start();
