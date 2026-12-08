import { BrowserWindow, app, screen } from 'electron';
import type { CaptureMode, CaptureSessionPayload, DetectedWindow } from '../shared/types';
import { getPlatformAdapter } from './platform';
import type { SettingsStore } from './store';
import { generateId, getPreloadPath, getRendererUrl } from './utils';

interface ActiveOverlay {
  window: BrowserWindow;
  payload: CaptureSessionPayload;
}

export class CaptureManager {
  private overlays = new Map<string, ActiveOverlay>();
  private currentSessionId: string | null = null;
  private isStarting = false;

  constructor(private settingsStore: SettingsStore) {}

  isActive(): boolean {
    return this.overlays.size > 0 || this.isStarting;
  }

  async startCapture(mode: CaptureMode = 'standard'): Promise<void> {
    if (this.isStarting) return;
    if (this.overlays.size > 0) {
      this.closeAll();
    }

    this.isStarting = true;
    const adapter = getPlatformAdapter();
    const settings = this.settingsStore.get();
    const sessionId = generateId('sess');
    this.currentSessionId = sessionId;

    try {
      const displays = screen.getAllDisplays();
      const cursorPoint = screen.getCursorScreenPoint();
      const primaryCursorDisplay = screen.getDisplayNearestPoint(cursorPoint);

      // Capture all displays and fetch visible window bounds in parallel
      const [captures, windows] = await Promise.all([
        Promise.all(
          displays.map(async (display) => {
            const shot = await adapter.captureDisplay(display, displays.length);
            return { display, shot };
          })
        ),
        settings.autoDetectWindows
          ? adapter.listWindows(process.pid)
          : Promise.resolve<DetectedWindow[]>([]),
      ]);

      // Abort if another session superseded us
      if (this.currentSessionId !== sessionId) return;

      for (const { display, shot } of captures) {
        const key = `${sessionId}:${display.id}`;
        const localWindows = windows
          .filter((w) => {
            const b = w.bounds;
            const d = display.bounds;
            return (
              b.x + b.width > d.x &&
              b.x < d.x + d.width &&
              b.y + b.height > d.y &&
              b.y < d.y + d.height
            );
          })
          .map((w) => ({
            ...w,
            bounds: {
              x: Math.max(0, w.bounds.x - display.bounds.x),
              y: Math.max(0, w.bounds.y - display.bounds.y),
              width: Math.min(
                display.bounds.width - Math.max(0, w.bounds.x - display.bounds.x),
                w.bounds.width + Math.min(0, w.bounds.x - display.bounds.x)
              ),
              height: Math.min(
                display.bounds.height - Math.max(0, w.bounds.y - display.bounds.y),
                w.bounds.height + Math.min(0, w.bounds.y - display.bounds.y)
              ),
            },
          }))
          .filter((w) => w.bounds.width >= 20 && w.bounds.height >= 20);

        const payload: CaptureSessionPayload = {
          sessionId,
          displayId: display.id,
          displayBounds: display.bounds,
          scaleFactor: display.scaleFactor,
          imageDataUrl: shot.dataUrl,
          imageWidth: shot.width,
          imageHeight: shot.height,
          windows: localWindows,
          mode,
          settings,
        };

        const win = new BrowserWindow({
          x: display.bounds.x,
          y: display.bounds.y,
          width: display.bounds.width,
          height: display.bounds.height,
          frame: false,
          transparent: false,
          backgroundColor: '#000000',
          resizable: false,
          movable: false,
          minimizable: false,
          maximizable: false,
          fullscreenable: false,
          enableLargerThanScreen: true,
          hasShadow: false,
          skipTaskbar: true,
          show: false,
          webPreferences: {
            preload: getPreloadPath(),
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: false,
          },
        });

        win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
        win.setAlwaysOnTop(true, 'screen-saver', 1);
        win.setBounds(display.bounds);

        this.overlays.set(key, { window: win, payload });

        win.once('ready-to-show', () => {
          if (win.isDestroyed()) return;
          win.setBounds(display.bounds);
          win.show();
          if (display.id === primaryCursorDisplay.id) {
            if (process.platform === 'darwin') {
              app.focus({ steal: true });
            }
            win.focus();
            win.webContents.focus();
          }
        });

        win.on('closed', () => {
          this.overlays.delete(key);
        });

        const url = getRendererUrl(
          `/capture?sessionId=${encodeURIComponent(sessionId)}&displayId=${display.id}`
        );
        await win.loadURL(url);
      }
    } catch (err) {
      console.error('[CaptureManager] Failed to start capture:', err);
      this.closeAll();
      throw err;
    } finally {
      this.isStarting = false;
    }
  }

  getSessionPayload(sessionId: string, displayId: number): CaptureSessionPayload | null {
    const entry = this.overlays.get(`${sessionId}:${displayId}`);
    return entry?.payload ?? null;
  }

  closeAll(): void {
    this.currentSessionId = null;
    for (const { window } of this.overlays.values()) {
      if (!window.isDestroyed()) {
        window.destroy();
      }
    }
    this.overlays.clear();
  }
}
