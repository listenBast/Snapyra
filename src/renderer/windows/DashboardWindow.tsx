import React, { Suspense, lazy, useCallback, useEffect, useMemo, useState } from 'react';
import {
  Camera,
  ClipboardPaste,
  Code2,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  Film,
  FolderOpen,
  Ghost,
  Heart,
  History,
  Info,
  Keyboard,
  Layers,
  MessageSquare,
  Monitor,
  Moon,
  Pin,
  Play,
  RefreshCw,
  Search,
  Settings,
  ShieldAlert,
  SlidersHorizontal,
  Sparkles,
  Sun,
  Trash2,
  User,
  Video,
  X,
} from 'lucide-react';
import { ABOUT_INFO } from '@shared/about';
import type {
  AppSettings,
  HistoryItem,
  OcrResult,
  PinSummary,
  ShortcutConfig,
  SystemInfo,
  UpdateCheckResult,
} from '@shared/types';
import logoImg from '../assets/logo.png';

const OcrModal = lazy(() =>
  import('../components/OcrModal').then((m) => ({ default: m.OcrModal }))
);

type TabKey = 'history' | 'pins' | 'settings';
type SettingsSubTab = 'general' | 'shortcuts' | 'recording' | 'about';

function formatAcceleratorFromEvent(e: KeyboardEvent): string | null {
  const key = e.key;
  if (['Meta', 'Control', 'Alt', 'Shift'].includes(key)) return null;

  const parts: string[] = [];
  if (e.metaKey || e.ctrlKey) parts.push('CommandOrControl');
  if (e.altKey) parts.push('Alt');
  if (e.shiftKey) parts.push('Shift');

  let normalized = key;
  if (/^f\d{1,2}$/i.test(key)) {
    normalized = key.toUpperCase();
  } else if (key === ' ') {
    normalized = 'Space';
  } else if (key.length === 1) {
    normalized = key.toUpperCase();
  } else if (key === 'Escape') {
    return null;
  }

  // Allow plain Function keys (F1-F12) without modifier
  if (parts.length === 0 && !/^F\d{1,2}$/.test(normalized)) {
    return null;
  }

  parts.push(normalized);
  return parts.join('+');
}

function prettyAccel(accel: string, isMac: boolean): string {
  if (!accel) return '未设置';
  return accel
    .replace(/CommandOrControl/g, isMac ? '⌘' : 'Ctrl')
    .replace(/Shift/g, isMac ? '⇧' : 'Shift')
    .replace(/Alt/g, isMac ? '⌥' : 'Alt')
    .replace(/\+/g, isMac ? '' : '+');
}

function formatRelativeTime(ts: number): string {
  const diff = Math.floor((Date.now() - ts) / 1000);
  if (diff < 60) return '刚刚';
  if (diff < 3600) return `${Math.floor(diff / 60)} 分钟前`;
  if (diff < 86400) return `${Math.floor(diff / 3600)} 小时前`;
  const d = new Date(ts);
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(
    d.getMinutes()
  ).padStart(2, '0')}`;
}

export const DashboardWindow: React.FC = () => {
  const [tab, setTab] = useState<TabKey>('history');
  const [settingsTab, setSettingsTab] = useState<SettingsSubTab>('general');
  const [history, setHistory] = useState<HistoryItem[]>([]);
  const [pins, setPins] = useState<PinSummary[]>([]);
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [sysInfo, setSysInfo] = useState<SystemInfo | null>(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [historyFilter, setHistoryFilter] = useState<'all' | 'image' | 'video' | 'ocr' | 'pin'>('all');
  const [recordingKey, setRecordingKey] = useState<keyof ShortcutConfig | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  // OCR Modal for history items
  const [ocrOpen, setOcrOpen] = useState(false);
  const [ocrLoading, setOcrLoading] = useState(false);
  const [ocrResult, setOcrResult] = useState<OcrResult | null>(null);
  const [ocrError, setOcrError] = useState<string | null>(null);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [updateResult, setUpdateResult] = useState<UpdateCheckResult | null>(null);
  const [visibleHistoryCount, setVisibleHistoryCount] = useState(24);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 1800);
  }, []);

  const refreshSystemInfo = useCallback(async () => {
    const info = await window.snapaura.getSystemInfo();
    setSysInfo(info);
  }, []);

  useEffect(() => {
    void window.snapaura.listHistory().then(setHistory);
    void window.snapaura.listPins().then(setPins);
    void window.snapaura.getSettings().then(setSettings);
    void refreshSystemInfo();

    const unsubHistory = window.snapaura.onHistoryUpdated(setHistory);
    const unsubPins = window.snapaura.onPinsListChanged(setPins);
    const onFocus = () => {
      void refreshSystemInfo();
    };
    window.addEventListener('focus', onFocus);

    return () => {
      unsubHistory();
      unsubPins();
      window.removeEventListener('focus', onFocus);
    };
  }, [refreshSystemInfo]);

  // Shortcut recorder listener
  useEffect(() => {
    if (!recordingKey || !settings) return;
    const onKeyDown = async (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape') {
        setRecordingKey(null);
        return;
      }
      const accel = formatAcceleratorFromEvent(e);
      if (!accel) return;
      const updated = await window.snapaura.updateSettings({
        shortcuts: { ...settings.shortcuts, [recordingKey]: accel },
      });
      setSettings(updated);
      setRecordingKey(null);
      await refreshSystemInfo();
      showToast(`快捷键已更新为 ${accel}`);
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [recordingKey, settings, refreshSystemInfo, showToast]);

  const updateSetting = async (patch: Partial<AppSettings>) => {
    const updated = await window.snapaura.updateSettings(patch);
    setSettings(updated);
    if (patch.shortcuts) {
      await refreshSystemInfo();
    }
  };

  const handleRunHistoryOcr = async (item: HistoryItem) => {
    setOcrOpen(true);
    setOcrLoading(true);
    setOcrError(null);
    setOcrResult(null);
    try {
      const res = await window.snapaura.ocrHistory(item.id);
      setOcrResult(res);
    } catch (err) {
      setOcrError((err as Error).message || 'OCR 识别失败');
    } finally {
      setOcrLoading(false);
    }
  };

  const filteredHistory = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return history.filter((item) => {
      const isVideoOrGif = item.mediaType === 'video' || item.mediaType === 'gif';
      if (historyFilter === 'image' && isVideoOrGif) return false;
      if (historyFilter === 'video' && !isVideoOrGif) return false;
      if (historyFilter === 'ocr' && !item.ocrText) return false;
      if (historyFilter === 'pin' && item.action !== 'pin') return false;
      if (!q) return true;
      return (
        (item.ocrText && item.ocrText.toLowerCase().includes(q)) ||
        (item.sourceApp && item.sourceApp.toLowerCase().includes(q)) ||
        item.action.toLowerCase().includes(q)
      );
    });
  }, [history, searchQuery, historyFilter]);

  const isMac = sysInfo?.platform !== 'win32';

  const shortcutLabels: Array<{ key: keyof ShortcutConfig; label: string }> = [
    { key: 'capture', label: '截屏' },
    { key: 'captureAlt', label: '截屏（备用）' },
    { key: 'record', label: '录屏 / 停止' },
    { key: 'pin', label: '贴图' },
    { key: 'pinAlt', label: '贴图（备用）' },
    { key: 'quickOcr', label: 'OCR 识字' },
    { key: 'toggleAllPins', label: '显示 / 隐藏贴图' },
    { key: 'openDashboard', label: '打开主面板' },
  ];

  return (
    <div className="w-full h-full bg-[#f5f7fb] dark:bg-[#0b0e14] text-slate-900 dark:text-slate-100 flex overflow-hidden">
      {/* Left Navigation Sidebar */}
      <aside className="w-[228px] shrink-0 border-r border-slate-200/90 dark:border-white/10 bg-white dark:bg-[#0e121b] flex flex-col">
        {/* macOS Traffic Lights Safe Drag Bar */}
        {isMac && <div className="h-10 shrink-0 app-drag" />}

        {/* Brand Logo Header */}
        <div className={`px-4 ${isMac ? 'pt-1 pb-2' : 'pt-4 pb-2'} flex items-center gap-2.5 app-drag`}>
          <img
            src={logoImg}
            alt="SnapAura"
            className="w-9 h-9 rounded-xl shrink-0 ring-1 ring-black/6 dark:ring-white/10"
            draggable={false}
          />
          <div>
            <div className="text-sm font-bold tracking-tight leading-none text-slate-900 dark:text-white">
              SnapAura
            </div>
            <div className="text-[10px] text-slate-500 dark:text-slate-400 mt-1">
              v{sysInfo?.appVersion ?? '1.0.0'}
            </div>
          </div>
        </div>

        {/* Quick Actions */}
        <div className="px-3 mt-3 space-y-1.5">
          <button
            type="button"
            onClick={() => void window.snapaura.startCapture('standard', true)}
            className="w-full py-2.5 px-3 rounded-xl bg-gradient-to-r from-sky-500 to-indigo-500 hover:from-sky-400 hover:to-indigo-400 text-white text-xs font-semibold flex items-center justify-between shadow-sm cursor-pointer transition-colors duration-100"
          >
            <span className="flex items-center gap-2">
              <Camera className="w-4 h-4" />
              截屏
            </span>
            <kbd className="px-1.5 py-0.5 rounded bg-black/20 text-[10px] font-mono">
              {prettyAccel(settings?.shortcuts.capture ?? 'F1', isMac)}
            </kbd>
          </button>

          <button
            type="button"
            onClick={() => void window.snapaura.startCapture('record', true)}
            className="w-full py-2 px-3 rounded-xl bg-rose-500/10 hover:bg-rose-500/18 dark:bg-rose-500/15 dark:hover:bg-rose-500/25 text-rose-600 dark:text-rose-200 text-xs font-medium flex items-center justify-between cursor-pointer transition-colors duration-100 border border-rose-500/20 dark:border-rose-500/25"
          >
            <span className="flex items-center gap-2">
              <Video className="w-3.5 h-3.5 text-rose-500 dark:text-rose-400" />
              录屏
            </span>
            <kbd className="text-[10px] font-mono text-rose-500/80 dark:text-rose-300/80">
              {prettyAccel(settings?.shortcuts.record ?? 'CommandOrControl+Shift+R', isMac)}
            </kbd>
          </button>

          <button
            type="button"
            onClick={() => void window.snapaura.startCapture('ocr', true)}
            className="w-full py-2 px-3 rounded-xl bg-slate-100/90 hover:bg-slate-200/80 dark:bg-white/[0.06] dark:hover:bg-white/[0.11] text-xs text-slate-700 dark:text-slate-200 flex items-center justify-between cursor-pointer transition-colors duration-100 border border-slate-200/80 dark:border-white/[0.06]"
          >
            <span className="flex items-center gap-2">
              <Sparkles className="w-3.5 h-3.5 text-amber-500 dark:text-amber-300" />
              OCR 识字
            </span>
            <kbd className="text-[10px] font-mono text-slate-500 dark:text-slate-400">
              {prettyAccel(settings?.shortcuts.quickOcr ?? 'CommandOrControl+Shift+O', isMac)}
            </kbd>
          </button>

          <button
            type="button"
            onClick={async () => {
              const res = await window.snapaura.pinFromClipboard();
              if (!res.created && res.reason) showToast(res.reason);
              else showToast('已从剪贴板创建悬浮贴图');
            }}
            className="w-full py-2 px-3 rounded-xl bg-slate-100/80 hover:bg-slate-200/80 dark:bg-white/[0.05] dark:hover:bg-white/[0.1] text-xs text-slate-700 dark:text-slate-200 flex items-center justify-between cursor-pointer transition-colors duration-100 border border-slate-200/80 dark:border-white/[0.06]"
          >
            <span className="flex items-center gap-2">
              <ClipboardPaste className="w-3.5 h-3.5 text-sky-500 dark:text-sky-300" />
              贴图
            </span>
            <kbd className="text-[10px] font-mono text-slate-500 dark:text-slate-400">
              {prettyAccel(settings?.shortcuts.pin ?? 'F3', isMac)}
            </kbd>
          </button>
        </div>

        {/* Navigation Tabs */}
        <nav className="px-3 mt-5 space-y-1 flex-1">
          {[
            { id: 'history' as const, label: '历史记录', icon: <History className="w-4 h-4" />, badge: history.length },
            { id: 'pins' as const, label: '活动贴图', icon: <Layers className="w-4 h-4" />, badge: pins.length },
            { id: 'settings' as const, label: '设置', icon: <Settings className="w-4 h-4" /> },
          ].map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              className={`w-full px-3 py-2 rounded-xl text-xs font-medium flex items-center justify-between cursor-pointer transition-colors duration-100 ${
                tab === item.id
                  ? 'bg-sky-500/12 dark:bg-sky-500/18 text-sky-600 dark:text-sky-300 border border-sky-500/25 dark:border-sky-400/25'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-white/6 border border-transparent'
              }`}
            >
              <span className="flex items-center gap-2.5">
                {item.icon}
                {item.label}
              </span>
              {item.badge !== undefined && item.badge > 0 && (
                <span className="px-1.5 py-0.5 rounded-full bg-slate-200/80 dark:bg-white/10 text-[10px] font-mono">
                  {item.badge}
                </span>
              )}
            </button>
          ))}
        </nav>

        {/* Quick Theme Switcher */}
        {settings && (
          <div className="p-3 border-t border-slate-200/90 dark:border-white/10">
            <div className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-slate-100 dark:bg-white/[0.05] border border-slate-200/80 dark:border-white/[0.07] text-[11px]">
              {(
                [
                  { id: 'light', label: '日光', icon: <Sun className="w-3 h-3" /> },
                  { id: 'dark', label: '夜览', icon: <Moon className="w-3 h-3" /> },
                  { id: 'system', label: '自动', icon: <Monitor className="w-3 h-3" /> },
                ] as const
              ).map((t) => {
                const active = settings.theme === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => void updateSetting({ theme: t.id })}
                    className={`py-1.5 rounded-lg flex items-center justify-center gap-1 cursor-pointer transition-colors duration-100 font-medium ${
                      active
                        ? 'bg-white dark:bg-sky-500 text-slate-900 dark:text-white shadow-xs'
                        : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                    }`}
                  >
                    {t.icon}
                    <span>{t.label}</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </aside>

      {/* Main Content Area */}
      <main className="flex-1 flex flex-col min-w-0 overflow-hidden">
        {/* Top macOS Drag Region */}
        <div className="h-10 shrink-0 app-drag border-b border-slate-200/80 dark:border-white/[0.06] bg-[#f5f7fb] dark:bg-[#0b0e14] px-6 flex items-center text-xs font-medium text-slate-700 dark:text-slate-300">
          {tab === 'history' && '历史记录'}
          {tab === 'pins' && '活动贴图'}
          {tab === 'settings' && '设置'}
        </div>

        {/* macOS Screen Recording Permission Warning Banner */}
        {sysInfo && sysInfo.platform === 'darwin' && !sysInfo.screenRecordingGranted && (
          <div className="mx-6 mt-4 p-3.5 rounded-2xl bg-amber-500/12 border border-amber-500/30 flex items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <ShieldAlert className="w-5 h-5 text-amber-500 dark:text-amber-400 shrink-0" />
              <div className="text-xs">
                <div className="font-semibold text-amber-800 dark:text-amber-200">
                  需要开启「屏幕录制」权限
                </div>
                <div className="text-amber-700/80 dark:text-amber-200/75 mt-0.5">
                  在系统设置勾选 SnapAura 后，点击右侧「重启生效」即可。
                </div>
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={async () => {
                  await window.snapaura.requestPermission();
                  await window.snapaura.openPrivacySettings();
                }}
                className="px-3 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-xs cursor-pointer"
              >
                去系统设置授权
              </button>
              <button
                type="button"
                onClick={() => void window.snapaura.relaunchApp()}
                className="px-2.5 py-1.5 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 text-amber-800 dark:text-amber-200 font-medium text-xs cursor-pointer"
                title="勾选权限后点击这里一键重启使其立即生效"
              >
                已授权，重启生效
              </button>
              <button
                type="button"
                onClick={async () => {
                  const info = await window.snapaura.getSystemInfo();
                  setSysInfo(info);
                  if (info.screenRecordingGranted) {
                    showToast('已检测到屏幕录制权限');
                  } else {
                    showToast('如刚在系统设置勾选，请点「已授权，重启生效」');
                  }
                }}
                className="p-1.5 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 text-amber-700 dark:text-amber-200 cursor-pointer"
                title="重新检测权限"
              >
                <RefreshCw className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}

        {/* TAB 1: HISTORY GALLERY */}
        {tab === 'history' && (
          <div className="flex-1 flex flex-col min-h-0 p-6 space-y-4">
            {/* Search & Filter Row */}
            <div className="flex items-center justify-between gap-3 flex-wrap">
              <div className="relative flex-1 min-w-[240px] max-w-md">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="搜索 OCR 文字、来源应用名..."
                  className="w-full pl-9 pr-3 py-2 rounded-xl bg-white dark:bg-white/[0.06] border border-slate-200 dark:border-white/10 text-xs text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:border-sky-500 shadow-2xs dark:shadow-none"
                />
              </div>

              <div className="flex items-center gap-2">
                <div className="flex bg-white dark:bg-white/[0.05] rounded-xl p-1 text-xs border border-slate-200 dark:border-white/[0.06] shadow-2xs dark:shadow-none">
                  {(
                    [
                      { id: 'all', label: '全部' },
                      { id: 'image', label: '截图' },
                      { id: 'video', label: '录屏' },
                      { id: 'ocr', label: '含文字' },
                      { id: 'pin', label: '贴图' },
                    ] as const
                  ).map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => setHistoryFilter(f.id)}
                      className={`px-2.5 py-1 rounded-lg cursor-pointer transition ${
                        historyFilter === f.id
                          ? 'bg-sky-500 text-white font-medium'
                          : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                      }`}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>

                {history.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      void window.snapaura.clearHistory();
                      showToast('已清空截图历史');
                    }}
                    className="px-2.5 py-1.5 rounded-xl bg-white dark:bg-white/[0.05] border border-slate-200 dark:border-transparent hover:bg-rose-500/15 text-xs text-slate-500 dark:text-slate-400 hover:text-rose-600 dark:hover:text-rose-300 cursor-pointer transition"
                  >
                    清空历史
                  </button>
                )}
              </div>
            </div>

            {/* Gallery Grid (progressively paginated to minimize DOM & GPU image layer RAM) */}
            <div
              className="flex-1 overflow-y-auto pr-1"
              onScroll={(e) => {
                const el = e.currentTarget;
                if (
                  visibleHistoryCount < filteredHistory.length &&
                  el.scrollHeight - el.scrollTop - el.clientHeight < 280
                ) {
                  setVisibleHistoryCount((c) => Math.min(filteredHistory.length, c + 24));
                }
              }}
            >
              {filteredHistory.length === 0 ? (
                <div className="h-full flex flex-col items-center justify-center text-center py-16">
                  <div className="w-16 h-16 rounded-2xl bg-gradient-to-br from-sky-500/15 to-indigo-500/15 border border-sky-500/20 dark:border-white/10 flex items-center justify-center mb-4">
                    <Camera className="w-7 h-7 text-sky-500 dark:text-sky-400" />
                  </div>
                  <h3 className="text-sm font-medium text-slate-600 dark:text-slate-300">
                    {history.length === 0 ? '暂无记录' : '无匹配结果'}
                  </h3>
                  {history.length === 0 && (
                    <p className="text-xs text-slate-400 dark:text-slate-500 mt-1.5 flex items-center gap-1.5">
                      <kbd className="px-1.5 py-0.5 rounded bg-slate-200/80 dark:bg-white/10 text-sky-600 dark:text-sky-300 font-mono">
                        {prettyAccel(settings?.shortcuts.capture ?? 'F1', isMac)}
                      </kbd>
                      <span>截屏</span>
                      <span>·</span>
                      <kbd className="px-1.5 py-0.5 rounded bg-slate-200/80 dark:bg-white/10 text-rose-600 dark:text-rose-300 font-mono">
                        {prettyAccel(settings?.shortcuts.record ?? 'CommandOrControl+Shift+R', isMac)}
                      </kbd>
                      <span>录屏</span>
                    </p>
                  )}
                </div>
              ) : (
                <>
                <div className="grid grid-cols-2 lg:grid-cols-3 gap-4">
                  {filteredHistory.slice(0, visibleHistoryCount).map((item) => {
                    const isVideo = item.mediaType === 'video' || item.mediaType === 'gif';
                    const durText =
                      item.durationSec !== undefined
                        ? `${String(Math.floor(item.durationSec / 60)).padStart(2, '0')}:${String(
                            Math.round(item.durationSec) % 60
                          ).padStart(2, '0')}`
                        : '';
                    return (
                      <div
                        key={item.id}
                        className="group rounded-2xl overflow-hidden bg-white dark:bg-[#121722] border border-slate-200/90 dark:border-white/10 hover:border-sky-400 dark:hover:border-sky-400/50 shadow-xs dark:shadow-none transition flex flex-col"
                      >
                        {/* Thumbnail preview */}
                        <div className="relative h-40 bg-slate-100 dark:bg-slate-950/80 flex items-center justify-center overflow-hidden">
                          <img
                            src={item.thumbnailDataUrl}
                            alt=""
                            loading="lazy"
                            decoding="async"
                            className="max-w-full max-h-full object-contain"
                          />
                          {isVideo && (
                            <div className="absolute inset-0 flex items-center justify-center pointer-events-none group-hover:opacity-0 transition-opacity">
                              <div className="w-11 h-11 rounded-full bg-black/65 border border-white/25 flex items-center justify-center shadow-lg">
                                <Play className="w-5 h-5 text-white fill-white ml-0.5" />
                              </div>
                            </div>
                          )}

                          {/* Hover Actions Overlay */}
                          <div className="absolute inset-0 bg-slate-950/65 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center gap-1.5 p-2">
                            {isVideo ? (
                              <>
                                <button
                                  type="button"
                                  onClick={() => void window.snapaura.openHistoryRecording(item.id)}
                                  title="播放预览"
                                  className="p-2 rounded-xl bg-rose-500 hover:bg-rose-400 text-white cursor-pointer transition"
                                >
                                  <Play className="w-4 h-4 fill-current" />
                                </button>
                                <button
                                  type="button"
                                  onClick={async () => {
                                    await window.snapaura.copyHistory(item.id);
                                    showToast('已复制文件到剪贴板，可直接 ⌘V 发送');
                                  }}
                                  title="复制视频/GIF文件"
                                  className="p-2 rounded-xl bg-white/15 hover:bg-sky-500 text-white cursor-pointer transition"
                                >
                                  <Copy className="w-4 h-4" />
                                </button>
                                {item.mediaType === 'video' && (
                                  <button
                                    type="button"
                                    onClick={async () => {
                                      showToast('正在转换导出 GIF...');
                                      const res = await window.snapaura.exportHistoryGif(item.id);
                                      if (res.saved) showToast('GIF 导出成功');
                                    }}
                                    title="导出为 GIF 动图"
                                    className="p-2 rounded-xl bg-white/15 hover:bg-amber-500 text-white cursor-pointer transition"
                                  >
                                    <Film className="w-4 h-4" />
                                  </button>
                                )}
                              </>
                            ) : (
                              <>
                                <button
                                  type="button"
                                  onClick={async () => {
                                    await window.snapaura.copyHistory(item.id);
                                    showToast('已复制到剪贴板');
                                  }}
                                  title="复制图片"
                                  className="p-2 rounded-xl bg-white/15 hover:bg-sky-500 text-white cursor-pointer transition"
                                >
                                  <Copy className="w-4 h-4" />
                                </button>
                                <button
                                  type="button"
                                  onClick={async () => {
                                    await window.snapaura.pinHistory(item.id);
                                    showToast('已重新贴图到屏幕');
                                  }}
                                  title="贴图到屏幕"
                                  className="p-2 rounded-xl bg-white/15 hover:bg-sky-500 text-white cursor-pointer transition"
                                >
                                  <Pin className="w-4 h-4" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void handleRunHistoryOcr(item)}
                                  title="OCR 识字"
                                  className="p-2 rounded-xl bg-white/15 hover:bg-amber-500 text-white cursor-pointer transition"
                                >
                                  <Sparkles className="w-4 h-4" />
                                </button>
                              </>
                            )}
                            <button
                              type="button"
                              onClick={() => void window.snapaura.revealHistory(item.id)}
                              title="在访达/文件夹中显示"
                              className="p-2 rounded-xl bg-white/15 hover:bg-white/25 text-white cursor-pointer transition"
                            >
                              <FolderOpen className="w-4 h-4" />
                            </button>
                            <button
                              type="button"
                              onClick={() => void window.snapaura.deleteHistory(item.id)}
                              title="删除"
                              className="p-2 rounded-xl bg-white/15 hover:bg-rose-500 text-white cursor-pointer transition"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>

                          <div className="absolute top-2 left-2 px-2 py-0.5 rounded-md bg-black/70 text-[10px] font-mono text-slate-100">
                            {item.width}×{item.height}
                          </div>
                          {isVideo ? (
                            <div className="absolute top-2 right-2 px-1.5 py-0.5 rounded-md bg-rose-500/90 text-white text-[10px] font-mono font-bold flex items-center gap-1">
                              <span>{item.mediaType === 'gif' ? 'GIF' : 'MP4'}</span>
                              {durText && <span>{durText}</span>}
                            </div>
                          ) : item.ocrText ? (
                            <div className="absolute top-2 right-2 px-1.5 py-0.5 rounded-md bg-amber-500/90 text-slate-950 text-[10px] font-bold">
                              OCR
                            </div>
                          ) : null}
                        </div>

                        {/* Metadata footer */}
                        <div className="px-3 py-2.5 text-xs space-y-1">
                          <div className="flex items-center justify-between text-slate-500 dark:text-slate-400">
                            <span className="truncate max-w-[140px] text-slate-800 dark:text-slate-200 font-medium">
                              {item.sourceApp || (isVideo ? '区域录屏' : '区域截图')}
                            </span>
                            <span className="text-[11px]">{formatRelativeTime(item.createdAt)}</span>
                          </div>
                          {item.ocrText && (
                            <p className="text-[11px] text-slate-500 dark:text-slate-400 line-clamp-1">
                              {item.ocrText}
                            </p>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
                {visibleHistoryCount < filteredHistory.length && (
                  <div className="py-4 flex justify-center">
                    <button
                      type="button"
                      onClick={() => setVisibleHistoryCount((c) => Math.min(filteredHistory.length, c + 24))}
                      className="px-4 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-white/[0.06] dark:hover:bg-white/[0.1] text-xs text-slate-600 dark:text-slate-300 cursor-pointer transition"
                    >
                      加载更多（剩余 {filteredHistory.length - visibleHistoryCount} 条）
                    </button>
                  </div>
                )}
                </>
              )}
            </div>
          </div>
        )}

        {/* TAB 2: ACTIVE PINS MANAGER */}
        {tab === 'pins' && (
          <div className="flex-1 flex flex-col min-h-0 p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold">活动贴图 ({pins.length})</h2>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={pins.length === 0}
                  onClick={() => void window.snapaura.toggleAllPins()}
                  className="px-3 py-1.5 rounded-xl bg-white dark:bg-white/8 border border-slate-200 dark:border-transparent hover:bg-slate-100 dark:hover:bg-white/15 disabled:opacity-40 text-xs flex items-center gap-1.5 cursor-pointer"
                >
                  <EyeOff className="w-3.5 h-3.5" />
                  <span>显示 / 隐藏全部</span>
                </button>
                <button
                  type="button"
                  disabled={pins.length === 0}
                  onClick={() => void window.snapaura.closeAllPins()}
                  className="px-3 py-1.5 rounded-xl bg-rose-500/12 hover:bg-rose-500/20 disabled:opacity-40 text-xs text-rose-600 dark:text-rose-300 flex items-center gap-1.5 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>关闭全部</span>
                </button>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto space-y-2.5">
              {pins.length === 0 ? (
                <div className="h-64 flex flex-col items-center justify-center text-slate-400 dark:text-slate-500 text-xs space-y-2">
                  <Pin className="w-7 h-7 opacity-60" />
                  <p>暂无活动贴图</p>
                </div>
              ) : (
                pins.map((p) => (
                  <div
                    key={p.id}
                    className="p-3 rounded-2xl bg-white dark:bg-[#121722] border border-slate-200/90 dark:border-white/10 shadow-2xs dark:shadow-none flex items-center justify-between gap-4"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="w-14 h-12 rounded-xl overflow-hidden bg-slate-100 dark:bg-slate-950 border border-slate-200 dark:border-white/10 flex items-center justify-center shrink-0">
                        {p.kind === 'image' && p.thumbnailDataUrl && (
                          <img src={p.thumbnailDataUrl} alt="" className="w-full h-full object-cover" />
                        )}
                        {p.kind === 'color' && (
                          <div className="w-full h-full" style={{ backgroundColor: p.colorValue }} />
                        )}
                        {p.kind === 'text' && (
                          <span className="text-[10px] text-sky-600 dark:text-sky-300 font-semibold">TEXT</span>
                        )}
                      </div>
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-semibold text-slate-900 dark:text-white">
                            {p.kind === 'image'
                              ? `图片贴图 (${p.width}×${p.height})`
                              : p.kind === 'color'
                                ? `色卡 ${p.colorValue}`
                                : '文字便签'}
                          </span>
                          <span className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-white/8 text-[10px] text-slate-600 dark:text-slate-300">
                            {p.group}
                          </span>
                          {p.clickThrough && (
                            <span className="px-1.5 py-0.5 rounded bg-amber-500/20 text-[10px] text-amber-700 dark:text-amber-300 font-medium">
                              鼠标穿透中
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 truncate">
                          缩放 {Math.round(p.zoom * 100)}% · 透明度 {Math.round(p.opacity * 100)}%
                          {p.previewText ? ` · "${p.previewText}"` : ''}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      {p.clickThrough && (
                        <button
                          type="button"
                          onClick={() => void window.snapaura.togglePinClickThrough(p.id, false)}
                          className="px-2.5 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-semibold flex items-center gap-1 cursor-pointer"
                        >
                          <Ghost className="w-3.5 h-3.5" />
                          <span>解除穿透</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => void window.snapaura.focusPin(p.id)}
                        className="px-2.5 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 dark:bg-white/8 dark:hover:bg-white/15 text-xs text-slate-700 dark:text-slate-200 flex items-center gap-1 cursor-pointer"
                      >
                        <Eye className="w-3.5 h-3.5" />
                        <span>定位</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => void window.snapaura.togglePinThumbnail(p.id)}
                        className="px-2.5 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 dark:bg-white/8 dark:hover:bg-white/15 text-xs text-slate-700 dark:text-slate-200 cursor-pointer"
                      >
                        {p.thumbnailMode ? '还原' : '缩略图'}
                      </button>
                      <button
                        type="button"
                        onClick={() => void window.snapaura.closePin(p.id)}
                        className="p-1.5 rounded-lg text-rose-500 dark:text-rose-400 hover:bg-rose-500/15 cursor-pointer"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        )}

        {/* TAB 3: SETTINGS */}
        {tab === 'settings' && settings && (
          <div className="flex-1 flex flex-col min-h-0">
            {/* Settings Sub-Navigation */}
            <div className="px-6 pt-4 pb-2 shrink-0">
              <div className="inline-flex items-center gap-1 p-1 rounded-xl bg-white dark:bg-white/[0.05] border border-slate-200/90 dark:border-white/[0.08] shadow-2xs dark:shadow-none text-xs">
                {(
                  [
                    { id: 'general', label: '常规', icon: <SlidersHorizontal className="w-3.5 h-3.5" /> },
                    { id: 'shortcuts', label: '快捷键', icon: <Keyboard className="w-3.5 h-3.5" /> },
                    { id: 'recording', label: '录屏', icon: <Video className="w-3.5 h-3.5" /> },
                    { id: 'about', label: '关于', icon: <Info className="w-3.5 h-3.5" /> },
                  ] as const
                ).map((sub) => {
                  const active = settingsTab === sub.id;
                  return (
                    <button
                      key={sub.id}
                      type="button"
                      onClick={() => setSettingsTab(sub.id)}
                      className={`px-3.5 py-1.5 rounded-lg flex items-center gap-1.5 font-medium cursor-pointer transition ${
                        active
                          ? 'bg-sky-500 text-white shadow-xs'
                          : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                      }`}
                    >
                      {sub.icon}
                      <span>{sub.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="flex-1 overflow-y-auto px-6 py-4 space-y-5">
              {/* SUB-TAB: GENERAL */}
              {settingsTab === 'general' && (
                <>
                  {/* Appearance */}
                  <section className="rounded-2xl bg-white dark:bg-[#121722] border border-slate-200/90 dark:border-white/10 shadow-2xs dark:shadow-none p-5 space-y-3">
                    <h3 className="text-sm font-semibold">外观</h3>
                    <div className="grid grid-cols-3 gap-2.5 text-xs">
                      {(
                        [
                          { id: 'light', label: '日光', icon: <Sun className="w-4 h-4 text-amber-500" /> },
                          { id: 'dark', label: '夜览', icon: <Moon className="w-4 h-4 text-indigo-400" /> },
                          { id: 'system', label: '跟随系统', icon: <Monitor className="w-4 h-4 text-sky-500" /> },
                        ] as const
                      ).map((t) => {
                        const selected = settings.theme === t.id;
                        return (
                          <button
                            key={t.id}
                            type="button"
                            onClick={() => void updateSetting({ theme: t.id })}
                            className={`px-3.5 py-2.5 rounded-xl border cursor-pointer transition flex items-center justify-center gap-2 font-medium ${
                              selected
                                ? 'bg-sky-500/10 border-sky-500 ring-1 ring-sky-500/40 text-slate-900 dark:text-white'
                                : 'bg-slate-50 dark:bg-white/[0.03] border-slate-200/90 dark:border-white/[0.06] text-slate-600 dark:text-slate-300 hover:border-slate-300 dark:hover:border-white/20'
                            }`}
                          >
                            {t.icon}
                            <span>{t.label}</span>
                          </button>
                        );
                      })}
                    </div>
                  </section>

                  {/* Startup & Close */}
                  <section className="rounded-2xl bg-white dark:bg-[#121722] border border-slate-200/90 dark:border-white/10 shadow-2xs dark:shadow-none p-5 space-y-3">
                    <h3 className="text-sm font-semibold">启动与关闭</h3>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                      <label className="flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-white/[0.03] border border-slate-200/80 dark:border-white/[0.06] cursor-pointer">
                        <span className="font-medium text-slate-900 dark:text-slate-100">开机静默启动</span>
                        <input
                          type="checkbox"
                          checked={Boolean(settings.launchAtLogin)}
                          onChange={(e) => void updateSetting({ launchAtLogin: e.target.checked })}
                          className="w-4 h-4 accent-sky-500 cursor-pointer"
                        />
                      </label>

                      {isMac && (
                        <label className="flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-white/[0.03] border border-slate-200/80 dark:border-white/[0.06] cursor-pointer">
                          <span className="font-medium text-slate-900 dark:text-slate-100">仅在菜单栏运行</span>
                          <input
                            type="checkbox"
                            checked={Boolean(settings.hideDockWhenClosed)}
                            onChange={(e) => void updateSetting({ hideDockWhenClosed: e.target.checked })}
                            className="w-4 h-4 accent-sky-500 cursor-pointer"
                          />
                        </label>
                      )}
                    </div>

                    <div className="flex items-center justify-between gap-3 pt-1 text-xs">
                      <span className="font-medium text-slate-900 dark:text-slate-100">关闭主窗口时</span>
                      <div className="inline-flex items-center gap-1 p-1 rounded-xl bg-slate-100 dark:bg-white/[0.05] border border-slate-200/80 dark:border-white/[0.06]">
                        {(
                          [
                            { id: 'tray', label: '托管到状态栏' },
                            { id: 'quit', label: '退出程序' },
                          ] as const
                        ).map((opt) => {
                          const active = (settings.closeBehavior ?? 'tray') === opt.id;
                          return (
                            <button
                              key={opt.id}
                              type="button"
                              onClick={() => void updateSetting({ closeBehavior: opt.id })}
                              className={`px-3 py-1 rounded-lg font-medium cursor-pointer transition ${
                                active
                                  ? 'bg-sky-500 text-white shadow-xs'
                                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                              }`}
                            >
                              {opt.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </section>

                  {/* Capture & Pin */}
                  <section className="rounded-2xl bg-white dark:bg-[#121722] border border-slate-200/90 dark:border-white/10 shadow-2xs dark:shadow-none p-5 space-y-3.5">
                    <h3 className="text-sm font-semibold">截屏与贴图</h3>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                      {[
                        { key: 'autoDetectWindows' as const, label: '窗口自动吸附' },
                        { key: 'showMagnifier' as const, label: '像素放大镜与取色' },
                        { key: 'retinaExport' as const, label: 'Retina 高清 (2x) 导出' },
                        { key: 'defaultPinShadow' as const, label: '贴图阴影' },
                        { key: 'playSound' as const, label: '快门提示音' },
                        { key: 'autoSaveEnabled' as const, label: '自动保存到文件夹' },
                      ].map((opt) => (
                        <label
                          key={opt.key}
                          className="flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-white/[0.03] border border-slate-200/80 dark:border-white/[0.06] cursor-pointer"
                        >
                          <span className="font-medium text-slate-900 dark:text-slate-100">{opt.label}</span>
                          <input
                            type="checkbox"
                            checked={Boolean(settings[opt.key])}
                            onChange={(e) => void updateSetting({ [opt.key]: e.target.checked })}
                            className="w-4 h-4 accent-sky-500 cursor-pointer"
                          />
                        </label>
                      ))}
                    </div>

                    {/* Save directory */}
                    <div className="flex items-center justify-between gap-3 pt-2 border-t border-slate-200/80 dark:border-white/[0.06] text-xs">
                      <div className="min-w-0">
                        <div className="font-medium text-slate-800 dark:text-slate-200">保存目录</div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate mt-0.5 font-mono">
                          {settings.autoSaveDir}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={async () => {
                          const dir = await window.snapaura.chooseDirectory();
                          if (dir) {
                            await updateSetting({ autoSaveDir: dir });
                            showToast('已更新保存目录');
                          }
                        }}
                        className="px-3 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 dark:bg-white/8 dark:hover:bg-white/15 text-slate-700 dark:text-slate-200 shrink-0 cursor-pointer"
                      >
                        更改
                      </button>
                    </div>
                  </section>
                </>
              )}

              {/* SUB-TAB: SHORTCUTS */}
              {settingsTab === 'shortcuts' && (
                <section className="rounded-2xl bg-white dark:bg-[#121722] border border-slate-200/90 dark:border-white/10 shadow-2xs dark:shadow-none p-5">
                  <div className="divide-y divide-slate-200/80 dark:divide-white/[0.06]">
                    {shortcutLabels.map((item) => {
                      const val = settings.shortcuts[item.key];
                      const status = sysInfo?.shortcutStatuses.find((s) => s.key === item.key);
                      const isRec = recordingKey === item.key;

                      return (
                        <div key={item.key} className="py-2.5 first:pt-0 last:pb-0 flex items-center justify-between gap-4">
                          <span className="text-xs font-medium text-slate-800 dark:text-slate-200">{item.label}</span>

                          <div className="flex items-center gap-2">
                            {status && val && !status.registered && (
                              <span className="text-[10px] px-1.5 py-0.5 rounded bg-rose-500/15 text-rose-600 dark:text-rose-300">
                                冲突
                              </span>
                            )}
                            <button
                              type="button"
                              onClick={() => setRecordingKey(isRec ? null : item.key)}
                              className={`min-w-[120px] px-3 py-1.5 rounded-lg text-xs font-mono text-center cursor-pointer transition border ${
                                isRec
                                  ? 'bg-sky-500/15 border-sky-500 text-sky-600 dark:text-sky-200 animate-pulse'
                                  : 'bg-slate-100 dark:bg-slate-950/80 border-slate-200 dark:border-white/12 text-slate-800 dark:text-slate-200 hover:border-sky-400'
                              }`}
                            >
                              {isRec ? '按下快捷键...' : prettyAccel(val, isMac)}
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </section>
              )}

              {/* SUB-TAB: RECORDING */}
              {settingsTab === 'recording' && (
                <section className="rounded-2xl bg-white dark:bg-[#121722] border border-slate-200/90 dark:border-white/10 shadow-2xs dark:shadow-none p-5 text-xs">
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    <div className="px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-white/[0.03] border border-slate-200/80 dark:border-white/[0.06] flex items-center justify-between">
                      <span className="font-medium text-slate-900 dark:text-slate-100">默认帧率</span>
                      <div className="flex bg-slate-200/80 dark:bg-white/8 rounded-lg p-0.5">
                        {([15, 30, 60] as const).map((f) => (
                          <button
                            key={f}
                            type="button"
                            onClick={() => void updateSetting({ recordDefaultFps: f })}
                            className={`px-2 py-1 rounded-md font-mono cursor-pointer ${
                              settings.recordDefaultFps === f
                                ? 'bg-sky-500 text-white font-semibold'
                                : 'text-slate-600 dark:text-slate-300'
                            }`}
                          >
                            {f}p
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-white/[0.03] border border-slate-200/80 dark:border-white/[0.06] flex items-center justify-between">
                      <span className="font-medium text-slate-900 dark:text-slate-100">默认音频</span>
                      <div className="flex bg-slate-200/80 dark:bg-white/8 rounded-lg p-0.5">
                        {(
                          [
                            { id: 'none', label: '静音' },
                            { id: 'system', label: '系统' },
                            { id: 'mic', label: '麦' },
                          ] as const
                        ).map((a) => (
                          <button
                            key={a.id}
                            type="button"
                            onClick={() => void updateSetting({ recordDefaultAudio: a.id })}
                            className={`px-2 py-1 rounded-md cursor-pointer ${
                              settings.recordDefaultAudio === a.id
                                ? 'bg-emerald-500 text-white font-semibold'
                                : 'text-slate-600 dark:text-slate-300'
                            }`}
                          >
                            {a.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    <label className="flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-white/[0.03] border border-slate-200/80 dark:border-white/[0.06] cursor-pointer">
                      <span className="font-medium text-slate-900 dark:text-slate-100">录制鼠标指针</span>
                      <input
                        type="checkbox"
                        checked={Boolean(settings.recordShowCursor)}
                        onChange={(e) => void updateSetting({ recordShowCursor: e.target.checked })}
                        className="w-4 h-4 accent-sky-500 cursor-pointer"
                      />
                    </label>

                    <label className="flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-white/[0.03] border border-slate-200/80 dark:border-white/[0.06] cursor-pointer">
                      <span className="font-medium text-slate-900 dark:text-slate-100">3 秒倒计时</span>
                      <input
                        type="checkbox"
                        checked={Boolean(settings.recordCountdown)}
                        onChange={(e) => void updateSetting({ recordCountdown: e.target.checked })}
                        className="w-4 h-4 accent-sky-500 cursor-pointer"
                      />
                    </label>
                  </div>
                </section>
              )}

              {/* SUB-TAB: ABOUT */}
              {settingsTab === 'about' && (
                <div className="max-w-lg mx-auto space-y-4 pt-2">
                  <section className="rounded-2xl bg-white dark:bg-[#121722] border border-slate-200/90 dark:border-white/10 shadow-2xs dark:shadow-none p-6 flex flex-col items-center text-center">
                    <img
                      src={logoImg}
                      alt={ABOUT_INFO.name}
                      className="w-14 h-14 rounded-2xl shadow-md mb-3"
                      draggable={false}
                    />
                    <h3 className="text-base font-bold tracking-tight text-slate-900 dark:text-white">
                      {ABOUT_INFO.name}
                    </h3>
                    <div className="mt-1.5 flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                      <span className="font-mono">v{sysInfo?.appVersion ?? '1.0.0'}</span>
                      <span>·</span>
                      <span>{ABOUT_INFO.license}</span>
                    </div>
                  </section>

                  <section className="rounded-2xl bg-white dark:bg-[#121722] border border-slate-200/90 dark:border-white/10 shadow-2xs dark:shadow-none divide-y divide-slate-200/80 dark:divide-white/[0.06] text-xs overflow-hidden">
                    <button
                      type="button"
                      disabled={checkingUpdate}
                      onClick={async () => {
                        if (updateResult?.hasUpdate) {
                          void window.snapaura.openExternalUrl(updateResult.releaseUrl);
                          return;
                        }
                        setCheckingUpdate(true);
                        try {
                          const res = await window.snapaura.checkForUpdate();
                          setUpdateResult(res);
                          if (res.error) showToast(res.error);
                          else if (res.hasUpdate) showToast(`发现新版本 v${res.latestVersion}`);
                          else showToast('已是最新版本');
                        } finally {
                          setCheckingUpdate(false);
                        }
                      }}
                      className="w-full px-4 py-3 flex items-center justify-between hover:bg-slate-50 dark:hover:bg-white/[0.04] disabled:opacity-60 cursor-pointer transition-colors duration-100"
                    >
                      <span className="flex items-center gap-2.5 font-medium text-slate-800 dark:text-slate-200">
                        <RefreshCw className={`w-4 h-4 text-emerald-500 dark:text-emerald-400 ${checkingUpdate ? 'animate-spin' : ''}`} />
                        <span>检查更新</span>
                      </span>
                      <span className="flex items-center gap-1.5 text-slate-500 dark:text-slate-400">
                        {checkingUpdate ? (
                          <span>检查中...</span>
                        ) : updateResult?.hasUpdate ? (
                          <span className="text-sky-600 dark:text-sky-400 font-medium">
                            v{updateResult.latestVersion} · 前往下载
                          </span>
                        ) : updateResult && !updateResult.error ? (
                          <span className="text-emerald-600 dark:text-emerald-400">已是最新版</span>
                        ) : (
                          <span>v{sysInfo?.appVersion ?? '1.0.0'}</span>
                        )}
                        <ExternalLink className="w-3.5 h-3.5 opacity-70" />
                      </span>
                    </button>
                    {[
                      {
                        icon: <User className="w-4 h-4 text-slate-500 dark:text-slate-400" />,
                        label: '作者',
                        value: ABOUT_INFO.author,
                        url: ABOUT_INFO.authorUrl,
                      },
                      {
                        icon: <Code2 className="w-4 h-4 text-sky-500 dark:text-sky-400" />,
                        label: '开源仓库',
                        value: 'GitHub',
                        url: ABOUT_INFO.repoUrl,
                      },
                      {
                        icon: <MessageSquare className="w-4 h-4 text-amber-500 dark:text-amber-400" />,
                        label: '意见反馈',
                        value: 'Issues',
                        url: ABOUT_INFO.issuesUrl,
                      },
                      {
                        icon: <Heart className="w-4 h-4 text-rose-500 dark:text-rose-400" />,
                        label: '赞助支持',
                        value: ABOUT_INFO.sponsorText,
                        url: ABOUT_INFO.sponsorUrl,
                      },
                    ].map((row) => (
                      <button
                        key={row.label}
                        type="button"
                        onClick={() => void window.snapaura.openExternalUrl(row.url)}
                        className="w-full px-4 py-3 flex items-center justify-between hover:bg-slate-50 dark:hover:bg-white/[0.04] cursor-pointer transition"
                      >
                        <span className="flex items-center gap-2.5 font-medium text-slate-800 dark:text-slate-200">
                          {row.icon}
                          <span>{row.label}</span>
                        </span>
                        <span className="flex items-center gap-1.5 text-slate-500 dark:text-slate-400">
                          <span>{row.value}</span>
                          <ExternalLink className="w-3.5 h-3.5 opacity-70" />
                        </span>
                      </button>
                    ))}
                  </section>
                </div>
              )}
            </div>
          </div>
        )}
      </main>

      {/* OCR Modal for History Items (lazy-loaded on demand) */}
      {ocrOpen && (
        <Suspense fallback={null}>
          <OcrModal
            result={ocrResult}
            loading={ocrLoading}
            error={ocrError}
            onClose={() => setOcrOpen(false)}
            onCopy={(text) => {
              void window.snapaura.copyText(text, false);
              showToast('已复制识别文本到剪贴板');
            }}
            onOpenUrl={(url) => void window.snapaura.openExternalUrl(url)}
          />
        </Suspense>
      )}

      {toast && (
        <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded-full bg-slate-900/95 text-xs text-white shadow-xl">
          {toast}
        </div>
      )}
    </div>
  );
};
