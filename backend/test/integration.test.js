import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { pool } from '../src/db/pool.js';
import { closeQueueResources } from '../src/services/queueService.js';
import { buildSamplePdfBuffer } from '../src/utils/samplePdf.js';
import { headPdfObject } from '../src/services/storageService.js';
import { clearSourceMetricsCache } from '../src/services/enrichmentService.js';
import { startTestContext } from './helpers.js';

let ctx;
let aliceToken;
let bobToken;
let adminToken;
let aliceId;

test.before(async () => {
  ctx = await startTestContext({ withWorker: true, withSeed: false });

  // Create Alice, Bob, and promote an Admin account
  const a = await ctx.apiFetch('/api/auth/signup', {
    method: 'POST',
    body: { email: 'alice@test.dev', password: 'password123', name: 'Alice' },
  });
  assert.equal(a.status, 201);
  aliceToken = a.json.token;
  aliceId = a.json.user.id;

  const b = await ctx.apiFetch('/api/auth/signup', {
    method: 'POST',
    body: { email: 'bob@test.dev', password: 'password123', name: 'Bob' },
  });
  assert.equal(b.status, 201);
  bobToken = b.json.token;

  const adm = await ctx.apiFetch('/api/auth/signup', {
    method: 'POST',
    body: { email: 'admin@test.dev', password: 'password123', name: 'Admin' },
  });
  await pool.query(`UPDATE users SET role = 'ADMIN' WHERE id = $1`, [adm.json.user.id]);
  const admLogin = await ctx.apiFetch('/api/auth/login', {
    method: 'POST',
    body: { email: 'admin@test.dev', password: 'password123' },
  });
  adminToken = admLogin.json.token;
});

test.after(async () => {
  await ctx.close();
  await closeQueueResources();
  await pool.end();
});

test('T1 (Auth): Health check, duplicate email, invalid login, and profile update', async () => {
  const health = await ctx.apiFetch('/api/health');
  assert.equal(health.status, 200);
  assert.equal(health.json.status, 'ok');
  assert.deepEqual(health.json.checks, { db: true, redis: true, minio: true });

  const dup = await ctx.apiFetch('/api/auth/signup', {
    method: 'POST',
    body: { email: 'ALICE@test.dev', password: 'password123', name: 'Dup Alice' },
  });
  assert.equal(dup.status, 409);
  assert.equal(dup.json.code, 'DUPLICATE_EMAIL');

  const badLogin = await ctx.apiFetch('/api/auth/login', {
    method: 'POST',
    body: { email: 'alice@test.dev', password: 'wrongpassword' },
  });
  assert.equal(badLogin.status, 401);
  assert.equal(badLogin.json.code, 'INVALID_CREDENTIALS');

  const upd = await ctx.apiFetch('/api/auth/me', {
    method: 'PATCH',
    token: aliceToken,
    body: { name: 'Alice Kim', preferredLanguage: 'en' },
  });
  assert.equal(upd.status, 200);
  assert.equal(upd.json.user.name, 'Alice Kim');
  assert.equal(upd.json.user.preferredLanguage, 'en');
});

test('T2 (R2 Authorization): Strict per-user isolation and ADMIN role check', async () => {
  const unauth = await ctx.apiFetch('/api/papers');
  assert.equal(unauth.status, 401);
  assert.equal(unauth.json.code, 'UNAUTHENTICATED');

  const created = await ctx.apiFetch('/api/papers', {
    method: 'POST',
    token: aliceToken,
    body: { title: 'Alice Private Paper', publicationYear: 2026 },
  });
  assert.equal(created.status, 201);
  const paperId = created.json.paper.id;

  // Bob cannot view, edit, delete, or add notes to Alice's paper
  const bobGet = await ctx.apiFetch(`/api/papers/${paperId}`, { token: bobToken });
  assert.equal(bobGet.status, 403);
  assert.equal(bobGet.json.code, 'FORBIDDEN');

  const bobPatch = await ctx.apiFetch(`/api/papers/${paperId}`, {
    method: 'PATCH',
    token: bobToken,
    body: { title: 'Hacked', version: 1 },
  });
  assert.equal(bobPatch.status, 403);

  const bobDel = await ctx.apiFetch(`/api/papers/${paperId}`, { method: 'DELETE', token: bobToken });
  assert.equal(bobDel.status, 403);

  const bobNote = await ctx.apiFetch(`/api/papers/${paperId}/notes`, {
    method: 'POST',
    token: bobToken,
    body: { title: 'Unauthorized Note' },
  });
  assert.equal(bobNote.status, 403);

  // USER cannot call ADMIN endpoint; ADMIN succeeds
  const userAdmin = await ctx.apiFetch('/api/admin/overview', { token: aliceToken });
  assert.equal(userAdmin.status, 403);
  const realAdmin = await ctx.apiFetch('/api/admin/overview', { token: adminToken });
  assert.equal(realAdmin.status, 200);
});

test('T3 (R1 Duplicate Detection): Blocks duplicate DOI, arXiv ID, and PDF SHA-256 within same user but allows across users', async () => {
  const p1 = await ctx.apiFetch('/api/papers', {
    method: 'POST',
    token: aliceToken,
    body: {
      title: 'Unique DOI Paper',
      doi: 'https://doi.org/10.1145/1234567.890',
      arxivId: 'arXiv:2401.11111v1',
    },
  });
  assert.equal(p1.status, 201);

  const dupDoi = await ctx.apiFetch('/api/papers', {
    method: 'POST',
    token: aliceToken,
    body: { title: 'Another title', doi: '10.1145/1234567.890' },
  });
  assert.equal(dupDoi.status, 409);
  assert.equal(dupDoi.json.code, 'DUPLICATE_PAPER');

  const dupArxiv = await ctx.apiFetch('/api/papers', {
    method: 'POST',
    token: aliceToken,
    body: { title: 'Another title 2', arxivId: '2401.11111v3' },
  });
  assert.equal(dupArxiv.status, 409);
  assert.equal(dupArxiv.json.code, 'DUPLICATE_PAPER');

  // Bob can independently add the exact same DOI/arXiv paper to his own library
  const bobSame = await ctx.apiFetch('/api/papers', {
    method: 'POST',
    token: bobToken,
    body: { title: 'Bob Copy', doi: '10.1145/1234567.890', arxivId: '2401.11111' },
  });
  assert.equal(bobSame.status, 201);
});

test('T4 (R4 File Validation): Rejects disguised non-PDF files', async () => {
  const fakePdf = Buffer.from('<script>alert(1)</script> not a real pdf');
  const res = await ctx.uploadPdf(aliceToken, fakePdf, 'evil.pdf');
  assert.equal(res.status, 400);
  assert.equal(res.json.code, 'INVALID_PDF');
});

test('T5 (R5 + Worker + PostgreSQL FTS): Upload PDF -> Worker extracts full text & verifies MinIO -> READY -> Search matches body text', async () => {
  const pdfBuf = buildSamplePdfBuffer({
    title: 'Speculative Decoding Architecture',
    author: 'Charlie Yoon',
    pages: [
      'This paper introduces QuantumTokenSpeculator for accelerating autoregressive inference.',
      'Second page measures throughput improvements on H100 GPUs.',
    ],
  });

  const up = await ctx.uploadPdf(aliceToken, pdfBuf, 'speculative.pdf');
  assert.equal(up.status, 201);
  const paperId = up.json.paper.id;
  assert.ok(['PENDING', 'PROCESSING', 'READY'].includes(up.json.paper.processingStatus));

  const ready = await ctx.waitForPaperStatus(aliceToken, paperId, 'READY');
  assert.equal(ready.processingStatus, 'READY');
  assert.equal(ready.pdfVerified, true);
  assert.equal(ready.pageCount, 2);
  assert.equal(ready.title, 'Speculative Decoding Architecture');

  // PostgreSQL Full-Text Search matches word appearing ONLY inside PDF body
  const searchRes = await ctx.apiFetch('/api/papers?search=QuantumTokenSpeculator', {
    token: aliceToken,
  });
  assert.equal(searchRes.status, 200);
  assert.equal(searchRes.json.items.length, 1);
  assert.equal(searchRes.json.items[0].id, paperId);

  // Duplicate PDF upload by same user is rejected by R1 SHA-256 unique index
  const dupPdf = await ctx.uploadPdf(aliceToken, pdfBuf, 'speculative-copy.pdf');
  assert.equal(dupPdf.status, 409);
  assert.equal(dupPdf.json.code, 'DUPLICATE_PAPER');

  // Stream PDF works for owner, 403 for Bob
  const pdfResp = await fetch(`${ctx.baseUrl}/api/papers/${paperId}/pdf`, {
    headers: { Authorization: `Bearer ${aliceToken}` },
  });
  assert.equal(pdfResp.status, 200);
  assert.equal(pdfResp.headers.get('content-type'), 'application/pdf');

  const bobPdf = await fetch(`${ctx.baseUrl}/api/papers/${paperId}/pdf`, {
    headers: { Authorization: `Bearer ${bobToken}` },
  });
  assert.equal(bobPdf.status, 403);
});

test('T6 (R5 DB Constraint): Database blocks setting READY without verified PDF', async () => {
  const created = await ctx.apiFetch('/api/papers', {
    method: 'POST',
    token: aliceToken,
    body: { title: 'Metadata Only Paper' },
  });
  const paperId = created.json.paper.id;

  await assert.rejects(
    async () => {
      await pool.query(`UPDATE papers SET processing_status = 'READY' WHERE id = $1`, [paperId]);
    },
    (err) => err.code === '23514' && err.constraint === 'chk_papers_ready_requires_verified_pdf'
  );
});

test('T7 (R6 Optimistic Locking): Stale version edits on papers and notes are rejected with 409 VERSION_CONFLICT', async () => {
  const created = await ctx.apiFetch('/api/papers', {
    method: 'POST',
    token: aliceToken,
    body: { title: 'Locking Target Paper' },
  });
  const pid = created.json.paper.id;

  const edit1 = await ctx.apiFetch(`/api/papers/${pid}`, {
    method: 'PATCH',
    token: aliceToken,
    body: { title: 'Updated v2', version: 1 },
  });
  assert.equal(edit1.status, 200);
  assert.equal(edit1.json.paper.version, 2);

  const staleEdit = await ctx.apiFetch(`/api/papers/${pid}`, {
    method: 'PATCH',
    token: aliceToken,
    body: { title: 'Stale Overwrite Attempt', version: 1 },
  });
  assert.equal(staleEdit.status, 409);
  assert.equal(staleEdit.json.code, 'VERSION_CONFLICT');

  // Research note optimistic locking
  const noteCreate = await ctx.apiFetch(`/api/papers/${pid}/notes`, {
    method: 'POST',
    token: aliceToken,
    body: { title: 'Initial Note', researchProblem: 'Problem A' },
  });
  assert.equal(noteCreate.status, 201);
  const nid = noteCreate.json.note.id;

  const noteUpd1 = await ctx.apiFetch(`/api/notes/${nid}`, {
    method: 'PATCH',
    token: aliceToken,
    body: { researchProblem: 'Problem B', version: 1 },
  });
  assert.equal(noteUpd1.status, 200);
  assert.equal(noteUpd1.json.note.version, 2);

  const noteStale = await ctx.apiFetch(`/api/notes/${nid}`, {
    method: 'PATCH',
    token: aliceToken,
    body: { researchProblem: 'Problem C (stale)', version: 1 },
  });
  assert.equal(noteStale.status, 409);
  assert.equal(noteStale.json.code, 'VERSION_CONFLICT');
});

test('T8 (R8 Collection Hierarchy): Prevents direct self-parent and indirect descendant cycles', async () => {
  const cA = await ctx.apiFetch('/api/collections', {
    method: 'POST',
    token: aliceToken,
    body: { name: 'Root A' },
  });
  const cB = await ctx.apiFetch('/api/collections', {
    method: 'POST',
    token: aliceToken,
    body: { name: 'Child B', parentId: cA.json.collection.id },
  });
  const cC = await ctx.apiFetch('/api/collections', {
    method: 'POST',
    token: aliceToken,
    body: { name: 'Grandchild C', parentId: cB.json.collection.id },
  });

  // Self-parenting
  const selfCycle = await ctx.apiFetch(`/api/collections/${cA.json.collection.id}`, {
    method: 'PATCH',
    token: aliceToken,
    body: { parentId: cA.json.collection.id },
  });
  assert.equal(selfCycle.status, 409);
  assert.equal(selfCycle.json.code, 'COLLECTION_CYCLE');

  // Indirect cycle: Root A -> Grandchild C
  const indirectCycle = await ctx.apiFetch(`/api/collections/${cA.json.collection.id}`, {
    method: 'PATCH',
    token: aliceToken,
    body: { parentId: cC.json.collection.id },
  });
  assert.equal(indirectCycle.status, 409);
  assert.equal(indirectCycle.json.code, 'COLLECTION_CYCLE');
});

test('T9 (R9 Soft Delete, Restore & Permanent Delete Quota Reclamation)', async () => {
  const beforeQuota = await pool.query(`SELECT used_bytes FROM storage_quotas WHERE user_id = $1`, [aliceId]);
  const usedBefore = Number(beforeQuota.rows[0].used_bytes);

  const pdfBuf = buildSamplePdfBuffer({
    title: 'Trashable Unique Paper',
    pages: ['UniqueTrashSearchTerm999 appears in this PDF.'],
  });
  const up = await ctx.uploadPdf(aliceToken, pdfBuf, 'trashable.pdf');
  const pid = up.json.paper.id;
  await ctx.waitForPaperStatus(aliceToken, pid, 'READY');

  const keyRes = await pool.query(
    `SELECT pf.storage_key FROM paper_versions pv JOIN paper_files pf ON pf.id = pv.file_id WHERE pv.paper_id = $1`,
    [pid]
  );
  const storageKey = keyRes.rows[0].storage_key;

  // Soft delete -> excluded from search, present in trash
  const del = await ctx.apiFetch(`/api/papers/${pid}`, { method: 'DELETE', token: aliceToken });
  assert.equal(del.status, 200);

  const searchHidden = await ctx.apiFetch('/api/papers?search=UniqueTrashSearchTerm999', {
    token: aliceToken,
  });
  assert.equal(searchHidden.json.items.length, 0);

  const trashList = await ctx.apiFetch('/api/papers/trash', { token: aliceToken });
  assert.ok(trashList.json.items.some((p) => p.id === pid));

  // Restore -> reappears in search
  const restore = await ctx.apiFetch(`/api/papers/${pid}/restore`, { method: 'POST', token: aliceToken });
  assert.equal(restore.status, 200);
  const searchRestored = await ctx.apiFetch('/api/papers?search=UniqueTrashSearchTerm999', {
    token: aliceToken,
  });
  assert.equal(searchRestored.json.items.length, 1);

  // Permanent delete -> removes MinIO object & reclaims quota
  const perm = await ctx.apiFetch(`/api/papers/${pid}/permanent`, { method: 'DELETE', token: aliceToken });
  assert.equal(perm.status, 200);
  assert.equal(perm.json.reclaimedBytes, pdfBuf.length);

  const headAfter = await headPdfObject(storageKey);
  assert.equal(headAfter.exists, false);

  const afterQuota = await pool.query(`SELECT used_bytes FROM storage_quotas WHERE user_id = $1`, [aliceId]);
  assert.equal(Number(afterQuota.rows[0].used_bytes), usedBefore);
});

test('T10 (R10 Versions, State Transitions, Reading Progress, Relations, Citations, Dashboard)', async () => {
  const pdfV1 = buildSamplePdfBuffer({
    title: 'Versioned Paper',
    pages: ['Version 1 content with AlphaMarkerOne.'],
  });
  const pdfV2 = buildSamplePdfBuffer({
    title: 'Versioned Paper',
    pages: ['Version 2 content with BetaMarkerTwo.', 'Extra appendix page in v2.'],
  });

  const up = await ctx.uploadPdf(aliceToken, pdfV1, 'v1.pdf');
  const pid = up.json.paper.id;
  await ctx.waitForPaperStatus(aliceToken, pid, 'READY');

  // Cannot retry a READY paper (R10)
  const badRetry = await ctx.apiFetch(`/api/papers/${pid}/retry`, { method: 'POST', token: aliceToken });
  assert.equal(badRetry.status, 409);
  assert.equal(badRetry.json.code, 'INVALID_STATE_TRANSITION');

  // Upload v2 -> monotonic version_number=2 -> READY
  const v2Res = await ctx.uploadVersion(aliceToken, pid, pdfV2, 'v2.pdf', 'Camera-ready update');
  assert.equal(v2Res.status, 201);
  const readyV2 = await ctx.waitForPaperStatus(aliceToken, pid, 'READY');
  assert.equal(readyV2.versions.length, 2);
  assert.equal(readyV2.versions[0].versionNumber, 2);
  assert.equal(readyV2.pageCount, 2);

  // Reading progress & history
  const readUpd = await ctx.apiFetch(`/api/papers/${pid}/reading`, {
    method: 'PUT',
    token: aliceToken,
    body: { status: 'COMPLETED', currentPage: 2, totalPages: 2 },
  });
  assert.equal(readUpd.status, 200);
  assert.equal(readUpd.json.reading.progressPercent, 100);

  const hist = await ctx.apiFetch('/api/reading/history', { token: aliceToken });
  assert.equal(hist.status, 200);
  assert.ok(hist.json.items.length >= 1);

  // Citation single & bulk + Dashboard
  const cit = await ctx.apiFetch(`/api/papers/${pid}/citation?format=bibtex`, { token: aliceToken });
  assert.equal(cit.status, 200);
  assert.match(cit.json.content, /@article\{|@inproceedings\{/);

  const bulk = await ctx.apiFetch('/api/citations/export', {
    method: 'POST',
    token: aliceToken,
    body: { paperIds: [pid], format: 'ris' },
  });
  assert.equal(bulk.status, 200);
  assert.match(bulk.json.content, /TY  - JOUR/);

  const dash = await ctx.apiFetch('/api/dashboard', { token: aliceToken });
  assert.equal(dash.status, 200);
  assert.ok(dash.json.summary.totalPapers >= 1);
  assert.ok(dash.json.storage.usedBytes > 0);
});

test('T11 (Auto Metrics Enrichment + Filtering/Sorting + Graceful Degradation): Worker auto-enriches from OpenAlex/CORE, filters by venueRank, sorts by citations/impact, enforces R2, and degrades safely on API outage', async () => {
  // Deterministic local mock OpenAlex server (works + sources)
  let mockMode = 'ok';
  const mockServer = http.createServer((req, res) => {
    if (mockMode === 'fail') {
      res.writeHead(503, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'OpenAlex temporarily unavailable' }));
      return;
    }

    const url = req.url || '';
    if (url.startsWith('/sources/S999001')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        id: 'https://openalex.org/S999001',
        display_name: 'Symposium on Operating Systems Principles (SOSP)',
        summary_stats: { '2yr_mean_citedness': 9.45 },
      }));
      return;
    }
    if (url.startsWith('/sources/S999002')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        id: 'https://openalex.org/S999002',
        display_name: 'ACM/SIGDA FPGA',
        summary_stats: { '2yr_mean_citedness': 4.12 },
      }));
      return;
    }
    if (url.includes(encodeURIComponent('https://doi.org/10.1145/9990001.9990001'))) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        id: 'https://openalex.org/W9990001',
        display_name: 'Automated Tiered KV Cache Scheduling in LLM Clusters',
        publication_year: 2024,
        cited_by_count: 420,
        doi: 'https://doi.org/10.1145/9990001.9990001',
        primary_location: {
          source: {
            id: 'https://openalex.org/S999001',
            display_name: 'Symposium on Operating Systems Principles (SOSP)',
            type: 'conference',
          },
        },
        authorships: [{ author: { display_name: 'Dana Researcher' } }],
      }));
      return;
    }
    if (url.includes(encodeURIComponent('https://doi.org/10.1145/9990002.9990002'))) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        id: 'https://openalex.org/W9990002',
        display_name: 'Reconfigurable Tensor Accelerator on FPGA Fabrics',
        publication_year: 2025,
        cited_by_count: 85,
        doi: 'https://doi.org/10.1145/9990002.9990002',
        primary_location: {
          source: {
            id: 'https://openalex.org/S999002',
            display_name: 'ACM/SIGDA FPGA',
            type: 'conference',
          },
        },
      }));
      return;
    }
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Not found' }));
  });

  await new Promise((resolve) => mockServer.listen(0, '127.0.0.1', resolve));
  const mockPort = mockServer.address().port;
  const prevWorksUrl = process.env.OPENALEX_API_URL;
  const prevSourcesUrl = process.env.OPENALEX_SOURCES_URL;
  const prevEnable = process.env.ENABLE_AUTO_ENRICHMENT;
  process.env.OPENALEX_API_URL = `http://127.0.0.1:${mockPort}/works`;
  process.env.OPENALEX_SOURCES_URL = `http://127.0.0.1:${mockPort}/sources`;
  process.env.ENABLE_AUTO_ENRICHMENT = 'true';
  clearSourceMetricsCache();

  try {
    // 1. Upload PDF with DOI embedded only inside body text -> worker auto-extracts DOI and enriches from OpenAlex + CORE
    const pdfAStar = buildSamplePdfBuffer({
      title: 'Automated Tiered KV Cache Scheduling in LLM Clusters',
      pages: [
        'Published in SOSP. Digital Object Identifier: 10.1145/9990001.9990001.',
        'Evaluates memory tiering under bursty workloads.',
      ],
    });
    const up1 = await ctx.uploadPdf(aliceToken, pdfAStar, 'tiered-kv.pdf');
    assert.equal(up1.status, 201);
    const p1 = await ctx.waitForPaperStatus(aliceToken, up1.json.paper.id, 'READY');

    assert.equal(p1.doi, '10.1145/9990001.9990001');
    assert.equal(p1.publicationYear, 2024);
    assert.equal(p1.citationCount, 420);
    assert.equal(p1.venueIf2yr, 9.45);
    assert.equal(p1.venueRank, 'A*');
    assert.equal(p1.metricsSource, 'openalex+core');

    // 2. Manual paper with DOI -> POST /api/papers/:id/enrich populates CORE A + metrics
    const p2Create = await ctx.apiFetch('/api/papers', {
      method: 'POST',
      token: aliceToken,
      body: {
        title: 'Reconfigurable Tensor Accelerator on FPGA Fabrics',
        doi: '10.1145/9990002.9990002',
      },
    });
    assert.equal(p2Create.status, 201);
    const p2Id = p2Create.json.paper.id;

    // Rule R2: Bob cannot trigger enrichment on Alice's paper
    const bobEnrich = await ctx.apiFetch(`/api/papers/${p2Id}/enrich`, {
      method: 'POST',
      token: bobToken,
    });
    assert.equal(bobEnrich.status, 403);
    assert.equal(bobEnrich.json.code, 'FORBIDDEN');

    const aliceEnrich = await ctx.apiFetch(`/api/papers/${p2Id}/enrich`, {
      method: 'POST',
      token: aliceToken,
    });
    assert.equal(aliceEnrich.status, 200);
    assert.equal(aliceEnrich.json.enrichment.matchedOpenAlex, true);
    assert.equal(aliceEnrich.json.paper.venueRank, 'A');
    assert.equal(aliceEnrich.json.paper.citationCount, 85);
    assert.equal(aliceEnrich.json.paper.venueIf2yr, 4.12);
    assert.equal(aliceEnrich.json.paper.publicationYear, 2025);

    // 3. Filter by venueRank=A* and sort by citations_desc & impact_desc
    const aStarOnly = await ctx.apiFetch('/api/papers?venueRank=A*', { token: aliceToken });
    assert.equal(aStarOnly.status, 200);
    assert.ok(aStarOnly.json.items.some((x) => x.id === p1.id));
    assert.ok(aStarOnly.json.items.every((x) => x.venueRank === 'A*'));

    const sortedByCit = await ctx.apiFetch('/api/papers?sort=citations_desc', { token: aliceToken });
    assert.equal(sortedByCit.status, 200);
    assert.equal(sortedByCit.json.items[0].id, p1.id);
    assert.equal(sortedByCit.json.items[1].id, p2Id);

    const sortedByImpact = await ctx.apiFetch('/api/papers?sort=impact_desc', { token: aliceToken });
    assert.equal(sortedByImpact.status, 200);
    assert.equal(sortedByImpact.json.items[0].id, p1.id);

    // Dashboard reflects venueRankCounts & totalCitations
    const dash = await ctx.apiFetch('/api/dashboard', { token: aliceToken });
    assert.equal(dash.status, 200);
    assert.ok(dash.json.summary.venueRankCounts['A*'] >= 1);
    assert.ok(dash.json.summary.venueRankCounts.A >= 1);
    assert.ok(dash.json.summary.totalCitations >= 505);

    // 4. Graceful degradation: OpenAlex returns 503 -> PDF upload MUST STILL reach READY without failing or fabricating metrics
    mockMode = 'fail';
    const pdfOffline = buildSamplePdfBuffer({
      title: 'Resilient Offline PDF Processing Test',
      pages: ['Even when OpenAlex is down, PDF processing reaches READY safely.'],
    });
    const upOffline = await ctx.uploadPdf(aliceToken, pdfOffline, 'offline-ok.pdf');
    assert.equal(upOffline.status, 201);
    const pOffline = await ctx.waitForPaperStatus(aliceToken, upOffline.json.paper.id, 'READY');
    assert.equal(pOffline.processingStatus, 'READY');
    assert.equal(pOffline.pdfVerified, true);
    assert.equal(pOffline.citationCount, null);
    assert.equal(pOffline.venueIf2yr, null);
    assert.equal(pOffline.venueRank, null);
  } finally {
    if (prevWorksUrl === undefined) delete process.env.OPENALEX_API_URL;
    else process.env.OPENALEX_API_URL = prevWorksUrl;
    if (prevSourcesUrl === undefined) delete process.env.OPENALEX_SOURCES_URL;
    else process.env.OPENALEX_SOURCES_URL = prevSourcesUrl;
    if (prevEnable === undefined) delete process.env.ENABLE_AUTO_ENRICHMENT;
    else process.env.ENABLE_AUTO_ENRICHMENT = prevEnable;
    clearSourceMetricsCache();
    await new Promise((resolve) => mockServer.close(resolve));
  }
});
