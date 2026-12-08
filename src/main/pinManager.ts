import { BrowserWindow, Menu, clipboard, dialog, nativeImage, screen } from 'electron';
import fs from 'node:fs';
import { parseColorString } from '../shared/color';
import { PIN_GROUPS } from '../shared/defaults';
import { IPC } from '../shared/ipc';
import type { PinPayload, PinSummary } from '../shared/types';
import type { HistoryManager } from './historyManager';
import type { SettingsStore } from './store';
import {
  bufferToDataUrl,
  copyImageDataUrlToClipboard,
  dataUrlToBuffer,
  formatTimestampFilename,
  generateId,
  getPreloadPath,
  getRendererUrl,
} from './utils';

interface ManagedPin {
  window: BrowserWindow;
  payload: PinPayload;
  visible: boolean;
  savedBoundsBeforeThumb?: Electron.Rectangle;
  baseWidth: number;
  baseHeight: number;
  thumbnailDataUrl?: string;
}

export class PinManager {
  private pins = new Map<string, ManagedPin>();
  private allHidden = false;
  private listeners = new Set<() => void>();

  constructor(
    private settingsStore: SettingsStore,
    private historyManager: HistoryManager
  ) {}

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private notify(): void {
    for (const fn of this.listeners) {
      try {
        fn();
      } catch {
        // ignore
      }
    }
  }

  listSummaries(): PinSummary[] {
    return Array.from(this.pins.values()).map((p) => ({
      id: p.payload.id,
      kind: p.payload.kind,
      group: p.payload.group,
      width: p.payload.width,
      height: p.payload.height,
      zoom: p.payload.zoom,
      opacity: p.payload.opacity,
      thumbnailMode: p.payload.thumbnailMode,
      clickThrough: p.payload.clickThrough,
      visible: p.visible,
      createdAt: p.payload.createdAt,
      previewText: p.payload.textContent?.slice(0, 120),
      colorValue: p.payload.colorValue,
      thumbnailDataUrl: p.thumbnailDataUrl,
    }));
  }

  getPayload(id: string): PinPayload | null {
    return this.pins.get(id)?.payload ?? null;
  }

  createImagePin(params: {
    imageDataUrl: string;
    width: number;
    height: number;
    scaleFactor?: number;
    x?: number;
    y?: number;
    sourceApp?: string;
  }): string {
    const settings = this.settingsStore.get();
    const scaleFactor = params.scaleFactor ?? 1;
    // Window logical size
    const logicalW = Math.max(80, Math.round(params.width / scaleFactor));
    const logicalH = Math.max(60, Math.round(params.height / scaleFactor));

    const cursor = screen.getCursorScreenPoint();
    const display = screen.getDisplayNearestPoint(cursor);
    const maxW = Math.round(display.workArea.width * 0.85);
    const maxH = Math.round(display.workArea.height * 0.85);

    let initZoom = 1;
    if (logicalW > maxW || logicalH > maxH) {
      initZoom = Math.min(maxW / logicalW, maxH / logicalH);
    }

    const winW = Math.max(80, Math.round(logicalW * initZoom));
    const winH = Math.max(60, Math.round(logicalH * initZoom));

    const x =
      params.x !== undefined
        ? Math.round(params.x)
        : Math.round(display.workArea.x + (display.workArea.width - winW) / 2);
    const y =
      params.y !== undefined
        ? Math.round(params.y)
        : Math.round(display.workArea.y + (display.workArea.height - winH) / 2);

    const id = generateId('pin');
    const payload: PinPayload = {
      id,
      kind: 'image',
      group: PIN_GROUPS[0],
      imageDataUrl: params.imageDataUrl,
      width: logicalW,
      height: logicalH,
      scaleFactor,
      zoom: initZoom,
      opacity: 1,
      rotation: 0,
      flipX: false,
      flipY: false,
      thumbnailMode: false,
      clickThrough: false,
      showShadow: settings.defaultPinShadow,
      createdAt: Date.now(),
      sourceApp: params.sourceApp,
    };

    // Build compact thumbnail for Dashboard active pins panel
    let thumbDataUrl: string | undefined;
    try {
      const img = nativeImage.createFromBuffer(dataUrlToBuffer(params.imageDataUrl));
      const t = img.resize({ width: Math.min(180, img.getSize().width || 180) });
      thumbDataUrl = bufferToDataUrl(t.toJPEG(75), 'image/jpeg');
    } catch {
      // optional
    }

    return this.spawnPinWindow(payload, x, y, winW, winH, thumbDataUrl);
  }

  createTextPin(text: string): string {
    const settings = this.settingsStore.get();
    const lines = text.split('\n');
    const longest = Math.max(...lines.map((l) => l.length), 18);
    const winW = Math.min(560, Math.max(260, longest * 9 + 48));
    const winH = Math.min(440, Math.max(120, lines.length * 24 + 74));

    const cursor = screen.getCursorScreenPoint();
    const display = screen.getDisplayNearestPoint(cursor);
    const x = Math.round(
      Math.min(
        display.workArea.x + display.workArea.width - winW - 20,
        Math.max(display.workArea.x + 20, cursor.x - winW / 2)
      )
    );
    const y = Math.round(
      Math.min(
        display.workArea.y + display.workArea.height - winH - 20,
        Math.max(display.workArea.y + 20, cursor.y - 40)
      )
    );

    const id = generateId('pin');
    const payload: PinPayload = {
      id,
      kind: 'text',
      group: PIN_GROUPS[0],
      textContent: text,
      width: winW,
      height: winH,
      scaleFactor: 1,
      zoom: 1,
      opacity: 0.96,
      rotation: 0,
      flipX: false,
      flipY: false,
      thumbnailMode: false,
      clickThrough: false,
      showShadow: settings.defaultPinShadow,
      createdAt: Date.now(),
    };

    return this.spawnPinWindow(payload, x, y, winW, winH);
  }

  createColorPin(colorStr: string): string {
    const settings = this.settingsStore.get();
    const winW = 260;
    const winH = 180;
    const cursor = screen.getCursorScreenPoint();
    const display = screen.getDisplayNearestPoint(cursor);
    const x = Math.round(
      Math.min(
        display.workArea.x + display.workArea.width - winW - 20,
        Math.max(display.workArea.x + 20, cursor.x - winW / 2)
      )
    );
    const y = Math.round(
      Math.min(
        display.workArea.y + display.workArea.height - winH - 20,
        Math.max(display.workArea.y + 20, cursor.y - 40)
      )
    );

    const id = generateId('pin');
    const payload: PinPayload = {
      id,
      kind: 'color',
      group: PIN_GROUPS[0],
      colorValue: colorStr,
      width: winW,
      height: winH,
      scaleFactor: 1,
      zoom: 1,
      opacity: 1,
      rotation: 0,
      flipX: false,
      flipY: false,
      thumbnailMode: false,
      clickThrough: false,
      showShadow: settings.defaultPinShadow,
      createdAt: Date.now(),
    };

    return this.spawnPinWindow(payload, x, y, winW, winH);
  }

  createPinFromClipboard(): { created: boolean; kind?: string; id?: string; reason?: string } {
    const img = clipboard.readImage();
    if (!img.isEmpty()) {
      const size = img.getSize();
      const png = img.toPNG();
      const dataUrl = bufferToDataUrl(png, 'image/png');
      const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
      // Heuristic: if clipboard image is very large, scale down gracefully on Retina
      const scaleFactor = size.width > display.workArea.width ? display.scaleFactor : 1;
      const id = this.createImagePin({
        imageDataUrl: dataUrl,
        width: size.width,
        height: size.height,
        scaleFactor,
      });
      return { created: true, kind: 'image', id };
    }

    const text = clipboard.readText()?.trim();
    if (text) {
      const parsedColor = parseColorString(text);
      if (parsedColor) {
        const id = this.createColorPin(parsedColor.hex);
        return { created: true, kind: 'color', id };
      }
      const id = this.createTextPin(text);
      return { created: true, kind: 'text', id };
    }

    // Fallback: re-pin latest screenshot from history
    const latest = this.historyManager.getLatest();
    if (latest) {
      const dataUrl = this.historyManager.getImageDataUrl(latest.id);
      if (dataUrl) {
        const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
        const id = this.createImagePin({
          imageDataUrl: dataUrl,
          width: latest.width,
          height: latest.height,
          scaleFactor: display.scaleFactor,
          sourceApp: latest.sourceApp,
        });
        return { created: true, kind: 'image', id };
      }
    }

    return { created: false, reason: '剪贴板为空，且暂无历史截图可贴图' };
  }

  private spawnPinWindow(
    payload: PinPayload,
    x: number,
    y: number,
    width: number,
    height: number,
    thumbnailDataUrl?: string
  ): string {
    const win = new BrowserWindow({
      x,
      y,
      width,
      height,
      minWidth: 56,
      minHeight: 56,
      frame: false,
      transparent: true,
      hasShadow: payload.showShadow,
      resizable: true,
      maximizable: false,
      minimizable: false,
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

    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    win.setAlwaysOnTop(true, 'floating', 1);
    win.setOpacity(payload.opacity);

    const managed: ManagedPin = {
      window: win,
      payload,
      visible: true,
      baseWidth: payload.width,
      baseHeight: payload.height,
      thumbnailDataUrl,
    };

    this.pins.set(payload.id, managed);

    win.once('ready-to-show', () => {
      if (!win.isDestroyed()) {
        win.show();
      }
    });

    win.on('closed', () => {
      this.pins.delete(payload.id);
      this.notify();
    });

    win.loadURL(getRendererUrl(`/pin?id=${encodeURIComponent(payload.id)}`));
    this.notify();
    return payload.id;
  }

  moveBy(id: string, dx: number, dy: number): void {
    const pin = this.pins.get(id);
    if (!pin || pin.window.isDestroyed()) return;
    const b = pin.window.getBounds();
    pin.window.setBounds({
      x: Math.round(b.x + dx),
      y: Math.round(b.y + dy),
      width: b.width,
      height: b.height,
    });
  }

  setZoom(id: string, zoom: number): PinPayload | null {
    const pin = this.pins.get(id);
    if (!pin || pin.window.isDestroyed() || pin.payload.thumbnailMode) return null;

    const clamped = Math.max(0.2, Math.min(5, Number(zoom.toFixed(3))));
    pin.payload.zoom = clamped;

    const isRotated90 = Math.abs(pin.payload.rotation % 180) === 90;
    const refW = isRotated90 ? pin.baseHeight : pin.baseWidth;
    const refH = isRotated90 ? pin.baseWidth : pin.baseHeight;

    const newW = Math.max(64, Math.round(refW * clamped));
    const newH = Math.max(48, Math.round(refH * clamped));

    const b = pin.window.getBounds();
    const cx = b.x + b.width / 2;
    const cy = b.y + b.height / 2;

    pin.window.setBounds({
      x: Math.round(cx - newW / 2),
      y: Math.round(cy - newH / 2),
      width: newW,
      height: newH,
    });

    this.emitPinState(pin);
    return pin.payload;
  }

  setOpacity(id: string, opacity: number): PinPayload | null {
    const pin = this.pins.get(id);
    if (!pin || pin.window.isDestroyed()) return null;
    const clamped = Math.max(0.15, Math.min(1, Number(opacity.toFixed(2))));
    pin.payload.opacity = clamped;
    pin.window.setOpacity(clamped);
    this.emitPinState(pin);
    return pin.payload;
  }

  toggleThumbnail(id: string): PinPayload | null {
    const pin = this.pins.get(id);
    if (!pin || pin.window.isDestroyed()) return null;

    const b = pin.window.getBounds();
    if (!pin.payload.thumbnailMode) {
      pin.savedBoundsBeforeThumb = { ...b };
      pin.payload.thumbnailMode = true;
      pin.window.setBounds({
        x: b.x,
        y: b.y,
        width: 76,
        height: 76,
      });
    } else {
      pin.payload.thumbnailMode = false;
      const prev = pin.savedBoundsBeforeThumb;
      pin.window.setBounds({
        x: b.x,
        y: b.y,
        width: prev?.width ?? Math.round(pin.baseWidth * pin.payload.zoom),
        height: prev?.height ?? Math.round(pin.baseHeight * pin.payload.zoom),
      });
    }

    this.emitPinState(pin);
    return pin.payload;
  }

  toggleClickThrough(id: string, forceValue?: boolean): PinPayload | null {
    const pin = this.pins.get(id);
    if (!pin || pin.window.isDestroyed()) return null;
    const next = forceValue !== undefined ? forceValue : !pin.payload.clickThrough;
    pin.payload.clickThrough = next;
    pin.window.setIgnoreMouseEvents(next, { forward: true });
    this.emitPinState(pin);
    return pin.payload;
  }

  copyPinImage(id: string): boolean {
    const pin = this.pins.get(id);
    if (!pin || !pin.payload.imageDataUrl) return false;
    const s = this.settingsStore.get();
    copyImageDataUrlToClipboard(pin.payload.imageDataUrl, pin.payload.scaleFactor, s.retinaExport);
    return true;
  }

  updateImage(id: string, imageDataUrl: string): PinPayload | null {
    const pin = this.pins.get(id);
    if (!pin || pin.window.isDestroyed()) return null;
    pin.payload.imageDataUrl = imageDataUrl;
    try {
      const img = nativeImage.createFromBuffer(dataUrlToBuffer(imageDataUrl));
      const t = img.resize({ width: Math.min(180, img.getSize().width || 180) });
      pin.thumbnailDataUrl = bufferToDataUrl(t.toJPEG(75), 'image/jpeg');
    } catch {
      // ignore
    }
    this.emitPinState(pin);
    return pin.payload;
  }

  updateState(id: string, patch: Partial<PinPayload>): PinPayload | null {
    const pin = this.pins.get(id);
    if (!pin || pin.window.isDestroyed()) return null;

    const prevRotated90 = Math.abs(pin.payload.rotation % 180) === 90;
    Object.assign(pin.payload, patch);
    const nextRotated90 = Math.abs(pin.payload.rotation % 180) === 90;

    if (prevRotated90 !== nextRotated90 && !pin.payload.thumbnailMode) {
      const b = pin.window.getBounds();
      const cx = b.x + b.width / 2;
      const cy = b.y + b.height / 2;
      pin.window.setBounds({
        x: Math.round(cx - b.height / 2),
        y: Math.round(cy - b.width / 2),
        width: b.height,
        height: b.width,
      });
    }

    if (patch.showShadow !== undefined) {
      pin.window.setHasShadow(patch.showShadow);
    }

    this.emitPinState(pin);
    return pin.payload;
  }

  showContextMenu(id: string): void {
    const pin = this.pins.get(id);
    if (!pin || pin.window.isDestroyed()) return;
    const p = pin.payload;

    const template: Electron.MenuItemConstructorOptions[] = [];

    if (p.kind === 'image' && p.imageDataUrl) {
      template.push(
        {
          label: '复制图片 (⌘C)',
          click: () => {
            if (p.imageDataUrl) {
              const s = this.settingsStore.get();
              copyImageDataUrlToClipboard(p.imageDataUrl, p.scaleFactor, s.retinaExport);
            }
          },
        },
        {
          label: '另存为图片 (⌘S)',
          click: async () => {
            if (!p.imageDataUrl) return;
            const res = await dialog.showSaveDialog(pin.window, {
              defaultPath: formatTimestampFilename('png'),
              filters: [{ name: 'PNG Image', extensions: ['png'] }],
            });
            if (!res.canceled && res.filePath) {
              fs.writeFileSync(res.filePath, dataUrlToBuffer(p.imageDataUrl));
            }
          },
        },
        { type: 'separator' },
        {
          label: '在贴图上标注 (E)',
          click: () => pin.window.webContents.send(IPC.PIN_CMD_FROM_MENU, 'toggle-annotate'),
        },
        {
          label: 'OCR 识字 (O)',
          click: () => pin.window.webContents.send(IPC.PIN_CMD_FROM_MENU, 'run-ocr'),
        },
        { type: 'separator' },
        {
          label: '顺时针旋转 90° (R)',
          click: () => this.updateState(id, { rotation: (p.rotation + 90) % 360 }),
        },
        {
          label: '水平翻转 (H)',
          click: () => this.updateState(id, { flipX: !p.flipX }),
        },
        {
          label: '垂直翻转 (V)',
          click: () => this.updateState(id, { flipY: !p.flipY }),
        }
      );
    } else if (p.kind === 'text' && p.textContent) {
      template.push({
        label: '复制文本',
        click: () => clipboard.writeText(p.textContent ?? ''),
      });
    } else if (p.kind === 'color' && p.colorValue) {
      template.push({
        label: `复制色值 ${p.colorValue}`,
        click: () => clipboard.writeText(p.colorValue ?? ''),
      });
    }

    template.push(
      { type: 'separator' },
      {
        label: p.thumbnailMode ? '还原尺寸 (双击)' : '缩略图模式 (双击)',
        click: () => this.toggleThumbnail(id),
      },
      {
        label: '重置缩放为 100%',
        click: () => this.setZoom(id, 1),
      },
      {
        label: '透明度',
        submenu: [1, 0.85, 0.7, 0.5, 0.3].map((op) => ({
          label: `${Math.round(op * 100)}%`,
          type: 'radio',
          checked: Math.abs(p.opacity - op) < 0.06,
          click: () => this.setOpacity(id, op),
        })),
      },
      {
        label: '分组',
        submenu: PIN_GROUPS.map((g) => ({
          label: g,
          type: 'radio',
          checked: p.group === g,
          click: () => this.updateState(id, { group: g }),
        })),
      },
      {
        label: p.showShadow ? '隐藏阴影' : '显示阴影',
        click: () => this.updateState(id, { showShadow: !p.showShadow }),
      },
      {
        label: p.clickThrough ? '关闭鼠标穿透' : '开启鼠标穿透 (X)',
        click: () => this.toggleClickThrough(id),
      },
      { type: 'separator' },
      {
        label: '销毁此贴图 (Esc)',
        click: () => this.closePin(id),
      }
    );

    const menu = Menu.buildFromTemplate(template);
    menu.popup({ window: pin.window });
  }

  focusPin(id: string): void {
    const pin = this.pins.get(id);
    if (!pin || pin.window.isDestroyed()) return;
    if (!pin.visible) {
      pin.window.show();
      pin.visible = true;
    }
    pin.window.focus();
    this.notify();
  }

  closePin(id: string): void {
    const pin = this.pins.get(id);
    if (!pin) return;
    if (!pin.window.isDestroyed()) {
      pin.window.close();
    }
    this.pins.delete(id);
    this.notify();
  }

  toggleAllPins(): boolean {
    if (this.pins.size === 0) return false;
    this.allHidden = !this.allHidden;
    for (const pin of this.pins.values()) {
      if (pin.window.isDestroyed()) continue;
      if (this.allHidden) {
        pin.window.hide();
        pin.visible = false;
      } else {
        pin.window.showInactive();
        pin.visible = true;
      }
    }
    this.notify();
    return !this.allHidden;
  }

  disableAllClickThrough(): void {
    for (const [id, pin] of this.pins.entries()) {
      if (pin.payload.clickThrough) {
        this.toggleClickThrough(id, false);
      }
    }
  }

  closeAllPins(): void {
    for (const pin of this.pins.values()) {
      if (!pin.window.isDestroyed()) {
        pin.window.close();
      }
    }
    this.pins.clear();
    this.notify();
  }

  private emitPinState(pin: ManagedPin): void {
    if (!pin.window.isDestroyed()) {
      pin.window.webContents.send(IPC.PIN_STATE_CHANGED, pin.payload);
    }
    this.notify();
  }
}
