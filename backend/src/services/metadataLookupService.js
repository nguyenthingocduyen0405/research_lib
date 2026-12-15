import { env } from '../config/env.js';
import { Errors } from '../utils/errors.js';
import { normalizeDoi, normalizeArxivId } from '../utils/normalizers.js';

function stripXmlTags(text) {
  return String(text || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Lookup authoritative metadata from Crossref by DOI.
 * Never fabricates fields that Crossref does not return.
 */
export async function lookupCrossrefByDoi(rawDoi) {
  const normalized = normalizeDoi(rawDoi);
  if (!normalized) {
    throw Errors.validation('Please provide a valid DOI.');
  }

  const url = `${env.crossrefApiUrl}/${encodeURIComponent(normalized)}`;
  let response;
  try {
    response = await fetch(url, {
      headers: {
        Accept: 'application/json',
        'User-Agent': 'ResearchHub/1.0 (Academic Paper Manager)',
      },
      signal: AbortSignal.timeout(8000),
    });
  } catch (err) {
    throw Errors.externalLookupFailed(
      `Failed to contact Crossref API for DOI "${normalized}": ${err.message}`
    );
  }

  if (response.status === 404) {
    throw Errors.notFound(`DOI "${normalized}" was not found in Crossref.`);
  }
  if (!response.ok) {
    throw Errors.externalLookupFailed(`Crossref API returned status ${response.status}.`);
  }

  const payload = await response.json();
  const msg = payload?.message;
  if (!msg) {
    throw Errors.externalLookupFailed('Crossref returned an unexpected response format.');
  }

  const title = Array.isArray(msg.title) ? msg.title[0] : msg.title;
  const authors = Array.isArray(msg.author)
    ? msg.author
        .map((a) => [a.given, a.family].filter(Boolean).join(' ').trim() || a.name || '')
        .filter(Boolean)
    : [];
  const publishedParts =
    msg.published?.['date-parts']?.[0] ||
    msg['published-print']?.['date-parts']?.[0] ||
    msg['published-online']?.['date-parts']?.[0] ||
    msg.created?.['date-parts']?.[0];
  const publicationYear = publishedParts?.[0] ? Number.parseInt(publishedParts[0], 10) : null;
  const venue = Array.isArray(msg['container-title']) ? msg['container-title'][0] || '' : '';
  const abstract = msg.abstract ? stripXmlTags(msg.abstract) : '';
  const keywords = Array.isArray(msg.subject) ? msg.subject.slice(0, 15) : [];

  return {
    title: title ? stripXmlTags(title) : null,
    authors,
    abstract,
    publicationYear: Number.isFinite(publicationYear) ? publicationYear : null,
    venue: venue ? stripXmlTags(venue) : '',
    doi: normalized,
    arxivId: null,
    keywords,
    sourceUrl: msg.URL || `https://doi.org/${normalized}`,
    source: 'crossref',
  };
}

/**
 * Lookup authoritative metadata from arXiv Atom API by arXiv ID.
 * Never fabricates fields that arXiv does not return.
 */
export async function lookupArxivById(rawArxivId) {
  const normalized = normalizeArxivId(rawArxivId);
  if (!normalized) {
    throw Errors.validation('Please provide a valid arXiv ID (e.g. 2309.06180).');
  }

  const url = `${env.arxivApiUrl}?id_list=${encodeURIComponent(normalized)}`;
  let response;
  try {
    response = await fetch(url, {
      headers: {
        Accept: 'application/atom+xml',
        'User-Agent': 'ResearchHub/1.0 (Academic Paper Manager)',
      },
      signal: AbortSignal.timeout(8000),
    });
  } catch (err) {
    throw Errors.externalLookupFailed(
      `Failed to contact arXiv API for ID "${normalized}": ${err.message}`
    );
  }

  if (!response.ok) {
    throw Errors.externalLookupFailed(`arXiv API returned status ${response.status}.`);
  }

  const xml = await response.text();
  const entryMatch = xml.match(/<entry>([\s\S]*?)<\/entry>/i);
  if (!entryMatch) {
    throw Errors.notFound(`arXiv ID "${normalized}" was not found.`);
  }
  const entry = entryMatch[1];

  const extractTag = (tag) => {
    const m = entry.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'i'));
    return m ? stripXmlTags(m[1]) : '';
  };

  const title = extractTag('title');
  if (!title || title.toLowerCase() === 'error') {
    throw Errors.notFound(`arXiv ID "${normalized}" was not found.`);
  }

  const authors = [];
  const authorRegex = /<author>\s*<name>([\s\S]*?)<\/name>[\s\S]*?<\/author>/gi;
  let authorMatch;
  while ((authorMatch = authorRegex.exec(entry)) !== null) {
    const name = stripXmlTags(authorMatch[1]);
    if (name) authors.push(name);
  }

  const abstract = extractTag('summary');
  const published = extractTag('published');
  const yearMatch = published.match(/^(\d{4})/);
  const publicationYear = yearMatch ? Number.parseInt(yearMatch[1], 10) : null;
  const doi = extractTag('arxiv:doi') || null;
  const journalRef = extractTag('arxiv:journal_ref') || 'arXiv preprint';

  const categories = [];
  const catRegex = /<category[^>]*term="([^"]+)"/gi;
  let catMatch;
  while ((catMatch = catRegex.exec(entry)) !== null) {
    if (catMatch[1]) categories.push(catMatch[1]);
  }

  return {
    title,
    authors,
    abstract,
    publicationYear,
    venue: journalRef,
    doi: doi ? normalizeDoi(doi) : null,
    arxivId: normalized,
    keywords: [...new Set(categories)].slice(0, 15),
    sourceUrl: `https://arxiv.org/abs/${normalized}`,
    source: 'arxiv',
  };
}
