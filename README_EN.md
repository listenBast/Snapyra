<div align="center">

<img src="./assets/brand/snapyra-icon.svg" width="88" height="88" alt="Snapyra Logo" />

# Snapyra

**Ultra-light, open-source, 100% offline-first cross-platform screenshot, hardware screen recording, scrolling capture, screen pinning, and OCR utility.**

[English](./README_EN.md) · [简体中文](./README.md) · [Privacy & Troubleshooting](./docs/PRIVACY_AND_TROUBLESHOOTING_EN.md) · [Download Releases](https://github.com/listenBast/Snapyra/releases)

</div>

> **Rebrand Notice**: Formerly known as `SnapAura`, the project was renamed to **Snapyra** starting with `v1.2.0` to avoid name collisions. Existing settings and history from `SnapAura` are migrated automatically on first launch.

Built with **Tauri v2 + Rust + Preact + TypeScript**, paired with native **AppKit / CoreAnimation / ScreenCaptureKit / Apple Vision** on macOS and pure native **Win32 GDI / DWM / Clipboard APIs** on Windows (zero console window flashes).

### Workflow Demo

![Snapyra Workflow Demo](./docs/demo.gif)

### Light & Dark Mode Preview

![Snapyra Preview](./docs/preview.png)

---

## Downloads & Platform Support

Grab the installer for your platform from [GitHub Releases](https://github.com/listenBast/Snapyra/releases):

| Platform | Architecture | Installer | Requirements |
| :--- | :--- | :--- | :--- |
| **macOS** | Apple Silicon (M1 / M2 / M3 / M4) | `Snapyra-<ver>-arm64.dmg` | macOS 13.0+ |
| **macOS** | Intel (x86_64) | `Snapyra-<ver>-x64.dmg` | macOS 13.0+ |
| **Windows** | x64 (64-bit) | `Snapyra_<ver>_x64-setup.exe` | Windows 10 / 11 (WebView2; preinstalled on Win11) |

### Code Signing, Notarization & SmartScreen Notice

> [!IMPORTANT]
> **Snapyra is a free MIT open-source project and does not currently carry a paid Apple Developer Notarization certificate or Windows EV signing certificate.** OS security gates (Gatekeeper / SmartScreen) will warn on first launch. You can inspect the source or build locally, or unblock a release build as follows:

- **macOS ("Unidentified Developer" or "App is damaged")**
  1. Drag `Snapyra.app` into `/Applications`.
  2. Clear the quarantine flag in Terminal:
     ```bash
     xattr -cr /Applications/Snapyra.app
     ```
  3. If screenshots show only your wallpaper or a gray screen after granting Screen Recording permission, see [Troubleshooting](./docs/PRIVACY_AND_TROUBLESHOOTING_EN.md#mac-gray-screen).
- **Windows (Microsoft Defender SmartScreen)**
  1. Click **More info** → **Run anyway**.
  2. On stripped Windows 10 installs missing WebView2, install the official [Microsoft Edge WebView2 Evergreen Runtime](https://developer.microsoft.com/microsoft-edge/webview2/).

---

## Key Features

- **Instant Freeze Capture & Smart Window Snapping**: `F1` / `⌘⇧A` (`Ctrl+Shift+A` on Windows) freezes the screen with zero white-flash reveal and GPU-composited zero-4K-redraw overlays, automatic window boundary detection (native macOS window list / native Win32 `EnumWindows` + `DwmGetWindowAttribute` + per-monitor DPI scaling), Retina 2x export, 10x pixel loupe, and `HEX / RGB / HSL` color picker (`C` to copy, `Shift` to cycle).
- **Vector Annotations**: Re-editable selection, rectangle, ellipse, tapered arrow, line, freehand pen, highlighter, pixelate / Gaussian blur mosaic, spotlight dim, step counters, frameless text (scroll to resize), persistent tool styles, and full undo/redo. Toolbars dynamically measure bounds so action buttons never wrap off-screen near the bottom edge.
- **Scrolling Long Screenshot**: Select a scrollable region and click **Long Screenshot** — scroll downward to auto-align overlapping strips while ignoring sticky headers/footers, then copy or pin seamlessly. Uses pure native overlays on macOS and in-memory Win32 GDI capture on Windows.
- **Unified Screenshot & Screen Recording**: Press `Tab` inside a selection to switch to recording, or `⌘⇧R` (`Ctrl+Shift+R`) to start/stop.
  - **macOS**: Native `ScreenCaptureKit + VideoToolbox` hardware encoding (`15/30/60 FPS`, mute / system audio / microphone, pause/resume, countdown, MP4 & GIF) with pure native AppKit/CoreAnimation border & HUD (zero WebView spawned while recording).
  - **Windows**: Built-in zero-dependency native Win32 region GIF recorder; if `ffmpeg.exe` is in `PATH`, MP4 encoding activates automatically with zero console popups.
- **Floating Screen Pins**: `F3` / `⌘⇧P` (`Ctrl+Shift+P`) pins clipboard images, text notes, or color swatches on top of all windows with zero-Base64 streaming, scroll zoom, opacity adjustment, double-click thumbnail collapse, in-pin annotation (`E`), OCR (`O`), rotate/flip, and click-through mode (`X`).
- **Offline Dual-Pass OCR & QR/Barcode Reader**: `⌘⇧O` (`Ctrl+Shift+O`) recognizes text offline via `Apple Vision` (adaptive tiling + dark-mode contrast recovery + barcode decoding) on macOS and built-in `Windows.Media.Ocr` on Windows.
- **Minimal Background Footprint**: Live light/dark/system theme switching, configurable close behavior (hide to tray vs. quit), silent login startup, paginated thumbnail history, and full-text OCR search.

---

## Comparison with Snipaste & Shottr

| Feature | **Snapyra** | **Snipaste** | **Shottr** |
| :--- | :---: | :---: | :---: |
| License | **MIT Open Source** | Proprietary (Freemium / Pro) | Proprietary (Freemium / Pro) |
| Platforms | **macOS (Apple Silicon & Intel) + Windows** | macOS + Windows | macOS only |
| Capture, Window Snap & Color Picker | ✅ | ✅ | ✅ |
| Re-editable Vector Annotations | ✅ | ✅ | ✅ |
| Scrolling Capture | ✅ Included | Pro | ✅ |
| Region Screen Recording (MP4 / GIF) | ✅ Native HW encoder | ❌ | ❌ |
| Floating Screen Pins | ✅ | ✅ | ✅ |
| Offline OCR & QR Recognition | ✅ Built-in | Pro | ✅ |
| Privacy | **100% offline, zero telemetry** | Local | Local |

---

## Measured Footprint & Reproducibility

Rather than unverified marketing numbers, here are our measured baselines and exact commands so you can verify them on your own machine (actual figures vary with display resolution 1080p vs 4K/5K, active pins, and OS WebView builds):

| Metric | macOS (Apple Silicon) | Windows 11 (x64) | Notes |
| :--- | :--- | :--- | :--- |
| Installer Size | ~3 MB (`.dmg`) | ~1.8 MB (`.exe`) | See exact byte counts on the Release page |
| Idle Tray Memory | ~31 – 38 MB (Physical Footprint) | ~12 – 22 MB (Working Set) | After closing Dashboard for 20s, macOS reclaims WebKit GPU & Networking helpers automatically |
| Recording / Scroll Overlays | Pure native `AppKit + CoreAnimation` | Lightweight WebView2 + Win32 GDI | Zero WebView processes spawned during macOS recording/scroll capture |
| Frontend Entry Bundle | ~44 KB (~15 KB gzip) | Same | Preact runtime + route-level lazy splitting |

<details>
<summary>Reproducible measurement commands</summary>

- **macOS**: Close the Dashboard window, wait ~25 seconds for idle WebKit teardown, then run:
  ```bash
  pgrep -fl "snapyra|WebKit"
  footprint -p $(pgrep -x snapyra)
  ```
- **Windows**: Close Dashboard to the system tray, wait ~5 seconds, and inspect Working Set for `snapyra.exe` in Task Manager → Details.

</details>

---

## Privacy, Updates & Storage Safety

See **[Privacy Policy, Permissions & Troubleshooting](./docs/PRIVACY_AND_TROUBLESHOOTING_EN.md)** for full details:

1. **100% Offline, Zero Telemetry**: All captures, recordings, pins, and OCR stay strictly on your device. Nothing is ever uploaded.
2. **Manual-Only Update Checks**: Snapyra only sends a single read-only `GET` to `https://api.github.com/repos/listenBast/Snapyra/releases/latest` when you explicitly click **Check for Updates**, opening the official Releases page in your browser. It never auto-downloads or auto-executes binaries.
3. **Safe History Quota Cleanup**: Disk quota pruning only touches internal history cache/thumbnails inside Snapyra's private app data folder (`~/Library/Application Support/com.snapyra.desktop/history` on macOS, `%APPDATA%\com.snapyra.desktop\history` on Windows). It **never** touches files you manually saved or exported.

---

## Building from Source

```bash
# Requires Node.js 22+, Rust stable (and Xcode Command Line Tools on macOS)
npm install

# Development
npm run dev

# Typecheck & tests
npm run typecheck && npm test
cargo test --manifest-path src-tauri/Cargo.toml

# Production bundle
npm run build
```

## License

[MIT](./LICENSE) © [listenBast](https://github.com/listenBast)
