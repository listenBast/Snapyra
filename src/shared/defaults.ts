import type { AppSettings } from './types';

export const DEFAULT_SETTINGS: AppSettings = {
  shortcuts: {
    capture: 'F1',
    captureAlt: 'CommandOrControl+Shift+A',
    record: 'CommandOrControl+Shift+R',
    pin: 'F3',
    pinAlt: 'CommandOrControl+Shift+P',
    quickOcr: 'CommandOrControl+Shift+O',
    toggleAllPins: 'CommandOrControl+Shift+H',
    openDashboard: 'CommandOrControl+Shift+D',
  },
  autoSaveEnabled: false,
  autoSaveDir: '',
  defaultImageFormat: 'png',
  jpgQuality: 92,
  retinaExport: true,
  showMagnifier: true,
  autoDetectWindows: true,
  playSound: false,
  historyMaxItems: 120,
  defaultPinShadow: true,
  theme: 'system',
  launchAtLogin: false,
  startSilentInTray: true,
  hideDockWhenClosed: false,
  closeBehavior: 'tray',
  recordDefaultFps: 30,
  recordDefaultAudio: 'none',
  recordShowCursor: true,
  recordCountdown: false,
};

export const ANNOTATION_COLORS = [
  '#EF4444', // Red
  '#F97316', // Orange
  '#FACC15', // Yellow
  '#22C55E', // Green
  '#06B6D4', // Cyan
  '#3B82F6', // Blue
  '#A855F7', // Purple
  '#EC4899', // Pink
  '#FFFFFF', // White
  '#111827', // Ink Black
];

export const PIN_GROUPS = ['默认', '工作', '参考', '临时'];
