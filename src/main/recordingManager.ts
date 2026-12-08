import { BrowserWindow, Notification, dialog, nativeTheme, screen, shell } from 'electron';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { IPC } from '../shared/ipc';
import type {
  HistoryItem,
  RecordingLiveState,
  RecordingResult,
  StartRecordingOptions,
} from '../shared/types';
import type { HistoryManager } from './historyManager';
import { getPlatformAdapter } from './platform';
import type { SettingsStore } from './store';
import { bufferToDataUrl, generateId, getPreloadPath, getRendererUrl } from './utils';

interface HelperRecordEvent {
  event: 'started' | 'paused' | 'resumed' | 'stopped' | 'error';
  filePath?: string;
  durationSec?: number;
  width?: number;
  height?: number;
  sizeBytes?: number;
  message?: string;
}

function makeFallbackVideoThumbDataUrl(): string {
  // Tiny clean dark SVG placeholder thumbnail if frame extraction is unavailable
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180" viewBox="0 0 320 180"><rect width="320" height="180" fill="#0f172a"/><circle cx="160" cy="90" r="28" fill="#0ea5e9" fill-opacity="0.22"/><polygon points="152,76 152,104 176,90" fill="#38bdf8"/></svg>`;
  return `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
}

export class RecordingManager {
  private helperProc: ChildProcessWithoutNullStreams | null = null;
  private borderWindow: BrowserWindow | null = null;
  private hudWindow: BrowserWindow | null = null;
  private previewWindows = new Map<string, { window: BrowserWindow; result: RecordingResult }>();

  private liveState: RecordingLiveState | null = null;
  private currentOptions: StartRecordingOptions | null = null;
  private currentTempMp4Path: string | null = null;
  private currentRecordId: string | null = null;

  private tickTimer: NodeJS.Timeout | null = null;
  private countdownTimer: NodeJS.Timeout | null = null;
  private activeSegmentStartMs = 0;
  private accumulatedActiveMs = 0;
  private isCancelling = false;
  private stopPromiseResolver: ((event: HelperRecordEvent | null) => void) | null = null;

  private listeners = new Set<(state: RecordingLiveState | null) => void>();

  constructor(
    private settingsStore: SettingsStore,
    private historyManager: HistoryManager
  ) {}

  onStateChange(listener: (state: RecordingLiveState | null) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  isRecording(): boolean {
    return this.liveState !== null;
  }

  getState(): RecordingLiveState | null {
    return this.liveState ? { ...this.liveState } : null;
  }

  private emitState(): void {
    const snapshot = this.getState();
    if (this.hudWindow && !this.hudWindow.isDestroyed()) {
      this.hudWindow.webContents.send(IPC.RECORD_STATE_CHANGED, snapshot);
    }
    if (this.borderWindow && !this.borderWindow.isDestroyed()) {
      this.borderWindow.webContents.send(IPC.RECORD_STATE_CHANGED, snapshot);
    }
    for (const fn of this.listeners) {
      try {
        fn(snapshot);
      } catch {
        // ignore
      }
    }
  }

  async start(options: StartRecordingOptions): Promise<boolean> {
    if (this.liveState) {
      await this.cancel();
    }

    const adapter = getPlatformAdapter();
    const helperBin = adapter.getNativeHelperPath();
    if (!helperBin) {
      if (Notification.isSupported()) {
        new Notification({
          title: '录屏引擎提示',
          body: '当前平台录屏需运行在 macOS 原生硬件编码引擎上（Windows 硬件录制引擎将在 Windows 阶段补齐）。',
        }).show();
      }
      return false;
    }

    this.isCancelling = false;
    this.currentOptions = options;
    this.currentRecordId = generateId('rec');
    this.accumulatedActiveMs = 0;
    this.activeSegmentStartMs = 0;

    const historyDir = this.historyManager.getHistoryDir();
    fs.mkdirSync(historyDir, { recursive: true });
    this.currentTempMp4Path = path.join(historyDir, `${this.currentRecordId}.mp4`);

    this.liveState = {
      status: options.countdownSec > 0 ? 'countdown' : 'recording',
      countdownRemaining: options.countdownSec > 0 ? options.countdownSec : 0,
      elapsedSec: 0,
      region: options.region,
      displayBounds: options.displayBounds,
      fps: options.fps,
      audioMode: options.audioMode,
      format: options.format,
    };

    this.spawnBorderAndHud(options);
    this.emitState();

    if (options.countdownSec > 0) {
      let remaining = options.countdownSec;
      await new Promise<void>((resolve) => {
        this.countdownTimer = setInterval(() => {
          remaining -= 1;
          if (this.isCancelling || !this.liveState) {
            if (this.countdownTimer) clearInterval(this.countdownTimer);
            this.countdownTimer = null;
            resolve();
            return;
          }
          if (remaining <= 0) {
            if (this.countdownTimer) clearInterval(this.countdownTimer);
            this.countdownTimer = null;
            resolve();
          } else {
            this.liveState.countdownRemaining = remaining;
            this.emitState();
          }
        }, 1000);
      });
    }

    if (this.isCancelling || !this.liveState) {
      return false;
    }

    return this.launchNativeHelper(helperBin, options, this.currentTempMp4Path);
  }

  private spawnBorderAndHud(options: StartRecordingOptions): void {
    const pad = 4;
    const bx = Math.round(options.displayBounds.x + options.region.x - pad);
    const by = Math.round(options.displayBounds.y + options.region.y - pad);
    const bw = Math.round(options.region.width + pad * 2);
    const bh = Math.round(options.region.height + pad * 2);

    // 1. 100% click-through recording border overlay (excluded from video via PID!)
    this.borderWindow = new BrowserWindow({
      x: bx,
      y: by,
      width: Math.max(24, bw),
      height: Math.max(24, bh),
      frame: false,
      transparent: true,
      hasShadow: false,
      resizable: false,
      movable: false,
      focusable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      enableLargerThanScreen: true,
      skipTaskbar: true,
      alwaysOnTop: true,
      show: false,
      webPreferences: {
        preload: getPreloadPath(),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
      },
    });
    this.borderWindow.setIgnoreMouseEvents(true, { forward: true });
    this.borderWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    this.borderWindow.setAlwaysOnTop(true, 'floating', 1);
    this.borderWindow.once('ready-to-show', () => {
      if (this.borderWindow && !this.borderWindow.isDestroyed()) {
        this.borderWindow.showInactive();
      }
    });
    this.borderWindow.loadURL(getRendererUrl('/record-border'));

    // 2. Compact floating Recording Pill HUD (draggable, excluded from video via PID!)
    const hudW = 286;
    const hudH = 48;
    const display = screen.getDisplayNearestPoint({
      x: Math.round(options.displayBounds.x + options.region.x + options.region.width / 2),
      y: Math.round(options.displayBounds.y + options.region.y + options.region.height / 2),
    });

    const centerX = Math.round(options.displayBounds.x + options.region.x + options.region.width / 2 - hudW / 2);
    const hudX = Math.max(
      display.workArea.x + 12,
      Math.min(display.workArea.x + display.workArea.width - hudW - 12, centerX)
    );
    let hudY = Math.round(options.displayBounds.y + options.region.y + options.region.height + 12);
    if (hudY + hudH > display.workArea.y + display.workArea.height - 8) {
      hudY = Math.round(options.displayBounds.y + options.region.y - hudH - 12);
    }
    if (hudY < display.workArea.y + 8) {
      hudY = display.workArea.y + display.workArea.height - hudH - 18;
    }

    this.hudWindow = new BrowserWindow({
      x: hudX,
      y: hudY,
      width: hudW,
      height: hudH,
      frame: false,
      transparent: true,
      hasShadow: true,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      show: false,
      webPreferences: {
        preload: getPreloadPath(),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
      },
    });
    this.hudWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    this.hudWindow.setAlwaysOnTop(true, 'floating', 2);
    this.hudWindow.once('ready-to-show', () => {
      if (this.hudWindow && !this.hudWindow.isDestroyed()) {
        this.hudWindow.showInactive();
      }
    });
    this.hudWindow.loadURL(getRendererUrl('/record-hud'));
  }

  private launchNativeHelper(
    helperBin: string,
    options: StartRecordingOptions,
    outPath: string
  ): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      const args = [
        'record',
        '--x',
        String(Math.round(options.region.x)),
        '--y',
        String(Math.round(options.region.y)),
        '--w',
        String(Math.round(options.region.width)),
        '--h',
        String(Math.round(options.region.height)),
        '--display',
        String(options.displayId),
        '--fps',
        String(options.fps),
        '--scale',
        String(options.scaleFactor),
        '--audio',
        options.audioMode,
        '--cursor',
        options.showCursor ? '1' : '0',
        '--exclude-pid',
        String(process.pid),
        '--out',
        outPath,
      ];

      const proc = spawn(helperBin, args, { stdio: ['pipe', 'pipe', 'pipe'] });
      this.helperProc = proc;

      let settledStart = false;
      const rl = readline.createInterface({ input: proc.stdout });

      rl.on('line', (line) => {
        const trimmed = line.trim();
        if (!trimmed) return;
        try {
          const ev = JSON.parse(trimmed) as HelperRecordEvent;
          if (ev.event === 'started') {
            if (this.liveState) {
              this.liveState.status = 'recording';
              this.liveState.countdownRemaining = 0;
              this.activeSegmentStartMs = Date.now();
              this.startTickTimer();
              this.emitState();
            }
            if (!settledStart) {
              settledStart = true;
              resolve(true);
            }
          } else if (ev.event === 'paused') {
            if (this.liveState && this.liveState.status === 'recording') {
              this.accumulatedActiveMs += Date.now() - this.activeSegmentStartMs;
              this.liveState.status = 'paused';
              this.emitState();
            }
          } else if (ev.event === 'resumed') {
            if (this.liveState && this.liveState.status === 'paused') {
              this.activeSegmentStartMs = Date.now();
              this.liveState.status = 'recording';
              this.emitState();
            }
          } else if (ev.event === 'stopped') {
            if (this.stopPromiseResolver) {
              const r = this.stopPromiseResolver;
              this.stopPromiseResolver = null;
              r(ev);
            }
          } else if (ev.event === 'error') {
            console.error('[RecordingManager] Helper error:', ev.message);
            if (!settledStart) {
              settledStart = true;
              this.cleanupRuntime();
              if (Notification.isSupported()) {
                new Notification({
                  title: '录屏启动失败',
                  body: ev.message || '请确认已授予屏幕录制权限',
                }).show();
              }
              resolve(false);
            } else if (this.stopPromiseResolver) {
              const r = this.stopPromiseResolver;
              this.stopPromiseResolver = null;
              r(null);
            }
          }
        } catch {
          // ignore non-json stdout
        }
      });

      proc.stderr.on('data', (chunk) => {
        console.error('[snapaura-helper record stderr]', chunk.toString());
      });

      proc.on('close', () => {
        if (!settledStart) {
          settledStart = true;
          this.cleanupRuntime();
          resolve(false);
        }
        if (this.stopPromiseResolver) {
          const r = this.stopPromiseResolver;
          this.stopPromiseResolver = null;
          r(null);
        }
      });
    });
  }

  private startTickTimer(): void {
    if (this.tickTimer) clearInterval(this.tickTimer);
    this.tickTimer = setInterval(() => {
      if (!this.liveState) return;
      if (this.liveState.status === 'recording') {
        const totalMs = this.accumulatedActiveMs + (Date.now() - this.activeSegmentStartMs);
        this.liveState.elapsedSec = Math.floor(totalMs / 1000);
        this.emitState();
      }
    }, 500);
  }

  pause(): void {
    if (!this.helperProc || !this.liveState || this.liveState.status !== 'recording') return;
    this.helperProc.stdin.write('pause\n');
  }

  resume(): void {
    if (!this.helperProc || !this.liveState || this.liveState.status !== 'paused') return;
    this.helperProc.stdin.write('resume\n');
  }

  moveHudBy(dx: number, dy: number): void {
    if (!this.hudWindow || this.hudWindow.isDestroyed()) return;
    const b = this.hudWindow.getBounds();
    this.hudWindow.setBounds({
      x: Math.round(b.x + dx),
      y: Math.round(b.y + dy),
      width: b.width,
      height: b.height,
    });
  }

  async stop(): Promise<RecordingResult | null> {
    if (!this.liveState || !this.currentOptions) return null;

    // If still in countdown, just cancel cleanly
    if (this.liveState.status === 'countdown') {
      await this.cancel();
      return null;
    }

    const opts = this.currentOptions;
    const recId = this.currentRecordId ?? generateId('rec');
    const mp4Path = this.currentTempMp4Path;

    this.liveState.status = 'processing';
    this.emitState();

    // Hide border immediately so desktop feels snappy
    if (this.borderWindow && !this.borderWindow.isDestroyed()) {
      this.borderWindow.destroy();
      this.borderWindow = null;
    }

    let stoppedEvent: HelperRecordEvent | null = null;
    if (this.helperProc) {
      stoppedEvent = await new Promise<HelperRecordEvent | null>((resolve) => {
        this.stopPromiseResolver = resolve;
        try {
          this.helperProc?.stdin.write('stop\n');
          this.helperProc?.stdin.end();
        } catch {
          resolve(null);
        }
        // Safety timeout
        setTimeout(() => {
          if (this.stopPromiseResolver) {
            const r = this.stopPromiseResolver;
            this.stopPromiseResolver = null;
            r(null);
          }
        }, 12000);
      });
    }

    const adapter = getPlatformAdapter();
    const settings = this.settingsStore.get();

    let finalPath = stoppedEvent?.filePath ?? mp4Path ?? '';
    let finalFormat: 'mp4' | 'gif' = 'mp4';
    let finalSize = stoppedEvent?.sizeBytes ?? 0;
    const finalWidth = stoppedEvent?.width ?? Math.round(opts.region.width * opts.scaleFactor);
    const finalHeight = stoppedEvent?.height ?? Math.round(opts.region.height * opts.scaleFactor);
    const finalDuration =
      stoppedEvent?.durationSec ??
      Math.max(0.5, (this.accumulatedActiveMs + (Date.now() - this.activeSegmentStartMs)) / 1000);

    // Generate crisp preview thumbnail from MP4 before optional GIF conversion
    let thumbnailDataUrl = makeFallbackVideoThumbDataUrl();
    if (finalPath && fs.existsSync(finalPath)) {
      const tmpThumb = path.join(os.tmpdir(), `snapaura-thumb-${recId}.jpg`);
      const ok = await adapter.generateVideoThumbnail(finalPath, tmpThumb, 420);
      if (ok && fs.existsSync(tmpThumb)) {
        try {
          thumbnailDataUrl = bufferToDataUrl(fs.readFileSync(tmpThumb), 'image/jpeg');
        } catch {
          // fallback
        }
        fs.unlink(tmpThumb, () => {});
      }

      // Convert directly to GIF if user picked GIF mode
      if (opts.format === 'gif') {
        const gifPath = finalPath.replace(/\.mp4$/i, '.gif');
        try {
          const gifRes = await adapter.convertVideoToGif(finalPath, gifPath, Math.min(15, opts.fps), 900);
          fs.unlink(finalPath, () => {});
          finalPath = gifRes.filePath;
          finalSize = gifRes.sizeBytes;
          finalFormat = 'gif';
        } catch (err) {
          console.error('[RecordingManager] GIF conversion failed, keeping MP4:', err);
        }
      }

      if (!finalSize && fs.existsSync(finalPath)) {
        finalSize = fs.statSync(finalPath).size;
      }
    }

    this.cleanupRuntime();

    if (!finalPath || !fs.existsSync(finalPath) || finalSize === 0) {
      return null;
    }

    // Optional auto-save copy to user directory
    if (settings.autoSaveEnabled && settings.autoSaveDir) {
      try {
        fs.mkdirSync(settings.autoSaveDir, { recursive: true });
        const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
        const autoTarget = path.join(settings.autoSaveDir, `SnapAura_Rec_${stamp}.${finalFormat}`);
        fs.copyFileSync(finalPath, autoTarget);
      } catch (err) {
        console.error('[RecordingManager] Auto-save video failed:', err);
      }
    }

    const entry = this.historyManager.addRecording({
      id: recId,
      filePath: finalPath,
      format: finalFormat,
      width: finalWidth,
      height: finalHeight,
      durationSec: finalDuration,
      sizeBytes: finalSize,
      thumbnailDataUrl,
      sourceApp: opts.sourceApp,
      maxItems: settings.historyMaxItems,
    });

    const result: RecordingResult = {
      id: entry.id,
      filePath: entry.filePath,
      mediaUrl: entry.mediaUrl ?? `snapaura-media://history/${path.basename(entry.filePath)}`,
      format: finalFormat,
      width: finalWidth,
      height: finalHeight,
      durationSec: finalDuration,
      sizeBytes: finalSize,
      createdAt: entry.createdAt,
      sourceApp: opts.sourceApp,
    };

    this.openPreview(result);
    return result;
  }

  async cancel(): Promise<void> {
    this.isCancelling = true;
    const tempPath = this.currentTempMp4Path;

    if (this.countdownTimer) {
      clearInterval(this.countdownTimer);
      this.countdownTimer = null;
    }

    if (this.helperProc) {
      try {
        this.helperProc.stdin.write('stop\n');
        this.helperProc.stdin.end();
      } catch {
        // ignore
      }
      const proc = this.helperProc;
      setTimeout(() => {
        try {
          if (!proc.killed) proc.kill('SIGTERM');
        } catch {
          // ignore
        }
      }, 1500);
    }

    this.cleanupRuntime();

    if (tempPath) {
      setTimeout(() => {
        if (fs.existsSync(tempPath)) {
          fs.unlink(tempPath, () => {});
        }
      }, 600);
    }
  }

  private cleanupRuntime(): void {
    if (this.tickTimer) {
      clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
    if (this.countdownTimer) {
      clearInterval(this.countdownTimer);
      this.countdownTimer = null;
    }
    if (this.borderWindow && !this.borderWindow.isDestroyed()) {
      this.borderWindow.destroy();
    }
    if (this.hudWindow && !this.hudWindow.isDestroyed()) {
      this.hudWindow.destroy();
    }
    this.borderWindow = null;
    this.hudWindow = null;
    this.helperProc = null;
    this.liveState = null;
    this.currentOptions = null;
    this.currentTempMp4Path = null;
    this.currentRecordId = null;
    this.stopPromiseResolver = null;
    this.emitState();
  }

  openPreview(result: RecordingResult): void {
    const existing = this.previewWindows.get(result.id);
    if (existing && !existing.window.isDestroyed()) {
      existing.window.show();
      existing.window.focus();
      return;
    }

    const cursor = screen.getCursorScreenPoint();
    const display = screen.getDisplayNearestPoint(cursor);
    const w = 540;
    const h = 430;
    const x = Math.round(display.workArea.x + display.workArea.width - w - 24);
    const y = Math.round(display.workArea.y + display.workArea.height - h - 24);

    const isMac = process.platform === 'darwin';
    const win = new BrowserWindow({
      x,
      y,
      width: w,
      height: h,
      minWidth: 420,
      minHeight: 340,
      title: 'SnapAura 录屏预览',
      backgroundColor: nativeTheme.shouldUseDarkColors ? '#0b0e14' : '#f5f7fb',
      titleBarStyle: isMac ? 'hiddenInset' : 'default',
      trafficLightPosition: isMac ? { x: 14, y: 14 } : undefined,
      alwaysOnTop: true,
      show: false,
      webPreferences: {
        preload: getPreloadPath(),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
      },
    });

    this.previewWindows.set(result.id, { window: win, result });

    win.once('ready-to-show', () => {
      if (!win.isDestroyed()) {
        win.show();
        win.focus();
      }
    });

    win.on('closed', () => {
      this.previewWindows.delete(result.id);
    });

    win.loadURL(getRendererUrl(`/record-preview?id=${encodeURIComponent(result.id)}`));
  }

  openPreviewFromHistory(item: HistoryItem): void {
    if (item.mediaType !== 'video' && item.mediaType !== 'gif') return;
    this.openPreview({
      id: item.id,
      filePath: item.filePath,
      mediaUrl: item.mediaUrl ?? `snapaura-media://history/${path.basename(item.filePath)}`,
      format: item.mediaType === 'gif' ? 'gif' : 'mp4',
      width: item.width,
      height: item.height,
      durationSec: item.durationSec ?? 0,
      sizeBytes: item.sizeBytes ?? (fs.existsSync(item.filePath) ? fs.statSync(item.filePath).size : 0),
      createdAt: item.createdAt,
      sourceApp: item.sourceApp,
    });
  }

  getPreviewResult(id: string): RecordingResult | null {
    return this.previewWindows.get(id)?.result ?? null;
  }

  async copyFile(filePath: string): Promise<boolean> {
    return getPlatformAdapter().copyFileToClipboard(filePath);
  }

  async saveAs(filePath: string, format: 'mp4' | 'gif'): Promise<{ saved: boolean; filePath?: string }> {
    if (!fs.existsSync(filePath)) return { saved: false };
    const settings = this.settingsStore.get();
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const res = await dialog.showSaveDialog({
      title: format === 'gif' ? '另存为 GIF 动图' : '另存为 MP4 视频',
      defaultPath: path.join(settings.autoSaveDir || os.homedir(), `SnapAura_Rec_${stamp}.${format}`),
      filters:
        format === 'gif'
          ? [{ name: 'GIF Image', extensions: ['gif'] }]
          : [{ name: 'MP4 Video', extensions: ['mp4'] }],
    });
    if (res.canceled || !res.filePath) return { saved: false };
    fs.copyFileSync(filePath, res.filePath);
    return { saved: true, filePath: res.filePath };
  }

  async exportToGif(mp4Path: string): Promise<{ saved: boolean; filePath?: string; sizeBytes?: number }> {
    if (!fs.existsSync(mp4Path)) return { saved: false };
    const settings = this.settingsStore.get();
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const res = await dialog.showSaveDialog({
      title: '导出为 GIF 动图',
      defaultPath: path.join(settings.autoSaveDir || os.homedir(), `SnapAura_${stamp}.gif`),
      filters: [{ name: 'GIF Image', extensions: ['gif'] }],
    });
    if (res.canceled || !res.filePath) return { saved: false };
    const gifRes = await getPlatformAdapter().convertVideoToGif(mp4Path, res.filePath, 12, 900);
    return { saved: true, filePath: gifRes.filePath, sizeBytes: gifRes.sizeBytes };
  }

  revealFile(filePath: string): boolean {
    if (fs.existsSync(filePath)) {
      shell.showItemInFolder(filePath);
      return true;
    }
    return false;
  }

  deleteRecording(id: string): boolean {
    const preview = this.previewWindows.get(id);
    if (preview && !preview.window.isDestroyed()) {
      preview.window.close();
    }
    this.previewWindows.delete(id);
    return this.historyManager.delete(id);
  }
}
