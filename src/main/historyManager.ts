import { app, nativeImage } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import type { BarcodeItem, HistoryItem } from '../shared/types';
import { bufferToDataUrl, dataUrlToBuffer, generateId } from './utils';

export class HistoryManager {
  private historyDir: string;
  private indexPath: string;
  private items: HistoryItem[] = [];
  private listeners = new Set<() => void>();

  constructor() {
    this.historyDir = path.join(app.getPath('userData'), 'history');
    this.indexPath = path.join(this.historyDir, 'index.json');
    fs.mkdirSync(this.historyDir, { recursive: true });
    this.load();
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private notify(): void {
    for (const fn of this.listeners) {
      try {
        fn();
      } catch {
        // ignore listener errors
      }
    }
  }

  private load(): void {
    try {
      if (!fs.existsSync(this.indexPath)) {
        this.items = [];
        return;
      }
      const raw = JSON.parse(fs.readFileSync(this.indexPath, 'utf-8')) as HistoryItem[];
      this.items = Array.isArray(raw) ? raw.filter((item) => fs.existsSync(item.filePath)) : [];
    } catch {
      this.items = [];
    }
  }

  private save(): void {
    try {
      fs.mkdirSync(this.historyDir, { recursive: true });
      fs.writeFileSync(this.indexPath, JSON.stringify(this.items, null, 2), 'utf-8');
    } catch (err) {
      console.error('[HistoryManager] Failed to persist index:', err);
    }
  }

  getHistoryDir(): string {
    return this.historyDir;
  }

  list(): HistoryItem[] {
    return [...this.items];
  }

  getById(id: string): HistoryItem | undefined {
    return this.items.find((i) => i.id === id);
  }

  getLatest(): HistoryItem | undefined {
    return this.items[0];
  }

  getImageDataUrl(id: string): string | null {
    const item = this.getById(id);
    if (!item || !fs.existsSync(item.filePath)) return null;
    try {
      const buf = fs.readFileSync(item.filePath);
      return bufferToDataUrl(buf, 'image/png');
    } catch {
      return null;
    }
  }

  add(params: {
    imageDataUrl: string;
    action: HistoryItem['action'];
    sourceApp?: string;
    ocrText?: string;
    barcodes?: BarcodeItem[];
    maxItems?: number;
  }): HistoryItem {
    const id = generateId('cap');
    const buf = dataUrlToBuffer(params.imageDataUrl);
    const filePath = path.join(this.historyDir, `${id}.png`);
    fs.writeFileSync(filePath, buf);

    const img = nativeImage.createFromBuffer(buf);
    const size = img.getSize();
    const thumbWidth = Math.min(380, Math.max(1, size.width));
    const thumb =
      size.width > thumbWidth
        ? img.resize({ width: thumbWidth, quality: 'good' })
        : img;
    const thumbnailDataUrl = bufferToDataUrl(thumb.toJPEG(82), 'image/jpeg');

    const entry: HistoryItem = {
      id,
      createdAt: Date.now(),
      mediaType: 'image',
      width: size.width,
      height: size.height,
      filePath,
      mediaUrl: `snapaura-media://history/${path.basename(filePath)}`,
      thumbnailDataUrl,
      sizeBytes: buf.length,
      action: params.action,
      sourceApp: params.sourceApp,
      ocrText: params.ocrText,
      barcodes: params.barcodes,
    };

    this.items.unshift(entry);
    this.trimToLimit(params.maxItems ?? 120);
    this.save();
    this.notify();
    return entry;
  }

  addRecording(params: {
    id: string;
    filePath: string;
    format: 'mp4' | 'gif';
    width: number;
    height: number;
    durationSec: number;
    sizeBytes: number;
    thumbnailDataUrl: string;
    sourceApp?: string;
    maxItems?: number;
  }): HistoryItem {
    const entry: HistoryItem = {
      id: params.id,
      createdAt: Date.now(),
      mediaType: params.format === 'gif' ? 'gif' : 'video',
      width: params.width,
      height: params.height,
      filePath: params.filePath,
      mediaUrl: `snapaura-media://history/${path.basename(params.filePath)}`,
      thumbnailDataUrl: params.thumbnailDataUrl,
      durationSec: params.durationSec,
      sizeBytes: params.sizeBytes,
      action: 'record',
      sourceApp: params.sourceApp,
    };

    this.items.unshift(entry);
    this.trimToLimit(params.maxItems ?? 120);
    this.save();
    this.notify();
    return entry;
  }

  private trimToLimit(maxItems: number): void {
    const limit = Math.max(10, maxItems);
    while (this.items.length > limit) {
      const removed = this.items.pop();
      if (removed && fs.existsSync(removed.filePath)) {
        fs.unlink(removed.filePath, () => {});
      }
    }
  }

  updateOcr(id: string, ocrText: string, barcodes?: BarcodeItem[]): HistoryItem | null {
    const item = this.items.find((i) => i.id === id);
    if (!item) return null;
    item.ocrText = ocrText;
    if (barcodes) item.barcodes = barcodes;
    this.save();
    this.notify();
    return item;
  }

  delete(id: string): boolean {
    const idx = this.items.findIndex((i) => i.id === id);
    if (idx < 0) return false;
    const [removed] = this.items.splice(idx, 1);
    if (removed && fs.existsSync(removed.filePath)) {
      fs.unlink(removed.filePath, () => {});
    }
    this.save();
    this.notify();
    return true;
  }

  clear(): void {
    for (const item of this.items) {
      if (fs.existsSync(item.filePath)) {
        fs.unlink(item.filePath, () => {});
      }
    }
    this.items = [];
    this.save();
    this.notify();
  }
}
