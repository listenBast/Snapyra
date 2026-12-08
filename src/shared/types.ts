export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Point {
  x: number;
  y: number;
}

export interface DetectedWindow {
  id: number;
  owner: string;
  title: string;
  pid: number;
  layer: number;
  bounds: Rect;
}

export interface OcrBlock {
  text: string;
  confidence: number;
  box: Rect;
}

export interface BarcodeItem {
  payload: string;
  symbology: string;
  box: Rect;
}

export interface OcrResult {
  text: string;
  blocks: OcrBlock[];
  barcodes: BarcodeItem[];
  engine: string;
  durationMs: number;
}

export type CaptureMode = 'standard' | 'ocr' | 'record';

export type RecordAudioMode = 'none' | 'system' | 'mic';
export type RecordFormat = 'mp4' | 'gif';

export interface StartRecordingOptions {
  displayId: number;
  displayBounds: Rect;
  scaleFactor: number;
  region: Rect; // display-local logical coordinates
  fps: 15 | 30 | 60;
  audioMode: RecordAudioMode;
  showCursor: boolean;
  format: RecordFormat;
  countdownSec: 0 | 3;
  sourceApp?: string;
}

export interface RecordingLiveState {
  status: 'countdown' | 'recording' | 'paused' | 'processing';
  countdownRemaining?: number;
  elapsedSec: number;
  region: Rect;
  displayBounds: Rect;
  fps: number;
  audioMode: RecordAudioMode;
  format: RecordFormat;
}

export interface RecordingResult {
  id: string;
  filePath: string;
  mediaUrl: string;
  format: RecordFormat;
  width: number;
  height: number;
  durationSec: number;
  sizeBytes: number;
  createdAt: number;
  sourceApp?: string;
}

export interface CaptureSessionPayload {
  sessionId: string;
  displayId: number;
  displayBounds: Rect;
  scaleFactor: number;
  imageDataUrl: string;
  imageWidth: number;
  imageHeight: number;
  windows: DetectedWindow[];
  mode: CaptureMode;
  settings: AppSettings;
}

export type AnnotationTool =
  | 'select'
  | 'rect'
  | 'ellipse'
  | 'arrow'
  | 'line'
  | 'pen'
  | 'highlighter'
  | 'mosaic'
  | 'text'
  | 'step'
  | 'spotlight';

export type MosaicStyle = 'pixelate' | 'blur';

export interface BaseAnnotation {
  id: string;
  type: Exclude<AnnotationTool, 'select'>;
  color: string;
  strokeWidth: number;
  opacity: number;
}

export interface BoxAnnotation extends BaseAnnotation {
  type: 'rect' | 'ellipse' | 'spotlight';
  x: number;
  y: number;
  width: number;
  height: number;
  filled?: boolean;
  cornerRadius?: number;
}

export interface LineAnnotation extends BaseAnnotation {
  type: 'arrow' | 'line';
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface FreehandAnnotation extends BaseAnnotation {
  type: 'pen' | 'highlighter';
  points: Point[];
}

export interface MosaicAnnotation extends BaseAnnotation {
  type: 'mosaic';
  x: number;
  y: number;
  width: number;
  height: number;
  mosaicStyle: MosaicStyle;
  intensity: number;
}

export interface TextAnnotation extends BaseAnnotation {
  type: 'text';
  x: number;
  y: number;
  text: string;
  fontSize: number;
  bold?: boolean;
  background?: boolean;
}

export interface StepAnnotation extends BaseAnnotation {
  type: 'step';
  x: number;
  y: number;
  stepNumber: number;
  radius: number;
  tailX?: number;
  tailY?: number;
}

export type Annotation =
  | BoxAnnotation
  | LineAnnotation
  | FreehandAnnotation
  | MosaicAnnotation
  | TextAnnotation
  | StepAnnotation;

export type PinKind = 'image' | 'text' | 'color';

export interface PinPayload {
  id: string;
  kind: PinKind;
  group: string;
  imageDataUrl?: string;
  textContent?: string;
  colorValue?: string;
  width: number;
  height: number;
  scaleFactor: number;
  zoom: number;
  opacity: number;
  rotation: number;
  flipX: boolean;
  flipY: boolean;
  thumbnailMode: boolean;
  clickThrough: boolean;
  showShadow: boolean;
  createdAt: number;
  sourceApp?: string;
}

export interface PinSummary {
  id: string;
  kind: PinKind;
  group: string;
  width: number;
  height: number;
  zoom: number;
  opacity: number;
  thumbnailMode: boolean;
  clickThrough: boolean;
  visible: boolean;
  createdAt: number;
  previewText?: string;
  colorValue?: string;
  thumbnailDataUrl?: string;
}

export interface HistoryItem {
  id: string;
  createdAt: number;
  mediaType?: 'image' | 'video' | 'gif';
  width: number;
  height: number;
  filePath: string;
  mediaUrl?: string;
  thumbnailDataUrl: string;
  durationSec?: number;
  sizeBytes?: number;
  ocrText?: string;
  barcodes?: BarcodeItem[];
  sourceApp?: string;
  tags?: string[];
  action: 'copy' | 'save' | 'pin' | 'ocr' | 'record';
}

export interface ShortcutConfig {
  capture: string;
  captureAlt: string;
  record: string;
  pin: string;
  pinAlt: string;
  quickOcr: string;
  toggleAllPins: string;
  openDashboard: string;
}

export interface AppSettings {
  shortcuts: ShortcutConfig;
  autoSaveEnabled: boolean;
  autoSaveDir: string;
  defaultImageFormat: 'png' | 'jpg' | 'webp';
  jpgQuality: number;
  retinaExport: boolean;
  showMagnifier: boolean;
  autoDetectWindows: boolean;
  playSound: boolean;
  historyMaxItems: number;
  defaultPinShadow: boolean;
  theme: 'dark' | 'light' | 'system';
  launchAtLogin: boolean;
  startSilentInTray: boolean;
  hideDockWhenClosed: boolean;
  closeBehavior: 'tray' | 'quit';
  recordDefaultFps: 15 | 30 | 60;
  recordDefaultAudio: RecordAudioMode;
  recordShowCursor: boolean;
  recordCountdown: boolean;
}

export interface ShortcutStatus {
  key: keyof ShortcutConfig;
  accelerator: string;
  registered: boolean;
}

export interface SystemInfo {
  platform: 'darwin' | 'win32' | 'linux';
  arch: string;
  osVersion: string;
  screenRecordingGranted: boolean;
  nativeHelperReady: boolean;
  appVersion: string;
  shortcutStatuses: ShortcutStatus[];
}

export interface UpdateCheckResult {
  currentVersion: string;
  latestVersion: string;
  hasUpdate: boolean;
  releaseUrl: string;
  error?: string;
}

export interface StartScrollCaptureOptions {
  displayBounds: Rect;
  scaleFactor: number;
  region: Rect;
  sourceApp?: string;
}

export interface ScrollCaptureLiveState {
  status: 'capturing' | 'max_reached';
  width: number;
  height: number;
  frameCount: number;
}
