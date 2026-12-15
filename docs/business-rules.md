# Business Rules & Concurrency Control Specification

All business rules are enforced in the **backend service layer and PostgreSQL schema** — never solely in the frontend UI.

## 1. Business Rules Matrix (R1–R10)

| ID | Rule | Enforcement Mechanism | Error Code | Verification Tests |
|---|---|---|---|---|
| **R1** | No duplicate paper in a user's library | Partial `UNIQUE` indexes on `papers` (`deleted_at IS NULL`): `(owner_id, normalized_doi)`, `(owner_id, normalized_arxiv_id)`, `(owner_id, file_sha256)`. Normalization strips URLs, prefixes, case, and arXiv version suffixes. | `409 DUPLICATE_PAPER` | `U2`, `T3`, `C1`, `E2E-5` |
| **R2** | Strict per-user ownership & RBAC | Every service checks `resource.owner_id === actor.id` inside the server before read/write/stream. Admin endpoints require `role === 'ADMIN'`. | `401 UNAUTHENTICATED`, `403 FORBIDDEN` | `T2` |
| **R3** | Storage usage cannot exceed user quota | `storage_quotas` row locked with `SELECT ... FOR UPDATE` before reserving bytes + DB `CHECK (used_bytes <= quota_bytes)`. | `409 QUOTA_EXCEEDED` | `C2`, `T9` |
| **R4** | Uploaded file must be a valid PDF within size limit | Multer byte limit (`MAX_FILE_SIZE_BYTES`) + synchronous magic-byte (`%PDF-`) & `%%EOF` check + worker `pdfjs-dist` parse with `isEvalSupported: false`. | `400 INVALID_PDF`, `413 FILE_TOO_LARGE` | `U1`, `T4` |
| **R5** | Paper cannot be `READY` without verified stored file | DB constraint `CHECK (processing_status <> 'READY' OR (current_version_id IS NOT NULL AND pdf_verified = TRUE))` + worker MinIO `HeadObject` & SHA-256 verification. | `23514` / `FAILED` | `T5`, `T6` |
| **R6** | Concurrent edits must not silently overwrite each other | Optimistic locking via `version` column on `papers` and `research_notes` (`WHERE id = $1 AND owner_id = $2 AND version = $3`). | `409 VERSION_CONFLICT` | `T7`, `C3`, `E2E-6` |
| **R7** | Re-executing background jobs must not duplicate data | `processing_jobs.idempotency_key` (`UNIQUE`), deterministic BullMQ `jobId`, and worker state guard (`version.status === 'READY' -> SKIP`). | Idempotent no-op | `C6` |
| **R8** | No cycles in hierarchical collections | DB `CHECK (parent_id <> id)` + deterministic row lock (`SELECT ... FROM collections WHERE owner_id = $1 ORDER BY id FOR UPDATE`) + PostgreSQL `WITH RECURSIVE` ancestor cycle check. | `409 COLLECTION_CYCLE` | `T8`, `C7`, `E2E-7` |
| **R9** | Soft-deleted papers excluded from normal search/lists | `deleted_at IS NULL` enforced across list, FTS search, dashboard, collection counts, and worker commit check. | `404 NOT_FOUND` | `T9`, `C4`, `E2E-8` |
| **R10** | Status & version transitions follow defined rules | Explicit state transition table (`PROCESSING_TRANSITIONS`) + `SELECT ... FROM papers FOR UPDATE` for monotonic `version_number` (`UNIQUE (paper_id, version_number)`). | `409 INVALID_STATE_TRANSITION` | `U3`, `T10` |

## 2. Concurrency & Consistency Scenarios (1–7)

| # | Scenario | Locking / Consistency Strategy | Verified By |
|---|---|---|---|
| **1** | Two simultaneous requests upload the same PDF | Phase 1 DB transaction inserts `file_sha256`; PostgreSQL partial `UNIQUE` index rejects the second request (`23505 -> 409 DUPLICATE_PAPER`) and rolls back its quota reservation before MinIO upload. | `C1` |
| **2** | Two simultaneous uploads risk exceeding quota | Both serialize on `SELECT quota_bytes, used_bytes FROM storage_quotas WHERE user_id = $1 FOR UPDATE`. Only one succeeds; the second receives `409 QUOTA_EXCEEDED`. | `C2` |
| **3** | Two devices edit the same research note concurrently | Both send `version = 1`. First updates to `version = 2`; second updates 0 rows and receives `409 VERSION_CONFLICT` with latest server note. | `C3`, `E2E-6` |
| **4** | User soft-deletes paper while worker is processing PDF | Worker re-locks `papers` row `FOR UPDATE` before committing `READY`. Detecting `deleted_at IS NOT NULL`, it cancels the job (`CANCELED`) and refuses to promote the paper to `READY`. | `C4` |
| **5** | Failure after MinIO save before DB commit | Immediate compensation deletes the MinIO object, removes provisional `UPLOADING` paper, and reclaims quota (`C5a`). For hard crashes bypassing compensation, `reconcileStorageAndJobs()` cleans up stale uploads/orphans and recalculates quotas (`C5b`). | `C5` |
| **6** | Background job retried multiple times | Failed attempt rolls back DB commit; BullMQ retries with exponential backoff (`attempts: 3`) until `READY`. Subsequent replays hit `ALREADY_READY` guard with zero duplicate audit logs or rows. | `C6` |
| **7** | Two simultaneous requests change collection hierarchy (`A->B` and `B->A`) | Both lock all collections of the user in deterministic `ORDER BY id ASC FOR UPDATE` order (preventing deadlocks). The first commits; the second's recursive CTE sees the updated parent link and rejects with `409 COLLECTION_CYCLE`. | `C7` |
