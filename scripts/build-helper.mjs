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

const swiftSrc = path.resolve(rootDir, 'native/macos/SnapAuraHelper.swift');
const outDir = path.resolve(rootDir, 'resources/bin');
const outBin = path.resolve(outDir, 'snapaura-helper');

if (!fs.existsSync(swiftSrc)) {
  console.error('[build-helper] Missing Swift source:', swiftSrc);
  process.exit(1);
}

fs.mkdirSync(outDir, { recursive: true });

// Skip recompile if binary is newer than source
if (fs.existsSync(outBin)) {
  const srcStat = fs.statSync(swiftSrc);
  const binStat = fs.statSync(outBin);
  if (binStat.mtimeMs >= srcStat.mtimeMs && !process.argv.includes('--force')) {
    console.log('[build-helper] macOS helper is up to date:', outBin);
    process.exit(0);
  }
}

const arch = process.arch === 'x64' ? 'x86_64' : 'arm64';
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
console.log('[build-helper] Compiled successfully:', outBin);
