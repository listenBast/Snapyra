import React, { useEffect, useRef, useState } from 'react';
import { Check, GripVertical, Pin, Trash2 } from 'lucide-react';
import type { ScrollCaptureLiveState } from '@shared/types';

export const ScrollHudWindow: React.FC = () => {
  const [state, setState] = useState<ScrollCaptureLiveState | null>(null);
  const [finishing, setFinishing] = useState(false);
  const dragRef = useRef<{ screenX: number; screenY: number } | null>(null);

  useEffect(() => {
    void window.snapaura.getScrollCaptureState().then(setState);
    return window.snapaura.onScrollCaptureStateChanged(setState);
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
      window.snapaura.moveScrollHudBy(dx, dy);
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

  const handleFinish = async (action: 'copy' | 'pin') => {
    if (finishing) return;
    setFinishing(true);
    try {
      await window.snapaura.finishScrollCapture(action);
    } finally {
      setFinishing(false);
    }
  };

  return (
    <div
      className="w-full h-full flex items-center justify-center p-1 select-none"
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
    >
      <div className="glass-panel w-full h-full rounded-full px-3 flex items-center justify-between gap-2 text-slate-900 dark:text-slate-100 cursor-grab active:cursor-grabbing">
        <div className="flex items-center gap-2 min-w-0">
          <GripVertical className="w-3.5 h-3.5 text-slate-400 dark:text-slate-500 shrink-0" />
          <span className="w-2.5 h-2.5 rounded-full bg-sky-500 animate-pulse shrink-0" />
          <span className="text-xs font-medium truncate">
            {state?.status === 'max_reached' ? '已达上限' : '向下滚动'}
          </span>
          {state && (
            <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400 tabular-nums shrink-0">
              {state.width}×{state.height}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            disabled={finishing}
            onClick={() => void handleFinish('pin')}
            title="完成并贴图"
            className="w-7 h-7 rounded-full bg-slate-900/8 dark:bg-white/10 hover:bg-sky-500/20 text-sky-600 dark:text-sky-300 flex items-center justify-center cursor-pointer transition-colors duration-100"
          >
            <Pin className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            disabled={finishing}
            onClick={() => void handleFinish('copy')}
            title="完成并复制到剪贴板"
            className="h-7 px-2.5 rounded-full bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-white text-xs font-semibold flex items-center gap-1 cursor-pointer shadow-sm transition-colors duration-100"
          >
            <Check className="w-3.5 h-3.5" />
            <span>完成</span>
          </button>

          <button
            type="button"
            disabled={finishing}
            onClick={() => void window.snapaura.cancelScrollCapture()}
            title="取消"
            className="w-7 h-7 rounded-full text-slate-400 hover:text-rose-400 hover:bg-rose-500/15 flex items-center justify-center cursor-pointer transition-colors duration-100"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
};
