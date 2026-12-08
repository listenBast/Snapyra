import { globalShortcut } from 'electron';
import type { ShortcutConfig, ShortcutStatus } from '../shared/types';

export interface ShortcutHandlers {
  onCapture: () => void;
  onRecord: () => void;
  onPin: () => void;
  onQuickOcr: () => void;
  onToggleAllPins: () => void;
  onOpenDashboard: () => void;
}

export class ShortcutManager {
  private statuses: ShortcutStatus[] = [];

  registerAll(config: ShortcutConfig, handlers: ShortcutHandlers): ShortcutStatus[] {
    globalShortcut.unregisterAll();
    const results: ShortcutStatus[] = [];
    const seen = new Set<string>();

    const entries: Array<[keyof ShortcutConfig, string, () => void]> = [
      ['capture', config.capture, handlers.onCapture],
      ['captureAlt', config.captureAlt, handlers.onCapture],
      ['record', config.record, handlers.onRecord],
      ['pin', config.pin, handlers.onPin],
      ['pinAlt', config.pinAlt, handlers.onPin],
      ['quickOcr', config.quickOcr, handlers.onQuickOcr],
      ['toggleAllPins', config.toggleAllPins, handlers.onToggleAllPins],
      ['openDashboard', config.openDashboard, handlers.onOpenDashboard],
    ];

    for (const [key, accel, handler] of entries) {
      const normalized = accel?.trim();
      if (!normalized) {
        results.push({ key, accelerator: '', registered: false });
        continue;
      }
      if (seen.has(normalized.toLowerCase())) {
        results.push({ key, accelerator: normalized, registered: true });
        continue;
      }
      seen.add(normalized.toLowerCase());
      let ok = false;
      try {
        ok = globalShortcut.register(normalized, handler);
      } catch {
        ok = false;
      }
      results.push({ key, accelerator: normalized, registered: ok });
    }

    this.statuses = results;
    return results;
  }

  getStatuses(): ShortcutStatus[] {
    return [...this.statuses];
  }

  unregisterAll(): void {
    globalShortcut.unregisterAll();
  }
}
