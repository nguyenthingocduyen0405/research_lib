# ResearchHub Detailed Design

## 1. Entity-Relationship Diagram (ERD)

```mermaid
erDiagram
    users ||--|| storage_quotas : has
    users ||--o{ papers : owns
    users ||--o{ collections : owns
    users ||--o{ tags : owns
    users ||--o{ research_notes : writes
    users ||--o{ audit_logs : performs

    papers ||--o{ paper_versions : has
    paper_files ||--o{ paper_versions : backs
    papers ||--o{ paper_authors : has
    authors ||--o{ paper_authors : credited_in
    papers ||--|| reading_progress : tracks
    papers ||--o{ reading_history : logs
    papers ||--o{ research_notes : has
    papers ||--o{ processing_jobs : queued_for
    papers ||--o{ paper_relations : links

    collections ||--o{ collections : parent_of
    collections ||--o{ collection_papers : contains
    papers ||--o{ collection_papers : belongs_to

    tags ||--o{ paper_tags : applied_to
    papers ||--o{ paper_tags : tagged_with
```

### Schema Normalization & Indexing Summary

| Table | Primary Responsibility | Key Constraints & Indexes |
|---|---|---|
| `users` | Accounts, roles (`USER`, `ADMIN`), language | `UNIQUE (email)`, `CHECK (role IN ('USER','ADMIN'))` |
| `storage_quotas` | Per-user storage limit & live usage | `PK (user_id)`, `CHECK (used_bytes >= 0 AND used_bytes <= quota_bytes)` |
| `papers` | Core metadata, FTS vector, optimistic lock `version`, soft delete | Partial `UNIQUE` on `(owner_id, normalized_doi)`, `(owner_id, normalized_arxiv_id)`, `(owner_id, file_sha256)` where `deleted_at IS NULL`; `CHECK (processing_status <> 'READY' OR (current_version_id IS NOT NULL AND pdf_verified = TRUE))`; `GIN (search_vector)` |
| `authors` / `paper_authors` | Normalized author directory + ordered authorship | `UNIQUE (normalized_name)`, `PK (paper_id, author_id)` |
| `paper_files` | Physical MinIO object tracking & verification | `UNIQUE (storage_key)`, `storage_verified BOOLEAN`, `upload_state` |
| `paper_versions` | Versioned PDF history per paper | `UNIQUE (paper_id, version_number)` |
| `collections` / `collection_papers` | Hierarchical collections & M:N paper membership | `CHECK (parent_id <> id)`, partial unique root/child names per owner |
| `tags` / `paper_tags` | Per-user tags & M:N paper tagging | `UNIQUE (owner_id, normalized_name)` |
| `reading_progress` / `reading_history` | Current reading state + chronological audit of reading sessions | `CHECK (status IN ('UNREAD','READING','COMPLETED'))`, `CHECK (progress_percent BETWEEN 0 AND 100)` |
| `research_notes` | Structured 8-field + Markdown research notes | `version INT` for optimistic locking (R6) |
| `paper_relations` | Directed semantic links between papers with reason | `CHECK (source_paper_id <> target_paper_id)`, `UNIQUE (owner_id, source_paper_id, target_paper_id)` |
| `processing_jobs` | Idempotent worker job ledger | `UNIQUE (idempotency_key)` |
| `audit_logs` | Immutable action trace (`before_state`, `after_state`, `reason`) | `actor_id ON DELETE SET NULL` |

## 2. State Machines

### 2.1 Document Processing State Machine (`papers.processing_status`)

Strictly separated from the user's reading progress.

```mermaid
stateDiagram-v2
    [*] --> METADATA_ONLY : Manual or DOI/arXiv import (no PDF)
    [*] --> UPLOADING : PDF upload initiated
    METADATA_ONLY --> UPLOADING : Attach first PDF
    UPLOADING --> PENDING : MinIO PutObject + DB commit
    UPLOADING --> FAILED : Uncompensated upload failure
    PENDING --> PROCESSING : Worker claims job
    PROCESSING --> READY : MinIO HeadObject + SHA256 + PDF.js verified
    PROCESSING --> FAILED : Parse/integrity error or retries exhausted
    FAILED --> PENDING : User retries processing (POST /retry)
    READY --> UPLOADING : Upload new version (v2+)
```

### 2.2 Reading State Machine (`reading_progress.status`)

```mermaid
stateDiagram-v2
    [*] --> UNREAD
    UNREAD --> READING : Open PDF / page > 1 / manual set
    READING --> COMPLETED : Reach final page / manual set (progress=100%)
    UNREAD --> COMPLETED : Manual mark completed
    COMPLETED --> READING : Re-reading
    READING --> UNREAD : Reset reading state
    COMPLETED --> UNREAD : Reset reading state
```

## 3. Explicit Design Policies (Q1–Q7)

| ID | Design Question | Policy Decision |
|---|---|---|
| **Q1** | Can a DOI/arXiv imported paper without a PDF be marked `READY`? | **No.** It stays in `METADATA_ONLY` until a PDF is uploaded and verified by the worker, keeping Rule R5 (`READY` requires verified stored file) airtight at the DB constraint level. |
| **Q2** | Can two different users upload the same paper (same DOI or PDF SHA-256)? | **Yes.** Duplicate uniqueness (R1) is scoped per `owner_id`, because each user manages a private personal library. |
| **Q3** | Can a soft-deleted paper block uploading a fresh copy with the same DOI/SHA-256? | **No.** Partial unique indexes apply only where `deleted_at IS NULL`. Restoring a trashed paper while an identical active paper exists is blocked with `409 DUPLICATE_PAPER`. |
| **Q4** | What happens to a paper's storage quota when soft-deleted vs permanently deleted? | Soft-delete retains the MinIO file and quota allocation so instant restore is guaranteed. Permanent delete commits PostgreSQL metadata removal and `used_bytes` reclamation in a DB transaction, then deletes MinIO objects post-commit; any transient MinIO deletion failure is resolved by periodic reconciliation (`reconcileStorageAndJobs`). |
| **Q5** | What happens when a parent collection is deleted? | Direct child collections are safely re-parented to the deleted collection's parent (preserving hierarchy without orphaning or deleting papers). |
| **Q6** | How are concurrent edits on papers and notes handled? | Optimistic locking (`version` integer). Clients must send the `version` they loaded; stale writes receive `409 VERSION_CONFLICT` with the server's current state. |
| **Q7** | What happens if metadata extraction from Crossref/arXiv/PDF lacks fields (e.g., abstract or year)? | Missing fields remain empty/`null`. The system **never** generates synthetic or placeholder metadata; users can manually fill or edit any field. |
