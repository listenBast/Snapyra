import type { SnapAuraAPI } from '../shared/api';

declare global {
  interface Window {
    snapaura: SnapAuraAPI;
  }
}

export {};
