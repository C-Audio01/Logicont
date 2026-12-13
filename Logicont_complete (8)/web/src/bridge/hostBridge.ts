import type { DspParamsSnapshot } from '../audio/dspEngine';
import type { AppSettings } from '../types/dsp';

/**
 * Minimal, optional host-bridge contract for future Android WebView / Capacitor wrapping.
 *
 * When running as a standalone Web app, no host object is injected and all helpers
 * gracefully fall back to standard browser APIs with zero side effects.
 */
export interface HostEnvironmentInfo {
  platform?: 'web' | 'android_webview' | 'capacitor' | string;
  routeLabel?: string;
  sampleRateHz?: number;
  hostConnected?: boolean;
}

export interface HostBinaryFilePayload {
  filename: string;
  mimeType: string;
  bytes: Uint8Array;
}

export interface HostTextFilePayload {
  filename: string;
  mimeType: string;
  text: string;
}

export interface NativeAnalyzerSnapshot {
  sr: number;
  l: number[];
  r: number[];
  post: number[];
  pre: number[];
}

export interface AcousticDspHostBridge {
  getEnvironmentInfo?: () => HostEnvironmentInfo | null;
  getAnalyzerSnapshot?: () => NativeAnalyzerSnapshot | null;
  onDspStateChanged?: (snapshot: DspParamsSnapshot) => void;
  onSettingsChanged?: (settings: AppSettings) => void;
  saveBinaryFile?: (payload: HostBinaryFilePayload) => Promise<boolean> | boolean;
  saveTextFile?: (payload: HostTextFilePayload) => Promise<boolean> | boolean;
}

declare global {
  interface Window {
    AcousticDspHost?: AcousticDspHostBridge;
    /** Optional legacy/native read-only status probe if injected by an Android WebView wrapper */
    AndroidDsp?: {
      isShizukuConnected?: () => boolean;
    };
  }
}

export function getHostBridge(): AcousticDspHostBridge | null {
  if (typeof window === 'undefined') return null;
  return window.AcousticDspHost ?? null;
}

export function readHostEnvironmentInfo(): HostEnvironmentInfo {
  if (typeof window === 'undefined') {
    return { platform: 'web', hostConnected: false };
  }

  const bridge = getHostBridge();
  if (typeof bridge?.getEnvironmentInfo === 'function') {
    try {
      const info = bridge.getEnvironmentInfo();
      if (info && typeof info === 'object') {
        return {
          platform: info.platform ?? 'android_webview',
          routeLabel: info.routeLabel,
          sampleRateHz: info.sampleRateHz,
          hostConnected: Boolean(info.hostConnected),
        };
      }
    } catch {
      // Ignore host errors and fall back safely to Web defaults
    }
  }

  let legacyConnected = false;
  if (typeof window.AndroidDsp?.isShizukuConnected === 'function') {
    try {
      legacyConnected = Boolean(window.AndroidDsp.isShizukuConnected());
    } catch {
      legacyConnected = false;
    }
  }

  return {
    platform: 'web',
    hostConnected: legacyConnected,
  };
}

export function notifyHostDspState(snapshot: DspParamsSnapshot): void {
  const bridge = getHostBridge();
  if (typeof bridge?.onDspStateChanged !== 'function') return;
  try {
    bridge.onDspStateChanged(snapshot);
  } catch {
    // Non-blocking passive hook
  }
}

export function notifyHostSettings(settings: AppSettings): void {
  const bridge = getHostBridge();
  if (typeof bridge?.onSettingsChanged !== 'function') return;
  try {
    bridge.onSettingsChanged(settings);
  } catch {
    // Non-blocking passive hook
  }
}

/**
 * Attempts to delegate binary file saving (e.g., exported WAV/FLAC) to an optional
 * native host bridge. Returns true if the host handled the save, or false to fall back
 * to standard browser Blob download.
 */
export function tryHostSaveBinaryFile(payload: HostBinaryFilePayload): boolean {
  const bridge = getHostBridge();
  if (typeof bridge?.saveBinaryFile !== 'function') return false;
  try {
    const res = bridge.saveBinaryFile(payload);
    if (typeof res === 'boolean') return res;
    void Promise.resolve(res).catch(() => {});
    return true;
  } catch {
    return false;
  }
}

/**
 * Attempts to delegate text/JSON preset saving to an optional native host bridge.
 * Returns true if the host handled the save, or false to fall back to browser download.
 */
export function tryHostSaveTextFile(payload: HostTextFilePayload): boolean {
  const bridge = getHostBridge();
  if (typeof bridge?.saveTextFile !== 'function') return false;
  try {
    const res = bridge.saveTextFile(payload);
    if (typeof res === 'boolean') return res;
    void Promise.resolve(res).catch(() => {});
    return true;
  } catch {
    return false;
  }
}

export function getNativeAnalyzerSnapshot(): NativeAnalyzerSnapshot | null {
  const bridge = getHostBridge();
  if (typeof bridge?.getAnalyzerSnapshot !== 'function') return null;
  try {
    const snap = bridge.getAnalyzerSnapshot();
    if (!snap || typeof snap !== 'object' || !Array.isArray(snap.l) || !Array.isArray(snap.r)) {
      return null;
    }
    return snap;
  } catch {
    return null;
  }
}
