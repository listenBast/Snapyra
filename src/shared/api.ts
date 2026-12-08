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
  ScrollCaptureLiveState,
  StartRecordingOptions,
  StartScrollCaptureOptions,
  SystemInfo,
  UpdateCheckResult,
} from './types';

export interface SnapAuraAPI {
  // Capture
  startCapture: (mode?: CaptureMode, hideDashboard?: boolean) => Promise<boolean>;
  getCaptureSession: (sessionId: string, displayId: number) => Promise<CaptureSessionPayload | null>;
  notifyCaptureReady: () => void;
  completeCaptureCopy: (payload: {
    imageDataUrl: string;
    scaleFactor: number;
    sourceApp?: string;
    ocrText?: string;
  }) => Promise<boolean>;
  completeCaptureSave: (payload: {
    imageDataUrl: string;
    scaleFactor: number;
    sourceApp?: string;
    ocrText?: string;
  }) => Promise<{ saved: boolean; filePath?: string }>;
  completeCapturePin: (payload: {
    imageDataUrl: string;
    width: number;
    height: number;
    scaleFactor: number;
    screenX: number;
    screenY: number;
    sourceApp?: string;
    ocrText?: string;
  }) => Promise<{ pinId: string }>;
  runOcr: (imageDataUrl: string) => Promise<OcrResult>;
  copyText: (text: string, closeCapture?: boolean) => Promise<boolean>;
  openExternalUrl: (url: string) => Promise<boolean>;
  cancelCapture: () => Promise<boolean>;

  // Screen Recording
  startRecording: (opts: StartRecordingOptions) => Promise<boolean>;
  pauseRecording: () => Promise<boolean>;
  resumeRecording: () => Promise<boolean>;
  stopRecording: () => Promise<RecordingResult | null>;
  cancelRecording: () => Promise<boolean>;
  getRecordingState: () => Promise<RecordingLiveState | null>;
  onRecordingStateChanged: (cb: (state: RecordingLiveState | null) => void) => () => void;
  moveRecordHudBy: (dx: number, dy: number) => void;
  getRecordingPreview: (id: string) => Promise<RecordingResult | null>;
  copyRecordingFile: (filePath: string) => Promise<boolean>;
  saveRecordingAs: (
    filePath: string,
    format: 'mp4' | 'gif'
  ) => Promise<{ saved: boolean; filePath?: string }>;
  exportRecordingToGif: (
    mp4Path: string
  ) => Promise<{ saved: boolean; filePath?: string; sizeBytes?: number }>;
  revealRecordingFile: (filePath: string) => Promise<boolean>;
  deleteRecording: (id: string) => Promise<boolean>;

  // Scrolling Long Screenshot
  startScrollCapture: (opts: StartScrollCaptureOptions) => Promise<boolean>;
  finishScrollCapture: (action: 'copy' | 'pin') => Promise<boolean>;
  cancelScrollCapture: () => Promise<boolean>;
  getScrollCaptureState: () => Promise<ScrollCaptureLiveState | null>;
  onScrollCaptureStateChanged: (cb: (state: ScrollCaptureLiveState | null) => void) => () => void;
  moveScrollHudBy: (dx: number, dy: number) => void;

  // Pin
  pinFromClipboard: () => Promise<{
    created: boolean;
    kind?: string;
    id?: string;
    reason?: string;
  }>;
  pinFromImage: (params: {
    imageDataUrl: string;
    width: number;
    height: number;
    scaleFactor?: number;
    sourceApp?: string;
  }) => Promise<{ pinId: string }>;
  getPinPayload: (id: string) => Promise<PinPayload | null>;
  updatePinImage: (id: string, imageDataUrl: string) => Promise<PinPayload | null>;
  copyPinImage: (id: string) => Promise<boolean>;
  movePinBy: (id: string, dx: number, dy: number) => void;
  setPinZoom: (id: string, zoom: number) => Promise<PinPayload | null>;
  setPinOpacity: (id: string, opacity: number) => Promise<PinPayload | null>;
  togglePinThumbnail: (id: string) => Promise<PinPayload | null>;
  togglePinClickThrough: (id: string, force?: boolean) => Promise<PinPayload | null>;
  updatePinState: (id: string, patch: Partial<PinPayload>) => Promise<PinPayload | null>;
  showPinContextMenu: (id: string) => void;
  closePin: (id: string) => Promise<boolean>;
  listPins: () => Promise<PinSummary[]>;
  focusPin: (id: string) => Promise<boolean>;
  toggleAllPins: () => Promise<boolean>;
  closeAllPins: () => Promise<boolean>;
  onPinStateChanged: (cb: (payload: PinPayload) => void) => () => void;
  onPinMenuCommand: (cb: (cmd: string) => void) => () => void;
  onPinsListChanged: (cb: (pins: PinSummary[]) => void) => () => void;

  // History
  listHistory: () => Promise<HistoryItem[]>;
  getHistoryImage: (id: string) => Promise<string | null>;
  deleteHistory: (id: string) => Promise<boolean>;
  clearHistory: () => Promise<boolean>;
  copyHistory: (id: string) => Promise<boolean>;
  pinHistory: (id: string) => Promise<{ pinId: string } | null>;
  ocrHistory: (id: string) => Promise<OcrResult>;
  openHistoryRecording: (id: string) => Promise<boolean>;
  exportHistoryGif: (
    id: string
  ) => Promise<{ saved: boolean; filePath?: string; sizeBytes?: number }>;
  revealHistory: (id: string) => Promise<boolean>;
  onHistoryUpdated: (cb: (items: HistoryItem[]) => void) => () => void;

  // Settings & System
  getSettings: () => Promise<AppSettings>;
  updateSettings: (patch: Partial<AppSettings>) => Promise<AppSettings>;
  getResolvedTheme: () => Promise<'light' | 'dark'>;
  onThemeChanged: (cb: (theme: 'light' | 'dark') => void) => () => void;
  chooseDirectory: () => Promise<string | null>;
  getSystemInfo: () => Promise<SystemInfo>;
  requestPermission: () => Promise<boolean>;
  openPrivacySettings: () => Promise<boolean>;
  showDashboard: () => Promise<boolean>;
  relaunchApp: () => Promise<void>;
  checkForUpdate: () => Promise<UpdateCheckResult>;
}
