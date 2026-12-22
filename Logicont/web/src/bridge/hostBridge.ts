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

export interface HostHttpPostPayload {
  url: string;
  headers?: Record<string, string>;
  body: string;
}

export interface HostHttpPostResponse {
  ok: boolean;
  status: number;
  body: string;
  error?: string;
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
  gr?: Record<string, number>;
  tube?: Record<string, [number, number, number]>;
}

export interface AcousticDspHostBridge {
  getEnvironmentInfo?: () => HostEnvironmentInfo | null;
  getAnalyzerSnapshot?: () => NativeAnalyzerSnapshot | null;
  onDspStateChanged?: (snapshot: DspParamsSnapshot) => void;
  onSettingsChanged?: (settings: AppSettings) => void;
  loadIrPcm?: (moduleId: string, sampleRateHz: number, leftBase64: string, rightBase64: string) => boolean;
  loadCtcMatrixPcm?: (
    moduleId: string,
    sampleRateHz: number,
    llBase64: string,
    lrBase64: string,
    rlBase64: string,
    rrBase64: string
  ) => boolean;
  saveBinaryFile?: (payload: HostBinaryFilePayload) => Promise<boolean> | boolean;
  saveTextFile?: (payload: HostTextFilePayload) => Promise<boolean> | boolean;
  httpPostJson?: (payload: HostHttpPostPayload) => Promise<HostHttpPostResponse> | HostHttpPostResponse;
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

function float32ToBase64(data: Float32Array): string {
  const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 16384) {
    const sub = bytes.subarray(i, Math.min(bytes.length, i + 16384));
    bin += String.fromCharCode.apply(null, Array.from(sub));
  }
  return btoa(bin);
}

export function tryHostLoadIrPcm(
  moduleId: string,
  sampleRateHz: number,
  left: Float32Array,
  right: Float32Array,
): boolean {
  const bridge = getHostBridge();
  if (typeof bridge?.loadIrPcm !== 'function') return false;
  try {
    const maxSamples = 48000 * 3;
    const lSlice = left.length > maxSamples ? left.subarray(0, maxSamples) : left;
    const rSlice = right.length > maxSamples ? right.subarray(0, maxSamples) : right;
    return Boolean(bridge.loadIrPcm(moduleId, sampleRateHz, float32ToBase64(lSlice), float32ToBase64(rSlice)));
  } catch {
    return false;
  }
}

export function tryHostLoadCtcMatrixPcm(
  moduleId: string,
  sampleRateHz: number,
  ll: Float32Array,
  lr: Float32Array,
  rl: Float32Array,
  rr: Float32Array,
): boolean {
  const bridge = getHostBridge();
  if (typeof bridge?.loadCtcMatrixPcm !== 'function') return false;
  try {
    const maxTaps = 4096;
    const trim = (a: Float32Array) => (a.length > maxTaps ? a.subarray(0, maxTaps) : a);
    return Boolean(
      bridge.loadCtcMatrixPcm(
        moduleId,
        sampleRateHz,
        float32ToBase64(trim(ll)),
        float32ToBase64(trim(lr)),
        float32ToBase64(trim(rl)),
        float32ToBase64(trim(rr)),
      ),
    );
  } catch {
    return false;
  }
}

/**
 * Performs a JSON POST request via the native Android WebView bridge when available
 * (bypassing WebView CORS restrictions), or falls back to fetch() in browser mode.
 */
export async function hostHttpPostJson(payload: HostHttpPostPayload): Promise<HostHttpPostResponse> {
  const bridge = getHostBridge();
  if (typeof bridge?.httpPostJson === 'function') {
    try {
      const res = await Promise.resolve(bridge.httpPostJson(payload));
      if (res && typeof res === 'object') {
        return {
          ok: Boolean(res.ok),
          status: Number(res.status || 0),
          body: typeof res.body === 'string' ? res.body : '',
          error: typeof res.error === 'string' ? res.error : undefined,
        };
      }
      return { ok: false, status: 0, body: '', error: 'Invalid bridge response' };
    } catch (e) {
      return { ok: false, status: 0, body: '', error: e instanceof Error ? e.message : String(e) };
    }
  }

  try {
    const resp = await fetch(payload.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(payload.headers ?? {}),
      },
      body: payload.body,
    });
    const text = await resp.text();
    return {
      ok: resp.ok,
      status: resp.status,
      body: text,
      error: resp.ok ? undefined : `HTTP ${resp.status}`,
    };
  } catch (e) {
    return { ok: false, status: 0, body: '', error: e instanceof Error ? e.message : String(e) };
  }
}
