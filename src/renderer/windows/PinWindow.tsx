import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Code2,
  Copy,
  Ghost,
  Pencil,
  RotateCw,
  Sparkles,
  X,
} from 'lucide-react';
import { renderAnnotations } from '@shared/annotations';
import { isLightColor, parseColorString } from '@shared/color';
import type { Annotation, AnnotationTool, OcrResult, PinPayload } from '@shared/types';
import {
  AnnotationToolbar,
  loadSavedToolStyle,
  saveToolStyle,
  type ToolStyleState,
} from '../components/AnnotationToolbar';

const AnnotationCanvas = lazy(() =>
  import('../components/AnnotationCanvas').then((m) => ({ default: m.AnnotationCanvas }))
);
const OcrModal = lazy(() =>
  import('../components/OcrModal').then((m) => ({ default: m.OcrModal }))
);

export const PinWindow: React.FC = () => {
  const pinId = useMemo(() => {
    const hash = window.location.hash;
    const qIdx = hash.indexOf('?');
    return new URLSearchParams(qIdx >= 0 ? hash.slice(qIdx + 1) : '').get('id') ?? '';
  }, []);

  const [pin, setPin] = useState<PinPayload | null>(null);
  const [imageEl, setImageEl] = useState<HTMLImageElement | null>(null);
  const [hovered, setHovered] = useState(false);
  const [hudText, setHudText] = useState<string | null>(null);

  // Inline annotation mode
  const [annotateMode, setAnnotateMode] = useState(false);
  const [activeTool, setActiveTool] = useState<AnnotationTool>('arrow');
  const [annotations, setAnnotations] = useState<Annotation[]>([]);
  const [historyStack, setHistoryStack] = useState<Annotation[][]>([[]]);
  const [historyIdx, setHistoryIdx] = useState(0);
  const [selectedAnnId, setSelectedAnnId] = useState<string | null>(null);
  const [toolStyle, setToolStyle] = useState<ToolStyleState>(() => loadSavedToolStyle());

  // OCR modal
  const [ocrOpen, setOcrOpen] = useState(false);
  const [ocrLoading, setOcrLoading] = useState(false);
  const [ocrResult, setOcrResult] = useState<OcrResult | null>(null);
  const [ocrError, setOcrError] = useState<string | null>(null);

  // Text note font size / monospace
  const [noteText, setNoteText] = useState('');
  const [noteFontSize, setNoteFontSize] = useState(14);
  const [noteMono, setNoteMono] = useState(false);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const [boxSize, setBoxSize] = useState({ width: window.innerWidth, height: window.innerHeight });

  const dragRef = useRef<{ screenX: number; screenY: number } | null>(null);
  const hudTimerRef = useRef<number | null>(null);

  const flashHud = useCallback((msg: string) => {
    setHudText(msg);
    if (hudTimerRef.current) window.clearTimeout(hudTimerRef.current);
    hudTimerRef.current = window.setTimeout(() => setHudText(null), 1100);
  }, []);

  // Load pin payload & subscribe to state changes + context menu commands
  useEffect(() => {
    if (!pinId) return;
    window.snapaura.getPinPayload(pinId).then((p) => {
      if (!p) return;
      setPin(p);
      if (p.kind === 'text' && p.textContent) {
        setNoteText(p.textContent);
        const looksLikeCode = /[{};=]|const |function |import |def |SELECT |<\w+>/i.test(p.textContent);
        setNoteMono(looksLikeCode);
      }
    });

    const unsubState = window.snapaura.onPinStateChanged((updated) => {
      setPin(updated);
    });

    const unsubCmd = window.snapaura.onPinMenuCommand((cmd) => {
      if (cmd === 'toggle-annotate') {
        setAnnotateMode((v) => !v);
      } else if (cmd === 'run-ocr') {
        void runOcrOnPin();
      }
    });

    return () => {
      unsubState();
      unsubCmd();
    };
  }, [pinId]);

  // Only decode a secondary Image() bitmap while inline annotation mode is active
  // (cuts Pin WebView image memory in half during normal viewing)
  useEffect(() => {
    if (!annotateMode || !pin?.imageDataUrl) {
      setImageEl(null);
      return;
    }
    let cancelled = false;
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      if (!cancelled) setImageEl(img);
    };
    img.src = pin.imageDataUrl;
    return () => {
      cancelled = true;
    };
  }, [annotateMode, pin?.imageDataUrl]);

  useEffect(() => {
    const onResize = () => {
      setBoxSize({ width: window.innerWidth, height: window.innerHeight });
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const updateAnnotations = useCallback(
    (next: Annotation[], record = true) => {
      setAnnotations(next);
      if (record) {
        setHistoryStack((prev) => [...prev.slice(0, historyIdx + 1), next]);
        setHistoryIdx((i) => i + 1);
      }
    },
    [historyIdx]
  );

  const bakeAndExitAnnotate = useCallback(async () => {
    if (!pin || !imageEl) {
      setAnnotateMode(false);
      return;
    }
    if (annotations.length > 0) {
      const out = document.createElement('canvas');
      out.width = imageEl.naturalWidth;
      out.height = imageEl.naturalHeight;
      const ctx = out.getContext('2d');
      if (ctx) {
        ctx.drawImage(imageEl, 0, 0);
        ctx.save();
        ctx.scale(imageEl.naturalWidth / Math.max(1, boxSize.width), imageEl.naturalHeight / Math.max(1, boxSize.height));
        renderAnnotations(ctx, annotations, {
          sourceImage: imageEl,
          sourceRect: { x: 0, y: 0, width: imageEl.naturalWidth, height: imageEl.naturalHeight },
          canvasWidth: boxSize.width,
          canvasHeight: boxSize.height,
          selectedId: null,
        });
        ctx.restore();
        const dataUrl = out.toDataURL('image/png');
        await window.snapaura.updatePinImage(pin.id, dataUrl);
        flashHud('已保存标注到贴图');
      }
    }
    setAnnotations([]);
    setHistoryStack([[]]);
    setHistoryIdx(0);
    setSelectedAnnId(null);
    setAnnotateMode(false);
  }, [pin, imageEl, annotations, boxSize, flashHud]);

  const runOcrOnPin = useCallback(async () => {
    if (!pin?.imageDataUrl) return;
    setOcrOpen(true);
    setOcrLoading(true);
    setOcrError(null);
    setOcrResult(null);
    try {
      const res = await window.snapaura.runOcr(pin.imageDataUrl);
      setOcrResult(res);
    } catch (err) {
      setOcrError((err as Error).message || 'OCR 识别失败');
    } finally {
      setOcrLoading(false);
    }
  }, [pin?.imageDataUrl]);

  const handleCopyPin = useCallback(async () => {
    if (!pin) return;
    if (pin.kind === 'image' && pin.imageDataUrl) {
      await window.snapaura.copyPinImage(pin.id);
      flashHud('已复制图片');
    } else if (pin.kind === 'text') {
      await window.snapaura.copyText(noteText, false);
      flashHud('已复制文本');
    } else if (pin.kind === 'color' && pin.colorValue) {
      await window.snapaura.copyText(pin.colorValue, false);
      flashHud(`已复制 ${pin.colorValue}`);
    }
  }, [pin, noteText, flashHud]);

  // Smooth drag via screen delta
  const handlePointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0 || annotateMode) return;
    const tag = (e.target as HTMLElement).tagName;
    if (tag === 'BUTTON' || tag === 'INPUT' || tag === 'TEXTAREA' || (e.target as HTMLElement).closest('button')) {
      return;
    }
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = { screenX: e.screenX, screenY: e.screenY };
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    if (!dragRef.current || !pin) return;
    const dx = e.screenX - dragRef.current.screenX;
    const dy = e.screenY - dragRef.current.screenY;
    if (dx !== 0 || dy !== 0) {
      dragRef.current = { screenX: e.screenX, screenY: e.screenY };
      window.snapaura.movePinBy(pin.id, dx, dy);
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

  // Scroll wheel: Zoom (plain) OR Opacity (Cmd/Ctrl + wheel)
  const handleWheel = useCallback(
    (e: React.WheelEvent) => {
      if (!pin || annotateMode || ocrOpen) return;
      e.preventDefault();
      const direction = e.deltaY < 0 ? 1 : -1;

      if (e.metaKey || e.ctrlKey) {
        const nextOpacity = Math.max(0.15, Math.min(1, Number((pin.opacity + direction * 0.08).toFixed(2))));
        void window.snapaura.setPinOpacity(pin.id, nextOpacity);
        flashHud(`透明度 ${Math.round(nextOpacity * 100)}%`);
        return;
      }

      if (pin.kind === 'text') {
        const nextSize = Math.max(10, Math.min(28, noteFontSize + direction));
        setNoteFontSize(nextSize);
        flashHud(`字号 ${nextSize}px`);
        return;
      }

      if (pin.thumbnailMode) return;
      const factor = direction > 0 ? 1.08 : 1 / 1.08;
      const nextZoom = Math.max(0.2, Math.min(5, pin.zoom * factor));
      void window.snapaura.setPinZoom(pin.id, nextZoom);
      flashHud(`${Math.round(nextZoom * 100)}%`);
    },
    [pin, annotateMode, ocrOpen, noteFontSize, flashHud]
  );

  // Keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!pin) return;
      const target = e.target as HTMLElement | null;
      const typing = target && (target.tagName === 'TEXTAREA' || target.tagName === 'INPUT');

      if (e.key === 'Escape') {
        e.preventDefault();
        if (ocrOpen) {
          setOcrOpen(false);
        } else if (annotateMode) {
          setAnnotateMode(false);
          setAnnotations([]);
        } else {
          void window.snapaura.closePin(pin.id);
        }
        return;
      }

      if (typing) return;

      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === 'c') {
        e.preventDefault();
        void handleCopyPin();
        return;
      }

      if (annotateMode && mod && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) {
          if (historyIdx < historyStack.length - 1) {
            const ni = historyIdx + 1;
            setHistoryIdx(ni);
            setAnnotations(historyStack[ni] ?? []);
          }
        } else if (historyIdx > 0) {
          const ni = historyIdx - 1;
          setHistoryIdx(ni);
          setAnnotations(historyStack[ni] ?? []);
        }
        return;
      }

      if (!mod && !e.altKey) {
        const k = e.key.toLowerCase();
        if (k === 'e' && pin.kind === 'image' && !pin.thumbnailMode) {
          e.preventDefault();
          if (annotateMode) void bakeAndExitAnnotate();
          else setAnnotateMode(true);
        } else if (k === 'o' && pin.kind === 'image') {
          e.preventDefault();
          void runOcrOnPin();
        } else if (k === 'r' && pin.kind === 'image') {
          e.preventDefault();
          void window.snapaura.updatePinState(pin.id, { rotation: (pin.rotation + 90) % 360 });
          flashHud(`旋转 ${(pin.rotation + 90) % 360}°`);
        } else if (k === 'h' && pin.kind === 'image') {
          e.preventDefault();
          void window.snapaura.updatePinState(pin.id, { flipX: !pin.flipX });
        } else if (k === 'v' && pin.kind === 'image') {
          e.preventDefault();
          void window.snapaura.updatePinState(pin.id, { flipY: !pin.flipY });
        } else if (k === 'x') {
          e.preventDefault();
          void window.snapaura.togglePinClickThrough(pin.id);
          flashHud('已开启鼠标穿透（可在菜单栏解除）');
        } else if (k === '0') {
          e.preventDefault();
          void window.snapaura.setPinZoom(pin.id, 1);
          flashHud('100%');
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [pin, ocrOpen, annotateMode, historyIdx, historyStack, handleCopyPin, bakeAndExitAnnotate, runOcrOnPin, flashHud]);

  if (!pin) {
    return <div className="w-full h-full bg-slate-900/40 rounded-lg" />;
  }

  // Collapsed Thumbnail Mode (76x76 badge)
  if (pin.thumbnailMode) {
    return (
      <div
        className="w-full h-full p-1 cursor-grab active:cursor-grabbing"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onDoubleClick={() => void window.snapaura.togglePinThumbnail(pin.id)}
        onContextMenu={(e) => {
          e.preventDefault();
          window.snapaura.showPinContextMenu(pin.id);
        }}
        title="双击还原贴图"
      >
        <div className="w-full h-full rounded-2xl overflow-hidden border-2 border-sky-400/80 bg-slate-900 shadow-xl relative flex items-center justify-center">
          {pin.kind === 'image' && pin.imageDataUrl && (
            <img src={pin.imageDataUrl} alt="" className="w-full h-full object-cover pointer-events-none" />
          )}
          {pin.kind === 'color' && (
            <div className="w-full h-full" style={{ backgroundColor: pin.colorValue }} />
          )}
          {pin.kind === 'text' && (
            <span className="text-[11px] font-semibold text-sky-300 px-1.5 text-center line-clamp-2">
              {noteText.slice(0, 24)}
            </span>
          )}
          <div className="absolute bottom-0.5 right-0.5 px-1 rounded bg-black/75 text-[9px] text-sky-300 font-semibold">
            PIN
          </div>
        </div>
      </div>
    );
  }

  // Color Swatch Pin Card
  if (pin.kind === 'color' && pin.colorValue) {
    const parsed = parseColorString(pin.colorValue);
    const light = parsed ? isLightColor(parsed.r, parsed.g, parsed.b) : false;

    return (
      <div
        className="w-full h-full rounded-2xl overflow-hidden border border-slate-200 dark:border-white/20 bg-white/95 dark:bg-slate-950/95 flex flex-col cursor-grab active:cursor-grabbing"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onWheel={handleWheel}
        onDoubleClick={() => void window.snapaura.togglePinThumbnail(pin.id)}
        onContextMenu={(e) => {
          e.preventDefault();
          window.snapaura.showPinContextMenu(pin.id);
        }}
      >
        <div
          className="h-24 p-3 flex items-start justify-between"
          style={{ backgroundColor: pin.colorValue }}
        >
          <span
            className={`text-sm font-mono font-bold px-2 py-0.5 rounded-md ${
              light ? 'bg-black/15 text-slate-900' : 'bg-white/15 text-white'
            }`}
          >
            {parsed?.hex ?? pin.colorValue}
          </span>
          <button
            type="button"
            onClick={() => void window.snapaura.closePin(pin.id)}
            className={`p-1 rounded-md cursor-pointer ${
              light ? 'text-slate-900 hover:bg-black/10' : 'text-white hover:bg-white/15'
            }`}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 p-2.5 space-y-1.5 text-xs">
          {parsed &&
            [
              { label: 'HEX', val: parsed.hex },
              { label: 'RGB', val: parsed.rgb },
              { label: 'HSL', val: parsed.hsl },
            ].map((row) => (
              <button
                key={row.label}
                type="button"
                onClick={() => {
                  void window.snapaura.copyText(row.val, false);
                  flashHud(`已复制 ${row.val}`);
                }}
                className="w-full flex items-center justify-between px-2 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 dark:bg-white/5 dark:hover:bg-white/12 text-slate-800 dark:text-slate-200 cursor-pointer transition"
              >
                <span className="text-slate-500 dark:text-slate-400 font-semibold text-[10px]">{row.label}</span>
                <span className="font-mono text-[11px]">{row.val}</span>
              </button>
            ))}
        </div>

        {hudText && (
          <div className="fixed bottom-2 left-1/2 -translate-x-1/2 px-2.5 py-1 rounded-full bg-black/85 text-[11px] text-white pointer-events-none">
            {hudText}
          </div>
        )}
      </div>
    );
  }

  // Text / Code Sticky Note Pin
  if (pin.kind === 'text') {
    return (
      <div
        className="w-full h-full rounded-2xl overflow-hidden border border-slate-200/90 dark:border-white/18 bg-white/95 dark:bg-slate-950/92 backdrop-blur-xl flex flex-col text-slate-900 dark:text-slate-100"
        onWheel={handleWheel}
        onContextMenu={(e) => {
          e.preventDefault();
          window.snapaura.showPinContextMenu(pin.id);
        }}
      >
        {/* Drag header */}
        <div
          className="px-3 py-2 border-b border-slate-200 dark:border-white/10 flex items-center justify-between cursor-grab active:cursor-grabbing bg-slate-50/80 dark:bg-white/[0.03]"
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onDoubleClick={() => void window.snapaura.togglePinThumbnail(pin.id)}
        >
          <span className="text-[11px] font-medium text-sky-600 dark:text-sky-300 flex items-center gap-1.5">
            <span className="w-2 h-2 rounded-full bg-sky-500 dark:bg-sky-400" />
            便签贴图 · {pin.group}
          </span>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setNoteMono((v) => !v)}
              title="切换代码等宽字体"
              className={`p-1 rounded cursor-pointer ${
                noteMono
                  ? 'bg-sky-500/20 text-sky-600 dark:text-sky-300'
                  : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              <Code2 className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => void handleCopyPin()}
              title="复制文本"
              className="p-1 rounded text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white cursor-pointer"
            >
              <Copy className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => void window.snapaura.closePin(pin.id)}
              title="关闭 (Esc)"
              className="p-1 rounded text-slate-500 dark:text-slate-400 hover:text-rose-500 dark:hover:text-rose-400 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        <textarea
          value={noteText}
          onChange={(e) => setNoteText(e.target.value)}
          style={{ fontSize: noteFontSize }}
          className={`flex-1 w-full bg-transparent p-3 outline-none resize-none leading-relaxed select-text text-slate-900 dark:text-slate-100 ${
            noteMono ? 'font-mono' : 'font-sans'
          }`}
        />

        {hudText && (
          <div className="fixed bottom-2.5 left-1/2 -translate-x-1/2 px-2.5 py-1 rounded-full bg-black/85 text-[11px] text-white pointer-events-none">
            {hudText}
          </div>
        )}
      </div>
    );
  }

  // Standard Image Pin Window (Snipaste++ experience)
  const transformStyle = `rotate(${pin.rotation}deg) scaleX(${pin.flipX ? -1 : 1}) scaleY(${pin.flipY ? -1 : 1})`;

  return (
    <div
      ref={containerRef}
      className={`relative w-full h-full overflow-hidden rounded-[6px] ring-1 transition-colors ${
        annotateMode
          ? 'ring-sky-400 cursor-crosshair'
          : hovered
            ? 'ring-sky-400/80 cursor-grab active:cursor-grabbing'
            : 'ring-white/25'
      }`}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onWheel={handleWheel}
      onDoubleClick={() => {
        if (!annotateMode) void window.snapaura.togglePinThumbnail(pin.id);
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        window.snapaura.showPinContextMenu(pin.id);
      }}
    >
      {pin.imageDataUrl && (
        <img
          src={pin.imageDataUrl}
          crossOrigin="anonymous"
          alt="Pinned screenshot"
          draggable={false}
          style={{ transform: transformStyle }}
          className="w-full h-full object-contain bg-slate-950/10 pointer-events-none select-none block"
        />
      )}

      {/* Inline Annotation Canvas over pinned image (lazy-loaded only while editing) */}
      {annotateMode && imageEl && (
        <div className="absolute inset-0 z-20">
          <Suspense fallback={null}>
            <AnnotationCanvas
              width={boxSize.width}
              height={boxSize.height}
              sourceImage={imageEl}
              sourceRect={{ x: 0, y: 0, width: imageEl.naturalWidth, height: imageEl.naturalHeight }}
              annotations={annotations}
              onChangeAnnotations={updateAnnotations}
              activeTool={activeTool}
              style={toolStyle}
              onChangeStyle={(patch) =>
                setToolStyle((prev) => {
                  const next = { ...prev, ...patch };
                  saveToolStyle(next);
                  return next;
                })
              }
              selectedId={selectedAnnId}
              onSelectId={setSelectedAnnId}
              interactive={true}
            />
          </Suspense>
        </div>
      )}

      {/* Hover quick action pill */}
      {(hovered || annotateMode) && !pin.clickThrough && (
        <div
          className="absolute top-2 right-2 z-30 glass-panel rounded-xl px-1.5 py-1 flex items-center gap-0.5 text-slate-700 dark:text-slate-200"
          onPointerDown={(e) => e.stopPropagation()}
        >
          {annotateMode ? (
            <button
              type="button"
              onClick={() => void bakeAndExitAnnotate()}
              className="px-2 py-1 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-white text-xs font-medium flex items-center gap-1 cursor-pointer"
            >
              <Check className="w-3.5 h-3.5" />
              <span>应用标注</span>
            </button>
          ) : (
            <>
              <button
                type="button"
                onClick={() => setAnnotateMode(true)}
                title="在贴图上标注 (E)"
                className="p-1.5 rounded-lg hover:bg-white/15 cursor-pointer"
              >
                <Pencil className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => void runOcrOnPin()}
                title="OCR 识字 (O)"
                className="p-1.5 rounded-lg text-amber-300 hover:bg-amber-500/20 cursor-pointer"
              >
                <Sparkles className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => void handleCopyPin()}
                title="复制 (⌘C)"
                className="p-1.5 rounded-lg hover:bg-white/15 cursor-pointer"
              >
                <Copy className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() =>
                  void window.snapaura.updatePinState(pin.id, { rotation: (pin.rotation + 90) % 360 })
                }
                title="旋转 90° (R)"
                className="p-1.5 rounded-lg hover:bg-white/15 cursor-pointer"
              >
                <RotateCw className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => {
                  void window.snapaura.togglePinClickThrough(pin.id);
                  flashHud('鼠标穿透已开启（可在菜单栏或主面板解除）');
                }}
                title="鼠标穿透 (X)"
                className="p-1.5 rounded-lg hover:bg-white/15 cursor-pointer"
              >
                <Ghost className="w-3.5 h-3.5" />
              </button>
            </>
          )}
          <button
            type="button"
            onClick={() => void window.snapaura.closePin(pin.id)}
            title="销毁贴图 (Esc)"
            className="p-1.5 rounded-lg text-rose-400 hover:bg-rose-500/20 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Inline Annotation bottom toolbar */}
      {annotateMode && (
        <div
          className="absolute bottom-2 left-1/2 -translate-x-1/2 z-30 max-w-[96%]"
          onPointerDown={(e) => e.stopPropagation()}
        >
          <AnnotationToolbar
            activeTool={activeTool}
            onSelectTool={setActiveTool}
            style={toolStyle}
            onChangeStyle={(patch) =>
              setToolStyle((prev) => {
                const next = { ...prev, ...patch };
                saveToolStyle(next);
                return next;
              })
            }
            canUndo={historyIdx > 0}
            canRedo={historyIdx < historyStack.length - 1}
            onUndo={() => {
              if (historyIdx > 0) {
                const ni = historyIdx - 1;
                setHistoryIdx(ni);
                setAnnotations(historyStack[ni] ?? []);
              }
            }}
            onRedo={() => {
              if (historyIdx < historyStack.length - 1) {
                const ni = historyIdx + 1;
                setHistoryIdx(ni);
                setAnnotations(historyStack[ni] ?? []);
              }
            }}
            hasSelection={Boolean(selectedAnnId)}
            onDeleteSelected={() => {
              if (selectedAnnId) {
                updateAnnotations(annotations.filter((a) => a.id !== selectedAnnId), true);
                setSelectedAnnId(null);
              }
            }}
          />
        </div>
      )}

      {/* Click-through badge indicator */}
      {pin.clickThrough && (
        <div className="absolute top-2 left-2 z-30 px-2 py-0.5 rounded-full bg-amber-500/85 text-slate-950 text-[10px] font-bold pointer-events-none">
          穿透模式
        </div>
      )}

      {/* Ephemeral Zoom / Opacity HUD */}
      {hudText && (
        <div className="absolute bottom-3 left-1/2 -translate-x-1/2 z-40 px-3 py-1 rounded-full bg-slate-950/88 border border-white/15 text-xs font-medium text-white shadow-lg pointer-events-none">
          {hudText}
        </div>
      )}

      {/* OCR Modal */}
      {ocrOpen && (
        <Suspense fallback={null}>
          <OcrModal
            result={ocrResult}
            loading={ocrLoading}
            error={ocrError}
            onClose={() => setOcrOpen(false)}
            onCopy={(text) => {
              void window.snapaura.copyText(text, false);
              flashHud('已复制识别文本');
            }}
            onOpenUrl={(url) => void window.snapaura.openExternalUrl(url)}
          />
        </Suspense>
      )}
    </div>
  );
};
