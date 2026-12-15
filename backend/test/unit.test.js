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
