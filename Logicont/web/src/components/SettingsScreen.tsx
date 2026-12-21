import effeTuneLicense from '../licenses/Frieve-EffeTune.txt?raw';
import React, { useRef, useState } from 'react';
import { Activity, Download, Eye, EyeOff, Loader2, RefreshCw, RotateCcw, Sparkles, Trash2, Upload, Volume2, Square, Music } from 'lucide-react';
import type { AiProvider, AiSettings, AppSettings } from '../types/dsp';
import { AI_MODEL_SUGGESTIONS, DEFAULT_AI_MODELS, testAiConnection } from '../utils/aiClient';
import type { MonitorSourceType } from '../audio/dspEngine';
import { refreshAppWithCachePurge } from '../utils/cacheReset';

interface SettingsScreenProps {
  settings: AppSettings;
  dspEnabled: boolean;
  shizukuConnected: boolean;
  envRouteLabel: string;
  monitorSource: { type: MonitorSourceType; fileName: string | null };
  onUpdateSettings: (patch: Partial<AppSettings>) => void;
  onExportAll: () => void;
  onExportAllJson: () => void;
  onExportCurrentPipelineJson: () => void;
  onImportTxt: (file: File) => void;
  onRestartEngine: () => void;
  onSelectMonitorSource: (source: MonitorSourceType) => void;
}

export const SettingsScreen: React.FC<SettingsScreenProps> = ({
  settings,
  dspEnabled,
  shizukuConnected,
  envRouteLabel,
  monitorSource,
  onUpdateSettings,
  onExportAll,
  onExportAllJson,
  onExportCurrentPipelineJson,
  onImportTxt,
  onRestartEngine,
  onSelectMonitorSource,
}) => {
  const txtInputRef = useRef<HTMLInputElement | null>(null);
  const [restartNotice, setRestartNotice] = useState(false);
  const [showApiKey, setShowApiKey] = useState(false);
  const [aiTesting, setAiTesting] = useState(false);
  const [aiTestResult, setAiTestResult] = useState<{ ok: boolean; message: string } | null>(null);

  const ai: AiSettings = settings.ai ?? {
    enabled: false,
    provider: 'gemini',
    apiKey: '',
    model: DEFAULT_AI_MODELS.gemini,
    baseUrl: '',
  };

  const updateAi = (patch: Partial<AiSettings>) => {
    setAiTestResult(null);
    onUpdateSettings({
      ai: {
        ...ai,
        ...patch,
      },
    });
  };

  const handleTestAi = async () => {
    setAiTesting(true);
    setAiTestResult(null);
    try {
      const res = await testAiConnection(ai, settings.language === 'en' ? 'en' : 'ja');
      setAiTestResult(res);
    } catch (e) {
      setAiTestResult({
        ok: false,
        message: e instanceof Error ? e.message : String(e),
      });
    } finally {
      setAiTesting(false);
    }
  };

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
              ? 'Increase if audio crackles or drops out (applies on next DSP start)'
              : 'ぷつぷつ途切れる場合に増やしてください（次回のDSP開始時に反映）'}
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
          {shizukuConnected ? (isEn ? 'Connected' : '連携済') : (isEn ? 'Disconnected' : '未連携')}
        </div>
      </div>

      {/* EQ Long-Press Duration */}
      <div className="bg-[#16191E] rounded-[6px] p-3.5 flex items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="text-[13px] font-medium text-[#F2F4F7]">{isEn ? 'EQ Hold Duration' : 'EQ長押し判定時間'}</div>
          <div className="text-[12px] text-[#A1A8B3] mt-0.5">
            {isEn ? 'Hold delay to open numeric input for freq / gain / Q / PRE' : '周波数・ゲイン・Q値・PREの数値入力を開く長押し時間'}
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
          <div className="text-[13px] font-medium text-[#F2F4F7]">{isEn ? 'Persistent Notification & Quick Tile' : '常駐通知・クイックタイル'}</div>
          <div className="text-[12px] text-[#A1A8B3] mt-0.5">
            {isEn ? 'Always-on access from notification shade and quick tile' : 'システム通知バーとクイック設定タイルからの常時アクセス'}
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
          {settings.persistentNotification ? (isEn ? 'On' : '有効') : (isEn ? 'Off' : '無効')}
        </button>
      </div>

      {/* AI Advisor API Configuration */}
      <div className="bg-[#16191E] rounded-[6px] p-3.5 flex flex-col gap-3">
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-[13px] font-medium text-[#F2F4F7]">
              <Sparkles className="w-3.5 h-3.5 text-[#4FA3C7] shrink-0" />
              <span>{isEn ? 'AI Advisor (Bring Your Own Key)' : 'AI 相談（APIキー設定）'}</span>
            </div>
            <div className="text-[12px] text-[#A1A8B3] mt-0.5">
              {isEn
                ? 'Stored locally on device only. Never included in preset exports.'
                : 'キーは端末内にのみ保存され、プリセット書き出しには含まれません'}
            </div>
          </div>
          <button
            type="button"
            onClick={() => updateAi({ enabled: !ai.enabled })}
            className={`h-8 px-3 rounded-[4px] text-[12px] font-medium whitespace-nowrap shrink-0 transition-colors ${
              ai.enabled
                ? 'bg-[#1A313D] border border-[#4FA3C7] text-[#F2F4F7]'
                : 'bg-[#1C2027] text-[#636B78]'
            }`}
          >
            {ai.enabled ? (isEn ? 'Enabled' : '有効') : (isEn ? 'Disabled' : '無効')}
          </button>
        </div>

        {/* Provider Selector */}
        <div className="flex flex-col gap-1">
          <span className="text-[11px] text-[#A1A8B3]">{isEn ? 'Provider' : 'プロバイダー'}</span>
          <div className="grid grid-cols-3 gap-1 bg-[#0D0F12] rounded-[4px] p-0.5">
            {(
              [
                { id: 'gemini', label: 'Gemini' },
                { id: 'openai', label: 'OpenAI / 互換' },
                { id: 'anthropic', label: 'Anthropic' },
              ] as Array<{ id: AiProvider; label: string }>
            ).map((p) => {
              const active = ai.provider === p.id;
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() =>
                    updateAi({
                      provider: p.id,
                      model: DEFAULT_AI_MODELS[p.id],
                    })
                  }
                  className={`h-8 px-1.5 rounded-[3px] text-[11px] font-medium whitespace-nowrap transition-colors ${
                    active ? 'bg-[#1C2027] text-[#4FA3C7]' : 'text-[#A1A8B3] hover:text-[#F2F4F7]'
                  }`}
                >
                  {p.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* API Key Input */}
        <div className="flex flex-col gap-1">
          <span className="text-[11px] text-[#A1A8B3]">API Key</span>
          <div className="flex items-center gap-1.5">
            <input
              type={showApiKey ? 'text' : 'password'}
              value={ai.apiKey}
              onChange={(e) => updateAi({ apiKey: e.target.value })}
              placeholder={
                ai.provider === 'gemini'
                  ? 'AIza...'
                  : ai.provider === 'anthropic'
                  ? 'sk-ant-...'
                  : 'sk-...'
              }
              autoComplete="off"
              spellCheck={false}
              className="flex-1 min-w-0 h-9 px-2.5 bg-[#0D0F12] border border-[#232730] focus:border-[#4FA3C7] rounded-[4px] text-[12px] text-[#F2F4F7] placeholder:text-[#636B78] outline-none"
            />
            <button
              type="button"
              onClick={() => setShowApiKey((v) => !v)}
              aria-label={showApiKey ? (isEn ? 'Hide key' : 'キーを隠す') : (isEn ? 'Show key' : 'キーを表示')}
              className="h-9 w-9 rounded-[4px] bg-[#1C2027] hover:bg-[#232730] text-[#A1A8B3] hover:text-[#F2F4F7] flex items-center justify-center shrink-0"
            >
              {showApiKey ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
            </button>
            {ai.apiKey && (
              <button
                type="button"
                onClick={() => updateAi({ apiKey: '' })}
                aria-label={isEn ? 'Clear API key' : 'キーを消去'}
                className="h-9 w-9 rounded-[4px] bg-[#1C2027] hover:bg-[#232730] text-[#A1A8B3] hover:text-[#C99E52] flex items-center justify-center shrink-0"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>

        {/* Model Selector / Custom Input */}
        <div className="flex flex-col gap-1">
          <span className="text-[11px] text-[#A1A8B3]">{isEn ? 'Model' : 'モデル名'}</span>
          <input
            type="text"
            value={ai.model}
            onChange={(e) => updateAi({ model: e.target.value })}
            placeholder={DEFAULT_AI_MODELS[ai.provider]}
            className="w-full h-9 px-2.5 bg-[#0D0F12] border border-[#232730] focus:border-[#4FA3C7] rounded-[4px] text-[12px] text-[#F2F4F7] placeholder:text-[#636B78] outline-none"
          />
          <div className="flex flex-wrap gap-1 mt-0.5">
            {AI_MODEL_SUGGESTIONS[ai.provider].map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => updateAi({ model: m })}
                className={`px-2 py-0.5 rounded-[3px] text-[10px] font-tnum transition-colors ${
                  ai.model === m
                    ? 'bg-[#1A313D] border border-[#4FA3C7] text-[#F2F4F7]'
                    : 'bg-[#1C2027] text-[#A1A8B3] hover:text-[#F2F4F7]'
                }`}
              >
                {m}
              </button>
            ))}
          </div>
        </div>

        {/* OpenAI-compatible Custom Base URL */}
        {ai.provider === 'openai' && (
          <div className="flex flex-col gap-1">
            <span className="text-[11px] text-[#A1A8B3]">
              {isEn ? 'Base URL (Optional, OpenAI-compatible)' : 'Base URL（任意・OpenAI互換API用）'}
            </span>
            <input
              type="text"
              value={ai.baseUrl ?? ''}
              onChange={(e) => updateAi({ baseUrl: e.target.value })}
              placeholder="https://api.openai.com/v1"
              className="w-full h-9 px-2.5 bg-[#0D0F12] border border-[#232730] focus:border-[#4FA3C7] rounded-[4px] text-[12px] text-[#F2F4F7] placeholder:text-[#636B78] outline-none"
            />
          </div>
        )}

        {/* Connection Test */}
        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            disabled={aiTesting || !ai.apiKey.trim()}
            onClick={() => void handleTestAi()}
            className={`h-8 px-3 rounded-[4px] text-[12px] font-medium flex items-center gap-1.5 whitespace-nowrap transition-colors ${
              aiTesting || !ai.apiKey.trim()
                ? 'bg-[#1C2027] text-[#636B78] cursor-not-allowed'
                : 'bg-[#1A313D] border border-[#4FA3C7] text-[#F2F4F7] hover:bg-[#213E4D]'
            }`}
          >
            {aiTesting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            <span>{aiTesting ? (isEn ? 'Testing...' : '接続確認中...') : (isEn ? 'Test Connection' : '接続テスト')}</span>
          </button>
          {aiTestResult && (
            <span
              className={`text-[11px] ${aiTestResult.ok ? 'text-[#4FA3C7]' : 'text-[#C99E52]'}`}
            >
              {aiTestResult.message}
            </span>
          )}
        </div>
      </div>

      {/* Bulk Text & EffeTune JSON Backup / Restore (.txt / .effetune_preset) */}
      <div className="bg-[#16191E] rounded-[6px] p-3.5 flex flex-col gap-2.5">
        <div>
          <div className="text-[13px] font-medium text-[#F2F4F7]">
            {isEn ? 'EQ / FX Preset Import & Export (.txt / .effetune_preset)' : 'EQ・FX プリセット書き出し / 読み込み (.txt / .effetune_preset)'}
          </div>
          <div className="text-[12px] text-[#A1A8B3] mt-0.5">
            {isEn ? 'Supports Equalizer APO text and Frieve EffeTune JSON formats' : 'Equalizer APO テキスト形式および Frieve EffeTune 互換 JSON 形式に対応'}
          </div>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={onExportAll}
            className="h-9 px-3 rounded-[4px] bg-[#1C2027] hover:bg-[#232730] border border-[#232730] text-[12px] font-medium text-[#F2F4F7] flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
          >
            <Download className="w-3.5 h-3.5" />
            <span>{isEn ? 'Export All .txt' : '全件 .txt'}</span>
          </button>
          <button
            type="button"
            onClick={onExportAllJson}
            className="h-9 px-3 rounded-[4px] bg-[#1A313D] border border-[#4FA3C7] text-[12px] font-medium text-[#F2F4F7] flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <Download className="w-3.5 h-3.5" />
            <span>{isEn ? 'Export All JSON' : '全件 JSON'}</span>
          </button>
          <button
            type="button"
            onClick={onExportCurrentPipelineJson}
            className="h-9 px-3 rounded-[4px] bg-[#1C2027] hover:bg-[#232730] text-[12px] font-medium text-[#4FA3C7] flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
          >
            <Download className="w-3.5 h-3.5" />
            <span>{isEn ? 'Current Chain (.effetune_preset)' : '現在チェーン (.effetune_preset)'}</span>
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
            <div className="text-[13px] font-medium text-[#F2F4F7]">{isEn ? 'Monitor Test Signal' : '試聴モニター音源'}</div>
            <div className="text-[12px] text-[#A1A8B3] mt-0.5">
              {isEn ? 'Preview real-time Web Audio DSP chain & FFT' : 'リアルタイムWeb Audio DSPチェーンの試聴・FFT表示'}
            </div>
          </div>
          {monitorSource.type !== 'off' && (
            <button
              type="button"
              onClick={() => onSelectMonitorSource('off')}
              className="h-8 px-2.5 rounded-[4px] bg-[#2B2316] border border-[#C99E52] text-[12px] text-[#C99E52] flex items-center gap-1 whitespace-nowrap shrink-0"
            >
              <Square className="w-3 h-3" />
              <span>{isEn ? 'Stop' : '停止'}</span>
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
            <span>{isEn ? 'Sine (1kHz)' : 'サイン波 (1kHz)'}</span>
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
            <span>{isEn ? 'Pink Noise' : 'ピンクノイズ'}</span>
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
            <span>{isEn ? 'Synth Chord' : 'シンセコード'}</span>
          </button>
        </div>
      </div>

      {/* Audio Engine Restart */}
      <div className="bg-[#16191E] rounded-[6px] p-3.5 flex items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="text-[13px] font-medium text-[#F2F4F7]">{isEn ? 'Restart Audio Engine' : 'オーディオエンジン再起動'}</div>
          <div className="text-[12px] text-[#A1A8B3] mt-0.5">
            {isEn ? 'Reinitialize DSP nodes while keeping current EQ/FX chain' : '現在のEQ/FXチェーン構成を保持したままDSPノードを再初期化'}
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
          <span>{restartNotice ? (isEn ? 'Restarted' : '再初期化完了') : (isEn ? 'Reset' : 'リセット')}</span>
        </button>
      </div>

      {/* App Cache Refresh */}
      <div className="bg-[#16191E] rounded-[6px] p-3.5 flex items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="text-[13px] font-medium text-[#F2F4F7]">{isEn ? 'Refresh App Cache' : 'アプリキャッシュ更新'}</div>
          <div className="text-[12px] text-[#A1A8B3] mt-0.5">
            {isEn ? 'Clear cache and reload latest build (keeps saved presets)' : 'ブラウザのキャッシュを破棄して最新ビルドを再読み込み（保存済プリセットは保持）'}
          </div>
        </div>
        <button
          type="button"
          onClick={() => void refreshAppWithCachePurge()}
          className="h-9 px-3.5 rounded-[4px] bg-[#1C2027] hover:bg-[#232730] text-[12px] font-medium text-[#4FA3C7] flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          <span>{isEn ? 'Refresh Cache' : 'キャッシュ更新'}</span>
        </button>
      </div>

      <section className="bg-[#16191E] rounded-[6px] p-3.5 text-[12px] text-[#A1A8B3] leading-relaxed select-text">
        <h2 className="text-[13px] font-medium text-[#F2F4F7]">{isEn ? 'Credits' : 'クレジット'}</h2>
        <p className="mt-1">{isEn
          ? 'The audio effects in Logicont were developed with reference to Frieve EffeTune by Frieve-A (Yoshiyuki Kobayashi).'
          : 'Logicontのエフェクト機能は、Frieve-A氏（Yoshiyuki Kobayashi）の「Frieve EffeTune」を参考に開発しました。'}</p>
        <p className="mt-1 break-all">https://github.com/Frieve-A/effetune</p>
        <p>{effeTuneLicense.split('\n')[2]}</p>
        <details className="mt-2">
          <summary className="text-[#4FA3C7] cursor-pointer py-2">{isEn ? 'MIT License (full text)' : 'MITライセンス全文'}</summary>
          <div lang="en" className="whitespace-pre-wrap break-words">{effeTuneLicense}</div>
        </details>
      </section>
    </div>
  );
};
