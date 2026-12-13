import React, { useRef, useState } from 'react';
import { Activity, Download, RefreshCw, RotateCcw, Upload, Volume2, Square, Music } from 'lucide-react';
import type { AppSettings } from '../types/dsp';
import type { AudioFilePlaybackSnapshot, MonitorSourceType } from '../audio/dspEngine';
import type {
  OfflineExportOptions,
  OfflineExportProgress,
  OfflineExportResult,
} from '../audio/offlineRenderer';
import { refreshAppWithCachePurge } from '../utils/cacheReset';
import {
  AudioPlayerExportPanel,
  type PlaylistRepeatMode,
  type PlaylistTrack,
} from './AudioPlayerExportPanel';

interface SettingsScreenProps {
  settings: AppSettings;
  dspEnabled: boolean;
  shizukuConnected: boolean;
  envRouteLabel: string;
  monitorSource: { type: MonitorSourceType; fileName: string | null };
  playlist: PlaylistTrack[];
  activeTrackIndex: number;
  repeatMode: PlaylistRepeatMode;
  playback: AudioFilePlaybackSnapshot;
  isExporting: boolean;
  exportProgress: OfflineExportProgress | null;
  lastExportSummary: OfflineExportResult | null;
  onUpdateSettings: (patch: Partial<AppSettings>) => void;
  onExportAll: () => void;
  onExportAllJson: () => void;
  onExportCurrentPipelineJson: () => void;
  onImportTxt: (file: File) => void;
  onRestartEngine: () => void;
  onSelectMonitorSource: (source: MonitorSourceType, file?: File) => void;
  onAddPlaylistFiles: (files: FileList | File[]) => void;
  onSelectTrack: (index: number) => void;
  onRemoveTrack: (index: number) => void;
  onClearPlaylist: () => void;
  onTogglePlayPause: () => void;
  onStopPlayback: () => void;
  onPrevTrack: () => void;
  onNextTrack: () => void;
  onSeek: (sec: number) => void;
  onCycleRepeatMode: () => void;
  onExportCurrentTrack: (options: OfflineExportOptions) => void;
  onExportPickedFile: (file: File, options: OfflineExportOptions) => void;
  onExportPlaylistBatch: (options: OfflineExportOptions) => void;
}

export const SettingsScreen: React.FC<SettingsScreenProps> = ({
  settings,
  dspEnabled,
  shizukuConnected,
  envRouteLabel,
  monitorSource,
  playlist,
  activeTrackIndex,
  repeatMode,
  playback,
  isExporting,
  exportProgress,
  lastExportSummary,
  onUpdateSettings,
  onExportAll,
  onExportAllJson,
  onExportCurrentPipelineJson,
  onImportTxt,
  onRestartEngine,
  onSelectMonitorSource,
  onAddPlaylistFiles,
  onSelectTrack,
  onRemoveTrack,
  onClearPlaylist,
  onTogglePlayPause,
  onStopPlayback,
  onPrevTrack,
  onNextTrack,
  onSeek,
  onCycleRepeatMode,
  onExportCurrentTrack,
  onExportPickedFile,
  onExportPlaylistBatch,
}) => {
  const txtInputRef = useRef<HTMLInputElement | null>(null);
  const [restartNotice, setRestartNotice] = useState(false);

  const handleRestart = () => {
    onRestartEngine();
    setRestartNotice(true);
    window.setTimeout(() => setRestartNotice(false), 1400);
  };

  const isEn = settings.language === 'en';

  return (
    <div className="flex flex-col gap-2.5 h-full min-h-0 overflow-y-auto pb-2">
      {/* Language Switch (JA / EN) */}
      <div className="bg-[#16191E] rounded-[6px] p-3.5 flex items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="text-[13px] font-medium text-[#F2F4F7]">
            {isEn ? 'Language' : '表示言語 / Language'}
          </div>
          <div className="text-[12px] text-[#A1A8B3] mt-0.5">
            {isEn ? 'Switch interface language' : 'アプリ内の表示言語を切り替えます'}
          </div>
        </div>
        <div className="flex items-center bg-[#0D0F12] rounded-[4px] p-0.5 shrink-0">
          {(['ja', 'en'] as const).map((code) => {
            const active = (settings.language ?? 'ja') === code;
            return (
              <button
                key={code}
                type="button"
                onClick={() => onUpdateSettings({ language: code })}
                className={`h-7 px-3 rounded-[3px] text-[12px] font-medium whitespace-nowrap shrink-0 transition-colors ${
                  active
                    ? 'bg-[#1C2027] text-[#4FA3C7]'
                    : 'text-[#A1A8B3] hover:text-[#F2F4F7]'
                }`}
              >
                {code === 'ja' ? '日本語' : 'English'}
              </button>
            );
          })}
        </div>
      </div>

      {/* Audio Buffer Size (Global DSP underrun / crackling mitigation) */}
      <div className="bg-[#16191E] rounded-[6px] p-3.5 flex flex-col gap-2.5">
        <div className="min-w-0">
          <div className="text-[13px] font-medium text-[#F2F4F7]">
            {isEn ? 'Audio Buffer Size' : '音声バッファサイズ'}
          </div>
          <div className="text-[12px] text-[#A1A8B3] mt-0.5">
            {isEn
              ? 'Increase if audio crackles or drops out (applies on next capture start)'
              : 'ぷつぷつ途切れる場合に増やしてください（次回のキャプチャ開始時に反映）'}
          </div>
        </div>
        <div className="grid grid-cols-5 gap-1 bg-[#0D0F12] rounded-[4px] p-0.5">
          {([100, 150, 200, 300, 400] as const).map((ms) => {
            const active = (settings.audioBufferMs ?? 150) === ms;
            return (
              <button
                key={ms}
                type="button"
                onClick={() => onUpdateSettings({ audioBufferMs: ms })}
                className={`h-8 px-1 rounded-[3px] text-[11px] font-tnum whitespace-nowrap transition-colors ${
                  active
                    ? 'bg-[#1C2027] text-[#4FA3C7] font-medium'
                    : 'text-[#A1A8B3] hover:text-[#F2F4F7]'
                }`}
              >
                {ms}ms
              </button>
            );
          })}
        </div>
      </div>

      {/* Environment Output & Shizuku Integration Status (Read-Only) */}
      <div className="bg-[#16191E] rounded-[6px] p-3.5 flex items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="text-[13px] font-medium text-[#F2F4F7]">
            {isEn ? 'Shizuku Service Integration' : 'Shizuku サービス連携'}
          </div>
          <div className="text-[12px] text-[#A1A8B3] mt-0.5 truncate">
            {isEn ? `Detected: ${envRouteLabel} (auto-detected)` : `検出環境: ${envRouteLabel}（システム環境から自動判定）`}
          </div>
        </div>
        <div
          className={`h-8 px-3 rounded-[4px] border text-[12px] font-tnum flex items-center whitespace-nowrap shrink-0 ${
            shizukuConnected
              ? 'bg-[#1A313D] border-[#4FA3C7] text-[#4FA3C7]'
              : 'bg-[#2B2316] border-[#C99E52] text-[#C99E52]'
          }`}
        >
          {shizukuConnected ? '連携済' : '未連携'}
        </div>
      </div>

      {/* EQ Long-Press Duration */}
      <div className="bg-[#16191E] rounded-[6px] p-3.5 flex items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="text-[13px] font-medium text-[#F2F4F7]">EQ長押し判定時間</div>
          <div className="text-[12px] text-[#A1A8B3] mt-0.5">
            周波数・ゲイン・Q値・PREの数値入力を開く長押し時間
          </div>
        </div>
        <div className="flex items-center bg-[#0D0F12] rounded-[4px] p-0.5 shrink-0">
          {([250, 400, 600] as const).map((ms) => {
            const active = settings.longPressMs === ms;
            return (
              <button
                key={ms}
                type="button"
                onClick={() => onUpdateSettings({ longPressMs: ms })}
                className={`h-8 px-2.5 rounded-[4px] text-[12px] font-tnum whitespace-nowrap shrink-0 transition-colors ${
                  active ? 'bg-[#1C2027] text-[#4FA3C7]' : 'text-[#A1A8B3] hover:text-[#F2F4F7]'
                }`}
              >
                {ms} ms
              </button>
            );
          })}
        </div>
      </div>

      {/* Foreground Notification & Quick Tile */}
      <div className="bg-[#16191E] rounded-[6px] p-3.5 flex items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="text-[13px] font-medium text-[#F2F4F7]">常駐通知・クイックタイル</div>
          <div className="text-[12px] text-[#A1A8B3] mt-0.5">
            システム通知バーとクイック設定タイルからの常時アクセス
          </div>
        </div>
        <button
          type="button"
          onClick={() =>
            onUpdateSettings({ persistentNotification: !settings.persistentNotification })
          }
          className={`h-8 px-3 rounded-[4px] text-[12px] font-tnum whitespace-nowrap shrink-0 transition-colors ${
            settings.persistentNotification
              ? 'bg-[#1A313D] border border-[#4FA3C7] text-[#F2F4F7]'
              : 'bg-[#1C2027] text-[#636B78]'
          }`}
        >
          {settings.persistentNotification ? '有効' : '無効'}
        </button>
      </div>

      {/* Bulk Text & EffeTune JSON Backup / Restore (.txt / .effetune_preset) */}
      <div className="bg-[#16191E] rounded-[6px] p-3.5 flex flex-col gap-2.5">
        <div>
          <div className="text-[13px] font-medium text-[#F2F4F7]">
            EQ・FX プリセット書き出し / 読み込み (.txt / .effetune_preset)
          </div>
          <div className="text-[12px] text-[#A1A8B3] mt-0.5">
            Equalizer APO テキスト形式および Frieve EffeTune 互換 JSON 形式に対応
          </div>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={onExportAll}
            className="h-9 px-3 rounded-[4px] bg-[#1C2027] hover:bg-[#232730] border border-[#232730] text-[12px] font-medium text-[#F2F4F7] flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
          >
            <Download className="w-3.5 h-3.5" />
            <span>全件 .txt</span>
          </button>
          <button
            type="button"
            onClick={onExportAllJson}
            className="h-9 px-3 rounded-[4px] bg-[#1A313D] border border-[#4FA3C7] text-[12px] font-medium text-[#F2F4F7] flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <Download className="w-3.5 h-3.5" />
            <span>全件 JSON</span>
          </button>
          <button
            type="button"
            onClick={onExportCurrentPipelineJson}
            className="h-9 px-3 rounded-[4px] bg-[#1C2027] hover:bg-[#232730] text-[12px] font-medium text-[#4FA3C7] flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
          >
            <Download className="w-3.5 h-3.5" />
            <span>現在チェーン (.effetune_preset)</span>
          </button>
          <button
            type="button"
            onClick={() => txtInputRef.current?.click()}
            className="h-9 px-3 rounded-[4px] bg-[#1C2027] hover:bg-[#232730] text-[12px] font-medium text-[#F2F4F7] flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
          >
            <Upload className="w-3.5 h-3.5" />
            <span>Import</span>
          </button>
          <input
            ref={txtInputRef}
            type="file"
            accept=".txt,.json,.effetune_preset,text/plain,application/json"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) onImportTxt(file);
              e.target.value = '';
            }}
          />
        </div>
      </div>

      {/* Real-time Audio Test Monitor (Web Audio Engine) */}
      <div className="bg-[#16191E] rounded-[6px] p-3.5 flex flex-col gap-2.5">
        <div className="flex items-center justify-between gap-2">
          <div>
            <div className="text-[13px] font-medium text-[#F2F4F7]">試聴モニター音源</div>
            <div className="text-[12px] text-[#A1A8B3] mt-0.5">
              リアルタイムWeb Audio DSPチェーンの試聴・FFT表示
            </div>
          </div>
          {monitorSource.type !== 'off' && (
            <button
              type="button"
              onClick={() => onSelectMonitorSource('off')}
              className="h-8 px-2.5 rounded-[4px] bg-[#2B2316] border border-[#C99E52] text-[12px] text-[#C99E52] flex items-center gap-1 whitespace-nowrap shrink-0"
            >
              <Square className="w-3 h-3" />
              <span>停止</span>
            </button>
          )}
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={() =>
              onSelectMonitorSource(
                monitorSource.type === 'sine_wave' ? 'off' : 'sine_wave'
              )
            }
            className={`h-9 px-3 rounded-[4px] text-[12px] flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors ${
              monitorSource.type === 'sine_wave'
                ? 'bg-[#1A313D] border border-[#4FA3C7] text-[#F2F4F7]'
                : 'bg-[#1C2027] text-[#A1A8B3] hover:text-[#F2F4F7]'
            }`}
          >
            <Activity className="w-3.5 h-3.5" />
            <span>サイン波 (1kHz)</span>
          </button>

          <button
            type="button"
            onClick={() =>
              onSelectMonitorSource(
                monitorSource.type === 'pink_noise' ? 'off' : 'pink_noise'
              )
            }
            className={`h-9 px-3 rounded-[4px] text-[12px] flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors ${
              monitorSource.type === 'pink_noise'
                ? 'bg-[#1A313D] border border-[#4FA3C7] text-[#F2F4F7]'
                : 'bg-[#1C2027] text-[#A1A8B3] hover:text-[#F2F4F7]'
            }`}
          >
            <Volume2 className="w-3.5 h-3.5" />
            <span>ピンクノイズ</span>
          </button>

          <button
            type="button"
            onClick={() =>
              onSelectMonitorSource(
                monitorSource.type === 'warm_chord' ? 'off' : 'warm_chord'
              )
            }
            className={`h-9 px-3 rounded-[4px] text-[12px] flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors ${
              monitorSource.type === 'warm_chord'
                ? 'bg-[#1A313D] border border-[#4FA3C7] text-[#F2F4F7]'
                : 'bg-[#1C2027] text-[#A1A8B3] hover:text-[#F2F4F7]'
            }`}
          >
            <Music className="w-3.5 h-3.5" />
            <span>シンセコード</span>
          </button>
        </div>
      </div>

      {/* Enhanced Audio File Player, Playlist & Offline WAV/FLAC Export */}
      <AudioPlayerExportPanel
        dspEnabled={dspEnabled}
        playlist={playlist}
        activeTrackIndex={activeTrackIndex}
        repeatMode={repeatMode}
        playback={playback}
        isExporting={isExporting}
        exportProgress={exportProgress}
        lastExportSummary={lastExportSummary}
        onAddFiles={onAddPlaylistFiles}
        onSelectTrack={onSelectTrack}
        onRemoveTrack={onRemoveTrack}
        onClearPlaylist={onClearPlaylist}
        onTogglePlayPause={onTogglePlayPause}
        onStopPlayback={onStopPlayback}
        onPrevTrack={onPrevTrack}
        onNextTrack={onNextTrack}
        onSeek={onSeek}
        onCycleRepeatMode={onCycleRepeatMode}
        onExportCurrentTrack={onExportCurrentTrack}
        onExportPickedFile={onExportPickedFile}
        onExportPlaylistBatch={onExportPlaylistBatch}
      />

      {/* Audio Engine Restart */}
      <div className="bg-[#16191E] rounded-[6px] p-3.5 flex items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="text-[13px] font-medium text-[#F2F4F7]">オーディオエンジン再起動</div>
          <div className="text-[12px] text-[#A1A8B3] mt-0.5">
            現在のEQ/FXチェーン構成を保持したままDSPノードを再初期化
          </div>
        </div>
        <button
          type="button"
          onClick={handleRestart}
          className={`h-9 px-3.5 rounded-[4px] text-[12px] font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors ${
            restartNotice
              ? 'bg-[#1A313D] border border-[#4FA3C7] text-[#4FA3C7]'
              : 'bg-[#1C2027] hover:bg-[#232730] text-[#F2F4F7]'
          }`}
        >
          <RotateCcw className="w-3.5 h-3.5" />
          <span>{restartNotice ? '再初期化完了' : 'リセット'}</span>
        </button>
      </div>

      {/* App Cache Refresh */}
      <div className="bg-[#16191E] rounded-[6px] p-3.5 flex items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="text-[13px] font-medium text-[#F2F4F7]">アプリキャッシュ更新</div>
          <div className="text-[12px] text-[#A1A8B3] mt-0.5">
            ブラウザのキャッシュを破棄して最新ビルドを再読み込み（保存済プリセットは保持）
          </div>
        </div>
        <button
          type="button"
          onClick={() => void refreshAppWithCachePurge()}
          className="h-9 px-3.5 rounded-[4px] bg-[#1C2027] hover:bg-[#232730] text-[12px] font-medium text-[#4FA3C7] flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          <span>キャッシュ更新</span>
        </button>
      </div>
    </div>
  );
};
