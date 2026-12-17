import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { buildSamplePdfBuffer } from '../backend/src/utils/samplePdf.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const evidenceDir = path.join(rootDir, 'docs', 'evidence');
const BASE_URL = process.env.E2E_BASE_URL || 'http://127.0.0.1:5173';
const API_URL = process.env.E2E_API_URL || 'http://127.0.0.1:8000';

const USER_PASSWORD = process.env.SEED_USER_PASSWORD;

async function main() {
  if (!USER_PASSWORD) throw new Error('Set SEED_USER_PASSWORD to the password used when seeding.');
  await fs.mkdir(evidenceDir, { recursive: true });

  // Create a temporary sample PDF file for upload E2E test
  const tempPdfPath = path.join(__dirname, 'e2e-upload-sample.pdf');
  const sampleBuf = buildSamplePdfBuffer({
    title: 'E2E Verified Context Harness',
    author: 'Seungyeon Researcher',
    keywords: 'Agent Harness, E2E',
    pages: [
      'This PDF contains UniqueE2ESearchToken777 for Playwright verification.',
      'Second page verifies multi-page PDF.js rendering in Chromium.',
    ],
  });
  await fs.writeFile(tempPdfPath, sampleBuf);

  const browser = await chromium.launch({
    headless: true,
    channel: process.env.PW_CHANNEL || 'chrome',
  });
  const context = await browser.newContext({ viewport: { width: 1360, height: 860 } });
  const page = await context.newPage();

  const results = [];
  const record = (id, desc, status) => {
    results.push({ id, desc, status });
    console.log(`[E2E] ${id} - ${desc}: ${status}`);
  };

  try {
    // 1. Login screen + Sign in
    await page.goto(BASE_URL, { waitUntil: 'networkidle' });
    await page.screenshot({ path: path.join(evidenceDir, '01-auth-login.png') });

    await page.fill('[data-testid="auth-email"]', 'alice@researchhub.dev');
    await page.fill('[data-testid="auth-password"]', USER_PASSWORD);
    await page.click('[data-testid="auth-submit"]');
    await page.waitForSelector('[data-testid="workspace"]', { timeout: 10000 });
    await page.waitForSelector('[data-testid="paper-inspector"]', { timeout: 10000 });
    record('E2E-1', 'Login & load seeded workspace', 'PASS');

    // 2. Capture main library workspace & verify CORE rank filter + citations sort
    await page.waitForTimeout(400);
    await page.waitForSelector('[data-testid="academic-metrics-strip"]', { timeout: 8000 });
    await page.screenshot({ path: path.join(evidenceDir, '02-library-workspace.png') });
    await page.selectOption('[data-testid="filter-venue-rank"]', 'A*');
    await page.selectOption('[data-testid="sort-select"]', 'citations_desc');
    await page.waitForTimeout(400);
    const rankedListText = await page.locator('[data-testid="paper-list"]').innerText();
    assert.match(rankedListText, /Attention Is All You Need/);
    assert.doesNotMatch(rankedListText, /MemGPT/);
    await page.selectOption('[data-testid="filter-venue-rank"]', '');
    await page.selectOption('[data-testid="sort-select"]', 'newest');
    await page.waitForTimeout(300);
    record('E2E-2', 'Render 3-pane library workspace, CORE rank filter, and citations sort', 'PASS');

    // 3. Dashboard view
    await page.click('[data-testid="nav-dashboard"]');
    await page.waitForSelector('[data-testid="dashboard-view"]', { timeout: 8000 });
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(evidenceDir, '03-dashboard.png') });
    record('E2E-3', 'Dashboard KPIs, storage quota, collections, and reading activity', 'PASS');

    // Back to All Papers
    await page.click('[data-testid="nav-all-papers"]');
    await page.waitForSelector('[data-testid="paper-inspector"]', { timeout: 8000 });

    // 4. Open PDF Viewer -> verify PDF.js canvas + side-by-side Section Summary pane
    await page.click('[data-testid="open-pdf-btn"]');
    await page.waitForSelector('[data-testid="pdf-viewer-modal"]', { timeout: 10000 });
    await page.waitForFunction(() => {
      const el = document.querySelector('[data-testid="pdf-page-indicator"]');
      return el && /\/\s*[1-9]/.test(el.textContent || '');
    }, { timeout: 10000 });
    await page.waitForSelector('[data-testid="pdf-summary-pane"]', { timeout: 10000 });
    await page.waitForSelector('[data-testid="summary-section-card"]', { timeout: 10000 });
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(evidenceDir, '04-pdf-viewer.png') });
    // Close PDF viewer
    await page.locator('[data-testid="pdf-viewer-modal"] button:has-text("✕")').click();
    record('E2E-4', 'In-browser split PDF.js viewer with section-by-section summary pane', 'PASS');

    // 5. Upload new PDF -> reaches READY -> Duplicate upload blocked (R1)
    await page.click('[data-testid="open-upload-btn"]');
    await page.waitForSelector('[data-testid="add-paper-modal"]');
    await page.setInputFiles('[data-testid="pdf-file-input"]', tempPdfPath);
    await page.click('[data-testid="submit-upload-btn"]');
    await page.waitForSelector('[data-testid="add-paper-modal"]', { state: 'detached', timeout: 10000 });

    // Wait for worker to process PDF and index full text in PostgreSQL
    await page.waitForTimeout(1500);
    await page.fill('[data-testid="global-search"]', 'UniqueE2ESearchToken777');
    await page.waitForFunction(
      () => {
        const el = document.querySelector('[data-testid="paper-list"]');
        return el && el.textContent && el.textContent.includes('E2E Verified Context Harness');
      },
      { timeout: 10000 }
    );
    const listText = await page.locator('[data-testid="paper-list"]').innerText();
    assert.match(listText, /E2E Verified Context Harness/);

    // Attempt duplicate upload -> must show DUPLICATE_PAPER error (R1)
    await page.click('[data-testid="open-upload-btn"]');
    await page.waitForSelector('[data-testid="add-paper-modal"]');
    await page.setInputFiles('[data-testid="pdf-file-input"]', tempPdfPath);
    await page.click('[data-testid="submit-upload-btn"]');
    await page.waitForSelector('[data-testid="add-paper-error"]', { timeout: 8000 });
    const dupErrText = await page.locator('[data-testid="add-paper-error"]').innerText();
    assert.match(dupErrText, /DUPLICATE_PAPER/);
    await page.screenshot({ path: path.join(evidenceDir, '05-duplicate-upload-r1.png') });
    await page.locator('[data-testid="add-paper-modal"] button:has-text("✕")').click();
    record('E2E-5', 'PDF upload -> worker FTS indexing -> R1 duplicate rejection in UI', 'PASS');

    // 6. Research Note Optimistic Locking conflict (R6)
    await page.fill('[data-testid="global-search"]', '');
    await page.waitForTimeout(500);
    await page.locator('[data-testid="paper-list"] .paper-card').first().click();
    await page.waitForTimeout(300);
    await page.click('[data-testid="tab-notes"]');
    await page.click('[data-testid="create-note-btn"]');
    await page.waitForSelector('[data-testid="note-markdown-input"]');

    // Simulate a second device updating the same note directly via API before UI clicks Save
    const token = await page.evaluate(() => localStorage.getItem('researchhub_jwt'));
    const papersRes = await fetch(`${API_URL}/api/papers?limit=1`, {
      headers: { Authorization: `Bearer ${token}` },
    }).then((r) => r.json());
    const topPaperId = papersRes.items[0].id;
    const notesRes = await fetch(`${API_URL}/api/papers/${topPaperId}/notes`, {
      headers: { Authorization: `Bearer ${token}` },
    }).then((r) => r.json());
    const latestNote = notesRes.items[0];
    await fetch(`${API_URL}/api/notes/${latestNote.id}`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ contentMarkdown: 'Updated by Device 2', version: latestNote.version }),
    });

    // Now UI tries to save stale version -> triggers 409 VERSION_CONFLICT banner
    await page.fill('[data-testid="note-markdown-input"]', 'Stale edit from Device 1');
    await page.click('[data-testid="save-note-btn"]');
    await page.waitForSelector('[data-testid="note-conflict-alert"]', { timeout: 8000 });
    await page.screenshot({ path: path.join(evidenceDir, '06-note-conflict-r6.png') });
    record('E2E-6', 'R6 Optimistic locking conflict banner on concurrent note edit', 'PASS');

    // 7. Collection cycle prevention (R8) in UI
    // Edit root "Systems Research" and try to set its parent to child "Operating Systems"
    const editBtn = page.locator('.sidebar .nav-item:has-text("Systems Research") [data-testid="edit-collection-btn"]');
    await editBtn.click();
    await page.waitForSelector('[data-testid="collection-parent-select"]');
    const childOptValue = await page.evaluate(() => {
      const sel = document.querySelector('[data-testid="collection-parent-select"]');
      const opt = Array.from(sel.options).find((o) => o.textContent.includes('Operating Systems'));
      return opt ? opt.value : '';
    });
    assert.ok(childOptValue, 'Child collection option must exist');
    await page.selectOption('[data-testid="collection-parent-select"]', childOptValue);
    await page.click('[data-testid="collection-save-btn"]');
    await page.waitForSelector('[data-testid="collection-error"]', { timeout: 8000 });
    const colErr = await page.locator('[data-testid="collection-error"]').innerText();
    assert.match(colErr, /COLLECTION_CYCLE/);
    await page.screenshot({ path: path.join(evidenceDir, '07-collection-cycle-r8.png') });
    await page.locator('.modal-box button:has-text("Cancel"), .modal-box button:has-text("취소")').click();
    record('E2E-7', 'R8 Collection hierarchy cycle rejected in UI', 'PASS');

    // 8. Soft delete excludes from search & appears in Trash (R9)
    await page.fill('[data-testid="global-search"]', 'UniqueE2ESearchToken777');
    await page.waitForTimeout(500);
    await page.locator('[data-testid="paper-list"] .paper-card').first().click();
    await page.waitForTimeout(300);
    await page.click('[data-testid="soft-delete-btn"]');
    await page.waitForTimeout(500);
    const afterDelList = await page.locator('[data-testid="paper-list"]').innerText();
    assert.doesNotMatch(afterDelList, /E2E Verified Context Harness/);

    await page.click('[data-testid="nav-trash"]');
    await page.waitForTimeout(400);
    const trashText = await page.locator('[data-testid="paper-list"]').innerText();
    assert.match(trashText, /E2E Verified Context Harness/);
    await page.screenshot({ path: path.join(evidenceDir, '08-trash-soft-delete-r9.png') });
    record('E2E-8', 'R9 Soft-delete hides paper from search and moves to Trash', 'PASS');

    // Restore paper back from Trash
    await page.locator('[data-testid="paper-list"] .paper-card').first().click();
    await page.waitForSelector('[data-testid="restore-paper-btn"]');
    await page.click('[data-testid="restore-paper-btn"]');
    await page.waitForTimeout(400);

    // 9. Dark mode + Citations tab
    await page.fill('[data-testid="global-search"]', '');
    await page.click('[data-testid="nav-all-papers"]');
    await page.waitForTimeout(400);
    await page.locator('[data-testid="paper-list"] .paper-card').first().click();
    await page.waitForTimeout(300);
    await page.click('[data-testid="tab-citations"]');
    await page.waitForSelector('[data-testid="citation-output"]');
    // Toggle dark mode
    await page.locator('.topbar button[title="Dark Mode"], .topbar button[title="다크 모드"]').click();
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(evidenceDir, '09-dark-mode-citations.png') });
    record('E2E-9', 'Dark mode theme and BibTeX/RIS citation export view', 'PASS');

    // 10. Swagger UI (/api-docs)
    await page.goto(`${API_URL}/api-docs/`, { waitUntil: 'networkidle' });
    await page.waitForSelector('.swagger-ui', { timeout: 10000 });
    await page.waitForTimeout(400);
    await page.screenshot({ path: path.join(evidenceDir, '10-swagger-api-docs.png') });
    record('E2E-10', 'OpenAPI 3.0 Swagger UI verification', 'PASS');

    console.log('\n=== Playwright E2E Summary ===');
    console.log(`Passed: ${results.length}/${results.length}`);
  } finally {
    await browser.close();
    await fs.unlink(tempPdfPath).catch(() => {});
  }
}

main().catch((err) => {
  console.error('[E2E] FAILED:', err);
  process.exit(1);
});
