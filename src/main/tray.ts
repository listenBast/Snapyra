import { Menu, Tray, app, nativeImage } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import type { PinSummary, RecordingLiveState } from '../shared/types';

export interface TrayCallbacks {
  onCapture: () => void;
  onRecord: () => void;
  onRecordPauseResume: () => void;
  onRecordStop: () => void;
  onRecordCancel: () => void;
  onQuickOcr: () => void;
  onPinClipboard: () => void;
  onToggleAllPins: () => void;
  onDisableClickThrough: () => void;
  onCloseAllPins: () => void;
  onOpenDashboard: () => void;
  onQuit: () => void;
}

function createFallbackTrayIcon(): Electron.NativeImage {
  // Crisp 18x18 monochrome SVG rendered via data URL fallback or build asset
  const iconCandidates =
    process.platform === 'darwin'
      ? [
          path.join(app.getAppPath(), 'build', 'trayTemplate.png'),
          path.join(process.resourcesPath ?? '', 'trayTemplate.png'),
        ]
      : [
          path.join(app.getAppPath(), 'build', 'icon.png'),
          path.join(process.resourcesPath ?? '', 'icon.png'),
        ];

  for (const candidate of iconCandidates) {
    if (fs.existsSync(candidate)) {
      const img = nativeImage.createFromPath(candidate);
      if (!img.isEmpty()) {
        if (process.platform === 'darwin') {
          img.setTemplateImage(true);
        }
        return img.resize({ width: 18, height: 18 });
      }
    }
  }

  // Pure procedural 18x18 bitmap icon (camera viewfinder corners + center dot)
  const size = 18;
  const buf = Buffer.alloc(size * size * 4, 0);
  const setPx = (x: number, y: number, a = 255) => {
    if (x < 0 || y < 0 || x >= size || y >= size) return;
    const idx = (y * size + x) * 4;
    buf[idx] = 0;
    buf[idx + 1] = 0;
    buf[idx + 2] = 0;
    buf[idx + 3] = a;
  };
  const drawRect = (x: number, y: number, w: number, h: number) => {
    for (let dy = 0; dy < h; dy++) {
      for (let dx = 0; dx < w; dx++) setPx(x + dx, y + dy);
    }
  };
  // Four viewfinder brackets
  drawRect(2, 2, 5, 2);
  drawRect(2, 2, 2, 5);
  drawRect(11, 2, 5, 2);
  drawRect(14, 2, 2, 5);
  drawRect(2, 14, 5, 2);
  drawRect(2, 11, 2, 5);
  drawRect(11, 14, 5, 2);
  drawRect(14, 11, 2, 5);
  // Center focus diamond
  drawRect(7, 7, 4, 4);

  const img = nativeImage.createFromBitmap(buf, { width: size, height: size });
  if (process.platform === 'darwin') {
    img.setTemplateImage(true);
  }
  return img;
}

export class TrayManager {
  private tray: Tray | null = null;
  private latestPins: PinSummary[] = [];
  private latestRecording: RecordingLiveState | null = null;

  constructor(private callbacks: TrayCallbacks) {}

  init(): void {
    if (this.tray) return;
    const icon = createFallbackTrayIcon();
    this.tray = new Tray(icon);
    this.tray.setToolTip('SnapAura');
    this.rebuildMenu();

    if (process.platform === 'win32') {
      this.tray.on('click', () => this.callbacks.onCapture());
      this.tray.on('double-click', () => this.callbacks.onOpenDashboard());
    }
  }

  updateMenu(pins: PinSummary[]): void {
    this.latestPins = pins;
    this.rebuildMenu();
  }

  updateRecordingState(state: RecordingLiveState | null): void {
    const prevStatus = this.latestRecording?.status ?? null;
    const nextStatus = state?.status ?? null;
    this.latestRecording = state;
    if (this.tray && process.platform === 'darwin') {
      if (state && (state.status === 'recording' || state.status === 'paused')) {
        const m = String(Math.floor(state.elapsedSec / 60)).padStart(2, '0');
        const s = String(state.elapsedSec % 60).padStart(2, '0');
        this.tray.setTitle(state.status === 'paused' ? ` ⏸ ${m}:${s}` : ` ● ${m}:${s}`);
      } else if (state && state.status === 'countdown') {
        this.tray.setTitle(` ${state.countdownRemaining ?? ''}…`);
      } else if (state && state.status === 'processing') {
        this.tray.setTitle(' 保存中…');
      } else {
        this.tray.setTitle('');
      }
    }
    if (prevStatus !== nextStatus) {
      this.rebuildMenu();
    }
  }

  private rebuildMenu(): void {
    if (!this.tray) return;
    const pins = this.latestPins;
    const rec = this.latestRecording;
    const isMac = process.platform === 'darwin';
    const mod = isMac ? '⌘⇧' : 'Ctrl+Shift+';
    const hasClickThrough = pins.some((p) => p.clickThrough);

    const recItems: Electron.MenuItemConstructorOptions[] = rec
      ? [
          {
            label: `⏹ 停止录屏并保存 (${mod}R)`,
            click: () => this.callbacks.onRecordStop(),
          },
          {
            label: rec.status === 'paused' ? '▶ 继续录屏' : '⏸ 暂停录屏',
            enabled: rec.status === 'recording' || rec.status === 'paused',
            click: () => this.callbacks.onRecordPauseResume(),
          },
          {
            label: '✕ 放弃本次录屏',
            click: () => this.callbacks.onRecordCancel(),
          },
          { type: 'separator' },
        ]
      : [
          {
            label: `截屏 (F1 / ${mod}A)`,
            click: () => this.callbacks.onCapture(),
          },
          {
            label: `录屏 (${mod}R)`,
            click: () => this.callbacks.onRecord(),
          },
          {
            label: `OCR 识字 (${mod}O)`,
            click: () => this.callbacks.onQuickOcr(),
          },
          { type: 'separator' },
        ];

    const template: Electron.MenuItemConstructorOptions[] = [
      ...recItems,
      {
        label: `从剪贴板贴图 (F3 / ${mod}P)`,
        click: () => this.callbacks.onPinClipboard(),
      },
      {
        label: `显示 / 隐藏全部贴图 (${pins.length})`,
        enabled: pins.length > 0,
        click: () => this.callbacks.onToggleAllPins(),
      },
      ...(hasClickThrough
        ? [
            {
              label: '解除所有贴图鼠标穿透',
              click: () => this.callbacks.onDisableClickThrough(),
            },
          ]
        : []),
      {
        label: '关闭全部贴图',
        enabled: pins.length > 0,
        click: () => this.callbacks.onCloseAllPins(),
      },
      { type: 'separator' },
      {
        label: `打开主面板 (${mod}D)`,
        click: () => this.callbacks.onOpenDashboard(),
      },
      { type: 'separator' },
      {
        label: '退出 SnapAura',
        click: () => this.callbacks.onQuit(),
      },
    ];

    this.tray.setContextMenu(Menu.buildFromTemplate(template));
  }

  destroy(): void {
    this.tray?.destroy();
    this.tray = null;
  }
}
