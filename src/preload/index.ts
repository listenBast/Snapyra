import { contextBridge, ipcRenderer } from 'electron';
import { IPC } from '../shared/ipc';
import type {
  AppSettings,
  CaptureMode,
  CaptureSessionPayload,
  HistoryItem,
  OcrResult,
  PinPayload,
  PinSummary,
  RecordingLiveState,
  RecordingResult,
  StartRecordingOptions,
  SystemInfo,
} from '../shared/types';

export const snapauraApi = {
  // Capture
  startCapture: (mode: CaptureMode = 'standard', hideDashboard = true): Promise<boolean> =>
    ipcRenderer.invoke(IPC.CAPTURE_START, mode, hideDashboard),

  getCaptureSession: (sessionId: string, displayId: number): Promise<CaptureSessionPayload | null> =>
    ipcRenderer.invoke(IPC.CAPTURE_SESSION_READY, sessionId, displayId),

  completeCaptureCopy: (payload: {
    imageDataUrl: string;
    scaleFactor: number;
    sourceApp?: string;
    ocrText?: string;
  }): Promise<boolean> => ipcRenderer.invoke(IPC.CAPTURE_COMPLETE_COPY, payload),

  completeCaptureSave: (payload: {
    imageDataUrl: string;
    scaleFactor: number;
    sourceApp?: string;
    ocrText?: string;
  }): Promise<{ saved: boolean; filePath?: string }> =>
    ipcRenderer.invoke(IPC.CAPTURE_COMPLETE_SAVE, payload),

  completeCapturePin: (payload: {
    imageDataUrl: string;
    width: number;
    height: number;
    scaleFactor: number;
    screenX: number;
    screenY: number;
    sourceApp?: string;
    ocrText?: string;
  }): Promise<{ pinId: string }> => ipcRenderer.invoke(IPC.CAPTURE_COMPLETE_PIN, payload),

  runOcr: (imageDataUrl: string): Promise<OcrResult> =>
    ipcRenderer.invoke(IPC.CAPTURE_RUN_OCR, imageDataUrl),

  copyText: (text: string, closeCapture = false): Promise<boolean> =>
    ipcRenderer.invoke(IPC.CAPTURE_COPY_TEXT, text, closeCapture),

  openExternalUrl: (url: string): Promise<boolean> =>
    ipcRenderer.invoke(IPC.CAPTURE_OPEN_URL, url),

  cancelCapture: (): Promise<boolean> => ipcRenderer.invoke(IPC.CAPTURE_CANCEL),

  // Screen Recording
  startRecording: (opts: StartRecordingOptions): Promise<boolean> =>
    ipcRenderer.invoke(IPC.RECORD_START, opts),
  pauseRecording: (): Promise<boolean> => ipcRenderer.invoke(IPC.RECORD_PAUSE),
  resumeRecording: (): Promise<boolean> => ipcRenderer.invoke(IPC.RECORD_RESUME),
  stopRecording: (): Promise<RecordingResult | null> => ipcRenderer.invoke(IPC.RECORD_STOP),
  cancelRecording: (): Promise<boolean> => ipcRenderer.invoke(IPC.RECORD_CANCEL),
  getRecordingState: (): Promise<RecordingLiveState | null> =>
    ipcRenderer.invoke(IPC.RECORD_GET_STATE),
  onRecordingStateChanged: (cb: (state: RecordingLiveState | null) => void): (() => void) => {
    const listener = (_e: Electron.IpcRendererEvent, state: RecordingLiveState | null) => cb(state);
    ipcRenderer.on(IPC.RECORD_STATE_CHANGED, listener);
    return () => ipcRenderer.removeListener(IPC.RECORD_STATE_CHANGED, listener);
  },
  moveRecordHudBy: (dx: number, dy: number): void =>
    ipcRenderer.send(IPC.RECORD_HUD_MOVE_BY, dx, dy),
  getRecordingPreview: (id: string): Promise<RecordingResult | null> =>
    ipcRenderer.invoke(IPC.RECORD_PREVIEW_GET, id),
  copyRecordingFile: (filePath: string): Promise<boolean> =>
    ipcRenderer.invoke(IPC.RECORD_COPY_FILE, filePath),
  saveRecordingAs: (
    filePath: string,
    format: 'mp4' | 'gif'
  ): Promise<{ saved: boolean; filePath?: string }> =>
    ipcRenderer.invoke(IPC.RECORD_SAVE_AS, filePath, format),
  exportRecordingToGif: (
    mp4Path: string
  ): Promise<{ saved: boolean; filePath?: string; sizeBytes?: number }> =>
    ipcRenderer.invoke(IPC.RECORD_EXPORT_GIF, mp4Path),
  revealRecordingFile: (filePath: string): Promise<boolean> =>
    ipcRenderer.invoke(IPC.RECORD_REVEAL_FILE, filePath),
  deleteRecording: (id: string): Promise<boolean> => ipcRenderer.invoke(IPC.RECORD_DELETE, id),

  // Pin
  pinFromClipboard: (): Promise<{
    created: boolean;
    kind?: string;
    id?: string;
    reason?: string;
  }> => ipcRenderer.invoke(IPC.PIN_CREATE_FROM_CLIPBOARD),

  pinFromImage: (params: {
    imageDataUrl: string;
    width: number;
    height: number;
    scaleFactor?: number;
    sourceApp?: string;
  }): Promise<{ pinId: string }> => ipcRenderer.invoke(IPC.PIN_CREATE_FROM_IMAGE, params),

  getPinPayload: (id: string): Promise<PinPayload | null> =>
    ipcRenderer.invoke(IPC.PIN_GET_PAYLOAD, id),

  updatePinImage: (id: string, imageDataUrl: string): Promise<PinPayload | null> =>
    ipcRenderer.invoke(IPC.PIN_UPDATE_IMAGE, id, imageDataUrl),

  copyPinImage: (id: string): Promise<boolean> =>
    ipcRenderer.invoke(IPC.PIN_COPY_IMAGE, id),

  movePinBy: (id: string, dx: number, dy: number): void =>
    ipcRenderer.send(IPC.PIN_MOVE_BY, id, dx, dy),

  setPinZoom: (id: string, zoom: number): Promise<PinPayload | null> =>
    ipcRenderer.invoke(IPC.PIN_SET_ZOOM, id, zoom),

  setPinOpacity: (id: string, opacity: number): Promise<PinPayload | null> =>
    ipcRenderer.invoke(IPC.PIN_SET_OPACITY, id, opacity),

  togglePinThumbnail: (id: string): Promise<PinPayload | null> =>
    ipcRenderer.invoke(IPC.PIN_TOGGLE_THUMBNAIL, id),

  togglePinClickThrough: (id: string, force?: boolean): Promise<PinPayload | null> =>
    ipcRenderer.invoke(IPC.PIN_TOGGLE_CLICK_THROUGH, id, force),

  updatePinState: (id: string, patch: Partial<PinPayload>): Promise<PinPayload | null> =>
    ipcRenderer.invoke(IPC.PIN_UPDATE_STATE, id, patch),

  showPinContextMenu: (id: string): void => ipcRenderer.send(IPC.PIN_SHOW_CONTEXT_MENU, id),

  closePin: (id: string): Promise<boolean> => ipcRenderer.invoke(IPC.PIN_CLOSE, id),

  listPins: (): Promise<PinSummary[]> => ipcRenderer.invoke(IPC.PIN_LIST),

  focusPin: (id: string): Promise<boolean> => ipcRenderer.invoke(IPC.PIN_FOCUS, id),

  toggleAllPins: (): Promise<boolean> => ipcRenderer.invoke(IPC.PIN_TOGGLE_ALL),

  closeAllPins: (): Promise<boolean> => ipcRenderer.invoke(IPC.PIN_CLOSE_ALL),

  onPinStateChanged: (cb: (payload: PinPayload) => void): (() => void) => {
    const listener = (_e: Electron.IpcRendererEvent, payload: PinPayload) => cb(payload);
    ipcRenderer.on(IPC.PIN_STATE_CHANGED, listener);
    return () => ipcRenderer.removeListener(IPC.PIN_STATE_CHANGED, listener);
  },

  onPinMenuCommand: (cb: (cmd: string) => void): (() => void) => {
    const listener = (_e: Electron.IpcRendererEvent, cmd: string) => cb(cmd);
    ipcRenderer.on(IPC.PIN_CMD_FROM_MENU, listener);
    return () => ipcRenderer.removeListener(IPC.PIN_CMD_FROM_MENU, listener);
  },

  onPinsListChanged: (cb: (pins: PinSummary[]) => void): (() => void) => {
    const listener = (_e: Electron.IpcRendererEvent, pins: PinSummary[]) => cb(pins);
    ipcRenderer.on(IPC.PIN_LIST, listener);
    return () => ipcRenderer.removeListener(IPC.PIN_LIST, listener);
  },

  // History
  listHistory: (): Promise<HistoryItem[]> => ipcRenderer.invoke(IPC.HISTORY_LIST),
  getHistoryImage: (id: string): Promise<string | null> =>
    ipcRenderer.invoke(IPC.HISTORY_GET_IMAGE, id),
  deleteHistory: (id: string): Promise<boolean> => ipcRenderer.invoke(IPC.HISTORY_DELETE, id),
  clearHistory: (): Promise<boolean> => ipcRenderer.invoke(IPC.HISTORY_CLEAR),
  copyHistory: (id: string): Promise<boolean> => ipcRenderer.invoke(IPC.HISTORY_COPY, id),
  pinHistory: (id: string): Promise<{ pinId: string } | null> =>
    ipcRenderer.invoke(IPC.HISTORY_PIN, id),
  ocrHistory: (id: string): Promise<OcrResult> => ipcRenderer.invoke(IPC.HISTORY_RUN_OCR, id),
  openHistoryRecording: (id: string): Promise<boolean> =>
    ipcRenderer.invoke(IPC.HISTORY_OPEN_RECORDING, id),
  exportHistoryGif: (
    id: string
  ): Promise<{ saved: boolean; filePath?: string; sizeBytes?: number }> =>
    ipcRenderer.invoke(IPC.HISTORY_EXPORT_GIF, id),
  revealHistory: (id: string): Promise<boolean> => ipcRenderer.invoke(IPC.HISTORY_REVEAL, id),

  onHistoryUpdated: (cb: (items: HistoryItem[]) => void): (() => void) => {
    const listener = (_e: Electron.IpcRendererEvent, items: HistoryItem[]) => cb(items);
    ipcRenderer.on(IPC.HISTORY_UPDATED, listener);
    return () => ipcRenderer.removeListener(IPC.HISTORY_UPDATED, listener);
  },

  // Settings & System
  getSettings: (): Promise<AppSettings> => ipcRenderer.invoke(IPC.SETTINGS_GET),
  updateSettings: (patch: Partial<AppSettings>): Promise<AppSettings> =>
    ipcRenderer.invoke(IPC.SETTINGS_UPDATE, patch),
  getResolvedTheme: (): Promise<'light' | 'dark'> => ipcRenderer.invoke(IPC.THEME_GET_RESOLVED),
  onThemeChanged: (cb: (theme: 'light' | 'dark') => void): (() => void) => {
    const listener = (_e: Electron.IpcRendererEvent, theme: 'light' | 'dark') => cb(theme);
    ipcRenderer.on(IPC.THEME_CHANGED, listener);
    return () => ipcRenderer.removeListener(IPC.THEME_CHANGED, listener);
  },
  chooseDirectory: (): Promise<string | null> => ipcRenderer.invoke(IPC.SETTINGS_CHOOSE_DIR),
  getSystemInfo: (): Promise<SystemInfo> => ipcRenderer.invoke(IPC.SYSTEM_INFO),
  requestPermission: (): Promise<boolean> => ipcRenderer.invoke(IPC.SYSTEM_REQUEST_PERMISSION),
  openPrivacySettings: (): Promise<boolean> => ipcRenderer.invoke(IPC.SYSTEM_OPEN_PRIVACY_SETTINGS),
  showDashboard: (): Promise<boolean> => ipcRenderer.invoke(IPC.DASHBOARD_SHOW),
  relaunchApp: (): Promise<void> => ipcRenderer.invoke(IPC.APP_RELAUNCH),
};

export type SnapAuraAPI = typeof snapauraApi;

contextBridge.exposeInMainWorld('snapaura', snapauraApi);
