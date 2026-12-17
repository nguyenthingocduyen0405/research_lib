import assert from 'node:assert/strict';
import { buildSamplePdfBuffer } from '../backend/src/utils/samplePdf.js';

const BASE = (process.argv[2] || process.env.DEPLOY_URL || 'http://s.jedutools.io:23104').replace(/\/$/, '');

async function req(path, { method = 'GET', token, body } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  let payload = body;
  if (body && !(body instanceof FormData) && typeof body === 'object') {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const res = await fetch(`${BASE}${path}`, { method, headers, body: payload });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = text;
  }
  return { status: res.status, json, contentType: res.headers.get('content-type') || '' };
}

const USER_PASSWORD = process.env.DEPLOY_USER_PASSWORD;

async function main() {
  if (!USER_PASSWORD) throw new Error('Set DEPLOY_USER_PASSWORD to the Alice/Bob test account password.');
  console.log(`=== External Deployment Verification: ${BASE} ===`);

  // 1. SPA root & Swagger UI & Health
  const root = await req('/');
  assert.equal(root.status, 200);
  assert.match(root.contentType, /text\/html/);
  console.log('[1] GET / -> 200 HTML OK');

  const docs = await req('/api-docs/');
  assert.equal(docs.status, 200);
  assert.match(docs.contentType, /text\/html/);
  console.log('[2] GET /api-docs/ -> 200 Swagger UI OK');

  const health = await req('/api/health');
  assert.equal(health.status, 200);
  assert.deepEqual(health.json.checks, { db: true, redis: true, minio: true });
  console.log('[3] GET /api/health -> 200', JSON.stringify(health.json.checks));

  // 2. Auth & Unauthenticated rejection
  const unauth = await req('/api/papers');
  assert.equal(unauth.status, 401);
  assert.equal(unauth.json.code, 'UNAUTHENTICATED');
  console.log('[4] Unauthenticated GET /api/papers -> 401 UNAUTHENTICATED');

  const alice = await req('/api/auth/login', {
    method: 'POST',
    body: { email: 'alice@researchhub.dev', password: USER_PASSWORD },
  });
  assert.equal(alice.status, 200);
  const aliceToken = alice.json.token;

  const bob = await req('/api/auth/login', {
    method: 'POST',
    body: { email: 'bob@researchhub.dev', password: USER_PASSWORD },
  });
  assert.equal(bob.status, 200);
  const bobToken = bob.json.token;
  console.log('[5] Login (Alice & Bob) -> 200 JWT issued');

  // 3. Upload PDF -> BullMQ worker -> READY -> FTS search
  const pdfBuf = buildSamplePdfBuffer({
    title: 'JCloud Live Smoke Test Paper',
    author: 'Deployment Verifier',
    pages: ['UniqueJCloudVerifyToken909 proves live MinIO + Redis + BullMQ + PostgreSQL FTS pipeline.'],
  });

  const makeFd = () => {
    const fd = new FormData();
    fd.append('files', new Blob([pdfBuf], { type: 'application/pdf' }), 'jcloud-smoke.pdf');
    return fd;
  };

  const up = await req('/api/papers/upload', { method: 'POST', token: aliceToken, body: makeFd() });
  assert.equal(up.status, 201);
  const paperId = up.json.paper.id;

  let readyPaper = null;
  for (let i = 0; i < 40; i += 1) {
    const p = await req(`/api/papers/${paperId}`, { token: aliceToken });
    if (p.status === 200 && p.json.paper.processingStatus === 'READY') {
      readyPaper = p.json.paper;
      break;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  assert.ok(readyPaper, 'Worker did not transition paper to READY in time');
  assert.equal(readyPaper.pdfVerified, true);

  const search = await req('/api/papers?search=UniqueJCloudVerifyToken909', { token: aliceToken });
  assert.equal(search.status, 200);
  assert.equal(search.json.items.length, 1);
  console.log('[6] Upload -> Worker READY -> PostgreSQL FTS match -> PASS');

  // 4. Duplicate upload rejected (R1)
  const dup = await req('/api/papers/upload', { method: 'POST', token: aliceToken, body: makeFd() });
  assert.equal(dup.status, 409);
  assert.equal(dup.json.code, 'DUPLICATE_PAPER');
  console.log('[7] Duplicate PDF upload -> 409 DUPLICATE_PAPER (R1)');

  // 5. Cross-user authorization (R2)
  const bobGet = await req(`/api/papers/${paperId}`, { token: bobToken });
  assert.equal(bobGet.status, 403);
  assert.equal(bobGet.json.code, 'FORBIDDEN');

  const bobPdf = await req(`/api/papers/${paperId}/pdf`, { token: bobToken });
  assert.equal(bobPdf.status, 403);
  console.log('[8] Cross-user GET & PDF stream -> 403 FORBIDDEN (R2)');

  // 6. Cleanup smoke test paper permanently so live DB & MinIO stay spotless
  const clean = await req(`/api/papers/${paperId}/permanent`, { method: 'DELETE', token: aliceToken });
  assert.equal(clean.status, 200);
  console.log('[9] Cleanup smoke test paper permanently -> 200 OK (quota reclaimed)');

  console.log('=== ALL EXTERNAL JCLOUD CHECKS PASSED ===');
}

main().catch((err) => {
  console.error('EXTERNAL VERIFICATION FAILED:', err);
  process.exit(1);
});
