import React, { useEffect, useRef, useState } from 'react';
import { Lock, Plus, Trash2, Unlock } from 'lucide-react';
import type {
  ChannelMode,
  EqBand,
  EqFilterType,
  EqFirTapCount,
  EqPhaseMode,
} from '../types/dsp';
import {
  clamp,
  EQ_FILTER_TYPES,
  filterTypeUsesGain,
  formatDb,
  formatFreq,
  formatFreqCompact,
  MAX_FREQ_HZ,
  MAX_GAIN_DB,
  MAX_PREGAIN_DB,
  MAX_Q,
  MIN_FREQ_HZ,
  MIN_GAIN_DB,
  MIN_PREGAIN_DB,
  MIN_Q,
  normalizeEqFilterType,
} from '../audio/biquadMath';
import { EQ_FIR_TAP_OPTIONS } from '../audio/linearPhaseEq';
import { EqGraphCanvas } from './EqGraphCanvas';
import { HoldAdjustRow } from './HoldAdjustRow';

interface EqScreenProps {
  activePresetId: string | null;
  activePresetName: string;
  eqPresetCount: number;
  isModified: boolean;
  preGainDb: number;
  oppositePreGainDb?: number;
  preGainLocked: boolean;
  eqLocked: boolean;
  chMode: ChannelMode;
  eqPhaseMode: EqPhaseMode;
  eqTapCount: EqFirTapCount;
  lastEditedChannel: 'L' | 'R';
  bandsL: EqBand[];
  bandsR: EqBand[];
  selectedBandIndex: number;
  sampleRateHz: number;
  longPressMs: number;
  isMonitoring: boolean;
  onOpenPresetBrowser: () => void;
  onCreateNewPreset?: (name: string) => void;
  onUpdatePreset: () => void;
  onSelectBand: (index: number) => void;
  onUpdateBand: (index: number, patch: Partial<EqBand>) => void;
  onAddBand: () => void;
  onDeleteBand: (index: number) => void;
  onChangePreGain: (nextDb: number) => void;
  onTogglePreGainLock: () => void;
  onToggleEqLock: () => void;
  onChangeChannelMode: (mode: ChannelMode) => void;
  onChangeEqPhaseMode: (mode: EqPhaseMode) => void;
  onChangeEqTapCount: (taps: EqFirTapCount) => void;
  language?: 'ja' | 'en';
}

function bandsDiffer(a: EqBand[], b: EqBand[]): boolean {
  if (a.length !== b.length) return true;
  for (let i = 0; i < a.length; i++) {
    if (
      normalizeEqFilterType(a[i].type) !== normalizeEqFilterType(b[i].type) ||
      (a[i].enabled !== false) !== (b[i].enabled !== false) ||
      Math.abs(a[i].freqHz - b[i].freqHz) > 0.5 ||
      Math.abs(a[i].gainDb - b[i].gainDb) > 0.05 ||
      Math.abs(a[i].q - b[i].q) > 0.01
    ) {
      return true;
    }
  }
  return false;
}

export const EqScreen: React.FC<EqScreenProps> = ({
  activePresetId,
  activePresetName,
  eqPresetCount,
  isModified,
  preGainDb,
  oppositePreGainDb,
  preGainLocked,
  eqLocked,
  chMode,
  eqPhaseMode,
  eqTapCount,
  lastEditedChannel,
  bandsL,
  bandsR,
  selectedBandIndex,
  sampleRateHz,
  longPressMs,
  isMonitoring,
  onOpenPresetBrowser,
  onCreateNewPreset,
  onUpdatePreset,
  onSelectBand,
  onUpdateBand,
  onAddBand,
  onDeleteBand,
  onChangePreGain,
  onTogglePreGainLock,
  onToggleEqLock,
  onChangeChannelMode,
  onChangeEqPhaseMode,
  onChangeEqTapCount,
  language = 'ja',
}) => {
  const isEn = language === 'en';
  const lrDiffer = bandsDiffer(bandsL, bandsR);

  const activeBands =
    chMode === 'R'
      ? bandsR
      : chMode === 'L'
      ? bandsL
      : lastEditedChannel === 'R'
      ? bandsR
      : bandsL;

  const oppositeBands =
    chMode === 'L'
      ? bandsR
      : chMode === 'R'
      ? bandsL
      : lrDiffer
      ? lastEditedChannel === 'R'
        ? bandsL
        : bandsR
      : null;

  const safeIndex = clamp(selectedBandIndex, 0, Math.max(0, activeBands.length - 1));
  const selectedBand = activeBands[safeIndex] ?? activeBands[0];
  const selectedType = selectedBand ? normalizeEqFilterType(selectedBand.type) : 'PK';
  const selectedUsesGain = filterTypeUsesGain(selectedType);
  const selectedEnabled = selectedBand ? selectedBand.enabled !== false : true;

  const [preHolding, setPreHolding] = useState(false);
  const [preDialogOpen, setPreDialogOpen] = useState(false);
  const [preDraft, setPreDraft] = useState('');
  const preTimerRef = useRef<number | null>(null);
  const preStartRef = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    return () => {
      if (preTimerRef.current !== null) window.clearTimeout(preTimerRef.current);
    };
  }, []);

  const clearPreTimer = () => {
    if (preTimerRef.current !== null) {
      window.clearTimeout(preTimerRef.current);
      preTimerRef.current = null;
    }
    setPreHolding(false);
  };

  const handlePrePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (preGainLocked || (e.button !== 0 && e.pointerType === 'mouse')) return;
    preStartRef.current = { x: e.clientX, y: e.clientY };
    setPreHolding(true);
    preTimerRef.current = window.setTimeout(() => {
      preTimerRef.current = null;
      setPreHolding(false);
      setPreDraft(preGainDb.toFixed(1));
      setPreDialogOpen(true);
    }, longPressMs);
  };

  const handlePrePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!preStartRef.current || preTimerRef.current === null) return;
    if (Math.hypot(e.clientX - preStartRef.current.x, e.clientY - preStartRef.current.y) > 12) {
      clearPreTimer();
      preStartRef.current = null;
    }
  };

  const handlePrePointerUp = () => {
    clearPreTimer();
    preStartRef.current = null;
  };

  const commitPreDraft = (e: React.FormEvent) => {
    e.preventDefault();
    const parsed = parseFloat(preDraft);
    if (!Number.isNaN(parsed)) {
      onChangePreGain(Number(clamp(parsed, MIN_PREGAIN_DB, MAX_PREGAIN_DB).toFixed(1)));
    }
    setPreDialogOpen(false);
  };

  const [newPresetModalOpen, setNewPresetModalOpen] = useState(false);
  const [newPresetName, setNewPresetName] = useState('');
  const [pendingDeleteBandIdx, setPendingDeleteBandIdx] = useState<number | null>(null);
  const [bandToggleHolding, setBandToggleHolding] = useState(false);
  const bandToggleTimerRef = useRef<number | null>(null);

  const cancelBandToggleHold = () => {
    if (bandToggleTimerRef.current !== null) {
      window.clearTimeout(bandToggleTimerRef.current);
      bandToggleTimerRef.current = null;
    }
    setBandToggleHolding(false);
  };

  const startBandToggleHold = (idx: number, nextEnabled: boolean) => {
    if (eqLocked) return;
    cancelBandToggleHold();
    setBandToggleHolding(true);
    const holdMs = Math.max(250, longPressMs || 400);
    bandToggleTimerRef.current = window.setTimeout(() => {
      bandToggleTimerRef.current = null;
      setBandToggleHolding(false);
      onUpdateBand(idx, { enabled: nextEnabled });
      try { navigator.vibrate?.(14); } catch {}
    }, holdMs);
  };

  const canUpdate = isModified && activePresetId !== null;
  const canAddBand = !eqLocked && activeBands.length < 32;
  const canDeleteBand = !eqLocked && activeBands.length > 1;

  return (
    <div className="flex flex-col gap-2 h-full min-h-0">
      {/* 1. 1-Row Preset Bar with explicit 更新 button */}
      <div className="h-10 px-3 bg-[#16191E] rounded-[6px] flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2 min-w-0 flex-1">
          <span className="text-[13px] font-medium text-[#F2F4F7] truncate">
            {activePresetName}
          </span>
          {isModified && (
            <span className="text-[12px] text-[#C99E52] whitespace-nowrap shrink-0">
              Modified
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {canUpdate && (
            <button
              type="button"
              onClick={onUpdatePreset}
              className="h-7 px-2.5 rounded-[4px] bg-[#2B2316] border border-[#C99E52] text-[12px] font-medium text-[#C99E52] hover:bg-[#382E1E] whitespace-nowrap shrink-0 transition-colors"
            >
              {isEn ? 'Update' : '更新'}
            </button>
          )}
          {onCreateNewPreset && (
            <button
              type="button"
              onClick={() => {
                setNewPresetName('');
                setNewPresetModalOpen(true);
              }}
              className="h-7 px-2.5 rounded-[4px] bg-[#1A313D] border border-[#4FA3C7] text-[12px] font-medium text-[#F2F4F7] whitespace-nowrap shrink-0 transition-colors"
            >
              {isEn ? '+ New' : '+ 新規'}
            </button>
          )}
          <button
            type="button"
            onClick={onOpenPresetBrowser}
            className="h-7 px-2.5 rounded-[4px] bg-[#1C2027] hover:bg-[#232730] text-[12px] font-medium text-[#4FA3C7] whitespace-nowrap shrink-0 transition-colors"
          >
            {isEn ? `List (${eqPresetCount})` : `一覧 (${eqPresetCount})`}
          </button>
        </div>
      </div>

      {/* 2. 20 Hz – 20 kHz Logarithmic EQ Graph */}
      <EqGraphCanvas
          language={language}
        bands={activeBands}
        oppositeBands={oppositeBands}
        chMode={chMode}
        phaseMode={eqPhaseMode}
        tapCount={eqTapCount}
        preGainDb={preGainDb}
        oppositePreGainDb={oppositePreGainDb}
        selectedBandIndex={safeIndex}
        sampleRateHz={sampleRateHz}
        isMonitoring={isMonitoring}
        onSelectBand={onSelectBand}
      />

      {[...bandsL,...bandsR].some(b => b.enabled && b.freqHz > sampleRateHz * .495) &&
        <small>{isEn ? 'Effective limit' : '現在の実効上限'} {sampleRateHz * .495} Hz</small>}
      {[...bandsL,...bandsR].some(b => b.enabled && b.type === 'AP') &&
        <small>{isEn ? 'Linear FIR preserves magnitude only. AP phase rotation is unavailable.' : '線形位相FIRではAPの位相回転は適用されません。'}</small>}
      {/* 3. Pre-Gain, EQ Lock, Phase/Taps & Channel Mode Bar */}
      <div className="flex items-center justify-between gap-1.5 shrink-0 flex-wrap">
        <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
          <div
            onPointerDown={handlePrePointerDown}
            onPointerMove={handlePrePointerMove}
            onPointerUp={handlePrePointerUp}
            onPointerCancel={handlePrePointerUp}
            onContextMenu={(e) => e.preventDefault()}
            title={preGainLocked ? (isEn ? 'PRE-GAIN is locked' : 'PRE-GAINはロック中') : (isEn ? 'Long-press to enter PRE-GAIN' : '長押しでPRE-GAIN数値を入力')}
            className={`relative h-8 px-2.5 rounded-[4px] flex items-center gap-1.5 select-none overflow-hidden transition-colors ${
              preGainLocked
                ? 'bg-[#0D0F12] cursor-not-allowed'
                : preHolding
                ? 'bg-[#1A313D] cursor-pointer'
                : 'bg-[#0D0F12] hover:bg-[#1C2027] cursor-pointer'
            }`}
          >
            <span className="text-[11px] text-[#636B78] whitespace-nowrap">PRE</span>
            <span className="text-[12px] font-tnum text-[#F2F4F7] whitespace-nowrap">
              {formatDb(preGainDb)}
            </span>
            <div
              className="absolute bottom-0 left-0 h-[2px] bg-[#4FA3C7]"
              style={{
                width: preHolding ? '100%' : '0%',
                transition: preHolding ? `width ${longPressMs}ms linear` : 'width 80ms linear',
              }}
            />
          </div>

          <button
            type="button"
            onClick={onTogglePreGainLock}
            className={`h-8 px-2 rounded-[4px] text-[11px] font-tnum flex items-center gap-1 whitespace-nowrap shrink-0 transition-colors ${
              preGainLocked
                ? 'bg-[#2B2316] border border-[#C99E52] text-[#C99E52]'
                : 'bg-[#1C2027] text-[#A1A8B3] hover:text-[#F2F4F7]'
            }`}
          >
            {preGainLocked ? <Lock className="w-3 h-3" /> : <Unlock className="w-3 h-3" />}
            <span>{preGainLocked ? 'PRE' : 'PRE'}</span>
          </button>

          <button
            type="button"
            onClick={onToggleEqLock}
            className={`h-8 px-2 rounded-[4px] text-[11px] font-tnum flex items-center gap-1 whitespace-nowrap shrink-0 transition-colors ${
              eqLocked
                ? 'bg-[#2B2316] border border-[#C99E52] text-[#C99E52]'
                : 'bg-[#1C2027] text-[#A1A8B3] hover:text-[#F2F4F7]'
            }`}
          >
            {eqLocked ? <Lock className="w-3 h-3" /> : <Unlock className="w-3 h-3" />}
            <span>EQ</span>
          </button>

          <select
            aria-label={isEn ? 'FIR Taps' : 'FIRタップ数'}
            value={eqTapCount}
            onChange={(e) => onChangeEqTapCount(Number(e.target.value) as EqFirTapCount)}
            className="h-8 px-1.5 bg-[#0D0F12] border border-[#232730] focus:border-[#4FA3C7] rounded-[4px] text-[11px] font-tnum text-[#A1A8B3] outline-none shrink-0"
          >
            {EQ_FIR_TAP_OPTIONS.map((taps) => (
              <option key={taps} value={taps}>
                {taps}t
              </option>
            ))}
          </select>
        </div>

        {/* Channel Mode Switch: L+R only when linked, L / R only when split */}
        <div className="flex items-center bg-[#0D0F12] rounded-[4px] p-0.5 shrink-0">
          {((lrDiffer ? ['L', 'R'] : ['L+R']) as ChannelMode[]).map((mode) => {
            const active = chMode === mode || (!lrDiffer && mode === 'L+R');
            return (
              <button
                key={mode}
                type="button"
                onClick={() => onChangeChannelMode(mode)}
                className={`h-7 px-2.5 rounded-[3px] text-[11px] font-tnum whitespace-nowrap shrink-0 transition-colors ${
                  active
                    ? 'bg-[#1C2027] text-[#4FA3C7]'
                    : 'text-[#A1A8B3] hover:text-[#F2F4F7]'
                }`}
              >
                {mode}
              </button>
            );
          })}
        </div>
      </div>

      {/* 4. Lower Split (0.88fr : 1.42fr, Strict Equal Height with min-h-0) */}
      <div className="grid grid-cols-[0.88fr_1.42fr] gap-2.5 flex-1 min-h-0">
        {/* Left Column: Band List with + Band Header */}
        <div className="h-full min-h-0 bg-[#16191E] rounded-[6px] flex flex-col overflow-hidden">
          <div className="h-8 px-2 border-b border-[#232730] flex items-center justify-between gap-1 shrink-0 bg-[#13161B]">
            <span className="text-[11px] font-tnum text-[#636B78]">
              BANDS {activeBands.length}/32
            </span>
            <button
              type="button"
              disabled={!canAddBand}
              onClick={onAddBand}
              className={`h-6 px-2 rounded-[3px] text-[11px] font-medium flex items-center gap-0.5 whitespace-nowrap shrink-0 transition-colors ${
                canAddBand
                  ? 'bg-[#1A313D] border border-[#4FA3C7] text-[#F2F4F7] hover:bg-[#213E4D]'
                  : 'bg-[#1C2027] text-[#636B78] cursor-not-allowed'
              }`}
            >
              <Plus className="w-3 h-3" />
              <span>Band</span>
            </button>
          </div>

          <div className="flex-1 min-h-0 overflow-y-auto flex flex-col divide-y divide-[#232730]/60">
            {activeBands.map((band, idx) => {
              const selected = idx === safeIndex;
              const type = normalizeEqFilterType(band.type);
              const usesGain = filterTypeUsesGain(type);
              const enabled = band.enabled !== false;
              return (
                <button
                  key={band.id}
                  type="button"
                  onClick={() => onSelectBand(idx)}
                  className={`w-full min-h-[34px] px-2 py-1 flex items-center justify-between gap-1 text-left shrink-0 transition-colors ${
                    selected
                      ? 'bg-[#1A313D] border-l-2 border-l-[#4FA3C7]'
                      : 'hover:bg-[#1C2027]'
                  } ${!enabled ? 'opacity-50' : ''}`}
                >
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className="text-[10px] font-tnum text-[#C99E52] w-5 shrink-0">
                      {type}
                    </span>
                    <span className="text-[12px] font-tnum text-[#F2F4F7] whitespace-nowrap">
                      {formatFreqCompact(band.freqHz)}
                    </span>
                  </div>
                  <span
                    className={`text-[11px] font-tnum whitespace-nowrap ${
                      !enabled
                        ? 'text-[#636B78]'
                        : !usesGain
                        ? 'text-[#A1A8B3]'
                        : Math.abs(band.gainDb) < 0.05
                        ? 'text-[#636B78]'
                        : band.gainDb > 0
                        ? 'text-[#4FA3C7]'
                        : 'text-[#A1A8B3]'
                    }`}
                  >
                    {!enabled
                      ? 'OFF'
                      : usesGain
                      ? formatDb(band.gainDb, false)
                      : `Q${band.q.toFixed(1)}`}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Right Column: Band Type / ON-OFF / Delete Bar + 3 Long-Press Parameter Rows */}
        <div className="h-full min-h-0 flex flex-col gap-2">
          {selectedBand && (
            <>
              <div className="h-8 flex items-center gap-1.5 shrink-0">
                <select
                  aria-label={isEn ? 'Filter type' : 'フィルタータイプ'}
                  disabled={eqLocked}
                  value={selectedType}
                  onChange={(e) =>
                    onUpdateBand(safeIndex, { type: e.target.value as EqFilterType })
                  }
                  className={`flex-1 min-w-0 h-8 px-2 bg-[#16191E] border border-[#232730] focus:border-[#4FA3C7] rounded-[4px] text-[12px] font-tnum outline-none ${
                    eqLocked ? 'text-[#636B78] cursor-not-allowed' : 'text-[#F2F4F7]'
                  }`}
                >
                  {EQ_FILTER_TYPES.map((ft) => (
                    <option key={ft.type} value={ft.type}>
                      {ft.shortLabel} · {ft.label}
                    </option>
                  ))}
                </select>

                <button
                  type="button"
                  disabled={eqLocked}
                  title={isEn ? 'Long-press to toggle ON/OFF' : '長押しでON/OFFを切り替え'}
                  onPointerDown={() => startBandToggleHold(safeIndex, !selectedEnabled)}
                  onPointerUp={cancelBandToggleHold}
                  onPointerLeave={cancelBandToggleHold}
                  onPointerCancel={cancelBandToggleHold}
                  onContextMenu={(e) => e.preventDefault()}
                  className={`h-8 px-2.5 rounded-[4px] border text-[11px] font-tnum whitespace-nowrap shrink-0 transition-colors select-none ${
                    eqLocked
                      ? 'bg-[#16191E] border-[#232730] text-[#636B78] cursor-not-allowed'
                      : bandToggleHolding
                      ? 'bg-[#2B2316] border-[#C99E52] text-[#C99E52]'
                      : selectedEnabled
                      ? 'bg-[#1A313D] border-[#4FA3C7] text-[#F2F4F7]'
                      : 'bg-[#1C2027] border-[#232730] text-[#636B78]'
                  }`}
                >
                  {selectedEnabled ? 'ON' : 'OFF'}
                </button>

                <button
                  type="button"
                  aria-label={isEn ? 'Delete band' : 'バンドを削除'}
                  title={canDeleteBand ? (isEn ? 'Delete selected band' : '選択中のバンドを削除') : (isEn ? 'At least 1 band required' : '最低1バンド必要です')}
                  disabled={!canDeleteBand}
                  onClick={() => setPendingDeleteBandIdx(safeIndex)}
                  className={`w-8 h-8 rounded-[4px] flex items-center justify-center shrink-0 transition-colors ${
                    canDeleteBand
                      ? 'bg-[#16191E] border border-[#232730] text-[#A1A8B3] hover:text-[#C99E52] hover:border-[#C99E52]'
                      : 'bg-[#16191E] border border-[#232730] text-[#636B78]/40 cursor-not-allowed'
                  }`}
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>

              <div className="flex-1 min-h-0 grid grid-rows-3 gap-2">
                <HoldAdjustRow
              language={language}
                  label={isEn ? 'Center Freq' : '中心周波数'}
                  displayValue={formatFreq(selectedBand.freqHz)}
                  rawValue={selectedBand.freqHz}
                  min={MIN_FREQ_HZ}
                  max={MAX_FREQ_HZ}
                  unitLabel="Hz"
                  longPressMs={longPressMs}
                  locked={eqLocked}
                  decimals={0}
                  onChange={(freqHz) => onUpdateBand(safeIndex, { freqHz })}
                />
                <HoldAdjustRow
              language={language}
                  label={selectedUsesGain ? (isEn ? 'Gain' : 'ゲイン') : (isEn ? 'Gain (N/A)' : 'ゲイン (非対象)')}
                  displayValue={selectedUsesGain ? formatDb(selectedBand.gainDb) : '---'}
                  rawValue={selectedBand.gainDb}
                  min={MIN_GAIN_DB}
                  max={MAX_GAIN_DB}
                  unitLabel="dB"
                  longPressMs={longPressMs}
                  locked={eqLocked || !selectedUsesGain}
                  decimals={1}
                  onChange={(gainDb) => onUpdateBand(safeIndex, { gainDb })}
                />
                <HoldAdjustRow
              language={language}
                  label={isEn ? 'Q' : 'Q値'}
                  displayValue={selectedBand.q.toFixed(2)}
                  rawValue={selectedBand.q}
                  min={MIN_Q}
                  max={MAX_Q}
                  unitLabel="Q"
                  longPressMs={longPressMs}
                  locked={eqLocked}
                  decimals={2}
                  onChange={(q) => onUpdateBand(safeIndex, { q })}
                />
              </div>
            </>
          )}
        </div>
      </div>

      {/* PRE-GAIN Direct Numeric Input Dialog */}
      {preDialogOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 px-4"
          onClick={() => setPreDialogOpen(false)}
        >
          <form
            onClick={(e) => e.stopPropagation()}
            onSubmit={commitPreDraft}
            className="w-full max-w-[320px] bg-[#16191E] border border-[#232730] rounded-[6px] p-4"
          >
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-[13px] font-medium text-[#F2F4F7]">{isEn ? 'PRE-GAIN Input' : 'PRE-GAIN 数値入力'}</h3>
              <span className="text-[12px] font-tnum text-[#636B78]">
                {MIN_PREGAIN_DB} – +{MAX_PREGAIN_DB} dB
              </span>
            </div>
            <input
              autoFocus
              type="number"
              step="0.1"
              value={preDraft}
              onChange={(e) => setPreDraft(e.target.value)}
              onFocus={(e) => e.target.select()}
              className="w-full h-11 px-3 bg-[#0D0F12] border border-[#232730] focus:border-[#4FA3C7] rounded-[4px] font-tnum text-[14px] text-[#F2F4F7] outline-none"
            />
            <div className="flex items-center justify-end gap-2 mt-4">
              <button
                type="button"
                onClick={() => setPreDialogOpen(false)}
                className="h-9 px-3.5 rounded-[4px] bg-[#1C2027] text-[12px] text-[#A1A8B3] hover:text-[#F2F4F7] whitespace-nowrap shrink-0"
              >
                {isEn ? 'Cancel' : 'キャンセル'}
              </button>
              <button
                type="submit"
                className="h-9 px-4 rounded-[4px] bg-[#1A313D] border border-[#4FA3C7] text-[12px] font-medium text-[#F2F4F7] whitespace-nowrap shrink-0"
              >
                {isEn ? 'Apply' : '適用'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* New EQ Preset Modal */}
      {newPresetModalOpen && onCreateNewPreset && (
        <div
          className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4"
          onClick={() => setNewPresetModalOpen(false)}
        >
          <div
            className="w-full max-w-sm bg-[#16191E] border border-[#232730] rounded-[6px] p-4 flex flex-col gap-3"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="text-[14px] font-semibold text-[#F2F4F7]">
              {isEn ? 'New EQ Preset' : '新規EQプリセット作成'}
            </h3>
            <p className="text-[12px] text-[#A1A8B3]">
              {isEn ? 'Create a new flat EQ preset with no filters.' : 'フィルター未設定のフラットな状態から新しいEQプリセットを作成します。'}
            </p>
            <input
              type="text"
              autoFocus
              value={newPresetName}
              onChange={(e) => setNewPresetName(e.target.value)}
              placeholder={isEn ? 'Enter preset name' : 'プリセット名を入力'}
              className="h-9 px-2.5 rounded-[4px] bg-[#0D0F12] border border-[#232730] focus:border-[#4FA3C7] text-[12px] text-[#F2F4F7] placeholder:text-[#636B78] outline-none"
            />
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setNewPresetModalOpen(false)}
                className="h-9 px-3 rounded-[4px] bg-[#1C2027] text-[12px] text-[#A1A8B3]"
              >
                {isEn ? 'Cancel' : 'キャンセル'}
              </button>
              <button
                type="button"
                disabled={!newPresetName.trim()}
                onClick={() => {
                  const name = newPresetName.trim();
                  if (!name) return;
                  onCreateNewPreset(name);
                  setNewPresetModalOpen(false);
                }}
                className="h-9 px-3.5 rounded-[4px] border border-[#4FA3C7] bg-[#1A313D] text-[12px] font-medium text-[#F2F4F7] disabled:opacity-40"
              >
                {isEn ? 'Create' : '作成'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Band Delete Double-Confirmation Modal */}
      {pendingDeleteBandIdx !== null && (
        <div
          className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4"
          onClick={() => setPendingDeleteBandIdx(null)}
        >
          <div
            className="w-full max-w-sm bg-[#16191E] border border-[#232730] rounded-[6px] p-4 flex flex-col gap-3"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="text-[14px] font-semibold text-[#F2F4F7]">
              {isEn ? 'Confirm Band Deletion' : 'バンドの削除確認'}
            </h3>
            <p className="text-[13px] text-[#A1A8B3]">
              {isEn ? `Delete Band ${pendingDeleteBandIdx + 1} (${Math.round(activeBands[pendingDeleteBandIdx]?.freqHz ?? 0)} Hz)?` : `バンド ${pendingDeleteBandIdx + 1}（${Math.round(activeBands[pendingDeleteBandIdx]?.freqHz ?? 0)} Hz）を削除しますか？`}
            </p>
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setPendingDeleteBandIdx(null)}
                className="h-9 px-3 rounded-[4px] bg-[#1C2027] text-[12px] text-[#A1A8B3]"
              >
                {isEn ? 'Cancel' : 'キャンセル'}
              </button>
              <button
                type="button"
                onClick={() => {
                  onDeleteBand(pendingDeleteBandIdx);
                  setPendingDeleteBandIdx(null);
                }}
                className="h-9 px-3.5 rounded-[4px] border border-[#C95C5C] bg-[#3A1E1E] text-[12px] font-medium text-[#F2F4F7]"
              >
                {isEn ? 'Delete' : '削除する'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
