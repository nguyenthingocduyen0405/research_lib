import { Worker } from 'bullmq';
import { PAPER_QUEUE_NAME, createRedisConnection } from './services/queueService.js';
import {
  processPaperVersionJob,
  reconcileStorageAndJobs,
  relayPendingOutboxJobs,
} from './services/workerService.js';
import { ensureBucket } from './services/storageService.js';
import { pool } from './db/pool.js';

export function startPaperWorker({ concurrency = 3 } = {}) {
  const connection = createRedisConnection();
  const worker = new Worker(
    PAPER_QUEUE_NAME,
    async (job) => {
      return processPaperVersionJob(job.data);
    },
    {
      connection,
      concurrency,
      lockDuration: 60000,
      stalledInterval: 30000,
    }
  );

  worker.on('completed', (job, result) => {
    console.log(`[worker] Job ${job.id} completed:`, JSON.stringify(result));
  });

  worker.on('failed', (job, err) => {
    console.error(`[worker] Job ${job?.id} failed (attempt ${job?.attemptsMade}): ${err.message}`);
  });

  worker.on('error', (err) => {
    console.error('[worker] Worker error:', err.message);
  });

  return {
    worker,
    async close() {
      await worker.close();
      await connection.quit();
    },
  };
}

// Run standalone worker when invoked directly
import path from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  ensureBucket()
    .then(() => {
      console.log('[worker] MinIO bucket verified. Starting BullMQ worker...');
      const handle = startPaperWorker({ concurrency: 3 });

      // Transactional Outbox Relay every 30s (recovers DB PENDING jobs missed in Redis)
      const outboxInterval = setInterval(() => {
        relayPendingOutboxJobs({ minAgeSeconds: 30 })
          .then((count) => {
            if (count > 0) {
              console.log(`[worker] Outbox relay re-enqueued ${count} pending job(s).`);
            }
          })
          .catch((err) => console.error('[worker] Outbox relay error:', err.message));
      }, 30 * 1000);

      // Periodic full reconciliation every 15 minutes
      const reconcileInterval = setInterval(() => {
        reconcileStorageAndJobs({ staleMinutes: 15 })
          .then((report) => {
            if (
              report.outboxJobsRelayed > 0 ||
              report.staleUploadsCleaned > 0 ||
              report.orphanObjectsDeleted > 0 ||
              report.staleJobsMarkedFailed > 0
            ) {
              console.log('[worker] Reconciliation cleaned:', JSON.stringify(report));
            }
          })
          .catch((err) => console.error('[worker] Reconciliation error:', err.message));
      }, 15 * 60 * 1000);

      const shutdown = async () => {
        console.log('[worker] Shutting down gracefully...');
        clearInterval(outboxInterval);
        clearInterval(reconcileInterval);
        await handle.close();
        await pool.end();
        process.exit(0);
      };

      process.on('SIGINT', shutdown);
      process.on('SIGTERM', shutdown);
    })
    .catch((err) => {
      console.error('[worker] Startup failed:', err);
      process.exit(1);
    });
}
