import type { SnapyraAPI } from '../shared/api';

declare global {
  interface Window {
    snapyra: SnapyraAPI;
  }
}

export {};
