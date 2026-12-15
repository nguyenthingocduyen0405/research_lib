import test from 'node:test';
import assert from 'node:assert/strict';
import { pool } from '../src/db/pool.js';
import { closeQueueResources, getPaperQueue } from '../src/services/queueService.js';
import { buildSamplePdfBuffer } from '../src/utils/samplePdf.js';
import { listAllObjects } from '../src/services/storageService.js';
import { processPaperVersionJob, reconcileStorageAndJobs } from '../src/services/workerService.js';
import { startTestContext } from './helpers.js';

let ctx;
let token;
let userId;

test.before(async () => {
  ctx = await startTestContext({ withWorker: true, withSeed: false });
  const res = await ctx.apiFetch('/api/auth/signup', {
    method: 'POST',
    body: { email: 'concurrency@test.dev', password: 'password123', name: 'Concurrency Tester' },
  });
  token = res.json.token;
  userId = res.json.user.id;
});

test.after(async () => {
  await ctx.close();
  await closeQueueResources();
  await pool.end();
});

test('C1 (Scenario #1, R1): Two simultaneous uploads of the same PDF produce exactly 1 paper and 1 409 DUPLICATE_PAPER', async () => {
  const pdf = buildSamplePdfBuffer({
    title: 'Concurrent Duplicate Paper',
    pages: ['Identical bytes uploaded simultaneously from two tabs.'],
  });

  const [r1, r2] = await Promise.all([
    ctx.uploadPdf(token, pdf, 'dup1.pdf'),
    ctx.uploadPdf(token, pdf, 'dup2.pdf'),
  ]);

  const statuses = [r1.status, r2.status].sort((a, b) => a - b);
  assert.deepEqual(statuses, [201, 409]);

  const loser = r1.status === 409 ? r1 : r2;
  const winner = r1.status === 201 ? r1 : r2;
  assert.equal(loser.json.code, 'DUPLICATE_PAPER');

  await ctx.waitForPaperStatus(token, winner.json.paper.id, 'READY');

  const countRes = await pool.query(
    `SELECT COUNT(*)::int AS cnt FROM papers WHERE owner_id = $1 AND deleted_at IS NULL`,
    [userId]
  );
  assert.equal(countRes.rows[0].cnt, 1);

  const quotaRes = await pool.query(`SELECT used_bytes FROM storage_quotas WHERE user_id = $1`, [userId]);
  assert.equal(Number(quotaRes.rows[0].used_bytes), pdf.length);
});

test('C2 (Scenario #2, R3): Two simultaneous uploads exceeding quota serialize via FOR UPDATE so quota is never exceeded', async () => {
  const pdfA = buildSamplePdfBuffer({ title: 'Quota Race A', pages: ['Unique Content A for quota test.'] });
  const pdfB = buildSamplePdfBuffer({ title: 'Quota Race B', pages: ['Unique Content B for quota test.'] });
  const maxOne = Math.max(pdfA.length, pdfB.length);

  // Read current usage and set quota so ONLY ONE additional PDF can fit
  const qBefore = await pool.query(`SELECT used_bytes FROM storage_quotas WHERE user_id = $1`, [userId]);
  const usedBefore = Number(qBefore.rows[0].used_bytes);
  const tightQuota = usedBefore + maxOne + Math.floor(maxOne * 0.5);
  await pool.query(`UPDATE storage_quotas SET quota_bytes = $1 WHERE user_id = $2`, [tightQuota, userId]);

  const [r1, r2] = await Promise.all([
    ctx.uploadPdf(token, pdfA, 'quotaA.pdf'),
    ctx.uploadPdf(token, pdfB, 'quotaB.pdf'),
  ]);

  const statuses = [r1.status, r2.status].sort((a, b) => a - b);
  assert.deepEqual(statuses, [201, 409]);
  const rejected = r1.status === 409 ? r1 : r2;
  assert.equal(rejected.json.code, 'QUOTA_EXCEEDED');

  const qAfter = await pool.query(`SELECT used_bytes, quota_bytes FROM storage_quotas WHERE user_id = $1`, [userId]);
  assert.ok(Number(qAfter.rows[0].used_bytes) <= Number(qAfter.rows[0].quota_bytes));

  // Restore generous quota for subsequent tests
  await pool.query(`UPDATE storage_quotas SET quota_bytes = $1 WHERE user_id = $2`, [500 * 1024 * 1024, userId]);
  const winner = r1.status === 201 ? r1 : r2;
  await ctx.waitForPaperStatus(token, winner.json.paper.id, 'READY');
});

test('C3 (Scenario #3, R6): Two devices concurrently editing the same research note cannot overwrite each other', async () => {
  const paperRes = await ctx.apiFetch('/api/papers', {
    method: 'POST',
    token,
    body: { title: 'Concurrent Note Paper' },
  });
  const pid = paperRes.json.paper.id;
  const noteRes = await ctx.apiFetch(`/api/papers/${pid}/notes`, {
    method: 'POST',
    token,
    body: { title: 'Shared Note', contentMarkdown: 'Initial text' },
  });
  const nid = noteRes.json.note.id;

  const [e1, e2] = await Promise.all([
    ctx.apiFetch(`/api/notes/${nid}`, {
      method: 'PATCH',
      token,
      body: { contentMarkdown: 'Edit from Device A', version: 1 },
    }),
    ctx.apiFetch(`/api/notes/${nid}`, {
      method: 'PATCH',
      token,
      body: { contentMarkdown: 'Edit from Device B', version: 1 },
    }),
  ]);

  const statuses = [e1.status, e2.status].sort((a, b) => a - b);
  assert.deepEqual(statuses, [200, 409]);
  const conflict = e1.status === 409 ? e1 : e2;
  assert.equal(conflict.json.code, 'VERSION_CONFLICT');
  assert.equal(conflict.json.details.currentVersion, 2);
});

test('C4 (Scenario #4, R9): Soft-deleting a paper while worker is processing aborts promotion to READY', async () => {
  process.env.WORKER_TEST_DELAY_MS = '450';
  try {
    const pdf = buildSamplePdfBuffer({
      title: 'Delete Mid Processing',
      pages: ['Paper deleted by user while worker is extracting PDF text.'],
    });

    const up = await ctx.uploadPdf(token, pdf, 'mid-delete.pdf');
    assert.equal(up.status, 201);
    const pid = up.json.paper.id;

    // Wait briefly so worker claims job and enters extraction delay, then soft-delete
    await new Promise((r) => setTimeout(r, 120));
    const del = await ctx.apiFetch(`/api/papers/${pid}`, { method: 'DELETE', token });
    assert.equal(del.status, 200);

    // Wait for worker delay to finish
    await new Promise((r) => setTimeout(r, 650));

    const dbPaper = await pool.query(
      `SELECT processing_status, pdf_verified, deleted_at FROM papers WHERE id = $1`,
      [pid]
    );
    assert.notEqual(dbPaper.rows[0].processing_status, 'READY');
    assert.equal(dbPaper.rows[0].pdf_verified, false);
    assert.ok(dbPaper.rows[0].deleted_at !== null);

    const jobRow = await pool.query(`SELECT status FROM processing_jobs WHERE paper_id = $1`, [pid]);
    assert.equal(jobRow.rows[0].status, 'CANCELED');
  } finally {
    delete process.env.WORKER_TEST_DELAY_MS;
  }
});

test('C5 (Scenario #5): Fault injection after MinIO write triggers compensation AND reconciler cleans hard-crash orphans', async () => {
  const qStart = await pool.query(`SELECT used_bytes FROM storage_quotas WHERE user_id = $1`, [userId]);
  const usedStart = Number(qStart.rows[0].used_bytes);
  const objsStart = (await listAllObjects('users/')).length;

  // C5a: Immediate compensation on failure after MinIO PutObject
  process.env.FAULT_INJECT = 'FAIL_AFTER_MINIO_UPLOAD';
  const pdf1 = buildSamplePdfBuffer({ title: 'Fault Injected Compensated', pages: ['Compensate me.'] });
  const failRes = await ctx.uploadPdf(token, pdf1, 'fault1.pdf');
  assert.equal(failRes.status, 500);
  delete process.env.FAULT_INJECT;

  // Verify compensation deleted the MinIO object, rolled back quota, and removed UPLOADING row
  const qAfterComp = await pool.query(`SELECT used_bytes FROM storage_quotas WHERE user_id = $1`, [userId]);
  assert.equal(Number(qAfterComp.rows[0].used_bytes), usedStart);
  const objsAfterComp = (await listAllObjects('users/')).length;
  assert.equal(objsAfterComp, objsStart);

  // Retrying the exact same PDF now succeeds cleanly
  const retryRes = await ctx.uploadPdf(token, pdf1, 'fault1.pdf');
  assert.equal(retryRes.status, 201);
  await ctx.waitForPaperStatus(token, retryRes.json.paper.id, 'READY');

  // C5b: Hard process crash without compensation -> Reconciliation recovers orphan object & quota
  const qBeforeHard = await pool.query(`SELECT used_bytes FROM storage_quotas WHERE user_id = $1`, [userId]);
  const usedBeforeHard = Number(qBeforeHard.rows[0].used_bytes);
  const objsBeforeHard = (await listAllObjects('users/')).length;

  process.env.FAULT_INJECT = 'FAIL_AFTER_MINIO_NO_COMPENSATE';
  const pdf2 = buildSamplePdfBuffer({ title: 'Hard Crash Orphan', pages: ['Reconciler must clean this up.'] });
  const hardFail = await ctx.uploadPdf(token, pdf2, 'hard-crash.pdf');
  assert.equal(hardFail.status, 500);
  delete process.env.FAULT_INJECT;

  // Orphan currently exists in MinIO before reconciliation
  assert.equal((await listAllObjects('users/')).length, objsBeforeHard + 1);

  const report = await reconcileStorageAndJobs({ staleMinutes: 0, actorId: userId });
  assert.ok(report.staleUploadsCleaned >= 1);
  assert.equal((await listAllObjects('users/')).length, objsBeforeHard);
  const qAfterRec = await pool.query(`SELECT used_bytes FROM storage_quotas WHERE user_id = $1`, [userId]);
  assert.equal(Number(qAfterRec.rows[0].used_bytes), usedBeforeHard);
});

test('C6 (Scenario #6, R7): Worker retry after transient failure succeeds and duplicate execution is strictly idempotent', async () => {
  process.env.FAULT_INJECT = 'FAIL_WORKER_ONCE';
  try {
    const pdf = buildSamplePdfBuffer({
      title: 'Retryable Worker Paper',
      pages: ['Attempt 1 fails before commit; Attempt 2 succeeds cleanly.'],
    });
    const up = await ctx.uploadPdf(token, pdf, 'retryable.pdf');
    assert.equal(up.status, 201);
    const pid = up.json.paper.id;

    // BullMQ automatically retries after backoff and reaches READY
    const ready = await ctx.waitForPaperStatus(token, pid, 'READY', 12000);
    assert.equal(ready.processingStatus, 'READY');
    assert.equal(ready.pdfVerified, true);

    const jobRes = await pool.query(
      `SELECT paper_version_id, idempotency_key, attempts, status FROM processing_jobs WHERE paper_id = $1`,
      [pid]
    );
    assert.equal(jobRes.rows.length, 1);
    assert.equal(jobRes.rows[0].status, 'COMPLETED');
    assert.ok(jobRes.rows[0].attempts >= 2);

    // Re-executing the exact same worker job produces zero duplicate state (Rule R7)
    const auditBefore = await pool.query(
      `SELECT COUNT(*)::int AS cnt FROM audit_logs WHERE target_type = 'paper' AND target_id = $1 AND action = 'PAPER_PROCESSED_READY'`,
      [pid]
    );
    const replayResult = await processPaperVersionJob({
      paperId: pid,
      paperVersionId: Number(jobRes.rows[0].paper_version_id),
      idempotencyKey: jobRes.rows[0].idempotency_key,
    });
    assert.equal(replayResult.status, 'SKIPPED');
    assert.equal(replayResult.reason, 'ALREADY_READY');

    const auditAfter = await pool.query(
      `SELECT COUNT(*)::int AS cnt FROM audit_logs WHERE target_type = 'paper' AND target_id = $1 AND action = 'PAPER_PROCESSED_READY'`,
      [pid]
    );
    assert.equal(auditAfter.rows[0].cnt, auditBefore.rows[0].cnt);
  } finally {
    delete process.env.FAULT_INJECT;
  }
});

test('C7 (Scenario #7, R8): Concurrent opposite collection reparenting (A->B and B->A) prevents cycle without deadlock', async () => {
  const c1 = await ctx.apiFetch('/api/collections', {
    method: 'POST',
    token,
    body: { name: 'CycleRace-A' },
  });
  const c2 = await ctx.apiFetch('/api/collections', {
    method: 'POST',
    token,
    body: { name: 'CycleRace-B' },
  });
  const idA = c1.json.collection.id;
  const idB = c2.json.collection.id;

  const [m1, m2] = await Promise.all([
    ctx.apiFetch(`/api/collections/${idA}`, { method: 'PATCH', token, body: { parentId: idB } }),
    ctx.apiFetch(`/api/collections/${idB}`, { method: 'PATCH', token, body: { parentId: idA } }),
  ]);

  const statuses = [m1.status, m2.status].sort((a, b) => a - b);
  assert.deepEqual(statuses, [200, 409]);
  const loser = m1.status === 409 ? m1 : m2;
  assert.equal(loser.json.code, 'COLLECTION_CYCLE');

  // Verify DB has no cycle between A and B
  const rows = await pool.query(`SELECT id, parent_id FROM collections WHERE id IN ($1, $2)`, [idA, idB]);
  const map = Object.fromEntries(rows.rows.map((r) => [Number(r.id), r.parent_id ? Number(r.parent_id) : null]));
  assert.ok(!(map[idA] === idB && map[idB] === idA), 'Cycle must never exist in DB');
});

test('C8 (Outbox Recovery): Crash after DB PENDING commit before Redis enqueue is recovered by Transactional Outbox Relay', async () => {
  process.env.FAULT_INJECT = 'FAIL_BEFORE_REDIS_ENQUEUE';
  let paperId;
  let idempotencyKey;
  try {
    const pdf = buildSamplePdfBuffer({
      title: 'Outbox Recovery Paper',
      pages: ['DB committed PENDING before process crashed prior to Redis enqueue.'],
    });
    const res = await ctx.uploadPdf(token, pdf, 'outbox-recovery.pdf');
    assert.equal(res.status, 500);

    // Verify PostgreSQL committed PENDING + QUEUED outbox record, while Redis has NO job
    const jobRes = await pool.query(
      `SELECT pj.paper_id, pj.idempotency_key, pj.status, p.processing_status
       FROM processing_jobs pj
       JOIN papers p ON p.id = pj.paper_id
       WHERE pj.status = 'QUEUED' AND p.processing_status = 'PENDING'
       ORDER BY pj.id DESC LIMIT 1`
    );
    assert.equal(jobRes.rows.length, 1);
    paperId = Number(jobRes.rows[0].paper_id);
    idempotencyKey = jobRes.rows[0].idempotency_key;
    assert.equal(jobRes.rows[0].processing_status, 'PENDING');
    assert.equal(jobRes.rows[0].status, 'QUEUED');

    const queue = getPaperQueue();
    const missingJob = await queue.getJob(idempotencyKey);
    assert.equal(missingJob, undefined);
  } finally {
    delete process.env.FAULT_INJECT;
  }

  // Run Transactional Outbox Relay via reconciler -> re-enqueues missed job into Redis -> worker promotes to READY
  const report = await reconcileStorageAndJobs({ staleMinutes: 15, outboxDelaySeconds: 0, actorId: userId });
  assert.ok(report.outboxJobsRelayed >= 1);

  const ready = await ctx.waitForPaperStatus(token, paperId, 'READY', 10000);
  assert.equal(ready.processingStatus, 'READY');
  assert.equal(ready.pdfVerified, true);
  assert.equal(ready.title, 'Outbox Recovery Paper');
});
