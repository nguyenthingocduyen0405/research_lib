# ResearchHub Testing & Verification Report

All automated tests were executed against **real PostgreSQL 16, Redis 7, and MinIO** containers (and real Chromium/Chrome via Playwright). The two AI tests (T12, T13) use a local mock Gemini server to reproduce failures; real AI output was checked separately in the browser.

- Raw backend test output: [`docs/evidence/test-output.txt`](./evidence/test-output.txt)
- Raw load test output: [`docs/evidence/load-test-output.txt`](./evidence/load-test-output.txt)
- Raw Playwright E2E output: [`docs/evidence/e2e-output.txt`](./evidence/e2e-output.txt)
- Browser screenshots: [`docs/evidence/01-auth-login.png`](./evidence/01-auth-login.png) through [`10-swagger-api-docs.png`](./evidence/10-swagger-api-docs.png)

## 1. Unit, Integration & Concurrency Tests (34 / 34 PASS)

> The runner also counts the load-test file, so the raw output shows 35. Tests reset the configured database and bucket: use separate test resources.

Execution command:
```bash
docker compose up -d --wait postgres redis minio
cd backend
npm test
```

| Test ID | Business Rule | Preconditions | Input | Expected Result | Actual Result | Status |
|---|---|---|---|---|---|---|
| **U1** | R4 | None | Valid PDF buffer, HTML string, truncated PDF, empty buffer | Valid PDF accepted; malformed buffers rejected | Valid=true; HTML/truncated/empty=false (1.2ms) | **PASS** |
| **U2** | R1 | None | DOI URL/prefix variants, arXiv URL/version variants (`v1`, `v2`) | Normalized canonical identifiers | `10.1145/3600006.3613165`, `2309.06180`, `1706.03762` | **PASS** |
| **U3** | R10 | None | Valid and invalid processing/reading state transitions | Valid transitions allowed; `UPLOADING->READY`, `METADATA_ONLY->READY` throw | All valid passed; all illegal rejected | **PASS** |
| **U4** | Citations | Paper object with partial metadata | BibTeX and RIS export calls | Valid formatted BibTeX (`@inproceedings`) and RIS (`TY - JOUR`) without fake fields | Exact formatted entries generated | **PASS** |
| **U5** | R4 / Worker | Generated 2-page sample PDF | `extractPdfContent(buffer)` via `pdfjs-dist` (`isEvalSupported: false`) | `pageCount=2`, extracted text, embedded title & authors | `pageCount=2`, text & metadata matched (74.3ms) | **PASS** |
| **U6** | Metrics / CORE | None | `classifyVenueRank()` across CORE A*/A/B/C venues, preprints, and unknown names | Accurate `A*`/`A`/`B`/`C` ranks; preprints & unknowns return `null` (never fabricated) | All known venues matched; arXiv/unknown returned `null` | **PASS** |
| **U7** | Metrics / ID | Sample PDF header text & titles | `extractIdentifiersFromText()` + `computeTitleSimilarity()` | Extracts canonical DOI & arXiv ID; blocks unrelated title matches | Extracted `10.1145/3600006.3613165` & `2309.06180`; false title score `< 0.3` | **PASS** |
| **U8-U12** | AI summary | Noisy, Korean and partial inputs | Text cleanup, JSON parsing, heading detection | References/noise removed, incomplete JSON handled, real headings kept | As expected | **PASS** |
| **U13** | AI trust | Real, invented and altered quotes | `verifyOutlookQuotes()` | Only quotes found in the paper are kept | As expected | **PASS** |
| **T1** | Auth | Clean DB, live PG/Redis/MinIO | `/api/health`, duplicate signup, bad password login, profile PATCH | `200 ok`, `409 DUPLICATE_EMAIL`, `401 INVALID_CREDENTIALS`, `200` updated | All responses matched exact status & error codes | **PASS** |
| **T2** | R2 | Alice owns paper; Bob is USER; Admin is ADMIN | Unauthenticated GET; Bob GET/PATCH/DELETE/Note on Alice's paper; USER vs ADMIN on `/api/admin/overview` | `401 UNAUTHENTICATED`, `403 FORBIDDEN` for Bob & non-admin, `200` for Admin | Exact status & `FORBIDDEN` enforced on every route | **PASS** |
| **T3** | R1 | Alice owns paper with DOI & arXiv ID | Alice re-adds same DOI / arXiv (`v3`); Bob adds same DOI / arXiv | Alice gets `409 DUPLICATE_PAPER`; Bob gets `201` | Alice blocked (`409`), Bob succeeded (`201`) | **PASS** |
| **T4** | R4 | Authenticated user | Upload HTML payload disguised as `evil.pdf` | `400 INVALID_PDF` | `400 INVALID_PDF` (17.5ms) | **PASS** |
| **T5** | R5 / FTS | Authenticated user + live BullMQ worker | Upload 2-page PDF with body token `QuantumTokenSpeculator`, wait for `READY`, FTS search, PDF stream as owner vs Bob | `PENDING -> READY`, `pdfVerified=true`, FTS returns paper, owner stream `200`, Bob stream `403` | Reached `READY`, `pageCount=2`, FTS matched, duplicate PDF blocked (`409`), Bob `403` | **PASS** |
| **T6** | R5 | Metadata-only paper (`pdf_verified=false`) | Direct SQL `UPDATE papers SET processing_status='READY'` | PostgreSQL constraint `23514` (`chk_papers_ready_requires_verified_pdf`) rejects update | Rejected with `23514` on `chk_papers_ready_requires_verified_pdf` | **PASS** |
| **T7** | R6 | Paper & Research Note at `version=1` | Update to `v2`, then PATCH again with stale `version=1` | First returns `200 (v2)`; stale returns `409 VERSION_CONFLICT` | Both paper and note returned `409 VERSION_CONFLICT` on stale version | **PASS** |
| **T8** | R8 | Collections `Root A -> Child B -> Grandchild C` | Reparent `A -> A` and `A -> C` | Both rejected with `409 COLLECTION_CYCLE` | Both rejected with `409 COLLECTION_CYCLE` | **PASS** |
| **T9** | R9 / R3 | `READY` paper with body token `UniqueTrashSearchTerm999` | Soft-delete → search → trash list → restore → search → permanent delete | Excluded from search when deleted; restored cleanly; permanent delete deletes MinIO object & reclaims quota | Search=0 when trashed, restored=1, MinIO `HeadObject=false`, `used_bytes` returned to exact baseline | **PASS** |
| **T10** | R10 | `READY` v1 paper | Call `/retry` on `READY`; upload v2 PDF; update reading progress; export citations; fetch dashboard | Retry rejected (`409 INVALID_STATE_TRANSITION`); v2 becomes `versionNumber=2` & `READY`; reading history & dashboard updated | All assertions passed (`versionNumber=2`, `progressPercent=100`, BibTeX/RIS valid) | **PASS** |
| **T11** | Metrics / R2 / Resilience | Local mock OpenAlex server + live worker | Upload PDF with DOI in text → auto-enrich; manual `/enrich` (owner vs Bob R2); filter `venueRank=A*` & sort `citations_desc`/`impact_desc`; simulate OpenAlex `503` outage | Auto-enriches `citationCount`, `venueIf2yr`, `venueRank='A*'`; Bob gets `403`; filtering/sorting exact; `503` outage still reaches `READY` with `null` metrics | All assertions passed (`citationCount=420`, `venueIf2yr=9.45`, `venueRank='A*'`, Bob `403`, offline PDF `READY`) | **PASS** |
| **T12** | AI summary / R2 | Mock Gemini server | Generate, re-read, concurrent requests, Bob access, `429`, daily limit | Cache reuse, one upstream call, Bob `403`, fallback model, extractive outline | As expected | **PASS** |
| **T13** | AI failures | Mock Gemini server | Truncated output, invalid key, dropped stream | Completed sections kept, auth error reported, retry succeeds | As expected | **PASS** |
| **C1** | R1 (Scen. #1) | Clean user library | Two simultaneous `POST /api/papers/upload` with identical PDF bytes (`Promise.all`) | Exactly one `201`, one `409 DUPLICATE_PAPER`, 1 DB row, quota charged once | Statuses `[201, 409]`, `DUPLICATE_PAPER`, `cnt=1`, exact quota | **PASS** |
| **C2** | R3 (Scen. #2) | Quota set to `used + 1.5 * fileSize` | Two simultaneous uploads of distinct PDFs (`Promise.all`) | Serialized via `storage_quotas FOR UPDATE`: one `201`, one `409 QUOTA_EXCEEDED`, `used <= quota` | Statuses `[201, 409]`, `QUOTA_EXCEEDED`, `used <= quota` | **PASS** |
| **C3** | R6 (Scen. #3) | Research note at `version=1` | Two simultaneous PATCH edits with `version=1` (`Promise.all`) | Exactly one `200 (v2)`, one `409 VERSION_CONFLICT` with `currentVersion=2` | Statuses `[200, 409]`, `VERSION_CONFLICT`, `currentVersion=2` | **PASS** |
| **C4** | R9 (Scen. #4) | `WORKER_TEST_DELAY_MS=450` | Upload PDF, then soft-delete paper 120ms later while worker is extracting | Worker detects `deleted_at IS NOT NULL` under `FOR UPDATE`, marks job `CANCELED`, does NOT set `READY` | `processing_status != 'READY'`, `pdf_verified=false`, job=`CANCELED` | **PASS** |
| **C5** | Scen. #5 | Fault injection flags | `FAIL_AFTER_MINIO_UPLOAD` (immediate compensation) + `FAIL_AFTER_MINIO_NO_COMPENSATE` + `reconcileStorageAndJobs(0)` | Compensation removes MinIO object & reclaims quota; reconciler cleans uncompensated hard-crash orphan & recalculates quota | Zero orphan MinIO objects, exact quota restored, retry upload succeeded | **PASS** |
| **C6** | R7 (Scen. #6) | `FAULT_INJECT=FAIL_WORKER_ONCE` | Upload PDF (attempt 1 crashes before DB commit, attempt 2 retries), then replay same job manually | Attempt 2 reaches `READY`; 3rd replay returns `SKIPPED (ALREADY_READY)` with zero duplicate audit rows | `status=COMPLETED`, `attempts=2`, replay=`SKIPPED: ALREADY_READY`, audit count unchanged | **PASS** |
| **C7** | R8 (Scen. #7) | Collections `CycleRace-A`, `CycleRace-B` | Simultaneous `PATCH A.parent=B` and `PATCH B.parent=A` (`Promise.all`) | Deterministic `ORDER BY id FOR UPDATE` prevents deadlock; one `200`, one `409 COLLECTION_CYCLE`, no DB cycle | Statuses `[200, 409]`, `COLLECTION_CYCLE`, DB verified cycle-free | **PASS** |
| **C8** | Outbox Recovery | `FAULT_INJECT=FAIL_BEFORE_REDIS_ENQUEUE` | Upload PDF: DB commits `PENDING` + `processing_jobs(QUEUED)` then crashes before Redis enqueue; run `reconcileStorageAndJobs(outboxDelaySeconds=0)` | Outbox Relay detects missed Redis job, re-enqueues via deterministic `idempotency_key`, worker promotes paper to `READY` | `outboxJobsRelayed >= 1`, paper reached `READY` (`pdfVerified=true`, 225ms) | **PASS** |

## 2. Basic Load Test

Execution command: `cd backend && npm run test:load`

- **Workload**: 200 mixed authenticated requests across FTS search, sorted pagination, dashboard aggregates, collections, and tags at concurrency = 20.
- **Result**:
  - Total requests: `200`
  - Failures: `0` (**0.00% error rate**)
  - Elapsed time: `0.68 s`
  - Throughput: **`294.4 req/s`**
  - Latency: **`p50 = 59.1 ms`**, **`p95 = 154.1 ms`**, **`p99 = 175.5 ms`**

## 3. End-to-End Browser Verification with Playwright (10 / 10 PASS)

Execution command: `node tools/run-e2e.mjs` (runs real Chrome against live Vite frontend, Express 5 API, BullMQ worker, PostgreSQL 16, Redis 7, and MinIO).

| Test ID | Business Rule / Feature | Verified Flow | Evidence Screenshot | Status |
|---|---|---|---|---|
| **E2E-1** | Auth | Login with demo account and load workspace | `docs/evidence/01-auth-login.png` | **PASS** |
| **E2E-2** | UI / Metrics | Render 3-pane library workspace with collection tree, CORE rank filter (`A*`), and citations sort | `docs/evidence/02-library-workspace.png` | **PASS** |
| **E2E-3** | Dashboard | Display KPIs, storage quota bar, collection counts, recent activity | `docs/evidence/03-dashboard.png` | **PASS** |
| **E2E-4** | PDF Viewer | Render multi-page PDF via PDF.js canvas and track reading page | `docs/evidence/04-pdf-viewer.png` | **PASS** |
| **E2E-5** | R1 / Worker / FTS | Upload PDF in UI → worker indexes body text → FTS finds paper → duplicate upload rejected with `[DUPLICATE_PAPER]` | `docs/evidence/05-duplicate-upload-r1.png` | **PASS** |
| **E2E-6** | R6 | Concurrent second-device edit triggers `409 VERSION_CONFLICT` warning banner & Reload Latest button in UI | `docs/evidence/06-note-conflict-r6.png` | **PASS** |
| **E2E-7** | R8 | Reparenting `Systems Research` under child `Operating Systems` rejected in UI with `[COLLECTION_CYCLE]` | `docs/evidence/07-collection-cycle-r8.png` | **PASS** |
| **E2E-8** | R9 | Soft-delete removes paper from FTS search immediately and moves it to Trash; restore succeeds | `docs/evidence/08-trash-soft-delete-r9.png` | **PASS** |
| **E2E-9** | UI / Citations | Toggle Dark Mode and inspect BibTeX citation export | `docs/evidence/09-dark-mode-citations.png` | **PASS** |
| **E2E-10** | OpenAPI 3.0 | Render interactive Swagger UI at `/api-docs` | `docs/evidence/10-swagger-api-docs.png` | **PASS** |
