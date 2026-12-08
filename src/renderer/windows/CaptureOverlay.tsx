import React, { Suspense, lazy, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Camera,
  Check,
  Download,
  Mic,
  MousePointer,
  MoveVertical,
  Pin,
  Sparkles,
  Timer,
  Video,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { renderAnnotations } from '@shared/annotations';
import { formatColor, type ParsedColor } from '@shared/color';
import type {
  Annotation,
  AnnotationTool,
  CaptureSessionPayload,
  DetectedWindow,
  OcrResult,
  RecordAudioMode,
  RecordFormat,
  Rect,
} from '@shared/types';
import { AnnotationCanvas } from '../components/AnnotationCanvas';
import {
  AnnotationToolbar,
  loadSavedToolStyle,
  saveToolStyle,
  type ToolStyleState,
} from '../components/AnnotationToolbar';

const OcrModal = lazy(() =>
  import('../components/OcrModal').then((m) => ({ default: m.OcrModal }))
);

type ResizeHandle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';

function clampRect(r: Rect, maxW: number, maxH: number): Rect {
  const x = Math.max(0, Math.min(maxW - 1, r.x));
  const y = Math.max(0, Math.min(maxH - 1, r.y));
  const width = Math.max(1, Math.min(maxW - x, r.width));
  const height = Math.max(1, Math.min(maxH - y, r.height));
  return { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) };
}

export const CaptureOverlay: React.FC = () => {
  const params = useMemo(() => {
    const hash = window.location.hash;
    const qIdx = hash.indexOf('?');
    return new URLSearchParams(qIdx >= 0 ? hash.slice(qIdx + 1) : '');
  }, []);

  const sessionId = params.get('sessionId') ?? '';
  const displayId = Number(params.get('displayId') ?? '0');

  const [session, setSession] = useState<CaptureSessionPayload | null>(null);
  const [imageEl, setImageEl] = useState<HTMLImageElement | null>(null);
  const [imageFailed, setImageFailed] = useState(false);
  const sampleCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const loupeCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const overlayRevealedRef = useRef(false);

  const [cursor, setCursor] = useState<{ x: number; y: number }>({ x: -1000, y: -1000 });
  const [cursorColor, setCursorColor] = useState<ParsedColor>(formatColor(0, 0, 0));
  const [colorFormat, setColorFormat] = useState<'hex' | 'rgb' | 'hsl'>('hex');
  const [hoveredWindow, setHoveredWindow] = useState<DetectedWindow | null>(null);
  const [selection, setSelection] = useState<Rect | null>(null);
  const [selectedSourceApp, setSelectedSourceApp] = useState<string | undefined>(undefined);
  const [isDraggingSelect, setIsDraggingSelect] = useState(false);

  // Unified mode switcher: Screenshot vs Screen Record (switchable anytime via Tab or click!)
  const [overlayMode, setOverlayMode] = useState<'screenshot' | 'record'>('screenshot');
  const [recFps, setRecFps] = useState<15 | 30 | 60>(30);
  const [recAudio, setRecAudio] = useState<RecordAudioMode>('none');
  const [recFormat, setRecFormat] = useState<RecordFormat>('mp4');
  const [recCursor, setRecCursor] = useState(true);
  const [recCountdown, setRecCountdown] = useState<0 | 3>(0);

  // Annotation state (null = selection move/resize mode)
  const [activeTool, setActiveTool] = useState<AnnotationTool | null>(null);
  const [annotations, setAnnotations] = useState<Annotation[]>([]);
  const [historyStack, setHistoryStack] = useState<Annotation[][]>([[]]);
  const [historyIdx, setHistoryIdx] = useState(0);
  const [selectedAnnId, setSelectedAnnId] = useState<string | null>(null);
  const [toolStyle, setToolStyle] = useState<ToolStyleState>(() => loadSavedToolStyle());

  // OCR modal state
  const [ocrOpen, setOcrOpen] = useState(false);
  const [ocrLoading, setOcrLoading] = useState(false);
  const [ocrResult, setOcrResult] = useState<OcrResult | null>(null);
  const [ocrError, setOcrError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const interactionRef = useRef<{
    type: 'new-select' | 'move-select' | 'resize-select';
    handle?: ResizeHandle;
    startX: number;
    startY: number;
    origRect: Rect;
    moved: boolean;
  } | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 1600);
  }, []);

  // Load session payload & screenshot image
  useEffect(() => {
    if (!sessionId) return;
    window.snapyra.getCaptureSession(sessionId, displayId).then((payload) => {
      if (!payload) return;
      setSession(payload);
      if (payload.mode === 'record') {
        setOverlayMode('record');
      }
      setRecFps(payload.settings.recordDefaultFps ?? 30);
      setRecAudio(payload.settings.recordDefaultAudio ?? 'none');
      setRecCursor(payload.settings.recordShowCursor ?? true);
      setRecCountdown(payload.settings.recordCountdown ? 3 : 0);
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        setImageEl(img);
      };
      img.onerror = () => {
        setImageFailed(true);
        if (!overlayRevealedRef.current) {
          overlayRevealedRef.current = true;
          window.snapyra.notifyCaptureReady();
        }
      };
      img.src = payload.imageDataUrl;
    });
    return () => {
      sampleCanvasRef.current = null;
    };
  }, [sessionId, displayId]);

  const viewW = session?.displayBounds.width ?? window.innerWidth;
  const viewH = session?.displayBounds.height ?? window.innerHeight;
  const scaleX = imageEl && viewW ? imageEl.naturalWidth / viewW : session?.scaleFactor ?? 1;
  const scaleY = imageEl && viewH ? imageEl.naturalHeight / viewH : session?.scaleFactor ?? 1;

  // Frozen screenshot is shown via a GPU-composited <img> and the dim mask via 4 lightweight
  // divs (no full-screen offscreen canvas, no full-image redraw on every pointer move).
  // Reveal the hidden native window once the screenshot has been decoded.
  useEffect(() => {
    if (!imageEl || overlayRevealedRef.current) return;
    overlayRevealedRef.current = true;
    const t = window.setTimeout(() => {
      window.snapyra.notifyCaptureReady();
    }, 16);
    return () => window.clearTimeout(t);
  }, [imageEl]);

  // Update pixel magnifier loupe & sampled pixel color using a 1x1 scratch canvas
  // (avoids allocating a duplicate 33-60MB full-resolution 4K/5K offscreen canvas!)
  useEffect(() => {
    const loupe = loupeCanvasRef.current;
    if (!imageEl || cursor.x < 0 || cursor.y < 0) return;

    const px = Math.max(0, Math.min(imageEl.naturalWidth - 1, Math.floor(cursor.x * scaleX)));
    const py = Math.max(0, Math.min(imageEl.naturalHeight - 1, Math.floor(cursor.y * scaleY)));

    let sCanvas = sampleCanvasRef.current;
    if (!sCanvas) {
      sCanvas = document.createElement('canvas');
      sCanvas.width = 1;
      sCanvas.height = 1;
      sampleCanvasRef.current = sCanvas;
    }
    const sCtx = sCanvas.getContext('2d', { willReadFrequently: true });
    if (sCtx) {
      sCtx.clearRect(0, 0, 1, 1);
      sCtx.drawImage(imageEl, px, py, 1, 1, 0, 0, 1, 1);
      const data = sCtx.getImageData(0, 0, 1, 1).data;
      setCursorColor(formatColor(data[0], data[1], data[2]));
    }

    if (loupe) {
      const lCtx = loupe.getContext('2d');
      if (lCtx) {
        const grid = 15; // 15x15 pixels
        const half = Math.floor(grid / 2);
        const cellSize = loupe.width / grid;
        lCtx.clearRect(0, 0, loupe.width, loupe.height);
        lCtx.fillStyle = '#0f172a';
        lCtx.fillRect(0, 0, loupe.width, loupe.height);
        lCtx.imageSmoothingEnabled = false;
        lCtx.drawImage(
          imageEl,
          px - half,
          py - half,
          grid,
          grid,
          0,
          0,
          loupe.width,
          loupe.height
        );

        // Subtle pixel grid lines
        lCtx.strokeStyle = 'rgba(255,255,255,0.12)';
        lCtx.lineWidth = 1;
        for (let i = 1; i < grid; i++) {
          const pos = Math.round(i * cellSize) + 0.5;
          lCtx.beginPath();
          lCtx.moveTo(pos, 0);
          lCtx.lineTo(pos, loupe.height);
          lCtx.stroke();
          lCtx.beginPath();
          lCtx.moveTo(0, pos);
          lCtx.lineTo(loupe.width, pos);
          lCtx.stroke();
        }

        // Highlight center pixel
        const cPos = half * cellSize;
        lCtx.strokeStyle = '#38BDF8';
        lCtx.lineWidth = 2;
        lCtx.strokeRect(cPos + 0.5, cPos + 0.5, cellSize - 1, cellSize - 1);
      }
    }
  }, [cursor, imageEl, scaleX, scaleY]);

  // Compose final cropped image (full Retina resolution + vector annotations)
  const renderExportDataUrl = useCallback(
    (targetRect?: Rect): { dataUrl: string; physW: number; physH: number } | null => {
      const rect = targetRect ?? selection;
      if (!rect || !imageEl) return null;
      const sx = Math.max(0, Math.round(rect.x * scaleX));
      const sy = Math.max(0, Math.round(rect.y * scaleY));
      const sw = Math.max(1, Math.min(imageEl.naturalWidth - sx, Math.round(rect.width * scaleX)));
      const sh = Math.max(1, Math.min(imageEl.naturalHeight - sy, Math.round(rect.height * scaleY)));

      const out = document.createElement('canvas');
      out.width = sw;
      out.height = sh;
      const ctx = out.getContext('2d');
      if (!ctx) return null;

      ctx.drawImage(imageEl, sx, sy, sw, sh, 0, 0, sw, sh);

      if (annotations.length > 0) {
        ctx.save();
        ctx.scale(sw / Math.max(1, rect.width), sh / Math.max(1, rect.height));
        renderAnnotations(ctx, annotations, {
          sourceImage: imageEl,
          sourceRect: { x: sx, y: sy, width: sw, height: sh },
          canvasWidth: rect.width,
          canvasHeight: rect.height,
          selectedId: null,
        });
        ctx.restore();
      }

      return { dataUrl: out.toDataURL('image/png'), physW: sw, physH: sh };
    },
    [selection, imageEl, scaleX, scaleY, annotations]
  );

  // Annotation history helpers
  const updateAnnotations = useCallback(
    (next: Annotation[], record = true) => {
      setAnnotations(next);
      if (record) {
        setHistoryStack((prev) => {
          const sliced = prev.slice(0, historyIdx + 1);
          return [...sliced, next];
        });
        setHistoryIdx((idx) => idx + 1);
      }
    },
    [historyIdx]
  );

  const handleUndo = useCallback(() => {
    if (historyIdx <= 0) return;
    const nextIdx = historyIdx - 1;
    setHistoryIdx(nextIdx);
    setAnnotations(historyStack[nextIdx] ?? []);
    setSelectedAnnId(null);
    showToast('已撤销');
  }, [historyIdx, historyStack, showToast]);

  const handleRedo = useCallback(() => {
    if (historyIdx >= historyStack.length - 1) return;
    const nextIdx = historyIdx + 1;
    setHistoryIdx(nextIdx);
    setAnnotations(historyStack[nextIdx] ?? []);
    setSelectedAnnId(null);
    showToast('已重做');
  }, [historyIdx, historyStack, showToast]);

  const handleDeleteSelected = useCallback(() => {
    if (!selectedAnnId) return;
    updateAnnotations(
      annotations.filter((a) => a.id !== selectedAnnId),
      true
    );
    setSelectedAnnId(null);
  }, [selectedAnnId, annotations, updateAnnotations]);

  // Apply style changes to selected annotation too & persist for next capture!
  const handleStyleChange = useCallback(
    (patch: Partial<ToolStyleState>) => {
      setToolStyle((prev) => {
        const next = { ...prev, ...patch };
        saveToolStyle(next);
        return next;
      });
      if (selectedAnnId) {
        const updated = annotations.map((ann) => {
          if (ann.id !== selectedAnnId) return ann;
          const copy = { ...ann };
          if (patch.color !== undefined) copy.color = patch.color;
          if (patch.strokeWidth !== undefined) copy.strokeWidth = patch.strokeWidth;
          if (copy.type === 'text') {
            if (patch.fontSize !== undefined) copy.fontSize = patch.fontSize;
            if (patch.textBg !== undefined) copy.background = patch.textBg;
          }
          if (copy.type === 'rect' || copy.type === 'ellipse') {
            if (patch.filled !== undefined) copy.filled = patch.filled;
          }
          if (copy.type === 'mosaic') {
            if (patch.mosaicStyle !== undefined) copy.mosaicStyle = patch.mosaicStyle;
            if (patch.mosaicIntensity !== undefined) copy.intensity = patch.mosaicIntensity;
          }
          return copy;
        });
        updateAnnotations(updated, true);
      }
    },
    [selectedAnnId, annotations, updateAnnotations]
  );

  // Actions: Copy / Save / Pin / Beautify / OCR
  const handleCompleteCopy = useCallback(async () => {
    const exported = renderExportDataUrl();
    if (!exported || !session) return;
    await window.snapyra.completeCaptureCopy({
      imageDataUrl: exported.dataUrl,
      scaleFactor: session.scaleFactor,
      sourceApp: selectedSourceApp,
      ocrText: ocrResult?.text,
    });
  }, [renderExportDataUrl, session, selectedSourceApp, ocrResult]);

  const handleCompleteSave = useCallback(async () => {
    const exported = renderExportDataUrl();
    if (!exported || !session) return;
    await window.snapyra.completeCaptureSave({
      imageDataUrl: exported.dataUrl,
      scaleFactor: session.scaleFactor,
      sourceApp: selectedSourceApp,
      ocrText: ocrResult?.text,
    });
  }, [renderExportDataUrl, session, selectedSourceApp, ocrResult]);

  const handleCompletePin = useCallback(async () => {
    const exported = renderExportDataUrl();
    if (!exported || !session || !selection) return;
    await window.snapyra.completeCapturePin({
      imageDataUrl: exported.dataUrl,
      width: exported.physW,
      height: exported.physH,
      scaleFactor: session.scaleFactor,
      screenX: session.displayBounds.x + selection.x,
      screenY: session.displayBounds.y + selection.y,
      sourceApp: selectedSourceApp,
      ocrText: ocrResult?.text,
    });
  }, [renderExportDataUrl, session, selection, selectedSourceApp, ocrResult]);

  const handleStartRecording = useCallback(async () => {
    if (!selection || !session) return;
    if (selection.width < 24 || selection.height < 24) {
      showToast('录屏区域过小，请框选至少 24×24 像素');
      return;
    }
    await window.snapyra.startRecording({
      displayId: session.displayId,
      displayBounds: session.displayBounds,
      scaleFactor: session.scaleFactor,
      region: selection,
      fps: recFps,
      audioMode: recFormat === 'gif' ? 'none' : recAudio,
      showCursor: recCursor,
      format: recFormat,
      countdownSec: recCountdown,
      sourceApp: selectedSourceApp,
    });
  }, [
    selection,
    session,
    recFps,
    recFormat,
    recAudio,
    recCursor,
    recCountdown,
    selectedSourceApp,
    showToast,
  ]);

  const handleStartScrollCapture = useCallback(async () => {
    if (!selection || !session) return;
    if (selection.width < 60 || selection.height < 80) {
      showToast('长截屏区域过小');
      return;
    }
    await window.snapyra.startScrollCapture({
      displayBounds: session.displayBounds,
      scaleFactor: session.scaleFactor,
      region: selection,
      sourceApp: selectedSourceApp,
    });
  }, [selection, session, selectedSourceApp, showToast]);

  const handleRunOcr = useCallback(
    async (rectOverride?: Rect) => {
      const exported = renderExportDataUrl(rectOverride);
      if (!exported) return;
      setOcrOpen(true);
      setOcrLoading(true);
      setOcrError(null);
      setOcrResult(null);
      try {
        const res = await window.snapyra.runOcr(exported.dataUrl);
        setOcrResult(res);
      } catch (err) {
        setOcrError((err as Error).message || 'OCR 引擎调用失败');
      } finally {
        setOcrLoading(false);
      }
    },
    [renderExportDataUrl]
  );

  // Detect window under cursor when idle
  const findWindowAt = useCallback(
    (x: number, y: number): DetectedWindow | null => {
      if (!session || !session.settings.autoDetectWindows) return null;
      for (const win of session.windows) {
        const b = win.bounds;
        if (x >= b.x && x <= b.x + b.width && y >= b.y && y <= b.y + b.height) {
          return win;
        }
      }
      return null;
    },
    [session]
  );

  // Pointer handlers on the overlay background
  const handleOverlayPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (ocrOpen) return;

    // Right click: Snipaste muscle memory — clear selection if selected, else exit capture
    if (e.button === 2) {
      e.preventDefault();
      if (selection) {
        setSelection(null);
        setAnnotations([]);
        setHistoryStack([[]]);
        setHistoryIdx(0);
        setActiveTool(null);
        setSelectedAnnId(null);
      } else {
        void window.snapyra.cancelCapture();
      }
      return;
    }

    if (e.button !== 0) return;

    const x = e.clientX;
    const y = e.clientY;
    setCursor({ x, y });

    // If selection exists and we clicked outside it while not drawing, start fresh selection
    setSelection(null);
    setAnnotations([]);
    setHistoryStack([[]]);
    setHistoryIdx(0);
    setActiveTool(null);
    setSelectedAnnId(null);
    setSelectedSourceApp(hoveredWindow?.owner);
    setIsDraggingSelect(true);

    interactionRef.current = {
      type: 'new-select',
      startX: x,
      startY: y,
      origRect: { x, y, width: 0, height: 0 },
      moved: false,
    };
  };

  const handleSelectionDragStart = (e: React.PointerEvent) => {
    if (e.button !== 0 || !selection || activeTool !== null) return;
    e.stopPropagation();
    interactionRef.current = {
      type: 'move-select',
      startX: e.clientX,
      startY: e.clientY,
      origRect: { ...selection },
      moved: false,
    };
  };

  const handleResizeStart = (handle: ResizeHandle) => (e: React.PointerEvent) => {
    if (e.button !== 0 || !selection) return;
    e.stopPropagation();
    interactionRef.current = {
      type: 'resize-select',
      handle,
      startX: e.clientX,
      startY: e.clientY,
      origRect: { ...selection },
      moved: false,
    };
  };

  const handleGlobalPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const x = e.clientX;
    const y = e.clientY;
    setCursor({ x, y });

    const inter = interactionRef.current;
    if (!inter) {
      if (!selection) {
        setHoveredWindow(findWindowAt(x, y));
      }
      return;
    }

    const dx = x - inter.startX;
    const dy = y - inter.startY;
    if (Math.hypot(dx, dy) > 4) {
      inter.moved = true;
    }

    if (inter.type === 'new-select') {
      if (inter.moved) {
        setSelection(
          clampRect(
            {
              x: Math.min(inter.startX, x),
              y: Math.min(inter.startY, y),
              width: Math.abs(x - inter.startX),
              height: Math.abs(y - inter.startY),
            },
            viewW,
            viewH
          )
        );
      }
    } else if (inter.type === 'move-select') {
      const nx = Math.max(0, Math.min(viewW - inter.origRect.width, inter.origRect.x + dx));
      const ny = Math.max(0, Math.min(viewH - inter.origRect.height, inter.origRect.y + dy));
      setSelection({
        ...inter.origRect,
        x: Math.round(nx),
        y: Math.round(ny),
      });
    } else if (inter.type === 'resize-select' && inter.handle) {
      const r = inter.origRect;
      let left = r.x;
      let top = r.y;
      let right = r.x + r.width;
      let bottom = r.y + r.height;

      if (inter.handle.includes('w')) left = Math.min(right - 16, r.x + dx);
      if (inter.handle.includes('e')) right = Math.max(left + 16, r.x + r.width + dx);
      if (inter.handle.includes('n')) top = Math.min(bottom - 16, r.y + dy);
      if (inter.handle.includes('s')) bottom = Math.max(top + 16, r.y + r.height + dy);

      setSelection(clampRect({ x: left, y: top, width: right - left, height: bottom - top }, viewW, viewH));
    }
  };

  const handleGlobalPointerUp = () => {
    const inter = interactionRef.current;
    if (!inter) return;
    interactionRef.current = null;
    setIsDraggingSelect(false);

    if (inter.type === 'new-select') {
      let finalRect: Rect | null = null;
      if (!inter.moved && hoveredWindow) {
        finalRect = clampRect(hoveredWindow.bounds, viewW, viewH);
        setSelectedSourceApp(hoveredWindow.owner);
        setSelection(finalRect);
      } else if (selection && selection.width >= 6 && selection.height >= 6) {
        finalRect = selection;
      } else {
        setSelection(null);
      }

      if (finalRect && session?.mode === 'ocr') {
        void handleRunOcr(finalRect);
      }
    }
  };

  // Keyboard shortcuts (Snipaste + Pro tools)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'TEXTAREA' || target.tagName === 'INPUT')) {
        return;
      }

      if (e.key === 'Escape') {
        e.preventDefault();
        if (ocrOpen) {
          setOcrOpen(false);
        } else {
          void window.snapyra.cancelCapture();
        }
        return;
      }

      if (e.key === 'Tab') {
        e.preventDefault();
        setOverlayMode((m) => {
          const next = m === 'screenshot' ? 'record' : 'screenshot';
          if (next === 'record') setActiveTool(null);
          return next;
        });
        return;
      }

      if (e.key === 'Shift' && !selection) {
        setColorFormat((f) => (f === 'hex' ? 'rgb' : f === 'rgb' ? 'hsl' : 'hex'));
        return;
      }

      const mod = e.metaKey || e.ctrlKey;

      // Copy color in idle mode ('c' without selection)
      if ((e.key === 'c' || e.key === 'C') && !mod && !selection) {
        e.preventDefault();
        const val =
          colorFormat === 'hex'
            ? cursorColor.hex
            : colorFormat === 'rgb'
              ? cursorColor.rgb
              : cursorColor.hsl;
        void window.snapyra.copyText(val, false);
        showToast(`已复制色值 ${val}`);
        setTimeout(() => void window.snapyra.cancelCapture(), 380);
        return;
      }

      // Select entire screen with Cmd+A or Space when idle
      if (((mod && e.key.toLowerCase() === 'a') || e.key === ' ') && !selection) {
        e.preventDefault();
        setSelection({ x: 0, y: 0, width: viewW, height: viewH });
        return;
      }

      if (!selection) return;

      // Undo / Redo
      if (mod && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
        return;
      }

      // Copy / Save / Pin / Start Record
      if (e.key === 'Enter') {
        e.preventDefault();
        if (overlayMode === 'record') {
          void handleStartRecording();
        } else {
          void handleCompleteCopy();
        }
        return;
      }
      if (mod && e.key.toLowerCase() === 'c' && overlayMode === 'screenshot') {
        e.preventDefault();
        void handleCompleteCopy();
        return;
      }
      if (mod && e.key.toLowerCase() === 's' && overlayMode === 'screenshot') {
        e.preventDefault();
        void handleCompleteSave();
        return;
      }
      if ((e.key === 'F3' || (mod && e.key.toLowerCase() === 'p')) && overlayMode === 'screenshot') {
        e.preventDefault();
        void handleCompletePin();
        return;
      }
      if (e.key === 'Delete' || e.key === 'Backspace') {
        if (selectedAnnId) {
          e.preventDefault();
          handleDeleteSelected();
        }
        return;
      }

      // Arrow keys nudge selection 1px (Shift = 10px, Alt = resize)
      const step = e.shiftKey ? 10 : 1;
      if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) {
        e.preventDefault();
        setSelection((prev) => {
          if (!prev) return prev;
          const r = { ...prev };
          if (e.altKey) {
            if (e.key === 'ArrowRight') r.width += step;
            if (e.key === 'ArrowLeft') r.width = Math.max(8, r.width - step);
            if (e.key === 'ArrowDown') r.height += step;
            if (e.key === 'ArrowUp') r.height = Math.max(8, r.height - step);
          } else {
            if (e.key === 'ArrowRight') r.x += step;
            if (e.key === 'ArrowLeft') r.x -= step;
            if (e.key === 'ArrowDown') r.y += step;
            if (e.key === 'ArrowUp') r.y -= step;
          }
          return clampRect(r, viewW, viewH);
        });
        return;
      }

      // Quick single-key tool switching (only in screenshot mode)
      if (!mod && !e.altKey && overlayMode === 'screenshot') {
        const k = e.key.toLowerCase();
        const keyMap: Record<string, AnnotationTool> = {
          v: 'select',
          r: 'rect',
          o: 'ellipse',
          a: 'arrow',
          l: 'line',
          p: 'pen',
          h: 'highlighter',
          m: 'mosaic',
          g: 'spotlight',
          n: 'step',
          t: 'text',
        };
        if (keyMap[k]) {
          e.preventDefault();
          setActiveTool((cur) => (cur === keyMap[k] ? null : keyMap[k]));
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    ocrOpen,
    selection,
    overlayMode,
    colorFormat,
    cursorColor,
    viewW,
    viewH,
    selectedAnnId,
    handleUndo,
    handleRedo,
    handleCompleteCopy,
    handleCompleteSave,
    handleCompletePin,
    handleStartRecording,
    handleDeleteSelected,
    showToast,
  ]);

  // Measure actual rendered toolbar dimensions so edit & action bars stay side-by-side
  // and never clip outside the viewport even when the selection touches the bottom edge.
  const toolbarRef = useRef<HTMLDivElement | null>(null);
  const [toolbarSize, setToolbarSize] = useState<{ w: number; h: number } | null>(null);

  useLayoutEffect(() => {
    const el = toolbarRef.current;
    if (!el) return;
    const measure = () => {
      const w = Math.ceil(el.offsetWidth);
      const h = Math.ceil(el.offsetHeight);
      if (w > 0 && h > 0) {
        setToolbarSize((prev) => (prev && prev.w === w && prev.h === h ? prev : { w, h }));
      }
    };
    measure();
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(measure);
      ro.observe(el);
      return () => ro.disconnect();
    }
    return undefined;
  }, [overlayMode, activeTool, Boolean(selection), isDraggingSelect, recFormat]);

  // Compute toolbar position so it never wraps unexpectedly or goes off-screen
  const toolbarPos = useMemo(() => {
    if (!selection) return null;
    const estW = overlayMode === 'record' ? 560 : 880;
    const estH = overlayMode === 'screenshot' && activeTool ? 98 : 48;
    const barW = Math.min(viewW - 24, toolbarSize?.w ?? estW);
    const barH = toolbarSize?.h ?? estH;
    const margin = 12;

    let left = selection.x + selection.width - barW;
    left = Math.max(margin, Math.min(Math.max(margin, viewW - barW - margin), left));

    // Prefer right below selection; flip above selection if tight; otherwise pin safely inside viewport
    let top = selection.y + selection.height + 10;
    if (top + barH > viewH - margin) {
      const above = selection.y - barH - 10;
      if (above >= margin) {
        top = above;
      } else {
        top = selection.y + selection.height - barH - margin;
      }
    }
    top = Math.max(margin, Math.min(Math.max(margin, viewH - barH - margin), top));
    return { left, top };
  }, [selection, overlayMode, activeTool, viewW, viewH, toolbarSize]);

  // Compute magnifier position
  const showLoupe =
    Boolean(session?.settings.showMagnifier) &&
    cursor.x >= 0 &&
    (!selection || isDraggingSelect);

  const loupePos = useMemo(() => {
    const lw = 164;
    const lh = 198;
    const offset = 22;
    let left = cursor.x + offset;
    let top = cursor.y + offset;
    if (left + lw > viewW - 8) left = cursor.x - lw - offset;
    if (top + lh > viewH - 8) top = cursor.y - lh - offset;
    return { left: Math.max(8, left), top: Math.max(8, top) };
  }, [cursor, viewW, viewH]);

  const activeColorString =
    colorFormat === 'hex'
      ? cursorColor.hex
      : colorFormat === 'rgb'
        ? cursorColor.rgb
        : cursorColor.hsl;

  const activeRect = selection ?? hoveredWindow?.bounds ?? null;
  const maskRect = activeRect && activeRect.width > 1 && activeRect.height > 1 ? activeRect : null;

  const handles: Array<{ id: ResizeHandle; className: string }> = [
    { id: 'nw', className: '-top-1.5 -left-1.5 cursor-nwse-resize' },
    { id: 'n', className: '-top-1.5 left-1/2 -translate-x-1/2 cursor-ns-resize' },
    { id: 'ne', className: '-top-1.5 -right-1.5 cursor-nesw-resize' },
    { id: 'e', className: 'top-1/2 -right-1.5 -translate-y-1/2 cursor-ew-resize' },
    { id: 'se', className: '-bottom-1.5 -right-1.5 cursor-nwse-resize' },
    { id: 's', className: '-bottom-1.5 left-1/2 -translate-x-1/2 cursor-ns-resize' },
    { id: 'sw', className: '-bottom-1.5 -left-1.5 cursor-nesw-resize' },
    { id: 'w', className: 'top-1/2 -left-1.5 -translate-y-1/2 cursor-ew-resize' },
  ];

  return (
    <div
      className="fixed inset-0 overflow-hidden select-none"
      style={{ cursor: !selection ? 'crosshair' : 'default' }}
      onPointerDown={handleOverlayPointerDown}
      onPointerMove={handleGlobalPointerMove}
      onPointerUp={handleGlobalPointerUp}
      onContextMenu={(e) => e.preventDefault()}
    >
      {/* Background frozen screen canvas */}
      {/* Frozen screen (GPU-composited image) */}
      {session && (
        <img
          src={session.imageDataUrl}
          crossOrigin="anonymous"
          alt=""
          draggable={false}
          className="absolute inset-0 w-full h-full pointer-events-none select-none"
        />
      )}

      {/* Visible fallback backdrop if overlay is revealed before screenshot finishes loading */}
      {!imageEl && (
        <div className="absolute inset-0 bg-slate-950/55 flex items-center justify-center">
          <div className="glass-panel rounded-xl px-4 py-2.5 text-xs text-slate-700 dark:text-slate-200 flex items-center gap-3">
            <span>{imageFailed ? '截屏画面加载失败，请重试' : '正在准备截屏画面…'}</span>
            <button
              type="button"
              onClick={() => void window.snapyra.cancelCapture()}
              onPointerDown={(e) => e.stopPropagation()}
              className="px-2.5 py-1 rounded-lg bg-rose-500 hover:bg-rose-400 text-white font-medium cursor-pointer"
            >
              取消 (Esc)
            </button>
          </div>
        </div>
      )}

      {/* Dim mask with cutout + crisp active-rect outline */}
      {imageEl &&
        (maskRect ? (
          <>
            <div
              className="absolute left-0 right-0 top-0 bg-black/[0.44] pointer-events-none"
              style={{ height: maskRect.y }}
            />
            <div
              className="absolute left-0 right-0 bottom-0 bg-black/[0.44] pointer-events-none"
              style={{ top: maskRect.y + maskRect.height }}
            />
            <div
              className="absolute left-0 bg-black/[0.44] pointer-events-none"
              style={{ top: maskRect.y, height: maskRect.height, width: maskRect.x }}
            />
            <div
              className="absolute right-0 bg-black/[0.44] pointer-events-none"
              style={{ top: maskRect.y, height: maskRect.height, left: maskRect.x + maskRect.width }}
            />
            <div
              className="absolute pointer-events-none"
              style={{
                left: maskRect.x,
                top: maskRect.y,
                width: maskRect.width,
                height: maskRect.height,
                outline: `2px solid ${
                  overlayMode === 'record' ? '#F43F5E' : selection ? '#38BDF8' : '#60A5FA'
                }`,
                outlineOffset: -1,
              }}
            />
          </>
        ) : (
          <div className="absolute inset-0 bg-black/[0.44] pointer-events-none" />
        ))}

      {/* Unified Top Mode Switcher: Screenshot <-> Record */}
      {session && imageEl && (
        <div
          className="fixed top-4 left-1/2 -translate-x-1/2 z-30 flex flex-col items-center gap-1.5"
          onPointerDown={(e) => e.stopPropagation()}
        >
          <div className="glass-panel rounded-full p-1 flex items-center gap-1 text-xs">
            <button
              type="button"
              onClick={() => setOverlayMode('screenshot')}
              className={`px-3 py-1 rounded-full font-medium flex items-center gap-1.5 cursor-pointer transition ${
                overlayMode === 'screenshot'
                  ? 'bg-sky-500 text-white shadow-sm shadow-sky-500/40'
                  : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white hover:bg-slate-900/8 dark:hover:bg-white/10'
              }`}
            >
              <Camera className="w-3.5 h-3.5" />
              <span>截屏</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setOverlayMode('record');
                setActiveTool(null);
              }}
              className={`px-3 py-1 rounded-full font-medium flex items-center gap-1.5 cursor-pointer transition ${
                overlayMode === 'record'
                  ? 'bg-rose-500 text-white shadow-sm shadow-rose-500/40'
                  : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white hover:bg-slate-900/8 dark:hover:bg-white/10'
              }`}
            >
              <Video className="w-3.5 h-3.5" />
              <span>录屏</span>
            </button>
          </div>

          {!selection && session.mode === 'ocr' && overlayMode === 'screenshot' && (
            <div className="px-3 py-1 rounded-full bg-slate-950/75 border border-white/10 text-[11px] text-slate-300 pointer-events-none">
              框选文字区域识别
            </div>
          )}
        </div>
      )}

      {/* Dimension & window label badge */}
      {activeRect && activeRect.width > 4 && activeRect.height > 4 && (
        <div
          className="fixed z-20 pointer-events-none px-2.5 py-1 rounded-lg bg-slate-950/85 border border-white/15 text-[11px] font-mono text-slate-100 shadow-lg flex items-center gap-2"
          style={{
            left: Math.max(8, Math.min(viewW - 220, activeRect.x)),
            top: activeRect.y >= 34 ? activeRect.y - 30 : activeRect.y + 8,
          }}
        >
          <span className="font-semibold text-sky-300">
            {Math.round(activeRect.width * scaleX)} × {Math.round(activeRect.height * scaleY)}
          </span>
          {!selection && hoveredWindow?.owner && (
            <span className="text-slate-300 font-sans truncate max-w-[140px]">
              {hoveredWindow.owner}
            </span>
          )}
        </div>
      )}

      {/* Interactive selection box + vector annotation canvas */}
      {selection && selection.width >= 2 && selection.height >= 2 && (
        <div
          className="fixed z-10"
          style={{
            left: selection.x,
            top: selection.y,
            width: selection.width,
            height: selection.height,
          }}
          onPointerDown={handleSelectionDragStart}
          onDoubleClick={(e) => {
            e.stopPropagation();
            if (overlayMode === 'record') {
              void handleStartRecording();
            } else if (activeTool === null) {
              void handleCompleteCopy();
            }
          }}
        >
          {/* Vector annotation canvas clipped to selection */}
          <AnnotationCanvas
            width={selection.width}
            height={selection.height}
            sourceImage={imageEl}
            sourceRect={{
              x: Math.round(selection.x * scaleX),
              y: Math.round(selection.y * scaleY),
              width: Math.round(selection.width * scaleX),
              height: Math.round(selection.height * scaleY),
            }}
            annotations={annotations}
            onChangeAnnotations={updateAnnotations}
            activeTool={activeTool ?? 'select'}
            style={toolStyle}
            onChangeStyle={handleStyleChange}
            selectedId={selectedAnnId}
            onSelectId={setSelectedAnnId}
            interactive={activeTool !== null}
          />

          {/* 8 Resize handles */}
          {!isDraggingSelect &&
            handles.map((h) => (
              <div
                key={h.id}
                onPointerDown={handleResizeStart(h.id)}
                className={`absolute w-3 h-3 rounded-full bg-white border-2 shadow-sm z-20 ${
                  overlayMode === 'record' ? 'border-rose-500' : 'border-sky-500'
                } ${h.className}`}
              />
            ))}
        </div>
      )}

      {/* Floating Capture / Record Action Toolbar */}
      {selection && !isDraggingSelect && toolbarPos && (
        <div
          ref={toolbarRef}
          className="fixed z-30 flex flex-col items-end gap-1.5"
          style={{ left: toolbarPos.left, top: toolbarPos.top, maxWidth: Math.max(320, viewW - 24) }}
          onPointerDown={(e) => e.stopPropagation()}
        >
          {overlayMode === 'record' ? (
            /* Unified Compact Screen Recording Control Bar */
            <div className="glass-panel rounded-xl px-2 py-1.5 flex items-center gap-2 text-xs text-slate-700 dark:text-slate-200 whitespace-nowrap">
              {/* Format: MP4 / GIF */}
              <div className="flex items-center bg-slate-900/8 dark:bg-white/8 rounded-lg p-0.5">
                {(['mp4', 'gif'] as const).map((fmt) => (
                  <button
                    key={fmt}
                    type="button"
                    onClick={() => setRecFormat(fmt)}
                    className={`px-2 py-1 rounded-md font-mono uppercase text-[11px] cursor-pointer transition ${
                      recFormat === fmt
                        ? 'bg-rose-500 text-white font-semibold'
                        : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                    }`}
                  >
                    {fmt}
                  </button>
                ))}
              </div>

              {/* FPS selector */}
              <div className="flex items-center bg-slate-900/8 dark:bg-white/8 rounded-lg p-0.5">
                {([15, 30, 60] as const).map((f) => (
                  <button
                    key={f}
                    type="button"
                    onClick={() => setRecFps(f)}
                    className={`px-2 py-1 rounded-md font-mono text-[11px] cursor-pointer transition ${
                      recFps === f
                        ? 'bg-sky-500 text-white font-semibold'
                        : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                    }`}
                  >
                    {f}p
                  </button>
                ))}
              </div>

              {/* Audio Mode (disabled cleanly for GIF) */}
              {recFormat === 'mp4' && (
                <button
                  type="button"
                  onClick={() =>
                    setRecAudio((a) => (a === 'none' ? 'system' : a === 'system' ? 'mic' : 'none'))
                  }
                  title="点击切换音频：静音 / 系统声音 / 麦克风"
                  className={`px-2.5 py-1 rounded-lg flex items-center gap-1 cursor-pointer transition border ${
                    recAudio === 'none'
                      ? 'bg-slate-900/6 dark:bg-white/6 border-slate-900/10 dark:border-white/10 text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                      : 'bg-emerald-500/15 dark:bg-emerald-500/20 border-emerald-500/40 text-emerald-700 dark:text-emerald-300'
                  }`}
                >
                  {recAudio === 'none' && <VolumeX className="w-3.5 h-3.5" />}
                  {recAudio === 'system' && <Volume2 className="w-3.5 h-3.5" />}
                  {recAudio === 'mic' && <Mic className="w-3.5 h-3.5" />}
                  <span>
                    {recAudio === 'none' ? '静音' : recAudio === 'system' ? '系统声' : '麦克风'}
                  </span>
                </button>
              )}

              {/* Cursor Toggle */}
              <button
                type="button"
                onClick={() => setRecCursor((v) => !v)}
                title="录制鼠标指针"
                className={`p-1.5 rounded-lg cursor-pointer transition border ${
                  recCursor
                    ? 'bg-sky-500/15 dark:bg-sky-500/20 border-sky-500/40 text-sky-600 dark:text-sky-300'
                    : 'bg-slate-900/6 dark:bg-white/6 border-slate-900/10 dark:border-white/10 text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <MousePointer className="w-3.5 h-3.5" />
              </button>

              {/* 3s Countdown Toggle */}
              <button
                type="button"
                onClick={() => setRecCountdown((c) => (c === 0 ? 3 : 0))}
                title="切换 3 秒倒计时"
                className={`px-2 py-1 rounded-lg flex items-center gap-1 cursor-pointer transition border ${
                  recCountdown > 0
                    ? 'bg-amber-500/15 dark:bg-amber-500/20 border-amber-500/40 text-amber-700 dark:text-amber-300'
                    : 'bg-slate-900/6 dark:bg-white/6 border-slate-900/10 dark:border-white/10 text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <Timer className="w-3.5 h-3.5" />
                <span>{recCountdown > 0 ? '3s' : '立即'}</span>
              </button>

              <div className="w-px h-5 bg-slate-900/12 dark:bg-white/12" />

              <button
                type="button"
                onClick={() => void window.snapyra.cancelCapture()}
                title="取消 (Esc)"
                className="p-1.5 rounded-lg text-slate-400 hover:text-rose-400 hover:bg-rose-500/15 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>

              <button
                type="button"
                onClick={() => void handleStartRecording()}
                title="开始录制 (Enter)"
                className="px-3.5 py-1.5 rounded-lg bg-rose-500 hover:bg-rose-400 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer shadow-lg shadow-rose-500/35 transition"
              >
                <span className="w-2 h-2 rounded-full bg-white animate-pulse" />
                <span>开始录制</span>
              </button>
            </div>
          ) : (
            <>
              <div className={`flex items-center gap-1.5 justify-end ${viewW < 920 ? 'flex-wrap' : 'flex-nowrap whitespace-nowrap'}`}>
                <AnnotationToolbar
                  activeTool={activeTool ?? 'select'}
                  onSelectTool={(t) => setActiveTool((cur) => (cur === t && t !== 'select' ? null : t))}
                  style={toolStyle}
                  onChangeStyle={handleStyleChange}
                  canUndo={historyIdx > 0}
                  canRedo={historyIdx < historyStack.length - 1}
                  onUndo={handleUndo}
                  onRedo={handleRedo}
                  hasSelection={Boolean(selectedAnnId)}
                  onDeleteSelected={handleDeleteSelected}
                  compact={true}
                />

                {/* Primary Capture Output Actions */}
                <div className="glass-panel rounded-xl px-1.5 py-1 flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => void handleRunOcr()}
                    title="OCR 识字"
                    className="px-2 py-1.5 rounded-lg text-xs text-amber-600 dark:text-amber-300 hover:bg-amber-500/15 dark:hover:bg-amber-500/20 flex items-center gap-1 cursor-pointer transition"
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>OCR</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => void handleStartScrollCapture()}
                    title="滚动长截屏"
                    className="px-2 py-1.5 rounded-lg text-xs text-indigo-600 dark:text-indigo-300 hover:bg-indigo-500/15 dark:hover:bg-indigo-500/20 flex items-center gap-1 cursor-pointer transition-colors duration-100"
                  >
                    <MoveVertical className="w-3.5 h-3.5" />
                    <span>长截屏</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setOverlayMode('record');
                      setActiveTool(null);
                    }}
                    title="切换为此选区录屏 (Tab)"
                    className="px-2 py-1.5 rounded-lg text-xs text-rose-600 dark:text-rose-300 hover:bg-rose-500/15 dark:hover:bg-rose-500/20 flex items-center gap-1 cursor-pointer transition"
                  >
                    <Video className="w-3.5 h-3.5" />
                    <span>录屏</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => void handleCompletePin()}
                    title="贴到屏幕最前 (F3 / ⌘P)"
                    className="px-2 py-1.5 rounded-lg text-xs text-sky-600 dark:text-sky-300 hover:bg-sky-500/15 dark:hover:bg-sky-500/20 flex items-center gap-1 cursor-pointer transition"
                  >
                    <Pin className="w-3.5 h-3.5" />
                    <span>贴图</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => void handleCompleteSave()}
                    title="保存图片 (⌘S)"
                    className="p-1.5 rounded-lg text-slate-600 dark:text-slate-200 hover:bg-slate-900/8 dark:hover:bg-white/10 cursor-pointer transition"
                  >
                    <Download className="w-4 h-4" />
                  </button>

                  <button
                    type="button"
                    onClick={() => void window.snapyra.cancelCapture()}
                    title="取消 (Esc)"
                    className="p-1.5 rounded-lg text-rose-500 dark:text-rose-400 hover:bg-rose-500/15 dark:hover:bg-rose-500/20 cursor-pointer transition"
                  >
                    <X className="w-4 h-4" />
                  </button>

                  <button
                    type="button"
                    onClick={() => void handleCompleteCopy()}
                    title="完成并复制到剪贴板 (Enter)"
                    className="px-2.5 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-white text-xs font-medium flex items-center gap-1 cursor-pointer shadow-md shadow-emerald-500/30 transition"
                  >
                    <Check className="w-3.5 h-3.5" />
                    <span>复制</span>
                  </button>
                </div>
              </div>

              {/* Expanded style bar when an annotation tool is active */}
              {activeTool !== null && (
                <AnnotationToolbar
                  activeTool={activeTool}
                  onSelectTool={(t) => setActiveTool(t)}
                  style={toolStyle}
                  onChangeStyle={handleStyleChange}
                  canUndo={historyIdx > 0}
                  canRedo={historyIdx < historyStack.length - 1}
                  onUndo={handleUndo}
                  onRedo={handleRedo}
                  hasSelection={Boolean(selectedAnnId)}
                  onDeleteSelected={handleDeleteSelected}
                  onlyStyleBar={true}
                />
              )}
            </>
          )}
        </div>
      )}

      {/* Snipaste-signature Pixel Magnifier & Color Picker */}
      {showLoupe && (
        <div
          className="fixed z-40 pointer-events-none glass-panel rounded-xl overflow-hidden w-[164px]"
          style={{ left: loupePos.left, top: loupePos.top }}
        >
          <canvas
            ref={loupeCanvasRef}
            width={164}
            height={112}
            className="block w-[164px] h-[112px]"
          />
          <div className="px-2.5 py-2 bg-slate-950/90 text-[11px] space-y-1 border-t border-white/10">
            <div className="flex items-center justify-between text-slate-300 font-mono">
              <span>
                ({Math.round(cursor.x * scaleX)}, {Math.round(cursor.y * scaleY)})
              </span>
              <span className="text-[10px] text-slate-400 uppercase">{colorFormat}</span>
            </div>
            <div className="flex items-center gap-1.5">
              <span
                className="w-3.5 h-3.5 rounded-sm border border-white/30 shrink-0"
                style={{ backgroundColor: cursorColor.hex }}
              />
              <span className="font-mono text-white font-medium truncate">{activeColorString}</span>
            </div>
            <div className="text-[10px] text-slate-400">
              按 <span className="text-sky-300">C</span> 复制色值 · <span className="text-sky-300">Shift</span> 切换格式
            </div>
          </div>
        </div>
      )}

      {/* Toast notification */}
      {toast && (
        <div className="fixed bottom-10 left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded-full bg-slate-950/90 border border-sky-400/40 text-sm text-white shadow-xl">
          {toast}
        </div>
      )}

      {/* Offline OCR Modal (lazy-loaded on demand) */}
      {ocrOpen && (
        <Suspense fallback={null}>
          <OcrModal
            result={ocrResult}
            loading={ocrLoading}
            error={ocrError}
            onClose={() => setOcrOpen(false)}
            onCopy={(text) => {
              void window.snapyra.copyText(text, false);
              showToast('已复制识别文本到剪贴板');
            }}
            onOpenUrl={(url) => void window.snapyra.openExternalUrl(url)}
          />
        </Suspense>
      )}
    </div>
  );
};
