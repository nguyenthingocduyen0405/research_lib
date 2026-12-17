# ResearchHub Deployment Guide (Docker Compose & JCloud)

## 1. Local Development Setup

### Prerequisites
- Node.js 22+ (tested on Node.js 24)
- Docker & Docker Compose

### Steps
```bash
# 1. Start infrastructure containers (PostgreSQL 16, Redis 7, MinIO)
docker compose up -d postgres redis minio

# 2. Configure backend environment
cp backend/.env.example backend/.env
# IMPORTANT: Replace JWT_SECRET with a 32+ character random key

# 3. Install dependencies, initialize schema + seed data
cd backend
npm install
npm run db:reset

# 4. Run API server and background worker in separate terminals
npm start
# In another terminal:
npm run worker

# 5. Start Vue 3 frontend dev server
cd ../frontend
npm install
npm run dev
```

- Frontend Dev URL: `http://localhost:5173`
- Backend API URL: `http://127.0.0.1:8000`
- Swagger UI: `http://127.0.0.1:8000/api-docs`
- MinIO Console: `http://127.0.0.1:9001`

## 2. Full Stack Deployment with Docker Compose

All 7 services (`postgres`, `redis`, `minio`, `backend`, `worker`, `frontend`, `nginx`) run behind a single same-origin nginx gateway with persistent volumes and health checks.

```bash
# 1. Prepare production environment secrets (never commit .env to Git!)
cp .env.example .env
# Generate strong random secrets for POSTGRES_PASSWORD, MINIO_ROOT_PASSWORD, JWT_SECRET:
# openssl rand -hex 32

# 2. Build and start all services
docker compose up -d --build

# 3. Run database schema migration (and optionally seed demo data)
docker compose exec backend npm run db:migrate
# Optional for demo:
# docker compose exec -e SEED_USER_PASSWORD=... -e SEED_ADMIN_PASSWORD=... backend npm run db:seed

# 4. Verify health from outside container
curl http://127.0.0.1:8080/api/health
```

## 3. Deploying on JCloud (Ubuntu 24.04 VM)

1. Provision an Ubuntu 24.04 instance on JCloud and open the assigned external TCP port (e.g., `80` or assigned JCloud port mapped to `NGINX_PORT`).
2. Install Docker Engine & Docker Compose plugin:
   ```bash
   curl -fsSL https://get.docker.com | sh
   sudo usermod -aG docker $USER
   ```
3. Clone the repository and configure `.env`:
   ```bash
   git clone <repository-url> researchhub
   cd researchhub
   cp .env.example .env
   ```
   Edit `.env`:
   - Set unique random values for `POSTGRES_PASSWORD`, `MINIO_ROOT_PASSWORD`, `JWT_SECRET`.
   - Set `NGINX_PORT` to the exposed JCloud port (e.g., `80` or `23101`).
   - Do **not** bind PostgreSQL/Redis/MinIO ports publicly on JCloud; keep only nginx exposed (or restrict via UFW firewall).
4. Start with `restart: unless-stopped` (already configured in `docker-compose.yml`, ensuring services automatically recover across VM reboots):
   ```bash
   docker compose up -d --build
   docker compose exec backend npm run db:migrate
   ```
5. Enable HTTPS with Let's Encrypt / Certbot if a custom domain is attached to the JCloud IP, updating `deploy/nginx.conf` to terminate TLS on port `443`.
6. Schedule periodic reconciliation via cron or rely on the worker's built-in 15-minute reconciliation loop (`backend/src/worker.js`) / `POST /api/admin/reconcile`.
