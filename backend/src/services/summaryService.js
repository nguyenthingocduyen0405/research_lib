import { pool } from '../db/pool.js';
import { env } from '../config/env.js';
import { Errors } from '../utils/errors.js';
import { computeSha256 } from '../utils/normalizers.js';
import {
  preparePaperTextForSummary,
  buildExtractiveSectionSummary,
  parseGeminiSummaryJson,
  extractPartialSummaryFromJsonBuffer,
} from '../utils/sectionParser.js';
import { recordAudit } from './auditService.js';

const SUPPORTED_LANGUAGES = new Set(['ko', 'en', 'vi']);

const LANGUAGE_INSTRUCTIONS = {
  ko: {
    name: 'Korean (한국어)',
    rule: 'Write ALL section headings (you may keep original English technical terms in parentheses when helpful), the overview, and EVERY bullet point in natural, clear academic Korean (한국어).',
  },
  en: {
    name: 'English',
    rule: 'Write ALL section headings, the overview, and EVERY bullet point in clear, concise academic English.',
  },
  vi: {
    name: 'Vietnamese (Tiếng Việt)',
    rule: 'Write ALL section headings (you may keep original English technical terms in parentheses when helpful), the overview, and EVERY bullet point in natural, accurate academic Vietnamese (Tiếng Việt).',
  },
};

// Single-flight deduplication map: { promise, listeners: Set<fn> }
const inFlightGenerations = new Map();

// Circuit breaker for global Gemini API quota/rate exhaustion (429 RESOURCE_EXHAUSTED)
let circuitOpenUntilMs = 0;

export function resetSummaryRuntimeState() {
  inFlightGenerations.clear();
  circuitOpenUntilMs = 0;
}

function normalizeLanguage(lang) {
  const clean = String(lang || 'ko').trim().toLowerCase();
  if (!SUPPORTED_LANGUAGES.has(clean)) {
    throw Errors.validation('Summary language must be one of "ko", "en", or "vi".');
  }
  return clean;
}

function serializeSummaryRow(row) {
  if (!row) return null;
  return {
    id: row.id ? Number(row.id) : null,
    paperId: Number(row.paper_id),
    paperVersionId: row.paper_version_id ? Number(row.paper_version_id) : null,
    language: row.language,
    overview: row.overview || '',
    sections: Array.isArray(row.sections) ? row.sections : [],
    provider: row.provider,
    model: row.model,
    inputTokens: Number(row.input_tokens || 0),
    outputTokens: Number(row.output_tokens || 0),
    truncated: Boolean(row.truncated),
    createdAt: row.created_at || new Date().toISOString(),
    updatedAt: row.updated_at || new Date().toISOString(),
  };
}

/**
 * Compute per-user daily LLM usage & remaining quota from PostgreSQL.
 */
export async function getUserLlmQuota(userId) {
  const res = await pool.query(
    `SELECT
       COUNT(*) FILTER (WHERE status = 'SUCCESS')::int AS used_today,
       COALESCE(SUM(input_tokens + output_tokens) FILTER (WHERE status = 'SUCCESS'), 0)::int AS tokens_used_today
     FROM llm_usage_logs
     WHERE user_id = $1
       AND created_at >= date_trunc('day', now())`,
    [userId]
  );

  const usedToday = Number(res.rows[0]?.used_today || 0);
  const tokensUsedToday = Number(res.rows[0]?.tokens_used_today || 0);
  const dailyLimit = env.geminiDailyUserLimit;
  const dailyTokenBudget = env.geminiDailyUserTokenBudget;
  const cooldownSeconds = Math.max(0, Math.ceil((circuitOpenUntilMs - Date.now()) / 1000));

  return {
    usedToday,
    dailyLimit,
    remainingToday: Math.max(0, dailyLimit - usedToday),
    tokensUsedToday,
    dailyTokenBudget,
    remainingTokensToday: Math.max(0, dailyTokenBudget - tokensUsedToday),
    geminiConfigured: Boolean(env.geminiApiKey),
    cooldownSeconds,
  };
}

async function logLlmUsage({
  userId,
  paperId,
  language,
  provider,
  model,
  status,
  inputTokens = 0,
  outputTokens = 0,
  errorCode = null,
}) {
  await pool
    .query(
      `INSERT INTO llm_usage_logs
         (user_id, paper_id, language, provider, model, status, input_tokens, output_tokens, error_code)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        userId,
        paperId,
        language,
        provider,
        model,
        status,
        Math.max(0, Math.trunc(inputTokens || 0)),
        Math.max(0, Math.trunc(outputTokens || 0)),
        errorCode,
      ]
    )
    .catch(() => {});
}

async function fetchOwnedPaperForSummary(actor, paperId) {
  const pid = Number(paperId);
  if (!Number.isFinite(pid)) throw Errors.validation('Invalid paper ID.');

  const res = await pool.query(
    `SELECT id, owner_id, title, abstract, publication_year, venue, authors_text,
            full_text, current_version_id, processing_status, deleted_at
     FROM papers
     WHERE id = $1`,
    [pid]
  );
  const paper = res.rows[0];
  if (!paper) throw Errors.notFound('Paper not found.');
  if (Number(paper.owner_id) !== actor.id) {
    throw Errors.forbidden('You do not have permission to access this paper.');
  }
  if (paper.deleted_at) {
    throw Errors.notFound('Cannot summarize a paper in trash.');
  }

  const sourceText = String(paper.full_text || '').trim() || String(paper.abstract || '').trim();
  const contentHash = sourceText
    ? computeSha256(Buffer.from(`${paper.title}\n${paper.abstract}\n${paper.full_text || ''}`, 'utf8'))
    : null;

  return { paper, sourceText, contentHash };
}

function buildGeminiPayload({ paper, preparedText, language, includeThinkingConfig = true }) {
  const langSpec = LANGUAGE_INSTRUCTIONS[language];

  const prompt = [
    `You are an expert academic research assistant.`,
    `Task: Extract a comprehensive, section-by-section structured summary of the following research paper.`,
    `Target Language: ${langSpec.name}. ${langSpec.rule}`,
    `Strict Requirements:`,
    `1. Follow ALL major sections actually present in the paper in order (e.g., Abstract, 1. Introduction, 2. Background/Related Work, 3. Proposed Method/Architecture, 4. Implementation/Evaluation/Experimental Results, 5. Limitations/Discussion, 6. Conclusion). Do NOT skip major sections.`,
    `2. Under each section, include 3 to 6 concise, high-information bullet points (keyPoints) capturing core ideas, technical mechanisms, key equations/algorithms conceptually, and concrete quantitative results reported by the authors.`,
    `3. Write a 2-3 sentence "overview" capturing the core problem, proposed approach, and main result.`,
    `4. Ground EVERY statement strictly in the provided paper text. NEVER invent metrics, benchmarks, or sections not present in the paper.`,
    ``,
    `Paper Metadata:`,
    `- Title: ${paper.title}`,
    paper.authors_text ? `- Authors: ${paper.authors_text}` : '',
    paper.venue ? `- Venue: ${paper.venue}` : '',
    paper.publication_year ? `- Year: ${paper.publication_year}` : '',
    paper.abstract ? `\nMetadata Abstract:\n${paper.abstract}` : '',
    `\nExtracted Paper Text:\n${preparedText}`,
  ]
    .filter(Boolean)
    .join('\n');

  const generationConfig = {
    temperature: 0.2,
    maxOutputTokens: env.geminiMaxOutputTokens,
    responseMimeType: 'application/json',
    responseSchema: {
      type: 'OBJECT',
      required: ['overview', 'sections'],
      properties: {
        overview: { type: 'STRING' },
        sections: {
          type: 'ARRAY',
          items: {
            type: 'OBJECT',
            required: ['heading', 'keyPoints'],
            properties: {
              heading: { type: 'STRING' },
              keyPoints: {
                type: 'ARRAY',
                items: { type: 'STRING' },
              },
            },
          },
        },
      },
    },
  };

  if (includeThinkingConfig) {
    generationConfig.thinkingConfig = { thinkingBudget: 0 };
  }

  return {
    contents: [{ role: 'user', parts: [{ text: prompt }] }],
    generationConfig,
  };
}

async function callGeminiOnce({ paper, preparedText, language, model, includeThinkingConfig = true }) {
  const url = `${env.geminiApiBaseUrl}/${encodeURIComponent(model)}:generateContent`;
  // Only non-lite Flash models need thinkingBudget=0; flash-lite rejects thinkingConfig with 400 INVALID_ARGUMENT
  const supportsZeroThinking = /^gemini-(?:[23](?:\.\d+)?-)?flash(?!-lite)/i.test(model);
  const sentThinkingConfig = includeThinkingConfig && supportsZeroThinking;
  const body = buildGeminiPayload({
    paper,
    preparedText,
    language,
    includeThinkingConfig: sentThinkingConfig,
  });

  let response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': env.geminiApiKey,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(env.geminiTimeoutMs),
    });
  } catch (err) {
    const error = new Error(`Gemini request timed out or failed: ${err.message}`);
    error.kind = 'TRANSIENT';
    error.code = 'NETWORK_OR_TIMEOUT';
    throw error;
  }

  const rawText = await response.text();
  let json = null;
  try {
    json = rawText ? JSON.parse(rawText) : null;
  } catch {
    json = null;
  }

  if (!response.ok) {
    const apiStatus = json?.error?.status || '';
    const apiMsg = json?.error?.message || `HTTP ${response.status}`;

    // If a custom/older model rejects thinkingConfig with 400 (even generic INVALID_ARGUMENT), retry once without it
    if (response.status === 400 && sentThinkingConfig) {
      return callGeminiOnce({ paper, preparedText, language, model, includeThinkingConfig: false });
    }

    const err = new Error(`Gemini API (${model}) error ${response.status}: ${apiMsg}`);
    if (response.status === 429 || apiStatus === 'RESOURCE_EXHAUSTED') {
      err.kind = 'QUOTA_EXHAUSTED';
      err.code = 'RESOURCE_EXHAUSTED';
      const retryHeader = Number.parseInt(response.headers.get('retry-after') || '', 10);
      err.retryAfterSec = Number.isFinite(retryHeader) && retryHeader > 0 ? Math.min(300, retryHeader) : 60;
    } else if (response.status === 401 || response.status === 403) {
      err.kind = 'AUTH_ERROR';
      err.code = apiStatus || 'PERMISSION_DENIED';
    } else if (response.status >= 500) {
      err.kind = 'TRANSIENT';
      err.code = apiStatus || `HTTP_${response.status}`;
    } else {
      err.kind = 'BAD_REQUEST';
      err.code = apiStatus || `HTTP_${response.status}`;
    }
    throw err;
  }

  const candidate = json?.candidates?.[0];
  const parts = candidate?.content?.parts || [];
  const outputText = parts.map((p) => p?.text || '').join('').trim();
  const parsed = parseGeminiSummaryJson(outputText);

  const inputTokens = Number(json?.usageMetadata?.promptTokenCount || 0);
  const outputTokens = Number(json?.usageMetadata?.candidatesTokenCount || 0);

  return {
    overview: parsed.overview,
    sections: parsed.sections,
    inputTokens,
    outputTokens,
    model,
  };
}

/**
 * Stream structured JSON from Gemini SSE endpoint (`:streamGenerateContent?alt=sse`),
 * emitting partial `{ overview, sections }` incrementally as each section completes (~1.0-1.5s TTFT).
 */
async function callGeminiStreamOnce({
  paper,
  preparedText,
  language,
  model,
  onPartial,
  includeThinkingConfig = true,
}) {
  const url = `${env.geminiApiBaseUrl}/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`;
  // Only non-lite Flash models need thinkingBudget=0; flash-lite rejects thinkingConfig with 400 INVALID_ARGUMENT
  const supportsZeroThinking = /^gemini-(?:[23](?:\.\d+)?-)?flash(?!-lite)/i.test(model);
  const sentThinkingConfig = includeThinkingConfig && supportsZeroThinking;
  const body = buildGeminiPayload({
    paper,
    preparedText,
    language,
    includeThinkingConfig: sentThinkingConfig,
  });

  let response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
        'x-goog-api-key': env.geminiApiKey,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(env.geminiTimeoutMs),
    });
  } catch (err) {
    const error = new Error(`Gemini stream timed out or failed: ${err.message}`);
    error.kind = 'TRANSIENT';
    error.code = 'NETWORK_OR_TIMEOUT';
    throw error;
  }

  if (!response.ok) {
    const rawText = await response.text().catch(() => '');
    let json = null;
    try {
      json = rawText ? JSON.parse(rawText) : null;
    } catch {
      json = null;
    }
    const apiStatus = json?.error?.status || '';
    const apiMsg = json?.error?.message || `HTTP ${response.status}`;

    if (response.status === 400 && sentThinkingConfig) {
      return callGeminiStreamOnce({
        paper,
        preparedText,
        language,
        model,
        onPartial,
        includeThinkingConfig: false,
      });
    }

    const err = new Error(`Gemini stream API (${model}) error ${response.status}: ${apiMsg}`);
    if (response.status === 429 || apiStatus === 'RESOURCE_EXHAUSTED') {
      err.kind = 'QUOTA_EXHAUSTED';
      err.code = 'RESOURCE_EXHAUSTED';
      const retryHeader = Number.parseInt(response.headers.get('retry-after') || '', 10);
      err.retryAfterSec = Number.isFinite(retryHeader) && retryHeader > 0 ? Math.min(300, retryHeader) : 60;
    } else if (response.status === 401 || response.status === 403) {
      err.kind = 'AUTH_ERROR';
      err.code = apiStatus || 'PERMISSION_DENIED';
    } else if (response.status >= 500) {
      err.kind = 'TRANSIENT';
      err.code = apiStatus || `HTTP_${response.status}`;
    } else {
      err.kind = 'BAD_REQUEST';
      err.code = apiStatus || `HTTP_${response.status}`;
    }
    throw err;
  }

  if (!response.body) {
    const err = new Error('Gemini stream returned empty body.');
    err.kind = 'TRANSIENT';
    err.code = 'EMPTY_STREAM';
    throw err;
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let sseBuffer = '';
  let accumulatedJson = '';
  let inputTokens = 0;
  let outputTokens = 0;
  let lastEmittedOverview = '';
  let lastEmittedSections = 0;

  const processFrame = (frameLine) => {
    const line = frameLine.trim();
    if (!line.startsWith('data:')) return;
    const payloadStr = line.slice(5).trim();
    if (!payloadStr || payloadStr === '[DONE]') return;

    let frame;
    try {
      frame = JSON.parse(payloadStr);
    } catch {
      return;
    }

    if (frame?.usageMetadata) {
      if (typeof frame.usageMetadata.promptTokenCount === 'number') {
        inputTokens = frame.usageMetadata.promptTokenCount;
      }
      if (typeof frame.usageMetadata.candidatesTokenCount === 'number') {
        outputTokens = frame.usageMetadata.candidatesTokenCount;
      }
    }

    const parts = frame?.candidates?.[0]?.content?.parts || [];
    let chunkText = '';
    for (const p of parts) {
      if (p?.text) chunkText += p.text;
    }
    if (!chunkText) return;

    accumulatedJson += chunkText;
    if (onPartial) {
      const partial = extractPartialSummaryFromJsonBuffer(accumulatedJson);
      if (
        (partial.overview && partial.overview !== lastEmittedOverview) ||
        partial.sections.length > lastEmittedSections
      ) {
        lastEmittedOverview = partial.overview;
        lastEmittedSections = partial.sections.length;
        onPartial({
          overview: partial.overview,
          sections: partial.sections,
          model,
        });
      }
    }
  };

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      sseBuffer += decoder.decode(value, { stream: true });
      const lines = sseBuffer.split(/\r?\n/);
      sseBuffer = lines.pop() || '';
      for (const l of lines) {
        processFrame(l);
      }
    }
    sseBuffer += decoder.decode();
    if (sseBuffer.trim()) {
      for (const l of sseBuffer.split(/\r?\n/)) {
        processFrame(l);
      }
    }
  } catch (err) {
    const streamErr = new Error(`Gemini stream interrupted: ${err.message}`);
    streamErr.kind = 'TRANSIENT';
    streamErr.code = 'STREAM_INTERRUPTED';
    throw streamErr;
  }

  const parsed = parseGeminiSummaryJson(accumulatedJson);
  return {
    overview: parsed.overview,
    sections: parsed.sections,
    inputTokens,
    outputTokens,
    model,
  };
}

function buildFallbackPayload(paper, language, warningCode, quota) {
  const extractive = buildExtractiveSectionSummary({
    title: paper.title,
    abstract: paper.abstract,
    fullText: paper.full_text,
  });

  return {
    summary: {
      id: null,
      paperId: Number(paper.id),
      paperVersionId: paper.current_version_id ? Number(paper.current_version_id) : null,
      language,
      overview: extractive.overview,
      sections: extractive.sections,
      provider: 'extractive-fallback',
      model: 'deterministic-section-parser',
      inputTokens: 0,
      outputTokens: 0,
      truncated: extractive.truncated,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    },
    cached: false,
    fallback: true,
    warningCode,
    quota,
  };
}

/**
 * Retrieve cached summary (if available) + user's daily LLM quota state.
 * Never calls Gemini or spends tokens.
 */
export async function getPaperSummary(actor, paperId, rawLang = 'ko') {
  const language = normalizeLanguage(rawLang);
  const { paper, sourceText, contentHash } = await fetchOwnedPaperForSummary(actor, paperId);

  const [cachedRes, quota] = await Promise.all([
    contentHash
      ? pool.query(
          `SELECT * FROM paper_summaries
           WHERE paper_id = $1 AND language = $2 AND content_hash = $3`,
          [paper.id, language, contentHash]
        )
      : Promise.resolve({ rows: [] }),
    getUserLlmQuota(actor.id),
  ]);

  const cached = serializeSummaryRow(cachedRes.rows[0] || null);
  return {
    summary: cached,
    cached: Boolean(cached),
    fallback: false,
    warningCode: null,
    hasContent: Boolean(sourceText),
    processingStatus: paper.processing_status,
    quota,
  };
}

/**
 * Generate (or return cached) section-by-section summary in the requested language.
 * Protected by:
 * 1. PostgreSQL persistent cache keyed by (paper_id, language, content_hash)
 * 2. Single-flight in-flight deduplication against concurrent duplicate clicks
 * 3. Smart References trimming + hard character/token cap
 * 4. Per-user daily call limit & daily token budget (tracked in PostgreSQL)
 * 5. Primary -> Fallback Gemini model chain
 * 6. Circuit breaker cooldown + honest extractive fallback on 429 / quota exhaustion
 */
export async function generatePaperSummary(
  actor,
  paperId,
  { language: rawLang = 'ko', force = false, strict = false, stream = false, onPartial = null } = {}
) {
  const language = normalizeLanguage(rawLang);
  const { paper, sourceText, contentHash } = await fetchOwnedPaperForSummary(actor, paperId);

  if (!sourceText) {
    throw Errors.validation(
      'No extracted PDF text or abstract is available for this paper yet. Wait for PDF processing to complete.'
    );
  }

  // Layer 1: Persistent DB cache (zero tokens spent!)
  if (!force) {
    const cachedRes = await pool.query(
      `SELECT * FROM paper_summaries
       WHERE paper_id = $1 AND language = $2 AND content_hash = $3`,
      [paper.id, language, contentHash]
    );
    if (cachedRes.rows[0]) {
      const quota = await getUserLlmQuota(actor.id);
      return {
        summary: serializeSummaryRow(cachedRes.rows[0]),
        cached: true,
        fallback: false,
        warningCode: null,
        quota,
      };
    }
  }

  // Layer 2: Single-flight deduplication across concurrent requests (fan-out partial updates to all listeners!)
  const flightKey = `${paper.id}:${language}:${contentHash}`;
  const existingFlight = inFlightGenerations.get(flightKey);
  if (existingFlight) {
    if (onPartial) existingFlight.listeners.add(onPartial);
    try {
      return await existingFlight.promise;
    } finally {
      if (onPartial) existingFlight.listeners.delete(onPartial);
    }
  }

  const listeners = new Set();
  if (onPartial) listeners.add(onPartial);
  const emitPartial = (payload) => {
    for (const fn of listeners) {
      try {
        fn(payload);
      } catch {
        // ignore closed client listener
      }
    }
  };

  const runPromise = (async () => {
    const quota = await getUserLlmQuota(actor.id);

    // Layer 3: If Gemini API key is not configured, degrade cleanly to extractive outline
    if (!env.geminiApiKey) {
      if (strict) throw Errors.llmUnavailable('GEMINI_API_KEY is not configured on the server.');
      return buildFallbackPayload(paper, language, 'GEMINI_NOT_CONFIGURED', quota);
    }

    // Layer 4: Per-user daily call & token budget guard
    if (quota.usedToday >= quota.dailyLimit || quota.tokensUsedToday >= quota.dailyTokenBudget) {
      if (strict) {
        throw Errors.llmDailyLimitExceeded(quota);
      }
      return buildFallbackPayload(paper, language, 'LLM_DAILY_LIMIT_EXCEEDED', quota);
    }

    // Layer 5: Global Circuit Breaker cooldown after 429 RESOURCE_EXHAUSTED
    if (Date.now() < circuitOpenUntilMs) {
      if (strict) {
        throw Errors.llmQuotaExhausted(quota);
      }
      return buildFallbackPayload(paper, language, 'LLM_QUOTA_EXHAUSTED', quota);
    }

    // Preprocess: strip boilerplate headers/footers, numeric table grids, References, and enforce maxChars
    const prepared = preparePaperTextForSummary(sourceText, {
      maxChars: env.geminiMaxInputChars,
    });

    // Layer 6: Model fallback chain (primary -> fallback model)
    const modelsToTry = [env.geminiModel];
    if (env.geminiFallbackModel && env.geminiFallbackModel !== env.geminiModel) {
      modelsToTry.push(env.geminiFallbackModel);
    }

    let result = null;
    let lastError = null;
    let allQuotaExhausted = true;

    for (const model of modelsToTry) {
      // Allow 1 brief retry on transient 503 high-demand spikes (never retries 429 quota errors on the same model)
      for (let attempt = 1; attempt <= 2; attempt += 1) {
        try {
          result = stream
            ? await callGeminiStreamOnce({
                paper,
                preparedText: prepared.text,
                language,
                model,
                onPartial: emitPartial,
              })
            : await callGeminiOnce({
                paper,
                preparedText: prepared.text,
                language,
                model,
              });
          await logLlmUsage({
            userId: actor.id,
            paperId: paper.id,
            language,
            provider: 'gemini',
            model: result.model,
            status: 'SUCCESS',
            inputTokens: result.inputTokens,
            outputTokens: result.outputTokens,
          });
          break;
        } catch (err) {
          lastError = err;
          const isQuota = err.kind === 'QUOTA_EXHAUSTED';
          if (!isQuota) allQuotaExhausted = false;

          if (err.kind === 'TRANSIENT' && attempt === 1) {
            await new Promise((r) => setTimeout(r, 1200));
            continue;
          }

          await logLlmUsage({
            userId: actor.id,
            paperId: paper.id,
            language,
            provider: 'gemini',
            model,
            status: isQuota ? 'QUOTA_EXHAUSTED' : 'FAILED',
            errorCode: err.code || err.kind || 'UNKNOWN',
          });
          break;
        }
      }

      if (result) break;
      // Do not retry auth errors on fallback model
      if (lastError?.kind === 'AUTH_ERROR') {
        allQuotaExhausted = false;
        break;
      }
    }

    if (!result) {
      if (allQuotaExhausted && lastError?.kind === 'QUOTA_EXHAUSTED') {
        const retrySec = lastError.retryAfterSec || 60;
        circuitOpenUntilMs = Date.now() + retrySec * 1000;
        const freshQuota = await getUserLlmQuota(actor.id);
        if (strict) throw Errors.llmQuotaExhausted(freshQuota);
        return buildFallbackPayload(paper, language, 'LLM_QUOTA_EXHAUSTED', freshQuota);
      }

      const freshQuota = await getUserLlmQuota(actor.id);
      const warnCode = lastError?.kind === 'AUTH_ERROR' ? 'LLM_AUTH_ERROR' : 'LLM_UNAVAILABLE';
      if (strict) throw Errors.llmUnavailable(lastError?.message);
      return buildFallbackPayload(paper, language, warnCode, freshQuota);
    }

    // Persist real Gemini summary in PostgreSQL cache (never caches fallbacks!)
    const savedRes = await pool.query(
      `INSERT INTO paper_summaries (
         paper_id, paper_version_id, owner_id, language, content_hash,
         overview, sections, provider, model, input_tokens, output_tokens, truncated
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, 'gemini', $8, $9, $10, $11)
       ON CONFLICT (paper_id, language, content_hash) DO UPDATE SET
         paper_version_id = EXCLUDED.paper_version_id,
         overview = EXCLUDED.overview,
         sections = EXCLUDED.sections,
         provider = EXCLUDED.provider,
         model = EXCLUDED.model,
         input_tokens = EXCLUDED.input_tokens,
         output_tokens = EXCLUDED.output_tokens,
         truncated = EXCLUDED.truncated,
         updated_at = now()
       RETURNING *`,
      [
        paper.id,
        paper.current_version_id,
        actor.id,
        language,
        contentHash,
        result.overview,
        JSON.stringify(result.sections),
        result.model,
        result.inputTokens,
        result.outputTokens,
        prepared.truncated,
      ]
    );

    await recordAudit({
      actorId: actor.id,
      action: 'PAPER_SUMMARY_GENERATED',
      targetType: 'paper',
      targetId: paper.id,
      afterState: {
        language,
        model: result.model,
        sectionCount: result.sections.length,
        inputTokens: result.inputTokens,
        outputTokens: result.outputTokens,
        noiseLinesRemoved: prepared.noiseLinesRemoved,
        referencesStripped: prepared.referencesStripped,
        truncated: prepared.truncated,
      },
    });

    const freshQuota = await getUserLlmQuota(actor.id);
    return {
      summary: serializeSummaryRow(savedRes.rows[0]),
      cached: false,
      fallback: false,
      warningCode: null,
      quota: freshQuota,
    };
  })();

  inFlightGenerations.set(flightKey, { promise: runPromise, listeners });
  try {
    return await runPromise;
  } finally {
    inFlightGenerations.delete(flightKey);
  }
}

/**
 * Pre-validate ownership, language, and extractable content BEFORE opening SSE headers,
 * so 400/403/404 errors still return standard JSON HTTP error envelopes.
 */
export async function assertCanStreamPaperSummary(actor, paperId, rawLang = 'ko') {
  const language = normalizeLanguage(rawLang);
  const { sourceText } = await fetchOwnedPaperForSummary(actor, paperId);
  if (!sourceText) {
    throw Errors.validation(
      'No extracted PDF text or abstract is available for this paper yet. Wait for PDF processing to complete.'
    );
  }
  return { language };
}
