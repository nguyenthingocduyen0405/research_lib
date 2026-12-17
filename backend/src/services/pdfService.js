import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import { validatePdfBuffer } from '../utils/normalizers.js';

/**
 * Safely parse PDF structure, page count, embedded metadata, and text
 * using pdfjs-dist with JavaScript evaluation disabled (security requirement).
 * Never invents fake metadata when embedded PDF metadata is missing.
 */
export async function extractPdfContent(buffer) {
  const basic = validatePdfBuffer(buffer);
  if (!basic.valid) {
    throw new Error(basic.reason);
  }

  const uint8 = new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  const loadingTask = pdfjsLib.getDocument({
    data: uint8,
    isEvalSupported: false,
    useSystemFonts: false,
    disableFontFace: true,
    verbosity: pdfjsLib.VerbosityLevel.ERRORS,
  });

  const pdfDoc = await loadingTask.promise;
  try {
    const pageCount = pdfDoc.numPages;
    const textParts = [];
    const maxPagesToExtract = Math.min(pageCount, 200);

    for (let pageNum = 1; pageNum <= maxPagesToExtract; pageNum += 1) {
      const page = await pdfDoc.getPage(pageNum);
      const textContent = await page.getTextContent();
      const pageText = textContent.items
        // Keep line breaks: section headings are only recognizable on their own line
        .map((item) => ('str' in item ? item.str + (item.hasEOL ? '\n' : '') : ''))
        .join(' ')
        .replace(/[^\S\n]+/g, ' ')
        .replace(/ ?\n[ \n]*/g, '\n')
        .trim();
      if (pageText) {
        textParts.push(pageText);
      }
      page.cleanup();
    }

    let extractedMeta = {};
    try {
      const meta = await pdfDoc.getMetadata();
      const info = meta?.info || {};
      if (typeof info.Title === 'string' && info.Title.trim()) {
        extractedMeta.title = info.Title.trim();
      }
      if (typeof info.Author === 'string' && info.Author.trim()) {
        extractedMeta.authors = info.Author.split(/[;,]/).map((s) => s.trim()).filter(Boolean);
      }
      if (typeof info.Subject === 'string' && info.Subject.trim()) {
        extractedMeta.subject = info.Subject.trim();
      }
      if (typeof info.Keywords === 'string' && info.Keywords.trim()) {
        extractedMeta.keywords = info.Keywords.split(/[;,]/).map((s) => s.trim()).filter(Boolean);
      }
      if (typeof info.CreationDate === 'string' && info.CreationDate.trim()) {
        const yearMatch = info.CreationDate.match(/D:(\d{4})/);
        if (yearMatch) {
          const y = Number.parseInt(yearMatch[1], 10);
          if (y >= 1800 && y <= 2100) extractedMeta.publicationYear = y;
        }
      }
    } catch {
      // Missing PDF metadata is normal; never fabricate values
      extractedMeta = {};
    }

    return {
      pageCount,
      fullText: textParts.join('\n\n'),
      extractedMeta,
    };
  } finally {
    await pdfDoc.destroy();
  }
}
