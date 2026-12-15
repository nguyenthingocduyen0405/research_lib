import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { marked } from '../frontend/node_modules/marked/lib/marked.esm.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const docsDir = path.join(rootDir, 'docs');
const mdPath = path.join(docsDir, 'report-ko.md');
const pdfOutPath = path.join(docsDir, 'report.pdf');

async function main() {
  const md = await fs.readFile(mdPath, 'utf8');
  let htmlBody = marked.parse(md, { async: false });

  // Inline PNG screenshots and SVG diagrams as base64 data URIs so Chrome renders every visual sharply
  const assetMatches = [...htmlBody.matchAll(/src="\.\/(evidence|diagrams)\/([^"]+)"/g)];
  for (const m of assetMatches) {
    const folder = m[1];
    const fname = m[2];
    const abs = path.join(docsDir, folder, fname);
    const mime = fname.endsWith('.svg') ? 'image/svg+xml' : 'image/png';
    const b64 = (await fs.readFile(abs)).toString('base64');
    htmlBody = htmlBody.replace(m[0], `src="data:${mime};base64,${b64}"`);
  }

  const html = `<!doctype html>
<html lang="ko">
<head>
  <meta charset="UTF-8" />
  <title>ResearchHub Term Project Report</title>
  <style>
    @page {
      size: A4;
      margin: 18mm 16mm 18mm 16mm;
    }
    body {
      font-family: 'Malgun Gothic', 'Apple SD Gothic Neo', 'Noto Sans KR', 'Segoe UI', sans-serif;
      font-size: 9.8pt;
      line-height: 1.58;
      color: #0f172a;
      margin: 0;
    }
    h1 {
      font-size: 22pt;
      margin: 0 0 8px;
      letter-spacing: -0.02em;
      color: #0f172a;
      border-bottom: 2px solid #2563eb;
      padding-bottom: 8px;
    }
    h2 {
      font-size: 14pt;
      margin: 22px 0 10px;
      padding-bottom: 4px;
      border-bottom: 1.5px solid #cbd5e1;
      color: #0f172a;
      page-break-after: avoid;
    }
    h3 {
      font-size: 11pt;
      margin: 14px 0 6px;
      color: #1e293b;
      page-break-after: avoid;
    }
    h4 {
      font-size: 10pt;
      margin: 10px 0 4px;
      color: #334155;
    }
    p {
      margin: 5px 0 8px;
    }
    blockquote {
      margin: 10px 0;
      padding: 8px 12px;
      background: #f8fafc;
      border-left: 3px solid #2563eb;
      color: #334155;
      font-size: 9.3pt;
    }
    table {
      width: 100%;
      border-collapse: collapse;
      margin: 8px 0 14px;
      font-size: 8.6pt;
      page-break-inside: auto;
    }
    tr {
      page-break-inside: avoid;
      page-break-after: auto;
    }
    th, td {
      border: 1px solid #cbd5e1;
      padding: 5px 7px;
      text-align: left;
      vertical-align: top;
      word-break: keep-all;
    }
    th {
      background: #f1f5f9;
      font-weight: 700;
      color: #0f172a;
      white-space: nowrap;
    }
    td:first-child {
      white-space: nowrap;
    }
    code {
      font-family: Consolas, 'Courier New', monospace;
      font-size: 8.4pt;
      background: #f1f5f9;
      padding: 1px 4px;
      border-radius: 3px;
    }
    pre {
      background: #f8fafc;
      border: 1px solid #e2e8f0;
      border-radius: 6px;
      padding: 9px 11px;
      overflow-x: auto;
      font-size: 8.2pt;
      line-height: 1.45;
      page-break-inside: avoid;
    }
    pre code {
      background: none;
      padding: 0;
    }
    img {
      display: block;
      max-width: 100%;
      height: auto;
      border: 1px solid #cbd5e1;
      border-radius: 4px;
      margin: 10px auto 4px;
      page-break-inside: avoid;
    }
    hr {
      border: none;
      border-top: 1px solid #e2e8f0;
      margin: 16px 0;
    }
    ul, ol {
      margin: 5px 0 10px;
      padding-left: 20px;
    }
    li {
      margin-bottom: 3px;
    }
  </style>
</head>
<body>
${htmlBody}
</body>
</html>`;

  const browser = await chromium.launch({
    headless: true,
    channel: process.env.PW_CHANNEL || 'chrome',
  });
  try {
    const page = await browser.newPage();
    await page.setContent(html, { waitUntil: 'networkidle' });
    await page.pdf({
      path: pdfOutPath,
      format: 'A4',
      printBackground: true,
      displayHeaderFooter: true,
      headerTemplate: '<div></div>',
      footerTemplate:
        '<div style="width:100%;text-align:center;font-size:8pt;color:#64748b;font-family:sans-serif;">ResearchHub Term Project Report — <span class="pageNumber"></span> / <span class="totalPages"></span></div>',
      margin: { top: '16mm', bottom: '18mm', left: '15mm', right: '15mm' },
    });
    console.log(`Generated PDF report: ${pdfOutPath}`);
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error('Failed to build report PDF:', err);
  process.exit(1);
});
