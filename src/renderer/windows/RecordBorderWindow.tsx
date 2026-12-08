import React, { useEffect, useState } from 'react';
import type { RecordingLiveState } from '@shared/types';

export const RecordBorderWindow: React.FC = () => {
  const isScrollMode = window.location.hash.includes('mode=scroll');
  const [state, setState] = useState<RecordingLiveState | null>(null);

  useEffect(() => {
    if (isScrollMode) return;
    void window.snapaura.getRecordingState().then(setState);
    return window.snapaura.onRecordingStateChanged(setState);
  }, [isScrollMode]);

  const isPaused = state?.status === 'paused';
  const isCountdown = state?.status === 'countdown';
  const accent = isScrollMode ? '#0EA5E9' : isPaused ? '#F59E0B' : '#F43F5E';

  return (
    <div className="fixed inset-0 pointer-events-none select-none overflow-hidden">
      {/* Subtle crisp dashed outline right outside the recorded area */}
      <div
        className="w-full h-full rounded-[4px] relative transition-colors duration-200"
        style={{
          border: `2px dashed ${accent}`,
          boxShadow: `inset 0 0 0 1px rgba(0,0,0,0.35)`,
        }}
      >
        {/* Crisp solid corner accents */}
        <div
          className="absolute -top-[2px] -left-[2px] w-4 h-4 border-t-[3px] border-l-[3px] rounded-tl-[4px]"
          style={{ borderColor: accent }}
        />
        <div
          className="absolute -top-[2px] -right-[2px] w-4 h-4 border-t-[3px] border-r-[3px] rounded-tr-[4px]"
          style={{ borderColor: accent }}
        />
        <div
          className="absolute -bottom-[2px] -left-[2px] w-4 h-4 border-b-[3px] border-l-[3px] rounded-bl-[4px]"
          style={{ borderColor: accent }}
        />
        <div
          className="absolute -bottom-[2px] -right-[2px] w-4 h-4 border-b-[3px] border-r-[3px] rounded-br-[4px]"
          style={{ borderColor: accent }}
        />

        {/* Countdown center indicator */}
        {isCountdown && state?.countdownRemaining ? (
          <div className="absolute inset-0 flex items-center justify-center">
            <div className="w-24 h-24 rounded-full bg-slate-950/80 border-2 border-rose-500/80 flex items-center justify-center shadow-2xl">
              <span className="text-5xl font-bold text-white tabular-nums">
                {state.countdownRemaining}
              </span>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
};
