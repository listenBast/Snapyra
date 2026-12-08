import {
  BrowserWindow,
  Notification,
  app,
  clipboard,
  dialog,
  ipcMain,
  nativeImage,
  nativeTheme,
  net,
  protocol,
  shell,
} from 'electron';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { IPC } from '../shared/ipc';
import type {
  AppSettings,
  CaptureMode,
  StartRecordingOptions,
  SystemInfo,
} from '../shared/types';
import { CaptureManager } from './captureManager';
import { HistoryManager } from './historyManager';
import { PinManager } from './pinManager';
import { getPlatformAdapter } from './platform';
import { RecordingManager } from './recordingManager';
import { ShortcutManager } from './shortcuts';
import { SettingsStore } from './store';
import { TrayManager } from './tray';
import {
  copyImageDataUrlToClipboard,
  dataUrlToBuffer,
  formatTimestampFilename,
  getPreloadPath,
  getRendererUrl,
} from './utils';

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'snapaura-media',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
    },
  },
]);

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
}

let dashboardWindow: BrowserWindow | null = null;
let isQuitting = false;

let settingsStore: SettingsStore;
let historyManager: HistoryManager;
let captureManager: CaptureManager;
let pinManager: PinManager;
let recordingManager: RecordingManager;
let shortcutManager: ShortcutManager;
let trayManager: TrayManager;

function showNotification(title: string, body: string): void {
  if (Notification.isSupported()) {
    new Notification({ title, body, silent: true }).show();
  }
}

function resolveTheme(): 'light' | 'dark' {
  return nativeTheme.shouldUseDarkColors ? 'dark' : 'light';
}

function broadcastTheme(): void {
  const resolved = resolveTheme();
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.webContents.send(IPC.THEME_CHANGED, resolved);
    }
  }
}

function applyTheme(theme: AppSettings['theme']): void {
  nativeTheme.themeSource = theme;
  broadcastTheme();
}

function syncDockVisibility(): void {
  if (process.platform !== 'darwin' || !app.dock) return;
  const settings = settingsStore.get();
  const dashVisible = Boolean(
    dashboardWindow && !dashboardWindow.isDestroyed() && dashboardWindow.isVisible()
  );
  if (settings.hideDockWhenClosed && !dashVisible) {
    app.dock.hide();
  } else {
    app.dock.show();
  }
}

function applyLoginItemSettings(settings: AppSettings): void {
  if (!app.isPackaged) return;
  try {
    app.setLoginItemSettings({
      openAtLogin: settings.launchAtLogin,
      openAsHidden: true,
      args: ['--hidden'],
    });
  } catch (err) {
    console.error('[Main] Failed to apply login item settings:', err);
  }
}

function getOrCreateDashboard(show = true): BrowserWindow {
  if (dashboardWindow && !dashboardWindow.isDestroyed()) {
    if (show) {
      if (process.platform === 'darwin' && app.dock) {
        app.dock.show();
      }
      if (dashboardWindow.isMinimized()) dashboardWindow.restore();
      dashboardWindow.show();
      dashboardWindow.focus();
    }
    return dashboardWindow;
  }

  const isMac = process.platform === 'darwin';
  dashboardWindow = new BrowserWindow({
    width: 1080,
    height: 720,
    minWidth: 860,
    minHeight: 560,
    title: 'SnapAura',
    backgroundColor: resolveTheme() === 'light' ? '#f5f7fb' : '#0b0e14',
    titleBarStyle: isMac ? 'hiddenInset' : 'default',
    trafficLightPosition: isMac ? { x: 14, y: 14 } : undefined,
    show: false,
    webPreferences: {
      preload: getPreloadPath(),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  dashboardWindow.once('ready-to-show', () => {
    if (show && dashboardWindow && !dashboardWindow.isDestroyed()) {
      if (process.platform === 'darwin' && app.dock) {
        app.dock.show();
      }
      dashboardWindow.show();
      dashboardWindow.focus();
    }
  });

  dashboardWindow.on('closed', () => {
    dashboardWindow = null;
    syncDockVisibility();
  });

  dashboardWindow.loadURL(getRendererUrl('/dashboard'));
  return dashboardWindow;
}

function broadcastToDashboard(channel: string, payload?: unknown): void {
  if (dashboardWindow && !dashboardWindow.isDestroyed()) {
    dashboardWindow.webContents.send(channel, payload);
  }
}

async function triggerCapture(mode: CaptureMode = 'standard', hideDashboard = false): Promise<void> {
  let hidDash = false;
  if (hideDashboard && dashboardWindow && !dashboardWindow.isDestroyed() && dashboardWindow.isVisible()) {
    dashboardWindow.hide();
    hidDash = true;
    await new Promise((r) => setTimeout(r, 140));
  }

  try {
    await captureManager.startCapture(mode);
  } catch (err) {
    console.error('[Main] Capture failed:', err);
    showNotification('截屏失败', (err as Error).message || '请检查系统屏幕录制权限');
    if (hidDash) {
      getOrCreateDashboard(true);
    }
  }
}

function maybeAutoSave(imageDataUrl: string): string | null {
  const settings = settingsStore.get();
  if (!settings.autoSaveEnabled || !settings.autoSaveDir) return null;
  try {
    fs.mkdirSync(settings.autoSaveDir, { recursive: true });
    const filePath = path.join(
      settings.autoSaveDir,
      formatTimestampFilename(settings.defaultImageFormat)
    );
    const buf = dataUrlToBuffer(imageDataUrl);
    const img = nativeImage.createFromBuffer(buf);
    const outBuf =
      settings.defaultImageFormat === 'jpg'
        ? img.toJPEG(settings.jpgQuality)
        : buf;
    fs.writeFileSync(filePath, outBuf);
    return filePath;
  } catch (err) {
    console.error('[Main] Auto-save failed:', err);
    return null;
  }
}

function registerShortcuts(): void {
  const settings = settingsStore.get();
  shortcutManager.registerAll(settings.shortcuts, {
    onCapture: () => {
      if (recordingManager.isRecording()) {
        void recordingManager.stop();
        return;
      }
      void triggerCapture('standard', false);
    },
    onRecord: () => {
      if (recordingManager.isRecording()) {
        void recordingManager.stop();
        return;
      }
      void triggerCapture('record', false);
    },
    onPin: () => {
      const res = pinManager.createPinFromClipboard();
      if (!res.created && res.reason) {
        showNotification('贴图提示', res.reason);
      }
    },
    onQuickOcr: () => {
      void triggerCapture('ocr', false);
    },
    onToggleAllPins: () => {
      pinManager.toggleAllPins();
    },
    onOpenDashboard: () => {
      getOrCreateDashboard(true);
    },
  });
}

function setupIpc(): void {
  // Capture flow
  ipcMain.handle(IPC.CAPTURE_START, async (_e, mode: CaptureMode = 'standard', hideDashboard = true) => {
    await triggerCapture(mode, hideDashboard);
    return true;
  });

  ipcMain.handle(IPC.CAPTURE_SESSION_READY, (_e, sessionId: string, displayId: number) => {
    return captureManager.getSessionPayload(sessionId, displayId);
  });

  ipcMain.handle(
    IPC.CAPTURE_COMPLETE_COPY,
    (_e, payload: { imageDataUrl: string; scaleFactor: number; sourceApp?: string; ocrText?: string }) => {
      const settings = settingsStore.get();
      copyImageDataUrlToClipboard(payload.imageDataUrl, payload.scaleFactor, settings.retinaExport);
      if (settings.playSound) getPlatformAdapter().playShutterSound();
      maybeAutoSave(payload.imageDataUrl);
      historyManager.add({
        imageDataUrl: payload.imageDataUrl,
        action: 'copy',
        sourceApp: payload.sourceApp,
        ocrText: payload.ocrText,
        maxItems: settings.historyMaxItems,
      });
      captureManager.closeAll();
      return true;
    }
  );

  ipcMain.handle(
    IPC.CAPTURE_COMPLETE_SAVE,
    async (
      _e,
      payload: { imageDataUrl: string; scaleFactor: number; sourceApp?: string; ocrText?: string }
    ) => {
      const settings = settingsStore.get();
      captureManager.closeAll();
      const ext = settings.defaultImageFormat;
      const res = await dialog.showSaveDialog({
        title: '保存截图',
        defaultPath: path.join(
          settings.autoSaveDir || app.getPath('desktop'),
          formatTimestampFilename(ext)
        ),
        filters: [
          { name: 'PNG Image', extensions: ['png'] },
          { name: 'JPEG Image', extensions: ['jpg', 'jpeg'] },
        ],
      });
      if (res.canceled || !res.filePath) return { saved: false };

      const buf = dataUrlToBuffer(payload.imageDataUrl);
      const isJpg = /\.(jpe?g)$/i.test(res.filePath);
      const outBuf = isJpg
        ? nativeImage.createFromBuffer(buf).toJPEG(settings.jpgQuality)
        : buf;
      fs.writeFileSync(res.filePath, outBuf);

      if (settings.playSound) getPlatformAdapter().playShutterSound();
      historyManager.add({
        imageDataUrl: payload.imageDataUrl,
        action: 'save',
        sourceApp: payload.sourceApp,
        ocrText: payload.ocrText,
        maxItems: settings.historyMaxItems,
      });
      return { saved: true, filePath: res.filePath };
    }
  );

  ipcMain.handle(
    IPC.CAPTURE_COMPLETE_PIN,
    (
      _e,
      payload: {
        imageDataUrl: string;
        width: number;
        height: number;
        scaleFactor: number;
        screenX: number;
        screenY: number;
        sourceApp?: string;
        ocrText?: string;
      }
    ) => {
      const settings = settingsStore.get();
      captureManager.closeAll();
      if (settings.playSound) getPlatformAdapter().playShutterSound();
      maybeAutoSave(payload.imageDataUrl);
      historyManager.add({
        imageDataUrl: payload.imageDataUrl,
        action: 'pin',
        sourceApp: payload.sourceApp,
        ocrText: payload.ocrText,
        maxItems: settings.historyMaxItems,
      });
      const pinId = pinManager.createImagePin({
        imageDataUrl: payload.imageDataUrl,
        width: payload.width,
        height: payload.height,
        scaleFactor: payload.scaleFactor,
        x: payload.screenX,
        y: payload.screenY,
        sourceApp: payload.sourceApp,
      });
      return { pinId };
    }
  );

  ipcMain.handle(IPC.CAPTURE_RUN_OCR, async (_e, imageDataUrl: string) => {
    const adapter = getPlatformAdapter();
    const buf = dataUrlToBuffer(imageDataUrl);
    return adapter.recognizeText(buf);
  });

  ipcMain.handle(IPC.CAPTURE_COPY_TEXT, (_e, text: string, closeCapture = false) => {
    clipboard.writeText(text);
    if (closeCapture) {
      captureManager.closeAll();
    }
    return true;
  });

  ipcMain.handle(IPC.CAPTURE_OPEN_URL, (_e, url: string) => {
    if (/^https?:\/\//i.test(url)) {
      shell.openExternal(url);
      return true;
    }
    return false;
  });

  ipcMain.handle(IPC.CAPTURE_CANCEL, () => {
    captureManager.closeAll();
    return true;
  });

  // Screen Recording
  ipcMain.handle(IPC.RECORD_START, async (_e, opts: StartRecordingOptions) => {
    captureManager.closeAll();
    return recordingManager.start(opts);
  });
  ipcMain.handle(IPC.RECORD_PAUSE, () => {
    recordingManager.pause();
    return true;
  });
  ipcMain.handle(IPC.RECORD_RESUME, () => {
    recordingManager.resume();
    return true;
  });
  ipcMain.handle(IPC.RECORD_STOP, async () => {
    return recordingManager.stop();
  });
  ipcMain.handle(IPC.RECORD_CANCEL, async () => {
    await recordingManager.cancel();
    return true;
  });
  ipcMain.handle(IPC.RECORD_GET_STATE, () => recordingManager.getState());
  ipcMain.on(IPC.RECORD_HUD_MOVE_BY, (_e, dx: number, dy: number) => {
    recordingManager.moveHudBy(dx, dy);
  });
  ipcMain.handle(IPC.RECORD_PREVIEW_GET, (_e, id: string) =>
    recordingManager.getPreviewResult(id)
  );
  ipcMain.handle(IPC.RECORD_COPY_FILE, (_e, filePath: string) =>
    recordingManager.copyFile(filePath)
  );
  ipcMain.handle(IPC.RECORD_SAVE_AS, (_e, filePath: string, format: 'mp4' | 'gif') =>
    recordingManager.saveAs(filePath, format)
  );
  ipcMain.handle(IPC.RECORD_EXPORT_GIF, (_e, mp4Path: string) =>
    recordingManager.exportToGif(mp4Path)
  );
  ipcMain.handle(IPC.RECORD_REVEAL_FILE, (_e, filePath: string) =>
    recordingManager.revealFile(filePath)
  );
  ipcMain.handle(IPC.RECORD_DELETE, (_e, id: string) => recordingManager.deleteRecording(id));

  // Pins
  ipcMain.handle(IPC.PIN_CREATE_FROM_CLIPBOARD, () => pinManager.createPinFromClipboard());
  ipcMain.handle(
    IPC.PIN_CREATE_FROM_IMAGE,
    (_e, params: { imageDataUrl: string; width: number; height: number; scaleFactor?: number; sourceApp?: string }) => {
      return { pinId: pinManager.createImagePin(params) };
    }
  );
  ipcMain.handle(IPC.PIN_GET_PAYLOAD, (_e, id: string) => pinManager.getPayload(id));
  ipcMain.handle(IPC.PIN_UPDATE_IMAGE, (_e, id: string, imageDataUrl: string) =>
    pinManager.updateImage(id, imageDataUrl)
  );
  ipcMain.handle(IPC.PIN_COPY_IMAGE, (_e, id: string) => pinManager.copyPinImage(id));
  ipcMain.on(IPC.PIN_MOVE_BY, (_e, id: string, dx: number, dy: number) => {
    pinManager.moveBy(id, dx, dy);
  });
  ipcMain.handle(IPC.PIN_SET_ZOOM, (_e, id: string, zoom: number) => pinManager.setZoom(id, zoom));
  ipcMain.handle(IPC.PIN_SET_OPACITY, (_e, id: string, opacity: number) =>
    pinManager.setOpacity(id, opacity)
  );
  ipcMain.handle(IPC.PIN_TOGGLE_THUMBNAIL, (_e, id: string) => pinManager.toggleThumbnail(id));
  ipcMain.handle(IPC.PIN_TOGGLE_CLICK_THROUGH, (_e, id: string, force?: boolean) =>
    pinManager.toggleClickThrough(id, force)
  );
  ipcMain.handle(IPC.PIN_UPDATE_STATE, (_e, id: string, patch: Record<string, unknown>) =>
    pinManager.updateState(id, patch)
  );
  ipcMain.on(IPC.PIN_SHOW_CONTEXT_MENU, (_e, id: string) => {
    pinManager.showContextMenu(id);
  });
  ipcMain.handle(IPC.PIN_CLOSE, (_e, id: string) => {
    pinManager.closePin(id);
    return true;
  });
  ipcMain.handle(IPC.PIN_LIST, () => pinManager.listSummaries());
  ipcMain.handle(IPC.PIN_FOCUS, (_e, id: string) => {
    pinManager.focusPin(id);
    return true;
  });
  ipcMain.handle(IPC.PIN_TOGGLE_ALL, () => pinManager.toggleAllPins());
  ipcMain.handle(IPC.PIN_CLOSE_ALL, () => {
    pinManager.closeAllPins();
    return true;
  });

  // History
  ipcMain.handle(IPC.HISTORY_LIST, () => historyManager.list());
  ipcMain.handle(IPC.HISTORY_GET_IMAGE, (_e, id: string) => historyManager.getImageDataUrl(id));
  ipcMain.handle(IPC.HISTORY_DELETE, (_e, id: string) => historyManager.delete(id));
  ipcMain.handle(IPC.HISTORY_CLEAR, () => {
    historyManager.clear();
    return true;
  });
  ipcMain.handle(IPC.HISTORY_COPY, async (_e, id: string) => {
    const item = historyManager.getById(id);
    if (!item) return false;
    if (item.mediaType === 'video' || item.mediaType === 'gif') {
      return recordingManager.copyFile(item.filePath);
    }
    const dataUrl = historyManager.getImageDataUrl(id);
    if (!dataUrl) return false;
    copyImageDataUrlToClipboard(dataUrl, 1, true);
    return true;
  });
  ipcMain.handle(IPC.HISTORY_OPEN_RECORDING, (_e, id: string) => {
    const item = historyManager.getById(id);
    if (!item) return false;
    recordingManager.openPreviewFromHistory(item);
    return true;
  });
  ipcMain.handle(IPC.HISTORY_EXPORT_GIF, async (_e, id: string) => {
    const item = historyManager.getById(id);
    if (!item) return { saved: false };
    return recordingManager.exportToGif(item.filePath);
  });
  ipcMain.handle(IPC.HISTORY_PIN, (_e, id: string) => {
    const item = historyManager.getById(id);
    const dataUrl = historyManager.getImageDataUrl(id);
    if (!item || !dataUrl) return null;
    const pinId = pinManager.createImagePin({
      imageDataUrl: dataUrl,
      width: item.width,
      height: item.height,
      scaleFactor: process.platform === 'darwin' ? 2 : 1,
      sourceApp: item.sourceApp,
    });
    return { pinId };
  });
  ipcMain.handle(IPC.HISTORY_RUN_OCR, async (_e, id: string) => {
    const dataUrl = historyManager.getImageDataUrl(id);
    if (!dataUrl) throw new Error('Image not found');
    const adapter = getPlatformAdapter();
    const result = await adapter.recognizeText(dataUrlToBuffer(dataUrl));
    historyManager.updateOcr(id, result.text, result.barcodes);
    return result;
  });
  ipcMain.handle(IPC.HISTORY_REVEAL, (_e, id: string) => {
    const item = historyManager.getById(id);
    if (item && fs.existsSync(item.filePath)) {
      shell.showItemInFolder(item.filePath);
      return true;
    }
    return false;
  });

  // Settings & System
  ipcMain.handle(IPC.SETTINGS_GET, () => settingsStore.get());
  ipcMain.handle(IPC.SETTINGS_UPDATE, (_e, patch: Partial<AppSettings>) => {
    const updated = settingsStore.update(patch);
    if (patch.shortcuts) {
      registerShortcuts();
    }
    if (patch.launchAtLogin !== undefined) {
      applyLoginItemSettings(updated);
    }
    if (patch.hideDockWhenClosed !== undefined) {
      syncDockVisibility();
    }
    if (patch.theme !== undefined) {
      applyTheme(updated.theme);
    }
    return updated;
  });
  ipcMain.handle(IPC.THEME_GET_RESOLVED, () => resolveTheme());
  ipcMain.handle(IPC.SETTINGS_CHOOSE_DIR, async () => {
    const res = await dialog.showOpenDialog({
      properties: ['openDirectory', 'createDirectory'],
    });
    if (res.canceled || res.filePaths.length === 0) return null;
    return res.filePaths[0];
  });
  ipcMain.handle(IPC.SYSTEM_INFO, async (): Promise<SystemInfo> => {
    const adapter = getPlatformAdapter();
    const granted = await adapter.getScreenRecordingPermission();
    return {
      platform: adapter.platformName,
      arch: process.arch,
      osVersion: os.release(),
      screenRecordingGranted: granted,
      nativeHelperReady: adapter.isNativeHelperReady(),
      appVersion: app.getVersion(),
      shortcutStatuses: shortcutManager.getStatuses(),
    };
  });
  ipcMain.handle(IPC.SYSTEM_REQUEST_PERMISSION, async () => {
    return getPlatformAdapter().requestScreenRecordingPermission();
  });
  ipcMain.handle(IPC.SYSTEM_OPEN_PRIVACY_SETTINGS, () => {
    getPlatformAdapter().openPrivacySettings();
    return true;
  });
  ipcMain.handle(IPC.DASHBOARD_SHOW, () => {
    getOrCreateDashboard(true);
    return true;
  });
  ipcMain.handle(IPC.APP_RELAUNCH, () => {
    app.relaunch();
    isQuitting = true;
    app.exit(0);
  });
}

app.on('second-instance', () => {
  getOrCreateDashboard(true);
});

app.on('before-quit', () => {
  isQuitting = true;
  if (recordingManager?.isRecording()) {
    void recordingManager.cancel();
  }
  shortcutManager?.unregisterAll();
  trayManager?.destroy();
});

app.on('window-all-closed', () => {
  // Stay alive in menu bar / tray on both macOS and Windows
});

app.on('activate', () => {
  getOrCreateDashboard(true);
});

app.whenReady().then(() => {
  settingsStore = new SettingsStore();
  historyManager = new HistoryManager();
  captureManager = new CaptureManager(settingsStore);
  pinManager = new PinManager(settingsStore, historyManager);
  recordingManager = new RecordingManager(settingsStore, historyManager);
  shortcutManager = new ShortcutManager();

  // Secure custom protocol for streaming local recordings/thumbnails in renderer <video> tags
  protocol.handle('snapaura-media', (request) => {
    const u = new URL(request.url);
    const safeName = path.basename(decodeURIComponent(u.pathname));
    const fullPath = path.join(historyManager.getHistoryDir(), safeName);
    if (!fs.existsSync(fullPath)) {
      return new Response('Not Found', { status: 404 });
    }
    return net.fetch(pathToFileURL(fullPath).toString(), {
      headers: request.headers,
    });
  });

  trayManager = new TrayManager({
    onCapture: () => void triggerCapture('standard', false),
    onRecord: () => void triggerCapture('record', false),
    onRecordPauseResume: () => {
      const st = recordingManager.getState();
      if (st?.status === 'paused') recordingManager.resume();
      else if (st?.status === 'recording') recordingManager.pause();
    },
    onRecordStop: () => void recordingManager.stop(),
    onRecordCancel: () => void recordingManager.cancel(),
    onQuickOcr: () => void triggerCapture('ocr', false),
    onPinClipboard: () => {
      const res = pinManager.createPinFromClipboard();
      if (!res.created && res.reason) showNotification('贴图提示', res.reason);
    },
    onToggleAllPins: () => {
      pinManager.toggleAllPins();
    },
    onDisableClickThrough: () => {
      pinManager.disableAllClickThrough();
    },
    onCloseAllPins: () => {
      pinManager.closeAllPins();
    },
    onOpenDashboard: () => {
      getOrCreateDashboard(true);
    },
    onQuit: () => {
      isQuitting = true;
      app.quit();
    },
  });

  trayManager.init();
  setupIpc();
  registerShortcuts();

  pinManager.onChange(() => {
    const summaries = pinManager.listSummaries();
    trayManager.updateMenu(summaries);
    broadcastToDashboard(IPC.PIN_LIST, summaries);
  });

  historyManager.onChange(() => {
    broadcastToDashboard(IPC.HISTORY_UPDATED, historyManager.list());
  });

  recordingManager.onStateChange((state) => {
    trayManager.updateRecordingState(state);
  });

  // Sync theme & system appearance changes
  const initialSettings = settingsStore.get();
  nativeTheme.themeSource = initialSettings.theme;
  nativeTheme.on('updated', () => {
    broadcastTheme();
  });

  // Sync login item registration if enabled
  if (initialSettings.launchAtLogin) {
    applyLoginItemSettings(initialSettings);
  }

  // Detect silent startup (launched automatically at OS login or with --hidden flag)
  const loginItemState = app.getLoginItemSettings();
  const openedAtLogin =
    Boolean(loginItemState.wasOpenedAtLogin) ||
    Boolean(loginItemState.wasOpenedAsHidden) ||
    process.argv.includes('--hidden');

  if (openedAtLogin) {
    // Stay silently in the top menu bar / system tray without popping up the Dashboard
    if (process.platform === 'darwin' && app.dock && initialSettings.hideDockWhenClosed) {
      app.dock.hide();
    }
  } else {
    getOrCreateDashboard(true);
  }
});
