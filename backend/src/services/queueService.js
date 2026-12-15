import { Queue } from 'bullmq';
import IORedis from 'ioredis';
import { env } from '../config/env.js';

export const PAPER_QUEUE_NAME = 'paper-processing';

let connectionInstance = null;
let queueInstance = null;

export function createRedisConnection() {
  return new IORedis(env.redisUrl, {
    maxRetriesPerRequest: null,
    enableReadyCheck: true,
    lazyConnect: false,
  });
}

export function getQueueConnection() {
  if (!connectionInstance) {
    connectionInstance = createRedisConnection();
  }
  return connectionInstance;
}

export function getPaperQueue() {
  if (!queueInstance) {
    queueInstance = new Queue(PAPER_QUEUE_NAME, {
      connection: getQueueConnection(),
      defaultJobOptions: {
        attempts: 3,
        backoff: {
          type: 'exponential',
          delay: 1000,
        },
        removeOnComplete: { count: 500 },
        removeOnFail: { count: 500 },
      },
    });
  }
  return queueInstance;
}

/**
 * Rule R7: Enqueue with deterministic jobId so duplicate requests/retries
 * for the same paper version cannot create duplicate jobs.
 */
export async function enqueuePaperProcessing({ paperId, paperVersionId, idempotencyKey, forceRequeue = false }) {
  const queue = getPaperQueue();
  const jobId = idempotencyKey;

  if (forceRequeue) {
    const existing = await queue.getJob(jobId);
    if (existing) {
      const state = await existing.getState();
      if (state === 'failed' || state === 'completed') {
        await existing.remove();
      }
    }
  }

  const job = await queue.add(
    'process-pdf',
    {
      paperId: Number(paperId),
      paperVersionId: Number(paperVersionId),
      idempotencyKey,
    },
    {
      jobId,
    }
  );
  return job;
}

export async function checkRedisHealth() {
  const conn = getQueueConnection();
  const pong = await conn.ping();
  return pong === 'PONG';
}

export async function closeQueueResources() {
  if (queueInstance) {
    await queueInstance.close();
    queueInstance = null;
  }
  if (connectionInstance) {
    await connectionInstance.quit();
    connectionInstance = null;
  }
}
