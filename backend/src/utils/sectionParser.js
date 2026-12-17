/**
 * Pure deterministic PDF text preprocessing, References trimming,
 * smart head+tail truncation, Gemini JSON response validation,
 * and extractive section-outline fallback (zero external dependencies).
 */

const REFERENCES_HEADING_RE =
  /(?:^|\n)\s*(?:(?:\d+\.?|[IVX]+\.?)\s+)?(?:references|bibliography|acknowledg(?:e)?ments?\s*\n+\s*references|참\s*고\s*문\s*헌)\s*(?:\n|$)/gi;

// Matches inline References headings in single-line-per-page pdfjs-dist output
// (e.g., IEEE small-caps "R EFERENCES", all-caps "REFERENCES [1]", Korean "참 고 문 헌")
const INLINE_REFERENCES_HEADING_RE =
  /(?:^|\s)(?:(?:(?:\d+\.?|[IVX]+\.?)\s+)?(?:R\s+EFERENCES|B\s+IBLIOGRAPHY)\b|(?:(?:\d+\.?|[IVX]+\.?)\s+)?참\s*고\s*문\s*헌(?=\s|$|\[|\d)|(?:(?:\d+\.?|[IVX]+\.?)\s+)?(?:REFERENCES|BIBLIOGRAPHY|References|Bibliography)\s+(?=\[\s*\d+\s*\]|1\.\s))/g;

// Inline publisher license/copyright footers embedded inside single-line-per-page PDF text
const INLINE_BOILERPLATE_RE =
  /(?:(?:\$?\d{1,3}\.\d{2}\s*)?©\s*\d{4}\s*(?:IEEE|ACM)\s*(?:\|\s*DOI:\s*10\.\d{4,9}\/\S+)?\s*)?Authorized licensed use limited to:[^\n]{0,220}?Restrictions apply\.?/gi;

const BOILERPLATE_LINE_RE =
  /(?:authorized licensed use limited to|downloaded on .+ from ieee xplore|restrictions apply\.?|permission from ieee must be obtained|©\s*\d{4}\s*(?:ieee|acm)|doi:\s*10\.\d{4,9}\/\S+|^\s*page\s+\d+(?:\s+of\s+\d+)?\s*$|^\s*-\s*\d+\s*-\s*$)/i;

const SECTION_HEADING_RE =
  /^\s*(?:(abstract|초록|요약|introduction|background|related work|motivation|methodology|method|methods|proposed method|system design|architecture|design|implementation|evaluation|experiments|experimental results|results|discussion|limitations|future work|conclusion|conclusions|서론|관련 연구|제안 방법|시스템 설계|구현|실험 결과|평가|결론|한계점)|((?:\d+(?:\.\d+)?|[IVX]{1,4})\.?\s+[A-Z가-힣][^\n]{2,80}))\s*$/i;

function isDenseNumericNoiseLine(line) {
  const compact = line.replace(/\s+/g, '');
  if (compact.length < 18) return false;
  // Never drop lines containing clear natural-language sentences (multiple multi-letter words)
  const words = line.match(/\b[A-Za-z가-힣]{4,}\b/g) || [];
  if (words.length >= 4) return false;
  const nonAlpha = (compact.match(/[^A-Za-z가-힣]/g) || []).length;
  return nonAlpha / compact.length >= 0.7;
}

/**
 * Clean extracted PDF text:
 * 1) Strip trailing References starting at the FIRST heading past 50% (both line-delimited & inline pdfjs-dist)
 * 2) Strip inline IEEE/ACM license/copyright footers safely without dropping surrounding page text
 * 3) Strip repeated page headers/footers & dense numeric table grids (noise) while preserving all prose results
 * 4) Enforce hard maxChars budget (preserving head + conclusion tail)
 */
export function preparePaperTextForSummary(rawText, { maxChars = 60000 } = {}) {
  let cleaned = String(rawText || '')
    .replace(/\r\n/g, '\n')
    .replace(/([A-Za-z])-\n([a-z])/g, '$1$2')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  const originalChars = cleaned.length;
  let referencesStripped = false;
  let noiseLinesRemoved = 0;

  // Step 1: Strip References / Bibliography starting at the FIRST heading past 50% of the document
  // Handles both multi-line PDFs ("References\n") and single-line-per-page pdfjs-dist output ("R EFERENCES", "참 고 문 헌")
  if (cleaned.length > 1200) {
    const threshold = cleaned.length * 0.5;
    let firstRefIndex = -1;
    let match;

    REFERENCES_HEADING_RE.lastIndex = 0;
    while ((match = REFERENCES_HEADING_RE.exec(cleaned)) !== null) {
      if (match.index >= threshold) {
        firstRefIndex = match.index;
        break;
      }
    }

    INLINE_REFERENCES_HEADING_RE.lastIndex = 0;
    while ((match = INLINE_REFERENCES_HEADING_RE.exec(cleaned)) !== null) {
      if (match.index >= threshold && (firstRefIndex === -1 || match.index < firstRefIndex)) {
        firstRefIndex = match.index;
        break;
      }
    }

    if (firstRefIndex !== -1) {
      cleaned = cleaned.slice(0, firstRefIndex).trim();
      referencesStripped = true;
    }
  }

  const preNoiseCleaned = cleaned;

  // Step 2a: Strip inline publisher license/copyright footers embedded inside long page strings
  cleaned = cleaned.replace(INLINE_BOILERPLATE_RE, () => {
    noiseLinesRemoved += 1;
    return ' ';
  });
  cleaned = cleaned.replace(/[ \t]{2,}/g, ' ').replace(/\n{3,}/g, '\n\n').trim();

  // Step 2b: Strip repeated page headers/footers (>= 3 non-consecutive occurrences across pages),
  // short boilerplate lines (<= 220 chars), and dense numeric table grids
  const rawLines = cleaned.split('\n');
  if (rawLines.length >= 12) {
    const linePositions = new Map();
    const normalizeHeaderKey = (l) =>
      l
        .trim()
        .toLowerCase()
        .replace(/\b\d+\b/g, '#')
        .replace(/\s+/g, ' ');

    for (let idx = 0; idx < rawLines.length; idx += 1) {
      const trimmed = rawLines[idx].trim();
      if (trimmed.length >= 6 && trimmed.length <= 110 && !SECTION_HEADING_RE.test(trimmed)) {
        const key = normalizeHeaderKey(trimmed);
        let posList = linePositions.get(key);
        if (!posList) {
          posList = [];
          linePositions.set(key, posList);
        }
        posList.push(idx);
      }
    }

    const repeatedHeaderKeys = new Set();
    for (const [key, posList] of linePositions.entries()) {
      if (posList.length >= 3) {
        const avgGap = (posList[posList.length - 1] - posList[0]) / (posList.length - 1);
        if (avgGap >= 4) {
          repeatedHeaderKeys.add(key);
        }
      }
    }

    const filteredLines = [];
    for (const line of rawLines) {
      const trimmed = line.trim();
      if (!trimmed) {
        filteredLines.push('');
        continue;
      }
      if (trimmed.length <= 220 && BOILERPLATE_LINE_RE.test(trimmed)) {
        noiseLinesRemoved += 1;
        continue;
      }
      if (trimmed.length >= 6 && trimmed.length <= 110 && !SECTION_HEADING_RE.test(trimmed)) {
        const key = normalizeHeaderKey(trimmed);
        if (repeatedHeaderKeys.has(key)) {
          noiseLinesRemoved += 1;
          continue;
        }
      }
      if (isDenseNumericNoiseLine(trimmed)) {
        noiseLinesRemoved += 1;
        continue;
      }
      filteredLines.push(trimmed);
    }

    cleaned = filteredLines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  }

  // Safety invariant: never wipe out a non-empty paper body via noise heuristics
  if (!cleaned && preNoiseCleaned) {
    cleaned = preNoiseCleaned;
  }

  let truncated = false;
  if (cleaned.length > maxChars) {
    const headLen = Math.floor(maxChars * 0.78);
    const tailLen = Math.floor(maxChars * 0.18);
    const head = cleaned.slice(0, headLen).trim();
    const tail = cleaned.slice(cleaned.length - tailLen).trim();
    cleaned = `${head}\n\n[... middle text truncated to stay within token budget ...]\n\n${tail}`;
    truncated = true;
  }

  return {
    text: cleaned,
    originalChars,
    finalChars: cleaned.length,
    referencesStripped,
    noiseLinesRemoved,
    truncated,
  };
}

function extractSentences(block, maxCount = 4) {
  const flat = String(block || '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!flat) return [];

  const rawSentences = flat.split(/(?<=[.!?。])\s+/);
  const picked = [];
  for (const s of rawSentences) {
    const clean = s.trim();
    if (clean.length < 25 || clean.length > 420) continue;
    // Skip pure numeric/citation noise lines
    if (/^[\d\s.,()[\]-]+$/.test(clean)) continue;
    picked.push(clean);
    if (picked.length >= maxCount) break;
  }

  if (picked.length === 0 && flat.length > 0) {
    picked.push(flat.slice(0, 320) + (flat.length > 320 ? '…' : ''));
  }
  return picked;
}

/**
 * Deterministic extractive section-by-section fallback when Gemini API is
 * unconfigured or temporarily quota-exhausted.
 * Never fabricates translations or claims; extracts authentic sections from the PDF text.
 */
export function buildExtractiveSectionSummary({ title = '', abstract = '', fullText = '' } = {}) {
  const prepared = preparePaperTextForSummary(fullText, { maxChars: 80000 });
  const lines = prepared.text.split('\n');
  const sections = [];

  if (abstract && abstract.trim().length >= 30) {
    sections.push({
      heading: 'Abstract',
      keyPoints: extractSentences(abstract, 3),
    });
  }

  let currentHeading = null;
  let currentBuffer = [];
  let lastSectionNumber = 0;

  // Figure labels and footnotes ("2 slots future used", "34 layers 28.54") also start with a number:
  // a real numbered heading is capitalized, has no closing period, and continues the section order
  const isHeading = (line) => {
    if (line.length > 90 || !SECTION_HEADING_RE.test(line)) return false;
    const numbered = line.match(/^(\d+)(?:\.\d+)*\.?\s+(.*)$/);
    if (!numbered) return true;
    const major = Number(numbered[1]);
    if (!/^[A-Z가-힣]/.test(numbered[2]) || numbered[2].endsWith('.')) return false;
    if (major < lastSectionNumber || major > lastSectionNumber + 1) return false;
    lastSectionNumber = major;
    return true;
  };

  const flushSection = () => {
    const body = currentBuffer.join(' ').trim();
    if (!body) return;
    const pts = extractSentences(body, 4);
    if (pts.length === 0) return;
    const heading = currentHeading || (sections.length === 0 ? 'Main Content' : `Section ${sections.length + 1}`);
    // Avoid duplicating Abstract if already added from metadata
    if (heading.toLowerCase() === 'abstract' && sections.some((s) => s.heading.toLowerCase() === 'abstract')) {
      return;
    }
    sections.push({ heading, keyPoints: pts });
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    if (isHeading(line)) {
      flushSection();
      currentHeading = line.replace(/\s+/g, ' ').trim();
      currentBuffer = [];
    } else {
      currentBuffer.push(line);
    }
  }
  flushSection();

  // If the PDF text was extracted as a single line without line breaks, split inline numbered sections
  if (sections.length <= 1 && prepared.text.length > 120) {
    const inlineChunks = prepared.text.split(
      /(?=\b(?:[1-9]\.\s+[A-Z][A-Za-z0-9\s&-]{2,45}\b|Abstract\b|Introduction\b|Conclusion\b))/g
    );
    if (inlineChunks.length > 1) {
      const rebuilt = [];
      for (const chunk of inlineChunks) {
        const trimmed = chunk.trim();
        if (trimmed.length < 35) continue;
        const headMatch = trimmed.match(/^((?:[1-9]\.\s+)?[A-Z][A-Za-z0-9\s&-]{2,45})(?:\s+|:|\n)([\s\S]+)$/);
        if (headMatch) {
          rebuilt.push({
            heading: headMatch[1].trim(),
            keyPoints: extractSentences(headMatch[2], 3),
          });
        } else {
          rebuilt.push({
            heading: rebuilt.length === 0 ? 'Overview' : `Section ${rebuilt.length + 1}`,
            keyPoints: extractSentences(trimmed, 3),
          });
        }
      }
      if (rebuilt.length > 0) {
        sections.splice(0, sections.length, ...rebuilt.slice(0, 12));
      }
    }
  }

  const cappedSections = sections.slice(0, 40);
  const overview =
    (abstract && extractSentences(abstract, 2).join(' ')) ||
    (cappedSections[0]?.keyPoints?.[0]) ||
    (title ? `${title}` : '');

  return {
    overview,
    sections: cappedSections,
    truncated: prepared.truncated,
  };
}

/**
 * Safely parse and validate Gemini's JSON output into { overview, sections }.
 * Rejects malformed or empty payloads so corrupt data is never cached.
 */
export function parseGeminiSummaryJson(rawText) {
  let text = String(rawText || '').trim();
  if (!text) {
    throw new Error('Gemini returned an empty summary response.');
  }

  // Strip accidental markdown code fences
  if (text.startsWith('```')) {
    text = text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
  }

  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    // Attempt extracting outermost JSON object if surrounded by extra prose
    const firstBrace = text.indexOf('{');
    const lastBrace = text.lastIndexOf('}');
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      parsed = JSON.parse(text.slice(firstBrace, lastBrace + 1));
    } else {
      throw new Error(`Invalid JSON from Gemini: ${err.message}`);
    }
  }

  if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.sections)) {
    throw new Error('Gemini summary JSON missing required "sections" array.');
  }

  const overview = typeof parsed.overview === 'string' ? parsed.overview.trim() : '';
  const sections = [];
  for (const item of parsed.sections) {
    if (!item || typeof item !== 'object') continue;
    const heading = String(item.heading || '').trim();
    const keyPoints = Array.isArray(item.keyPoints)
      ? item.keyPoints.map((p) => String(p || '').trim()).filter(Boolean)
      : [];
    if (heading && keyPoints.length > 0) {
      sections.push({ heading, keyPoints: keyPoints.slice(0, 10) });
    }
  }

  if (sections.length === 0) {
    throw new Error('Gemini summary contained zero valid sections.');
  }

  return {
    overview: overview || sections[0].keyPoints[0],
    sections: sections.slice(0, 20),
    outlook: parseOutlook(parsed.outlook),
  };
}

const OUTLOOK_KEYS = ['limitations', 'futureWork'];

function parseOutlook(raw) {
  if (!raw || !OUTLOOK_KEYS.every((key) => Array.isArray(raw[key]))) return null;
  return Object.fromEntries(
    OUTLOOK_KEYS.map((key) => [
      key,
      raw[key]
        .map((item) => ({
          point: String(item?.point || '').trim(),
          quote: String(item?.quote || '').trim(),
        }))
        .filter((item) => item.point)
        .slice(0, 8),
    ])
  );
}

// Compare letters and digits only: PDF text has stray spaces, line breaks and hyphenation
const normalizeForMatch = (text) =>
  String(text || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '');

const MAX_QUOTE_GAPS = 2; // tables, figures or page breaks cutting through one sentence
const MAX_GAP_CHARS = 4000;
const MIN_QUOTE_PIECE = 15;

/**
 * True when every character of `needle` appears in `text`, in order, as one run or as a few long
 * runs. PDF extraction can drop a table into the middle of a sentence; changed words still fail.
 */
function containsQuote(text, needle, from = 0, gapsLeft = MAX_QUOTE_GAPS) {
  const window = from === 0 ? text : text.slice(from, from + MAX_GAP_CHARS + needle.length);
  if (window.includes(needle)) return true;
  if (gapsLeft === 0 || needle.length < MIN_QUOTE_PIECE * 2) return false;

  // Longest prefix of the quote found in the text
  let low = 0;
  let high = needle.length - 1;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (window.includes(needle.slice(0, mid))) low = mid;
    else high = mid - 1;
  }
  // The inserted table may share a few first letters with the rest of the quote: back off slightly
  for (let len = low; len >= Math.max(MIN_QUOTE_PIECE, low - 3); len -= 1) {
    const rest = needle.slice(len);
    if (rest.length < MIN_QUOTE_PIECE) continue;
    const piece = needle.slice(0, len);
    for (let at = window.indexOf(piece); at !== -1; at = window.indexOf(piece, at + 1)) {
      if (containsQuote(text, rest, from + at + len, gapsLeft - 1)) return true;
    }
  }
  return false;
}

/**
 * Keep only limitations/future work whose quote really appears in the paper.
 * A list whose items were all rejected becomes null ("unknown"), so the UI never claims
 * "the paper does not mention it" because of a bad quote.
 */
export function verifyOutlookQuotes(outlook, ...sourceTexts) {
  if (!outlook) return null;
  const haystacks = sourceTexts.map(normalizeForMatch);
  const isQuoted = (quote) => {
    const needle = normalizeForMatch(quote);
    return needle.length >= 12 && haystacks.some((text) => containsQuote(text, needle));
  };
  return Object.fromEntries(
    OUTLOOK_KEYS.map((key) => {
      const verified = outlook[key].filter((item) => isQuoted(item.quote));
      return [key, outlook[key].length > 0 && verified.length === 0 ? null : verified];
    })
  );
}

/**
 * Safely scan a partially streamed JSON buffer from Gemini and extract:
 * - Completed "overview" string (if its closing quote has arrived)
 * - All completed section objects inside "sections": [ {...}, {...} ]
 * Uses a proper JSON string/escape/brace scanner so quotes or braces inside text never break parsing.
 */
export function extractPartialSummaryFromJsonBuffer(rawBuf) {
  let text = String(rawBuf || '');
  if (!text) return { overview: '', sections: [] };
  if (text.trimStart().startsWith('```')) {
    text = text.replace(/^\s*```(?:json)?\s*/i, '');
  }

  // 1. Extract completed "overview" JSON string value
  let overview = '';
  const overviewKeyMatch = /"overview"\s*:\s*"/.exec(text);
  if (overviewKeyMatch) {
    const strStart = overviewKeyMatch.index + overviewKeyMatch[0].length - 1;
    let escaped = false;
    for (let i = strStart + 1; i < text.length; i += 1) {
      const ch = text[i];
      if (escaped) {
        escaped = false;
        continue;
      }
      if (ch === '\\') {
        escaped = true;
        continue;
      }
      if (ch === '"') {
        try {
          overview = JSON.parse(text.slice(strStart, i + 1)).trim();
        } catch {
          overview = '';
        }
        break;
      }
    }
  }

  // 2. Extract every completed section object inside "sections": [ ... ]
  const sections = [];
  const sectionsKeyMatch = /"sections"\s*:\s*\[/.exec(text);
  if (sectionsKeyMatch) {
    let i = sectionsKeyMatch.index + sectionsKeyMatch[0].length;
    let inString = false;
    let escaped = false;
    let depth = 0;
    let objStart = -1;

    for (; i < text.length; i += 1) {
      const ch = text[i];
      if (inString) {
        if (escaped) {
          escaped = false;
        } else if (ch === '\\') {
          escaped = true;
        } else if (ch === '"') {
          inString = false;
        }
        continue;
      }

      if (ch === '"') {
        inString = true;
      } else if (ch === '{') {
        if (depth === 0) objStart = i;
        depth += 1;
      } else if (ch === '}') {
        depth -= 1;
        if (depth === 0 && objStart !== -1) {
          try {
            const parsedObj = JSON.parse(text.slice(objStart, i + 1));
            const heading = String(parsedObj?.heading || '').trim();
            const keyPoints = Array.isArray(parsedObj?.keyPoints)
              ? parsedObj.keyPoints.map((p) => String(p || '').trim()).filter(Boolean)
              : [];
            if (heading && keyPoints.length > 0) {
              sections.push({ heading, keyPoints: keyPoints.slice(0, 10) });
            }
          } catch {
            // ignore incomplete/malformed chunk
          }
          objStart = -1;
        }
      } else if (ch === ']' && depth === 0) {
        break;
      }
    }
  }

  return { overview, sections };
}
