import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

function spawnProc(cmd, args, cwd, label) {
  const child = spawn(cmd, args, {
    cwd,
    env: { ...process.env, PORT: '8000' },
    stdio: ['ignore', 'pipe', 'pipe'],
    shell: process.platform === 'win32' && cmd.endsWith('.cmd'),
  });
  child.stdout.on('data', (d) => process.stdout.write(`[${label}] ${d}`));
  child.stderr.on('data', (d) => process.stderr.write(`[${label}:err] ${d}`));
  return child;
}

async function waitForUrl(url, timeoutMs = 20000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

async function runCmd(cmd, args, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      cwd,
      stdio: 'inherit',
      env: process.env,
    });
    child.on('exit', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${cmd} ${args.join(' ')} exited with code ${code}`));
    });
  });
}

async function main() {
  // The seed step and the browser test share this one-time password
  process.env.SEED_USER_PASSWORD ||= crypto.randomBytes(12).toString('hex');
  console.log('[runner] Resetting and seeding database...');
  await runCmd(process.execPath, ['src/db/reset.js'], path.join(rootDir, 'backend'));

  const apiProc = spawnProc(process.execPath, ['src/server.js'], path.join(rootDir, 'backend'), 'api');
  const workerProc = spawnProc(process.execPath, ['src/worker.js'], path.join(rootDir, 'backend'), 'worker');
  const feProc = spawnProc(
    process.platform === 'win32' ? 'npm.cmd' : 'npm',
    ['run', 'dev'],
    path.join(rootDir, 'frontend'),
    'frontend'
  );

  const cleanup = () => {
    for (const p of [apiProc, workerProc, feProc]) {
      try {
        if (process.platform === 'win32' && p.pid) {
          spawn('taskkill', ['/pid', String(p.pid), '/t', '/f'], { stdio: 'ignore' });
        } else {
          p.kill('SIGTERM');
        }
      } catch {
        // ignore
      }
    }
  };

  try {
    await waitForUrl('http://127.0.0.1:8000/api/health');
    await waitForUrl('http://127.0.0.1:5173/');
    console.log('[runner] Services are up. Running Playwright E2E suite...');
    await runCmd(process.execPath, ['e2e.mjs'], __dirname);
  } finally {
    cleanup();
    // Re-seed clean state after E2E mutations
    await runCmd(process.execPath, ['src/db/reset.js'], path.join(rootDir, 'backend')).catch(() => {});
  }
  process.exit(0);
}

main().catch((err) => {
  console.error('[runner] Failed:', err.message);
  process.exit(1);
});
