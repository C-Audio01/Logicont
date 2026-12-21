import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import './index.css';
import {
  CACHE_VERSION_KEY,
  ensureLatestCacheVersion,
  purgeBrowserCaches,
} from './utils/cacheReset.ts';

ensureLatestCacheVersion();

interface ErrorBoundaryState {
  error: Error | null;
}

class AppErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  public state: ErrorBoundaryState = { error: null };

  public static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  private handleResetStorage = () => {
    try {
      localStorage.removeItem('acoustic_dsp_console_v1');
      localStorage.removeItem(CACHE_VERSION_KEY);
    } catch {
      // ignore storage errors
    }
    void purgeBrowserCaches().finally(() => {
      window.location.reload();
    });
  };

  public render() {
    if (this.state.error) {
      return (
        <div className="min-h-screen w-full bg-[#111317] text-[#F2F4F7] flex items-center justify-center p-4">
          <div className="w-full max-w-[420px] bg-[#16191E] border border-[#232730] rounded-[6px] p-4 flex flex-col gap-3">
            <div className="text-[13px] font-medium text-[#C99E52]">
              Failed to initialize application
            </div>
            <div className="bg-[#0D0F12] rounded-[4px] p-2.5 text-[12px] font-tnum text-[#A1A8B3] break-words">
              {this.state.error.message || 'Unknown error'}
            </div>
            <button
              type="button"
              onClick={this.handleResetStorage}
              className="h-9 px-3.5 rounded-[4px] bg-[#1A313D] border border-[#4FA3C7] text-[12px] font-medium text-[#F2F4F7] self-end whitespace-nowrap"
            >
              Reset settings and reload
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

const rootContainer = document.getElementById('root');
if (rootContainer) {
  createRoot(rootContainer).render(
    <AppErrorBoundary>
      <App />
    </AppErrorBoundary>
  );
}
