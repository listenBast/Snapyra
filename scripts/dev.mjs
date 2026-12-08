import { spawn } from 'node:child_process';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildElectron } from './build-electron.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

// 1. Build icons & macOS native helper
execFileSync(process.execPath, [path.resolve(__dirname, 'generate-icons.mjs')], { stdio: 'inherit' });
execFileSync(process.execPath, [path.resolve(__dirname, 'build-helper.mjs')], { stdio: 'inherit' });

// 2. Build Electron main/preload
await buildElectron();

// 3. Start Vite dev server
const viteProc = spawn(
  process.platform === 'win32' ? 'npx.cmd' : 'npx',
  ['vite', '--port', '5173', '--strictPort'],
  { cwd: rootDir, stdio: 'inherit' }
);

// Wait for Vite to be ready
async function waitForServer(url, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

await waitForServer('http://localhost:5173');

// 4. Launch Electron pointing to dev server
const electronBin = path.resolve(
  rootDir,
  'node_modules/.bin',
  process.platform === 'win32' ? 'electron.cmd' : 'electron'
);

const electronProc = spawn(electronBin, ['.'], {
  cwd: rootDir,
  stdio: 'inherit',
  env: {
    ...process.env,
    VITE_DEV_SERVER_URL: 'http://localhost:5173',
  },
});

electronProc.on('close', (code) => {
  viteProc.kill();
  process.exit(code ?? 0);
});

process.on('SIGINT', () => {
  electronProc.kill();
  viteProc.kill();
  process.exit(0);
});
