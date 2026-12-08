import { app, desktopCapturer, nativeImage, shell, systemPreferences, type Display } from 'electron';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { DetectedWindow, OcrResult } from '../../shared/types';
import type { DisplayCaptureResult, PlatformAdapter } from './types';

const execFileAsync = promisify(execFile);

export class MacOSAdapter implements PlatformAdapter {
  readonly platformName = 'darwin' as const;

  private getHelperPath(): string {
    if (app.isPackaged) {
      return path.join(process.resourcesPath, 'bin', 'snapaura-helper');
    }
    return path.join(app.getAppPath(), 'resources', 'bin', 'snapaura-helper');
  }

  isNativeHelperReady(): boolean {
    const helper = this.getHelperPath();
    return fs.existsSync(helper);
  }

  getNativeHelperPath(): string | null {
    const helper = this.getHelperPath();
    return fs.existsSync(helper) ? helper : null;
  }

  private async runHelper<T>(args: string[], timeoutMs = 15000): Promise<T> {
    const helper = this.getHelperPath();
    const { stdout } = await execFileAsync(helper, args, {
      timeout: timeoutMs,
      maxBuffer: 16 * 1024 * 1024,
    });
    return JSON.parse(stdout) as T;
  }

  async getScreenRecordingPermission(): Promise<boolean> {
    try {
      const status = systemPreferences.getMediaAccessStatus('screen');
      if (status === 'granted') return true;
      if (this.isNativeHelperReady()) {
        const res = await this.runHelper<{ screenRecording: boolean }>(['permission']);
        return res.screenRecording;
      }
      return false;
    } catch {
      return false;
    }
  }

  async requestScreenRecordingPermission(): Promise<boolean> {
    try {
      if (this.isNativeHelperReady()) {
        const res = await this.runHelper<{ screenRecording: boolean }>([
          'permission',
          '--request',
        ]);
        return res.screenRecording;
      }
    } catch {
      // fall through
    }
    this.openPrivacySettings();
    return false;
  }

  openPrivacySettings(): void {
    shell.openExternal(
      'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture'
    );
  }

  async captureDisplay(display: Display, allDisplaysCount: number): Promise<DisplayCaptureResult> {
    const tmpFile = path.join(
      os.tmpdir(),
      `snapaura-cap-${display.id}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.png`
    );

    try {
      const { x, y, width, height } = display.bounds;
      const args =
        allDisplaysCount <= 1
          ? ['-x', '-t', 'png', tmpFile]
          : ['-x', '-t', 'png', '-R', `${Math.round(x)},${Math.round(y)},${Math.round(width)},${Math.round(height)}`, tmpFile];

      await execFileAsync('/usr/sbin/screencapture', args, { timeout: 10000 });

      const buf = await fs.promises.readFile(tmpFile);
      const img = nativeImage.createFromBuffer(buf);
      const size = img.getSize();
      return {
        dataUrl: `data:image/png;base64,${buf.toString('base64')}`,
        width: size.width || Math.round(width * display.scaleFactor),
        height: size.height || Math.round(height * display.scaleFactor),
      };
    } catch {
      // Graceful fallback to Electron desktopCapturer
      const physW = Math.round(display.bounds.width * display.scaleFactor);
      const physH = Math.round(display.bounds.height * display.scaleFactor);
      const sources = await desktopCapturer.getSources({
        types: ['screen'],
        thumbnailSize: { width: physW, height: physH },
      });
      const source =
        sources.find((s) => s.display_id === String(display.id)) ?? sources[0];
      if (!source) {
        throw new Error('Unable to capture screen. Please grant Screen Recording permission.');
      }
      const pngBuf = source.thumbnail.toPNG();
      const sz = source.thumbnail.getSize();
      return {
        dataUrl: `data:image/png;base64,${pngBuf.toString('base64')}`,
        width: sz.width || physW,
        height: sz.height || physH,
      };
    } finally {
      fs.promises.unlink(tmpFile).catch(() => {});
    }
  }

  async listWindows(excludePid?: number): Promise<DetectedWindow[]> {
    if (!this.isNativeHelperReady()) return [];
    try {
      const args = ['windows'];
      if (excludePid) {
        args.push('--exclude-pid', String(excludePid));
      }
      const res = await this.runHelper<{ windows: DetectedWindow[] }>(args, 3000);
      return res.windows ?? [];
    } catch {
      return [];
    }
  }

  async recognizeText(pngBuffer: Buffer): Promise<OcrResult> {
    const start = Date.now();
    if (!this.isNativeHelperReady()) {
      throw new Error('macOS Vision helper binary is not built.');
    }
    const tmpFile = path.join(
      os.tmpdir(),
      `snapaura-ocr-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.png`
    );
    try {
      await fs.promises.writeFile(tmpFile, pngBuffer);
      const res = await this.runHelper<{
        text: string;
        blocks: OcrResult['blocks'];
        barcodes: OcrResult['barcodes'];
      }>(['ocr', tmpFile], 20000);

      return {
        text: res.text ?? '',
        blocks: res.blocks ?? [],
        barcodes: res.barcodes ?? [],
        engine: 'Apple Vision (Offline)',
        durationMs: Date.now() - start,
      };
    } finally {
      fs.promises.unlink(tmpFile).catch(() => {});
    }
  }

  async copyFileToClipboard(filePath: string): Promise<boolean> {
    if (!this.isNativeHelperReady() || !fs.existsSync(filePath)) return false;
    try {
      const res = await this.runHelper<{ copied: boolean }>(['copy-file', filePath], 4000);
      return Boolean(res.copied);
    } catch {
      return false;
    }
  }

  async generateVideoThumbnail(
    videoPath: string,
    outJpgPath: string,
    maxWidth = 420
  ): Promise<boolean> {
    if (!this.isNativeHelperReady() || !fs.existsSync(videoPath)) return false;
    try {
      const res = await this.runHelper<{ ok: boolean }>(
        ['video-thumb', videoPath, outJpgPath, '--max-width', String(maxWidth)],
        10000
      );
      return Boolean(res.ok);
    } catch {
      return false;
    }
  }

  async convertVideoToGif(
    videoPath: string,
    outGifPath: string,
    fps = 12,
    maxWidth = 900
  ): Promise<{ filePath: string; sizeBytes: number; frames: number }> {
    if (!this.isNativeHelperReady()) {
      throw new Error('macOS native helper is not available.');
    }
    return this.runHelper<{ filePath: string; sizeBytes: number; frames: number }>(
      ['to-gif', videoPath, outGifPath, '--fps', String(fps), '--max-width', String(maxWidth)],
      120000
    );
  }

  playShutterSound(): void {
    const soundFile = '/System/Library/Components/CoreAudio.component/Contents/SharedSupport/SystemSounds/system/Grab.aif';
    if (fs.existsSync(soundFile)) {
      execFile('/usr/bin/afplay', [soundFile], () => {});
    }
  }
}
