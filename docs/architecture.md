# ResearchHub System Architecture

## 1. Architectural Style: Modular Monolith + Background Worker

ResearchHub adopts a **Modular Monolith** API server paired with a dedicated **Background Worker** process, avoiding premature microservices or Kubernetes complexity while maintaining strict separation of concerns and horizontal scalability for heavy PDF jobs.

```mermaid
flowchart LR
    Browser["Vue 3 + TS SPA (PDF.js Viewer)"]
    Nginx["nginx Reverse Proxy (Same-Origin)"]
    API["Express 5 API Server (Modular Monolith)"]
    Worker["Background Worker (BullMQ Consumer)"]
    PG[("PostgreSQL 16 (Relational + FTS GIN)")]
    Redis[("Redis 7 (BullMQ Queue)")]
    MinIO[("MinIO Object Storage (PDF Binaries)")]
    Ext["Crossref & arXiv Official APIs"]

    Browser -->|HTTP /api, /api-docs| Nginx
    Nginx -->|/api/*| API
    Nginx -->|Static SPA| Browser
    API -->|SQL Transactions & Row Locks| PG
    API -->|PutObject / GetObject Stream| MinIO
    API -->|Enqueue Deduplicated Job| Redis
    API -->|DOI / arXiv Lookup| Ext
    Redis -->|Dequeue & Retry| Worker
    Worker -->|HeadObject / GetObject| MinIO
    Worker -->|Verify, Extract & Index FTS| PG
```

## 2. Layer Responsibilities

| Component | Technology | Responsibility |
|---|---|---|
| **Frontend** | Vue 3, TypeScript, Vite, PDF.js, marked + DOMPurify | Academic 3-pane workspace (collections/tags sidebar, paper list, detail inspector), in-browser PDF viewer with page tracking, structured Markdown notes, dark/light theme, KO/EN i18n. Calls same-origin `/api`. |
| **Reverse Proxy** | nginx 1.27 | Serves built SPA assets and proxies `/api/*` and `/api-docs` to the Express 5 API on the same origin (eliminating CORS fragility in production/JCloud). |
| **Backend API** | Node.js, Express 5, Multer, JWT, bcryptjs | Authentication, ownership & role authorization, synchronous PDF header validation, business rule enforcement (R1–R10), optimistic locking, row-level locking, OpenAPI 3.0 Swagger UI. |
| **Background Worker** | Node.js, BullMQ, `pdfjs-dist` (legacy Node build) | Asynchronous MinIO verification (`HeadObject` + SHA-256 check), safe PDF parsing (`isEvalSupported: false`), page count & text extraction, PostgreSQL Full-Text Search indexing, state machine transitions, periodic storage reconciliation. |
| **Database** | PostgreSQL 16 | Authoritative metadata, constraints, partial UNIQUE indexes, `CHECK` constraints, transactional row locks (`FOR UPDATE`), `tsvector` + GIN Full-Text Search, audit logs. |
| **Object Storage** | MinIO (S3-compatible) | Stores raw PDF binaries versioned under `users/{userId}/papers/{paperId}/v{version}/{uuid}.pdf`. |
| **Task Queue** | Redis 7 + BullMQ | Reliable asynchronous job queue with deterministic `jobId` deduplication, exponential backoff retries, and stalled-job recovery. |

## 3. Key Technical Decisions

1. **Pure Node.js `pdfjs-dist` in Worker (instead of Python/PyMuPDF subprocess)**
   - **Rationale**: Both the frontend PDF viewer and backend worker share Mozilla's battle-tested `pdfjs-dist` engine with `isEvalSupported: false` (never executing embedded PDF JavaScript). This eliminates dual-runtime container bloat and native wheel/C-ABI failures across Windows development and Linux JCloud deployment while extracting text, page counts, and real embedded PDF metadata reliably.
2. **PostgreSQL + MinIO Consistency Strategy (Honest Non-Atomic Boundary)**
   - PostgreSQL and MinIO do **not** share a distributed 2PC transaction.
   - ResearchHub uses a **Two-Phase State + Compensation + Reconciliation** design:
     1. **Phase 1 (DB Transaction)**: Lock `storage_quotas` row `FOR UPDATE`, reserve `used_bytes`, insert paper in `UPLOADING` state (`pdf_verified = FALSE`), insert `paper_files` in `RESERVED` state. Any duplicate (R1) or quota overflow (R3) fails atomically *before* touching MinIO.
     2. **Binary Write**: Upload PDF to MinIO (`PutObject`).
     3. **Phase 2 (DB Transaction)**: Mark `paper_files.upload_state = 'STORED'`, transition `UPLOADING → PENDING`, record `processing_jobs`.
     4. **Immediate Compensation**: If MinIO upload or Phase 2 DB commit fails, the API deletes the MinIO object, removes the provisional `UPLOADING` paper, and reclaims reserved quota.
     5. **Reconciliation (`reconcileStorageAndJobs`)**: Handles hard process crashes where immediate compensation could not run — sweeps stale `RESERVED`/`UPLOADING` entries, deletes unreferenced MinIO objects past grace period, marks timed-out `PROCESSING` jobs as `FAILED`, and recalculates `storage_quotas.used_bytes` from authoritative DB rows.
3. **Future Extension Points (AI-Ready without Premature Complexity)**
   - `paper_versions.extracted_text` and `papers.full_text` already persist clean page-extracted text ready for future pgvector semantic embeddings, local LLM summarization workers, or PaperAgent integration via new BullMQ queues without altering the core schema.
