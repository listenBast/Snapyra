import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const buildDir = path.resolve(rootDir, 'build');
const rendererAssetsDir = path.resolve(rootDir, 'src/renderer/assets');
const tauriIconsDir = path.resolve(rootDir, 'src-tauri/icons');

fs.mkdirSync(buildDir, { recursive: true });
fs.mkdirSync(rendererAssetsDir, { recursive: true });
fs.mkdirSync(tauriIconsDir, { recursive: true });

const scriptPath = fileURLToPath(import.meta.url);
const iconPng = path.join(buildDir, 'icon.png');
const iconIcns = path.join(buildDir, 'icon.icns');
const iconIco = path.join(buildDir, 'icon.ico');
const trayPng = path.join(buildDir, 'trayTemplate.png');
const rendererLogoPng = path.join(rendererAssetsDir, 'logo.png');

const force = process.argv.includes('--force');
if (
  !force &&
  fs.existsSync(iconPng) &&
  fs.existsSync(iconIcns) &&
  fs.existsSync(iconIco) &&
  fs.existsSync(trayPng) &&
  fs.existsSync(rendererLogoPng)
) {
  const srcTime = fs.statSync(scriptPath).mtimeMs;
  const outTime = fs.statSync(iconPng).mtimeMs;
  if (outTime >= srcTime) {
    console.log('[icons] All icons are up to date.');
    process.exit(0);
  }
}

if (process.platform !== 'darwin') {
  if (!fs.existsSync(iconIco) || !fs.existsSync(iconPng)) {
    console.warn('[icons] Icons missing and icon generator requires macOS CoreGraphics.');
  } else {
    console.log('[icons] Using prebuilt icons in build/.');
  }
  process.exit(0);
}

// Render crisp minimalist vector icons via macOS CoreText + CoreGraphics:
// 1. App Icon: pure white macOS squircle with a bold, optically centered capital "S"
// 2. Menu Bar Icon (trayTemplate.png): pure white capital "S" on a 100% transparent background
const swiftRenderScript = `
import AppKit
import CoreGraphics
import CoreText
import Foundation

func savePNG(_ image: CGImage, to path: String) {
  let rep = NSBitmapImageRep(cgImage: image)
  guard let data = rep.representation(using: .png, properties: [:]) else { exit(1) }
  try! data.write(to: URL(fileURLWithPath: path))
}

func color(_ r: CGFloat, _ g: CGFloat, _ b: CGFloat, _ a: CGFloat = 1.0) -> CGColor {
  CGColor(red: r, green: g, blue: b, alpha: a)
}

func makeLetterPath(_ char: String, fontSize: CGFloat, weight: NSFont.Weight) -> CGPath {
  let baseFont = NSFont.systemFont(ofSize: fontSize, weight: weight)
  let ctFont = baseFont as CTFont
  var uniChar = Array(char.utf16)
  var glyph: CGGlyph = 0
  guard CTFontGetGlyphsForCharacters(ctFont, &uniChar, &glyph, 1),
        let rawPath = CTFontCreatePathForGlyph(ctFont, glyph, nil) else {
    fputs("Failed to create glyph path\\n", stderr)
    exit(1)
  }
  return rawPath
}

func drawCenteredGlyph(
  in ctx: CGContext,
  letter: String,
  targetHeight: CGFloat,
  center: CGPoint,
  weight: NSFont.Weight,
  fill: CGColor
) {
  // Build at high reference size so Bezier curves remain ultra crisp at any output resolution
  let rawPath = makeLetterPath(letter, fontSize: 1000, weight: weight)
  let box = rawPath.boundingBoxOfPath
  let scale = targetHeight / max(box.height, 1.0)

  var transform = CGAffineTransform.identity
  transform = transform.translatedBy(x: center.x, y: center.y)
  transform = transform.scaledBy(x: scale, y: scale)
  transform = transform.translatedBy(x: -box.midX, y: -box.midY)

  guard let fitted = rawPath.copy(using: &transform) else { return }
  ctx.addPath(fitted)
  ctx.setFillColor(fill)
  ctx.fillPath()
}

func makeAppIcon(size: Int, includeSquircleShadow: Bool) -> CGImage {
  let s = CGFloat(size)
  let cs = CGColorSpaceCreateDeviceRGB()
  let ctx = CGContext(
    data: nil,
    width: size,
    height: size,
    bitsPerComponent: 8,
    bytesPerRow: 0,
    space: cs,
    bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
  )!

  ctx.setAllowsAntialiasing(true)
  ctx.setShouldAntialias(true)
  ctx.interpolationQuality = .high

  // Apple macOS Big Sur / Sequoia squircle safe area for app bundle icon;
  // full-bleed for in-app sidebar / About logo (clipped cleanly by CSS rounded-xl)
  let margin = includeSquircleShadow ? s * 0.088 : 0.0
  let baseRect = CGRect(x: margin, y: margin, width: s - margin * 2, height: s - margin * 2)
  let cornerR = includeSquircleShadow ? baseRect.width * 0.225 : 0.0
  let squircle = CGPath(roundedRect: baseRect, cornerWidth: cornerR, cornerHeight: cornerR, transform: nil)

  // Soft authentic macOS elevation shadow for Dock / Finder
  if includeSquircleShadow {
    ctx.saveGState()
    ctx.setShadow(offset: CGSize(width: 0, height: -s * 0.015), blur: s * 0.04, color: color(0.05, 0.08, 0.16, 0.22))
    ctx.addPath(squircle)
    ctx.setFillColor(color(1, 1, 1, 1))
    ctx.fillPath()
    ctx.restoreGState()
  }

  // Pure crisp white background inside squircle
  ctx.saveGState()
  ctx.addPath(squircle)
  ctx.clip()
  ctx.setFillColor(color(1.0, 1.0, 1.0, 1.0))
  ctx.fill(baseRect)

  // Optically centered bold capital "S" in crisp obsidian black
  drawCenteredGlyph(
    in: ctx,
    letter: "S",
    targetHeight: baseRect.height * 0.56,
    center: CGPoint(x: baseRect.midX, y: baseRect.midY),
    weight: .bold,
    fill: color(0.07, 0.08, 0.11, 1.0)
  )

  // Delicate hairline border on squircle so pure white icon stays defined on light wallpapers
  if includeSquircleShadow {
    ctx.addPath(squircle)
    ctx.setStrokeColor(color(0.06, 0.09, 0.16, 0.10))
    ctx.setLineWidth(max(1.0, s * 0.008))
    ctx.strokePath()
  }
  ctx.restoreGState()

  return ctx.makeImage()!
}

func makeTrayIcon(size: Int) -> CGImage {
  let s = CGFloat(size)
  let cs = CGColorSpaceCreateDeviceRGB()
  let ctx = CGContext(
    data: nil,
    width: size,
    height: size,
    bitsPerComponent: 8,
    bytesPerRow: 0,
    space: cs,
    bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
  )!

  ctx.setAllowsAntialiasing(true)
  ctx.setShouldAntialias(true)
  ctx.interpolationQuality = .high

  // 100% transparent canvas with a crisp pure-white capital "S" sized to Apple HIG (~15.5pt in 22pt slot)
  drawCenteredGlyph(
    in: ctx,
    letter: "S",
    targetHeight: s * 0.68,
    center: CGPoint(x: s / 2, y: s / 2),
    weight: .bold,
    fill: color(1.0, 1.0, 1.0, 1.0)
  )

  return ctx.makeImage()!
}

let args = CommandLine.arguments
let outDir = args[1]
let rendererOut = args[2]

savePNG(makeAppIcon(size: 1024, includeSquircleShadow: true), to: outDir + "/icon.png")
savePNG(makeAppIcon(size: 256, includeSquircleShadow: false), to: rendererOut)
savePNG(makeTrayIcon(size: 44), to: outDir + "/trayTemplate.png")
`;

const tmpSwift = path.join(os.tmpdir(), `snapaura-icons-${Date.now()}.swift`);
fs.writeFileSync(tmpSwift, swiftRenderScript, 'utf-8');
try {
  console.log('[icons] Generating minimalist white "S" App Icon, Sidebar Logo, and transparent white "S" Menu Bar Icon...');
  execFileSync('swift', [tmpSwift, buildDir, rendererLogoPng], { stdio: 'inherit' });
} finally {
  fs.unlinkSync(tmpSwift);
}

// Build macOS .icns via iconutil
const iconsetDir = path.join(os.tmpdir(), `SnapAura-${Date.now()}.iconset`);
fs.mkdirSync(iconsetDir, { recursive: true });
const icnsSizes = [
  ['icon_16x16.png', 16],
  ['icon_16x16@2x.png', 32],
  ['icon_32x32.png', 32],
  ['icon_32x32@2x.png', 64],
  ['icon_128x128.png', 128],
  ['icon_128x128@2x.png', 256],
  ['icon_256x256.png', 256],
  ['icon_256x256@2x.png', 512],
  ['icon_512x512.png', 512],
  ['icon_512x512@2x.png', 1024],
];

try {
  for (const [name, sz] of icnsSizes) {
    execFileSync('sips', ['-z', String(sz), String(sz), iconPng, '--out', path.join(iconsetDir, name)], {
      stdio: 'ignore',
    });
  }
  execFileSync('iconutil', ['-c', 'icns', iconsetDir, '-o', iconIcns], { stdio: 'inherit' });
  console.log('[icons] Generated macOS icon.icns');

  // Build valid multi-resolution Windows .ico (embedding PNG frames: 16, 32, 48, 64, 128, 256)
  const icoSizes = [16, 32, 48, 64, 128, 256];
  const pngFrames = icoSizes.map((sz) => {
    const out = path.join(iconsetDir, `win_${sz}.png`);
    execFileSync('sips', ['-z', String(sz), String(sz), iconPng, '--out', out], { stdio: 'ignore' });
    return { size: sz, data: fs.readFileSync(out) };
  });

  const headerSize = 6;
  const dirEntrySize = 16;
  const count = pngFrames.length;
  let offset = headerSize + count * dirEntrySize;

  const header = Buffer.alloc(headerSize);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(count, 4);

  const dirEntries = [];
  for (const frame of pngFrames) {
    const entry = Buffer.alloc(dirEntrySize);
    entry.writeUInt8(frame.size >= 256 ? 0 : frame.size, 0);
    entry.writeUInt8(frame.size >= 256 ? 0 : frame.size, 1);
    entry.writeUInt8(0, 2);
    entry.writeUInt8(0, 3);
    entry.writeUInt16LE(1, 4);
    entry.writeUInt16LE(32, 6);
    entry.writeUInt32LE(frame.data.length, 8);
    entry.writeUInt32LE(offset, 12);
    offset += frame.data.length;
    dirEntries.push(entry);
  }

  const icoBuffer = Buffer.concat([header, ...dirEntries, ...pngFrames.map((f) => f.data)]);
  fs.writeFileSync(iconIco, icoBuffer);
  console.log('[icons] Generated Windows icon.ico');

  // Sync icons into src-tauri/icons/ for Tauri v2 macOS & Windows bundling
  fs.copyFileSync(iconPng, path.join(tauriIconsDir, 'icon.png'));
  fs.copyFileSync(iconIcns, path.join(tauriIconsDir, 'icon.icns'));
  fs.copyFileSync(iconIco, path.join(tauriIconsDir, 'icon.ico'));
  fs.copyFileSync(trayPng, path.join(tauriIconsDir, 'trayTemplate.png'));
  execFileSync('sips', ['-z', '32', '32', iconPng, '--out', path.join(tauriIconsDir, '32x32.png')], { stdio: 'ignore' });
  execFileSync('sips', ['-z', '128', '128', iconPng, '--out', path.join(tauriIconsDir, '128x128.png')], { stdio: 'ignore' });
  execFileSync('sips', ['-z', '256', '256', iconPng, '--out', path.join(tauriIconsDir, '128x128@2x.png')], { stdio: 'ignore' });
  console.log('[icons] Synced icons into src-tauri/icons/');
} finally {
  fs.rmSync(iconsetDir, { recursive: true, force: true });
}
