import { createApp } from '../src/app.js';
import { resetDatabase } from '../src/db/reset.js';
import { ensureBucket, listAllObjects, deletePdfObject } from '../src/services/storageService.js';
import { getPaperQueue } from '../src/services/queueService.js';
import { startPaperWorker } from '../src/worker.js';

export async function clearMinioBucket() {
  await ensureBucket();
  const objs = await listAllObjects('');
  for (const obj of objs) {
    await deletePdfObject(obj.key).catch(() => {});
  }
}

export async function clearRedisQueue() {
  const queue = getPaperQueue();
  await queue.obliterate({ force: true }).catch(() => {});
}

export async function startTestContext({ withWorker = true, withSeed = false } = {}) {
  process.env.NODE_ENV = 'test';
  process.env.ENABLE_AUTO_ENRICHMENT = 'false';
  delete process.env.FAULT_INJECT;
  delete process.env.WORKER_TEST_DELAY_MS;

  await clearMinioBucket();
  await clearRedisQueue();
  await resetDatabase({ withSeed });

  const app = createApp();
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  const workerHandle = withWorker ? startPaperWorker({ concurrency: 2 }) : null;

  async function apiFetch(path, { method = 'GET', token, body, headers = {} } = {}) {
    const reqHeaders = { ...headers };
    if (token) reqHeaders.Authorization = `Bearer ${token}`;
    let payload = body;
    if (body && !(body instanceof FormData) && typeof body === 'object' && !Buffer.isBuffer(body)) {
      reqHeaders['Content-Type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: reqHeaders,
      body: payload,
    });
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = text;
    }
    return { status: res.status, json, headers: res.headers };
  }

  async function uploadPdf(token, buffer, filename = 'paper.pdf', fields = {}) {
    const fd = new FormData();
    fd.append('files', new Blob([buffer], { type: 'application/pdf' }), filename);
    for (const [k, v] of Object.entries(fields)) {
      if (v !== undefined && v !== null) fd.append(k, String(v));
    }
    return apiFetch('/api/papers/upload', { method: 'POST', token, body: fd });
  }

  async function uploadVersion(token, paperId, buffer, filename = 'paper-v2.pdf', changeNote = '') {
    const fd = new FormData();
    fd.append('file', new Blob([buffer], { type: 'application/pdf' }), filename);
    if (changeNote) fd.append('changeNote', changeNote);
    return apiFetch(`/api/papers/${paperId}/versions`, { method: 'POST', token, body: fd });
  }

  async function waitForPaperStatus(token, paperId, expectedStatuses, timeoutMs = 10000) {
    const wanted = Array.isArray(expectedStatuses) ? expectedStatuses : [expectedStatuses];
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const res = await apiFetch(`/api/papers/${paperId}?includeDeleted=true`, { token });
      if (res.status === 200 && wanted.includes(res.json.paper.processingStatus)) {
        return res.json.paper;
      }
      await new Promise((r) => setTimeout(r, 120));
    }
    throw new Error(`Timed out waiting for paper ${paperId} to reach ${wanted.join('|')}`);
  }

  async function close() {
    delete process.env.FAULT_INJECT;
    delete process.env.WORKER_TEST_DELAY_MS;
    if (workerHandle) await workerHandle.close();
    await new Promise((resolve) => server.close(resolve));
  }

  return {
    baseUrl,
    apiFetch,
    uploadPdf,
    uploadVersion,
    waitForPaperStatus,
    close,
  };
}
