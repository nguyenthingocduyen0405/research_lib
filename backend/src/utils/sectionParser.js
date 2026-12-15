/**
 * Pure deterministic PDF text preprocessing, References trimming,
 * smart head+tail truncation, Gemini JSON response validation,
 * and extractive section-outline fallback (zero external dependencies).
 */

const REFERENCES_HEADING_RE =
  /(?:^|\n)\s*(?:(?:\d+\.?|[IVX]+\.?)\s+)?(?:references|bibliography|acknowledg(?:e)?ments?\s*\n+\s*references|참고\s*문헌)\s*(?:\n|$)/gi;

const SECTION_HEADING_RE =
  /^\s*(?:(abstract|초록|요약|introduction|background|related work|motivation|methodology|method|methods|proposed method|system design|architecture|design|implementation|evaluation|experiments|experimental results|results|discussion|limitations|future work|conclusion|conclusions|서론|관련 연구|제안 방법|시스템 설계|구현|실험 결과|평가|결론|한계점)|((?:\d+(?:\.\d+)?|[IVX]{1,4})\.?\s+[A-Z가-힣][^\n]{2,80}))\s*$/i;

/**
 * Clean extracted PDF text, strip trailing References to save 25-40% tokens,
 * and enforce a hard maxChars budget (preserving head + conclusion tail).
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

  // Strip References / Bibliography starting at the FIRST heading past 50% of the document
  // (using the first match handles PDFs with running "References" page headers across multiple pages)
  if (cleaned.length > 1200) {
    let firstRefIndex = -1;
    let match;
    REFERENCES_HEADING_RE.lastIndex = 0;
    while ((match = REFERENCES_HEADING_RE.exec(cleaned)) !== null) {
      if (match.index >= cleaned.length * 0.5) {
        firstRefIndex = match.index;
        break;
      }
    }
    if (firstRefIndex !== -1) {
      cleaned = cleaned.slice(0, firstRefIndex).trim();
      referencesStripped = true;
    }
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

    if (line.length <= 90 && SECTION_HEADING_RE.test(line)) {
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

  const cappedSections = sections.slice(0, 14);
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
  };
}
