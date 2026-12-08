import { desktopCapturer, shell, type Display } from 'electron';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { DetectedWindow, OcrResult } from '../../shared/types';
import type { DisplayCaptureResult, PlatformAdapter } from './types';

const execFileAsync = promisify(execFile);

/**
 * Cross-platform Windows implementation so SnapAura packages and runs cleanly on Windows.
 * Uses Electron desktopCapturer for HiDPI capture, Win32 DWM via PowerShell for window snapping,
 * and Windows 10/11 built-in Windows.Media.Ocr.OcrEngine for zero-dependency offline OCR.
 */
export class WindowsAdapter implements PlatformAdapter {
  readonly platformName: 'win32' | 'linux';

  constructor(platform: 'win32' | 'linux' = 'win32') {
    this.platformName = platform;
  }

  isNativeHelperReady(): boolean {
    return this.platformName === 'win32';
  }

  getNativeHelperPath(): string | null {
    return null;
  }

  async getScreenRecordingPermission(): Promise<boolean> {
    return true;
  }

  async requestScreenRecordingPermission(): Promise<boolean> {
    return true;
  }

  openPrivacySettings(): void {
    if (this.platformName === 'win32') {
      shell.openExternal('ms-settings:privacy');
    }
  }

  async captureDisplay(display: Display): Promise<DisplayCaptureResult> {
    const physW = Math.round(display.bounds.width * display.scaleFactor);
    const physH = Math.round(display.bounds.height * display.scaleFactor);
    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: { width: physW, height: physH },
    });
    const source =
      sources.find((s) => s.display_id === String(display.id)) ?? sources[0];
    if (!source) {
      throw new Error('Failed to capture screen source.');
    }
    const pngBuf = source.thumbnail.toPNG();
    const sz = source.thumbnail.getSize();
    return {
      dataUrl: `data:image/png;base64,${pngBuf.toString('base64')}`,
      width: sz.width || physW,
      height: sz.height || physH,
    };
  }

  async listWindows(excludePid?: number): Promise<DetectedWindow[]> {
    if (this.platformName !== 'win32') return [];
    const psScript = `
Add-Type @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public class WinEnum {
  [StructLayout(LayoutKind.Sequential)]
  public struct RECT { public int Left, Top, Right, Bottom; }
  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern int GetWindowTextLength(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
  [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr hwnd, int dwAttribute, out RECT pvAttribute, int cbAttribute);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);
  public static List<object> List(uint excludePid) {
    var list = new List<object>();
    EnumWindows((hWnd, lParam) => {
      if (!IsWindowVisible(hWnd) || IsIconic(hWnd)) return true;
      uint pid; GetWindowThreadProcessId(hWnd, out pid);
      if (excludePid != 0 && pid == excludePid) return true;
      int len = GetWindowTextLength(hWnd);
      if (len == 0) return true;
      var sb = new StringBuilder(len + 1);
      GetWindowText(hWnd, sb, sb.Capacity);
      RECT r;
      if (DwmGetWindowAttribute(hWnd, 9, out r, Marshal.SizeOf(typeof(RECT))) != 0) {
        GetWindowRect(hWnd, out r);
      }
      int w = r.Right - r.Left, h = r.Bottom - r.Top;
      if (w < 24 || h < 24) return true;
      list.Add(new { id = (int)hWnd.ToInt64(), owner = "", title = sb.ToString(), pid = (int)pid, layer = 0, bounds = new { x = r.Left, y = r.Top, width = w, height = h } });
      return true;
    }, IntPtr.Zero);
    return list;
  }
}
"@
[WinEnum]::List(${excludePid ?? 0}) | ConvertTo-Json -Depth 4 -Compress
`;
    try {
      const { stdout } = await execFileAsync(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', psScript],
        { timeout: 3500 }
      );
      if (!stdout.trim()) return [];
      const parsed = JSON.parse(stdout);
      return Array.isArray(parsed) ? parsed : [parsed];
    } catch {
      return [];
    }
  }

  async recognizeText(pngBuffer: Buffer): Promise<OcrResult> {
    const start = Date.now();
    if (this.platformName !== 'win32') {
      return {
        text: '',
        blocks: [],
        barcodes: [],
        engine: 'Unavailable on this OS',
        durationMs: Date.now() - start,
      };
    }

    const tmpFile = path.join(
      os.tmpdir(),
      `snapaura-ocr-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.png`
    );
    try {
      await fs.promises.writeFile(tmpFile, pngBuffer);
      const escaped = tmpFile.replace(/'/g, "''");
      const psScript = `
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Storage.StorageFile, Windows.Storage, ContentType=WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics.Imaging, ContentType=WindowsRuntime]
$null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType=WindowsRuntime]
function Await($WinRtTask, $ResultType) {
  $asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1' })[0]
  $netTask = $asTask.MakeGenericMethod($ResultType).Invoke($null, @($WinRtTask))
  $netTask.Wait(-1) | Out-Null
  return $netTask.Result
}
$file = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync('${escaped}')) ([Windows.Storage.StorageFile])
$stream = Await ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
$decoder = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
$bitmap = Await ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
$engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
$res = Await ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
$lines = $res.Lines | ForEach-Object { $_.Text }
[PSCustomObject]@{ text = ($lines -join "\`n") } | ConvertTo-Json -Compress
`;
      const { stdout } = await execFileAsync(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', psScript],
        { timeout: 15000 }
      );
      const parsed = JSON.parse(stdout || '{"text":""}') as { text?: string };
      return {
        text: parsed.text ?? '',
        blocks: [],
        barcodes: [],
        engine: 'Windows.Media.Ocr (Offline)',
        durationMs: Date.now() - start,
      };
    } catch (err) {
      throw new Error(`Windows OCR failed: ${(err as Error).message}`);
    } finally {
      fs.promises.unlink(tmpFile).catch(() => {});
    }
  }

  async copyFileToClipboard(filePath: string): Promise<boolean> {
    if (this.platformName !== 'win32' || !fs.existsSync(filePath)) return false;
    try {
      const escaped = filePath.replace(/'/g, "''");
      await execFileAsync(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', `Set-Clipboard -Path '${escaped}'`],
        { timeout: 5000 }
      );
      return true;
    } catch {
      return false;
    }
  }

  async generateVideoThumbnail(): Promise<boolean> {
    return false;
  }

  async convertVideoToGif(): Promise<{ filePath: string; sizeBytes: number; frames: number }> {
    throw new Error('Windows GIF conversion requires an external encoder.');
  }

  playShutterSound(): void {
    // Silent by default on Windows unless configured
  }
}
