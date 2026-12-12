export const APP_CACHE_VERSION = '2026-12-06-r2';
export const CACHE_VERSION_KEY = 'acoustic_dsp_cache_version';

export async function purgeBrowserCaches(): Promise<void> {
  try {
    if (typeof window !== 'undefined' && 'caches' in window) {
      const keys = await window.caches.keys();
      await Promise.all(keys.map((k) => window.caches.delete(k)));
    }
    if (typeof navigator !== 'undefined' && navigator.serviceWorker?.getRegistrations) {
      const regs = await navigator.serviceWorker.getRegistrations();
      await Promise.all(regs.map((r) => r.unregister()));
    }
  } catch {
    // ignore cache API restrictions
  }
}

export function ensureLatestCacheVersion(): void {
  try {
    const prevVersion = localStorage.getItem(CACHE_VERSION_KEY);
    if (prevVersion !== APP_CACHE_VERSION) {
      void purgeBrowserCaches();
      localStorage.setItem(CACHE_VERSION_KEY, APP_CACHE_VERSION);
    }
  } catch {
    // ignore storage errors
  }
}

export async function refreshAppWithCachePurge(): Promise<void> {
  try {
    localStorage.setItem(CACHE_VERSION_KEY, APP_CACHE_VERSION);
  } catch {
    // ignore storage errors
  }
  await purgeBrowserCaches();
  const proto = window.location.protocol;
  if (proto === 'http:' || proto === 'https:') {
    const url = new URL(window.location.href);
    url.searchParams.set('v', String(Date.now()));
    window.location.replace(url.toString());
  } else {
    window.location.reload();
  }
}
