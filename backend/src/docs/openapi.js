export const openApiSpec = {
  openapi: '3.0.3',
  info: {
    title: 'ResearchHub API',
    version: '1.0.0',
    description:
      'Personal Research Paper Management System (개인 연구 논문 관리 웹서비스). All business rules (R1-R10), ownership isolation, optimistic locking, quota enforcement, and state transitions are enforced server-side.',
  },
  servers: [{ url: '/api', description: 'Same-origin API base path' }],
  components: {
    securitySchemes: {
      bearerAuth: {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'JWT',
      },
    },
    schemas: {
      ErrorResponse: {
        type: 'object',
        required: ['code', 'message'],
        properties: {
          code: {
            type: 'string',
            example: 'DUPLICATE_PAPER',
            description:
              'Machine-readable error code (VALIDATION, INVALID_PDF, FILE_TOO_LARGE, UNAUTHENTICATED, FORBIDDEN, NOT_FOUND, DUPLICATE_PAPER, QUOTA_EXCEEDED, VERSION_CONFLICT, COLLECTION_CYCLE, INVALID_STATE_TRANSITION, INTERNAL)',
          },
          message: { type: 'string' },
          details: { type: 'object' },
        },
      },
    },
  },
  security: [{ bearerAuth: [] }],
  paths: {
    '/health': {
      get: {
        tags: ['System'],
        summary: 'Check API, PostgreSQL, Redis, and MinIO health',
        security: [],
        responses: { 200: { description: 'Healthy' }, 503: { description: 'Degraded' } },
      },
    },
    '/auth/signup': {
      post: {
        tags: ['Auth'],
        summary: 'Register a new user account and initialize storage quota',
        security: [],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['email', 'password', 'name'],
                properties: {
                  email: { type: 'string', format: 'email' },
                  password: { type: 'string', minLength: 8 },
                  name: { type: 'string' },
                  preferredLanguage: { type: 'string', enum: ['ko', 'en', 'vi'] },
                },
              },
            },
          },
        },
        responses: {
          201: { description: 'Account created with JWT token' },
          409: { description: 'DUPLICATE_EMAIL' },
        },
      },
    },
    '/auth/login': {
      post: {
        tags: ['Auth'],
        summary: 'Authenticate and obtain a JWT bearer token',
        security: [],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['email', 'password'],
                properties: {
                  email: { type: 'string', format: 'email' },
                  password: { type: 'string' },
                },
              },
            },
          },
        },
        responses: { 200: { description: 'Authenticated' }, 401: { description: 'INVALID_CREDENTIALS' } },
      },
    },
    '/auth/logout': {
      post: {
        tags: ['Auth'],
        summary: 'Record logout audit event',
        responses: { 200: { description: 'Logged out' } },
      },
    },
    '/auth/me': {
      get: {
        tags: ['Auth'],
        summary: 'Get authenticated user profile and storage quota',
        responses: { 200: { description: 'User profile' } },
      },
      patch: {
        tags: ['Auth'],
        summary: 'Update display name, language preference, or password',
        responses: { 200: { description: 'Updated user profile' } },
      },
    },
    '/papers': {
      get: {
        tags: ['Papers'],
        summary: 'Search and filter active papers (excludes soft-deleted papers per R9)',
        parameters: [
          { name: 'search', in: 'query', schema: { type: 'string' } },
          { name: 'year', in: 'query', schema: { type: 'integer' } },
          { name: 'venue', in: 'query', schema: { type: 'string' } },
          { name: 'venueRank', in: 'query', schema: { type: 'string', enum: ['A*', 'A', 'B', 'C', 'UNRANKED'] } },
          { name: 'collectionId', in: 'query', schema: { type: 'integer' } },
          { name: 'tagId', in: 'query', schema: { type: 'integer' } },
          { name: 'readingStatus', in: 'query', schema: { type: 'string', enum: ['UNREAD', 'READING', 'COMPLETED'] } },
          { name: 'favorite', in: 'query', schema: { type: 'boolean' } },
          { name: 'sort', in: 'query', schema: { type: 'string', enum: ['newest', 'oldest', 'updated', 'year_desc', 'year_asc', 'title_asc', 'title_desc', 'relevance', 'last_read', 'citations_desc', 'impact_desc', 'rank_desc'] } },
          { name: 'page', in: 'query', schema: { type: 'integer', default: 1 } },
          { name: 'limit', in: 'query', schema: { type: 'integer', default: 20 } },
        ],
        responses: { 200: { description: 'Paginated paper list' } },
      },
      post: {
        tags: ['Papers'],
        summary: 'Create a manual metadata-only paper (METADATA_ONLY state)',
        responses: { 201: { description: 'Paper created' }, 409: { description: 'DUPLICATE_PAPER' } },
      },
    },
    '/papers/upload': {
      post: {
        tags: ['Papers'],
        summary: 'Upload one or multiple PDF files (enforces R1, R3, R4, R5, R7)',
        requestBody: {
          required: true,
          content: {
            'multipart/form-data': {
              schema: {
                type: 'object',
                properties: {
                  files: { type: 'array', items: { type: 'string', format: 'binary' } },
                  title: { type: 'string' },
                  doi: { type: 'string' },
                  arxivId: { type: 'string' },
                  collectionId: { type: 'integer' },
                },
              },
            },
          },
        },
        responses: {
          201: { description: 'Paper uploaded and queued for background processing' },
          400: { description: 'INVALID_PDF / VALIDATION' },
          409: { description: 'DUPLICATE_PAPER / QUOTA_EXCEEDED' },
          413: { description: 'FILE_TOO_LARGE' },
        },
      },
    },
    '/papers/import': {
      post: {
        tags: ['Papers'],
        summary: 'Import paper metadata from Crossref (DOI) or arXiv API',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  doi: { type: 'string' },
                  arxivId: { type: 'string' },
                  collectionId: { type: 'integer' },
                },
              },
            },
          },
        },
        responses: { 201: { description: 'Imported paper' }, 409: { description: 'DUPLICATE_PAPER' } },
      },
    },
    '/papers/trash': {
      get: {
        tags: ['Papers'],
        summary: 'List soft-deleted papers in trash',
        responses: { 200: { description: 'Trashed papers' } },
      },
    },
    '/papers/{id}': {
      get: {
        tags: ['Papers'],
        summary: 'Get full paper detail including versions, collections, tags, reading progress',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'integer' } }],
        responses: { 200: { description: 'Paper detail' }, 403: { description: 'FORBIDDEN' }, 404: { description: 'NOT_FOUND' } },
      },
      patch: {
        tags: ['Papers'],
        summary: 'Update paper metadata with optimistic locking (R6 requires version)',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'integer' } }],
        responses: { 200: { description: 'Updated paper' }, 409: { description: 'VERSION_CONFLICT / DUPLICATE_PAPER' } },
      },
      delete: {
        tags: ['Papers'],
        summary: 'Soft-delete paper (moves to trash, excludes from search per R9)',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'integer' } }],
        responses: { 200: { description: 'Soft-deleted' } },
      },
    },
    '/papers/{id}/restore': {
      post: {
        tags: ['Papers'],
        summary: 'Restore a soft-deleted paper from trash',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'integer' } }],
        responses: { 200: { description: 'Restored' }, 409: { description: 'DUPLICATE_PAPER' } },
      },
    },
    '/papers/{id}/permanent': {
      delete: {
        tags: ['Papers'],
        summary: 'Permanently delete paper, remove MinIO PDFs, and reclaim quota',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'integer' } }],
        responses: { 200: { description: 'Permanently deleted' } },
      },
    },
    '/papers/{id}/versions': {
      post: {
        tags: ['Papers'],
        summary: 'Upload a new PDF version for an existing paper',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'integer' } }],
        responses: { 201: { description: 'New version uploaded and queued' } },
      },
    },
    '/papers/{id}/retry': {
      post: {
        tags: ['Papers'],
        summary: 'Retry background processing for a FAILED paper (R10)',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'integer' } }],
        responses: { 200: { description: 'Re-queued' }, 409: { description: 'INVALID_STATE_TRANSITION' } },
      },
    },
    '/papers/{id}/enrich': {
      post: {
        tags: ['Papers'],
        summary: 'Automatically fetch academic metrics (OpenAlex citations, 2yr mean citedness) and CORE venue rank',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'integer' } }],
        responses: { 200: { description: 'Enriched paper and metric summary' }, 403: { description: 'FORBIDDEN' } },
      },
    },
    '/papers/{id}/summary': {
      get: {
        tags: ['Papers'],
        summary: 'Get cached section-by-section summary and daily LLM quota status (0 tokens spent)',
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'integer' } },
          { name: 'lang', in: 'query', schema: { type: 'string', enum: ['ko', 'en', 'vi'], default: 'ko' } },
        ],
        responses: { 200: { description: 'Cached summary (or null) and quota status' }, 403: { description: 'FORBIDDEN' } },
      },
      post: {
        tags: ['Papers'],
        summary: 'Generate or retrieve section-by-section summary in ko/en/vi via Gemini API with token protection, cache, circuit breaker, and extractive fallback',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'integer' } }],
        requestBody: {
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  language: { type: 'string', enum: ['ko', 'en', 'vi'], default: 'ko' },
                  force: { type: 'boolean', default: false },
                  strict: { type: 'boolean', default: false },
                },
              },
            },
          },
        },
        responses: {
          200: { description: 'Structured section summary with cache/fallback & token metadata' },
          403: { description: 'FORBIDDEN' },
          429: { description: 'LLM_DAILY_LIMIT_EXCEEDED / LLM_QUOTA_EXHAUSTED (when strict=true)' },
        },
      },
    },
    '/papers/{id}/summary/stream': {
      post: {
        tags: ['Papers'],
        summary: 'Stream section-by-section summary via Server-Sent Events (SSE) for ~1.2s TTFT with identical token guards and caching',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'integer' } }],
        responses: {
          200: { description: 'SSE stream of partial and done summary events' },
          403: { description: 'FORBIDDEN' },
        },
      },
    },
    '/papers/{id}/pdf': {
      get: {
        tags: ['Papers'],
        summary: 'Stream PDF inline for browser PDF.js viewer',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'integer' } }],
        responses: { 200: { description: 'PDF binary stream' }, 403: { description: 'FORBIDDEN' } },
      },
    },
    '/papers/{id}/download': {
      get: {
        tags: ['Papers'],
        summary: 'Download PDF file as attachment',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'integer' } }],
        responses: { 200: { description: 'PDF download' } },
      },
    },
    '/papers/{id}/reading': {
      put: {
        tags: ['Reading'],
        summary: 'Update reading status (UNREAD, READING, COMPLETED), page, and progress',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'integer' } }],
        responses: { 200: { description: 'Reading progress updated' } },
      },
    },
    '/reading/history': {
      get: {
        tags: ['Reading'],
        summary: 'Get chronological reading history',
        responses: { 200: { description: 'Reading history list' } },
      },
    },
    '/papers/{id}/notes': {
      get: {
        tags: ['Research Notes'],
        summary: 'List research notes for a paper',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'integer' } }],
        responses: { 200: { description: 'Notes list' } },
      },
      post: {
        tags: ['Research Notes'],
        summary: 'Create a structured + Markdown research note',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'integer' } }],
        responses: { 201: { description: 'Note created' } },
      },
    },
    '/notes/{id}': {
      patch: {
        tags: ['Research Notes'],
        summary: 'Update a research note with optimistic locking (R6 requires version)',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'integer' } }],
        responses: { 200: { description: 'Note updated' }, 409: { description: 'VERSION_CONFLICT' } },
      },
      delete: {
        tags: ['Research Notes'],
        summary: 'Delete a research note',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'integer' } }],
        responses: { 200: { description: 'Note deleted' } },
      },
    },
    '/papers/{id}/relations': {
      get: {
        tags: ['Relations'],
        summary: 'List related papers linked to this paper',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'integer' } }],
        responses: { 200: { description: 'Relations list' } },
      },
      post: {
        tags: ['Relations'],
        summary: 'Link a related paper with relation type and reason',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'integer' } }],
        responses: { 201: { description: 'Relation created' } },
      },
    },
    '/relations/{id}': {
      delete: {
        tags: ['Relations'],
        summary: 'Remove a paper relation',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'integer' } }],
        responses: { 200: { description: 'Relation deleted' } },
      },
    },
    '/collections': {
      get: { tags: ['Collections'], summary: 'List user collections as flat list and hierarchy tree', responses: { 200: { description: 'Collections' } } },
      post: { tags: ['Collections'], summary: 'Create a collection (optional parentId)', responses: { 201: { description: 'Collection created' } } },
    },
    '/collections/{id}': {
      patch: {
        tags: ['Collections'],
        summary: 'Rename or reparent collection (enforces R8 cycle prevention under lock)',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'integer' } }],
        responses: { 200: { description: 'Collection updated' }, 409: { description: 'COLLECTION_CYCLE' } },
      },
      delete: {
        tags: ['Collections'],
        summary: 'Delete collection and reparent children',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'integer' } }],
        responses: { 200: { description: 'Deleted' } },
      },
    },
    '/collections/{id}/papers': {
      post: {
        tags: ['Collections'],
        summary: 'Add a paper to a collection',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'integer' } }],
        responses: { 201: { description: 'Added' } },
      },
    },
    '/collections/{id}/papers/{paperId}': {
      delete: {
        tags: ['Collections'],
        summary: 'Remove a paper from a collection',
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'integer' } },
          { name: 'paperId', in: 'path', required: true, schema: { type: 'integer' } },
        ],
        responses: { 200: { description: 'Removed' } },
      },
    },
    '/tags': {
      get: { tags: ['Tags'], summary: 'List user tags', responses: { 200: { description: 'Tags' } } },
      post: { tags: ['Tags'], summary: 'Create a tag', responses: { 201: { description: 'Tag created' } } },
    },
    '/papers/{id}/citation': {
      get: {
        tags: ['Citations'],
        summary: 'Export citation for a paper (BibTeX or RIS)',
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'integer' } },
          { name: 'format', in: 'query', schema: { type: 'string', enum: ['bibtex', 'ris'], default: 'bibtex' } },
        ],
        responses: { 200: { description: 'Formatted citation' } },
      },
    },
    '/citations/export': {
      post: {
        tags: ['Citations'],
        summary: 'Bulk export BibTeX or RIS citations for multiple papers',
        responses: { 200: { description: 'Bulk citation export' } },
      },
    },
    '/dashboard': {
      get: {
        tags: ['Dashboard'],
        summary: 'Get user library overview, reading stats, storage usage, and activity',
        responses: { 200: { description: 'Dashboard data' } },
      },
    },
    '/admin/overview': {
      get: { tags: ['Admin'], summary: 'System overview (ADMIN only)', responses: { 200: { description: 'Overview' }, 403: { description: 'FORBIDDEN' } } },
    },
    '/admin/audit-logs': {
      get: { tags: ['Admin'], summary: 'Inspect audit logs (ADMIN only)', responses: { 200: { description: 'Audit logs' } } },
    },
    '/admin/reconcile': {
      post: { tags: ['Admin'], summary: 'Run PostgreSQL <-> MinIO reconciliation (ADMIN only)', responses: { 200: { description: 'Reconciliation report' } } },
    },
  },
};
