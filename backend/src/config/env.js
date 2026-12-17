import 'dotenv/config';

const parseIntEnv = (value, fallback) => {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) ? n : fallback;
};

export const env = {
  port: parseIntEnv(process.env.PORT, 8000),
  nodeEnv: process.env.NODE_ENV || 'development',
  databaseUrl:
    process.env.DATABASE_URL ||
    'postgresql://researchhub:researchhub_dev_pw@127.0.0.1:5433/researchhub',
  redisUrl: process.env.REDIS_URL || 'redis://127.0.0.1:6379',
  minioEndpoint: process.env.MINIO_ENDPOINT || 'http://127.0.0.1:9000',
  minioAccessKey: process.env.MINIO_ACCESS_KEY || 'researchhub_minio',
  minioSecretKey: process.env.MINIO_SECRET_KEY || 'researchhub_minio_dev_pw',
  minioBucket: process.env.MINIO_BUCKET || 'researchhub-pdfs',
  minioRegion: process.env.MINIO_REGION || 'us-east-1',
  jwtSecret: process.env.JWT_SECRET || 'dev_only_researchhub_jwt_secret_change_in_prod_32chars',
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || '7d',
  defaultQuotaBytes: parseIntEnv(process.env.DEFAULT_QUOTA_BYTES, 500 * 1024 * 1024),
  maxFileSizeBytes: parseIntEnv(process.env.MAX_FILE_SIZE_BYTES, 50 * 1024 * 1024),
  rateLimitWindowMs: parseIntEnv(process.env.RATE_LIMIT_WINDOW_MS, 60 * 1000),
  rateLimitMax: parseIntEnv(process.env.RATE_LIMIT_MAX, 300),
  corsOrigin: process.env.CORS_ORIGIN || 'http://localhost:5173',
  crossrefApiUrl: process.env.CROSSREF_API_URL || 'https://api.crossref.org/works',
  arxivApiUrl: process.env.ARXIV_API_URL || 'https://export.arxiv.org/api/query',
  // Dynamic getters so tests can point at deterministic local mocks or toggle without restarting
  get openalexApiUrl() {
    return process.env.OPENALEX_API_URL || 'https://api.openalex.org/works';
  },
  get openalexSourcesUrl() {
    return process.env.OPENALEX_SOURCES_URL || 'https://api.openalex.org/sources';
  },
  get openalexMailto() {
    return process.env.OPENALEX_MAILTO || '';
  },
  get enableAutoEnrichment() {
    return process.env.ENABLE_AUTO_ENRICHMENT !== 'false';
  },
  get geminiApiKey() {
    return String(process.env.GEMINI_API_KEY || '').trim();
  },
  get geminiApiBaseUrl() {
    return (
      process.env.GEMINI_API_BASE_URL ||
      'https://generativelanguage.googleapis.com/v1beta/models'
    ).replace(/\/+$/, '');
  },
  get geminiModel() {
    return process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
  },
  get geminiFallbackModel() {
    return process.env.GEMINI_FALLBACK_MODEL || 'gemini-3.1-flash-lite';
  },
  get geminiMaxInputChars() {
    return parseIntEnv(process.env.GEMINI_MAX_INPUT_CHARS, 120000);
  },
  get geminiMaxOutputTokens() {
    return parseIntEnv(process.env.GEMINI_MAX_OUTPUT_TOKENS, 8192);
  },
  get geminiDailyUserLimit() {
    return parseIntEnv(process.env.GEMINI_DAILY_USER_LIMIT, 20);
  },
  get geminiDailyUserTokenBudget() {
    return parseIntEnv(process.env.GEMINI_DAILY_USER_TOKEN_BUDGET, 300000);
  },
  get geminiTimeoutMs() {
    return parseIntEnv(process.env.GEMINI_TIMEOUT_MS, 60000);
  },
  get faultInject() {
    return process.env.FAULT_INJECT || '';
  },
};
