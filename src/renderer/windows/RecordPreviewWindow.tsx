import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  Film,
  FolderOpen,
  Loader2,
  Sparkles,
  Trash2,
} from 'lucide-react';
import type { RecordingResult } from '@shared/types';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatDuration(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
}

export const RecordPreviewWindow: React.FC = () => {
  const id = useMemo(() => {
    const hash = window.location.hash;
    const qIdx = hash.indexOf('?');
    return new URLSearchParams(qIdx >= 0 ? hash.slice(qIdx + 1) : '').get('id') ?? '';
  }, []);

  const [result, setResult] = useState<RecordingResult | null>(null);
  const [copied, setCopied] = useState(false);
  const [convertingGif, setConvertingGif] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 2000);
  }, []);

  useEffect(() => {
    if (!id) return;
    void window.snapaura.getRecordingPreview(id).then(setResult);
  }, [id]);

  const handleCopyFile = useCallback(async () => {
    if (!result) return;
    const ok = await window.snapaura.copyRecordingFile(result.filePath);
    if (ok) {
      setCopied(true);
      showToast('已复制文件');
      setTimeout(() => setCopied(false), 1800);
    } else {
      showToast('复制文件失败，请点击「在访达中显示」');
    }
  }, [result, showToast]);

  const handleSaveAs = useCallback(async () => {
    if (!result) return;
    const res = await window.snapaura.saveRecordingAs(result.filePath, result.format);
    if (res.saved) {
      showToast('已另存为文件');
    }
  }, [result, showToast]);

  const handleExportGif = useCallback(async () => {
    if (!result || result.format === 'gif' || convertingGif) return;
    setConvertingGif(true);
    try {
      const res = await window.snapaura.exportRecordingToGif(result.filePath);
      if (res.saved) {
        showToast(`GIF 导出成功 (${formatBytes(res.sizeBytes ?? 0)})`);
      }
    } catch (err) {
      showToast(`GIF 导出失败：${(err as Error).message}`);
    } finally {
      setConvertingGif(false);
    }
  }, [result, convertingGif, showToast]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === 'c') {
        e.preventDefault();
        void handleCopyFile();
      } else if (mod && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void handleSaveAs();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleCopyFile, handleSaveAs]);

  if (!result) {
    return (
      <div className="w-full h-full bg-[#f5f7fb] dark:bg-[#0b0e14] text-slate-500 dark:text-slate-400 flex items-center justify-center text-xs">
        正在加载录屏预览...
      </div>
    );
  }

  return (
    <div className="w-full h-full bg-[#f5f7fb] dark:bg-[#0b0e14] text-slate-900 dark:text-slate-100 flex flex-col overflow-hidden">
      {/* Header */}
      <header className="h-11 shrink-0 border-b border-slate-200 dark:border-white/10 pl-20 pr-4 flex items-center justify-between bg-white/90 dark:bg-[#101520]/90 app-drag">
        <div className="flex items-center gap-2 app-no-drag">
          <Film className="w-4 h-4 text-rose-500 dark:text-rose-400" />
          <span className="text-xs font-semibold">录屏完成</span>
          <span className="px-1.5 py-0.5 rounded bg-rose-500/15 dark:bg-rose-500/20 text-rose-600 dark:text-rose-300 text-[10px] font-mono uppercase">
            {result.format}
          </span>
        </div>
        <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400 app-no-drag">
          {result.width}×{result.height} · {formatDuration(result.durationSec)} ·{' '}
          {formatBytes(result.sizeBytes)}
        </div>
      </header>

      {/* Media Preview Area */}
      <main className="flex-1 min-h-0 p-4 flex items-center justify-center bg-slate-200/60 dark:bg-slate-950/60 overflow-hidden">
        {result.format === 'gif' ? (
          <img
            src={result.mediaUrl}
            alt="Recorded GIF"
            className="max-w-full max-h-full rounded-xl border border-slate-300/70 dark:border-white/10 shadow-xl object-contain"
          />
        ) : (
          <video
            src={result.mediaUrl}
            controls
            autoPlay
            loop
            muted
            playsInline
            className="max-w-full max-h-full rounded-xl border border-slate-300/70 dark:border-white/10 shadow-xl bg-black"
          />
        )}
      </main>

      {/* Action Bar */}
      <footer className="shrink-0 px-4 py-3 border-t border-slate-200 dark:border-white/10 bg-white dark:bg-[#101520] flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => void window.snapaura.revealRecordingFile(result.filePath)}
            className="px-2.5 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 dark:bg-white/8 dark:hover:bg-white/15 text-xs text-slate-700 dark:text-slate-200 flex items-center gap-1.5 cursor-pointer transition"
          >
            <FolderOpen className="w-3.5 h-3.5" />
            <span>定位文件</span>
          </button>

          {result.format === 'mp4' && (
            <button
              type="button"
              disabled={convertingGif}
              onClick={() => void handleExportGif()}
              className="px-2.5 py-1.5 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 disabled:opacity-50 text-xs text-amber-700 dark:text-amber-300 flex items-center gap-1.5 cursor-pointer transition"
            >
              {convertingGif ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Sparkles className="w-3.5 h-3.5" />
              )}
              <span>{convertingGif ? '转换中...' : '导出 GIF'}</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => void window.snapaura.deleteRecording(result.id)}
            title="删除录屏"
            className="p-1.5 rounded-lg text-slate-500 dark:text-slate-400 hover:text-rose-500 dark:hover:text-rose-400 hover:bg-rose-500/15 cursor-pointer transition"
          >
            <Trash2 className="w-4 h-4" />
          </button>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void handleSaveAs()}
            className="px-3 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 dark:bg-white/8 dark:hover:bg-white/15 text-xs text-slate-700 dark:text-slate-100 flex items-center gap-1.5 cursor-pointer transition"
          >
            <Download className="w-3.5 h-3.5" />
            <span>另存为</span>
          </button>

          <button
            type="button"
            onClick={() => void handleCopyFile()}
            className="px-3.5 py-1.5 rounded-lg bg-gradient-to-r from-sky-500 to-indigo-500 hover:from-sky-400 hover:to-indigo-400 text-xs font-semibold text-white flex items-center gap-1.5 cursor-pointer shadow-lg shadow-sky-500/25 transition"
          >
            {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
            <span>{copied ? '已复制文件' : '复制文件 (⌘C)'}</span>
          </button>
        </div>
      </footer>

      {toast && (
        <div className="fixed bottom-16 left-1/2 -translate-x-1/2 z-50 px-3.5 py-1.5 rounded-full bg-slate-900/95 text-xs text-white shadow-xl whitespace-nowrap">
          {toast}
        </div>
      )}
    </div>
  );
};
