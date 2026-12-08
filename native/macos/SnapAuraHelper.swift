import AppKit
import AVFoundation
import CoreGraphics
import CoreImage
import CoreMedia
import Foundation
import ImageIO
import ScreenCaptureKit
import UniformTypeIdentifiers
import Vision

struct RectData: Codable {
  let x: Double
  let y: Double
  let width: Double
  let height: Double
}

struct PointData: Codable {
  let x: Double
  let y: Double
}

struct WindowInfoItem: Codable {
  let id: Int
  let owner: String
  let title: String
  let pid: Int
  let layer: Int
  let bounds: RectData
}

struct WindowsResponse: Codable {
  let cursor: PointData
  let windows: [WindowInfoItem]
}

struct OcrBlock: Codable {
  let text: String
  let confidence: Float
  let box: RectData
}

struct BarcodeItem: Codable {
  let payload: String
  let symbology: String
  let box: RectData
}

struct OcrResponse: Codable {
  let text: String
  let blocks: [OcrBlock]
  let barcodes: [BarcodeItem]
}

struct PermissionResponse: Codable {
  let screenRecording: Bool
}

struct RecordEvent: Codable {
  let event: String
  let filePath: String?
  let durationSec: Double?
  let width: Int?
  let height: Int?
  let sizeBytes: Int64?
  let message: String?
}

struct GifResponse: Codable {
  let filePath: String
  let sizeBytes: Int64
  let frames: Int
}

struct ThumbResponse: Codable {
  let ok: Bool
  let filePath: String
}

struct ClipboardReadResponse: Codable {
  let kind: String // "image" | "text" | "empty"
  let imageDataUrl: String?
  let width: Int?
  let height: Int?
  let text: String?
}

struct SystemThemeResponse: Codable {
  let theme: String // "dark" | "light"
}

func emitJSON<T: Encodable>(_ value: T) {
  let encoder = JSONEncoder()
  if let data = try? encoder.encode(value), let str = String(data: data, encoding: .utf8) {
    print(str)
    fflush(stdout)
  } else {
    fputs("Failed to encode JSON\n", stderr)
    exit(1)
  }
}

func argValue(_ args: [String], _ flag: String) -> String? {
  guard let idx = args.firstIndex(of: flag), idx + 1 < args.count else { return nil }
  return args[idx + 1]
}

func handleWindows(args: [String]) {
  var excludePid: Int? = nil
  if let pidStr = argValue(args, "--exclude-pid") {
    excludePid = Int(pidStr)
  }

  let cursorLoc = CGEvent(source: nil)?.location ?? .zero
  let cursor = PointData(x: Double(cursorLoc.x), y: Double(cursorLoc.y))

  let options: CGWindowListOption = [.optionOnScreenOnly, .excludeDesktopElements]
  guard let infoList = CGWindowListCopyWindowInfo(options, kCGNullWindowID) as? [[String: Any]] else {
    emitJSON(WindowsResponse(cursor: cursor, windows: []))
    return
  }

  let ignoredBundleIds: Set<String> = [
    "com.apple.dock",
    "com.apple.controlcenter",
    "com.apple.notificationcenterui",
    "com.apple.systemuiserver",
    "com.apple.Spotlight",
    "com.apple.WindowManager",
    "com.apple.wallpaper.agent",
    "com.apple.loginwindow",
  ]

  var bundleIdCache: [Int: String] = [:]
  var result: [WindowInfoItem] = []

  for info in infoList {
    let layer = info[kCGWindowLayer as String] as? Int ?? 0
    if layer < 0 || layer >= 20 { continue }

    let alpha = info[kCGWindowAlpha as String] as? Double ?? 1.0
    if alpha <= 0.01 { continue }

    let pid = info[kCGWindowOwnerPID as String] as? Int ?? 0
    if let exPid = excludePid, pid == exPid { continue }

    let owner = info[kCGWindowOwnerName as String] as? String ?? ""
    if owner == "Window Server" { continue }

    let bundleId: String
    if let cached = bundleIdCache[pid] {
      bundleId = cached
    } else {
      let bid = NSRunningApplication(processIdentifier: pid_t(pid))?.bundleIdentifier ?? ""
      bundleIdCache[pid] = bid
      bundleId = bid
    }
    if ignoredBundleIds.contains(bundleId) { continue }

    guard let boundsDict = info[kCGWindowBounds as String] as? [String: Any] else { continue }
    let x = boundsDict["X"] as? Double ?? 0
    let y = boundsDict["Y"] as? Double ?? 0
    let w = boundsDict["Width"] as? Double ?? 0
    let h = boundsDict["Height"] as? Double ?? 0

    if w < 24 || h < 24 { continue }

    let title = info[kCGWindowName as String] as? String ?? ""
    let id = info[kCGWindowNumber as String] as? Int ?? 0

    result.append(
      WindowInfoItem(
        id: id,
        owner: owner,
        title: title,
        pid: pid,
        layer: layer,
        bounds: RectData(x: x, y: y, width: w, height: h)
      )
    )
  }

  emitJSON(WindowsResponse(cursor: cursor, windows: result))
}

private struct OcrCandidate {
  let text: String
  let confidence: Float
  let x: Double
  let y: Double
  let width: Double
  let height: Double
  let touchesCutEdge: Bool
  let passPriority: Int

  var midY: Double { y + height * 0.5 }
  var maxX: Double { x + width }
  var maxY: Double { y + height }
}

private let sharedCIContext = CIContext(options: [.useSoftwareRenderer: false])

private func loadExactCGImage(path: String) -> CGImage? {
  let url = URL(fileURLWithPath: path) as CFURL
  if let src = CGImageSourceCreateWithURL(url, nil),
     let cg = CGImageSourceCreateImageAtIndex(src, 0, nil) {
    return cg
  }
  if let img = NSImage(contentsOfFile: path),
     let cg = img.cgImage(forProposedRect: nil, context: nil, hints: nil) {
    return cg
  }
  return nil
}

private func sampleBorderColor(_ cg: CGImage) -> (CGFloat, CGFloat, CGFloat) {
  let cs = CGColorSpaceCreateDeviceRGB()
  var px = [UInt8](repeating: 255, count: 4 * 4 * 4)
  if let ctx = CGContext(
    data: &px, width: 4, height: 4, bitsPerComponent: 8, bytesPerRow: 16,
    space: cs, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
  ) {
    ctx.draw(cg, in: CGRect(x: 0, y: 0, width: 4, height: 4))
    let corners = [0, 3, 12, 15]
    var r = 0.0, g = 0.0, b = 0.0
    for c in corners {
      r += Double(px[c * 4]) / 255.0
      g += Double(px[c * 4 + 1]) / 255.0
      b += Double(px[c * 4 + 2]) / 255.0
    }
    return (CGFloat(r / 4.0), CGFloat(g / 4.0), CGFloat(b / 4.0))
  }
  return (1, 1, 1)
}

private func padAndScaleImage(
  _ cg: CGImage,
  scale: CGFloat,
  padPx: Int
) -> (CGImage, Double, Double, Double, Double)? {
  let sw = max(1, Int(round(CGFloat(cg.width) * scale)))
  let sh = max(1, Int(round(CGFloat(cg.height) * scale)))
  let outW = sw + padPx * 2
  let outH = sh + padPx * 2
  let cs = CGColorSpaceCreateDeviceRGB()
  guard let ctx = CGContext(
    data: nil, width: outW, height: outH, bitsPerComponent: 8, bytesPerRow: 0,
    space: cs, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
  ) else {
    return nil
  }
  let (r, g, b) = sampleBorderColor(cg)
  ctx.setFillColor(red: r, green: g, blue: b, alpha: 1.0)
  ctx.fill(CGRect(x: 0, y: 0, width: outW, height: outH))
  ctx.interpolationQuality = .high
  ctx.draw(cg, in: CGRect(x: padPx, y: padPx, width: sw, height: sh))
  guard let outImg = ctx.makeImage() else { return nil }
  return (
    outImg,
    Double(padPx) / Double(outW),
    Double(padPx) / Double(outH),
    Double(sw) / Double(outW),
    Double(sh) / Double(outH)
  )
}

private func makeContrastRescueImage(_ cg: CGImage) -> CGImage? {
  var ci = CIImage(cgImage: cg)
  let (r, g, b) = sampleBorderColor(cg)
  let lum = 0.299 * r + 0.587 * g + 0.114 * b

  if let colorCtrl = CIFilter(name: "CIColorControls") {
    colorCtrl.setValue(ci, forKey: kCIInputImageKey)
    colorCtrl.setValue(1.55, forKey: kCIInputContrastKey)
    colorCtrl.setValue(0.0, forKey: kCIInputSaturationKey)
    colorCtrl.setValue(lum < 0.45 ? 0.06 : -0.02, forKey: kCIInputBrightnessKey)
    if let out = colorCtrl.outputImage { ci = out }
  }
  // Invert dark-themed regions to black-on-white so Vision picks up faint dark-mode captions/comments
  if lum < 0.42, let inv = CIFilter(name: "CIColorInvert") {
    inv.setValue(ci, forKey: kCIInputImageKey)
    if let out = inv.outputImage { ci = out }
  }
  if let sharp = CIFilter(name: "CIUnsharpMask") {
    sharp.setValue(ci, forKey: kCIInputImageKey)
    sharp.setValue(1.1, forKey: kCIInputRadiusKey)
    sharp.setValue(0.65, forKey: kCIInputIntensityKey)
    if let out = sharp.outputImage { ci = out }
  }
  return sharedCIContext.createCGImage(ci, from: ci.extent)
}

private func runVisionTile(
  _ tileCG: CGImage,
  tileNorm: RectData,
  cutTop: Bool,
  cutBottom: Bool,
  cutLeft: Bool,
  cutRight: Bool,
  scale: CGFloat,
  padPx: Int,
  enhanced: Bool,
  priority: Int
) -> [OcrCandidate] {
  guard let (padded, ox, oy, sx, sy) = padAndScaleImage(tileCG, scale: scale, padPx: padPx) else {
    return []
  }
  let targetCG = enhanced ? (makeContrastRescueImage(padded) ?? padded) : padded

  let req = VNRecognizeTextRequest()
  req.recognitionLevel = .accurate
  req.usesLanguageCorrection = true
  req.minimumTextHeight = 0.0
  if #available(macOS 13.0, *) {
    req.automaticallyDetectsLanguage = true
  }
  req.recognitionLanguages = ["zh-Hans", "zh-Hant", "en-US", "ja-JP", "ko-KR"]

  let handler = VNImageRequestHandler(cgImage: targetCG, options: [:])
  do {
    try handler.perform([req])
  } catch {
    return []
  }

  var out: [OcrCandidate] = []
  for obs in req.results ?? [] {
    guard let top = obs.topCandidates(1).first else { continue }
    let trimmed = top.string.trimmingCharacters(in: .whitespacesAndNewlines)
    if trimmed.isEmpty { continue }

    let bb = obs.boundingBox
    let px = Double(bb.origin.x)
    let py = Double(1.0 - bb.origin.y - bb.size.height)
    let pw = Double(bb.size.width)
    let ph = Double(bb.size.height)

    // Map padded normalized coordinates back into unpadded tile [0, 1]
    let tx = (px - ox) / sx
    let ty = (py - oy) / sy
    let tw = pw / sx
    let th = ph / sy

    if tx + tw <= 0.002 || ty + th <= 0.002 || tx >= 0.998 || ty >= 0.998 { continue }

    let clampedX = max(0.0, min(1.0, tx))
    let clampedY = max(0.0, min(1.0, ty))
    let clampedMaxX = max(clampedX, min(1.0, tx + tw))
    let clampedMaxY = max(clampedY, min(1.0, ty + th))
    let finalW = clampedMaxX - clampedX
    let finalH = clampedMaxY - clampedY
    if finalW <= 0.0004 || finalH <= 0.0004 { continue }

    let edgeTol = 0.015
    let touchesCut =
      (cutTop && clampedY < edgeTol) ||
      (cutBottom && clampedMaxY > 1.0 - edgeTol) ||
      (cutLeft && clampedX < edgeTol) ||
      (cutRight && clampedMaxX > 1.0 - edgeTol)

    out.append(
      OcrCandidate(
        text: trimmed,
        confidence: top.confidence,
        x: tileNorm.x + clampedX * tileNorm.width,
        y: tileNorm.y + clampedY * tileNorm.height,
        width: finalW * tileNorm.width,
        height: finalH * tileNorm.height,
        touchesCutEdge: touchesCut,
        passPriority: priority
      )
    )
  }
  return out
}

private func normalizeForDedup(_ s: String) -> String {
  return s.filter { !$0.isWhitespace }.lowercased()
}

private func isDuplicateCandidate(_ a: OcrCandidate, _ b: OcrCandidate) -> Bool {
  let ix1 = max(a.x, b.x)
  let iy1 = max(a.y, b.y)
  let ix2 = min(a.maxX, b.maxX)
  let iy2 = min(a.maxY, b.maxY)
  let iw = max(0.0, ix2 - ix1)
  let ih = max(0.0, iy2 - iy1)

  let minH = max(min(a.height, b.height), 1e-6)
  let minW = max(min(a.width, b.width), 1e-6)
  let yOverlap = ih / minH
  let xOverlap = iw / minW
  let sameRow = yOverlap >= 0.35 || abs(a.midY - b.midY) <= minH * 0.45

  if !sameRow || iw <= 0 { return false }
  if xOverlap >= 0.40 { return true }

  if xOverlap >= 0.15 {
    let na = normalizeForDedup(a.text)
    let nb = normalizeForDedup(b.text)
    if !na.isEmpty && !nb.isEmpty && (na.contains(nb) || nb.contains(na)) {
      return true
    }
  }
  return false
}

private func isCjkChar(_ ch: Character?) -> Bool {
  guard let scalar = ch?.unicodeScalars.first?.value else { return false }
  return (0x4E00...0x9FFF).contains(scalar)
    || (0x3400...0x4DBF).contains(scalar)
    || (0x3000...0x303F).contains(scalar)
    || (0xFF00...0xFFEF).contains(scalar)
}

private func joinRowBlocks(_ row: [OcrCandidate]) -> String {
  guard var result = row.first?.text else { return "" }
  for i in 1..<row.count {
    let prev = row[i - 1]
    let cur = row[i]
    let gap = cur.x - prev.maxX
    let approxCharW = prev.width / Double(max(1, prev.text.count))
    if gap < approxCharW * 0.55 && (isCjkChar(prev.text.last) || isCjkChar(cur.text.first)) {
      result += cur.text
    } else {
      result += " " + cur.text
    }
  }
  return result
}

func handleOcr(args: [String]) {
  guard let imagePath = args.first else {
    fputs("Usage: snapaura-helper ocr <imagePath>\n", stderr)
    exit(1)
  }

  guard let cgImage = loadExactCGImage(path: imagePath) else {
    fputs("Failed to load image at \(imagePath)\n", stderr)
    exit(1)
  }

  let imgW = cgImage.width
  let imgH = cgImage.height

  struct TileSpec {
    let rectPx: CGRect
    let norm: RectData
    let cutTop: Bool
    let cutBottom: Bool
    let cutLeft: Bool
    let cutRight: Bool
  }

  // Split tall or very large screenshots into overlapping horizontal strips so Apple Vision
  // never downscales small UI text below readability or clips tall scrolling images.
  let needYTiling = imgH > 1350 || (imgH > 900 && Double(imgH) / Double(max(1, imgW)) > 2.2)
  let needXTiling = imgW > 3200

  var tiles: [TileSpec] = []
  if !needYTiling && !needXTiling {
    tiles.append(
      TileSpec(
        rectPx: CGRect(x: 0, y: 0, width: imgW, height: imgH),
        norm: RectData(x: 0, y: 0, width: 1, height: 1),
        cutTop: false, cutBottom: false, cutLeft: false, cutRight: false
      )
    )
  } else {
    // Cap total tiles cleanly for ultra-long images while maintaining generous overlap
    let targetTileH = needYTiling ? max(900, Int(ceil(Double(imgH) / 10.0)) + 220) : imgH
    let overlapY = needYTiling ? 220 : 0
    let targetTileW = needXTiling ? max(1800, Int(ceil(Double(imgW) / 3.0)) + 260) : imgW
    let overlapX = needXTiling ? 260 : 0

    var yStarts: [Int] = [0]
    if needYTiling {
      var y = 0
      while y + targetTileH < imgH {
        y += max(200, targetTileH - overlapY)
        if y + targetTileH >= imgH {
          yStarts.append(max(0, imgH - targetTileH))
          break
        }
        yStarts.append(y)
      }
    }

    var xStarts: [Int] = [0]
    if needXTiling {
      var x = 0
      while x + targetTileW < imgW {
        x += max(400, targetTileW - overlapX)
        if x + targetTileW >= imgW {
          xStarts.append(max(0, imgW - targetTileW))
          break
        }
        xStarts.append(x)
      }
    }

    for ys in yStarts {
      let th = min(targetTileH, imgH - ys)
      for xs in xStarts {
        let tw = min(targetTileW, imgW - xs)
        tiles.append(
          TileSpec(
            rectPx: CGRect(x: xs, y: ys, width: tw, height: th),
            norm: RectData(
              x: Double(xs) / Double(imgW),
              y: Double(ys) / Double(imgH),
              width: Double(tw) / Double(imgW),
              height: Double(th) / Double(imgH)
            ),
            cutTop: ys > 0,
            cutBottom: ys + th < imgH,
            cutLeft: xs > 0,
            cutRight: xs + tw < imgW
          )
        )
      }
    }
  }

  let lock = NSLock()
  var allCandidates: [OcrCandidate] = []
  var barcodes: [BarcodeItem] = []

  // Run tiles + barcode detection concurrently for speed & near-100% recall
  DispatchQueue.concurrentPerform(iterations: tiles.count + 1) { idx in
    if idx == tiles.count {
      let barcodeRequest = VNDetectBarcodesRequest()
      let bHandler = VNImageRequestHandler(cgImage: cgImage, options: [:])
      if (try? bHandler.perform([barcodeRequest])) != nil,
         let barcodeObs = barcodeRequest.results {
        var found: [BarcodeItem] = []
        for obs in barcodeObs {
          guard let payload = obs.payloadStringValue, !payload.isEmpty else { continue }
          let bb = obs.boundingBox
          found.append(
            BarcodeItem(
              payload: payload,
              symbology: obs.symbology.rawValue.replacingOccurrences(of: "VNBarcodeSymbology", with: ""),
              box: RectData(
                x: Double(bb.origin.x),
                y: Double(1.0 - bb.origin.y - bb.size.height),
                width: Double(bb.size.width),
                height: Double(bb.size.height)
              )
            )
          )
        }
        lock.lock()
        barcodes = found
        lock.unlock()
      }
      return
    }

    let t = tiles[idx]
    let subCG: CGImage
    if tiles.count == 1 {
      subCG = cgImage
    } else if let cropped = cgImage.cropping(to: t.rectPx) {
      subCG = cropped
    } else {
      return
    }

    let maxDim = max(subCG.width, subCG.height)
    let minDim = min(subCG.width, subCG.height)
    let scale: CGFloat
    if maxDim <= 1100 {
      scale = 2.0
    } else if maxDim <= 1550 || (minDim <= 420 && maxDim <= 2200) {
      scale = 1.5
    } else {
      scale = 1.0
    }
    let pad = 20

    // Pass 1: Clean padded & optimally scaled tile (highest fidelity)
    let primary = runVisionTile(
      subCG,
      tileNorm: t.norm,
      cutTop: t.cutTop, cutBottom: t.cutBottom, cutLeft: t.cutLeft, cutRight: t.cutRight,
      scale: scale,
      padPx: pad,
      enhanced: false,
      priority: 2
    )

    // Pass 2: Contrast-boosted + dark-inverted rescue pass (recovers faint dark-mode & muted UI text)
    let rescue = runVisionTile(
      subCG,
      tileNorm: t.norm,
      cutTop: t.cutTop, cutBottom: t.cutBottom, cutLeft: t.cutLeft, cutRight: t.cutRight,
      scale: scale,
      padPx: pad,
      enhanced: true,
      priority: 1
    )

    lock.lock()
    allCandidates.append(contentsOf: primary)
    allCandidates.append(contentsOf: rescue)
    lock.unlock()
  }

  // Deduplicate overlapping tile seams & rescue passes, preferring intact primary detections
  let prioritized = allCandidates.sorted { a, b in
    if a.touchesCutEdge != b.touchesCutEdge { return !a.touchesCutEdge }
    if a.passPriority != b.passPriority { return a.passPriority > b.passPriority }
    if a.text.count != b.text.count { return a.text.count > b.text.count }
    return a.confidence > b.confidence
  }

  var kept: [OcrCandidate] = []
  for cand in prioritized {
    if !kept.contains(where: { isDuplicateCandidate(cand, $0) }) {
      kept.append(cand)
    }
  }

  // Strict-weak-ordering clustering into reading-order lines
  let byY = kept.sorted { a, b in
    if a.midY != b.midY { return a.midY < b.midY }
    return a.x < b.x
  }

  var rows: [[OcrCandidate]] = []
  for blk in byY {
    var placed = false
    let searchStart = max(0, rows.count - 4)
    for rIdx in stride(from: rows.count - 1, through: searchStart, by: -1) {
      let row = rows[rIdx]
      let rowMinY = row.map { $0.y }.min() ?? 0
      let rowMaxY = row.map { $0.maxY }.max() ?? 0
      let rowAvgH = row.map { $0.height }.reduce(0, +) / Double(row.count)
      let rowMidY = row.map { $0.midY }.reduce(0, +) / Double(row.count)

      let overlapY = max(0.0, min(rowMaxY, blk.maxY) - max(rowMinY, blk.y))
      let minH = min(rowAvgH, blk.height)
      if overlapY >= minH * 0.42 || abs(blk.midY - rowMidY) <= minH * 0.45 {
        rows[rIdx].append(blk)
        placed = true
        break
      }
    }
    if !placed {
      rows.append([blk])
    }
  }

  rows.sort { r1, r2 in
    let m1 = r1.map { $0.midY }.reduce(0, +) / Double(r1.count)
    let m2 = r2.map { $0.midY }.reduce(0, +) / Double(r2.count)
    return m1 < m2
  }

  var orderedBlocks: [OcrBlock] = []
  var lines: [String] = []
  for var row in rows {
    row.sort { $0.x < $1.x }
    lines.append(joinRowBlocks(row))
    for item in row {
      orderedBlocks.append(
        OcrBlock(
          text: item.text,
          confidence: item.confidence,
          box: RectData(x: item.x, y: item.y, width: item.width, height: item.height)
        )
      )
    }
  }

  emitJSON(OcrResponse(text: lines.joined(separator: "\n"), blocks: orderedBlocks, barcodes: barcodes))
}

func handlePermission(args: [String]) {
  let shouldRequest = args.contains("--request")
  if shouldRequest {
    let granted = CGRequestScreenCaptureAccess()
    emitJSON(PermissionResponse(screenRecording: granted))
  } else {
    let granted = CGPreflightScreenCaptureAccess()
    emitJSON(PermissionResponse(screenRecording: granted))
  }
}

func handleCopyFile(args: [String]) {
  guard let filePath = args.first else {
    fputs("Usage: snapaura-helper copy-file <filePath>\n", stderr)
    exit(1)
  }
  let url = URL(fileURLWithPath: filePath)
  let pb = NSPasteboard.general
  pb.clearContents()
  let ok = pb.writeObjects([url as NSURL])
  emitJSON(["copied": ok])
}

func handleCopyImage(args: [String]) {
  guard let imagePath = args.first else {
    fputs("Usage: snapaura-helper copy-image <imagePath>\n", stderr)
    exit(1)
  }
  guard let img = NSImage(contentsOfFile: imagePath), let data = try? Data(contentsOf: URL(fileURLWithPath: imagePath)) else {
    fputs("Failed to read image at \(imagePath)\n", stderr)
    exit(1)
  }
  let pb = NSPasteboard.general
  pb.clearContents()
  pb.setData(data, forType: .png)
  if let tiff = img.tiffRepresentation {
    pb.setData(tiff, forType: .tiff)
  }
  emitJSON(["copied": true])
}

func handleReadClipboard() {
  let pb = NSPasteboard.general
  if let pngData = pb.data(forType: .png), let img = NSImage(data: pngData),
     let rep = img.representations.first {
    let b64 = pngData.base64EncodedString()
    emitJSON(ClipboardReadResponse(
      kind: "image",
      imageDataUrl: "data:image/png;base64,\(b64)",
      width: rep.pixelsWide > 0 ? rep.pixelsWide : Int(img.size.width),
      height: rep.pixelsHigh > 0 ? rep.pixelsHigh : Int(img.size.height),
      text: nil
    ))
    return
  }
  if let tiffData = pb.data(forType: .tiff),
     let bitmap = NSBitmapImageRep(data: tiffData),
     let pngData = bitmap.representation(using: .png, properties: [:]) {
    let b64 = pngData.base64EncodedString()
    emitJSON(ClipboardReadResponse(
      kind: "image",
      imageDataUrl: "data:image/png;base64,\(b64)",
      width: bitmap.pixelsWide,
      height: bitmap.pixelsHigh,
      text: nil
    ))
    return
  }
  if let str = pb.string(forType: .string), !str.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
    emitJSON(ClipboardReadResponse(kind: "text", imageDataUrl: nil, width: nil, height: nil, text: str))
    return
  }
  emitJSON(ClipboardReadResponse(kind: "empty", imageDataUrl: nil, width: nil, height: nil, text: nil))
}

func handleSystemTheme() {
  let style = UserDefaults.standard.string(forKey: "AppleInterfaceStyle")
  emitJSON(SystemThemeResponse(theme: style == "Dark" ? "dark" : "light"))
}

func handleVideoThumb(args: [String]) async {
  guard args.count >= 2 else {
    fputs("Usage: snapaura-helper video-thumb <inputMp4> <outputJpg> [--max-width 420]\n", stderr)
    exit(1)
  }
  let inputPath = args[0]
  let outputPath = args[1]
  let maxWidth = Double(argValue(args, "--max-width") ?? "420") ?? 420

  let asset = AVURLAsset(url: URL(fileURLWithPath: inputPath))
  let generator = AVAssetImageGenerator(asset: asset)
  generator.appliesPreferredTrackTransform = true
  generator.maximumSize = CGSize(width: maxWidth, height: maxWidth)

  do {
    let result = try await generator.image(at: .zero)
    let rep = NSBitmapImageRep(cgImage: result.image)
    guard let data = rep.representation(using: .jpeg, properties: [.compressionFactor: 0.82]) else {
      fputs("Failed to encode JPEG thumbnail\n", stderr)
      exit(1)
    }
    try data.write(to: URL(fileURLWithPath: outputPath))
    emitJSON(ThumbResponse(ok: true, filePath: outputPath))
  } catch {
    fputs("Thumbnail error: \(error.localizedDescription)\n", stderr)
    exit(1)
  }
}

func handleToGif(args: [String]) async {
  guard args.count >= 2 else {
    fputs("Usage: snapaura-helper to-gif <inputMp4> <outputGif> [--fps 12] [--max-width 900]\n", stderr)
    exit(1)
  }
  let inputPath = args[0]
  let outputPath = args[1]
  let fps = max(4.0, min(24.0, Double(argValue(args, "--fps") ?? "12") ?? 12.0))
  let maxWidth = max(240.0, min(1440.0, Double(argValue(args, "--max-width") ?? "900") ?? 900.0))

  let asset = AVURLAsset(url: URL(fileURLWithPath: inputPath))
  do {
    let duration = try await asset.load(.duration)
    let totalSec = max(0.2, CMTimeGetSeconds(duration))
    let totalFrames = max(1, min(360, Int(ceil(totalSec * fps))))
    let frameDelay = 1.0 / fps

    let generator = AVAssetImageGenerator(asset: asset)
    generator.appliesPreferredTrackTransform = true
    generator.requestedTimeToleranceBefore = CMTime(seconds: frameDelay * 0.45, preferredTimescale: 600)
    generator.requestedTimeToleranceAfter = CMTime(seconds: frameDelay * 0.45, preferredTimescale: 600)
    generator.maximumSize = CGSize(width: maxWidth, height: maxWidth)

    let outURL = URL(fileURLWithPath: outputPath)
    guard let dest = CGImageDestinationCreateWithURL(
      outURL as CFURL,
      UTType.gif.identifier as CFString,
      totalFrames,
      nil
    ) else {
      fputs("Failed to create GIF destination\n", stderr)
      exit(1)
    }

    let fileProps: [CFString: Any] = [
      kCGImagePropertyGIFDictionary: [
        kCGImagePropertyGIFLoopCount: 0,
      ]
    ]
    CGImageDestinationSetProperties(dest, fileProps as CFDictionary)

    let frameProps: [CFString: Any] = [
      kCGImagePropertyGIFDictionary: [
        kCGImagePropertyGIFDelayTime: frameDelay,
        kCGImagePropertyGIFUnclampedDelayTime: frameDelay,
      ]
    ]

    var writtenFrames = 0
    for i in 0..<totalFrames {
      let t = CMTime(seconds: Double(i) * frameDelay, preferredTimescale: 600)
      if let res = try? await generator.image(at: t) {
        CGImageDestinationAddImage(dest, res.image, frameProps as CFDictionary)
        writtenFrames += 1
      }
    }

    guard CGImageDestinationFinalize(dest) else {
      fputs("Failed to finalize GIF\n", stderr)
      exit(1)
    }

    let attrs = try? FileManager.default.attributesOfItem(atPath: outputPath)
    let sizeBytes = (attrs?[.size] as? NSNumber)?.int64Value ?? 0
    emitJSON(GifResponse(filePath: outputPath, sizeBytes: sizeBytes, frames: writtenFrames))
  } catch {
    fputs("GIF conversion error: \(error.localizedDescription)\n", stderr)
    exit(1)
  }
}

// MARK: - Ultra-Lightweight Hardware ScreenCaptureKit Recorder

final class ScreenRecorderWriter: NSObject, SCStreamOutput, SCStreamDelegate, @unchecked Sendable {
  private let writer: AVAssetWriter
  private let videoInput: AVAssetWriterInput
  private let audioInput: AVAssetWriterInput?
  private let queue = DispatchQueue(label: "com.snapaura.recorder.writer")

  private var sessionStarted = false
  private var firstVideoPTS: CMTime = .invalid
  private var lastVideoPTS: CMTime = .invalid
  private var isPaused = false
  private var pauseStartPTS: CMTime = .invalid
  private var totalPausedOffset: CMTime = .zero
  private var stopped = false

  let outputPath: String
  let width: Int
  let height: Int

  init(outputPath: String, width: Int, height: Int, fps: Int, captureAudio: Bool) throws {
    self.outputPath = outputPath
    self.width = width
    self.height = height

    let outURL = URL(fileURLWithPath: outputPath)
    try? FileManager.default.removeItem(at: outURL)

    self.writer = try AVAssetWriter(outputURL: outURL, fileType: .mp4)

    // Compute balanced hardware H.264 bitrate (crisp text + tiny file size)
    let pixelsPerSec = Double(width * height) * Double(fps)
    let rawBitrate = Int(pixelsPerSec * 0.14)
    let bitrate = max(1_500_000, min(14_000_000, rawBitrate))

    let videoSettings: [String: Any] = [
      AVVideoCodecKey: AVVideoCodecType.h264,
      AVVideoWidthKey: width,
      AVVideoHeightKey: height,
      AVVideoCompressionPropertiesKey: [
        AVVideoAverageBitRateKey: bitrate,
        AVVideoProfileLevelKey: AVVideoProfileLevelH264HighAutoLevel,
        AVVideoMaxKeyFrameIntervalKey: max(30, fps * 2),
        AVVideoAllowFrameReorderingKey: false,
      ],
    ]

    let vInput = AVAssetWriterInput(mediaType: .video, outputSettings: videoSettings)
    vInput.expectsMediaDataInRealTime = true
    guard writer.canAdd(vInput) else {
      throw NSError(domain: "SnapAuraRecorder", code: 1, userInfo: [NSLocalizedDescriptionKey: "Cannot add video input"])
    }
    writer.add(vInput)
    self.videoInput = vInput

    if captureAudio {
      let audioSettings: [String: Any] = [
        AVFormatIDKey: kAudioFormatMPEG4AAC,
        AVSampleRateKey: 48_000,
        AVNumberOfChannelsKey: 2,
        AVEncoderBitRateKey: 128_000,
      ]
      let aInput = AVAssetWriterInput(mediaType: .audio, outputSettings: audioSettings)
      aInput.expectsMediaDataInRealTime = true
      if writer.canAdd(aInput) {
        writer.add(aInput)
        self.audioInput = aInput
      } else {
        self.audioInput = nil
      }
    } else {
      self.audioInput = nil
    }

    super.init()
    guard writer.startWriting() else {
      throw writer.error ?? NSError(domain: "SnapAuraRecorder", code: 2, userInfo: [NSLocalizedDescriptionKey: "Failed to start AVAssetWriter"])
    }
  }

  func setPaused(_ paused: Bool) {
    queue.sync {
      if self.isPaused == paused { return }
      self.isPaused = paused
      if paused {
        self.pauseStartPTS = .invalid
      }
    }
  }

  private func shiftTiming(of sampleBuffer: CMSampleBuffer, by offset: CMTime) -> CMSampleBuffer? {
    if offset == .zero { return sampleBuffer }
    var count: CMItemCount = 0
    CMSampleBufferGetSampleTimingInfoArray(sampleBuffer, entryCount: 0, arrayToFill: nil, entriesNeededOut: &count)
    guard count > 0 else { return sampleBuffer }
    var timings = Array(repeating: CMSampleTimingInfo(), count: count)
    CMSampleBufferGetSampleTimingInfoArray(sampleBuffer, entryCount: count, arrayToFill: &timings, entriesNeededOut: &count)
    for i in 0..<timings.count {
      if timings[i].presentationTimeStamp.isValid {
        timings[i].presentationTimeStamp = CMTimeSubtract(timings[i].presentationTimeStamp, offset)
      }
      if timings[i].decodeTimeStamp.isValid {
        timings[i].decodeTimeStamp = CMTimeSubtract(timings[i].decodeTimeStamp, offset)
      }
    }
    var adjusted: CMSampleBuffer?
    CMSampleBufferCreateCopyWithNewTiming(
      allocator: kCFAllocatorDefault,
      sampleBuffer: sampleBuffer,
      sampleTimingEntryCount: timings.count,
      sampleTimingArray: &timings,
      sampleBufferOut: &adjusted
    )
    return adjusted
  }

  func stream(_ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer, of type: SCStreamOutputType) {
    guard CMSampleBufferIsValid(sampleBuffer), CMSampleBufferDataIsReady(sampleBuffer) else { return }

    // For video frames, ensure frame status is complete (ignore idle/blank SCK frames)
    if type == .screen {
      if let attachments = CMSampleBufferGetSampleAttachmentsArray(sampleBuffer, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]],
         let statusRaw = attachments.first?[.status] as? Int,
         let status = SCFrameStatus(rawValue: statusRaw),
         status != .complete {
        return
      }
    }

    let pts = CMSampleBufferGetPresentationTimeStamp(sampleBuffer)
    guard pts.isValid else { return }

    queue.async {
      if self.stopped || self.writer.status != .writing { return }

      if self.isPaused {
        if !self.pauseStartPTS.isValid {
          self.pauseStartPTS = pts
        }
        return
      }

      if self.pauseStartPTS.isValid {
        let delta = CMTimeSubtract(pts, self.pauseStartPTS)
        if CMTimeCompare(delta, .zero) > 0 {
          self.totalPausedOffset = CMTimeAdd(self.totalPausedOffset, delta)
        }
        self.pauseStartPTS = .invalid
      }

      guard let adjusted = self.shiftTiming(of: sampleBuffer, by: self.totalPausedOffset) else { return }
      let adjPTS = CMSampleBufferGetPresentationTimeStamp(adjusted)

      if type == .screen {
        if !self.sessionStarted {
          self.writer.startSession(atSourceTime: adjPTS)
          self.sessionStarted = true
          self.firstVideoPTS = adjPTS
        }
        if self.videoInput.isReadyForMoreMediaData {
          self.videoInput.append(adjusted)
          self.lastVideoPTS = adjPTS
        }
      } else if self.sessionStarted, let aInput = self.audioInput, aInput.isReadyForMoreMediaData {
        aInput.append(adjusted)
      }
    }
  }

  func stream(_ stream: SCStream, didStopWithError error: any Error) {
    emitJSON(RecordEvent(event: "error", filePath: nil, durationSec: nil, width: nil, height: nil, sizeBytes: nil, message: error.localizedDescription))
  }

  func finish() async -> (durationSec: Double, sizeBytes: Int64) {
    let durationSec: Double = queue.sync {
      self.stopped = true
      if self.sessionStarted && self.firstVideoPTS.isValid && self.lastVideoPTS.isValid {
        return max(0.1, CMTimeGetSeconds(CMTimeSubtract(self.lastVideoPTS, self.firstVideoPTS)))
      }
      return 0.0
    }

    videoInput.markAsFinished()
    audioInput?.markAsFinished()

    await withCheckedContinuation { cont in
      writer.finishWriting {
        cont.resume()
      }
    }

    let attrs = try? FileManager.default.attributesOfItem(atPath: outputPath)
    let sizeBytes = (attrs?[.size] as? NSNumber)?.int64Value ?? 0
    return (durationSec, sizeBytes)
  }
}

func handleRecord(args: [String]) async {
  guard let outPath = argValue(args, "--out") else {
    fputs("Usage: snapaura-helper record --x <x> --y <y> --w <w> --h <h> --out <mp4Path> [...]\n", stderr)
    exit(1)
  }

  let rx = Double(argValue(args, "--x") ?? "0") ?? 0
  let ry = Double(argValue(args, "--y") ?? "0") ?? 0
  let rw = max(16.0, Double(argValue(args, "--w") ?? "640") ?? 640)
  let rh = max(16.0, Double(argValue(args, "--h") ?? "480") ?? 480)
  let displayIdNum = UInt32(argValue(args, "--display") ?? "0") ?? 0
  let fps = max(10, min(60, Int(argValue(args, "--fps") ?? "30") ?? 30))
  let scale = max(1.0, min(2.0, Double(argValue(args, "--scale") ?? "2") ?? 2.0))
  let audioMode = argValue(args, "--audio") ?? "none" // none | system | mic
  let showCursor = (argValue(args, "--cursor") ?? "1") != "0"
  let excludePid = Int(argValue(args, "--exclude-pid") ?? "0") ?? 0

  // Cap max output long edge at 2560px to keep hardware encoding cool & file sizes compact
  var outW = rw * scale
  var outH = rh * scale
  let maxEdge = 2560.0
  if max(outW, outH) > maxEdge {
    let ratio = maxEdge / max(outW, outH)
    outW *= ratio
    outH *= ratio
  }
  let evenW = max(16, (Int(outW.rounded()) / 2) * 2)
  let evenH = max(16, (Int(outH.rounded()) / 2) * 2)

  do {
    let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
    guard let targetDisplay = (displayIdNum != 0
      ? content.displays.first(where: { $0.displayID == CGDirectDisplayID(displayIdNum) })
      : nil) ?? content.displays.first
    else {
      emitJSON(RecordEvent(event: "error", filePath: nil, durationSec: nil, width: nil, height: nil, sizeBytes: nil, message: "No display available"))
      exit(1)
    }

    // Exclude SnapAura itself so our recording frame & HUD pill never show up in the video!
    let excludedApps = excludePid > 0
      ? content.applications.filter { $0.processID == pid_t(excludePid) }
      : []

    let filter = SCContentFilter(
      display: targetDisplay,
      excludingApplications: excludedApps,
      exceptingWindows: []
    )

    let config = SCStreamConfiguration()
    config.sourceRect = CGRect(x: rx, y: ry, width: rw, height: rh)
    config.width = evenW
    config.height = evenH
    config.minimumFrameInterval = CMTime(value: 1, timescale: CMTimeScale(fps))
    config.pixelFormat = kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange
    config.queueDepth = 5
    config.showsCursor = showCursor
    config.scalesToFit = true

    var wantAudio = false
    if audioMode == "system" {
      config.capturesAudio = true
      config.excludesCurrentProcessAudio = true
      config.sampleRate = 48_000
      config.channelCount = 2
      wantAudio = true
    } else if audioMode == "mic" {
      if #available(macOS 15.0, *) {
        config.captureMicrophone = true
        wantAudio = true
      }
    }

    let recorder = try ScreenRecorderWriter(
      outputPath: outPath,
      width: evenW,
      height: evenH,
      fps: fps,
      captureAudio: wantAudio
    )

    let stream = SCStream(filter: filter, configuration: config, delegate: recorder)
    let sampleQueue = DispatchQueue(label: "com.snapaura.recorder.samples", qos: .userInteractive)
    try stream.addStreamOutput(recorder, type: .screen, sampleHandlerQueue: sampleQueue)
    if audioMode == "system" {
      try stream.addStreamOutput(recorder, type: .audio, sampleHandlerQueue: sampleQueue)
    } else if audioMode == "mic" {
      if #available(macOS 15.0, *) {
        try stream.addStreamOutput(recorder, type: .microphone, sampleHandlerQueue: sampleQueue)
      }
    }

    try await stream.startCapture()
    emitJSON(RecordEvent(event: "started", filePath: outPath, durationSec: nil, width: evenW, height: evenH, sizeBytes: nil, message: nil))

    // Wait for newline control commands on stdin ("pause", "resume", "stop") or EOF
    await withCheckedContinuation { (cont: CheckedContinuation<Void, Never>) in
      DispatchQueue.global(qos: .utility).async {
        while let line = readLine() {
          let cmd = line.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
          if cmd == "pause" {
            recorder.setPaused(true)
            emitJSON(RecordEvent(event: "paused", filePath: nil, durationSec: nil, width: nil, height: nil, sizeBytes: nil, message: nil))
          } else if cmd == "resume" {
            recorder.setPaused(false)
            emitJSON(RecordEvent(event: "resumed", filePath: nil, durationSec: nil, width: nil, height: nil, sizeBytes: nil, message: nil))
          } else if cmd == "stop" {
            break
          }
        }
        cont.resume()
      }
    }

    try? await stream.stopCapture()
    let summary = await recorder.finish()
    emitJSON(
      RecordEvent(
        event: "stopped",
        filePath: outPath,
        durationSec: summary.durationSec,
        width: evenW,
        height: evenH,
        sizeBytes: summary.sizeBytes,
        message: nil
      )
    )
  } catch {
    emitJSON(RecordEvent(event: "error", filePath: nil, durationSec: nil, width: nil, height: nil, sizeBytes: nil, message: error.localizedDescription))
    exit(1)
  }
}

@main
struct SnapAuraHelper {
  static func main() async {
    let args = Array(CommandLine.arguments.dropFirst())
    guard let cmd = args.first else {
      fputs("Usage: snapaura-helper <windows|ocr|permission|record|to-gif|video-thumb|copy-file> [args...]\n", stderr)
      exit(1)
    }
    let rest = Array(args.dropFirst())
    switch cmd {
    case "windows":
      handleWindows(args: rest)
    case "ocr":
      handleOcr(args: rest)
    case "permission":
      handlePermission(args: rest)
    case "copy-file":
      handleCopyFile(args: rest)
    case "copy-image":
      handleCopyImage(args: rest)
    case "read-clipboard":
      handleReadClipboard()
    case "system-theme":
      handleSystemTheme()
    case "video-thumb":
      await handleVideoThumb(args: rest)
    case "to-gif":
      await handleToGif(args: rest)
    case "record":
      await handleRecord(args: rest)
    default:
      fputs("Unknown command: \(cmd)\n", stderr)
      exit(1)
    }
  }
}
