function escapePdfString(str) {
  return String(str || '')
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)')
    .replace(/[^\x20-\x7E]/g, ' ');
}

function wrapLines(text, maxChars = 76) {
  const words = String(text || '').split(/\s+/).filter(Boolean);
  const lines = [];
  let line = '';
  for (const w of words) {
    if ((line + ' ' + w).trim().length > maxChars) {
      if (line) lines.push(line);
      line = w;
    } else {
      line = line ? `${line} ${w}` : w;
    }
  }
  if (line) lines.push(line);
  return lines;
}

/**
 * Generates a real, standards-compliant PDF 1.4 document with valid xref offsets,
 * Info metadata, and multi-page selectable text streams.
 * Used for reproducible seed PDFs and deterministic automated tests.
 */
export function buildSamplePdfBuffer({
  title = 'Sample Research Paper',
  author = 'Researcher',
  subject = 'Computer Science',
  keywords = 'systems, research',
  pages = ['Abstract: This is a sample academic research paper for ResearchHub.'],
}) {
  const objects = [];
  const addObj = (body) => {
    objects.push(body);
    return objects.length;
  };

  // 1: Catalog (placeholder, updated after Pages)
  const catalogId = addObj('');
  // 2: Pages (placeholder)
  const pagesId = addObj('');
  // 3: Helvetica font
  const fontId = addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  // 4: Helvetica-Bold font
  const fontBoldId = addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>');

  const pageIds = [];
  for (let i = 0; i < pages.length; i += 1) {
    const pageContent = pages[i];
    const lines = [];
    if (i === 0) {
      lines.push({ font: 'F2', size: 16, text: title, dy: 24 });
      lines.push({ font: 'F1', size: 11, text: `Authors: ${author}`, dy: 22 });
      lines.push({ font: 'F1', size: 9, text: `Keywords: ${keywords}`, dy: 20 });
    }
    for (const paragraph of String(pageContent).split('\n')) {
      const wrapped = wrapLines(paragraph, 78);
      if (wrapped.length === 0) {
        lines.push({ font: 'F1', size: 11, text: '', dy: 12 });
      } else {
        for (const l of wrapped) {
          lines.push({ font: 'F1', size: 11, text: l, dy: 16 });
        }
        lines.push({ font: 'F1', size: 11, text: '', dy: 8 });
      }
    }

    const cmds = ['BT', '56 760 Td'];
    let curFont = '';
    for (const item of lines) {
      const fk = `${item.font}:${item.size}`;
      if (fk !== curFont) {
        cmds.push(`/${item.font} ${item.size} Tf`);
        curFont = fk;
      }
      if (item.text) {
        cmds.push(`(${escapePdfString(item.text)}) Tj`);
      }
      cmds.push(`0 -${item.dy} Td`);
    }
    cmds.push(`/F1 9 Tf (Page ${i + 1} of ${pages.length}) Tj`);
    cmds.push('ET');

    const streamStr = cmds.join('\n');
    const contentId = addObj(
      `<< /Length ${Buffer.byteLength(streamStr, 'latin1')} >>\nstream\n${streamStr}\nendstream`
    );
    const pageId = addObj(
      `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${fontId} 0 R /F2 ${fontBoldId} 0 R >> >> /Contents ${contentId} 0 R >>`
    );
    pageIds.push(pageId);
  }

  const infoId = addObj(
    `<< /Title (${escapePdfString(title)}) /Author (${escapePdfString(author)}) /Subject (${escapePdfString(subject)}) /Keywords (${escapePdfString(keywords)}) /CreationDate (D:20260101000000Z) >>`
  );

  objects[catalogId - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
  objects[pagesId - 1] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`;

  const chunks = ['%PDF-1.4\n'];
  const offsets = [0];
  let bytePos = Buffer.byteLength(chunks[0], 'latin1');

  for (let i = 0; i < objects.length; i += 1) {
    offsets.push(bytePos);
    const objStr = `${i + 1} 0 obj\n${objects[i]}\nendobj\n`;
    chunks.push(objStr);
    bytePos += Buffer.byteLength(objStr, 'latin1');
  }

  const xrefOffset = bytePos;
  chunks.push(`xref\n0 ${objects.length + 1}\n`);
  chunks.push('0000000000 65535 f \n');
  for (let i = 1; i <= objects.length; i += 1) {
    chunks.push(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`);
  }
  chunks.push(
    `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R /Info ${infoId} 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`
  );

  return Buffer.from(chunks.join(''), 'latin1');
}
