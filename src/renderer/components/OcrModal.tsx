import React, { useEffect, useState } from 'react';
import { Check, Copy, ExternalLink, QrCode, Sparkles, WrapText, X } from 'lucide-react';
import type { OcrResult } from '@shared/types';

interface OcrModalProps {
  result: OcrResult | null;
  loading: boolean;
  error: string | null;
  onClose: () => void;
  onCopy: (text: string) => void;
  onOpenUrl?: (url: string) => void;
}

export const OcrModal: React.FC<OcrModalProps> = ({
  result,
  loading,
  error,
  onClose,
  onCopy,
  onOpenUrl,
}) => {
  const [editedText, setEditedText] = useState<string | null>(null);
  const [copiedFlag, setCopiedFlag] = useState<string | null>(null);

  useEffect(() => {
    setEditedText(null);
  }, [result]);

  const displayText = editedText ?? result?.text ?? '';
  const charCount = displayText.replace(/\s+/g, '').length;

  const triggerCopy = (text: string, tag: string) => {
    onCopy(text);
    setCopiedFlag(tag);
    setTimeout(() => setCopiedFlag(null), 1600);
  };

  const mergedText = displayText
    .replace(/\r\n/g, '\n')
    .replace(/([\u4e00-\u9fff\u3000-\u303f\uff00-\uffef])\n([\u4e00-\u9fff\u3000-\u303f\uff00-\uffef])/g, '$1$2')
    .replace(/([^\n。！？.!?：:])\n([^\n])/g, '$1 $2');

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 dark:bg-black/45 backdrop-blur-xs p-4"
      onMouseDown={(e) => e.stopPropagation()}
    >
      <div className="glass-panel w-full max-w-xl rounded-2xl overflow-hidden text-slate-900 dark:text-slate-100 shadow-2xl border border-slate-200/80 dark:border-white/15">
        {/* Header */}
        <div className="flex items-center justify-between px-4 py-3 border-b border-slate-200/80 dark:border-white/10">
          <div className="flex items-center gap-2">
            <div className="w-7 h-7 rounded-lg bg-gradient-to-br from-sky-500 to-indigo-500 flex items-center justify-center">
              <Sparkles className="w-4 h-4 text-white" />
            </div>
            <div>
              <h3 className="text-sm font-semibold leading-tight">文字识别</h3>
              {result && (
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  {charCount} 字 · {result.durationMs}ms
                </p>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-900/8 dark:hover:bg-white/10 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-4 space-y-3 max-h-[65vh] overflow-y-auto">
          {loading && (
            <div className="py-12 flex flex-col items-center justify-center gap-3 text-slate-600 dark:text-slate-300">
              <div className="w-8 h-8 border-2 border-sky-500 border-t-transparent rounded-full animate-spin" />
              <p className="text-sm">识别中...</p>
            </div>
          )}

          {error && !loading && (
            <div className="p-3 rounded-xl bg-rose-500/12 border border-rose-500/30 text-rose-600 dark:text-rose-200 text-sm">
              识别失败：{error}
            </div>
          )}

          {!loading && !error && result && (
            <>
              {/* Barcodes / QR codes */}
              {result.barcodes.length > 0 && (
                <div className="space-y-2">
                  <div className="text-xs font-medium text-sky-600 dark:text-sky-300 flex items-center gap-1.5">
                    <QrCode className="w-3.5 h-3.5" />
                    <span>检测到二维码 / 条形码 ({result.barcodes.length})</span>
                  </div>
                  {result.barcodes.map((bc, idx) => {
                    const isUrl = /^https?:\/\//i.test(bc.payload);
                    return (
                      <div
                        key={idx}
                        className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-sky-500/10 dark:bg-sky-500/12 border border-sky-500/25"
                      >
                        <div className="min-w-0 flex-1">
                          <span className="text-[10px] uppercase tracking-wider text-sky-600 dark:text-sky-300 font-semibold">
                            {bc.symbology}
                          </span>
                          <p className="text-xs text-slate-900 dark:text-white truncate select-text">{bc.payload}</p>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => triggerCopy(bc.payload, `qr-${idx}`)}
                            className="px-2.5 py-1 rounded-lg bg-slate-900/8 dark:bg-white/10 hover:bg-slate-900/14 dark:hover:bg-white/20 text-xs flex items-center gap-1 cursor-pointer"
                          >
                            {copiedFlag === `qr-${idx}` ? (
                              <Check className="w-3.5 h-3.5 text-emerald-500 dark:text-emerald-400" />
                            ) : (
                              <Copy className="w-3.5 h-3.5" />
                            )}
                            <span>复制</span>
                          </button>
                          {isUrl && onOpenUrl && (
                            <button
                              type="button"
                              onClick={() => onOpenUrl(bc.payload)}
                              className="px-2.5 py-1 rounded-lg bg-sky-500 hover:bg-sky-400 text-white text-xs flex items-center gap-1 cursor-pointer"
                            >
                              <ExternalLink className="w-3.5 h-3.5" />
                              <span>打开</span>
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* OCR text area */}
              <div>
                <textarea
                  value={displayText}
                  onChange={(e) => setEditedText(e.target.value)}
                  placeholder="未检测到文字内容"
                  rows={11}
                  className="w-full rounded-xl bg-slate-100/90 dark:bg-slate-950/75 border border-slate-300/80 dark:border-white/12 p-3 text-sm leading-relaxed text-slate-900 dark:text-slate-100 select-text focus:outline-none focus:border-sky-500 resize-y font-sans"
                />
              </div>
            </>
          )}
        </div>

        {/* Footer */}
        {!loading && !error && result && (
          <div className="flex items-center justify-between px-4 py-3 border-t border-slate-200/80 dark:border-white/10 bg-slate-50/70 dark:bg-white/[0.02]">
            <button
              type="button"
              onClick={() => triggerCopy(mergedText, 'merged')}
              disabled={!displayText}
              className="px-3 py-1.5 rounded-lg bg-slate-900/6 dark:bg-white/8 hover:bg-slate-900/12 dark:hover:bg-white/15 disabled:opacity-40 text-xs text-slate-700 dark:text-slate-200 flex items-center gap-1.5 cursor-pointer"
            >
              {copiedFlag === 'merged' ? (
                <Check className="w-3.5 h-3.5 text-emerald-500 dark:text-emerald-400" />
              ) : (
                <WrapText className="w-3.5 h-3.5" />
              )}
              <span>去换行复制</span>
            </button>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="px-3 py-1.5 rounded-lg text-xs text-slate-600 dark:text-slate-300 hover:bg-slate-900/8 dark:hover:bg-white/10 cursor-pointer"
              >
                关闭
              </button>
              <button
                type="button"
                onClick={() => triggerCopy(displayText, 'all')}
                disabled={!displayText}
                className="px-4 py-1.5 rounded-lg bg-sky-500 hover:bg-sky-400 disabled:opacity-40 text-xs font-medium text-white flex items-center gap-1.5 cursor-pointer shadow-lg shadow-sky-500/25"
              >
                {copiedFlag === 'all' ? (
                  <Check className="w-3.5 h-3.5" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
                <span>{copiedFlag === 'all' ? '已复制' : '复制全部'}</span>
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
