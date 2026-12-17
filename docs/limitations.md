# Known Limitations & Future Improvements

| Area | Current Limitation | Rationale / Planned Improvement |
|---|---|---|
| **JWT Token Revocation** | `POST /api/auth/logout` logs an audit event and clears the browser's JWT, but does not maintain a server-side token blocklist. | Acceptable for MVP stateless JWT design; in production, add short-lived access tokens + Redis-backed refresh token rotation/revocation. |
| **PostgreSQL ↔ MinIO Atomicity** | PostgreSQL and MinIO do not participate in a 2PC distributed transaction. | Explicitly handled via **Two-Phase State + Compensation + Reconciliation** (`reconcileStorageAndJobs`). An uncompensated hard crash leaves an orphan file until the reconciliation loop sweeps it. |
| **Scanned Image-Only PDFs (OCR)** | Text extraction via `pdfjs-dist` extracts selectable embedded PDF text layers, not rasterized scans. | Adding an optional OCR worker stage (e.g., Tesseract) as a separate BullMQ queue can extend text extraction without changing core schema. |
| **External Crossref / arXiv Availability** | DOI/arXiv import relies on live public Crossref/arXiv endpoints (8-second timeout). | When external APIs fail or omit fields, ResearchHub never fabricates fake metadata and lets the user enter/edit metadata manually. |
| **Admin Web Console** | Admin endpoints (`/api/admin/overview`, `/api/admin/audit-logs`, `/api/admin/reconcile`) are fully implemented and RBAC-protected at the API level, without a dedicated Admin UI screen. | Prioritized the core researcher workspace; Admin UI can consume these existing endpoints directly. |
| **HTTPS in Local/JCloud IP Environments** | Default nginx configuration serves HTTP on port 80/8080 when no TLS certificate or domain is provisioned. | Production deployment with a domain must terminate TLS via Certbot/Let's Encrypt so JWT tokens and credentials are encrypted in transit. |
| **AI Summary Accuracy** | The server checks that each limitation/future-work quote exists in the paper, but cannot prove the AI interpreted it correctly; results can vary slightly between runs. | Let users correct or flag items. |
| **External AI Dependency** | Summaries rely on the Gemini API. Overload can add 10-20+ seconds, and papers over 120,000 characters are partly omitted (shown in the UI). | Retry, fallback model and extractive outline already exist; chunked summaries could cover very long papers. |
| **Semantic Search & Citation Graph** | Not implemented. | `papers.full_text` and `paper_relations` are already stored for a future `pgvector` extension. |
