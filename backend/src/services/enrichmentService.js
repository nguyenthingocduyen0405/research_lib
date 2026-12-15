import { env } from '../config/env.js';
import { normalizeDoi, normalizeArxivId } from '../utils/normalizers.js';
import {
  classifyVenueRank,
  extractIdentifiersFromText,
  computeTitleSimilarity,
} from '../utils/venueRanking.js';

// In-memory cache for OpenAlex source 2-year mean citedness (TTL: 6 hours)
const SOURCE_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const sourceMetricsCache = new Map();

export function clearSourceMetricsCache() {
  sourceMetricsCache.clear();
}

function buildHeaders() {
  const mailto = env.openalexMailto ? ` (mailto:${env.openalexMailto})` : '';
  return {
    Accept: 'application/json',
    'User-Agent': `ResearchHub/1.0${mailto}`,
  };
}

function appendMailto(url) {
  if (!env.openalexMailto) return url;
  const sep = url.includes('?') ? '&' : '?';
  return `${url}${sep}mailto=${encodeURIComponent(env.openalexMailto)}`;
}

async function fetchJsonSafe(url, timeoutMs = 5000) {
  try {
    const res = await fetch(appendMailto(url), {
      headers: buildHeaders(),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

function extractShortOpenAlexId(rawId) {
  if (!rawId) return null;
  const s = String(rawId).trim();
  const idx = s.lastIndexOf('/');
  return idx >= 0 ? s.slice(idx + 1) : s;
}

function isPreprintSource(source) {
  if (!source) return true;
  const type = String(source.type || '').toLowerCase();
  const name = String(source.display_name || '').toLowerCase();
  if (type === 'repository') return true;
  return /\b(arxiv|biorxiv|medrxiv|ssrn|corr|preprint|zenodo|hal)\b/i.test(name);
}

/**
 * Pick the best published venue source from an OpenAlex work.
 * Prefers published conference/journal sources over preprint repositories (e.g. arXiv).
 */
function pickBestSource(work) {
  const candidates = [];
  if (work?.primary_location?.source) {
    candidates.push(work.primary_location.source);
  }
  if (Array.isArray(work?.locations)) {
    for (const loc of work.locations) {
      if (loc?.source) candidates.push(loc.source);
    }
  }
  if (candidates.length === 0) return null;

  // Prefer a source that matches a known CORE venue rank
  for (const src of candidates) {
    if (src.display_name && classifyVenueRank(src.display_name)) {
      return src;
    }
  }
  // Next prefer a non-repository (journal/conference) source
  const published = candidates.find((src) => !isPreprintSource(src) && src.display_name);
  if (published) return published;

  return candidates.find((src) => src.display_name) || null;
}

async function fetchSourceTwoYearCitedness(sourceId) {
  const shortId = extractShortOpenAlexId(sourceId);
  if (!shortId) return null;

  const cacheKey = `${env.openalexSourcesUrl}|${shortId}`;
  const cached = sourceMetricsCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.value;
  }

  const data = await fetchJsonSafe(
    `${env.openalexSourcesUrl}/${encodeURIComponent(shortId)}`,
    4000
  );
  const rawVal = data?.summary_stats?.['2yr_mean_citedness'];
  const numericVal =
    typeof rawVal === 'number' && Number.isFinite(rawVal) && rawVal >= 0
      ? Math.round(rawVal * 100) / 100
      : null;

  sourceMetricsCache.set(cacheKey, {
    value: numericVal,
    expiresAt: Date.now() + SOURCE_CACHE_TTL_MS,
  });
  return numericVal;
}

async function lookupOpenAlexByDoi(normalizedDoi) {
  if (!normalizedDoi) return null;
  const doiUrl = `https://doi.org/${normalizedDoi}`;
  const work = await fetchJsonSafe(
    `${env.openalexApiUrl}/${encodeURIComponent(doiUrl)}`,
    5000
  );
  return work && work.id ? work : null;
}

async function lookupOpenAlexByArxivId(normalizedArxivId) {
  if (!normalizedArxivId) return null;

  // 1. Direct lookup via arXiv's registered DOI namespace (10.48550/arXiv.<id>)
  const arxivDoiWork = await lookupOpenAlexByDoi(`10.48550/arxiv.${normalizedArxivId}`);
  if (arxivDoiWork) return arxivDoiWork;

  // 2. Fallback: filter by arXiv landing URL
  const filterUrl = `${env.openalexApiUrl}?filter=locations.landing_page_url:${encodeURIComponent(
    `https://arxiv.org/abs/${normalizedArxivId}`
  )}&per-page=1`;
  const data = await fetchJsonSafe(filterUrl, 5000);
  const hit = data?.results?.[0];
  return hit && hit.id ? hit : null;
}

async function lookupOpenAlexByTitle(rawTitle) {
  const title = String(rawTitle || '').trim();
  if (!title || title === 'Untitled Paper') return null;

  // Require meaningful title length (>= 15 chars and >= 3 tokens) to avoid ambiguous matches
  const tokens = title.split(/\s+/).filter(Boolean);
  if (title.length < 15 || tokens.length < 3) return null;

  // Sanitize characters that have special meaning in OpenAlex filter syntax (:, ,, |)
  const filterSafeTitle = title
    .replace(/[:|,;!?()[\]{}"']+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // Prefer strict title.search filter first; fall back to general search
  let data = await fetchJsonSafe(
    `${env.openalexApiUrl}?filter=title.search:${encodeURIComponent(filterSafeTitle)}&per-page=5`,
    5000
  );
  if (!Array.isArray(data?.results) || data.results.length === 0) {
    data = await fetchJsonSafe(
      `${env.openalexApiUrl}?search=${encodeURIComponent(filterSafeTitle)}&per-page=5`,
      5000
    );
  }
  const results = Array.isArray(data?.results) ? data.results : [];

  let best = null;
  let bestScore = 0;
  for (const item of results) {
    const candidateTitle = item?.display_name || item?.title || '';
    const score = computeTitleSimilarity(title, candidateTitle);
    if (score >= 0.85) {
      if (
        score > bestScore ||
        (score === bestScore && (item.cited_by_count || 0) > (best?.cited_by_count || 0))
      ) {
        best = item;
        bestScore = score;
      }
    }
  }
  return best;
}

/**
 * Automatically enrich a paper with authoritative metrics (OpenAlex) and venue rank (CORE).
 * Never fabricates missing values and never throws fatal errors on external API outages.
 *
 * @param {object} input
 * @param {string} [input.title]
 * @param {string|null} [input.doi]
 * @param {string|null} [input.arxivId]
 * @param {string|null} [input.venue]
 * @param {string} [input.fullText]
 * @param {boolean} [input.forceExternal=false] - Force OpenAlex lookup even when auto-enrichment is disabled? (respects env unless explicitly overridden)
 */
export async function enrichPaperMetadata({
  title = '',
  doi = null,
  arxivId = null,
  venue = '',
  fullText = '',
  skipExternal = false,
} = {}) {
  const fromText = extractIdentifiersFromText(fullText);
  const resolvedDoi = normalizeDoi(doi) || fromText.doi || null;
  const resolvedArxivId = normalizeArxivId(arxivId) || fromText.arxivId || null;

  let work = null;
  if (!skipExternal && env.enableAutoEnrichment) {
    if (resolvedDoi) {
      work = await lookupOpenAlexByDoi(resolvedDoi);
    }
    if (!work && resolvedArxivId) {
      work = await lookupOpenAlexByArxivId(resolvedArxivId);
    }
    if (!work && title) {
      work = await lookupOpenAlexByTitle(title);
    }
  }

  let citationCount = null;
  let venueIf2yr = null;
  let openalexId = null;
  let enrichedVenue = String(venue || '').trim();
  let enrichedYear = null;
  let enrichedDoi = resolvedDoi;
  let enrichedTitle = null;
  let enrichedAuthors = [];

  if (work) {
    openalexId = extractShortOpenAlexId(work.id);

    if (typeof work.cited_by_count === 'number' && Number.isFinite(work.cited_by_count) && work.cited_by_count >= 0) {
      citationCount = Math.trunc(work.cited_by_count);
    }

    const pubYear = Number.parseInt(work.publication_year, 10);
    if (Number.isFinite(pubYear) && pubYear >= 1800 && pubYear <= 2100) {
      enrichedYear = pubYear;
    }

    if (work.doi) {
      enrichedDoi = normalizeDoi(work.doi) || enrichedDoi;
    }

    if (work.display_name || work.title) {
      enrichedTitle = String(work.display_name || work.title).trim();
    }

    if (Array.isArray(work.authorships)) {
      enrichedAuthors = work.authorships
        .map((a) => a?.author?.display_name)
        .filter(Boolean)
        .slice(0, 30);
    }

    const bestSource = pickBestSource(work);
    if (bestSource?.display_name) {
      if (!enrichedVenue || /\b(arxiv|preprint)\b/i.test(enrichedVenue)) {
        enrichedVenue = bestSource.display_name;
      }
      // Only fetch 2yr mean citedness for published conferences/journals, not preprint repositories (e.g. arXiv)
      if (bestSource.id && !isPreprintSource(bestSource)) {
        venueIf2yr = await fetchSourceTwoYearCitedness(bestSource.id);
      }
    }
  }

  // Classify venue rank deterministically via CORE table (check enriched venue first, then original venue)
  const venueRank = classifyVenueRank(enrichedVenue) || classifyVenueRank(venue) || null;

  let metricsSource = null;
  if (work && venueRank) {
    metricsSource = 'openalex+core';
  } else if (work) {
    metricsSource = 'openalex';
  } else if (venueRank) {
    metricsSource = 'core';
  }

  return {
    matchedOpenAlex: Boolean(work),
    openalexId,
    citationCount,
    venueIf2yr,
    venueRank,
    metricsSource,
    extractedDoi: fromText.doi,
    extractedArxivId: fromText.arxivId,
    resolvedDoi: enrichedDoi,
    resolvedArxivId,
    resolvedVenue: enrichedVenue || null,
    resolvedYear: enrichedYear,
    resolvedTitle: enrichedTitle,
    resolvedAuthors: enrichedAuthors,
  };
}
