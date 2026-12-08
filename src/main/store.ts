import { app } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_SETTINGS } from '../shared/defaults';
import type { AppSettings } from '../shared/types';

export class SettingsStore {
  private settingsPath: string;
  private settings: AppSettings;

  constructor() {
    this.settingsPath = path.join(app.getPath('userData'), 'settings.json');
    this.settings = this.load();
  }

  private getDefaultAutoSaveDir(): string {
    return path.join(app.getPath('pictures'), 'SnapAura');
  }

  private load(): AppSettings {
    const defaults: AppSettings = {
      ...DEFAULT_SETTINGS,
      autoSaveDir: this.getDefaultAutoSaveDir(),
      shortcuts: { ...DEFAULT_SETTINGS.shortcuts },
    };

    try {
      if (!fs.existsSync(this.settingsPath)) {
        return defaults;
      }
      const raw = JSON.parse(fs.readFileSync(this.settingsPath, 'utf-8')) as Partial<AppSettings>;
      return {
        ...defaults,
        ...raw,
        autoSaveDir: raw.autoSaveDir || defaults.autoSaveDir,
        shortcuts: {
          ...defaults.shortcuts,
          ...(raw.shortcuts ?? {}),
        },
      };
    } catch {
      return defaults;
    }
  }

  get(): AppSettings {
    return {
      ...this.settings,
      shortcuts: { ...this.settings.shortcuts },
    };
  }

  update(patch: Partial<AppSettings>): AppSettings {
    this.settings = {
      ...this.settings,
      ...patch,
      shortcuts: {
        ...this.settings.shortcuts,
        ...(patch.shortcuts ?? {}),
      },
    };
    this.save();
    return this.get();
  }

  private save(): void {
    try {
      fs.mkdirSync(path.dirname(this.settingsPath), { recursive: true });
      fs.writeFileSync(this.settingsPath, JSON.stringify(this.settings, null, 2), 'utf-8');
    } catch (err) {
      console.error('[SettingsStore] Failed to save settings:', err);
    }
  }
}
