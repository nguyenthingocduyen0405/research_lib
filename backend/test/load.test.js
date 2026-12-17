import crypto from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { pool } from '../src/db/pool.js';
import { closeQueueResources } from '../src/services/queueService.js';
import { startTestContext } from './helpers.js';

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[idx];
}

async function runLoadTest() {
  process.env.SEED_USER_PASSWORD = crypto.randomBytes(12).toString('hex');
  const ctx = await startTestContext({ withWorker: false, withSeed: true });
  try {
    const login = await ctx.apiFetch('/api/auth/login', {
      method: 'POST',
      body: { email: 'alice@researchhub.dev', password: process.env.SEED_USER_PASSWORD },
    });
    const token = login.json.token;

    const totalRequests = 200;
    const concurrency = 20;
    const latencies = [];
    let failures = 0;

    const endpoints = [
      '/api/papers?search=PagedAttention',
      '/api/papers?sort=year_desc&page=1&limit=10',
      '/api/dashboard',
      '/api/collections',
      '/api/tags',
    ];

    const startAll = performance.now();
    let issued = 0;

    async function workerLoop() {
      while (issued < totalRequests) {
        const idx = issued;
        issued += 1;
        const ep = endpoints[idx % endpoints.length];
        const t0 = performance.now();
        const res = await ctx.apiFetch(ep, { token });
        const dt = performance.now() - t0;
        latencies.push(dt);
        if (res.status !== 200) failures += 1;
      }
    }

    await Promise.all(Array.from({ length: concurrency }, () => workerLoop()));
    const elapsedSec = (performance.now() - startAll) / 1000;
    latencies.sort((a, b) => a - b);

    const summary = {
      totalRequests,
      concurrency,
      failures,
      errorRatePercent: Number(((failures / totalRequests) * 100).toFixed(2)),
      elapsedSec: Number(elapsedSec.toFixed(2)),
      throughputReqPerSec: Number((totalRequests / elapsedSec).toFixed(1)),
      p50Ms: Number(percentile(latencies, 50).toFixed(1)),
      p95Ms: Number(percentile(latencies, 95).toFixed(1)),
      p99Ms: Number(percentile(latencies, 99).toFixed(1)),
    };

    console.log('=== ResearchHub Basic Load Test Result ===');
    console.log(JSON.stringify(summary, null, 2));

    if (failures > 0) {
      process.exitCode = 1;
    }
  } finally {
    await ctx.close();
    await closeQueueResources();
    await pool.end();
  }
}

runLoadTest();
