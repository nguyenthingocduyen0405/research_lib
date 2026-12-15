import fs from 'node:fs/promises';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { buildSamplePdfBuffer } from '../backend/src/utils/samplePdf.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const workDir = path.join(__dirname, '.demo-tmp');
const outMp4 = path.join(rootDir, 'docs', 'demo-video.mp4');
const JCLOUD_URL = process.env.DEPLOY_URL || 'http://s.jedutools.io:23104';

const FFMPEG = process.env.FFMPEG_BIN || 'ffmpeg';

const SCENES = [
  {
    id: '01-intro',
    caption: 'ResearchHub — 개인 연구 논문 관리 웹서비스 (JCloud 배포 시연)',
    narration:
      '안녕하세요. 웹서비스설계 텀 프로젝트, 개인 연구 논문 관리 웹서비스 리서치허브 시연을 시작하겠습니다. 제이클라우드 서버에 배포된 실제 환경에서 정상 흐름, 예외 처리, 그리고 규칙을 검사하는 서버 코드와 데이터베이스 반영 과정을 차례로 보여드리겠습니다.',
  },
  {
    id: '02-login',
    caption: '1. JCloud 외부 접속 로그인 및 3단 워크스페이스 · 대시보드 확인',
    narration:
      '제이클라우드 공개 주소로 접속해 시연 계정으로 로그인합니다. 로그인하면 계층형 컬렉션, 태그, 논문 목록, 상세 인스펙터로 구성된 워크스페이스와 대시보드에서 전체 논문, 읽기 현황, 스토리지 사용량을 확인할 수 있습니다.',
  },
  {
    id: '03-pdf',
    caption: '2. 브라우저 내장 PDF.js 뷰어 열람 및 읽기 페이지 자동 추적',
    narration:
      '논문을 선택해 피디에프 보기를 누르면, 서버가 소유권을 검증한 뒤 민아이오에서 스트리밍한 피디에프를 브라우저에서 바로 렌더링합니다. 다음 페이지로 이동하면 현재 페이지와 읽기 진행률이 데이터베이스에 자동 저장됩니다.',
  },
  {
    id: '04-upload',
    caption: '3. 정상 흐름: PDF 업로드 → BullMQ 워커 처리 → FTS 본문 검색 → 새로고침 유지',
    narration:
      '이제 새 피디에프를 업로드합니다. 서버는 용량 쿼터 행 잠금과 피디에프 헤더 검증을 거친 뒤 민아이오에 저장하고, 레디스 불엠큐 워커가 비동기로 텍스트를 추출해 전문 검색 인덱스를 갱신합니다. 본문 단어 검색과 새로고침 후에도 결과가 그대로 유지됩니다.',
  },
  {
    id: '05-r1',
    caption: '4. 대표 예외 R1: 동일 PDF 중복 업로드 시도 → 409 DUPLICATE_PAPER 차단',
    narration:
      '대표 예외로 방금 올린 것과 동일한 피디에프를 다시 업로드해 보겠습니다. 서버가 계산한 샤256 해시가 데이터베이스의 부분 유일 인덱스에 걸려 409 중복 논문 오류와 함께 즉시 거절됩니다.',
  },
  {
    id: '06-r6',
    caption: '5. 대표 예외 R6: 연구 노트 동시 수정 → 낙관적 잠금 409 VERSION_CONFLICT 차단',
    narration:
      '다음은 규칙 R6 낙관적 잠금 시연입니다. 연구 노트를 편집하는 도중 다른 기기에서 먼저 저장해 버전이 올라간 상황을 재현했습니다. 구버전으로 저장을 누르면 조용히 덮어쓰지 않고 409 버전 충돌 경고와 최신 버전 불러오기 버튼을 안내합니다.',
  },
  {
    id: '07-r8-r9',
    caption: '6. 대표 예외 R8 (컬렉션 순환 409) · R9 (소프트 삭제 검색 제외 및 영구 삭제)',
    narration:
      '계층 컬렉션에서 상위 컬렉션을 하위 컬렉션 아래로 이동하려 하면, 재귀 시티이 검사가 순환을 감지해 409 오류로 차단합니다. 마지막으로 시연 논문을 삭제하면 검색에서 즉시 제외되어 휴지통으로 이동하며, 영구 삭제 시 민아이오 파일 삭제와 쿼터 회수가 수행됩니다.',
  },
  {
    id: '08-code',
    caption: '7. 업무 규칙을 검사하는 핵심 서버 코드 및 PostgreSQL 제약 · Outbox 복구 설명',
    narration:
      '핵심 구현입니다. 포스트그레스 스키마는 부분 유일 인덱스로 중복을 막고, 체크 제약으로 검증 없는 레디 승격과 쿼터 초과를 최종 차단합니다. 서비스 계층은 포 업데이트 행 잠금, 버전 낙관적 잠금, 그리고 디비 커밋 직후 레디스 장애를 복구하는 트랜잭셔널 아웃박스 릴레이로 일관성을 지킵니다.',
  },
  {
    id: '09-outro',
    caption: '8. OpenAPI 3.0 Swagger UI 및 최종 검증 요약 (23/23 테스트 · JCloud 배포 완료)',
    narration:
      '스웨거 유아이에서 모든 에이피아이와 오류 규격을 확인할 수 있습니다. 실제 포스트그레스, 레디스, 민아이오 환경에서 자동 테스트 23건과 브라우저 이투이 10건을 모두 통과했습니다. 이상으로 리서치허브 시연을 마치겠습니다. 감사합니다.',
  },
];

function generateWav(text, outPath) {
  const safeText = text.replace(/'/g, "''");
  const psScript = `
    Add-Type -AssemblyName System.Speech
    $s = New-Object System.Speech.Synthesis.SpeechSynthesizer
    $s.SelectVoice('Microsoft Heami Desktop')
    $s.Rate = 2
    $s.SetOutputToWaveFile('${outPath.replace(/'/g, "''")}')
    $s.Speak('${safeText}')
    $s.Dispose()
  `;
  const res = spawnSync('powershell.exe', ['-NoProfile', '-Command', psScript], {
    encoding: 'utf8',
  });
  if (res.status !== 0) {
    throw new Error(`TTS failed: ${res.stderr}`);
  }
}

async function getWavDurationSec(wavPath) {
  const buf = await fs.readFile(wavPath);
  // Standard PCM WAV header: byteRate at offset 28 (4 bytes LE), data size after 'data' chunk
  const byteRate = buf.readUInt32LE(28);
  const dataIdx = buf.indexOf(Buffer.from('data'));
  const dataSize = dataIdx !== -1 ? buf.readUInt32LE(dataIdx + 4) : buf.length - 44;
  return dataSize / Math.max(1, byteRate);
}

async function injectOverlay(page, { badgeUrl = JCLOUD_URL, caption = '' }) {
  await page.evaluate(
    ({ urlText, capText }) => {
      let top = document.getElementById('__demo_url_badge');
      if (!top) {
        top = document.createElement('div');
        top.id = '__demo_url_badge';
        Object.assign(top.style, {
          position: 'fixed',
          top: '8px',
          right: '14px',
          zIndex: '999999',
          background: 'rgba(15, 23, 42, 0.88)',
          color: '#38bdf8',
          padding: '4px 10px',
          borderRadius: '999px',
          fontSize: '12px',
          fontWeight: '700',
          fontFamily: 'Consolas, monospace',
          border: '1px solid rgba(56, 189, 248, 0.45)',
          pointerEvents: 'none',
          boxShadow: '0 4px 12px rgba(0,0,0,0.25)',
        });
        document.body.appendChild(top);
      }
      top.textContent = `LIVE JCloud · ${urlText}`;

      let bar = document.getElementById('__demo_caption_bar');
      if (!bar) {
        bar = document.createElement('div');
        bar.id = '__demo_caption_bar';
        Object.assign(bar.style, {
          position: 'fixed',
          left: '50%',
          bottom: '14px',
          transform: 'translateX(-50%)',
          zIndex: '999999',
          background: 'rgba(15, 23, 42, 0.90)',
          color: '#f8fafc',
          padding: '8px 18px',
          borderRadius: '10px',
          fontSize: '15px',
          fontWeight: '600',
          fontFamily: "'Malgun Gothic', 'Segoe UI', sans-serif",
          border: '1px solid rgba(148, 163, 184, 0.35)',
          maxWidth: '92%',
          textAlign: 'center',
          pointerEvents: 'none',
          boxShadow: '0 8px 24px rgba(0,0,0,0.35)',
        });
        document.body.appendChild(bar);
      }
      bar.textContent = capText;
    },
    { urlText: badgeUrl, capText: caption }
  );
}

async function renderHtmlSlide(page, htmlContent) {
  await page.setContent(htmlContent, { waitUntil: 'load' });
}

function makeIntroSlideHtml() {
  return `<!doctype html><html lang="ko"><head><meta charset="utf-8"><style>
    body { margin:0; height:100vh; background:linear-gradient(135deg,#0f172a 0%,#1e293b 55%,#1d4ed8 100%); color:#f8fafc;
           font-family:'Malgun Gothic','Segoe UI',sans-serif; display:flex; align-items:center; justify-content:center; }
    .box { width:1040px; padding:44px 52px; background:rgba(15,23,42,0.72); border:1px solid rgba(148,163,184,0.3); border-radius:18px; box-shadow:0 24px 60px rgba(0,0,0,0.45); }
    .tag { display:inline-block; background:#2563eb; color:#fff; padding:5px 14px; border-radius:999px; font-size:13px; font-weight:700; margin-bottom:14px; }
    h1 { margin:0 0 8px; font-size:42px; letter-spacing:-0.02em; }
    .sub { font-size:19px; color:#cbd5e1; margin:0 0 26px; }
    .grid { display:grid; grid-template-columns:1fr 1fr; gap:16px; }
    .card { background:rgba(30,41,59,0.85); border:1px solid rgba(148,163,184,0.25); border-radius:12px; padding:16px 20px; }
    .label { font-size:12px; color:#38bdf8; font-weight:700; text-transform:uppercase; margin-bottom:6px; }
    .val { font-size:15px; line-height:1.55; color:#f1f5f9; }
    code { color:#93c5fd; font-family:Consolas,monospace; }
  </style></head><body><div class="box">
    <div class="tag">2026학년도 2학기 웹서비스설계 Term Project</div>
    <h1>ResearchHub</h1>
    <p class="sub">개인 연구 논문 관리 웹서비스 — 업무 규칙 R1~R10 · 동시성 제어 · 비동기 PDF 파이프라인</p>
    <div class="grid">
      <div class="card"><div class="label">제출자 · 배포 주소</div><div class="val">학번 202410034 · 승연 (개인)<br>JCloud: <code>${JCLOUD_URL}</code><br>GitHub: <code>nguyenthingocduyen0405/research_lib</code></div></div>
      <div class="card"><div class="label">아키텍처 (Modular Monolith + Worker)</div><div class="val">Vue 3 + TS + PDF.js · nginx · Express 5<br>PostgreSQL 16 (FTS GIN) · MinIO · Redis 7 + BullMQ<br>Docker Compose 7개 컨테이너 JCloud 상시 가동</div></div>
    </div>
  </div></body></html>`;
}

function makeCodeSlideHtml() {
  return `<!doctype html><html lang="ko"><head><meta charset="utf-8"><style>
    body { margin:0; height:100vh; background:#0b1120; color:#e2e8f0; font-family:'Malgun Gothic','Segoe UI',sans-serif; padding:26px 34px 70px; box-sizing:border-box; }
    h2 { margin:0 0 14px; font-size:22px; color:#f8fafc; display:flex; align-items:center; gap:10px; }
    .pill { background:#2563eb; color:#fff; font-size:12px; padding:3px 10px; border-radius:999px; }
    .grid { display:grid; grid-template-columns:1fr 1fr; gap:14px; height:calc(100vh - 140px); }
    .panel { background:#111827; border:1px solid #334155; border-radius:10px; padding:12px 15px; overflow:hidden; display:flex; flex-direction:column; }
    .ptitle { font-size:13px; font-weight:700; color:#38bdf8; margin-bottom:8px; font-family:Consolas,monospace; }
    pre { margin:0; font-family:Consolas,monospace; font-size:11.6px; line-height:1.45; color:#cbd5e1; white-space:pre-wrap; }
    .hi { color:#4ade80; font-weight:700; }
    .warn { color:#fbbf24; font-weight:700; }
  </style></head><body>
    <h2><span class="pill">코드 · DB 반영 구조</span> 업무 규칙 R1~R10 서버 검증 및 PostgreSQL 최종 제약</h2>
    <div class="grid">
      <div class="panel">
        <div class="ptitle">backend/src/db/schema.sql (R1 · R3 · R5 DB 제약)</div>
        <pre><span class="hi">-- R1: 활성 논문 중복 금지 (DOI, arXiv, PDF SHA-256)</span>
CREATE UNIQUE INDEX uq_papers_owner_sha256
  ON papers (owner_id, file_sha256)
  WHERE deleted_at IS NULL AND file_sha256 IS NOT NULL;

<span class="hi">-- R3: 스토리지 쿼터 초과 차단</span>
used_bytes BIGINT CHECK (used_bytes >= 0 AND used_bytes <= quota_bytes)

<span class="hi">-- R5: MinIO 검증 완료 없이 READY 상태 승격 원천 차단</span>
CONSTRAINT chk_papers_ready_requires_verified_pdf
  CHECK (processing_status &lt;&gt; 'READY'
    OR (current_version_id IS NOT NULL AND pdf_verified = TRUE))</pre>
      </div>
      <div class="panel">
        <div class="ptitle">paperService.js · workerService.js (R3 · Outbox 복구 C8)</div>
        <pre><span class="warn">// 1단계 DB 트랜잭션: 쿼터 행 잠금으로 동시 초과 방지</span>
SELECT quota_bytes, used_bytes FROM storage_quotas
WHERE user_id = $1 <span class="hi">FOR UPDATE</span>;
-- MinIO PutObject 실패 시 즉시 보상(객체 삭제 + 쿼터 반환)

<span class="warn">// Transactional Outbox Relay (30초 주기 + Reconciler)</span>
SELECT paper_id, paper_version_id, idempotency_key
FROM processing_jobs pj JOIN papers p ON p.id = pj.paper_id
WHERE pj.status = 'QUEUED' AND p.processing_status = 'PENDING';
-- DB 커밋 직후 Redis 누락 작업 자동 재등록 (C8 검증 PASS)</pre>
      </div>
      <div class="panel">
        <div class="ptitle">noteService.js (R6 낙관적 잠금)</div>
        <pre><span class="warn">// 버전 일치 조건부 UPDATE로 동시 덮어쓰기 차단</span>
UPDATE research_notes
SET content_markdown = $2, <span class="hi">version = version + 1</span>
WHERE id = $11 AND owner_id = $12 AND <span class="hi">version = $13</span>;

if (updateRes.rowCount === 0) {
  throw Errors.versionConflict(latest.version, latest);
  <span class="warn">// HTTP 409 VERSION_CONFLICT + 최신 버전 반환</span>
}</pre>
      </div>
      <div class="panel">
        <div class="ptitle">collectionService.js (R8 순환 · 교착 방지)</div>
        <pre><span class="warn">// 고정 순서 행 잠금으로 A→B / B→A 교착(Deadlock) 방지</span>
SELECT id, parent_id FROM collections
WHERE owner_id = $1 <span class="hi">ORDER BY id ASC FOR UPDATE</span>;

<span class="warn">// PostgreSQL 재귀 CTE 조상 검사</span>
WITH RECURSIVE ancestors AS (
  SELECT id, parent_id FROM collections WHERE id = $newParent
  UNION ALL
  SELECT c.id, c.parent_id FROM collections c
  JOIN ancestors a ON c.id = a.parent_id
) SELECT 1 FROM ancestors WHERE id = $targetId;
<span class="hi">// 조상 포함 시 409 COLLECTION_CYCLE 거절 (C7 검증 PASS)</span></pre>
      </div>
    </div>
  </body></html>`;
}

function makeOutroSlideHtml() {
  return `<!doctype html><html lang="ko"><head><meta charset="utf-8"><style>
    body { margin:0; height:100vh; background:linear-gradient(135deg,#0f172a 0%,#1e293b 65%,#0f766e 100%); color:#f8fafc;
           font-family:'Malgun Gothic','Segoe UI',sans-serif; display:flex; align-items:center; justify-content:center; }
    .box { width:1000px; padding:42px 48px; background:rgba(15,23,42,0.82); border:1px solid rgba(148,163,184,0.3); border-radius:18px; }
    h1 { margin:0 0 18px; font-size:34px; }
    .stats { display:grid; grid-template-columns:repeat(4,1fr); gap:14px; margin-bottom:24px; }
    .st { background:rgba(30,41,59,0.9); border:1px solid #334155; border-radius:12px; padding:16px; text-align:center; }
    .num { font-size:28px; font-weight:800; color:#4ade80; }
    .lbl { font-size:13px; color:#cbd5e1; margin-top:4px; }
    .meta { font-size:15px; line-height:1.7; color:#e2e8f0; }
    code { color:#38bdf8; font-family:Consolas,monospace; }
  </style></head><body><div class="box">
    <h1>ResearchHub 검증 완료 및 배포 요약</h1>
    <div class="stats">
      <div class="st"><div class="num">23 / 23</div><div class="lbl">자동 테스트 PASS<br>(R1~R10 + Outbox C8)</div></div>
      <div class="st"><div class="num">205.5/s</div><div class="lbl">부하 테스트 처리량<br>(200 req · 0% 오류)</div></div>
      <div class="st"><div class="num">10 / 10</div><div class="lbl">Chrome Playwright<br>E2E 화면 검증 PASS</div></div>
      <div class="st"><div class="num">7 / 7</div><div class="lbl">JCloud 컨테이너<br>외부 검증 PASS</div></div>
    </div>
    <div class="meta">
      • <strong>JCloud Live URL</strong>: <code>${JCLOUD_URL}</code> (Swagger: <code>/api-docs</code>)<br>
      • <strong>GitHub</strong>: <code>https://github.com/nguyenthingocduyen0405/research_lib</code><br>
      • <strong>학번 / 이름</strong>: 202410034 승연 — 감사합니다.
    </div>
  </div></body></html>`;
}

async function waitRemaining(sceneStartMs, targetDurSec) {
  const elapsed = (Date.now() - sceneStartMs) / 1000;
  const remainMs = Math.max(300, Math.round((targetDurSec - elapsed + 0.45) * 1000));
  await new Promise((r) => setTimeout(r, remainMs));
}

async function main() {
  await fs.rm(workDir, { recursive: true, force: true });
  await fs.mkdir(workDir, { recursive: true });

  console.log('[1/4] Generating Korean TTS narration clips (Microsoft Heami Desktop)...');
  const clips = [];
  for (const sc of SCENES) {
    const wavPath = path.join(workDir, `${sc.id}.wav`);
    generateWav(sc.narration, wavPath);
    const dur = await getWavDurationSec(wavPath);
    clips.push({ ...sc, wavPath, dur });
    console.log(`  - ${sc.id}: ${dur.toFixed(2)}s`);
  }

  // Prepare temporary PDF for upload demonstration
  const demoPdfPath = path.join(workDir, 'DemoVideoPaper.pdf');
  const demoPdfBuf = buildSamplePdfBuffer({
    title: 'JCloud Live Demo Paper',
    author: 'Seungyeon Researcher',
    keywords: 'LLM Serving, Demo',
    pages: [
      'This demonstration paper contains UniqueDemoVideoToken2026 indexed by BullMQ and PostgreSQL FTS.',
      'Second page verifies multi-page PDF.js rendering and automatic reading progress tracking.',
    ],
  });
  await fs.writeFile(demoPdfPath, demoPdfBuf);

  console.log('[2/4] Recording 1280x720 Chrome demo against live JCloud:', JCLOUD_URL);
  const browser = await chromium.launch({
    headless: true,
    channel: process.env.PW_CHANNEL || 'chrome',
  });

  const context = await browser.newContext({
    viewport: { width: 1280, height: 720 },
    recordVideo: {
      dir: workDir,
      size: { width: 1280, height: 720 },
    },
  });

  const page = await context.newPage();
  const timeline = []; // { wavPath, startSec }
  const recordStartMs = Date.now();

  const markScene = (idx) => {
    const startSec = (Date.now() - recordStartMs) / 1000;
    timeline.push({ wavPath: clips[idx].wavPath, startSec, id: clips[idx].id });
    return Date.now();
  };

  let createdNoteId = null;
  let aliceToken = null;

  try {
    // SCENE 1: Intro Slide
    let t0 = markScene(0);
    await renderHtmlSlide(page, makeIntroSlideHtml());
    await injectOverlay(page, { caption: clips[0].caption });
    await waitRemaining(t0, clips[0].dur);

    // SCENE 2: Login on JCloud + Workspace + Dashboard
    t0 = markScene(1);
    await page.goto(JCLOUD_URL, { waitUntil: 'networkidle' });
    await injectOverlay(page, { caption: clips[1].caption });
    await page.waitForTimeout(800);
    await page.fill('[data-testid="auth-email"]', 'alice@researchhub.dev');
    await page.fill('[data-testid="auth-password"]', 'research1234!');
    await page.click('[data-testid="auth-submit"]');
    await page.waitForSelector('[data-testid="workspace"]', { timeout: 15000 });
    await page.waitForSelector('[data-testid="paper-inspector"]', { timeout: 15000 });
    await injectOverlay(page, { caption: clips[1].caption });
    aliceToken = await page.evaluate(() => localStorage.getItem('researchhub_jwt'));
    await page.waitForTimeout(2600);
    await page.click('[data-testid="nav-dashboard"]');
    await page.waitForSelector('[data-testid="dashboard-view"]', { timeout: 10000 });
    await injectOverlay(page, { caption: clips[1].caption });
    await waitRemaining(t0, clips[1].dur);

    // SCENE 3: PDF.js Viewer + Page Tracking
    t0 = markScene(2);
    await page.click('[data-testid="nav-all-papers"]');
    await page.waitForSelector('[data-testid="open-pdf-btn"]', { timeout: 10000 });
    await injectOverlay(page, { caption: clips[2].caption });
    await page.waitForTimeout(700);
    await page.click('[data-testid="open-pdf-btn"]');
    await page.waitForSelector('[data-testid="pdf-viewer-modal"]', { timeout: 15000 });
    await page.waitForFunction(() => {
      const el = document.querySelector('[data-testid="pdf-page-indicator"]');
      return el && /\/\s*[1-9]/.test(el.textContent || '');
    }, { timeout: 15000 });
    await injectOverlay(page, { caption: clips[2].caption });
    await page.waitForTimeout(2200);
    // Navigate to next page
    const nextBtn = page.locator('[data-testid="pdf-viewer-modal"] button:has-text("▶")');
    if (await nextBtn.isEnabled()) {
      await nextBtn.click();
      await page.waitForTimeout(1800);
    }
    await waitRemaining(t0, clips[2].dur);
    await page.locator('[data-testid="pdf-viewer-modal"] button:has-text("✕")').click();

    // SCENE 4: Normal Flow — Upload PDF -> Worker READY -> FTS Search -> Reload Persistence
    t0 = markScene(3);
    await injectOverlay(page, { caption: clips[3].caption });
    await page.click('[data-testid="open-upload-btn"]');
    await page.waitForSelector('[data-testid="add-paper-modal"]');
    await page.setInputFiles('[data-testid="pdf-file-input"]', demoPdfPath);
    await page.waitForTimeout(900);
    await page.click('[data-testid="submit-upload-btn"]');
    await page.waitForSelector('[data-testid="add-paper-modal"]', { state: 'detached', timeout: 15000 });
    await page.waitForTimeout(2200);
    // Search body token via PostgreSQL FTS
    await page.fill('[data-testid="global-search"]', 'UniqueDemoVideoToken2026');
    await page.waitForFunction(
      () => {
        const el = document.querySelector('[data-testid="paper-list"]');
        return el && el.textContent && el.textContent.includes('JCloud Live Demo Paper');
      },
      { timeout: 15000 }
    );
    await page.waitForTimeout(1600);
    // Reload browser to prove DB persistence
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('[data-testid="paper-list"]', { timeout: 15000 });
    await injectOverlay(page, { caption: clips[3].caption + ' (새로고침 후 DB 유지 확인)' });
    await page.fill('[data-testid="global-search"]', 'UniqueDemoVideoToken2026');
    await page.waitForTimeout(1200);
    await waitRemaining(t0, clips[3].dur);

    // SCENE 5: Exception R1 — Duplicate PDF Upload
    t0 = markScene(4);
    await injectOverlay(page, { caption: clips[4].caption });
    await page.click('[data-testid="open-upload-btn"]');
    await page.waitForSelector('[data-testid="add-paper-modal"]');
    await page.setInputFiles('[data-testid="pdf-file-input"]', demoPdfPath);
    await page.waitForTimeout(700);
    await page.click('[data-testid="submit-upload-btn"]');
    await page.waitForSelector('[data-testid="add-paper-error"]', { timeout: 10000 });
    await waitRemaining(t0, clips[4].dur);
    await page.locator('[data-testid="add-paper-modal"] button:has-text("✕")').click();

    // SCENE 6: Exception R6 — Research Note Optimistic Locking
    t0 = markScene(5);
    await injectOverlay(page, { caption: clips[5].caption });
    await page.locator('[data-testid="paper-list"] .paper-card').first().click();
    await page.waitForTimeout(500);
    await page.click('[data-testid="tab-notes"]');
    await page.click('[data-testid="create-note-btn"]');
    await page.waitForSelector('[data-testid="note-markdown-input"]');

    // Simulate second-device concurrent update directly on JCloud API
    const searchRes = await fetch(`${JCLOUD_URL}/api/papers?search=UniqueDemoVideoToken2026`, {
      headers: { Authorization: `Bearer ${aliceToken}` },
    }).then((r) => r.json());
    const demoPaperId = searchRes.items[0].id;
    const notesRes = await fetch(`${JCLOUD_URL}/api/papers/${demoPaperId}/notes`, {
      headers: { Authorization: `Bearer ${aliceToken}` },
    }).then((r) => r.json());
    createdNoteId = notesRes.items[0].id;

    await fetch(`${JCLOUD_URL}/api/notes/${createdNoteId}`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${aliceToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ contentMarkdown: '다른 기기에서 먼저 저장한 수정본', version: notesRes.items[0].version }),
    });

    await page.fill('[data-testid="note-markdown-input"]', '구버전(v1) 상태에서 동시 수정 시도');
    await page.waitForTimeout(900);
    await page.click('[data-testid="save-note-btn"]');
    await page.waitForSelector('[data-testid="note-conflict-alert"]', { timeout: 10000 });
    await waitRemaining(t0, clips[5].dur);

    // SCENE 7: Exception R8 (Collection Cycle) + R9 (Soft Delete -> Trash -> Permanent Delete Cleanup)
    t0 = markScene(6);
    await injectOverlay(page, { caption: clips[6].caption });
    const editBtn = page.locator('.sidebar .nav-item:has-text("Systems Research") [data-testid="edit-collection-btn"]');
    await editBtn.click();
    await page.waitForSelector('[data-testid="collection-parent-select"]');
    const childVal = await page.evaluate(() => {
      const sel = document.querySelector('[data-testid="collection-parent-select"]');
      const opt = Array.from(sel.options).find((o) => o.textContent.includes('Operating Systems'));
      return opt ? opt.value : '';
    });
    await page.selectOption('[data-testid="collection-parent-select"]', childVal);
    await page.waitForTimeout(600);
    await page.click('[data-testid="collection-save-btn"]');
    await page.waitForSelector('[data-testid="collection-error"]', { timeout: 10000 });
    await page.waitForTimeout(2600);
    await page.locator('.modal-box button:has-text("취소"), .modal-box button:has-text("Cancel")').click();

    // Soft delete demo paper -> Trash -> Permanent delete (keeps live JCloud clean!)
    await page.click('[data-testid="soft-delete-btn"]');
    await page.waitForTimeout(1000);
    await page.click('[data-testid="nav-trash"]');
    await page.waitForTimeout(1400);
    await page.locator('[data-testid="paper-list"] .paper-card').first().click();
    await page.waitForSelector('[data-testid="perm-delete-btn"]', { timeout: 8000 });
    await page.waitForTimeout(1000);
    await page.click('[data-testid="perm-delete-btn"]');
    await page.waitForTimeout(800);
    await waitRemaining(t0, clips[6].dur);

    // SCENE 8: Code & DB Reflection Explanation Slide
    t0 = markScene(7);
    await renderHtmlSlide(page, makeCodeSlideHtml());
    await injectOverlay(page, { caption: clips[7].caption });
    await waitRemaining(t0, clips[7].dur);

    // SCENE 9: Swagger UI -> Final Summary Outro
    t0 = markScene(8);
    await page.goto(`${JCLOUD_URL}/api-docs/`, { waitUntil: 'networkidle' });
    await page.waitForSelector('.swagger-ui', { timeout: 10000 });
    await injectOverlay(page, { caption: clips[8].caption });
    await page.waitForTimeout(4800);
    await renderHtmlSlide(page, makeOutroSlideHtml());
    await injectOverlay(page, { caption: clips[8].caption });
    await waitRemaining(t0, clips[8].dur);
  } finally {
    // Ensure demo paper is cleaned up if any scene errored mid-way
    if (aliceToken) {
      const check = await fetch(`${JCLOUD_URL}/api/papers?search=UniqueDemoVideoToken2026`, {
        headers: { Authorization: `Bearer ${aliceToken}` },
      })
        .then((r) => r.json())
        .catch(() => null);
      for (const item of check?.items || []) {
        await fetch(`${JCLOUD_URL}/api/papers/${item.id}/permanent`, {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${aliceToken}` },
        }).catch(() => {});
      }
    }
    const video = page.video();
    await context.close();
    const rawWebm = await video.path();
    await browser.close();

    console.log('[3/4] Muxing HD H.264 MP4 with synchronized Korean narration...');
    // Build ffmpeg filter_complex to align each scene's WAV exactly at its recorded timestamp
    const ffArgs = ['-y', '-i', rawWebm];
    const filterParts = [];
    const mixInputs = [];
    for (let i = 0; i < timeline.length; i += 1) {
      ffArgs.push('-i', timeline[i].wavPath);
      const delayMs = Math.max(0, Math.round(timeline[i].startSec * 1000));
      filterParts.push(`[${i + 1}:a]adelay=${delayMs}|${delayMs},volume=1.15[a${i}]`);
      mixInputs.push(`[a${i}]`);
    }
    filterParts.push(`${mixInputs.join('')}amix=inputs=${timeline.length}:duration=longest:normalize=0[aout]`);

    ffArgs.push(
      '-filter_complex',
      filterParts.join(';'),
      '-map',
      '0:v:0',
      '-map',
      '[aout]',
      '-c:v',
      'libx264',
      '-preset',
      'medium',
      '-crf',
      '22',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-b:a',
      '128k',
      '-movflags',
      '+faststart',
      '-shortest',
      outMp4
    );

    execFileSync(FFMPEG, ffArgs, { stdio: 'inherit' });
    const stat = await fs.stat(outMp4);
    const totalSec = (Date.now() - recordStartMs) / 1000;
    console.log(`[4/4] Demo video created: ${outMp4} (${(stat.size / (1024 * 1024)).toFixed(2)} MB, ~${Math.round(totalSec)}s)`);

    await fs.rm(workDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('Demo recording failed:', err);
  process.exit(1);
});
