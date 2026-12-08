import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

if (process.platform !== 'darwin') {
  console.log('[tauri-dmg] Skipping macOS signing & DMG packaging on platform:', process.platform);
  process.exit(0);
}

const pkg = JSON.parse(fs.readFileSync(path.resolve(rootDir, 'package.json'), 'utf-8'));
const appVersion = pkg.version || '1.0.0';
const appBundle = path.resolve(rootDir, 'src-tauri/target/release/bundle/macos/SnapAura.app');
const helperBin = path.join(appBundle, 'Contents/Resources/bin/snapaura-helper');
const entitlements = path.resolve(rootDir, 'build/entitlements.mac.plist');
const outDir = path.resolve(rootDir, 'release-tauri');
const outDmg = path.resolve(outDir, `SnapAura-${appVersion}-arm64.dmg`);

if (!fs.existsSync(appBundle)) {
  console.error('[tauri-dmg] Missing Tauri app bundle:', appBundle);
  process.exit(1);
}

// Pick a stable local code-signing identity if present (prevents macOS TCC from invalidating
// Screen Recording / Accessibility permissions on every rebuild!). Fallback to ad-hoc with bound Info.plist.
function detectSigningIdentity() {
  if (process.env.SIGNING_IDENTITY) {
    return process.env.SIGNING_IDENTITY;
  }
  try {
    const out = execFileSync('security', ['find-identity', '-v', '-p', 'codesigning'], {
      encoding: 'utf-8',
    });
    const match = out.match(/^\s*1\)\s+([0-9A-Fa-f]{40})\s+"([^"]+)"/m);
    if (match) {
      console.log(`[tauri-sign] Using stable local certificate: "${match[2]}" (${match[1]})`);
      return match[1];
    }
  } catch {
    // ignore
  }
  console.log('[tauri-sign] No local signing certificate found, using ad-hoc signature with bound Info.plist.');
  return '-';
}

const identity = detectSigningIdentity();

// 1. Sign nested helper binary first
if (fs.existsSync(helperBin)) {
  execFileSync(
    'codesign',
    ['--force', '--timestamp=none', '--sign', identity, helperBin],
    { stdio: 'inherit' }
  );
}

// 2. Sign the .app bundle with bound Info.plist & entitlements
const appSignArgs = ['--force', '--timestamp=none'];
if (fs.existsSync(entitlements)) {
  appSignArgs.push('--entitlements', entitlements);
}
if (identity === '-') {
  appSignArgs.push('--identifier', 'com.snapaura.desktop');
}
appSignArgs.push('--sign', identity, appBundle);
execFileSync('codesign', appSignArgs, { stdio: 'inherit' });
console.log('[tauri-sign] Signed SnapAura.app successfully.');

// 3. Create read-only compressed UDZO DMG without mounting (never hits Spotlight unmount busy errors)
fs.mkdirSync(outDir, { recursive: true });
const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'snapaura-tauri-dmg-'));
try {
  execFileSync('cp', ['-R', appBundle, path.join(staging, 'SnapAura.app')], { stdio: 'inherit' });
  fs.symlinkSync('/Applications', path.join(staging, 'Applications'));
  if (fs.existsSync(outDmg)) fs.unlinkSync(outDmg);
  execFileSync(
    'hdiutil',
    ['create', '-volname', 'SnapAura', '-srcfolder', staging, '-ov', '-format', 'UDZO', outDmg],
    { stdio: 'inherit' }
  );
  console.log('[tauri-dmg] Created:', outDmg);
} finally {
  fs.rmSync(staging, { recursive: true, force: true });
}
