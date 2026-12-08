import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import type { SnapAuraAPI } from '../shared/api';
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
} from '../shared/types';

function createTauriEventSub<T>(eventName: string, cb: (payload: T) => void): () => void {
  let unlistenFn: (() => void) | null = null;
  let disposed = false;
  listen<T>(eventName, (ev) => {
    if (!disposed) cb(ev.payload);
  }).then((unlisten) => {
    if (disposed) unlisten();
    else unlistenFn = unlisten;
  });
  return () => {
    disposed = true;
    unlistenFn?.();
  };
}

/**
 * Installs `window.snapaura` backed by Rust Tauri v2 commands & events.
 */
export function initRuntimeBridge(): void {
  if (typeof window === 'undefined') return;
  if (window.snapaura) return;
  if (!('__TAURI_INTERNALS__' in window)) return;

  const tauriApi: SnapAuraAPI = {
    // Capture
    startCapture: (mode: CaptureMode = 'standard', hideDashboard = true) =>
      invoke<boolean>('capture_start', { mode, hideDashboard }),

    getCaptureSession: (sessionId: string, displayId: number) =>
      invoke<CaptureSessionPayload | null>('capture_session_ready', { sessionId, displayId }),

    notifyCaptureReady: () => {
      void invoke('capture_overlay_ready');
    },

    completeCaptureCopy: (payload) =>
      invoke<boolean>('capture_complete_copy', { payload }),

    completeCaptureSave: (payload) =>
      invoke<{ saved: boolean; filePath?: string }>('capture_complete_save', { payload }),

    completeCapturePin: (payload) =>
      invoke<{ pinId: string }>('capture_complete_pin', { payload }),

    runOcr: (imageDataUrl: string) =>
      invoke<OcrResult>('capture_run_ocr', { imageDataUrl }),

    copyText: (text: string, closeCapture = false) =>
      invoke<boolean>('capture_copy_text', { text, closeCapture }),

    openExternalUrl: (url: string) =>
      invoke<boolean>('capture_open_url', { url }),

    cancelCapture: () => invoke<boolean>('capture_cancel'),

    // Screen Recording
    startRecording: (opts: StartRecordingOptions) =>
      invoke<boolean>('record_start', { opts }),

    pauseRecording: () => invoke<boolean>('record_pause'),
    resumeRecording: () => invoke<boolean>('record_resume'),
    stopRecording: () => invoke<RecordingResult | null>('record_stop'),
    cancelRecording: () => invoke<boolean>('record_cancel'),
    getRecordingState: () => invoke<RecordingLiveState | null>('record_get_state'),

    onRecordingStateChanged: (cb) =>
      createTauriEventSub<RecordingLiveState | null>('record:state-changed', cb),

    moveRecordHudBy: (dx: number, dy: number) => {
      void invoke('record_hud_move_by', { dx, dy });
    },

    getRecordingPreview: (id: string) =>
      invoke<RecordingResult | null>('record_preview_get', { id }),

    copyRecordingFile: (filePath: string) =>
      invoke<boolean>('record_copy_file', { filePath }),

    saveRecordingAs: (filePath: string, format: 'mp4' | 'gif') =>
      invoke<{ saved: boolean; filePath?: string }>('record_save_as', { filePath, format }),

    exportRecordingToGif: (mp4Path: string) =>
      invoke<{ saved: boolean; filePath?: string; sizeBytes?: number }>('record_export_gif', {
        mp4Path,
      }),

    revealRecordingFile: (filePath: string) =>
      invoke<boolean>('record_reveal_file', { filePath }),

    deleteRecording: (id: string) => invoke<boolean>('record_delete', { id }),

    // Scrolling Long Screenshot
    startScrollCapture: (opts: StartScrollCaptureOptions) =>
      invoke<boolean>('scroll_start', { opts }),
    finishScrollCapture: (action: 'copy' | 'pin') =>
      invoke<boolean>('scroll_finish', { action }),
    cancelScrollCapture: () => invoke<boolean>('scroll_cancel'),
    getScrollCaptureState: () => invoke<ScrollCaptureLiveState | null>('scroll_get_state'),
    onScrollCaptureStateChanged: (cb) =>
      createTauriEventSub<ScrollCaptureLiveState | null>('scroll:state-changed', cb),
    moveScrollHudBy: (dx: number, dy: number) => {
      void invoke('scroll_hud_move_by', { dx, dy });
    },

    // Pin
    pinFromClipboard: () =>
      invoke<{ created: boolean; kind?: string; id?: string; reason?: string }>(
        'pin_create_from_clipboard'
      ),

    pinFromImage: (params) =>
      invoke<{ pinId: string }>('pin_create_from_image', { params }),

    getPinPayload: (id: string) => invoke<PinPayload | null>('pin_get_payload', { id }),

    updatePinImage: (id: string, imageDataUrl: string) =>
      invoke<PinPayload | null>('pin_update_image', { id, imageDataUrl }),

    copyPinImage: (id: string) => invoke<boolean>('pin_copy_image', { id }),

    movePinBy: (id: string, dx: number, dy: number) => {
      void invoke('pin_move_by', { id, dx, dy });
    },

    setPinZoom: (id: string, zoom: number) =>
      invoke<PinPayload | null>('pin_set_zoom', { id, zoom }),

    setPinOpacity: (id: string, opacity: number) =>
      invoke<PinPayload | null>('pin_set_opacity', { id, opacity }),

    togglePinThumbnail: (id: string) =>
      invoke<PinPayload | null>('pin_toggle_thumbnail', { id }),

    togglePinClickThrough: (id: string, force?: boolean) =>
      invoke<PinPayload | null>('pin_toggle_click_through', { id, force: force ?? null }),

    updatePinState: (id: string, patch: Partial<PinPayload>) =>
      invoke<PinPayload | null>('pin_update_state', { id, patch }),

    showPinContextMenu: (id: string) => {
      void invoke('pin_show_context_menu', { id });
    },

    closePin: (id: string) => invoke<boolean>('pin_close', { id }),
    listPins: () => invoke<PinSummary[]>('pin_list'),
    focusPin: (id: string) => invoke<boolean>('pin_focus', { id }),
    toggleAllPins: () => invoke<boolean>('pin_toggle_all'),
    closeAllPins: () => invoke<boolean>('pin_close_all'),

    onPinStateChanged: (cb) => createTauriEventSub<PinPayload>('pin:state-changed', cb),
    onPinMenuCommand: (cb) => createTauriEventSub<string>('pin:cmd-from-menu', cb),
    onPinsListChanged: (cb) => createTauriEventSub<PinSummary[]>('pin:list', cb),

    // History
    listHistory: () => invoke<HistoryItem[]>('history_list'),
    getHistoryImage: (id: string) => invoke<string | null>('history_get_image', { id }),
    deleteHistory: (id: string) => invoke<boolean>('history_delete', { id }),
    clearHistory: () => invoke<boolean>('history_clear'),
    copyHistory: (id: string) => invoke<boolean>('history_copy', { id }),
    pinHistory: (id: string) => invoke<{ pinId: string } | null>('history_pin', { id }),
    ocrHistory: (id: string) => invoke<OcrResult>('history_run_ocr', { id }),
    openHistoryRecording: (id: string) => invoke<boolean>('history_open_recording', { id }),
    exportHistoryGif: (id: string) =>
      invoke<{ saved: boolean; filePath?: string; sizeBytes?: number }>('history_export_gif', {
        id,
      }),
    revealHistory: (id: string) => invoke<boolean>('history_reveal', { id }),

    onHistoryUpdated: (cb) => createTauriEventSub<HistoryItem[]>('history:updated', cb),

    // Settings & System
    getSettings: () => invoke<AppSettings>('settings_get'),
    updateSettings: (patch: Partial<AppSettings>) =>
      invoke<AppSettings>('settings_update', { patch }),
    getResolvedTheme: () => invoke<'light' | 'dark'>('theme_get_resolved'),
    onThemeChanged: (cb) => createTauriEventSub<'light' | 'dark'>('theme:changed', cb),
    chooseDirectory: () => invoke<string | null>('settings_choose_dir'),
    getSystemInfo: () => invoke<SystemInfo>('system_info'),
    requestPermission: () => invoke<boolean>('system_request_permission'),
    openPrivacySettings: () => invoke<boolean>('system_open_privacy_settings'),
    showDashboard: () => invoke<boolean>('dashboard_show'),
    relaunchApp: () => invoke<void>('app_relaunch'),
    checkForUpdate: () => invoke<UpdateCheckResult>('system_check_update'),
  };

  window.snapaura = tauriApi;

  // Enable native window dragging & double-click zoom on any `.app-drag` header in Tauri v2
  document.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (!target) return;
    if (!target.closest('.app-drag')) return;
    if (target.closest('.app-no-drag, button, input, select, textarea, a, [role="button"]')) {
      return;
    }
    const win = getCurrentWindow();
    if (e.detail === 2) {
      void win.toggleMaximize();
    } else {
      void win.startDragging();
    }
  });
}
