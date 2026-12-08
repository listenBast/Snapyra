import type { Display } from 'electron';
import type { DetectedWindow, OcrResult } from '../../shared/types';

export interface DisplayCaptureResult {
  dataUrl: string;
  width: number;
  height: number;
}

export interface PlatformAdapter {
  readonly platformName: 'darwin' | 'win32' | 'linux';
  isNativeHelperReady(): boolean;
  getNativeHelperPath(): string | null;
  getScreenRecordingPermission(): Promise<boolean>;
  requestScreenRecordingPermission(): Promise<boolean>;
  openPrivacySettings(): void;
  captureDisplay(display: Display, allDisplaysCount: number): Promise<DisplayCaptureResult>;
  listWindows(excludePid?: number): Promise<DetectedWindow[]>;
  recognizeText(pngBuffer: Buffer): Promise<OcrResult>;
  copyFileToClipboard(filePath: string): Promise<boolean>;
  generateVideoThumbnail(videoPath: string, outJpgPath: string, maxWidth?: number): Promise<boolean>;
  convertVideoToGif(
    videoPath: string,
    outGifPath: string,
    fps?: number,
    maxWidth?: number
  ): Promise<{ filePath: string; sizeBytes: number; frames: number }>;
  playShutterSound(): void;
}
