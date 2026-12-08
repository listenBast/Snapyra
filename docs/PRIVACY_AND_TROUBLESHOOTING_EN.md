# Snapyra Privacy Policy, Permissions & Troubleshooting

[English](./PRIVACY_AND_TROUBLESHOOTING_EN.md) · [简体中文](./PRIVACY_AND_TROUBLESHOOTING.md) · [Back to README](../README_EN.md)

---

## 1. Privacy Commitment (100% Local & Offline)

- **Zero Uploads**: All screenshots, scrolling captures, screen recordings, pinned images, and OCR text recognition execute strictly locally on your machine. Nothing is ever sent to any external server.
- **Zero Telemetry**: No analytics SDKs, crash-reporting trackers, or device fingerprinting.
- **Only Network Call**: The sole network request in the entire codebase happens when you explicitly click **Settings → About → Check for Updates**, which performs a single read-only HTTPS `GET` to `https://api.github.com/repos/listenBast/Snapyra/releases/latest` and opens the official Releases page in your default browser. Snapyra never polls in the background and never silently downloads or executes binaries.

---

## 2. System Permissions Breakdown

| Permission | Platform | Why It Is Needed | Required? |
| :--- | :--- | :--- | :--- |
| **Screen Recording** (`NSScreenCaptureUsageDescription`) | macOS | Captures screen frames for screenshots, scrolling capture, region recording, system audio capture, and window-boundary detection | Yes (core features) |
| **Microphone** (`NSMicrophoneUsageDescription`) | macOS | Captures voice narration only when you select Microphone mode during recording | Optional |
| **Global Shortcuts** | macOS / Windows | Handles system-wide hotkeys (`F1`, `F3`, `⌘⇧A`, `⌘⇧R`, `⌘⇧O`, etc.) | Yes |
| **Clipboard Access** | macOS / Windows | Copies captured images/files/OCR text and pins clipboard images/text/colors via `F3` | Yes |

---

## 3. History Storage & Quota Pruning Safety

- **Private History Directory**: Snapyra stores internal copies and compressed thumbnails inside its own app data folder so you can browse history and run OCR search:
  - macOS: `~/Library/Application Support/com.snapyra.desktop/history`
  - Windows: `%APPDATA%\com.snapyra.desktop\history`
- **What Quota Pruning Deletes**: When history exceeds your configured disk quota, only the oldest cached copies and thumbnails inside that private `history` directory are pruned.
- **Your Saved Files Are Untouched**: Files saved via **Save (`⌘S` / `Ctrl+S`)** or written to your **Auto-Save Directory** are **never** deleted by quota pruning.

---

## 4. Troubleshooting

### <a id="mac-gatekeeper"></a>4.1 macOS says "Unidentified Developer" or "Snapyra is damaged"

Free open-source builds are not yet notarized with a paid Apple Developer certificate, so downloaded `.dmg` archives carry macOS's `com.apple.quarantine` attribute.

1. Drag `Snapyra.app` into `/Applications`.
2. Run in Terminal:
   ```bash
   xattr -cr /Applications/Snapyra.app
   ```
3. Launch Snapyra normally (or build directly from source via `npm install && npm run build`).

### <a id="mac-gray-screen"></a>4.2 macOS Screenshots Show Only Wallpaper or Gray Screen

After upgrading an ad-hoc signed macOS app, macOS TCC can keep a stale signature binding so the checkbox appears enabled while the OS still blocks window capture.

1. Open **System Settings → Privacy & Security → Screen Recording**.
2. Select **Snapyra** and click the **`-` (minus) button** to remove the stale entry (or reset via Terminal):
   ```bash
   tccutil reset ScreenCapture com.snapyra.desktop
   ```
3. Quit and relaunch Snapyra, trigger a capture, grant Screen Recording when prompted, and restart Snapyra.

### 4.3 macOS System Audio or Microphone Recording

- **System Audio**: Uses native macOS 13+ `ScreenCaptureKit` (no virtual audio driver required). If silent, reset Screen Recording permission per [4.2](#mac-gray-screen).
- **Microphone**: Enable Snapyra under **System Settings → Privacy & Security → Microphone**.

### 4.4 Windows SmartScreen Warning

Unsigned open-source Windows installers trigger SmartScreen until reputation builds up. Click **More info → Run anyway** to proceed, or verify the GitHub Actions build / compile locally from source.

### 4.5 Windows Missing WebView2 Runtime

Windows 11 and updated Windows 10 include Edge WebView2. On stripped/LTSC Windows 10 builds, install the official [Microsoft Edge WebView2 Evergreen Standalone x64 Installer](https://developer.microsoft.com/microsoft-edge/webview2/).

### 4.6 Windows Recording Formats (GIF vs MP4)

- **Zero-dependency GIF**: Works out of the box using Snapyra's pure Win32 GDI frame capture and Rust GIF encoder (no console popups).
- **MP4 Recording**: Install `ffmpeg` (e.g., `winget install Gyan.FFmpeg`) so `ffmpeg.exe` is in `PATH`. Snapyra automatically detects and runs it silently in the background.

### 4.7 Multi-Monitor, High-DPI & Scrolling Capture Tips

- Scrolling capture stitches frames by matching overlapping pixel rows. Narrowing the selection to the main content column (avoiding large blank margins or animated banners) improves stitch accuracy.
- If you hit coordinate offset or stitching edge cases on unusual multi-monitor layouts (portrait displays, negative coordinates, mixed 4K/1080p scaling), please open an [Issue](https://github.com/listenBast/Snapyra/issues) with your OS version, display layout, and scale factors.
