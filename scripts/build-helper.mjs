import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

if (process.platform !== 'darwin') {
  console.log('[build-helper] Skipping macOS Swift helper on platform:', process.platform);
  process.exit(0);
}

const swiftSrc = path.resolve(rootDir, 'native/macos/SnapyraHelper.swift');
const outDir = path.resolve(rootDir, 'resources/bin');
const outBin = path.resolve(outDir, 'snapyra-helper');

if (!fs.existsSync(swiftSrc)) {
  console.error('[build-helper] Missing Swift source:', swiftSrc);
  process.exit(1);
}

fs.mkdirSync(outDir, { recursive: true });

function resolveTargetArch() {
  const idx = process.argv.indexOf('--arch');
  const raw =
    (idx !== -1 && process.argv[idx + 1]) ||
    process.env.SNAPYRA_TARGET_ARCH ||
    process.env.TAURI_ENV_TARGET_TRIPLE ||
    process.arch;
  if (raw.includes('x86_64') || raw === 'x64') return 'x86_64';
  return 'arm64';
}

const arch = resolveTargetArch();
const force = process.argv.includes('--force');

// Skip recompile only if binary exists, is newer than source, AND matches target arch
if (!force && fs.existsSync(outBin)) {
  const srcStat = fs.statSync(swiftSrc);
  const binStat = fs.statSync(outBin);
  let archMatches = false;
  try {
    const info = execFileSync('lipo', ['-archs', outBin], { encoding: 'utf-8' }).trim();
    archMatches = info.split(/\s+/).includes(arch);
  } catch {
    archMatches = false;
  }
  if (binStat.mtimeMs >= srcStat.mtimeMs && archMatches) {
    console.log(`[build-helper] macOS helper (${arch}) is up to date:`, outBin);
    process.exit(0);
  }
}

console.log(`[build-helper] Compiling macOS Swift helper (${arch}-apple-macos13.0)...`);
execFileSync(
  'swiftc',
  [
    '-O',
    '-target',
    `${arch}-apple-macos13.0`,
    '-parse-as-library',
    swiftSrc,
    '-framework',
    'AppKit',
    '-framework',
    'AVFoundation',
    '-framework',
    'CoreGraphics',
    '-framework',
    'CoreImage',
    '-framework',
    'CoreMedia',
    '-framework',
    'ImageIO',
    '-framework',
    'ScreenCaptureKit',
    '-framework',
    'UniformTypeIdentifiers',
    '-framework',
    'Vision',
    '-o',
    outBin,
  ],
  { stdio: 'inherit' }
);
fs.chmodSync(outBin, 0o755);
console.log(`[build-helper] Compiled successfully (${arch}):`, outBin);
