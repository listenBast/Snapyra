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

const logoSource = path.join(buildDir, 'logo-source.png');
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
  const srcTime = fs.existsSync(logoSource) ? fs.statSync(logoSource).mtimeMs : 0;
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

if (!fs.existsSync(logoSource)) {
  console.error('[icons] Missing build/logo-source.png');
  process.exit(1);
}

// Render macOS squircle App Icon, Windows ICO source, Sidebar Logo, and macOS Menu Bar Template Icon
// directly from build/logo-source.png with clean anti-aliased background removal & bounding-box centering.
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

func extractLogo(from path: String, monochromeBlack: Bool) -> CGImage {
  guard let nsImg = NSImage(contentsOfFile: path),
        let src = nsImg.cgImage(forProposedRect: nil, context: nil, hints: nil) else {
    fputs("Failed to load logo source\\n", stderr)
    exit(1)
  }

  let w = src.width
  let h = src.height
  let cs = CGColorSpaceCreateDeviceRGB()
  var pixels = [UInt8](repeating: 0, count: w * h * 4)
  let rawCtx = CGContext(
    data: &pixels,
    width: w,
    height: h,
    bitsPerComponent: 8,
    bytesPerRow: w * 4,
    space: cs,
    bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
  )!
  rawCtx.draw(src, in: CGRect(x: 0, y: 0, width: w, height: h))

  var minX = w, minY = h, maxX = 0, maxY = 0
  for y in 0..<h {
    for x in 0..<w {
      let i = (y * w + x) * 4
      let r = Double(pixels[i])
      let g = Double(pixels[i + 1])
      let b = Double(pixels[i + 2])
      let a = Double(pixels[i + 3]) / 255.0
      let lum = (0.299 * r + 0.587 * g + 0.114 * b)
      // Smooth white-background removal while preserving grayscale sheen inside the logo
      let fgAlpha: Double
      if a < 0.01 {
        fgAlpha = 0
      } else if lum >= 246 {
        fgAlpha = 0
      } else if lum >= 210 {
        fgAlpha = ((246.0 - lum) / 36.0) * a
      } else {
        fgAlpha = a
      }

      if fgAlpha > 0.05 {
        if x < minX { minX = x }
        if y < minY { minY = y }
        if x > maxX { maxX = x }
        if y > maxY { maxY = y }
      }

      let outA = UInt8(max(0, min(255, Int((fgAlpha * 255.0).rounded()))))
      if monochromeBlack {
        pixels[i] = 0
        pixels[i + 1] = 0
        pixels[i + 2] = 0
        pixels[i + 3] = outA
      } else {
        // Premultiply RGB with new alpha
        pixels[i] = UInt8(max(0, min(255, Int((r * fgAlpha).rounded()))))
        pixels[i + 1] = UInt8(max(0, min(255, Int((g * fgAlpha).rounded()))))
        pixels[i + 2] = UInt8(max(0, min(255, Int((b * fgAlpha).rounded()))))
        pixels[i + 3] = outA
      }
    }
  }

  let outCtx = CGContext(
    data: &pixels,
    width: w,
    height: h,
    bitsPerComponent: 8,
    bytesPerRow: w * 4,
    space: cs,
    bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
  )!
  let fullImg = outCtx.makeImage()!

  if maxX > minX && maxY > minY {
    let cropRect = CGRect(x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1)
    if let cropped = fullImg.cropping(to: cropRect) {
      return cropped
    }
  }
  return fullImg
}

func makeAppIcon(logo: CGImage, size: Int) -> CGImage {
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

  // Apple macOS Big Sur / Sequoia icon safe area
  let margin = s * 0.088
  let baseRect = CGRect(x: margin, y: margin, width: s - margin * 2, height: s - margin * 2)
  let cornerR = baseRect.width * 0.225
  let squircle = CGPath(roundedRect: baseRect, cornerWidth: cornerR, cornerHeight: cornerR, transform: nil)

  // Soft authentic macOS elevation shadow
  ctx.saveGState()
  ctx.setShadow(offset: CGSize(width: 0, height: -s * 0.016), blur: s * 0.042, color: color(0.05, 0.08, 0.16, 0.28))
  ctx.addPath(squircle)
  ctx.setFillColor(color(1, 1, 1, 1))
  ctx.fillPath()
  ctx.restoreGState()

  // Crisp bright pearl-white studio background inside squircle
  ctx.saveGState()
  ctx.addPath(squircle)
  ctx.clip()

  let bgGrad = CGGradient(
    colorsSpace: cs,
    colors: [
      color(1.0, 1.0, 1.0, 1.0),
      color(0.975, 0.982, 0.992, 1.0),
      color(0.925, 0.942, 0.968, 1.0),
    ] as CFArray,
    locations: [0.0, 0.55, 1.0]
  )!
  ctx.drawLinearGradient(
    bgGrad,
    start: CGPoint(x: s * 0.5, y: baseRect.maxY),
    end: CGPoint(x: s * 0.5, y: baseRect.minY),
    options: []
  )

  // Center the user's crisp S+Viewfinder emblem with balanced visual breathing room
  let maxDim = baseRect.width * 0.66
  let lw = CGFloat(logo.width)
  let lh = CGFloat(logo.height)
  let scale = min(maxDim / lw, maxDim / lh)
  let drawW = lw * scale
  let drawH = lh * scale
  let drawRect = CGRect(
    x: baseRect.midX - drawW / 2,
    y: baseRect.midY - drawH / 2,
    width: drawW,
    height: drawH
  )

  ctx.saveGState()
  ctx.setShadow(offset: CGSize(width: 0, height: -s * 0.010), blur: s * 0.022, color: color(0, 0, 0, 0.14))
  ctx.draw(logo, in: drawRect)
  ctx.restoreGState()

  // Delicate subtle outer rim border
  ctx.addPath(squircle)
  ctx.setStrokeColor(color(0.06, 0.09, 0.16, 0.12))
  ctx.setLineWidth(s * 0.010)
  ctx.strokePath()

  ctx.restoreGState()
  return ctx.makeImage()!
}

func makeTrayIcon(monoLogo: CGImage, size: Int) -> CGImage {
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

  let maxDim = s * 0.80
  let lw = CGFloat(monoLogo.width)
  let lh = CGFloat(monoLogo.height)
  let scale = min(maxDim / lw, maxDim / lh)
  let drawW = lw * scale
  let drawH = lh * scale
  let drawRect = CGRect(
    x: (s - drawW) / 2,
    y: (s - drawH) / 2,
    width: drawW,
    height: drawH
  )
  ctx.draw(monoLogo, in: drawRect)
  return ctx.makeImage()!
}

let args = CommandLine.arguments
let srcPath = args[1]
let outDir = args[2]
let rendererOut = args[3]

let colorLogo = extractLogo(from: srcPath, monochromeBlack: false)
let monoLogo = extractLogo(from: srcPath, monochromeBlack: true)

savePNG(makeAppIcon(logo: colorLogo, size: 1024), to: outDir + "/icon.png")
savePNG(makeAppIcon(logo: colorLogo, size: 256), to: rendererOut)
savePNG(makeTrayIcon(monoLogo: monoLogo, size: 36), to: outDir + "/trayTemplate.png")
`;

const tmpSwift = path.join(os.tmpdir(), `snapaura-icons-${Date.now()}.swift`);
fs.writeFileSync(tmpSwift, swiftRenderScript, 'utf-8');
try {
  console.log('[icons] Generating App Icon, Sidebar Logo, and Menu Bar Template Icon from logo-source.png...');
  execFileSync('swift', [tmpSwift, logoSource, buildDir, rendererLogoPng], { stdio: 'inherit' });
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
