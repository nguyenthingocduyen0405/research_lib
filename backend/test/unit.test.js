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
  extractPartialSummaryFromJsonBuffer,
  verifyOutlookQuotes,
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

test('U8 (Summary Token Protection): Strips repeated headers/footers, numeric table noise, References, and enforces maxChars budget', () => {
  const repeatedHeader = 'Proceedings of IEEE FCCM 2025 - Page ';
  const boilerplate = 'Authorized licensed use limited to: Chonbuk National University. Restrictions apply.';
  const tableNoise = '12.4  8.3  99.1  0.42  15.8  7.1  0.03  88.2  44.1  19.0';
  const intro =
    `${repeatedHeader}1\n${boilerplate}\n1. Introduction\nThis paper references prior work on KV caching and memory paging.\n` +
    `${repeatedHeader}2\n` +
    'This paper introduces paged attention blocks for memory efficiency.\n'.repeat(16);
  const method =
    `${repeatedHeader}3\n${tableNoise}\n2. Proposed Method\nWe design a two-level block table for zero-copy prefix sharing.\n` +
    `${repeatedHeader}4\n` +
    'Our scheduler achieves deterministic low latency across concurrent hardware kernels.\n'.repeat(18);
  const conclusion = '5. Conclusion\nOur system achieves 3.2x higher throughput with less than 4% waste.';
  const refs =
    '\nReferences\n' +
    '[1] Author A. Some cited paper. 2020.\n'.repeat(20) +
    '\nReferences\n' +
    '[21] Author B. Another cited paper on next page. 2021.\n'.repeat(20);
  const full = `${intro}\n\n${method}\n\n${conclusion}\n${refs}`;

  const stripped = preparePaperTextForSummary(full, { maxChars: 10000 });
  assert.equal(stripped.referencesStripped, true);
  assert.ok(stripped.noiseLinesRemoved >= 6);
  assert.equal(stripped.truncated, false);
  assert.doesNotMatch(stripped.text, /\[1\] Author A/);
  assert.doesNotMatch(stripped.text, /Authorized licensed use limited/);
  assert.doesNotMatch(stripped.text, /Proceedings of IEEE FCCM/);
  assert.doesNotMatch(stripped.text, /12\.4\s+8\.3\s+99\.1/);
  assert.match(stripped.text, /5\. Conclusion/);

  const truncated = preparePaperTextForSummary(full, { maxChars: 1200 });
  assert.equal(truncated.truncated, true);
  assert.ok(truncated.finalChars <= 1300);
  assert.match(truncated.text, /1\. Introduction/);
  assert.match(truncated.text, /5\. Conclusion/);

  // Regression: single-line-per-page pdfjs-dist output with inline IEEE Xplore license footer & "R EFERENCES"
  const ieeeFooter =
    '31.00 ©2026 IEEE | DOI: 10.1109/FCCM68464.2026.00032 Authorized licensed use limited to: Jeonbuk National University. Downloaded on August 15,2026 at 18:38:38 UTC from IEEE Xplore. Restrictions apply.';
  const ieeePage1 =
    'I. INTRODUCTION ' +
    'Reconfigurable FPGA fabrics accelerate robotic autonomy pipelines with microsecond preemption. '.repeat(20) +
    ieeeFooter;
  const ieeePage2 =
    'II. ARCHITECTURE ' +
    'Shadow state registers and 512-bit DMA checkpointing enable deterministic hardware context switches. '.repeat(20) +
    ieeeFooter;
  const ieeePage3 =
    'III. CONCLUSION ' +
    'Our monolithic 3D FPGA prototype achieves 50% LUT savings across dynamic workloads. ' +
    'R EFERENCES [1] A. Smith et al., IEEE FCCM 2024. ' +
    '[2] B. Lee et al., FPGA 2025. '.repeat(12) +
    ieeeFooter;
  const realisticIeee = [ieeePage1, ieeePage2, ieeePage1, ieeePage2, ieeePage3].join('\n\n');
  const ieeeCleaned = preparePaperTextForSummary(realisticIeee, { maxChars: 60000 });
  assert.equal(ieeeCleaned.referencesStripped, true);
  assert.ok(ieeeCleaned.noiseLinesRemoved >= 4);
  assert.ok(ieeeCleaned.finalChars > 5000);
  assert.doesNotMatch(ieeeCleaned.text, /Authorized licensed use limited/);
  assert.doesNotMatch(ieeeCleaned.text, /\[1\] A\. Smith/);
  assert.match(ieeeCleaned.text, /III\. CONCLUSION/);
});

test('U13 (Outlook Verification): keeps real quotes, drops invented ones, and separates "none" from "unknown"', () => {
  const source = 'We presented a mid-\ndleware. Future work is planned: we want to minimize communication over- head for smaller messages.';
  const parse = (outlook) =>
    parseGeminiSummaryJson(JSON.stringify({ overview: 'o', sections: [{ heading: 'h', keyPoints: ['k'] }], outlook })).outlook;
  const real = { point: 'Reduce overhead', quote: 'we want to minimize communication overhead for smaller messages' };
  const fake = { point: 'Port to ASIC', quote: 'we plan to port the whole design to an ASIC' };

  assert.deepEqual(verifyOutlookQuotes(parse({ limitations: [], futureWork: [real, fake] }), source), {
    limitations: [],
    futureWork: [real],
  });
  assert.equal(verifyOutlookQuotes(parse({ limitations: [fake], futureWork: [] }), source).limitations, null);
  assert.equal(verifyOutlookQuotes(parse(undefined), source), null);

  // Real case (ResNet paper): a table lands in the middle of the sentence
  const split =
    'The testing result of this 1202-layer network\nis worse than that of our 110-layer network, although both\ntraining data 07+12 VGG-16 73.2 70.4 Table 7. Object detection\nhave similar training error.';
  const check = (quote) =>
    verifyOutlookQuotes({ limitations: [{ point: 'p', quote }], futureWork: [] }, split).limitations;
  const quote =
    'The testing result of this 1202-layer network is worse than that of our 110-layer network, although both training data have similar training error.';
  assert.equal(check(quote)?.length, 1);
  assert.equal(check(quote.replace('worse', 'better')), null);
  assert.equal(check(quote.replace('similar', 'much lower')), null);
});

test('U12 (Extractive Headings): figure labels are not headings, Conclusion is kept, and "References [ 1 ]" is stripped', () => {
  const body = 'The system handles many concurrent requests with predictable latency. '.repeat(6);
  const headings = Array.from({ length: 16 }, (_, i) => `${i + 1} Topic Number${i + 1}\n${body}`);
  const ext = buildExtractiveSectionSummary({
    fullText: `1 Introduction\n${body}\n2 slots future used\n34 layers 28.54 25.03\n${body}\n${headings
      .slice(1)
      .join('\n')}\n17 Conclusion\n${body} References [ 1 ] Jimmy Lei Ba. Layer normalization. 2016.`,
  });
  const names = ext.sections.map((s) => s.heading);
  assert.equal(names[0], '1 Introduction');
  assert.ok(!names.some((n) => /slots|layers/.test(n)));
  assert.equal(names.at(-1), '17 Conclusion');
  assert.doesNotMatch(JSON.stringify(ext), /Jimmy Lei Ba/);
});

test('U11 (Korean References): strips inline Korean references heading without cutting body text', () => {
  const body = '본 논문은 대규모 언어 모델 서빙의 메모리 단편화 문제를 해결한다. '.repeat(40);
  const cleaned = preparePaperTextForSummary(`${body}결론 처리량이 향상되었다. 참 고 문 헌 [1] 홍길동, 논문지, 2024.`);
  assert.equal(cleaned.referencesStripped, true);
  assert.doesNotMatch(cleaned.text, /홍길동/);
  assert.match(cleaned.text, /처리량이 향상되었다/);
});

test('U10 (SSE Incremental JSON Parser): Safely emits overview and completed sections from partial JSON streams', () => {
  const chunk1 = '{"overview":"Core \\"quoted\\" overview {v1}.","sections":[{"heading":"1. Intro","keyPoints":["Point A"';
  const p1 = extractPartialSummaryFromJsonBuffer(chunk1);
  assert.equal(p1.overview, 'Core "quoted" overview {v1}.');
  assert.equal(p1.sections.length, 0);

  const chunk2 = `${chunk1},"Point B"]},{"heading":"2. Method","keyPoints":["Uses {block} tables"]}`;
  const p2 = extractPartialSummaryFromJsonBuffer(chunk2);
  assert.equal(p2.sections.length, 2);
  assert.equal(p2.sections[0].heading, '1. Intro');
  assert.deepEqual(p2.sections[1].keyPoints, ['Uses {block} tables']);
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
