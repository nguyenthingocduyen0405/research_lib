-- ResearchHub PostgreSQL 16 Schema
-- Enforces business rules R1-R10 at the database level via constraints, partial unique indexes, and triggers.

CREATE TABLE IF NOT EXISTS users (
  id BIGSERIAL PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'USER' CHECK (role IN ('USER', 'ADMIN')),
  preferred_language TEXT NOT NULL DEFAULT 'ko' CHECK (preferred_language IN ('ko', 'en', 'vi')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Non-destructive constraint update for existing deployments to support ko, en, vi
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'users_preferred_language_check'
  ) THEN
    ALTER TABLE users DROP CONSTRAINT users_preferred_language_check;
  END IF;
  ALTER TABLE users
    ADD CONSTRAINT users_preferred_language_check
    CHECK (preferred_language IN ('ko', 'en', 'vi'));
END $$;

CREATE TABLE IF NOT EXISTS storage_quotas (
  user_id BIGINT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  quota_bytes BIGINT NOT NULL DEFAULT 524288000 CHECK (quota_bytes > 0),
  used_bytes BIGINT NOT NULL DEFAULT 0 CHECK (used_bytes >= 0 AND used_bytes <= quota_bytes),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS papers (
  id BIGSERIAL PRIMARY KEY,
  owner_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  abstract TEXT NOT NULL DEFAULT '',
  publication_year INT CHECK (publication_year IS NULL OR (publication_year BETWEEN 1800 AND 2100)),
  venue TEXT NOT NULL DEFAULT '',
  doi TEXT,
  normalized_doi TEXT,
  arxiv_id TEXT,
  normalized_arxiv_id TEXT,
  keywords TEXT[] NOT NULL DEFAULT '{}',
  source_url TEXT NOT NULL DEFAULT '',
  authors_text TEXT NOT NULL DEFAULT '',
  is_favorite BOOLEAN NOT NULL DEFAULT FALSE,
  processing_status TEXT NOT NULL DEFAULT 'METADATA_ONLY'
    CHECK (processing_status IN ('METADATA_ONLY', 'UPLOADING', 'PENDING', 'PROCESSING', 'READY', 'FAILED')),
  processing_error TEXT,
  pdf_verified BOOLEAN NOT NULL DEFAULT FALSE,
  current_version_id BIGINT,
  file_sha256 TEXT,
  full_text TEXT NOT NULL DEFAULT '',
  citation_count INT CHECK (citation_count IS NULL OR citation_count >= 0),
  venue_if_2yr NUMERIC(6,2) CHECK (venue_if_2yr IS NULL OR venue_if_2yr >= 0),
  venue_rank TEXT CHECK (venue_rank IS NULL OR venue_rank IN ('A*', 'A', 'B', 'C')),
  openalex_id TEXT,
  metrics_source TEXT,
  metrics_updated_at TIMESTAMPTZ,
  search_vector TSVECTOR,
  version INT NOT NULL DEFAULT 1 CHECK (version >= 1),
  deleted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_papers_ready_requires_verified_pdf
    CHECK (processing_status <> 'READY' OR (current_version_id IS NOT NULL AND pdf_verified = TRUE))
);

-- Non-destructive idempotent column additions for existing deployments
ALTER TABLE papers ADD COLUMN IF NOT EXISTS citation_count INT CHECK (citation_count IS NULL OR citation_count >= 0);
ALTER TABLE papers ADD COLUMN IF NOT EXISTS venue_if_2yr NUMERIC(6,2) CHECK (venue_if_2yr IS NULL OR venue_if_2yr >= 0);
ALTER TABLE papers ADD COLUMN IF NOT EXISTS venue_rank TEXT CHECK (venue_rank IS NULL OR venue_rank IN ('A*', 'A', 'B', 'C'));
ALTER TABLE papers ADD COLUMN IF NOT EXISTS openalex_id TEXT;
ALTER TABLE papers ADD COLUMN IF NOT EXISTS metrics_source TEXT;
ALTER TABLE papers ADD COLUMN IF NOT EXISTS metrics_updated_at TIMESTAMPTZ;

-- R1: No duplicate active papers per user (by normalized DOI, arXiv ID, or PDF SHA-256)
CREATE UNIQUE INDEX IF NOT EXISTS uq_papers_owner_doi
  ON papers (owner_id, normalized_doi)
  WHERE deleted_at IS NULL AND normalized_doi IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_papers_owner_arxiv
  ON papers (owner_id, normalized_arxiv_id)
  WHERE deleted_at IS NULL AND normalized_arxiv_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_papers_owner_sha256
  ON papers (owner_id, file_sha256)
  WHERE deleted_at IS NULL AND file_sha256 IS NOT NULL;

-- Query performance indexes
CREATE INDEX IF NOT EXISTS idx_papers_owner_active_updated
  ON papers (owner_id, updated_at DESC)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_papers_owner_year
  ON papers (owner_id, publication_year DESC)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_papers_owner_venue_rank
  ON papers (owner_id, venue_rank)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_papers_owner_citations
  ON papers (owner_id, citation_count DESC NULLS LAST)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_papers_owner_venue_if
  ON papers (owner_id, venue_if_2yr DESC NULLS LAST)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_papers_search_vector
  ON papers USING GIN (search_vector);

CREATE TABLE IF NOT EXISTS authors (
  id BIGSERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  normalized_name TEXT NOT NULL UNIQUE
);

CREATE TABLE IF NOT EXISTS paper_authors (
  paper_id BIGINT NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
  author_id BIGINT NOT NULL REFERENCES authors(id) ON DELETE RESTRICT,
  position INT NOT NULL CHECK (position >= 0),
  PRIMARY KEY (paper_id, author_id)
);

CREATE INDEX IF NOT EXISTS idx_paper_authors_author ON paper_authors (author_id);

CREATE TABLE IF NOT EXISTS paper_files (
  id BIGSERIAL PRIMARY KEY,
  owner_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  storage_bucket TEXT NOT NULL,
  storage_key TEXT NOT NULL UNIQUE,
  original_filename TEXT NOT NULL,
  mime_type TEXT NOT NULL DEFAULT 'application/pdf',
  size_bytes BIGINT NOT NULL CHECK (size_bytes > 0),
  sha256 TEXT NOT NULL,
  page_count INT CHECK (page_count IS NULL OR page_count >= 0),
  storage_verified BOOLEAN NOT NULL DEFAULT FALSE,
  upload_state TEXT NOT NULL DEFAULT 'RESERVED'
    CHECK (upload_state IN ('RESERVED', 'STORED', 'ORPHANED', 'DELETED')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_paper_files_owner_state ON paper_files (owner_id, upload_state);

CREATE TABLE IF NOT EXISTS paper_versions (
  id BIGSERIAL PRIMARY KEY,
  paper_id BIGINT NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
  version_number INT NOT NULL CHECK (version_number >= 1),
  file_id BIGINT NOT NULL REFERENCES paper_files(id) ON DELETE RESTRICT,
  status TEXT NOT NULL DEFAULT 'UPLOADING'
    CHECK (status IN ('UPLOADING', 'PENDING', 'PROCESSING', 'READY', 'FAILED', 'CANCELED')),
  change_note TEXT NOT NULL DEFAULT '',
  extracted_text TEXT NOT NULL DEFAULT '',
  extracted_meta JSONB NOT NULL DEFAULT '{}'::jsonb,
  error_message TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  processed_at TIMESTAMPTZ,
  UNIQUE (paper_id, version_number)
);

CREATE INDEX IF NOT EXISTS idx_paper_versions_paper ON paper_versions (paper_id, version_number DESC);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'fk_papers_current_version'
  ) THEN
    ALTER TABLE papers
      ADD CONSTRAINT fk_papers_current_version
      FOREIGN KEY (current_version_id) REFERENCES paper_versions(id) ON DELETE SET NULL;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS collections (
  id BIGSERIAL PRIMARY KEY,
  owner_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  parent_id BIGINT REFERENCES collections(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  color TEXT NOT NULL DEFAULT '#2563eb',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_collections_no_self_parent CHECK (parent_id IS NULL OR parent_id <> id)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_collections_owner_root_name
  ON collections (owner_id, lower(name))
  WHERE parent_id IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_collections_owner_parent_name
  ON collections (owner_id, parent_id, lower(name))
  WHERE parent_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_collections_owner_parent ON collections (owner_id, parent_id);

CREATE TABLE IF NOT EXISTS collection_papers (
  collection_id BIGINT NOT NULL REFERENCES collections(id) ON DELETE CASCADE,
  paper_id BIGINT NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
  added_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (collection_id, paper_id)
);

CREATE INDEX IF NOT EXISTS idx_collection_papers_paper ON collection_papers (paper_id);

CREATE TABLE IF NOT EXISTS tags (
  id BIGSERIAL PRIMARY KEY,
  owner_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  normalized_name TEXT NOT NULL,
  color TEXT NOT NULL DEFAULT '#4f46e5',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (owner_id, normalized_name)
);

CREATE TABLE IF NOT EXISTS paper_tags (
  paper_id BIGINT NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
  tag_id BIGINT NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  PRIMARY KEY (paper_id, tag_id)
);

CREATE INDEX IF NOT EXISTS idx_paper_tags_tag ON paper_tags (tag_id);

CREATE TABLE IF NOT EXISTS reading_progress (
  paper_id BIGINT PRIMARY KEY REFERENCES papers(id) ON DELETE CASCADE,
  owner_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'UNREAD' CHECK (status IN ('UNREAD', 'READING', 'COMPLETED')),
  current_page INT NOT NULL DEFAULT 1 CHECK (current_page >= 1),
  total_pages INT CHECK (total_pages IS NULL OR total_pages >= 1),
  progress_percent INT NOT NULL DEFAULT 0 CHECK (progress_percent BETWEEN 0 AND 100),
  last_read_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_reading_progress_owner_status ON reading_progress (owner_id, status);
CREATE INDEX IF NOT EXISTS idx_reading_progress_owner_last_read ON reading_progress (owner_id, last_read_at DESC NULLS LAST);

CREATE TABLE IF NOT EXISTS reading_history (
  id BIGSERIAL PRIMARY KEY,
  owner_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  paper_id BIGINT NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
  from_status TEXT,
  to_status TEXT NOT NULL CHECK (to_status IN ('UNREAD', 'READING', 'COMPLETED')),
  page_number INT,
  progress_percent INT CHECK (progress_percent IS NULL OR (progress_percent BETWEEN 0 AND 100)),
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_reading_history_owner_recorded ON reading_history (owner_id, recorded_at DESC);

CREATE TABLE IF NOT EXISTS research_notes (
  id BIGSERIAL PRIMARY KEY,
  paper_id BIGINT NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
  owner_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL DEFAULT 'Research Note',
  content_markdown TEXT NOT NULL DEFAULT '',
  research_problem TEXT NOT NULL DEFAULT '',
  motivation TEXT NOT NULL DEFAULT '',
  proposed_method TEXT NOT NULL DEFAULT '',
  contributions TEXT NOT NULL DEFAULT '',
  experimental_results TEXT NOT NULL DEFAULT '',
  limitations TEXT NOT NULL DEFAULT '',
  future_work TEXT NOT NULL DEFAULT '',
  research_ideas TEXT NOT NULL DEFAULT '',
  version INT NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_research_notes_paper ON research_notes (paper_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS paper_relations (
  id BIGSERIAL PRIMARY KEY,
  owner_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  source_paper_id BIGINT NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
  target_paper_id BIGINT NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
  relation_type TEXT NOT NULL DEFAULT 'RELATED'
    CHECK (relation_type IN ('CITES', 'EXTENDS', 'CONTRADICTS', 'SURVEYS', 'RELATED')),
  reason TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_paper_relations_distinct CHECK (source_paper_id <> target_paper_id),
  UNIQUE (owner_id, source_paper_id, target_paper_id)
);

CREATE INDEX IF NOT EXISTS idx_paper_relations_source ON paper_relations (source_paper_id);
CREATE INDEX IF NOT EXISTS idx_paper_relations_target ON paper_relations (target_paper_id);

CREATE TABLE IF NOT EXISTS processing_jobs (
  id BIGSERIAL PRIMARY KEY,
  paper_id BIGINT NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
  paper_version_id BIGINT NOT NULL REFERENCES paper_versions(id) ON DELETE CASCADE,
  idempotency_key TEXT NOT NULL UNIQUE,
  bull_job_id TEXT,
  status TEXT NOT NULL DEFAULT 'QUEUED'
    CHECK (status IN ('QUEUED', 'PROCESSING', 'COMPLETED', 'FAILED', 'CANCELED')),
  attempts INT NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts INT NOT NULL DEFAULT 3 CHECK (max_attempts >= 1),
  last_error TEXT,
  started_at TIMESTAMPTZ,
  finished_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_processing_jobs_status ON processing_jobs (status, updated_at);
CREATE INDEX IF NOT EXISTS idx_processing_jobs_paper ON processing_jobs (paper_id, created_at DESC);

CREATE TABLE IF NOT EXISTS audit_logs (
  id BIGSERIAL PRIMARY KEY,
  actor_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id BIGINT,
  before_state JSONB,
  after_state JSONB,
  reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_actor_created ON audit_logs (actor_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_target ON audit_logs (target_type, target_id, created_at DESC);

CREATE TABLE IF NOT EXISTS paper_summaries (
  id BIGSERIAL PRIMARY KEY,
  paper_id BIGINT NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
  paper_version_id BIGINT REFERENCES paper_versions(id) ON DELETE SET NULL,
  owner_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  language TEXT NOT NULL CHECK (language IN ('ko', 'en', 'vi')),
  content_hash TEXT NOT NULL,
  overview TEXT NOT NULL DEFAULT '',
  sections JSONB NOT NULL DEFAULT '[]'::jsonb,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  input_tokens INT NOT NULL DEFAULT 0 CHECK (input_tokens >= 0),
  output_tokens INT NOT NULL DEFAULT 0 CHECK (output_tokens >= 0),
  truncated BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (paper_id, language, content_hash)
);

-- { limitations: [{ point, quote }], futureWork: [...] }; NULL = not analyzed (older summaries)
ALTER TABLE paper_summaries ADD COLUMN IF NOT EXISTS outlook JSONB;

CREATE INDEX IF NOT EXISTS idx_paper_summaries_paper_lang
  ON paper_summaries (paper_id, language, updated_at DESC);

CREATE TABLE IF NOT EXISTS llm_usage_logs (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  paper_id BIGINT REFERENCES papers(id) ON DELETE SET NULL,
  language TEXT NOT NULL CHECK (language IN ('ko', 'en', 'vi')),
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('SUCCESS', 'QUOTA_EXHAUSTED', 'FAILED', 'FALLBACK')),
  input_tokens INT NOT NULL DEFAULT 0 CHECK (input_tokens >= 0),
  output_tokens INT NOT NULL DEFAULT 0 CHECK (output_tokens >= 0),
  error_code TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_llm_usage_logs_user_day
  ON llm_usage_logs (user_id, created_at DESC);

-- Full-text search trigger: indexes title (A), authors & keywords (B), abstract (C), PDF full text (D)
-- Uses both 'english' (stemming) and 'simple' (exact tokens, IDs, Korean terms)
CREATE OR REPLACE FUNCTION update_paper_search_vector()
RETURNS TRIGGER AS $$
DECLARE
  keywords_str TEXT;
BEGIN
  keywords_str := array_to_string(COALESCE(NEW.keywords, '{}'), ' ');
  NEW.search_vector :=
    setweight(to_tsvector('english', COALESCE(NEW.title, '')), 'A') ||
    setweight(to_tsvector('simple', COALESCE(NEW.title, '')), 'A') ||
    setweight(to_tsvector('simple', COALESCE(NEW.authors_text, '') || ' ' || keywords_str), 'B') ||
    setweight(to_tsvector('english', COALESCE(NEW.abstract, '') || ' ' || COALESCE(NEW.venue, '')), 'C') ||
    setweight(to_tsvector('simple', COALESCE(NEW.doi, '') || ' ' || COALESCE(NEW.arxiv_id, '')), 'B') ||
    setweight(to_tsvector('english', left(COALESCE(NEW.full_text, ''), 500000)), 'D') ||
    setweight(to_tsvector('simple', left(COALESCE(NEW.full_text, ''), 200000)), 'D');
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_papers_search_vector ON papers;
CREATE TRIGGER trg_papers_search_vector
  BEFORE INSERT OR UPDATE OF title, authors_text, keywords, abstract, venue, doi, arxiv_id, full_text
  ON papers
  FOR EACH ROW
  EXECUTE FUNCTION update_paper_search_vector();
