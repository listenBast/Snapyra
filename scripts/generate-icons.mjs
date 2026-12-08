import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const buildDir = path.resolve(rootDir, 'build');
const brandDir = path.resolve(rootDir, 'assets/brand');
const rendererAssetsDir = path.resolve(rootDir, 'src/renderer/assets');
const tauriIconsDir = path.resolve(rootDir, 'src-tauri/icons');

fs.mkdirSync(buildDir, { recursive: true });
fs.mkdirSync(rendererAssetsDir, { recursive: true });
fs.mkdirSync(tauriIconsDir, { recursive: true });

const scriptPath = fileURLToPath(import.meta.url);
const markSvgPath = path.join(brandDir, 'snapyra-mark.svg');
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
  const srcTime = Math.max(
    fs.statSync(scriptPath).mtimeMs,
    fs.existsSync(markSvgPath) ? fs.statSync(markSvgPath).mtimeMs : 0
  );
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

// Parse the single authoritative geometric "S" path from assets/brand/snapyra-mark.svg
// so App Icon, Sidebar Logo, and Menu Bar Template Icon share 100% identical stroke weight and curves.
const svgRaw = fs.readFileSync(markSvgPath, 'utf-8');
const dMatch = svgRaw.match(/\bd="([^"]+)"/);
const swMatch = svgRaw.match(/\bstroke-width="([0-9.]+)"/);
if (!dMatch) {
  console.error('[icons] Failed to parse <path d="..."> from', markSvgPath);
  process.exit(1);
}
const svgPathD = dMatch[1].trim();
const svgStrokeWidth = swMatch ? Number(swMatch[1]) : 15;

// Parse M / C commands from the normalized 0..100 viewBox SVG path into Swift CoreGraphics calls
function svgPathToSwiftCommands(d) {
  const tokens = d.match(/[MC]|-?\d+(?:\.\d+)?/g) || [];
  const lines = [];
  let i = 0;
  let cmd = '';
  while (i < tokens.length) {
    if (tokens[i] === 'M' || tokens[i] === 'C') {
      cmd = tokens[i++];
    }
    if (cmd === 'M') {
      const x = Number(tokens[i++]);
      const y = Number(tokens[i++]);
      lines.push(`  p.move(to: pt(${x}, ${y}))`);
    } else if (cmd === 'C') {
      const x1 = Number(tokens[i++]);
      const y1 = Number(tokens[i++]);
      const x2 = Number(tokens[i++]);
      const y2 = Number(tokens[i++]);
      const x = Number(tokens[i++]);
      const y = Number(tokens[i++]);
      lines.push(`  p.addCurve(to: pt(${x}, ${y}), control1: pt(${x1}, ${y1}), control2: pt(${x2}, ${y2}))`);
    } else {
      i++;
    }
  }
  return lines.join('\n');
}

const swiftPathOps = svgPathToSwiftCommands(svgPathD);

const swiftRenderScript = `
import AppKit
import CoreGraphics
import Foundation

func savePNG(_ image: CGImage, to path: String) {
  let rep = NSBitmapImageRep(cgImage: image)
  guard let data = rep.representation(using: .png, properties: [:]) else { exit(1) }
  try! data.write(to: URL(fileURLWithPath: path))
}

func color(_ r: CGFloat, _ g: CGFloat, _ b: CGFloat, _ a: CGFloat = 1.0) -> CGColor {
  CGColor(red: r, green: g, blue: b, alpha: a)
}

/// Draws the unified Snapyra "S" mark from assets/brand/snapyra-mark.svg
/// mapped cleanly into \`targetRect\` (in standard CG bottom-left coordinates).
func drawUnifiedSMark(in ctx: CGContext, targetRect: CGRect, strokeColor: CGColor) {
  let scaleX = targetRect.width / 100.0
  let scaleY = targetRect.height / 100.0
  let scale = min(scaleX, scaleY)
  let originX = targetRect.midX - 50.0 * scale
  let originY = targetRect.midY - 50.0 * scale

  // SVG Y grows downward; CoreGraphics Y grows upward
  func pt(_ x: CGFloat, _ y: CGFloat) -> CGPoint {
    CGPoint(x: originX + x * scale, y: originY + (100.0 - y) * scale)
  }

  let p = CGMutablePath()
${swiftPathOps}

  ctx.saveGState()
  ctx.addPath(p)
  ctx.setStrokeColor(strokeColor)
  ctx.setLineWidth(${svgStrokeWidth} * scale)
  ctx.setLineCap(.round)
  ctx.setLineJoin(.round)
  ctx.strokePath()
  ctx.restoreGState()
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

  let margin = includeSquircleShadow ? s * 0.088 : 0.0
  let baseRect = CGRect(x: margin, y: margin, width: s - margin * 2, height: s - margin * 2)
  let cornerR = includeSquircleShadow ? baseRect.width * 0.225 : 0.0
  let squircle = CGPath(roundedRect: baseRect, cornerWidth: cornerR, cornerHeight: cornerR, transform: nil)

  if includeSquircleShadow {
    ctx.saveGState()
    ctx.setShadow(offset: CGSize(width: 0, height: -s * 0.015), blur: s * 0.04, color: color(0.05, 0.08, 0.16, 0.22))
    ctx.addPath(squircle)
    ctx.setFillColor(color(1, 1, 1, 1))
    ctx.fillPath()
    ctx.restoreGState()
  }

  ctx.saveGState()
  ctx.addPath(squircle)
  ctx.clip()
  ctx.setFillColor(color(1.0, 1.0, 1.0, 1.0))
  ctx.fill(baseRect)

  // Identical mark proportion (76% of container) across App Icon and Sidebar Logo
  let markSize = baseRect.width * 0.76
  let markRect = CGRect(
    x: baseRect.midX - markSize / 2.0,
    y: baseRect.midY - markSize / 2.0,
    width: markSize,
    height: markSize
  )
  drawUnifiedSMark(in: ctx, targetRect: markRect, strokeColor: color(0.067, 0.082, 0.110, 1.0))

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

  // Same unified geometric S path & exact same stroke-to-height ratio (Apple HIG 22pt slot)
  let markSize = s * 0.86
  let markRect = CGRect(x: (s - markSize) / 2.0, y: (s - markSize) / 2.0, width: markSize, height: markSize)
  drawUnifiedSMark(in: ctx, targetRect: markRect, strokeColor: color(1.0, 1.0, 1.0, 1.0))

  return ctx.makeImage()!
}

let args = CommandLine.arguments
let outDir = args[1]
let rendererOut = args[2]

savePNG(makeAppIcon(size: 1024, includeSquircleShadow: true), to: outDir + "/icon.png")
savePNG(makeAppIcon(size: 256, includeSquircleShadow: false), to: rendererOut)
savePNG(makeTrayIcon(size: 44), to: outDir + "/trayTemplate.png")
`;

const tmpSwift = path.join(os.tmpdir(), `snapyra-icons-${Date.now()}.swift`);
fs.writeFileSync(tmpSwift, swiftRenderScript, 'utf-8');
try {
  console.log('[icons] Generating unified SVG-based Snapyra App Icon, Sidebar Logo, and Menu Bar Template Icon...');
  execFileSync('swift', [tmpSwift, buildDir, rendererLogoPng], { stdio: 'inherit' });
} finally {
  fs.unlinkSync(tmpSwift);
}

// Build macOS .icns via iconutil
const iconsetDir = path.join(os.tmpdir(), `Snapyra-${Date.now()}.iconset`);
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
