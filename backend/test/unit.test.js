import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeDoi,
  normalizeArxivId,
  validatePdfBuffer,
  generateBibtex,
  generateRis,
  parsePositiveInt,
  sanitizeFilename,
} from '../src/utils/normalizers.js';
import { assertProcessingTransition, assertReadingStatus } from '../src/utils/stateMachine.js';
import { buildSamplePdfBuffer } from '../src/utils/samplePdf.js';
import { extractPdfContent } from '../src/services/pdfService.js';
import {
  classifyVenueRank,
  extractIdentifiersFromText,
  computeTitleSimilarity,
} from '../src/utils/venueRanking.js';
import {
  preparePaperTextForSummary,
  buildExtractiveSectionSummary,
  parseGeminiSummaryJson,
} from '../src/utils/sectionParser.js';

test('U1 (R4): PDF validation accepts valid PDF and rejects fake/truncated files', () => {
  const validPdf = buildSamplePdfBuffer({ title: 'Valid Paper', pages: ['Hello world'] });
  assert.equal(validatePdfBuffer(validPdf).valid, true);

  assert.equal(validatePdfBuffer(Buffer.from('<html>not a pdf</html>')).valid, false);
  assert.equal(validatePdfBuffer(Buffer.from('%PDF-1.4 truncated without eof marker')).valid, false);
  assert.equal(validatePdfBuffer(Buffer.alloc(0)).valid, false);
});

test('U2 (R1): DOI and arXiv ID normalization strips prefixes, case, and version suffix', () => {
  assert.equal(normalizeDoi('https://doi.org/10.1145/3600006.3613165'), '10.1145/3600006.3613165');
  assert.equal(normalizeDoi('DOI: 10.1145/3600006.3613165 '), '10.1145/3600006.3613165');
  assert.equal(normalizeArxivId('https://arxiv.org/abs/2309.06180v2'), '2309.06180');
  assert.equal(normalizeArxivId('arXiv:2309.06180v1'), '2309.06180');
  assert.equal(normalizeArxivId('https://arxiv.org/pdf/1706.03762.pdf'), '1706.03762');
});

test('U3 (R10): Processing state machine enforces allowed transitions and rejects illegal shortcuts', () => {
  assert.doesNotThrow(() => assertProcessingTransition('UPLOADING', 'PENDING'));
  assert.doesNotThrow(() => assertProcessingTransition('PENDING', 'PROCESSING'));
  assert.doesNotThrow(() => assertProcessingTransition('PROCESSING', 'READY'));
  assert.doesNotThrow(() => assertProcessingTransition('PROCESSING', 'FAILED'));
  assert.doesNotThrow(() => assertProcessingTransition('FAILED', 'PENDING'));
  assert.doesNotThrow(() => assertProcessingTransition('READY', 'UPLOADING'));

  assert.throws(() => assertProcessingTransition('UPLOADING', 'READY'), /INVALID_STATE_TRANSITION|not permitted/);
  assert.throws(() => assertProcessingTransition('METADATA_ONLY', 'READY'));
  assert.throws(() => assertProcessingTransition('PENDING', 'READY'));

  assert.doesNotThrow(() => assertReadingStatus('UNREAD'));
  assert.doesNotThrow(() => assertReadingStatus('READING'));
  assert.doesNotThrow(() => assertReadingStatus('COMPLETED'));
  assert.throws(() => assertReadingStatus('ARCHIVED'));
});

test('U4: Citation exporters generate valid BibTeX and RIS without fabricating missing fields', () => {
  const paper = {
    title: 'PagedAttention for LLM Serving',
    authors: ['Woosuk Kwon', 'Ion Stoica'],
    publication_year: 2023,
    venue: 'SOSP 2023',
    doi: '10.1145/3600006.3613165',
    arxiv_id: '2309.06180',
    keywords: ['LLM Serving', 'KV Cache'],
  };
  const bib = generateBibtex(paper);
  assert.match(bib, /@inproceedings\{kwon2023pagedattention,/);
  assert.match(bib, /author = \{Woosuk Kwon and Ion Stoica\}/);
  assert.match(bib, /doi = \{10\.1145\/3600006\.3613165\}/);

  const ris = generateRis(paper);
  assert.match(ris, /^TY  - JOUR/m);
  assert.match(ris, /^TI  - PagedAttention for LLM Serving/m);
  assert.match(ris, /^AU  - Woosuk Kwon/m);
  assert.match(ris, /^ER  - /m);
});

test('U5: PDF extractor safely extracts pages, text, and embedded metadata via pdfjs-dist', async () => {
  const buf = buildSamplePdfBuffer({
    title: 'Distributed KV Cache Scheduling',
    author: 'Alice Kim, Bob Park',
    keywords: 'KV-Cache, Scheduling',
    pages: [
      'First page discusses disaggregated prefill and decode workers.',
      'Second page evaluates latency under bursty workloads.',
    ],
  });
  const res = await extractPdfContent(buf);
  assert.equal(res.pageCount, 2);
  assert.match(res.fullText, /disaggregated prefill/);
  assert.match(res.fullText, /bursty workloads/);
  assert.equal(res.extractedMeta.title, 'Distributed KV Cache Scheduling');
  assert.deepEqual(res.extractedMeta.authors, ['Alice Kim', 'Bob Park']);
  assert.equal(parsePositiveInt('-5', 10), 10);
  assert.equal(parsePositiveInt('999', 10, { max: 50 }), 50);

  // Recover UTF-8 Korean/Vietnamese filenames mangled as latin1 by Multer 1.x
  const koMangled = Buffer.from('개인 연구 논문 보고서.pdf', 'utf8').toString('latin1');
  assert.equal(sanitizeFilename(koMangled), '개인 연구 논문 보고서.pdf');
  const viMangled = Buffer.from('Báo cáo nghiên cứu.pdf', 'utf8').toString('latin1');
  assert.equal(sanitizeFilename(viMangled), 'Báo cáo nghiên cứu.pdf');
});

test('U6: CORE venue rank classifier accurately ranks known venues and returns null for preprints/unknowns', () => {
  // CORE A* flagship venues
  assert.equal(classifyVenueRank('SOSP 2023'), 'A*');
  assert.equal(classifyVenueRank('OSDI 2022'), 'A*');
  assert.equal(classifyVenueRank('Proceedings of NeurIPS 2024'), 'A*');
  assert.equal(classifyVenueRank('ICLR 2024'), 'A*');
  assert.equal(classifyVenueRank('IEEE/ACM International Symposium on Microarchitecture (MICRO)'), 'A*');
  assert.equal(classifyVenueRank('IEEE Transactions on Pattern Analysis and Machine Intelligence'), 'A*');
  assert.equal(classifyVenueRank('USENIX FAST 2024'), 'A*');

  // CORE A venues (including FPGA/hardware conferences)
  assert.equal(classifyVenueRank('ACM/SIGDA FPGA 2025'), 'A');
  assert.equal(classifyVenueRank('Design Automation Conference (DAC 2024)'), 'A');
  assert.equal(classifyVenueRank('IEEE FCCM 2024'), 'A');
  assert.equal(classifyVenueRank('ACM Symposium on Cloud Computing (SoCC)'), 'A');

  // CORE B & C venues
  assert.equal(classifyVenueRank('IEEE ICDCS 2023'), 'B');
  assert.equal(classifyVenueRank('IEEE Access'), 'C');

  // Preprints, generic English words, and unknown venues MUST return null (never fabricate!)
  assert.equal(classifyVenueRank('arXiv preprint'), null);
  assert.equal(classifyVenueRank('CoRR / arXiv:2310.08560'), null);
  assert.equal(classifyVenueRank('Fast Inference Workshop on Custom Chips'), null);
  assert.equal(classifyVenueRank('Local University Internal Tech Report'), null);
  assert.equal(classifyVenueRank(''), null);
});

test('U7: Identifier extractor parses DOI/arXiv from PDF body and title similarity guards false matches', () => {
  const sampleText = `
    Proceedings of the 29th Symposium on Operating Systems Principles (SOSP '23)
    DOI: https://doi.org/10.1145/3600006.3613165.
    Preprint available at arXiv:2309.06180v2 [cs.LG]
  `;
  const ids = extractIdentifiersFromText(sampleText);
  assert.equal(ids.doi, '10.1145/3600006.3613165');
  assert.equal(ids.arxivId, '2309.06180');

  // Strict title similarity check prevents attaching metrics from unrelated papers
  assert.equal(
    computeTitleSimilarity(
      'Efficient Memory Management for Large Language Model Serving with PagedAttention',
      'Efficient Memory Management for Large Language Model Serving with PagedAttention!'
    ),
    1
  );
  assert.ok(
    computeTitleSimilarity(
      'Efficient Memory Management for Large Language Model Serving with PagedAttention',
      'Attention Is All You Need'
    ) < 0.3
  );
});

test('U8 (Summary Token Protection): Strips trailing References and enforces head+tail maxChars budget', () => {
  const intro = '1. Introduction\nThis paper references prior work on KV caching and memory paging. '.repeat(20);
  const method = '2. Proposed Method\nWe design a two-level block table for zero-copy prefix sharing. '.repeat(25);
  const conclusion = '5. Conclusion\nOur system achieves 3.2x higher throughput with less than 4% waste.';
  const refs =
    '\nReferences\n' +
    '[1] Author A. Some cited paper. 2020.\n'.repeat(20) +
    '\nReferences\n' +
    '[21] Author B. Another cited paper on next page. 2021.\n'.repeat(20);
  const full = `${intro}\n\n${method}\n\n${conclusion}\n${refs}`;

  const stripped = preparePaperTextForSummary(full, { maxChars: 10000 });
  assert.equal(stripped.referencesStripped, true);
  assert.equal(stripped.truncated, false);
  assert.doesNotMatch(stripped.text, /\[1\] Author A/);
  assert.match(stripped.text, /5\. Conclusion/);

  const truncated = preparePaperTextForSummary(full, { maxChars: 1200 });
  assert.equal(truncated.truncated, true);
  assert.ok(truncated.finalChars <= 1300);
  assert.match(truncated.text, /1\. Introduction/);
  assert.match(truncated.text, /5\. Conclusion/);
});

test('U9 (Summary Parser & Fallback): Parses strict Gemini JSON and extracts deterministic sections without LLM', () => {
  const fenced = '```json\n{"overview":"Core overview.","sections":[{"heading":"1. 서론","keyPoints":["핵심 문제 정의","동기 설명"]}]}\n```';
  const parsed = parseGeminiSummaryJson(fenced);
  assert.equal(parsed.overview, 'Core overview.');
  assert.equal(parsed.sections.length, 1);
  assert.equal(parsed.sections[0].heading, '1. 서론');
  assert.equal(parsed.sections[0].keyPoints.length, 2);

  assert.throws(() => parseGeminiSummaryJson('not json at all'));
  assert.throws(() => parseGeminiSummaryJson('{"overview":"x","sections":[]}'));

  const ext = buildExtractiveSectionSummary({
    title: 'Sample System',
    abstract: 'This abstract explains the core problem in distributed serving systems.',
    fullText:
      '1. Introduction\nModern serving systems face severe memory fragmentation across long prompts.\n\n2. Method\nWe partition KV cache blocks dynamically across GPU memory pools.\n\n3. Conclusion\nThroughput improves by 2.8x on A100 benchmarks.',
  });
  assert.ok(ext.sections.length >= 3);
  assert.equal(ext.sections[0].heading, 'Abstract');
  assert.ok(ext.sections.some((s) => /Introduction/i.test(s.heading)));
  assert.ok(ext.sections.some((s) => /Conclusion/i.test(s.heading)));
});
