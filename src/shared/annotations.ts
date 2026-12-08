import type {
  Annotation,
  BoxAnnotation,
  FreehandAnnotation,
  LineAnnotation,
  MosaicAnnotation,
  Point,
  Rect,
  StepAnnotation,
  TextAnnotation,
} from './types';

function distToSegment(px: number, py: number, x1: number, y1: number, x2: number, y2: number): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(px - x1, py - y1);
  let t = ((px - x1) * dx + (py - y1) * dy) / lenSq;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

export function normalizeRect(x1: number, y1: number, x2: number, y2: number): Rect {
  return {
    x: Math.min(x1, x2),
    y: Math.min(y1, y2),
    width: Math.abs(x2 - x1),
    height: Math.abs(y2 - y1),
  };
}

export function getTextBounds(ann: TextAnnotation): Rect {
  const lines = (ann.text || ' ').split('\n');
  const maxChars = Math.max(...lines.map((l) => {
    let w = 0;
    for (const ch of l) {
      w += ch.charCodeAt(0) > 255 ? 1.05 : 0.62;
    }
    return w;
  }), 1);
  const padX = ann.background ? 10 : 4;
  const padY = ann.background ? 6 : 2;
  const width = Math.max(24, maxChars * ann.fontSize + padX * 2);
  const height = lines.length * ann.fontSize * 1.32 + padY * 2;
  return { x: ann.x - padX, y: ann.y - padY, width, height };
}

export function getAnnotationBounds(ann: Annotation): Rect {
  switch (ann.type) {
    case 'rect':
    case 'ellipse':
    case 'spotlight':
    case 'mosaic':
      return { x: ann.x, y: ann.y, width: ann.width, height: ann.height };
    case 'arrow':
    case 'line': {
      const r = normalizeRect(ann.x1, ann.y1, ann.x2, ann.y2);
      const pad = Math.max(8, ann.strokeWidth * 2);
      return { x: r.x - pad, y: r.y - pad, width: r.width + pad * 2, height: r.height + pad * 2 };
    }
    case 'pen':
    case 'highlighter': {
      if (ann.points.length === 0) return { x: 0, y: 0, width: 0, height: 0 };
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const p of ann.points) {
        if (p.x < minX) minX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.x > maxX) maxX = p.x;
        if (p.y > maxY) maxY = p.y;
      }
      const pad = Math.max(6, ann.strokeWidth);
      return {
        x: minX - pad,
        y: minY - pad,
        width: maxX - minX + pad * 2,
        height: maxY - minY + pad * 2,
      };
    }
    case 'text':
      return getTextBounds(ann);
    case 'step': {
      const r = ann.radius + 4;
      return { x: ann.x - r, y: ann.y - r, width: r * 2, height: r * 2 };
    }
  }
}

export function hitTestAnnotation(annotations: Annotation[], x: number, y: number): Annotation | null {
  for (let i = annotations.length - 1; i >= 0; i--) {
    const ann = annotations[i];
    const tol = Math.max(8, ann.strokeWidth + 5);

    switch (ann.type) {
      case 'rect':
      case 'spotlight': {
        const inside =
          x >= ann.x - tol &&
          x <= ann.x + ann.width + tol &&
          y >= ann.y - tol &&
          y <= ann.y + ann.height + tol;
        if (!inside) break;
        if (ann.type === 'spotlight' || ann.filled) return ann;
        const inner =
          x >= ann.x + tol &&
          x <= ann.x + ann.width - tol &&
          y >= ann.y + tol &&
          y <= ann.y + ann.height - tol;
        if (!inner) return ann;
        break;
      }
      case 'mosaic': {
        if (x >= ann.x && x <= ann.x + ann.width && y >= ann.y && y <= ann.y + ann.height) {
          return ann;
        }
        break;
      }
      case 'ellipse': {
        const cx = ann.x + ann.width / 2;
        const cy = ann.y + ann.height / 2;
        const rx = Math.max(1, ann.width / 2);
        const ry = Math.max(1, ann.height / 2);
        const nx = (x - cx) / rx;
        const ny = (y - cy) / ry;
        const d = Math.hypot(nx, ny);
        if (ann.filled ? d <= 1.05 : Math.abs(d - 1) <= tol / Math.min(rx, ry) + 0.12) {
          return ann;
        }
        break;
      }
      case 'arrow':
      case 'line': {
        if (distToSegment(x, y, ann.x1, ann.y1, ann.x2, ann.y2) <= tol) {
          return ann;
        }
        break;
      }
      case 'pen':
      case 'highlighter': {
        for (let j = 1; j < ann.points.length; j++) {
          const p0 = ann.points[j - 1];
          const p1 = ann.points[j];
          if (distToSegment(x, y, p0.x, p0.y, p1.x, p1.y) <= tol + (ann.type === 'highlighter' ? 8 : 0)) {
            return ann;
          }
        }
        break;
      }
      case 'text': {
        const b = getTextBounds(ann);
        if (x >= b.x && x <= b.x + b.width && y >= b.y && y <= b.y + b.height) {
          return ann;
        }
        break;
      }
      case 'step': {
        if (Math.hypot(x - ann.x, y - ann.y) <= ann.radius + 6) {
          return ann;
        }
        break;
      }
    }
  }
  return null;
}

export function translateAnnotation(ann: Annotation, dx: number, dy: number): Annotation {
  switch (ann.type) {
    case 'rect':
    case 'ellipse':
    case 'spotlight':
    case 'mosaic':
      return { ...ann, x: ann.x + dx, y: ann.y + dy };
    case 'arrow':
    case 'line':
      return { ...ann, x1: ann.x1 + dx, y1: ann.y1 + dy, x2: ann.x2 + dx, y2: ann.y2 + dy };
    case 'pen':
    case 'highlighter':
      return {
        ...ann,
        points: ann.points.map((p: Point) => ({ x: p.x + dx, y: p.y + dy })),
      };
    case 'text':
      return { ...ann, x: ann.x + dx, y: ann.y + dy };
    case 'step':
      return {
        ...ann,
        x: ann.x + dx,
        y: ann.y + dy,
        tailX: ann.tailX !== undefined ? ann.tailX + dx : undefined,
        tailY: ann.tailY !== undefined ? ann.tailY + dy : undefined,
      };
  }
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const radius = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, radius);
}

function drawMosaic(
  ctx: CanvasRenderingContext2D,
  ann: MosaicAnnotation,
  sourceImage: HTMLImageElement | HTMLCanvasElement | null,
  sourceRect: Rect,
  canvasW: number,
  canvasH: number
): void {
  if (!sourceImage || ann.width < 2 || ann.height < 2) return;
  const imgW = sourceImage instanceof HTMLImageElement ? sourceImage.naturalWidth : sourceImage.width;
  const imgH = sourceImage instanceof HTMLImageElement ? sourceImage.naturalHeight : sourceImage.height;
  if (!imgW || !imgH) return;

  const scaleX = sourceRect.width / Math.max(1, canvasW);
  const scaleY = sourceRect.height / Math.max(1, canvasH);

  const sx = Math.max(0, sourceRect.x + ann.x * scaleX);
  const sy = Math.max(0, sourceRect.y + ann.y * scaleY);
  const sw = Math.min(imgW - sx, ann.width * scaleX);
  const sh = Math.min(imgH - sy, ann.height * scaleY);
  if (sw <= 1 || sh <= 1) return;

  ctx.save();
  drawRoundedRectPath(ctx, ann.x, ann.y, ann.width, ann.height, 4);
  ctx.clip();

  if (ann.mosaicStyle === 'pixelate') {
    const block = Math.max(6, Math.round(ann.intensity || 12));
    const tinyW = Math.max(2, Math.round(ann.width / block));
    const tinyH = Math.max(2, Math.round(ann.height / block));

    const off = document.createElement('canvas');
    off.width = tinyW;
    off.height = tinyH;
    const octx = off.getContext('2d');
    if (octx) {
      octx.imageSmoothingEnabled = true;
      octx.drawImage(sourceImage, sx, sy, sw, sh, 0, 0, tinyW, tinyH);
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(off, 0, 0, tinyW, tinyH, ann.x, ann.y, ann.width, ann.height);
      ctx.imageSmoothingEnabled = true;
    }
  } else {
    // Gaussian blur with padded source so borders don't fade to transparent
    const blurPx = Math.max(6, ann.intensity || 14);
    const pad = blurPx * 2;
    const psx = Math.max(0, sx - pad * scaleX);
    const psy = Math.max(0, sy - pad * scaleY);
    const psw = Math.min(imgW - psx, sw + pad * 2 * scaleX);
    const psh = Math.min(imgH - psy, sh + pad * 2 * scaleY);

    const dx = ann.x - (sx - psx) / scaleX;
    const dy = ann.y - (sy - psy) / scaleY;
    const dw = psw / scaleX;
    const dh = psh / scaleY;

    ctx.filter = `blur(${blurPx}px)`;
    ctx.drawImage(sourceImage, psx, psy, psw, psh, dx, dy, dw, dh);
    ctx.filter = 'none';
  }

  ctx.restore();
}

function drawArrow(ctx: CanvasRenderingContext2D, ann: LineAnnotation): void {
  const dx = ann.x2 - ann.x1;
  const dy = ann.y2 - ann.y1;
  const len = Math.hypot(dx, dy);
  if (len < 2) return;

  const angle = Math.atan2(dy, dx);
  const headLen = Math.min(len * 0.45, Math.max(14, ann.strokeWidth * 4.4));
  const headWidth = headLen * 0.65;
  const shaftTailW = Math.max(1.5, ann.strokeWidth * 0.45);
  const shaftHeadW = Math.max(2.5, ann.strokeWidth * 1.15);

  ctx.save();
  ctx.translate(ann.x1, ann.y1);
  ctx.rotate(angle);

  ctx.fillStyle = ann.color;
  ctx.beginPath();
  // Tapered modern arrow
  ctx.moveTo(0, -shaftTailW / 2);
  ctx.lineTo(len - headLen * 0.78, -shaftHeadW / 2);
  ctx.lineTo(len - headLen, -headWidth / 2);
  ctx.lineTo(len, 0);
  ctx.lineTo(len - headLen, headWidth / 2);
  ctx.lineTo(len - headLen * 0.78, shaftHeadW / 2);
  ctx.lineTo(0, shaftTailW / 2);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function drawFreehand(ctx: CanvasRenderingContext2D, ann: FreehandAnnotation): void {
  if (ann.points.length < 2) return;
  ctx.save();
  ctx.strokeStyle = ann.color;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  if (ann.type === 'highlighter') {
    ctx.globalAlpha = 0.36;
    ctx.lineWidth = Math.max(14, ann.strokeWidth * 4.5);
  } else {
    ctx.globalAlpha = ann.opacity;
    ctx.lineWidth = ann.strokeWidth;
  }

  ctx.beginPath();
  ctx.moveTo(ann.points[0].x, ann.points[0].y);
  for (let i = 1; i < ann.points.length - 1; i++) {
    const midX = (ann.points[i].x + ann.points[i + 1].x) / 2;
    const midY = (ann.points[i].y + ann.points[i + 1].y) / 2;
    ctx.quadraticCurveTo(ann.points[i].x, ann.points[i].y, midX, midY);
  }
  const last = ann.points[ann.points.length - 1];
  ctx.lineTo(last.x, last.y);
  ctx.stroke();
  ctx.restore();
}

function drawStep(ctx: CanvasRenderingContext2D, ann: StepAnnotation): void {
  ctx.save();
  ctx.shadowColor = 'rgba(0,0,0,0.35)';
  ctx.shadowBlur = 8;
  ctx.shadowOffsetY = 2;

  // Optional directional tail
  if (ann.tailX !== undefined && ann.tailY !== undefined) {
    const dist = Math.hypot(ann.tailX - ann.x, ann.tailY - ann.y);
    if (dist > ann.radius + 4) {
      const ang = Math.atan2(ann.tailY - ann.y, ann.tailX - ann.x);
      const perp = ang + Math.PI / 2;
      const baseHalf = ann.radius * 0.45;
      ctx.fillStyle = ann.color;
      ctx.beginPath();
      ctx.moveTo(ann.tailX, ann.tailY);
      ctx.lineTo(ann.x + Math.cos(perp) * baseHalf, ann.y + Math.sin(perp) * baseHalf);
      ctx.lineTo(ann.x - Math.cos(perp) * baseHalf, ann.y - Math.sin(perp) * baseHalf);
      ctx.closePath();
      ctx.fill();
    }
  }

  ctx.fillStyle = ann.color;
  ctx.beginPath();
  ctx.arc(ann.x, ann.y, ann.radius, 0, Math.PI * 2);
  ctx.fill();

  ctx.shadowColor = 'transparent';
  ctx.strokeStyle = 'rgba(255,255,255,0.92)';
  ctx.lineWidth = 2;
  ctx.stroke();

  ctx.fillStyle = ann.color.toUpperCase() === '#FFFFFF' ? '#111827' : '#FFFFFF';
  ctx.font = `700 ${Math.round(ann.radius * 1.15)}px -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(String(ann.stepNumber), ann.x, ann.y + 0.5);
  ctx.restore();
}

function drawText(ctx: CanvasRenderingContext2D, ann: TextAnnotation): void {
  if (!ann.text) return;
  const lines = ann.text.split('\n');
  const lineH = ann.fontSize * 1.32;

  ctx.save();
  ctx.font = `${ann.bold ? '700' : '500'} ${ann.fontSize}px -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Segoe UI", sans-serif`;
  ctx.textBaseline = 'top';

  if (ann.background) {
    let maxW = 0;
    for (const l of lines) {
      maxW = Math.max(maxW, ctx.measureText(l).width);
    }
    const padX = 10;
    const padY = 6;
    ctx.fillStyle = ann.color;
    ctx.shadowColor = 'rgba(0,0,0,0.28)';
    ctx.shadowBlur = 10;
    ctx.shadowOffsetY = 3;
    drawRoundedRectPath(ctx, ann.x - padX, ann.y - padY, maxW + padX * 2, lines.length * lineH + padY * 2 - 4, 8);
    ctx.fill();
    ctx.shadowColor = 'transparent';
    ctx.fillStyle = ann.color.toUpperCase() === '#FFFFFF' || ann.color.toUpperCase() === '#FACC15' ? '#111827' : '#FFFFFF';
    lines.forEach((line, idx) => {
      ctx.fillText(line, ann.x, ann.y + idx * lineH);
    });
  } else {
    ctx.shadowColor = 'rgba(0,0,0,0.65)';
    ctx.shadowBlur = 4;
    ctx.shadowOffsetY = 1;
    ctx.fillStyle = ann.color;
    lines.forEach((line, idx) => {
      ctx.fillText(line, ann.x, ann.y + idx * lineH);
    });
  }

  ctx.restore();
}

export function renderAnnotations(
  ctx: CanvasRenderingContext2D,
  annotations: Annotation[],
  options: {
    sourceImage: HTMLImageElement | HTMLCanvasElement | null;
    sourceRect: Rect;
    canvasWidth: number;
    canvasHeight: number;
    selectedId?: string | null;
  }
): void {
  const { sourceImage, sourceRect, canvasWidth, canvasHeight, selectedId } = options;

  // 1. Render mosaic / blur first so arrows/text can be placed on top of redacted areas
  for (const ann of annotations) {
    if (ann.type === 'mosaic') {
      drawMosaic(ctx, ann, sourceImage, sourceRect, canvasWidth, canvasHeight);
    }
  }

  // 2. Render Spotlight dim layer (if any spotlights exist)
  const spotlights = annotations.filter((a): a is BoxAnnotation => a.type === 'spotlight');
  if (spotlights.length > 0) {
    ctx.save();
    ctx.fillStyle = 'rgba(0, 0, 0, 0.56)';
    ctx.beginPath();
    ctx.rect(0, 0, canvasWidth, canvasHeight);
    for (const sp of spotlights) {
      if (sp.width > 2 && sp.height > 2) {
        const r = Math.min(8, sp.width / 2, sp.height / 2);
        ctx.roundRect(sp.x, sp.y, sp.width, sp.height, r);
      }
    }
    ctx.fill('evenodd');

    // Crisp luminous ring around each spotlight
    for (const sp of spotlights) {
      if (sp.width > 2 && sp.height > 2) {
        ctx.strokeStyle = sp.color || '#38BDF8';
        ctx.lineWidth = Math.max(1.5, sp.strokeWidth * 0.7);
        drawRoundedRectPath(ctx, sp.x, sp.y, sp.width, sp.height, 8);
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  // 3. Render vector drawings in z-order
  for (const ann of annotations) {
    if (ann.type === 'mosaic' || ann.type === 'spotlight') continue;

    ctx.save();
    ctx.globalAlpha = ann.opacity;

    switch (ann.type) {
      case 'rect': {
        drawRoundedRectPath(ctx, ann.x, ann.y, ann.width, ann.height, ann.cornerRadius ?? 4);
        if (ann.filled) {
          ctx.fillStyle = ann.color;
          ctx.globalAlpha = 0.25;
          ctx.fill();
          ctx.globalAlpha = ann.opacity;
        }
        ctx.strokeStyle = ann.color;
        ctx.lineWidth = ann.strokeWidth;
        ctx.stroke();
        break;
      }
      case 'ellipse': {
        const cx = ann.x + ann.width / 2;
        const cy = ann.y + ann.height / 2;
        const rx = Math.max(1, ann.width / 2);
        const ry = Math.max(1, ann.height / 2);
        ctx.beginPath();
        ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
        if (ann.filled) {
          ctx.fillStyle = ann.color;
          ctx.globalAlpha = 0.25;
          ctx.fill();
          ctx.globalAlpha = ann.opacity;
        }
        ctx.strokeStyle = ann.color;
        ctx.lineWidth = ann.strokeWidth;
        ctx.stroke();
        break;
      }
      case 'line': {
        ctx.strokeStyle = ann.color;
        ctx.lineWidth = ann.strokeWidth;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(ann.x1, ann.y1);
        ctx.lineTo(ann.x2, ann.y2);
        ctx.stroke();
        break;
      }
      case 'arrow': {
        drawArrow(ctx, ann);
        break;
      }
      case 'pen':
      case 'highlighter': {
        drawFreehand(ctx, ann);
        break;
      }
      case 'step': {
        drawStep(ctx, ann);
        break;
      }
      case 'text': {
        drawText(ctx, ann);
        break;
      }
    }

    ctx.restore();
  }

  // 4. Selection outline if an annotation is actively selected
  if (selectedId) {
    const sel = annotations.find((a) => a.id === selectedId);
    if (sel) {
      const b = getAnnotationBounds(sel);
      ctx.save();
      ctx.strokeStyle = '#38BDF8';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([5, 4]);
      ctx.strokeRect(b.x - 4, b.y - 4, b.width + 8, b.height + 8);
      ctx.setLineDash([]);
      // 4 subtle corner handles
      ctx.fillStyle = '#FFFFFF';
      const corners = [
        [b.x - 4, b.y - 4],
        [b.x + b.width + 4, b.y - 4],
        [b.x - 4, b.y + b.height + 4],
        [b.x + b.width + 4, b.y + b.height + 4],
      ];
      for (const [cx, cy] of corners) {
        ctx.beginPath();
        ctx.arc(cx, cy, 3.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
      ctx.restore();
    }
  }
}
