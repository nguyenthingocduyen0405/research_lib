import crypto from 'node:crypto';

export function normalizeEmail(email) {
  return String(email || '').trim().toLowerCase();
}

export function normalizeDoi(doi) {
  if (!doi) return null;
  let value = String(doi).trim();
  value = value.replace(/^https?:\/\/(dx\.)?doi\.org\//i, '');
  value = value.replace(/^doi:\s*/i, '');
  value = value.trim().toLowerCase();
  if (!value) return null;
  return value;
}

export function normalizeArxivId(arxivId) {
  if (!arxivId) return null;
  let value = String(arxivId).trim();
  value = value.replace(/^https?:\/\/arxiv\.org\/(abs|pdf)\//i, '');
  value = value.replace(/\.pdf$/i, '');
  value = value.replace(/^arxiv:\s*/i, '');
  // Strip version suffix (e.g. 2309.06180v2 -> 2309.06180) for duplicate detection
  value = value.replace(/v\d+$/i, '');
  value = value.trim().toLowerCase();
  if (!value) return null;
  return value;
}

export function normalizeTagName(name) {
  return String(name || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

export function normalizeAuthorName(name) {
  return String(name || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

export function computeSha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

/**
 * Rule R4: Synchronous validation of uploaded PDF buffer before storage.
 * Checks non-empty, PDF magic header (%PDF-1.x or %PDF-2.x), and presence of %%EOF / trailer.
 */
export function validatePdfBuffer(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 32) {
    return { valid: false, reason: 'File is empty or too small to be a valid PDF.' };
  }
  const header = buffer.subarray(0, 1024).toString('latin1');
  const headerMatch = header.match(/%PDF-(\d\.\d)/);
  if (!headerMatch || header.indexOf('%PDF-') > 16) {
    return { valid: false, reason: 'Missing valid %PDF- file signature.' };
  }
  const tail = buffer.subarray(Math.max(0, buffer.length - 4096)).toString('latin1');
  if (!tail.includes('%%EOF')) {
    return { valid: false, reason: 'Truncated or corrupted PDF (missing %%EOF marker).' };
  }
  return { valid: true, pdfVersion: headerMatch[1] };
}

export function parsePositiveInt(value, fallback, { min = 1, max = 100 } = {}) {
  const n = Number.parseInt(String(value ?? ''), 10);
  if (!Number.isFinite(n) || n < min) return fallback;
  return Math.min(n, max);
}

export function parseKeywords(input) {
  if (!input) return [];
  if (Array.isArray(input)) {
    return [...new Set(input.map((s) => String(s).trim()).filter(Boolean))].slice(0, 30);
  }
  return [
    ...new Set(
      String(input)
        .split(/[,;]/)
        .map((s) => s.trim())
        .filter(Boolean)
    ),
  ].slice(0, 30);
}

export function parseAuthors(input) {
  if (!input) return [];
  if (Array.isArray(input)) {
    return input.map((a) => (typeof a === 'string' ? a : a?.name || '')).map((s) => s.trim()).filter(Boolean);
  }
  return String(input)
    .split(/[;\n,]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function decodeUploadedFilename(name) {
  const raw = String(name || 'paper.pdf');
  try {
    // Multer 1.x decodes multipart filenames as latin1; recover original UTF-8 (Korean/Vietnamese/etc.)
    const utf8 = Buffer.from(raw, 'latin1').toString('utf8');
    if (utf8 && !utf8.includes('\uFFFD') && /[^\x00-\x7F]/.test(utf8)) {
      return utf8;
    }
  } catch {
    // fallback to raw
  }
  return raw;
}

export function sanitizeFilename(name) {
  const decoded = decodeUploadedFilename(name);
  const base = decoded
    .replace(/[/\\:*?"<>|\x00-\x1F]/g, '_')
    .replace(/[^\p{L}\p{N}.\- ()_]/gu, '_')
    .replace(/_+/g, '_')
    .trim();
  return base || 'paper.pdf';
}

function escapeBibtex(value) {
  return String(value || '')
    .replace(/[{}]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function generateBibtex(paper) {
  const authors = Array.isArray(paper.authors)
    ? paper.authors
    : paper.authors_text
      ? paper.authors_text.split(',').map((s) => s.trim()).filter(Boolean)
      : [];
  const firstAuthorLast = (authors[0] || 'unknown')
    .split(/\s+/)
    .slice(-1)[0]
    .replace(/[^a-zA-Z0-9]/g, '')
    .toLowerCase() || 'paper';
  const year = paper.publication_year || 'nd';
  const titleToken = (paper.title || 'untitled')
    .split(/\s+/)
    .find((w) => w.replace(/[^a-zA-Z0-9]/g, '').length >= 3) || 'work';
  const key = `${firstAuthorLast}${year}${titleToken.replace(/[^a-zA-Z0-9]/g, '').toLowerCase()}`;

  const entryType = paper.venue && /conference|proc|symposium|workshop|neurips|icml|iclr|osdi|sosp|asplos|eurosys|acl|cvpr/i.test(paper.venue)
    ? 'inproceedings'
    : 'article';

  const fields = [];
  fields.push(`  title = {${escapeBibtex(paper.title)}}`);
  if (authors.length > 0) {
    fields.push(`  author = {${authors.map(escapeBibtex).join(' and ')}}`);
  }
  if (paper.publication_year) {
    fields.push(`  year = {${paper.publication_year}}`);
  }
  if (paper.venue) {
    const venueField = entryType === 'inproceedings' ? 'booktitle' : 'journal';
    fields.push(`  ${venueField} = {${escapeBibtex(paper.venue)}}`);
  }
  if (paper.doi) {
    fields.push(`  doi = {${escapeBibtex(paper.doi)}}`);
  }
  if (paper.arxiv_id) {
    fields.push(`  eprint = {${escapeBibtex(paper.arxiv_id)}}`);
    fields.push(`  archivePrefix = {arXiv}`);
  }
  if (paper.source_url) {
    fields.push(`  url = {${escapeBibtex(paper.source_url)}}`);
  }
  if (paper.keywords?.length) {
    fields.push(`  keywords = {${paper.keywords.map(escapeBibtex).join(', ')}}`);
  }

  return `@${entryType}{${key},\n${fields.join(',\n')}\n}`;
}

export function generateRis(paper) {
  const authors = Array.isArray(paper.authors)
    ? paper.authors
    : paper.authors_text
      ? paper.authors_text.split(',').map((s) => s.trim()).filter(Boolean)
      : [];
  const lines = ['TY  - JOUR'];
  lines.push(`TI  - ${paper.title || ''}`);
  for (const author of authors) {
    lines.push(`AU  - ${author}`);
  }
  if (paper.publication_year) lines.push(`PY  - ${paper.publication_year}`);
  if (paper.venue) lines.push(`JO  - ${paper.venue}`);
  if (paper.abstract) lines.push(`AB  - ${paper.abstract.replace(/\r?\n/g, ' ')}`);
  if (paper.doi) lines.push(`DO  - ${paper.doi}`);
  if (paper.source_url) lines.push(`UR  - ${paper.source_url}`);
  for (const kw of paper.keywords || []) {
    lines.push(`KW  - ${kw}`);
  }
  lines.push('ER  - ');
  return lines.join('\n');
}
