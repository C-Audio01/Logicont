import React, { useRef, useState } from 'react';
import {
  Download,
  FileAudio,
  ListMusic,
  Pause,
  Play,
  Repeat,
  Repeat1,
  SkipBack,
  SkipForward,
  Square,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { AudioFilePlaybackSnapshot } from '../audio/dspEngine';
import type {
  OfflineExportFormat,
  OfflineExportOptions,
  OfflineExportProgress,
  OfflineExportResult,
  OfflineSampleRateOption,
} from '../audio/offlineRenderer';

export type PlaylistRepeatMode = 'all' | 'one' | 'off';

export interface PlaylistTrack {
  id: string;
  file: File;
  name: string;
  durationSec: number | null;
  nativeSampleRate: number | null;
  channels: number | null;
}

export function formatTimecode(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '0:00';
  const total = Math.floor(sec);
  const mins = Math.floor(total / 60);
  const rem = total % 60;
  return `${mins}:${String(rem).padStart(2, '0')}`;
}

interface AudioPlayerExportPanelProps {
  dspEnabled: boolean;
  playlist: PlaylistTrack[];
  activeTrackIndex: number;
  repeatMode: PlaylistRepeatMode;
  playback: AudioFilePlaybackSnapshot;
  isExporting: boolean;
  exportProgress: OfflineExportProgress | null;
  lastExportSummary: OfflineExportResult | null;
  onAddFiles: (files: FileList | File[]) => void;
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

const FORMAT_OPTIONS: { id: OfflineExportFormat; label: string }[] = [
  { id: 'wav16', label: 'WAV 16bit' },
  { id: 'wav24', label: 'WAV 24bit' },
  { id: 'wav32f', label: 'WAV 32f' },
  { id: 'flac16', label: 'FLAC 16bit' },
  { id: 'flac24', label: 'FLAC 24bit' },
];

const SAMPLE_RATE_OPTIONS: { id: OfflineSampleRateOption; label: string }[] = [
  { id: 'source', label: '原音維持' },
  { id: 44100, label: '44.1 kHz' },
  { id: 48000, label: '48 kHz' },
  { id: 88200, label: '88.2 kHz' },
  { id: 96000, label: '96 kHz' },
];

const TAIL_OPTIONS: { sec: number; label: string }[] = [
  { sec: 0, label: '0 s' },
  { sec: 1.5, label: '1.5 s' },
  { sec: 3.0, label: '3.0 s' },
];

export const AudioPlayerExportPanel: React.FC<AudioPlayerExportPanelProps> = ({
  dspEnabled,
  playlist,
  activeTrackIndex,
  repeatMode,
  playback,
  isExporting,
  exportProgress,
  lastExportSummary,
  onAddFiles,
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
  const playlistFileInputRef = useRef<HTMLInputElement | null>(null);
  const directExportFileInputRef = useRef<HTMLInputElement | null>(null);

  const [format, setFormat] = useState<OfflineExportFormat>('flac24');
  const [sampleRate, setSampleRate] = useState<OfflineSampleRateOption>('source');
  const [tailSeconds, setTailSeconds] = useState<number>(1.5);
  const [scrubSec, setScrubSec] = useState<number | null>(null);

  const activeTrack =
    activeTrackIndex >= 0 && activeTrackIndex < playlist.length
      ? playlist[activeTrackIndex]
      : null;

  const duration = playback.durationSec || activeTrack?.durationSec || 0;
  const displayPos = scrubSec !== null ? scrubSec : playback.currentTimeSec;
  const progressPct = duration > 0 ? Math.min(100, Math.max(0, (displayPos / duration) * 100)) : 0;

  const exportOptions: OfflineExportOptions = {
    format,
    sampleRate,
    tailSeconds,
  };

  const repeatLabel =
    repeatMode === 'all' ? '全曲リピート' : repeatMode === 'one' ? '1曲リピート' : 'リピートOFF';

  return (
    <div className="flex flex-col gap-2.5">
      {/* Card 1: Audio File Player & Playlist */}
      <div className="bg-[#16191E] rounded-[6px] p-3.5 flex flex-col gap-3">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="text-[13px] font-medium text-[#F2F4F7] flex items-center gap-1.5">
              <ListMusic className="w-3.5 h-3.5 text-[#4FA3C7] shrink-0" />
              <span>ファイル再生プレイヤー & プレイリスト</span>
            </div>
            <div className="text-[12px] text-[#A1A8B3] mt-0.5">
              複数音声ファイルの連続再生・一時停止・シーク・リピート制御
            </div>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => playlistFileInputRef.current?.click()}
              className="h-8 px-2.5 rounded-[4px] bg-[#1A313D] border border-[#4FA3C7] text-[12px] font-medium text-[#F2F4F7] flex items-center gap-1 whitespace-nowrap"
            >
              <Upload className="w-3.5 h-3.5" />
              <span>曲を追加</span>
            </button>
            {playlist.length > 0 && (
              <button
                type="button"
                onClick={onClearPlaylist}
                title="プレイリストを空にする"
                className="h-8 px-2 rounded-[4px] bg-[#1C2027] hover:bg-[#232730] text-[#A1A8B3] hover:text-[#F2F4F7] flex items-center justify-center transition-colors"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            )}
            <input
              ref={playlistFileInputRef}
              type="file"
              accept="audio/*"
              multiple
              className="hidden"
              onChange={(e) => {
                if (e.target.files && e.target.files.length > 0) {
                  onAddFiles(e.target.files);
                }
                e.target.value = '';
              }}
            />
          </div>
        </div>

        {/* Active Track + Seek Bar + Transport */}
        <div className="p-2.5 bg-[#0D0F12] rounded-[4px] border border-[#232730] flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0 flex-1">
              <div className="text-[12px] font-medium text-[#F2F4F7] truncate">
                {activeTrack ? activeTrack.name : '音声ファイル未選択（「曲を追加」から読込）'}
              </div>
              <div className="text-[10px] font-tnum text-[#636B78] mt-0.5">
                {activeTrack
                  ? [
                      activeTrack.nativeSampleRate
                        ? `原音 ${(activeTrack.nativeSampleRate / 1000).toFixed(1)} kHz`
                        : playback.sampleRate
                        ? `${(playback.sampleRate / 1000).toFixed(1)} kHz`
                        : null,
                      activeTrack.channels ? `${activeTrack.channels}ch` : null,
                      `${activeTrackIndex + 1} / ${playlist.length}`,
                    ]
                      .filter(Boolean)
                      .join(' · ')
                  : 'WAV / FLAC / MP3 / Ogg / M4A 等に対応'}
              </div>
            </div>
            <span className="text-[11px] font-tnum text-[#4FA3C7] whitespace-nowrap shrink-0">
              {formatTimecode(displayPos)} / {formatTimecode(duration)}
            </span>
          </div>

          {/* Seek Slider */}
          <div className="relative h-5 flex items-center">
            <div className="w-full h-1.5 bg-[#1C2027] rounded-[2px] overflow-hidden">
              <div
                className="h-full bg-[#4FA3C7] transition-[width] duration-75"
                style={{ width: `${progressPct}%` }}
              />
            </div>
            <input
              type="range"
              aria-label="再生位置シーク"
              min={0}
              max={duration > 0 ? duration : 1}
              step={0.05}
              value={duration > 0 ? Math.min(duration, displayPos) : 0}
              disabled={!playback.hasFile || duration <= 0}
              onChange={(e) => {
                const nextSec = parseFloat(e.target.value);
                setScrubSec(nextSec);
              }}
              onPointerUp={(e) => {
                if (scrubSec !== null) {
                  onSeek(scrubSec);
                  setScrubSec(null);
                } else {
                  onSeek(parseFloat((e.target as HTMLInputElement).value));
                }
              }}
              onKeyUp={(e) => {
                if (scrubSec !== null) {
                  onSeek(scrubSec);
                  setScrubSec(null);
                } else {
                  onSeek(parseFloat((e.target as HTMLInputElement).value));
                }
              }}
              className="dsp-slider absolute inset-0 w-full bg-transparent"
            />
          </div>

          {/* Transport Buttons */}
          <div className="flex items-center justify-between gap-2 pt-0.5">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={playlist.length === 0}
                onClick={onPrevTrack}
                title="前の曲"
                className="w-8 h-8 rounded-[4px] bg-[#16191E] hover:bg-[#1C2027] disabled:opacity-40 text-[#F2F4F7] flex items-center justify-center transition-colors"
              >
                <SkipBack className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                disabled={playlist.length === 0}
                onClick={onTogglePlayPause}
                title={playback.isPlaying ? '一時停止' : '再生'}
                className="h-8 px-3 rounded-[4px] bg-[#1A313D] border border-[#4FA3C7] disabled:opacity-40 text-[12px] font-medium text-[#F2F4F7] flex items-center gap-1.5 whitespace-nowrap"
              >
                {playback.isPlaying ? (
                  <>
                    <Pause className="w-3.5 h-3.5" />
                    <span>一時停止</span>
                  </>
                ) : (
                  <>
                    <Play className="w-3.5 h-3.5" />
                    <span>再生</span>
                  </>
                )}
              </button>
              <button
                type="button"
                disabled={playlist.length === 0}
                onClick={onNextTrack}
                title="次の曲"
                className="w-8 h-8 rounded-[4px] bg-[#16191E] hover:bg-[#1C2027] disabled:opacity-40 text-[#F2F4F7] flex items-center justify-center transition-colors"
              >
                <SkipForward className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                disabled={!playback.hasFile}
                onClick={onStopPlayback}
                title="停止"
                className="w-8 h-8 rounded-[4px] bg-[#16191E] hover:bg-[#1C2027] disabled:opacity-40 text-[#C99E52] flex items-center justify-center transition-colors"
              >
                <Square className="w-3 h-3" />
              </button>
            </div>

            <button
              type="button"
              onClick={onCycleRepeatMode}
              title="リピートモード切替"
              className={`h-8 px-2.5 rounded-[4px] border text-[11px] font-tnum flex items-center gap-1 whitespace-nowrap shrink-0 transition-colors ${
                repeatMode === 'off'
                  ? 'bg-[#16191E] border-[#232730] text-[#636B78]'
                  : 'bg-[#1A313D] border-[#4FA3C7] text-[#F2F4F7]'
              }`}
            >
              {repeatMode === 'one' ? (
                <Repeat1 className="w-3.5 h-3.5 text-[#4FA3C7]" />
              ) : (
                <Repeat className="w-3.5 h-3.5" />
              )}
              <span>{repeatLabel}</span>
            </button>
          </div>
        </div>

        {/* Playlist Track List */}
        {playlist.length > 0 && (
          <div className="max-h-40 overflow-y-auto flex flex-col gap-1 pr-0.5">
            {playlist.map((track, idx) => {
              const isActive = idx === activeTrackIndex;
              return (
                <div
                  key={track.id}
                  className={`px-2 py-1.5 rounded-[4px] border flex items-center justify-between gap-2 transition-colors ${
                    isActive
                      ? 'bg-[#1A313D] border-[#4FA3C7]'
                      : 'bg-[#0D0F12] border-[#232730] hover:bg-[#1C2027]'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => onSelectTrack(idx)}
                    className="flex items-center gap-2 min-w-0 flex-1 text-left"
                  >
                    <span className="text-[10px] font-tnum text-[#636B78] w-4 shrink-0">
                      {String(idx + 1).padStart(2, '0')}
                    </span>
                    <FileAudio
                      className={`w-3.5 h-3.5 shrink-0 ${
                        isActive ? 'text-[#4FA3C7]' : 'text-[#636B78]'
                      }`}
                    />
                    <span
                      className={`text-[12px] truncate ${
                        isActive ? 'text-[#F2F4F7] font-medium' : 'text-[#A1A8B3]'
                      }`}
                    >
                      {track.name}
                    </span>
                  </button>
                  <div className="flex items-center gap-2 shrink-0">
                    {track.nativeSampleRate && (
                      <span className="text-[10px] font-tnum text-[#636B78] hidden sm:inline">
                        {(track.nativeSampleRate / 1000).toFixed(1)}k
                      </span>
                    )}
                    <span className="text-[10px] font-tnum text-[#A1A8B3]">
                      {track.durationSec !== null ? formatTimecode(track.durationSec) : '--:--'}
                    </span>
                    <button
                      type="button"
                      aria-label={`${track.name} を削除`}
                      onClick={() => onRemoveTrack(idx)}
                      className="w-6 h-6 rounded-[3px] flex items-center justify-center text-[#636B78] hover:text-[#F2F4F7] hover:bg-[#16191E]"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Card 2: Offline Audio File Export (WAV / FLAC) */}
      <div className="bg-[#16191E] rounded-[6px] p-3.5 flex flex-col gap-3">
        <div className="flex items-center justify-between gap-2">
          <div>
            <div className="text-[13px] font-medium text-[#F2F4F7] flex items-center gap-1.5">
              <Download className="w-3.5 h-3.5 text-[#C99E52] shrink-0" />
              <span>オフラインDSP書き出し (WAV / FLAC)</span>
            </div>
            <div className="text-[12px] text-[#A1A8B3] mt-0.5">
              現在のEQ・Section・全FXチェーンを非リアルタイム高速処理してロスレス出力
            </div>
          </div>
          <span
            className={`h-6 px-2 rounded-[3px] border text-[10px] font-tnum flex items-center whitespace-nowrap shrink-0 ${
              dspEnabled
                ? 'bg-[#1A313D] border-[#4FA3C7] text-[#4FA3C7]'
                : 'bg-[#2B2316] border-[#C99E52] text-[#C99E52]'
            }`}
          >
            {dspEnabled ? 'DSP適用' : 'BYPASS出力'}
          </span>
        </div>

        {/* Output Format & Bit Depth */}
        <div className="flex flex-col gap-1.5">
          <span className="text-[11px] text-[#A1A8B3]">書き出しフォーマット / ビット深度</span>
          <div className="grid grid-cols-3 sm:grid-cols-5 gap-1">
            {FORMAT_OPTIONS.map((opt) => {
              const active = format === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  disabled={isExporting}
                  onClick={() => setFormat(opt.id)}
                  className={`h-8 px-2 rounded-[4px] border text-[11px] font-tnum transition-colors ${
                    active
                      ? 'bg-[#1A313D] border-[#4FA3C7] text-[#F2F4F7]'
                      : 'bg-[#0D0F12] border-[#232730] text-[#A1A8B3] hover:text-[#F2F4F7]'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* Sample Rate & Tail Padding */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          <div className="flex flex-col gap-1.5">
            <span className="text-[11px] text-[#A1A8B3]">出力サンプルレート</span>
            <div className="grid grid-cols-3 sm:grid-cols-5 gap-1">
              {SAMPLE_RATE_OPTIONS.map((opt) => {
                const active = sampleRate === opt.id;
                return (
                  <button
                    key={String(opt.id)}
                    type="button"
                    disabled={isExporting}
                    onClick={() => setSampleRate(opt.id)}
                    className={`h-8 px-1.5 rounded-[4px] border text-[10px] font-tnum truncate transition-colors ${
                      active
                        ? 'bg-[#1A313D] border-[#4FA3C7] text-[#F2F4F7]'
                        : 'bg-[#0D0F12] border-[#232730] text-[#A1A8B3] hover:text-[#F2F4F7]'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <span className="text-[11px] text-[#A1A8B3]">残響テール余白 (Reverb / Delay)</span>
            <div className="grid grid-cols-3 gap-1">
              {TAIL_OPTIONS.map((opt) => {
                const active = tailSeconds === opt.sec;
                return (
                  <button
                    key={opt.sec}
                    type="button"
                    disabled={isExporting}
                    onClick={() => setTailSeconds(opt.sec)}
                    className={`h-8 px-2 rounded-[4px] border text-[11px] font-tnum transition-colors ${
                      active
                        ? 'bg-[#1A313D] border-[#4FA3C7] text-[#F2F4F7]'
                        : 'bg-[#0D0F12] border-[#232730] text-[#A1A8B3] hover:text-[#F2F4F7]'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Export Triggers */}
        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            disabled={isExporting || !activeTrack}
            onClick={() => onExportCurrentTrack(exportOptions)}
            className="h-9 px-3 rounded-[4px] bg-[#1A313D] border border-[#4FA3C7] disabled:opacity-40 text-[12px] font-medium text-[#F2F4F7] flex items-center gap-1.5 whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            <span>選択曲を書き出し</span>
          </button>

          <button
            type="button"
            disabled={isExporting}
            onClick={() => directExportFileInputRef.current?.click()}
            className="h-9 px-3 rounded-[4px] bg-[#1C2027] hover:bg-[#232730] border border-[#232730] disabled:opacity-40 text-[12px] font-medium text-[#F2F4F7] flex items-center gap-1.5 whitespace-nowrap transition-colors"
          >
            <Upload className="w-3.5 h-3.5" />
            <span>ファイル指定して書き出し</span>
          </button>

          {playlist.length > 1 && (
            <button
              type="button"
              disabled={isExporting}
              onClick={() => onExportPlaylistBatch(exportOptions)}
              className="h-9 px-3 rounded-[4px] bg-[#2B2316] border border-[#C99E52] disabled:opacity-40 text-[12px] font-medium text-[#C99E52] flex items-center gap-1.5 whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              <span>プレイリスト一括 ({playlist.length}曲)</span>
            </button>
          )}

          <input
            ref={directExportFileInputRef}
            type="file"
            accept="audio/*"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) onExportPickedFile(f, exportOptions);
              e.target.value = '';
            }}
          />
        </div>

        {/* Live Offline Render & Encode Progress Bar */}
        {exportProgress && (
          <div className="p-2.5 bg-[#0D0F12] rounded-[4px] border border-[#232730] flex flex-col gap-1.5">
            <div className="flex items-center justify-between gap-2 text-[11px] font-tnum">
              <span className="text-[#F2F4F7] truncate">{exportProgress.message}</span>
              <span className="text-[#4FA3C7] shrink-0">{exportProgress.percent}%</span>
            </div>
            <div className="h-1.5 w-full bg-[#16191E] rounded-[2px] overflow-hidden">
              <div
                className="h-full bg-[#4FA3C7] transition-[width] duration-100"
                style={{ width: `${exportProgress.percent}%` }}
              />
            </div>
          </div>
        )}

        {/* Last Export Summary */}
        {lastExportSummary && !isExporting && (
          <div className="px-2.5 py-2 bg-[#0D0F12] rounded-[4px] border border-[#232730] text-[11px] font-tnum text-[#A1A8B3] flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
            <span className="text-[#F2F4F7] truncate">{lastExportSummary.filename}</span>
            <span>
              {(lastExportSummary.sampleRate / 1000).toFixed(1)} kHz ·{' '}
              {formatTimecode(lastExportSummary.durationSec)} ·{' '}
              {(lastExportSummary.byteLength / (1024 * 1024)).toFixed(2)} MB ·{' '}
              {lastExportSummary.activeFxCount} FX · {(lastExportSummary.elapsedMs / 1000).toFixed(2)}s
            </span>
          </div>
        )}
      </div>
    </div>
  );
};
