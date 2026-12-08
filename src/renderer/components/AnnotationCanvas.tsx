import React, { useEffect, useRef, useState } from 'react';
import {
  hitTestAnnotation,
  normalizeRect,
  renderAnnotations,
  translateAnnotation,
} from '@shared/annotations';
import type { Annotation, AnnotationTool, Point, Rect } from '@shared/types';
import type { ToolStyleState } from './AnnotationToolbar';

interface AnnotationCanvasProps {
  width: number;
  height: number;
  sourceImage: HTMLImageElement | HTMLCanvasElement | null;
  sourceRect: Rect;
  annotations: Annotation[];
  onChangeAnnotations: (next: Annotation[], recordHistory?: boolean) => void;
  activeTool: AnnotationTool;
  style: ToolStyleState;
  onChangeStyle?: (patch: Partial<ToolStyleState>) => void;
  selectedId: string | null;
  onSelectId: (id: string | null) => void;
  interactive?: boolean;
  className?: string;
}

interface TextDraft {
  id: number;
  x: number;
  y: number;
  text: string;
  editingAnnotationId?: string;
}

export const AnnotationCanvas: React.FC<AnnotationCanvasProps> = ({
  width,
  height,
  sourceImage,
  sourceRect,
  annotations,
  onChangeAnnotations,
  activeTool,
  style,
  onChangeStyle,
  selectedId,
  onSelectId,
  interactive = true,
  className = '',
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [draftAnn, setDraftAnn] = useState<Annotation | null>(null);
  const [textDraft, setTextDraft] = useState<TextDraft | null>(null);
  const textAreaRef = useRef<HTMLTextAreaElement | null>(null);
  const textOpenedAtRef = useRef<number>(0);

  const dragStateRef = useRef<{
    mode: 'draw' | 'move';
    startX: number;
    startY: number;
    lastX: number;
    lastY: number;
    movingId?: string;
    movedSnapshot?: Annotation[];
  } | null>(null);

  const dpr = window.devicePixelRatio || 1;

  // Render annotations whenever anything changes
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const cw = Math.max(1, Math.round(width * dpr));
    const ch = Math.max(1, Math.round(height * dpr));
    if (canvas.width !== cw || canvas.height !== ch) {
      canvas.width = cw;
      canvas.height = ch;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    const list = draftAnn ? [...annotations, draftAnn] : annotations;
    renderAnnotations(ctx, list, {
      sourceImage,
      sourceRect,
      canvasWidth: width,
      canvasHeight: height,
      selectedId: interactive ? selectedId : null,
    });
    ctx.restore();
  }, [width, height, dpr, sourceImage, sourceRect, annotations, draftAnn, selectedId, interactive]);

  // Focus the textarea reliably after the pointer event cycle completes
  useEffect(() => {
    if (!textDraft) return;
    const raf1 = requestAnimationFrame(() => {
      const el = textAreaRef.current;
      if (el) {
        el.focus();
        const len = el.value.length;
        el.setSelectionRange(len, len);
      }
    });
    const timer = window.setTimeout(() => {
      const el = textAreaRef.current;
      if (el && document.activeElement !== el) {
        el.focus();
      }
    }, 60);
    return () => {
      cancelAnimationFrame(raf1);
      window.clearTimeout(timer);
    };
  }, [textDraft?.id]);

  // Auto-grow textarea width & height cleanly to match typed text (WYSIWYG)
  useEffect(() => {
    const el = textAreaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.max(Math.round(style.fontSize * 1.45), el.scrollHeight)}px`;
  }, [textDraft?.text, style.fontSize]);

  const commitTextDraft = () => {
    if (!textDraft) return;
    const content = textDraft.text.trim();
    if (content) {
      if (textDraft.editingAnnotationId) {
        const updated = annotations.map((a) =>
          a.id === textDraft.editingAnnotationId && a.type === 'text'
            ? {
                ...a,
                text: content,
                color: style.color,
                fontSize: style.fontSize,
                background: style.textBg,
              }
            : a
        );
        onChangeAnnotations(updated, true);
        onSelectId(textDraft.editingAnnotationId);
      } else {
        const next: Annotation = {
          id: `ann_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
          type: 'text',
          x: textDraft.x,
          y: textDraft.y,
          text: content,
          color: style.color,
          strokeWidth: style.strokeWidth,
          fontSize: style.fontSize,
          bold: true,
          background: style.textBg,
          opacity: 1,
        };
        onChangeAnnotations([...annotations, next], true);
        onSelectId(next.id);
      }
    }
    setTextDraft(null);
  };

  const getLocalPoint = (e: React.PointerEvent<HTMLCanvasElement>): Point => {
    const rect = e.currentTarget.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(width, e.clientX - rect.left)),
      y: Math.max(0, Math.min(height, e.clientY - rect.top)),
    };
  };

  const nextStepNumber = () => {
    const existing = annotations
      .filter((a) => a.type === 'step')
      .map((a) => (a.type === 'step' ? a.stepNumber : 0));
    return (existing.length > 0 ? Math.max(...existing) : 0) + 1;
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!interactive || e.button !== 0) return;
    e.stopPropagation();

    if (textDraft) {
      commitTextDraft();
    }

    const pt = getLocalPoint(e);

    if (activeTool === 'select') {
      const hit = hitTestAnnotation(annotations, pt.x, pt.y);
      onSelectId(hit?.id ?? null);
      if (hit) {
        e.currentTarget.setPointerCapture(e.pointerId);
        dragStateRef.current = {
          mode: 'move',
          startX: pt.x,
          startY: pt.y,
          lastX: pt.x,
          lastY: pt.y,
          movingId: hit.id,
          movedSnapshot: annotations,
        };
      }
      return;
    }

    if (activeTool === 'text') {
      // Prevent browser default mousedown focus shift from immediately blurring the new textarea!
      e.preventDefault();
      // If clicking an existing text annotation, reopen it for editing
      const hit = hitTestAnnotation(annotations, pt.x, pt.y);
      textOpenedAtRef.current = Date.now();
      if (hit && hit.type === 'text') {
        setTextDraft({
          id: Date.now(),
          x: hit.x,
          y: hit.y,
          text: hit.text,
          editingAnnotationId: hit.id,
        });
      } else {
        setTextDraft({ id: Date.now(), x: pt.x, y: pt.y, text: '' });
      }
      return;
    }

    e.currentTarget.setPointerCapture(e.pointerId);
    onSelectId(null);
    const id = `ann_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;

    dragStateRef.current = {
      mode: 'draw',
      startX: pt.x,
      startY: pt.y,
      lastX: pt.x,
      lastY: pt.y,
    };

    if (activeTool === 'rect' || activeTool === 'ellipse' || activeTool === 'spotlight') {
      setDraftAnn({
        id,
        type: activeTool,
        x: pt.x,
        y: pt.y,
        width: 0,
        height: 0,
        color: style.color,
        strokeWidth: style.strokeWidth,
        opacity: 1,
        filled: activeTool === 'spotlight' ? false : style.filled,
        cornerRadius: activeTool === 'rect' ? 4 : 0,
      });
    } else if (activeTool === 'mosaic') {
      setDraftAnn({
        id,
        type: 'mosaic',
        x: pt.x,
        y: pt.y,
        width: 0,
        height: 0,
        color: style.color,
        strokeWidth: style.strokeWidth,
        opacity: 1,
        mosaicStyle: style.mosaicStyle,
        intensity: style.mosaicIntensity,
      });
    } else if (activeTool === 'arrow' || activeTool === 'line') {
      setDraftAnn({
        id,
        type: activeTool,
        x1: pt.x,
        y1: pt.y,
        x2: pt.x,
        y2: pt.y,
        color: style.color,
        strokeWidth: style.strokeWidth,
        opacity: 1,
      });
    } else if (activeTool === 'pen' || activeTool === 'highlighter') {
      setDraftAnn({
        id,
        type: activeTool,
        points: [pt],
        color: style.color,
        strokeWidth: style.strokeWidth,
        opacity: 1,
      });
    } else if (activeTool === 'step') {
      setDraftAnn({
        id,
        type: 'step',
        x: pt.x,
        y: pt.y,
        stepNumber: nextStepNumber(),
        radius: Math.max(13, 11 + style.strokeWidth),
        color: style.color,
        strokeWidth: style.strokeWidth,
        opacity: 1,
      });
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const drag = dragStateRef.current;
    if (!drag) return;
    e.stopPropagation();
    const pt = getLocalPoint(e);

    if (drag.mode === 'move' && drag.movingId) {
      const dx = pt.x - drag.lastX;
      const dy = pt.y - drag.lastY;
      drag.lastX = pt.x;
      drag.lastY = pt.y;
      onChangeAnnotations(
        annotations.map((a) => (a.id === drag.movingId ? translateAnnotation(a, dx, dy) : a)),
        false
      );
      return;
    }

    if (drag.mode === 'draw' && draftAnn) {
      let curX = pt.x;
      let curY = pt.y;

      // Shift constraint for square / circle / 45-degree lines
      if (e.shiftKey) {
        if (
          draftAnn.type === 'rect' ||
          draftAnn.type === 'ellipse' ||
          draftAnn.type === 'spotlight' ||
          draftAnn.type === 'mosaic'
        ) {
          const dx = curX - drag.startX;
          const dy = curY - drag.startY;
          const side = Math.max(Math.abs(dx), Math.abs(dy));
          curX = drag.startX + Math.sign(dx || 1) * side;
          curY = drag.startY + Math.sign(dy || 1) * side;
        } else if (draftAnn.type === 'arrow' || draftAnn.type === 'line') {
          const angle = Math.atan2(curY - drag.startY, curX - drag.startX);
          const snapped = Math.round(angle / (Math.PI / 4)) * (Math.PI / 4);
          const len = Math.hypot(curX - drag.startX, curY - drag.startY);
          curX = drag.startX + Math.cos(snapped) * len;
          curY = drag.startY + Math.sin(snapped) * len;
        }
      }

      if (
        draftAnn.type === 'rect' ||
        draftAnn.type === 'ellipse' ||
        draftAnn.type === 'spotlight' ||
        draftAnn.type === 'mosaic'
      ) {
        const nr = normalizeRect(drag.startX, drag.startY, curX, curY);
        setDraftAnn({ ...draftAnn, ...nr });
      } else if (draftAnn.type === 'arrow' || draftAnn.type === 'line') {
        setDraftAnn({ ...draftAnn, x2: curX, y2: curY });
      } else if (draftAnn.type === 'pen' || draftAnn.type === 'highlighter') {
        const last = draftAnn.points[draftAnn.points.length - 1];
        if (!last || Math.hypot(curX - last.x, curY - last.y) >= 2) {
          setDraftAnn({ ...draftAnn, points: [...draftAnn.points, { x: curX, y: curY }] });
        }
      } else if (draftAnn.type === 'step') {
        setDraftAnn({ ...draftAnn, tailX: curX, tailY: curY });
      }
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const drag = dragStateRef.current;
    if (!drag) return;
    e.stopPropagation();

    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }

    if (drag.mode === 'move') {
      const movedDist = Math.hypot(drag.lastX - drag.startX, drag.lastY - drag.startY);
      if (movedDist > 1) {
        onChangeAnnotations([...annotations], true);
      }
      dragStateRef.current = null;
      return;
    }

    if (drag.mode === 'draw' && draftAnn) {
      let valid = true;
      if (
        draftAnn.type === 'rect' ||
        draftAnn.type === 'ellipse' ||
        draftAnn.type === 'spotlight' ||
        draftAnn.type === 'mosaic'
      ) {
        valid = draftAnn.width >= 4 && draftAnn.height >= 4;
      } else if (draftAnn.type === 'arrow' || draftAnn.type === 'line') {
        valid = Math.hypot(draftAnn.x2 - draftAnn.x1, draftAnn.y2 - draftAnn.y1) >= 6;
      } else if (draftAnn.type === 'pen' || draftAnn.type === 'highlighter') {
        valid = draftAnn.points.length >= 2;
      }
      if (valid) {
        onChangeAnnotations([...annotations, draftAnn], true);
      }
      setDraftAnn(null);
    }

    dragStateRef.current = null;
  };

  const cursorClass = !interactive
    ? 'pointer-events-none'
    : activeTool === 'select'
      ? 'cursor-default'
      : activeTool === 'text'
        ? 'cursor-text'
        : 'cursor-crosshair';

  return (
    <div className={`relative ${className}`} style={{ width, height }}>
      <canvas
        ref={canvasRef}
        style={{ width, height }}
        className={`block ${cursorClass}`}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
      />

      {textDraft && (
        <textarea
          ref={textAreaRef}
          autoFocus
          value={textDraft.text}
          onChange={(e) => setTextDraft({ ...textDraft, text: e.target.value })}
          onPointerDown={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
          onWheel={(e) => {
            if (!onChangeStyle) return;
            e.preventDefault();
            e.stopPropagation();
            const delta = e.deltaY < 0 ? 2 : -2;
            const nextSize = Math.max(12, Math.min(64, style.fontSize + delta));
            if (nextSize !== style.fontSize) {
              onChangeStyle({ fontSize: nextSize });
            }
          }}
          onBlur={() => {
            if (Date.now() - textOpenedAtRef.current < 180) {
              requestAnimationFrame(() => textAreaRef.current?.focus());
              return;
            }
            commitTextDraft();
          }}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.nativeEvent.isComposing) return;
            if (e.key === 'Escape') {
              e.preventDefault();
              setTextDraft(null);
            } else if (e.key === 'Enter' && (!e.shiftKey || e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              commitTextDraft();
            }
          }}
          placeholder="输入文字"
          rows={1}
          style={{
            left: Math.max(4, Math.min(Math.max(4, width - 120), textDraft.x)),
            top: Math.max(4, Math.min(Math.max(4, height - 36), textDraft.y)),
            fontSize: style.fontSize,
            lineHeight: 1.32,
            color: style.textBg
              ? style.color.toUpperCase() === '#FFFFFF' || style.color.toUpperCase() === '#FACC15'
                ? '#111827'
                : '#FFFFFF'
              : style.color,
            backgroundColor: style.textBg ? style.color : 'transparent',
            textShadow: style.textBg ? 'none' : '0 1px 3px rgba(0,0,0,0.65)',
            userSelect: 'text',
            WebkitUserSelect: 'text',
          }}
          className={`absolute z-30 min-w-[96px] max-w-[380px] rounded px-1.5 py-0.5 font-semibold outline-none resize-none select-text overflow-hidden placeholder:text-white/45 ${
            style.textBg
              ? 'px-2.5 py-1 rounded-md border border-white/30'
              : 'border border-dashed border-white/60'
          }`}
        />
      )}
    </div>
  );
};
