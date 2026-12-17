import type {
  ApiErrorPayload,
  CollectionItem,
  DashboardData,
  Lang,
  Paper,
  PaperRelation,
  PaperSummaryResponse,
  ReadingHistoryItem,
  ReadingProgress,
  ResearchNote,
  TagItem,
  User,
} from '../types';

export class ApiError extends Error {
  status: number;
  code: string;
  details?: Record<string, unknown>;

  constructor(status: number, payload: ApiErrorPayload) {
    super(payload.message || 'Request failed');
    this.name = 'ApiError';
    this.status = status;
    this.code = payload.code || 'INTERNAL';
    this.details = payload.details;
  }
}

const TOKEN_KEY = 'researchhub_jwt';
const STREAM_STALL_MS = 45000;

export function getToken(): string | null {
  return localStorage.getItem(TOKEN_KEY);
}

export function setToken(token: string | null): void {
  if (token) localStorage.setItem(TOKEN_KEY, token);
  else localStorage.removeItem(TOKEN_KEY);
}

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const token = getToken();
  const headers = new Headers(options.headers || {});
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  const isFormData = options.body instanceof FormData;
  if (!isFormData && options.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const res = await fetch(`/api${path}`, {
    ...options,
    headers,
  });

  const text = await res.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { code: 'INTERNAL', message: text };
    }
  }

  if (!res.ok) {
    const payload = (data as ApiErrorPayload) || {
      code: 'INTERNAL',
      message: `HTTP ${res.status}`,
    };
    throw new ApiError(res.status, payload);
  }
  return data as T;
}

export const api = {
  // Auth
  signup: (body: { email: string; password: string; name: string; preferredLanguage?: string }) =>
    request<{ user: User; token: string }>('/auth/signup', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  login: (body: { email: string; password: string }) =>
    request<{ user: User; token: string }>('/auth/login', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  logout: () => request<{ loggedOut: boolean }>('/auth/logout', { method: 'POST' }),
  me: () => request<{ user: User }>('/auth/me'),
  updateMe: (body: Record<string, unknown>) =>
    request<{ user: User }>('/auth/me', {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),

  // Dashboard
  getDashboard: () => request<DashboardData>('/dashboard'),

  // Papers
  listPapers: (params: Record<string, string | number | boolean | undefined | null> = {}) => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== null && v !== '') qs.set(k, String(v));
    }
    const q = qs.toString();
    return request<{
      items: Paper[];
      meta: { page: number; limit: number; total: number; totalPages: number; sort: string };
    }>(`/papers${q ? `?${q}` : ''}`);
  },
  listTrash: (page = 1, limit = 20) =>
    request<{
      items: Paper[];
      meta: { page: number; limit: number; total: number; totalPages: number };
    }>(`/papers/trash?page=${page}&limit=${limit}`),
  getPaper: (id: number, includeDeleted = false) =>
    request<{ paper: Paper }>(`/papers/${id}${includeDeleted ? '?includeDeleted=true' : ''}`),
  createPaper: (body: Record<string, unknown>) =>
    request<{ paper: Paper }>('/papers', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  importPaper: (body: { doi?: string; arxivId?: string; collectionId?: number | null }) =>
    request<{ paper: Paper }>('/papers/import', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  uploadPapers: (formData: FormData) =>
    request<{ paper?: Paper; items: Paper[]; failed?: { filename: string; code: string; message: string }[] }>(
      '/papers/upload',
      { method: 'POST', body: formData }
    ),
  updatePaper: (id: number, body: Record<string, unknown>) =>
    request<{ paper: Paper }>(`/papers/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  toggleFavorite: (id: number) =>
    request<{ id: number; isFavorite: boolean }>(`/papers/${id}/favorite`, { method: 'POST' }),
  uploadNewVersion: (id: number, formData: FormData) =>
    request<{ paper: Paper }>(`/papers/${id}/versions`, {
      method: 'POST',
      body: formData,
    }),
  retryProcessing: (id: number) =>
    request<{ paper: Paper }>(`/papers/${id}/retry`, { method: 'POST' }),
  enrichPaper: (id: number) =>
    request<{
      paper: Paper;
      enrichment: {
        matchedOpenAlex: boolean;
        citationCount: number | null;
        venueIf2yr: number | null;
        venueRank: string | null;
        metricsSource: string | null;
      };
    }>(`/papers/${id}/enrich`, { method: 'POST' }),
  getPaperSummary: (id: number, lang: Lang) =>
    request<PaperSummaryResponse>(`/papers/${id}/summary?lang=${encodeURIComponent(lang)}`),
  generatePaperSummary: (id: number, body: { language: Lang; force?: boolean; strict?: boolean }) =>
    request<PaperSummaryResponse>(`/papers/${id}/summary`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  streamPaperSummary: async (
    id: number,
    body: { language: Lang; force?: boolean; strict?: boolean },
    opts: {
      onPartial?: (partial: { overview: string; sections: { heading: string; keyPoints: string[] }[]; model: string }) => void;
      signal?: AbortSignal;
    } = {}
  ): Promise<PaperSummaryResponse> => {
    const token = getToken();
    const res = await fetch(`/api/papers/${id}/summary/stream`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(body),
      signal: opts.signal,
    });

    if (!res.ok) {
      let payload: ApiErrorPayload = { code: 'INTERNAL', message: `HTTP ${res.status}` };
      try {
        payload = await res.json();
      } catch {
        // ignore
      }
      throw new ApiError(res.status, payload);
    }

    if (!res.body) {
      return api.generatePaperSummary(id, body);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';
    let currentEvent = 'message';
    let finalPayload: PaperSummaryResponse | null = null;
    let streamError: ApiErrorPayload | null = null;

    const handleBlock = (block: string) => {
      const lines = block.split(/\r?\n/);
      let ev = 'message';
      const dataLines: string[] = [];
      for (const l of lines) {
        if (l.startsWith('event:')) ev = l.slice(6).trim();
        else if (l.startsWith('data:')) dataLines.push(l.slice(5).trim());
      }
      if (dataLines.length === 0) return;
      currentEvent = ev;
      try {
        const parsed = JSON.parse(dataLines.join('\n'));
        if (currentEvent === 'partial' && opts.onPartial) {
          opts.onPartial(parsed);
        } else if (currentEvent === 'done') {
          finalPayload = parsed as PaperSummaryResponse;
        } else if (currentEvent === 'error') {
          streamError = parsed as ApiErrorPayload;
        }
      } catch {
        // ignore malformed partial frame
      }
    };

    // The server pings every 15s, so a long silence means the connection is dead
    const readOrTimeout = async () => {
      let timer = 0;
      const stalled = new Promise<never>((_, reject) => {
        timer = window.setTimeout(() => reject(new Error('Summary stream stalled.')), STREAM_STALL_MS);
      });
      try {
        return await Promise.race([reader.read(), stalled]);
      } catch (err) {
        reader.cancel().catch(() => {});
        throw err;
      } finally {
        window.clearTimeout(timer);
      }
    };

    while (true) {
      const { value, done } = await readOrTimeout();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const blocks = buffer.split(/\r?\n\r?\n/);
      buffer = blocks.pop() || '';
      for (const b of blocks) {
        if (b.trim()) handleBlock(b);
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) handleBlock(buffer);

    if (streamError) {
      throw new ApiError(500, streamError);
    }
    if (!finalPayload) {
      throw new ApiError(500, { code: 'INTERNAL', message: 'Summary stream ended unexpectedly.' });
    }
    return finalPayload;
  },
  softDeletePaper: (id: number) =>
    request<{ deleted: boolean; id: number }>(`/papers/${id}`, { method: 'DELETE' }),
  restorePaper: (id: number) =>
    request<{ paper: Paper }>(`/papers/${id}/restore`, { method: 'POST' }),
  permanentDeletePaper: (id: number) =>
    request<{ permanentlyDeleted: boolean; id: number; reclaimedBytes: number }>(
      `/papers/${id}/permanent`,
      { method: 'DELETE' }
    ),

  // PDF binary fetch (uses Authorization header cleanly)
  fetchPdfArrayBuffer: async (paperId: number, versionId?: number): Promise<ArrayBuffer> => {
    const token = getToken();
    const qs = versionId ? `?versionId=${versionId}` : '';
    const res = await fetch(`/api/papers/${paperId}/pdf${qs}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (!res.ok) {
      let payload: ApiErrorPayload = { code: 'INTERNAL', message: `Failed to load PDF (${res.status})` };
      try {
        payload = await res.json();
      } catch {
        // ignore
      }
      throw new ApiError(res.status, payload);
    }
    return res.arrayBuffer();
  },
  downloadPdfBlob: async (paperId: number, versionId?: number): Promise<Blob> => {
    const token = getToken();
    const qs = versionId ? `?versionId=${versionId}` : '';
    const res = await fetch(`/api/papers/${paperId}/download${qs}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (!res.ok) {
      throw new ApiError(res.status, { code: 'INTERNAL', message: 'Failed to download PDF.' });
    }
    return res.blob();
  },

  // Reading
  updateReading: (
    paperId: number,
    body: { status?: string; currentPage?: number; totalPages?: number | null; progressPercent?: number }
  ) =>
    request<{ reading: ReadingProgress }>(`/papers/${paperId}/reading`, {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  getReadingHistory: (page = 1, limit = 30) =>
    request<{ items: ReadingHistoryItem[]; meta: { page: number; limit: number; total: number; totalPages: number } }>(
      `/reading/history?page=${page}&limit=${limit}`
    ),

  // Notes
  listNotes: (paperId: number) => request<{ items: ResearchNote[] }>(`/papers/${paperId}/notes`),
  createNote: (paperId: number, body: Record<string, unknown>) =>
    request<{ note: ResearchNote }>(`/papers/${paperId}/notes`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  updateNote: (noteId: number, body: Record<string, unknown>) =>
    request<{ note: ResearchNote }>(`/notes/${noteId}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  deleteNote: (noteId: number) =>
    request<{ deleted: boolean; id: number }>(`/notes/${noteId}`, { method: 'DELETE' }),

  // Collections
  listCollections: () => request<{ items: CollectionItem[]; tree: CollectionItem[] }>('/collections'),
  createCollection: (body: { name: string; description?: string; color?: string; parentId?: number | null }) =>
    request<{ collection: CollectionItem }>('/collections', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  updateCollection: (id: number, body: Record<string, unknown>) =>
    request<{ collection: CollectionItem }>(`/collections/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  deleteCollection: (id: number) =>
    request<{ deleted: boolean; id: number }>(`/collections/${id}`, { method: 'DELETE' }),
  addPaperToCollection: (collectionId: number, paperId: number) =>
    request<{ collectionId: number; paperId: number }>(`/collections/${collectionId}/papers`, {
      method: 'POST',
      body: JSON.stringify({ paperId }),
    }),
  removePaperFromCollection: (collectionId: number, paperId: number) =>
    request<{ removed: boolean }>(`/collections/${collectionId}/papers/${paperId}`, {
      method: 'DELETE',
    }),

  // Tags
  listTags: () => request<{ items: TagItem[] }>('/tags'),
  createTag: (body: { name: string; color?: string }) =>
    request<{ tag: TagItem }>('/tags', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  deleteTag: (id: number) => request<{ deleted: boolean }>(`/tags/${id}`, { method: 'DELETE' }),
  attachTagToPaper: (paperId: number, body: { tagId?: number; tagName?: string; color?: string }) =>
    request<{ paperId: number; tagId: number }>(`/papers/${paperId}/tags`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  detachTagFromPaper: (paperId: number, tagId: number) =>
    request<{ removed: boolean }>(`/papers/${paperId}/tags/${tagId}`, { method: 'DELETE' }),

  // Relations
  listRelations: (paperId: number) =>
    request<{ items: PaperRelation[] }>(`/papers/${paperId}/relations`),
  createRelation: (paperId: number, body: { targetPaperId: number; relationType: string; reason: string }) =>
    request<{ relation: PaperRelation }>(`/papers/${paperId}/relations`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  deleteRelation: (relationId: number) =>
    request<{ deleted: boolean }>(`/relations/${relationId}`, { method: 'DELETE' }),

  // Citations
  getCitation: (paperId: number, format: 'bibtex' | 'ris' = 'bibtex') =>
    request<{ format: string; content: string; paperId: number }>(
      `/papers/${paperId}/citation?format=${format}`
    ),
  exportBulkCitations: (paperIds: number[], format: 'bibtex' | 'ris' = 'bibtex') =>
    request<{ format: string; count: number; content: string }>('/citations/export', {
      method: 'POST',
      body: JSON.stringify({ paperIds, format }),
    }),
};
