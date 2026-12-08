import { clipboard, nativeImage } from 'electron';
import crypto from 'node:crypto';
import path from 'node:path';

export function getRendererUrl(hashPath: string): string {
  const cleanHash = hashPath.startsWith('/') ? hashPath : `/${hashPath}`;
  if (process.env.VITE_DEV_SERVER_URL) {
    return `${process.env.VITE_DEV_SERVER_URL}#${cleanHash}`;
  }
  const indexPath = path.join(__dirname, '../dist/index.html');
  return `file://${indexPath}#${cleanHash}`;
}

export function getPreloadPath(): string {
  return path.join(__dirname, 'preload.cjs');
}

export function generateId(prefix = 'id'): string {
  return `${prefix}_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
}

export function dataUrlToBuffer(dataUrl: string): Buffer {
  const commaIdx = dataUrl.indexOf(',');
  const base64 = commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl;
  return Buffer.from(base64, 'base64');
}

export function bufferToDataUrl(buf: Buffer, mime = 'image/png'): string {
  return `data:${mime};base64,${buf.toString('base64')}`;
}

export function copyImageDataUrlToClipboard(
  dataUrl: string,
  scaleFactor = 1,
  retinaExport = true
): { width: number; height: number } {
  const buf = dataUrlToBuffer(dataUrl);
  let img = nativeImage.createFromBuffer(buf);
  const size = img.getSize();
  if (!retinaExport && scaleFactor > 1 && size.width > 1 && size.height > 1) {
    img = img.resize({
      width: Math.max(1, Math.round(size.width / scaleFactor)),
      height: Math.max(1, Math.round(size.height / scaleFactor)),
      quality: 'best',
    });
  }
  clipboard.writeImage(img);
  return img.getSize();
}

export function formatTimestampFilename(ext: 'png' | 'jpg' | 'webp' = 'png'): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(
    d.getHours()
  )}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
  return `SnapAura_${stamp}.${ext}`;
}
