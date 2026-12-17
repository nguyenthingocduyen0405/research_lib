// Records the narrated demo video against the live deployment (real app, real AI).
// Usage: DEMO_EMAIL=... DEMO_PASSWORD=... DEMO_PDF=paper.pdf node record-demo.mjs [output.mp4]
import fs from 'node:fs/promises';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import ffmpegStatic from 'ffmpeg-static';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const workDir = path.join(__dirname, '.demo-tmp');
const outMp4 = path.resolve(process.argv[2] || path.join(rootDir, 'docs', 'demo-video.mp4'));
const BASE = (process.env.DEPLOY_URL || 'http://s.jedutools.io:23104').replace(/\/$/, '');
const FFMPEG = process.env.FFMPEG_BIN || ffmpegStatic;
const { DEMO_EMAIL, DEMO_PASSWORD, DEMO_PDF } = process.env;
if (!DEMO_EMAIL || !DEMO_PASSWORD || !DEMO_PDF) {
  throw new Error('Set DEMO_EMAIL, DEMO_PASSWORD and DEMO_PDF.');
}

// Page area 1920x920 between a URL strip (top) and a subtitle strip (bottom) => 1920x1080
const VIEW = { width: 1536, height: 736 };
// A slow AI answer (API overload) makes a long silent wait, so that take is discarded
const MAX_AI_SECONDS = Number(process.env.MAX_AI_SECONDS || 14);
const TTS_RATE = Number(process.env.TTS_RATE || 1);

// `tts` overrides the spoken form when the voice would misread the subtitle text
const LINES = {
  intro: [
    { text: '안녕하세요. 개인 연구자를 위한 논문 관리 서비스, ResearchHub입니다.', tts: '안녕하세요. 개인 연구자를 위한 논문 관리 서비스, 리서치허브입니다.' },
    { text: '논문을 모으고, AI로 이해하고, 노트와 인용까지 한곳에서 관리합니다.', tts: '논문을 모으고, 에이아이로 이해하고, 노트와 인용까지 한곳에서 관리합니다.' },
  ],
  upload: [{ text: 'PDF를 올리면 백그라운드 워커가 파일을 검증하고 본문을 추출합니다.', tts: '피디에프를 올리면 백그라운드 워커가 파일을 검증하고 본문을 추출합니다.' }],
  search: [{ text: '처리가 끝나면 상태가 준비 완료로 바뀌고, 본문에 있는 단어로도 검색할 수 있습니다.' }],
  ai: [
    { text: 'PDF를 열면 왼쪽에는 원문, 오른쪽에는 AI 요약이 목차별로 나타납니다.', tts: '피디에프를 열면 왼쪽에는 원문, 오른쪽에는 에이아이 요약이 목차별로 나타납니다.' },
    { text: '완료된 섹션 수와 시간도 실시간으로 보여 줍니다.' },
  ],
  outlook: [
    { text: '저자가 밝힌 한계점과 향후 연구는 따로 정리합니다.' },
    { text: 'AI가 지어낸 내용을 막기 위해, 서버가 인용문이 실제 논문에 있는지 확인한 항목만 표시합니다.', tts: '에이아이가 지어낸 내용을 막기 위해, 서버가 인용문이 실제 논문에 있는지 확인한 항목만 표시합니다.' },
  ],
  duplicate: [{ text: '이제 예외 상황입니다. 같은 PDF를 다시 올리면 서버가 중복을 확인하고 저장을 거절합니다.', tts: '이제 예외 상황입니다. 같은 피디에프를 다시 올리면 서버가 중복을 확인하고 저장을 거절합니다.' }],
  conflict1: [{ text: '두 개의 창에서 같은 노트를 수정해 보겠습니다. 첫 번째 창은 정상적으로 저장됩니다.' }],
  conflict2: [{ text: '두 번째 창은 이전 버전이기 때문에 저장되지 않고 충돌 안내가 나타납니다.' }],
  codeNote: [
    { text: '이 규칙을 검사하는 서버 코드입니다. 노트 번호, 소유자, 버전이 모두 일치할 때만 수정하고 버전을 1 올립니다.', tts: '이 규칙을 검사하는 서버 코드입니다. 노트 번호, 소유자, 버전이 모두 일치할 때만 수정하고 버전을 일 올립니다.' },
    { text: '수정된 행이 없으면 409 충돌 오류를 보냅니다.', tts: '수정된 행이 없으면 사백구 충돌 오류를 보냅니다.' },
  ],
  codeDb: [
    { text: '중복 논문은 데이터베이스의 유니크 인덱스가 마지막으로 막습니다. 그래서 동시에 요청해도 한 건만 저장됩니다.' },
  ],
  persist: [{ text: '새로고침하면 먼저 저장한 내용이 DB에 그대로 남아 있습니다.', tts: '새로고침하면 먼저 저장한 내용이 디비에 그대로 남아 있습니다.' }],
  outro: [
    { text: '핵심 규칙은 자동 테스트 34건으로 검증했고, 서비스는 Docker로 JCloud에 배포했습니다.', tts: '핵심 규칙은 자동 테스트 서른네 건으로 검증했고, 서비스는 도커로 제이클라우드에 배포했습니다.' },
    { text: '시청해 주셔서 감사합니다.' },
  ],
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function generateWav(text, outPath) {
  const esc = (s) => s.replace(/'/g, "''");
  const ps = `Add-Type -AssemblyName System.Speech
$s = New-Object System.Speech.Synthesis.SpeechSynthesizer
$s.SelectVoice('Microsoft Heami Desktop'); $s.Rate = ${TTS_RATE}
$s.SetOutputToWaveFile('${esc(outPath)}'); $s.Speak('${esc(text)}'); $s.Dispose()`;
  // EncodedCommand keeps Korean text intact regardless of the console code page
  const res = spawnSync('powershell.exe', ['-NoProfile', '-EncodedCommand', Buffer.from(ps, 'utf16le').toString('base64')], { encoding: 'utf8' });
  if (res.status !== 0) throw new Error(`TTS failed: ${res.stderr}`);
}

async function wavSeconds(file) {
  const buf = await fs.readFile(file);
  const at = buf.indexOf(Buffer.from('data'));
  return buf.readUInt32LE(at + 4) / buf.readUInt32LE(28);
}

async function api(token, method, url, body) {
  const res = await fetch(`${BASE}/api${url}`, {
    method,
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw new Error(`${method} ${url} -> ${res.status}`);
  return res.json();
}

async function codeHtml(blocks) {
  const html = [];
  for (const { file, ranges, highlight } of blocks) {
    const lines = (await fs.readFile(path.join(rootDir, file), 'utf8')).split(/\r?\n/);
    const rows = ranges.map(([a, b]) =>
      lines.slice(a - 1, b).map((code, i) => {
        const n = a + i;
        const safe = code.replace(/&/g, '&amp;').replace(/</g, '&lt;');
        return `<div class="${highlight.includes(n) ? 'hi' : ''}"><i>${n}</i>${safe || ' '}</div>`;
      }).join('')
    );
    html.push(`<h2>${file}</h2><pre>${rows.join('<div class="gap">⋯</div>')}</pre>`);
  }
  return `<!doctype html><meta charset="utf-8"><style>
    body{margin:0;height:100vh;box-sizing:border-box;padding:26px 48px;background:#0f172a;color:#cbd5e1;font-family:Consolas,'Malgun Gothic',monospace}
    h2{font-size:21px;color:#7dd3fc;margin:0 0 12px} pre{margin:0 0 24px;font:20px/1.55 Consolas,monospace;white-space:pre}
    i{display:inline-block;width:56px;color:#64748b;font-style:normal} .hi{background:#1e3a5f;color:#fff;border-left:4px solid #38bdf8;margin-left:-4px} .gap{color:#64748b;padding-left:8px}
  </style>${html.join('')}`;
}

async function main() {
  await fs.rm(workDir, { recursive: true, force: true });
  await fs.mkdir(path.join(workDir, 'f'), { recursive: true });

  const clips = {};
  for (const [id, lines] of Object.entries(LINES)) {
    clips[id] = [];
    for (let i = 0; i < lines.length; i += 1) {
      const wav = path.join(workDir, `${id}-${i}.wav`);
      generateWav(lines[i].tts || lines[i].text, wav);
      clips[id].push({ text: lines[i].text, wav, dur: await wavSeconds(wav) });
    }
  }
  const speech = Object.values(clips).flat().reduce((s, c) => s + c.dur, 0);
  console.log(`[1/4] narration ${speech.toFixed(1)}s`);

  const { token } = await api(null, 'POST', '/auth/login', { email: DEMO_EMAIL, password: DEMO_PASSWORD });
  const before = new Set((await api(token, 'GET', '/papers?limit=100')).items.map((p) => p.id));
  const notePaper = (await api(token, 'GET', '/papers?limit=100')).items.find((p) => /PagedAttention/.test(p.title));
  const noteTitle = '시연용 노트';
  const { note } = await api(token, 'POST', `/papers/${notePaper.id}/notes`, { title: noteTitle, contentMarkdown: '처음 작성한 내용' });

  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const context = await browser.newContext({ viewport: VIEW, deviceScaleFactor: 1.25 });
  await context.addInitScript((jwt) => {
    localStorage.setItem('researchhub_jwt', jwt);
    localStorage.setItem('researchhub_lang', 'ko');
    // Headless Chrome draws no pointer, so show one
    addEventListener('DOMContentLoaded', () => {
      if (location.pathname === '/__demo_split') return; // each window draws its own pointer
      const c = document.createElement('div');
      c.style.cssText = 'position:fixed;z-index:2147483647;width:22px;height:22px;pointer-events:none;display:none;left:0;top:0';
      c.innerHTML = '<svg width="22" height="22" viewBox="0 0 24 24"><path d="M4 2l16 11-7 1.2L9.5 21z" fill="#111" stroke="#fff" stroke-width="1.6"/></svg>';
      document.documentElement.append(c);
      addEventListener('mousemove', (e) => { c.style.display = 'block'; c.style.transform = `translate(${e.clientX}px,${e.clientY}px)`; }, true);
      document.documentElement.addEventListener('mouseleave', () => { c.style.display = 'none'; });
      addEventListener('mousedown', (e) => {
        const r = document.createElement('div');
        r.style.cssText = `position:fixed;z-index:2147483646;left:${e.clientX - 18}px;top:${e.clientY - 18}px;width:36px;height:36px;border-radius:50%;background:rgba(37,99,235,.35);pointer-events:none;transition:all .45s`;
        document.documentElement.append(r);
        requestAnimationFrame(() => { r.style.opacity = '0'; r.style.transform = 'scale(1.5)'; });
        setTimeout(() => r.remove(), 500);
      }, true);
    });
  }, token);
  const page = await context.newPage();
  // Two real app windows side by side (same origin, same account)
  await page.route('**/__demo_split', (r) => r.fulfill({
    contentType: 'text/html; charset=utf-8',
    body: `<body style="margin:0;display:grid;grid-template-columns:1fr 1fr;gap:8px;height:100vh;background:#0f172a;font:700 16px 'Malgun Gothic'">
      ${[1, 2].map((n) => `<div style="display:flex;flex-direction:column;min-width:0"><div style="color:#fff;background:${n === 1 ? '#2563eb' : '#b45309'};padding:6px 14px">창 ${n}</div><iframe name="w${n}" style="flex:1;border:0" src="/"></iframe></div>`).join('')}</body>`,
  }));

  const q = (id) => `[data-testid="${id}"]`;
  const move = async (loc) => {
    await loc.scrollIntoViewIfNeeded();
    const box = await loc.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 18 });
    await sleep(180);
  };
  const click = async (loc) => { await move(loc); await page.mouse.down(); await sleep(60); await page.mouse.up(); };

  await page.goto(BASE);
  await page.locator(q('workspace')).waitFor();
  await page.locator(q('paper-inspector')).waitFor();
  await sleep(800);

  // Screencast frames arrive only on change; timestamps drive the final timing
  const cdp = await context.newCDPSession(page);
  const frames = [];
  const writes = [];
  cdp.on('Page.screencastFrame', ({ data, metadata, sessionId }) => {
    const file = path.join(workDir, 'f', `${String(frames.length).padStart(5, '0')}.jpg`);
    frames.push({ file, t: metadata.timestamp });
    writes.push(fs.writeFile(file, Buffer.from(data, 'base64')));
    cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
  });
  await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 92, maxWidth: 1920, maxHeight: 920 });
  await sleep(500);
  const t0 = Date.now() / 1000;
  const now = () => Date.now() / 1000 - t0;
  const cues = [];
  let freeAt = 0;
  // Queue narration; resolves when it has finished
  const say = (id) => {
    let at = Math.max(now() + 0.1, freeAt);
    for (const c of clips[id]) { cues.push({ ...c, at }); at += c.dur + 0.25; }
    freeAt = at;
    return sleep(Math.max(0, (at - now()) * 1000));
  };
  const mark = (label) => console.log(`  ${now().toFixed(1)}s ${label}`);

  let ok = false;
  try {
    let talk = say('intro');
    await page.mouse.move(700, 250, { steps: 30 });
    await talk;

    mark('upload');
    talk = say('upload');
    await click(page.locator(q('open-upload-btn')));
    await page.locator(q('add-paper-modal')).waitFor();
    await sleep(500);
    await page.locator(q('pdf-file-input')).setInputFiles(DEMO_PDF);
    await sleep(900);
    await click(page.locator(q('submit-upload-btn')));
    await page.locator(q('add-paper-modal')).waitFor({ state: 'detached' });
    const card = page.locator(`${q('paper-list')} .paper-card`, { hasText: 'Deep Residual Learning' }).first();
    await card.waitFor({ timeout: 45000 });
    await talk;
    await card.getByText('준비 완료').waitFor({ timeout: 45000 });
    await move(card);
    await sleep(600);

    mark('search');
    talk = say('search');
    await click(page.locator(q('global-search')));
    await page.locator(q('global-search')).pressSequentially('bottleneck', { delay: 110 });
    await sleep(2200);
    await click(card);
    await talk;
    await sleep(500);

    mark('ai');
    talk = say('ai');
    await click(page.locator(q('open-pdf-btn')));
    const aiStart = now();
    await page.locator(q('summary-done-badge')).waitFor({ timeout: 120000 });
    const aiSeconds = now() - aiStart;
    mark(`ai finished in ${aiSeconds.toFixed(1)}s`);
    if (aiSeconds > MAX_AI_SECONDS) throw new Error(`AI_SLOW: ${aiSeconds.toFixed(1)}s, record again later`);
    await talk;
    const scroll = page.locator('.pdf-summary-scroll');
    await move(scroll);
    for (let i = 0; i < 24; i += 1) { await page.mouse.wheel(0, 45); await sleep(190); }
    mark('outlook');
    talk = say('outlook');
    await page.locator(q('summary-outlook')).evaluate((el) => el.scrollIntoView({ behavior: 'smooth', block: 'end' }));
    await sleep(1200);
    const quote = page.locator('.summary-quote').first();
    if (await quote.count()) await move(quote);
    await talk;
    await sleep(700);

    mark('duplicate');
    await click(page.locator(`${q('pdf-viewer-modal')} button:has-text("✕")`));
    talk = say('duplicate');
    await page.locator(q('global-search')).fill('');
    await click(page.locator(q('open-upload-btn')));
    await page.locator(q('add-paper-modal')).waitFor();
    await page.locator(q('pdf-file-input')).setInputFiles(DEMO_PDF);
    await sleep(700);
    await click(page.locator(q('submit-upload-btn')));
    const err = page.locator(q('add-paper-error'));
    await err.waitFor({ timeout: 20000 });
    await move(err);
    await talk;
    await sleep(900);

    mark('conflict');
    const win = (n) => page.frameLocator(`iframe[name="w${n}"]`);
    const openNote = async (w) => {
      await w.locator(q('workspace')).waitFor();
      await w.locator('.paper-card', { hasText: 'PagedAttention' }).first().click();
      await w.locator(q('tab-notes')).click();
      await w.getByText(noteTitle).first().click().catch(() => {});
      await w.locator(q('note-markdown-input')).scrollIntoViewIfNeeded();
      await w.locator(q('note-markdown-input')).evaluate((el) => el.scrollIntoView({ block: 'center' }));
    };
    talk = say('conflict1');
    await page.goto(`${BASE}/__demo_split`);
    await Promise.all([openNote(win(1)), openNote(win(2))]);
    const edit = async (n, text) => {
      const box = win(n).locator(q('note-markdown-input'));
      await click(box);
      await box.fill('');
      await box.pressSequentially(text, { delay: 60 });
      await click(win(n).locator(q('save-note-btn')));
    };
    await edit(1, '창 1에서 먼저 저장한 내용');
    await talk;
    await sleep(500);
    talk = say('conflict2');
    await edit(2, '창 2에서 나중에 저장');
    const alert = win(2).locator(q('note-conflict-alert'));
    await alert.waitFor({ timeout: 10000 });
    await alert.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'smooth' }));
    await sleep(500);
    await move(alert);
    await talk;
    await sleep(800);

    mark('code');
    const note$ = 'backend/src/services/noteService.js';
    await page.evaluate((h) => { document.open(); document.write(h); document.close(); },
      await codeHtml([{ file: note$, ranges: [[122, 127], [146, 150]], highlight: [123, 125, 146, 149] }]));
    await say('codeNote');
    await page.evaluate((h) => { document.open(); document.write(h); document.close(); },
      await codeHtml([{ file: 'backend/src/db/schema.sql', ranges: [[81, 91]], highlight: [89, 90, 91] }]));
    await say('codeDb');

    mark('persist');
    talk = say('persist');
    await page.goto(`${BASE}/__demo_split`);
    await Promise.all([openNote(win(1)), openNote(win(2))]);
    await move(win(2).locator(q('note-markdown-input')));
    const saved = await win(2).locator(q('note-markdown-input')).inputValue();
    if (saved !== '창 1에서 먼저 저장한 내용') throw new Error(`Unexpected saved note: ${saved}`);
    await talk;
    await sleep(500);

    mark('outro');
    talk = say('outro');
    await page.goto(BASE);
    await page.locator(q('workspace')).waitFor();
    await talk;
    await sleep(800);
    ok = true;
  } finally {
    if (!ok) await page.screenshot({ path: path.join(__dirname, '.demo-error.png') }).catch(() => {});
    await cdp.send('Page.stopScreencast').catch(() => {});
    await Promise.all(writes);
    await browser.close();
    // Leave the live demo account exactly as it was
    await api(token, 'DELETE', `/notes/${note.id}`).catch((e) => console.error('cleanup note:', e.message));
    for (const p of (await api(token, 'GET', '/papers?limit=100')).items.filter((x) => !before.has(x.id))) {
      await api(token, 'DELETE', `/papers/${p.id}`).catch(() => {});
      await api(token, 'DELETE', `/papers/${p.id}/permanent`).catch((e) => console.error('cleanup paper:', e.message));
    }
  }
  const total = now() - 0;
  console.log(`[2/4] captured ${frames.length} frames`);

  const end = Math.max(...cues.map((c) => c.at + c.dur)) + 1;
  const list = ["ffconcat version 1.0"];
  const start = frames.findLastIndex((f) => f.t <= t0);
  const used = frames.slice(Math.max(0, start)).filter((f) => f.t < t0 + end);
  used.forEach((f, i) => {
    const from = Math.max(f.t, t0);
    const to = i + 1 < used.length ? used[i + 1].t : t0 + end;
    list.push(`file 'f/${path.basename(f.file)}'`, `duration ${Math.max(0.001, to - from).toFixed(4)}`);
  });
  list.push(`file 'f/${path.basename(used.at(-1).file)}'`);
  await fs.writeFile(path.join(workDir, 'list.txt'), list.join('\n'));

  const ts = (s) => `${Math.floor(s / 3600)}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}:${(s % 60).toFixed(2).padStart(5, '0')}`;
  const ass = `[Script Info]
PlayResX: 1920
PlayResY: 1080
WrapStyle: 0
[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, OutlineColour, BackColour, Bold, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV
Style: Sub,Malgun Gothic,38,&H00FFFFFF,&H00000000,&H00000000,1,1,0,0,2,60,60,34
Style: Url,Consolas,24,&H00F8BD38,&H00000000,&H00000000,1,1,0,0,8,20,20,7
[Events]
Format: Layer, Start, End, Style, Text
Dialogue: 0,0:00:00.00,${ts(end)},Url,${BASE}
${cues.map((c) => `Dialogue: 0,${ts(c.at)},${ts(c.at + c.dur + 0.2)},Sub,${c.text}`).join('\n')}
`;
  await fs.writeFile(path.join(workDir, 'subs.ass'), ass);

  const args = ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', 'list.txt'];
  cues.forEach((c) => args.push('-i', path.basename(c.wav)));
  const audio = cues.map((c, i) => `[${i + 1}:a]aresample=48000,adelay=${Math.round(c.at * 1000)}:all=1[a${i}]`);
  args.push('-filter_complex',
    [`[0:v]fps=30,scale=1920:920:flags=lanczos,pad=1920:1080:0:40:color=0x0f172a,ass=subs.ass,format=yuv420p[v]`,
      ...audio, `${cues.map((_, i) => `[a${i}]`).join('')}amix=inputs=${cues.length}:normalize=0,volume=1.2[a]`].join(';'),
    '-map', '[v]', '-map', '[a]', '-t', end.toFixed(2), '-c:v', 'libx264', '-preset', 'medium', '-crf', '20',
    '-c:a', 'aac', '-b:a', '160k', '-ar', '48000', '-movflags', '+faststart', outMp4);
  execFileSync(FFMPEG, args, { cwd: workDir, stdio: 'inherit' });
  console.log(`[4/4] ${outMp4} ${end.toFixed(1)}s ${((await fs.stat(outMp4)).size / 1048576).toFixed(1)}MB`);
  if (end > 178) console.warn('WARNING: longer than 2:58');
}

main().catch((err) => { console.error('Demo recording failed:', err.message); process.exit(1); });
