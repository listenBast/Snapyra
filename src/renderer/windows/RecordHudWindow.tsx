import React, { useEffect, useRef, useState } from 'react';
import { GripVertical, Loader2, Pause, Play, Square, Trash2 } from 'lucide-react';
import type { RecordingLiveState } from '@shared/types';

function formatTimer(totalSec: number): string {
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export const RecordHudWindow: React.FC = () => {
  const [state, setState] = useState<RecordingLiveState | null>(null);
  const dragRef = useRef<{ screenX: number; screenY: number } | null>(null);

  useEffect(() => {
    void window.snapaura.getRecordingState().then(setState);
    return window.snapaura.onRecordingStateChanged(setState);
  }, []);

  const handlePointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest('button')) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = { screenX: e.screenX, screenY: e.screenY };
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    if (!dragRef.current) return;
    const dx = e.screenX - dragRef.current.screenX;
    const dy = e.screenY - dragRef.current.screenY;
    if (dx !== 0 || dy !== 0) {
      dragRef.current = { screenX: e.screenX, screenY: e.screenY };
      window.snapaura.moveRecordHudBy(dx, dy);
    }
  };

  const handlePointerUp = (e: React.PointerEvent) => {
    if (dragRef.current) {
      dragRef.current = null;
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    }
  };

  const status = state?.status ?? 'recording';
  const isPaused = status === 'paused';
  const isProcessing = status === 'processing';
  const isCountdown = status === 'countdown';

  return (
    <div
      className="w-full h-full flex items-center justify-center p-1 select-none"
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
    >
      <div className="glass-panel w-full h-full rounded-full px-3 flex items-center justify-between gap-2 text-slate-900 dark:text-slate-100 cursor-grab active:cursor-grabbing">
        {/* Left: Drag grip + Status dot + Live Timer */}
        <div className="flex items-center gap-2 min-w-0">
          <GripVertical className="w-3.5 h-3.5 text-slate-400 dark:text-slate-500 shrink-0" />
          {isProcessing ? (
            <Loader2 className="w-3.5 h-3.5 text-sky-500 dark:text-sky-400 animate-spin shrink-0" />
          ) : (
            <span
              className={`w-2.5 h-2.5 rounded-full shrink-0 ${
                isPaused
                  ? 'bg-amber-400'
                  : isCountdown
                    ? 'bg-sky-500 animate-pulse'
                    : 'bg-rose-500 animate-pulse shadow-[0_0_8px_rgba(244,63,94,0.8)]'
              }`}
            />
          )}
          <span className="font-mono text-sm font-semibold tabular-nums tracking-tight">
            {isProcessing
              ? '保存中'
              : isCountdown
                ? `准备 ${state?.countdownRemaining ?? 3}s`
                : formatTimer(state?.elapsedSec ?? 0)}
          </span>
          {state && !isProcessing && (
            <span className="text-[10px] font-mono uppercase px-1.5 py-0.5 rounded bg-slate-900/8 dark:bg-white/10 text-slate-600 dark:text-slate-300">
              {state.format === 'gif' ? 'GIF' : `${state.fps}p`}
            </span>
          )}
        </div>

        {/* Right: Pause/Resume, Stop, Discard */}
        <div className="flex items-center gap-1 shrink-0">
          {!isCountdown && !isProcessing && (
            <button
              type="button"
              onClick={() =>
                isPaused
                  ? void window.snapaura.resumeRecording()
                  : void window.snapaura.pauseRecording()
              }
              title={isPaused ? '继续录制' : '暂停录制'}
              className="w-7 h-7 rounded-full bg-slate-900/8 dark:bg-white/10 hover:bg-slate-900/15 dark:hover:bg-white/20 flex items-center justify-center text-slate-800 dark:text-slate-100 cursor-pointer transition"
            >
              {isPaused ? <Play className="w-3.5 h-3.5 fill-current" /> : <Pause className="w-3.5 h-3.5" />}
            </button>
          )}

          <button
            type="button"
            disabled={isProcessing}
            onClick={() => void window.snapaura.stopRecording()}
            title="停止录制并保存 (⌘⇧R)"
            className="h-7 px-2.5 rounded-full bg-rose-500 hover:bg-rose-400 disabled:opacity-50 text-white text-xs font-semibold flex items-center gap-1 cursor-pointer shadow-md shadow-rose-500/30 transition"
          >
            <Square className="w-3 h-3 fill-current" />
            <span>停止</span>
          </button>

          <button
            type="button"
            disabled={isProcessing}
            onClick={() => void window.snapaura.cancelRecording()}
            title="放弃本次录屏"
            className="w-7 h-7 rounded-full text-slate-400 hover:text-rose-400 hover:bg-rose-500/15 disabled:opacity-40 flex items-center justify-center cursor-pointer transition"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
};
