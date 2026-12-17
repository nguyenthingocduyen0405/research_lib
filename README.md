# ResearchHub — Personal Research Paper Management System (개인 연구 논문 관리 웹서비스)

ResearchHub is a full-stack academic research paper management web service designed as a **Modular Monolith + Background Worker** system with strict server-side business rules (**R1–R10**), transactional concurrency control, PostgreSQL Full-Text Search, MinIO object storage, BullMQ async PDF processing, and an in-browser PDF.js workspace.

## Core Capabilities

- **User Management & Isolation**: JWT + bcrypt authentication, `USER` / `ADMIN` RBAC, strict per-user resource ownership (`R2`), profile & KO/EN language settings.
- **Paper & PDF Management**: Single/multi PDF upload, Crossref (DOI) & arXiv API metadata import (never fabricates fake metadata), in-browser **PDF.js** viewer with automatic page tracking, PDF download, multi-version PDF history (`v1, v2, ...`), soft-delete Trash & restore (`R9`), permanent delete with quota reclamation & reconciliation (`R3`), and duplicate detection (`R1`).
- **AI Section Summary**: The PDF viewer shows a side pane with a section-by-section summary plus the limitations and future work stated by the authors (each with a verified quote) in the selected UI language (KO/EN/VI), streamed from Gemini and cached in PostgreSQL. Without `GEMINI_API_KEY`, or during an API outage, it falls back to an untranslated outline extracted from the PDF.
- **Background PDF Pipeline**: Redis + BullMQ worker verifies MinIO object integrity (`HeadObject` + SHA-256), safely parses PDFs via `pdfjs-dist` (`isEvalSupported: false`), extracts page counts/text/embedded metadata, updates PostgreSQL `tsvector` + GIN search index, enforces `UPLOADING → PENDING → PROCESSING → READY | FAILED` (`R5`, `R7`, `R10`), and includes compensation + storage reconciliation.
- **Organization & Research Notes**: Hierarchical collections with concurrency-safe cycle prevention (`R8`), tags, favorites, reading status (`UNREAD / READING / COMPLETED`) & reading history, structured 8-field + Markdown research notes with optimistic locking (`R6`), paper relations, BibTeX & RIS single/bulk citation export, and a personal research dashboard.
- **API Docs & UI**: Interactive OpenAPI 3.0 Swagger UI at `/api-docs`, Zotero/Notion-inspired 3-pane Vue 3 + TypeScript UI, Dark/Light mode, KO/EN bilingual support.

## Project Structure

```text
research_lib/
├── backend/                # Express 5 API + BullMQ Worker + PostgreSQL schema & tests
│   ├── src/
│   │   ├── config/         # Environment & fault-injection configuration
│   │   ├── db/             # schema.sql, pool.js, migrate.js, seed.js, reset.js
│   │   ├── docs/           # OpenAPI 3.0 specification
│   │   ├── middleware/     # JWT auth, RBAC, unified error handler
│   │   ├── routes/         # REST API routers
│   │   ├── services/       # Core business logic, storage, queue, worker, reconciler
│   │   ├── utils/          # Normalizers, state machine, citation exporters, PDF builder
│   │   ├── app.js          # Express 5 application factory
│   │   ├── server.js       # HTTP server entrypoint
│   │   └── worker.js       # BullMQ background worker entrypoint
│   └── test/               # Unit, Integration, Concurrency/Fault-Injection & Load tests
├── frontend/               # Vue 3 + TypeScript + Vite + PDF.js SPA
├── deploy/                 # Production nginx reverse proxy configuration
├── tools/                  # Playwright E2E test suite & screenshot runner
├── docs/                   # Architecture, Design, Business Rules, API, Testing, Report & Evidence
├── docker-compose.yml      # Full 7-service stack (Postgres, Redis, MinIO, API, Worker, FE, nginx)
└── .env.example            # Environment variable template
```

## Quick Start (Local Development)

```bash
# 1. Start PostgreSQL 16, Redis 7, and MinIO
docker compose up -d --wait postgres redis minio

# 2. Configure backend environment
cp backend/.env.example backend/.env
# Edit backend/.env and set a strong random JWT_SECRET
# Optional: set GEMINI_API_KEY (https://aistudio.google.com/apikey) to enable AI summaries

# 3. Install dependencies, migrate schema, and seed sample research library
cd backend
npm install
npm run db:reset

# 4. Run API server and background worker (in two terminals)
npm start       # http://127.0.0.1:8000 (Swagger UI: /api-docs)
npm run worker  # BullMQ PDF processing worker

# 5. Start Vue 3 frontend (in a third terminal)
cd ../frontend
npm install
npm run dev     # http://localhost:5173
```

**Seeded Demo Accounts** — no password is stored in this repository. Set `SEED_USER_PASSWORD` and `SEED_ADMIN_PASSWORD` in `backend/.env` before `npm run db:reset`; if they are empty, random passwords are generated and printed once in the terminal.
- Researcher (Alice): `alice@researchhub.dev` (`SEED_USER_PASSWORD`)
- Researcher (Bob, for cross-user isolation check): `bob@researchhub.dev` (`SEED_USER_PASSWORD`)
- Administrator: `admin@researchhub.dev` (`SEED_ADMIN_PASSWORD`)

Test account passwords for the deployed service are provided only in the LMS submission.

## Full Stack Deployment (Docker Compose / JCloud)

```bash
cp .env.example .env
# Generate strong random passwords and JWT_SECRET before deploying
docker compose up -d --build
docker compose exec backend npm run db:migrate
curl http://127.0.0.1:8080/api/health
```

See [`docs/deployment.md`](./docs/deployment.md) for JCloud Ubuntu 24.04 deployment instructions.

## Running Automated Verification

```bash
# Unit (13) + Integration (13) + Concurrency/Fault-Injection/Outbox (8) + Load (1) = 35 tests
# WARNING: tests drop all tables and empty the MinIO bucket configured in backend/.env.
# Point DATABASE_URL, REDIS_URL and MINIO_BUCKET at separate test resources to keep your data.
cd backend
npm test

# Basic Load Test (200 concurrent requests across search, dashboard, collections)
npm run test:load

# Playwright Chrome E2E Suite (10 scenarios + screenshots into docs/evidence/)
cd ../tools
npm install
node run-e2e.mjs
```

## Documentation

- [Architecture (`docs/architecture.md`)](./docs/architecture.md)
- [Detailed Design & ERD (`docs/design.md`)](./docs/design.md)
- [Business Rules & Concurrency Control (`docs/business-rules.md`)](./docs/business-rules.md)
- [REST API Specification (`docs/api.md`)](./docs/api.md)
- [Testing & Verification Results (`docs/testing.md`)](./docs/testing.md)
- [Deployment Guide (`docs/deployment.md`)](./docs/deployment.md)
- [Known Limitations & Roadmap (`docs/limitations.md`)](./docs/limitations.md)
- [Korean Term Project Report (`docs/report-ko.md`)](./docs/report-ko.md)
