# ResearchHub REST API Specification

Interactive OpenAPI 3.0 documentation is mounted live at `/api-docs` (JSON spec at `/api-docs.json`).

## 1. Unified Error Envelope

All non-2xx responses use a single predictable JSON shape:

```json
{
  "code": "VERSION_CONFLICT",
  "message": "This resource was modified by another session. Reload the latest version before saving.",
  "details": { "currentVersion": 2 }
}
```

| HTTP Status | Error Codes |
|---|---|
| `400` | `VALIDATION`, `INVALID_PDF` |
| `401` | `UNAUTHENTICATED`, `TOKEN_EXPIRED`, `INVALID_CREDENTIALS` |
| `403` | `FORBIDDEN` |
| `404` | `NOT_FOUND` |
| `409` | `DUPLICATE_EMAIL`, `DUPLICATE_PAPER`, `QUOTA_EXCEEDED`, `VERSION_CONFLICT`, `INVALID_STATE_TRANSITION`, `COLLECTION_CYCLE`, `DUPLICATE_COLLECTION`, `DUPLICATE_TAG`, `DUPLICATE_RELATION` |
| `413` | `FILE_TOO_LARGE` |
| `429` | `RATE_LIMITED` |
| `502` | `EXTERNAL_LOOKUP_FAILED` |
| `500` | `INTERNAL` |

## 2. Endpoints Overview

### System & Auth
| Method | Path | Auth | Description |
|---|---|---|---|
| `GET` | `/api/health` | Public | Checks PostgreSQL, Redis, and MinIO readiness |
| `POST` | `/api/auth/signup` | Public | Register account + initialize `storage_quotas` |
| `POST` | `/api/auth/login` | Public | Authenticate and return JWT bearer token |
| `POST` | `/api/auth/logout` | User | Record logout audit event |
| `GET` | `/api/auth/me` | User | Profile + live storage quota |
| `PATCH` | `/api/auth/me` | User | Update name, language (`ko`/`en`), or password |

### Papers & PDF Storage
| Method | Path | Auth | Description |
|---|---|---|---|
| `GET` | `/api/papers` | Owner | Full-text search + filter (`year`, `venue`, `venueRank`, `collectionId`, `tagId`, `readingStatus`, `favorite`) + sort (`newest`, `citations_desc`, `impact_desc`, `rank_desc`, etc.) + pagination (excludes trashed papers) |
| `GET` | `/api/papers/trash` | Owner | List soft-deleted papers |
| `POST` | `/api/papers` | Owner | Manual metadata creation (`METADATA_ONLY`) |
| `POST` | `/api/papers/import` | Owner | Import metadata from Crossref (DOI) or arXiv ID |
| `POST` | `/api/papers/upload` | Owner | Upload 1–10 PDFs (`multipart/form-data`, field `files`) |
| `GET` | `/api/papers/:id` | Owner | Full paper details, versions, collections, tags, reading progress |
| `PATCH` | `/api/papers/:id` | Owner | Update metadata (requires `version` for R6 optimistic locking) |
| `POST` | `/api/papers/:id/favorite` | Owner | Toggle favorite flag |
| `POST` | `/api/papers/:id/versions` | Owner | Upload a new PDF version (monotonic `version_number`) |
| `POST` | `/api/papers/:id/retry` | Owner | Retry `FAILED` background job (`FAILED -> PENDING`) |
| `POST` | `/api/papers/:id/enrich` | Owner | Auto-fetch academic metrics (OpenAlex citation count, 2yr mean citedness) & CORE venue rank |
| `GET` | `/api/papers/:id/summary?lang=ko` | Owner | Saved AI summary (`ko`/`en`/`vi`), limitations, future work and daily quota; never calls the AI |
| `POST` | `/api/papers/:id/summary`, `/summary/stream` | Owner | Generate a summary (`{ language, force }`); `/stream` sends SSE `partial`, `done` and `error` events |
| `GET` | `/api/papers/:id/pdf` | Owner | Stream PDF inline for PDF.js viewer (`?versionId=...`) |
| `GET` | `/api/papers/:id/download` | Owner | Download PDF as attachment |
| `DELETE` | `/api/papers/:id` | Owner | Soft-delete paper (moves to Trash, cancels active jobs) |
| `POST` | `/api/papers/:id/restore` | Owner | Restore from Trash (checks R1 uniqueness) |
| `DELETE` | `/api/papers/:id/permanent` | Owner | Permanently delete paper, MinIO objects, and reclaim quota |

### Reading, Notes, Collections, Tags, Relations, Citations, Dashboard & Admin
| Method | Path | Auth | Description |
|---|---|---|---|
| `PUT` | `/api/papers/:id/reading` | Owner | Update reading status (`UNREAD`/`READING`/`COMPLETED`), page, progress % |
| `GET` | `/api/reading/history` | Owner | Paginated chronological reading history |
| `GET/POST` | `/api/papers/:id/notes` | Owner | List / create structured + Markdown research notes |
| `PATCH/DELETE` | `/api/notes/:id` | Owner | Update (R6 `version` required) / delete research note |
| `GET/POST` | `/api/collections` | Owner | List flat + tree / create collection |
| `PATCH/DELETE` | `/api/collections/:id` | Owner | Edit / move (R8 cycle-safe under lock) / delete collection |
| `POST/DELETE` | `/api/collections/:id/papers(/:paperId)` | Owner | Add / remove paper membership |
| `GET/POST` | `/api/tags` | Owner | List / create user tags |
| `POST/DELETE` | `/api/papers/:id/tags(/:tagId)` | Owner | Attach / detach paper tags |
| `GET/POST` | `/api/papers/:id/relations` | Owner | List / link related papers (`CITES`, `EXTENDS`, `CONTRADICTS`, `SURVEYS`, `RELATED`) |
| `DELETE` | `/api/relations/:id` | Owner | Remove paper relation |
| `GET` | `/api/papers/:id/citation?format=bibtex\|ris` | Owner | Single-paper BibTeX or RIS citation |
| `POST` | `/api/citations/export` | Owner | Bulk BibTeX or RIS export (`{ paperIds, format }`) |
| `GET` | `/api/dashboard` | Owner | Personal research dashboard KPIs, storage usage, activity |
| `GET` | `/api/admin/overview` | Admin | System-wide metrics |
| `GET` | `/api/admin/audit-logs` | Admin | Paginated audit trail |
| `POST` | `/api/admin/reconcile` | Admin | Trigger PostgreSQL ↔ MinIO reconciliation |
