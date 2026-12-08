import type { SnapAuraAPI } from '../preload/index';

declare global {
  interface Window {
    snapaura: SnapAuraAPI;
  }
}

export {};
