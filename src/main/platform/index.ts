import { MacOSAdapter } from './macos';
import { WindowsAdapter } from './windows';
import type { PlatformAdapter } from './types';

let cachedAdapter: PlatformAdapter | null = null;

export function getPlatformAdapter(): PlatformAdapter {
  if (!cachedAdapter) {
    if (process.platform === 'darwin') {
      cachedAdapter = new MacOSAdapter();
    } else if (process.platform === 'win32') {
      cachedAdapter = new WindowsAdapter('win32');
    } else {
      cachedAdapter = new WindowsAdapter('linux');
    }
  }
  return cachedAdapter;
}

export type { PlatformAdapter } from './types';
