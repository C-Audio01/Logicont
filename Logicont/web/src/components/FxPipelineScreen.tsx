import { optionIndex, optionValue } from '../utils/fxValues';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  FolderKanban,
  GripVertical,
  Lock,
  Plus,
  RotateCcw,
  Unlock,
  Upload,
  X,
} from 'lucide-react';
import type { FxDefinition, FxModuleState, FxParamSpec } from '../types/dsp';
import {
  GEQ15_LABELS,
  getFxDefinition,
  MULTIBAND_BAND_LABELS,
  resolveEffectiveModuleStates,
  resolveMultiband5Params,
} from '../data/fxCatalog';
import { clamp } from '../audio/biquadMath';
import {
  dspEngine,
  type IrInfoSnapshot,
  type LufsMetricsSnapshot,
} from '../audio/dspEngine';
import {
  OscilloscopeCanvas,
  SpectrumAnalyzerCanvas,
  StereoGoniometerCanvas,
} from './AnalyzerCanvases';
import { FxModuleGraph, hasFxModuleGraph } from './FxResponseGraphs';
import { TubeSimulatorHud } from './TubeSimulatorHud';
import { DynamicsTransferGraph } from './DynamicsTransferGraph';
import { FiveBandPeqGraph } from './FiveBandPeqGraph';
import { EqResponseGraph } from './EqResponseGraph';
import { SaturationGraph } from './SaturationGraph';
import { SpecialtyGraph } from './SpecialtyGraphs';
import { getHostBridge, getNativeAnalyzerSnapshot } from '../bridge/hostBridge';
import { LongPressRangeSlider } from './LongPressRangeSlider';

interface FxPipelineScreenProps {
  activePresetId: string | null;
  activePresetName: string;
  fxPresetCount: number;
  isModified: boolean;
  modules: FxModuleState[];
  longPressMs: number;
  isMonitoring: boolean;
  onOpenPresetBrowser: () => void;
  onUpdatePreset: () => void;
  onCreateNewPreset?: (name: string) => void;
  onSaveAsNewPreset?: (name: string) => void;
  onOpenLibrary: () => void;
  onAddSection: () => void;
  onUpdateSectionLabel: (id: string, label: string) => void;
  onToggleAllExpand: () => void;
  onToggleExpand: (id: string) => void;
  onToggleLock: (id: string) => void;
  onToggleEnabled: (id: string) => void;
  onDeleteModule: (id: string) => void;
  onReorderModules: (fromIndex: number, toIndex: number) => void;
  onUpdateParam: (id: string, key: string, value: number) => void;
  onUpdateStringParam?: (id: string, key: string, value: string) => void;
  onLoadIrFile: (id: string, file: File) => Promise<IrInfoSnapshot | null>;
  language?: 'ja' | 'en';
}

interface FxNumericReadoutProps {
  isEn: boolean;
  spec: FxParamSpec;
  value: number;
  locked: boolean;
  longPressMs: number;
  onOpenInput: () => void;
}

const FxNumericReadout: React.FC<FxNumericReadoutProps> = ({
  isEn,
  spec,
  value,
  locked,
  longPressMs,
  onOpenInput,
}) => {
  const [holding, setHolding] = useState(false);
  const timerRef = useRef<number | null>(null);
  const startRef = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, []);

  const clearTimer = () => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    setHolding(false);
  };

  const decimals = spec.decimals ?? 0;

  return (
    <span
      role="button"
      tabIndex={locked ? -1 : 0}
      title={locked ? (isEn ? 'Locked' : 'LOCK中は編集不可') : (isEn ? 'Long-press to enter value' : '長押しで数値を直接入力')}
      onKeyDown={(e) => {
        if (locked) return;
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onOpenInput();
        }
      }}
      onPointerDown={(e) => {
        if (locked || (e.button !== 0 && e.pointerType === 'mouse')) return;
        e.stopPropagation();
        startRef.current = { x: e.clientX, y: e.clientY };
        setHolding(true);
        timerRef.current = window.setTimeout(() => {
          timerRef.current = null;
          setHolding(false);
          onOpenInput();
        }, longPressMs);
      }}
      onPointerMove={(e) => {
        if (!startRef.current || timerRef.current === null) return;
        if (Math.hypot(e.clientX - startRef.current.x, e.clientY - startRef.current.y) > 10) {
          clearTimer();
          startRef.current = null;
        }
      }}
      onPointerUp={() => {
        clearTimer();
        startRef.current = null;
      }}
      onPointerCancel={() => {
        clearTimer();
        startRef.current = null;
      }}
      onContextMenu={(e) => e.preventDefault()}
      className={`relative px-2 py-0.5 rounded-[4px] text-[12px] font-tnum select-none overflow-hidden transition-colors ${
        locked
          ? 'text-[#636B78] cursor-not-allowed'
          : holding
          ? 'bg-[#1A313D] text-[#4FA3C7] cursor-pointer'
          : 'bg-[#0D0F12] text-[#F2F4F7] hover:bg-[#1C2027] cursor-pointer'
      }`}
    >
      {value.toFixed(decimals)} {spec.unit}
      <span
        className="absolute bottom-0 left-0 h-[2px] bg-[#4FA3C7]"
        style={{
          width: holding ? '100%' : '0%',
          transition: holding ? `width ${longPressMs}ms linear` : 'width 80ms linear',
        }}
      />
    </span>
  );
};

const EMPTY_LUFS: LufsMetricsSnapshot = {
  momentaryLufs: -70,
  shortTermLufs: -70,
  integratedLufs: -70,
  lraLu: 0,
  truePeakDb: -70,
  maxTruePeakDb: -70,
  peakDb: -70,
  targetLufs: -14,
};

export const FxPipelineScreen: React.FC<FxPipelineScreenProps> = ({
  activePresetId,
  activePresetName,
  fxPresetCount,
  isModified,
  modules,
  longPressMs,
  isMonitoring,
  onOpenPresetBrowser,
  onUpdatePreset,
  onCreateNewPreset,
  onSaveAsNewPreset,
  onOpenLibrary,
  onAddSection,
  onUpdateSectionLabel,
  onToggleAllExpand,
  onToggleExpand,
  onToggleLock,
  onToggleEnabled,
  onDeleteModule,
  onReorderModules,
  onUpdateParam,
  onUpdateStringParam,
  onLoadIrFile,
  language = 'ja',
}) => {
  const isEn = language === 'en';
  const [presetModalMode, setPresetModalMode] = useState<'new' | 'save' | null>(null);
  const [presetNameInput, setPresetNameInput] = useState('');

  const openPresetModal = (mode: 'new' | 'save') => {
    setPresetModalMode(mode);
    setPresetNameInput(
      mode === 'save' && activePresetName && activePresetName !== 'Direct Wire'
        ? `${activePresetName} Copy`
        : ''
    );
  };

  const submitPresetModal = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const trimmed = presetNameInput.trim();
    if (!trimmed) return;
    if (presetModalMode === 'new') {
      onCreateNewPreset?.(trimmed);
    } else if (presetModalMode === 'save') {
      onSaveAsNewPreset?.(trimmed);
    }
    setPresetModalMode(null);
    setPresetNameInput('');
  };
  const safeModules = useMemo(
    () =>
      (Array.isArray(modules) ? modules : [])
        .filter((m): m is FxModuleState => Boolean(m) && typeof m === 'object' && typeof m.type === 'string')
        .map((m, idx) => ({
          ...m,
          id: typeof m.id === 'string' && m.id ? m.id : `fx_safe_${idx}`,
          enabled: m.enabled !== false,
          locked: Boolean(m.locked),
          expanded: Boolean(m.expanded),
          params: m.params && typeof m.params === 'object' && !Array.isArray(m.params) ? m.params : {},
        })),
    [modules]
  );
  const resolvedModules = useMemo(() => resolveEffectiveModuleStates(safeModules), [safeModules]);
  useEffect(() => {
    if (isMonitoring || typeof getHostBridge()?.getAnalyzerSnapshot !== 'function') {
      return;
    }
    const timer = window.setInterval(() => {
      const snap = getNativeAnalyzerSnapshot();
      if (snap?.gr && typeof snap.gr === 'object') {
        setNativeGrById(snap.gr);
      }
    }, 100);
    return () => window.clearInterval(timer);
  }, [isMonitoring]);

  const anyExpanded = safeModules.some((m) => m.type !== 'Section' && m.expanded);
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [grById, setGrById] = useState<Record<string, number>>({});
  const [nativeGrById, setNativeGrById] = useState<Record<string, number>>({});
  const [mbGrById, setMbGrById] = useState<Record<string, number[]>>({});
  const [levelerDeltaById, setLevelerDeltaById] = useState<Record<string, number>>({});
  const [lufsById, setLufsById] = useState<Record<string, LufsMetricsSnapshot>>({});
  const [corrById, setCorrById] = useState<Record<string, number>>({});
  const [mbSelectedBandById, setMbSelectedBandById] = useState<Record<string, number>>({});
  const [irInfoById, setIrInfoById] = useState<Record<string, IrInfoSnapshot>>({});
  const [editingParam, setEditingParam] = useState<{
    moduleId: string;
    spec: FxParamSpec;
    draft: string;
  } | null>(null);
  const cardRefs = useRef<(HTMLDivElement | null)[]>([]);

  const [pendingDeleteMod, setPendingDeleteMod] = useState<{ id: string; label: string } | null>(null);
  const [detailDef, setDetailDef] = useState<FxDefinition | null>(null);
  const [holdingToggleId, setHoldingToggleId] = useState<string | null>(null);
  const toggleTimerRef = useRef<number | null>(null);

  const cancelToggleHold = () => {
    if (toggleTimerRef.current !== null) {
      window.clearTimeout(toggleTimerRef.current);
      toggleTimerRef.current = null;
    }
    setHoldingToggleId(null);
  };

  const startToggleHold = (id: string, locked: boolean) => {
    if (locked) return;
    cancelToggleHold();
    setHoldingToggleId(id);
    const holdMs = Math.max(250, longPressMs || 350);
    toggleTimerRef.current = window.setTimeout(() => {
      toggleTimerRef.current = null;
      setHoldingToggleId(null);
      onToggleEnabled(id);
      try { navigator.vibrate?.(14); } catch {}
    }, holdMs);
  };
  const titlePressTimerRef = useRef<number | null>(null);
  const titlePressStartRef = useRef<{ x: number; y: number } | null>(null);
  const titleLongPressedRef = useRef(false);

  const clearTitlePress = () => {
    if (titlePressTimerRef.current !== null) {
      window.clearTimeout(titlePressTimerRef.current);
      titlePressTimerRef.current = null;
    }
    titlePressStartRef.current = null;
  };

  const handleTitlePointerDown = (def: FxDefinition | undefined, e: React.PointerEvent) => {
    if (!def) return;
    clearTitlePress();
    titleLongPressedRef.current = false;
    titlePressStartRef.current = { x: e.clientX, y: e.clientY };
    titlePressTimerRef.current = window.setTimeout(() => {
      titlePressTimerRef.current = null;
      titleLongPressedRef.current = true;
      setDetailDef(def);
      try { navigator.vibrate?.(12); } catch {}
    }, 350);
  };

  const handleTitlePointerMove = (e: React.PointerEvent) => {
    if (!titlePressStartRef.current) return;
    if (
      Math.abs(e.clientX - titlePressStartRef.current.x) > 8 ||
      Math.abs(e.clientY - titlePressStartRef.current.y) > 8
    ) {
      clearTitlePress();
    }
  };

  // Refresh IR metadata for any IR Reverb modules
  useEffect(() => {
    const irModules = resolvedModules.filter((r) => !r.isSection && r.module.type === 'IR Reverb');
    if (irModules.length === 0) return;
    const syncIrInfo = () => {
      const next: Record<string, IrInfoSnapshot> = {};
      for (const r of irModules) {
        const info = dspEngine.getIrInfoForModule(r.module.id);
        if (info) next[r.module.id] = info;
      }
      if (Object.keys(next).length > 0) {
        setIrInfoById((prev) => ({ ...prev, ...next }));
      }
    };
    syncIrInfo();
    const timer = window.setTimeout(syncIrInfo, 300);
    return () => window.clearTimeout(timer);
  }, [resolvedModules, isMonitoring]);

  useEffect(() => {
    const grIds = resolvedModules
      .filter((r) => !r.isSection && r.effectivelyEnabled && getFxDefinition(r.module.type)?.hasGrMeter)
      .map((r) => r.module.id);
    const mbIds = resolvedModules
      .filter((r) => !r.isSection && r.effectivelyEnabled && r.module.type === 'Multiband Comp')
      .map((r) => r.module.id);
    const levelerIds = resolvedModules
      .filter((r) => !r.isSection && r.effectivelyEnabled && r.module.type === 'Auto Leveler')
      .map((r) => r.module.id);
    const lufsIds = resolvedModules
      .filter((r) => !r.isSection && r.effectivelyEnabled && r.module.type === 'LUFS Loudness Meter')
      .map((r) => r.module.id);
    const corrIds = resolvedModules
      .filter((r) => !r.isSection && r.effectivelyEnabled && r.module.type === 'Phase Correlation')
      .map((r) => r.module.id);

    if (
      !isMonitoring ||
      (grIds.length === 0 &&
        mbIds.length === 0 &&
        levelerIds.length === 0 &&
        lufsIds.length === 0 &&
        corrIds.length === 0)
    ) {
      setGrById({});
      setMbGrById({});
      setLevelerDeltaById({});
      setLufsById({});
      setCorrById({});
      return;
    }

    const METER_INTERVAL_MS = 60;
    const poll = () => {
      try {
        if (grIds.length > 0) {
          const nextGr: Record<string, number> = {};
          for (const id of grIds) {
            nextGr[id] = dspEngine.getModuleGainReductionDb(id);
          }
          setGrById(nextGr);
        }
        if (mbIds.length > 0) {
          const nextMb: Record<string, number[]> = {};
          for (const id of mbIds) {
            nextMb[id] = dspEngine.getMultibandGr(id);
          }
          setMbGrById(nextMb);
        }
        if (levelerIds.length > 0) {
          const nextLev: Record<string, number> = {};
          for (const id of levelerIds) {
            nextLev[id] = dspEngine.getLevelerDeltaDb(id);
          }
          setLevelerDeltaById(nextLev);
        }
        if (lufsIds.length > 0) {
          const nextLufs: Record<string, LufsMetricsSnapshot> = {};
          for (const id of lufsIds) {
            nextLufs[id] = dspEngine.getLufsMetrics(id);
          }
          setLufsById(nextLufs);
        }
        if (corrIds.length > 0) {
          const nextCorr: Record<string, number> = {};
          for (const id of corrIds) {
            nextCorr[id] = dspEngine.getPhaseCorrelation(id);
          }
          setCorrById(nextCorr);
        }
      } catch {
        // Keep FX UI alive even if analyzer bridge fails
      }
    };
    poll();
    const timerId = window.setInterval(poll, METER_INTERVAL_MS);
    return () => window.clearInterval(timerId);
  }, [resolvedModules, isMonitoring]);

  const handleGripPointerDown = (index: number, e: React.PointerEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragIndex(index);
  };

  const handleGripPointerMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (dragIndex === null) return;
    const pointerY = e.clientY;
    for (let i = 0; i < cardRefs.current.length; i++) {
      const el = cardRefs.current[i];
      if (!el || i === dragIndex) continue;
      const rect = el.getBoundingClientRect();
      const midY = rect.top + rect.height / 2;
      if (i < dragIndex && pointerY < midY) {
        onReorderModules(dragIndex, i);
        setDragIndex(i);
        break;
      } else if (i > dragIndex && pointerY > midY) {
        onReorderModules(dragIndex, i);
        setDragIndex(i);
        break;
      }
    }
  };

  const handleGripPointerUp = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (dragIndex !== null) {
      setDragIndex(null);
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    }
  };

  const commitNumericParam = (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingParam) return;
    const parsed = parseFloat(editingParam.draft);
    if (!Number.isNaN(parsed)) {
      const decimals = editingParam.spec.decimals ?? 0;
      const clamped = clamp(parsed, editingParam.spec.min, editingParam.spec.max);
      onUpdateParam(
        editingParam.moduleId,
        editingParam.spec.key,
        Number(clamped.toFixed(decimals))
      );
    }
    setEditingParam(null);
  };

  const canUpdate = isModified && activePresetId !== null;
  const dspModuleCount = resolvedModules.filter((r) => !r.isSection).length;

  return (
    <div className="flex flex-col gap-2.5 h-full min-h-0">
      {/* 1-Row FX Preset Bar with explicit 更新 button */}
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
          {onSaveAsNewPreset && (
            <button
              type="button"
              onClick={() => openPresetModal('save')}
              className="h-7 px-2 rounded-[4px] bg-[#1C2027] hover:bg-[#232730] border border-[#232730] text-[11px] font-medium text-[#F2F4F7] whitespace-nowrap shrink-0 transition-colors"
            >
              {isEn ? 'Save' : '保存'}
            </button>
          )}
          {onCreateNewPreset && (
            <button
              type="button"
              onClick={() => openPresetModal('new')}
              className="h-7 px-2 rounded-[4px] bg-[#1A313D] hover:bg-[#213E4D] border border-[#4FA3C7] text-[11px] font-medium text-[#F2F4F7] whitespace-nowrap shrink-0 transition-colors"
            >
              {isEn ? '+ New' : '+ 新規'}
            </button>
          )}
          <button
            type="button"
            onClick={onOpenPresetBrowser}
            className="h-7 px-2.5 rounded-[4px] bg-[#1C2027] hover:bg-[#232730] text-[12px] font-medium text-[#4FA3C7] whitespace-nowrap shrink-0 transition-colors"
          >
            {isEn ? `FX List (${fxPresetCount})` : `FX一覧 (${fxPresetCount})`}
          </button>
        </div>
      </div>

      {/* Toolbar */}
      <div className="flex items-center justify-between px-0.5 gap-1.5 shrink-0">
        <span className="text-[12px] font-medium tracking-wide text-[#A1A8B3]">
          EFFECT PIPELINE ({dspModuleCount})
        </span>
        <div className="flex items-center gap-1.5">
          {dspModuleCount > 0 && (
            <button
              type="button"
              onClick={onToggleAllExpand}
              className="h-8 px-2.5 rounded-[4px] bg-[#16191E] hover:bg-[#1C2027] text-[12px] text-[#A1A8B3] hover:text-[#F2F4F7] whitespace-nowrap shrink-0 transition-colors"
            >
              {anyExpanded ? (isEn ? 'Collapse' : '全畳み') : (isEn ? 'Expand' : '全展開')}
            </button>
          )}
          <button
            type="button"
            onClick={onAddSection}
            title={isEn ? 'Add a Section header to toggle following modules together' : '以降のモジュールを一括ON/OFF制御するSectionヘッダーを追加'}
            className="h-8 px-2.5 rounded-[4px] bg-[#1C2027] hover:bg-[#232730] border border-[#232730] text-[12px] text-[#C99E52] flex items-center gap-1 whitespace-nowrap shrink-0 transition-colors"
          >
            <FolderKanban className="w-3.5 h-3.5" />
            <span>Section</span>
          </button>
          <button
            type="button"
            onClick={onOpenLibrary}
            className="h-8 px-2.5 rounded-[4px] bg-[#1A313D] border border-[#4FA3C7] text-[12px] text-[#F2F4F7] flex items-center gap-1 whitespace-nowrap shrink-0"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>{isEn ? 'Add' : '追加'}</span>
          </button>
        </div>
      </div>

      {/* Pipeline Signal Flow List */}
      {safeModules.length === 0 ? (
        <div className="flex-1 bg-[#16191E] rounded-[6px] flex flex-col items-center justify-center p-6 text-center gap-3">
          <p className="text-[13px] text-[#A1A8B3]">
            {isEn ? 'No effect modules in pipeline' : 'エフェクトモジュールがパイプラインにありません'}
          </p>
          <button
            type="button"
            onClick={onOpenLibrary}
            className="h-9 px-4 rounded-[4px] bg-[#1A313D] border border-[#4FA3C7] text-[12px] font-medium text-[#F2F4F7] whitespace-nowrap shrink-0"
          >
            {isEn ? 'Add from Select' : 'Select から追加'}
          </button>
        </div>
      ) : (
        <div className="flex-1 min-h-0 overflow-y-auto flex flex-col gap-2 pb-2">
          {resolvedModules.map((resolved, idx) => {
            const mod = resolved.module;
            const isDragging = dragIndex === idx;

            // Control Section Header Card
            if (resolved.isSection) {
              return (
                <div
                  key={mod.id}
                  ref={(el) => {
                    cardRefs.current[idx] = el;
                  }}
                  className={`rounded-[4px] border-l-2 transition-colors ${
                    mod.enabled
                      ? 'border-l-[#C99E52] bg-[#1C2027]'
                      : 'border-l-[#636B78] bg-[#14171C]'
                  } ${isDragging ? 'outline outline-1 outline-[#4FA3C7]' : ''}`}
                >
                  <div className="min-h-[40px] px-2 py-1 flex items-center justify-between gap-1.5">
                    <div className="flex items-center gap-1.5 min-w-0 flex-1">
                      <button
                        type="button"
                        aria-label={isEn ? 'Drag to reorder' : 'ドラッグして並び替え'}
                        onPointerDown={(e) => handleGripPointerDown(idx, e)}
                        onPointerMove={handleGripPointerMove}
                        onPointerUp={handleGripPointerUp}
                        onPointerCancel={handleGripPointerUp}
                        className="w-7 h-7 flex items-center justify-center text-[#636B78] hover:text-[#F2F4F7] cursor-grab active:cursor-grabbing touch-none shrink-0"
                      >
                        <GripVertical className="w-4 h-4" />
                      </button>

                      <FolderKanban
                        className={`w-3.5 h-3.5 shrink-0 ${
                          mod.enabled ? 'text-[#C99E52]' : 'text-[#636B78]'
                        }`}
                      />

                      <input
                        type="text"
                        aria-label={isEn ? 'Section name' : 'Section名'}
                        value={mod.sectionLabel ?? 'Section'}
                        onChange={(e) => onUpdateSectionLabel(mod.id, e.target.value)}
                        className={`min-w-0 flex-1 bg-transparent border-b border-transparent focus:border-[#4FA3C7] text-[12px] font-medium outline-none px-1 py-0.5 ${
                          mod.enabled ? 'text-[#F2F4F7]' : 'text-[#636B78]'
                        }`}
                      />

                      <span className="text-[10px] font-tnum text-[#636B78] shrink-0">
                        {resolved.sectionChildCount}ch
                      </span>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        disabled={mod.locked}
                        onPointerDown={() => startToggleHold(mod.id, mod.locked)}
                        onPointerUp={cancelToggleHold}
                        onPointerLeave={cancelToggleHold}
                        onPointerCancel={cancelToggleHold}
                        onContextMenu={(e) => e.preventDefault()}
                        title={mod.locked ? (isEn ? 'Locked' : 'ロック中のため切替不可') : (isEn ? 'Long-press to toggle Section' : '長押しでこのSection配下を一括ON/OFF')}
                        className={`h-7 px-2.5 rounded-[4px] text-[11px] font-tnum whitespace-nowrap shrink-0 transition-colors select-none ${
                          mod.locked
                            ? 'bg-[#16191E] border border-[#232730] text-[#636B78] opacity-60 cursor-not-allowed'
                            : holdingToggleId === mod.id
                            ? 'bg-[#2B2316] border border-[#C99E52] text-[#F2F4F7]'
                            : mod.enabled
                            ? 'bg-[#2B2316] border border-[#C99E52] text-[#C99E52]'
                            : 'bg-[#16191E] border border-[#232730] text-[#636B78]'
                        }`}
                      >
                        {mod.enabled ? 'SEC ON' : 'SEC OFF'}
                      </button>

                      <button
                        type="button"
                        aria-label={isEn ? 'Delete Section' : 'Sectionを削除'}
                        onClick={() => setPendingDeleteMod({ id: mod.id, label: mod.sectionLabel || 'Section' })}
                        className="w-7 h-7 rounded-[4px] flex items-center justify-center text-[#636B78] hover:text-[#F2F4F7] hover:bg-[#16191E] shrink-0"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                </div>
              );
            }

            const def = getFxDefinition(mod.type);
            const activeInDsp = resolved.effectivelyEnabled && isMonitoring;
            const analyzerActive =
              resolved.effectivelyEnabled &&
              (isMonitoring || typeof getHostBridge()?.getAnalyzerSnapshot === 'function');
            const modGrDb = activeInDsp ? (grById[mod.id] ?? 0) : (analyzerActive ? (nativeGrById[mod.id] ?? 0) : 0);
            const grWidthPct = Math.min(100, (modGrDb / 12) * 100);
            const lufsMetrics = lufsById[mod.id] ?? EMPTY_LUFS;
            const phaseCorr = corrById[mod.id] ?? 1.0;

            return (
              <div
                key={mod.id}
                ref={(el) => {
                  cardRefs.current[idx] = el;
                }}
                className={`rounded-[4px] transition-colors ${
                  resolved.sectionOwnerId ? 'ml-2 border-l-2 border-l-[#2B313C]' : ''
                } ${
                  isDragging
                    ? 'bg-[#1C2027] outline outline-1 outline-[#4FA3C7]'
                    : 'bg-[#16191E]'
                } ${resolved.sectionBypassed ? 'opacity-65' : ''}`}
              >
                {/* Module Header */}
                <div className="min-h-[44px] px-2 py-1.5 flex items-center justify-between gap-1.5">
                  <div className="flex items-center gap-1.5 min-w-0 flex-1">
                    <button
                      type="button"
                      aria-label={isEn ? 'Drag to reorder' : 'ドラッグして並び替え'}
                      onPointerDown={(e) => handleGripPointerDown(idx, e)}
                      onPointerMove={handleGripPointerMove}
                      onPointerUp={handleGripPointerUp}
                      onPointerCancel={handleGripPointerUp}
                      className="w-7 h-8 flex items-center justify-center text-[#636B78] hover:text-[#F2F4F7] cursor-grab active:cursor-grabbing touch-none shrink-0"
                    >
                      <GripVertical className="w-4 h-4" />
                    </button>

                    <button
                      type="button"
                      onPointerDown={(e) => handleTitlePointerDown(def, e)}
                      onPointerMove={handleTitlePointerMove}
                      onPointerUp={clearTitlePress}
                      onPointerCancel={clearTitlePress}
                      onContextMenu={(e) => e.preventDefault()}
                      onClick={() => {
                        if (titleLongPressedRef.current) {
                          titleLongPressedRef.current = false;
                          return;
                        }
                        onToggleExpand(mod.id);
                      }}
                      className="flex items-center gap-1.5 min-w-0 flex-1 text-left py-1 select-none"
                    >
                      <span
                        className={`text-[13px] font-medium truncate ${
                          resolved.effectivelyEnabled ? 'text-[#F2F4F7]' : 'text-[#636B78]'
                        }`}
                      >
                        {mod.type}
                      </span>
                      {resolved.totalOfType > 1 && (
                        <span className="px-1 py-0.5 rounded-[3px] bg-[#0D0F12] text-[10px] font-tnum text-[#4FA3C7] shrink-0">
                          #{resolved.instanceOrdinal}
                        </span>
                      )}
                      {resolved.sectionBypassed && (
                        <span className="text-[10px] font-tnum text-[#C99E52] shrink-0">
                          SEC OFF
                        </span>
                      )}
                      {mod.expanded ? (
                        <ChevronUp className="w-3.5 h-3.5 text-[#636B78] shrink-0" />
                      ) : (
                        <ChevronDown className="w-3.5 h-3.5 text-[#636B78] shrink-0" />
                      )}
                    </button>
                  </div>

                  {/* Trailing Header Controls */}
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => onToggleLock(mod.id)}
                      className={`h-7 px-2 rounded-[4px] text-[11px] font-tnum flex items-center gap-1 whitespace-nowrap shrink-0 transition-colors ${
                        mod.locked
                          ? 'bg-[#2B2316] border border-[#C99E52] text-[#C99E52]'
                          : 'bg-[#1C2027] text-[#636B78] hover:text-[#A1A8B3]'
                      }`}
                    >
                      {mod.locked ? <Lock className="w-3 h-3" /> : <Unlock className="w-3 h-3" />}
                      <span>LOCK</span>
                    </button>

                    <button
                      type="button"
                      disabled={mod.locked}
                      title={mod.locked ? (isEn ? 'Locked' : 'ロック中のためON/OFF切替不可') : (isEn ? 'Long-press to toggle ON/OFF' : '長押しでON/OFFを切り替え')}
                      onPointerDown={() => startToggleHold(mod.id, mod.locked)}
                      onPointerUp={cancelToggleHold}
                      onPointerLeave={cancelToggleHold}
                      onPointerCancel={cancelToggleHold}
                      onContextMenu={(e) => e.preventDefault()}
                      className={`h-7 px-2.5 rounded-[4px] border text-[11px] font-tnum whitespace-nowrap shrink-0 transition-colors select-none ${
                        mod.locked
                          ? 'bg-[#16191E] border-[#232730] text-[#636B78] opacity-60 cursor-not-allowed'
                          : holdingToggleId === mod.id
                          ? 'bg-[#2B2316] border-[#C99E52] text-[#C99E52]'
                          : mod.enabled
                          ? resolved.sectionBypassed
                            ? 'bg-[#1C2027] border-[#636B78] text-[#A1A8B3]'
                            : 'bg-[#1A313D] border-[#4FA3C7] text-[#F2F4F7]'
                          : 'bg-[#1C2027] border-[#232730] text-[#636B78]'
                      }`}
                    >
                      {mod.enabled ? 'ON' : 'OFF'}
                    </button>

                    <button
                      type="button"
                      aria-label={isEn ? `Delete ${mod.type}` : `${mod.type} を削除`}
                      onClick={() => setPendingDeleteMod({ id: mod.id, label: mod.type })}
                      className="w-7 h-7 rounded-[4px] flex items-center justify-center text-[#636B78] hover:text-[#F2F4F7] hover:bg-[#1C2027] shrink-0"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {/* Expanded Parameter Sliders, Analyzers, IR Loader & 5-Band Multiband Controls */}
                {mod.expanded && def && (
                  <div className="px-3 pb-3 pt-2.5 border-t border-[#232730] flex flex-col gap-3">
                    {/* Auto Leveler Signed Gain Delta Meter */}
                    {mod.type === 'AutoLeveler' && (() => {
                      const deltaDb = activeInDsp ? (levelerDeltaById[mod.id] ?? 0) : 0;
                      const norm = clamp(deltaDb / 18, -1, 1);
                      return (
                        <div className="flex flex-col gap-1">
                          <div className="flex items-center justify-between text-[11px] font-tnum">
                            <span className="text-[#636B78]">LEVELER GAIN</span>
                            <span className={deltaDb < -0.1 ? 'text-[#C99E52]' : 'text-[#4FA3C7]'}>
                              {activeInDsp
                                ? `${deltaDb >= 0 ? '+' : ''}${deltaDb.toFixed(1)} dB`
                                : '+0.0 dB'}
                            </span>
                          </div>
                          <div className="relative h-1.5 w-full bg-[#0D0F12] rounded-[2px] overflow-hidden">
                            <div className="absolute left-1/2 top-0 bottom-0 w-px bg-[#636B78]/60" />
                            <div
                              className={`absolute top-0 bottom-0 transition-all duration-75 ${
                                norm < 0 ? 'bg-[#C99E52]' : 'bg-[#4FA3C7]'
                              }`}
                              style={{
                                left: `${norm >= 0 ? 50 : 50 + norm * 50}%`,
                                width: `${Math.abs(norm) * 50}%`,
                              }}
                            />
                          </div>
                        </div>
                      );
                    })()}

                    {/* Standard GR Meter (skipped for Auto Leveler and Multiband Comp which have dedicated meters) */}
                    {def.hasGrMeter &&
                      mod.type !== 'AutoLeveler' &&
                      mod.type !== 'MultibandCompressor' && (
                        <div className="flex flex-col gap-1">
                          <div className="flex items-center justify-between text-[11px] font-tnum">
                            <span className="text-[#636B78]">GAIN REDUCTION</span>
                            <span className="text-[#C99E52]">
                              {activeInDsp ? `-${modGrDb.toFixed(1)} dB` : '0.0 dB'}
                            </span>
                          </div>
                          <div className="h-1.5 w-full bg-[#0D0F12] rounded-[2px] overflow-hidden flex justify-end">
                            <div
                              className="h-full bg-[#C99E52] transition-[width] duration-75"
                              style={{ width: `${activeInDsp ? grWidthPct : 0}%` }}
                            />
                          </div>
                        </div>
                      )}

                    {/* ITU-R BS.1770-4 / EBU R128 LUFS Loudness Meter */}
                    {mod.type === 'LUFS Loudness Meter' && (
                      <div className="flex flex-col gap-2 p-2 bg-[#0D0F12] rounded-[4px] border border-[#232730]">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[10px] font-tnum tracking-wide text-[#636B78]">
                            ITU-R BS.1770-4 / EBU R128 (4x TP)
                          </span>
                          <button
                            type="button"
                            onClick={() => dspEngine.resetLufsMeter(mod.id)}
                            className="h-6 px-2 rounded-[3px] bg-[#16191E] border border-[#232730] text-[10px] font-tnum text-[#A1A8B3] hover:text-[#F2F4F7] flex items-center gap-1 transition-colors"
                          >
                            <RotateCcw className="w-2.5 h-2.5" />
                            <span>Reset</span>
                          </button>
                        </div>

                        <div className="grid grid-cols-3 gap-1.5 font-tnum">
                          <div className="p-1.5 rounded-[3px] bg-[#16191E] flex flex-col">
                            <span className="text-[9px] text-[#636B78]">INTEGRATED</span>
                            <span
                              className={`text-[13px] font-semibold ${
                                activeInDsp && lufsMetrics.integratedLufs > lufsMetrics.targetLufs
                                  ? 'text-[#C99E52]'
                                  : 'text-[#4FA3C7]'
                              }`}
                            >
                              {activeInDsp && lufsMetrics.integratedLufs > -69.5
                                ? `${lufsMetrics.integratedLufs.toFixed(1)}`
                                : '---'}
                              <span className="text-[9px] text-[#636B78] ml-0.5">LUFS</span>
                            </span>
                          </div>
                          <div className="p-1.5 rounded-[3px] bg-[#16191E] flex flex-col">
                            <span className="text-[9px] text-[#636B78]">LRA</span>
                            <span className="text-[13px] font-semibold text-[#F2F4F7]">
                              {activeInDsp ? lufsMetrics.lraLu.toFixed(1) : '---'}
                              <span className="text-[9px] text-[#636B78] ml-0.5">LU</span>
                            </span>
                          </div>
                          <div className="p-1.5 rounded-[3px] bg-[#16191E] flex flex-col">
                            <span className="text-[9px] text-[#636B78]">MAX TRUE PEAK</span>
                            <span
                              className={`text-[13px] font-semibold ${
                                activeInDsp && lufsMetrics.maxTruePeakDb >= -1.0
                                  ? 'text-[#C99E52]'
                                  : 'text-[#F2F4F7]'
                              }`}
                            >
                              {activeInDsp && lufsMetrics.maxTruePeakDb > -69.5
                                ? `${lufsMetrics.maxTruePeakDb.toFixed(1)}`
                                : '---'}
                              <span className="text-[9px] text-[#636B78] ml-0.5">dBTP</span>
                            </span>
                          </div>
                        </div>

                        <div className="flex items-center justify-between text-[11px] font-tnum">
                          <span className="text-[#636B78]">
                            M (400ms) / ST ({mod.params.window ?? 3}s)
                          </span>
                          <span className="text-[#A1A8B3]">
                            {activeInDsp
                              ? `${lufsMetrics.momentaryLufs.toFixed(1)} / ${lufsMetrics.shortTermLufs.toFixed(1)} LUFS`
                              : '--- / --- LUFS'}
                          </span>
                        </div>
                        <div className="flex items-center justify-between text-[11px] font-tnum">
                          <span className="text-[#636B78]">INST TP / SAMPLE PK</span>
                          <span className="text-[#A1A8B3]">
                            {activeInDsp
                              ? `${lufsMetrics.truePeakDb.toFixed(1)} dBTP · ${lufsMetrics.peakDb.toFixed(1)} dBFS`
                              : '--- · ---'}
                          </span>
                        </div>

                        <div className="relative h-1.5 w-full bg-[#16191E] rounded-[2px] overflow-hidden">
                          <div
                            className={`h-full transition-[width] duration-75 ${
                              lufsMetrics.shortTermLufs > lufsMetrics.targetLufs
                                ? 'bg-[#C99E52]'
                                : 'bg-[#4FA3C7]'
                            }`}
                            style={{
                              width: `${
                                activeInDsp
                                  ? clamp(((lufsMetrics.shortTermLufs + 60) / 60) * 100, 0, 100)
                                  : 0
                              }%`,
                            }}
                          />
                          <div
                            className="absolute top-0 bottom-0 w-px bg-[#F2F4F7]/70"
                            style={{
                              left: `${clamp(((lufsMetrics.targetLufs + 60) / 60) * 100, 0, 100)}%`,
                            }}
                          />
                        </div>
                      </div>
                    )}

                    {/* Phase Correlation Bar */}
                    {mod.type === 'Phase Correlation' && (
                      <div className="flex flex-col gap-1.5 p-2 bg-[#0D0F12] rounded-[4px] border border-[#232730]">
                        <div className="flex items-center justify-between text-[11px] font-tnum">
                          <span className="text-[#636B78]">L/R CORRELATION</span>
                          <span className={phaseCorr < 0 ? 'text-[#C99E52]' : 'text-[#4FA3C7]'}>
                            {activeInDsp
                              ? `${phaseCorr >= 0 ? '+' : ''}${phaseCorr.toFixed(2)}`
                              : '+1.00'}
                          </span>
                        </div>
                        <div className="relative h-1.5 w-full bg-[#16191E] rounded-[2px] overflow-hidden">
                          <div className="absolute left-1/2 top-0 bottom-0 w-px bg-[#636B78]/60" />
                          <div
                            className={`absolute top-0 bottom-0 transition-all duration-75 ${
                              phaseCorr < 0 ? 'bg-[#C99E52]' : 'bg-[#4FA3C7]'
                            }`}
                            style={{
                              left: `${phaseCorr >= 0 ? 50 : 50 + phaseCorr * 50}%`,
                              width: `${Math.abs(phaseCorr) * 50}%`,
                            }}
                          />
                        </div>
                      </div>
                    )}

                    {/* Stereo Meter Goniometer Canvas */}
                    {mod.type === 'StereoMeter' && (
                      <StereoGoniometerCanvas
                        moduleId={mod.id}
                        active={analyzerActive}
                        scalePct={mod.params.scale ?? 100}
                        persistencePct={mod.params.persistence ?? 65}
                      />
                    )}

                    {/* Oscilloscope Canvas */}
                    {mod.type === 'Oscilloscope' && (
                      <OscilloscopeCanvas
                        moduleId={mod.id}
                        active={analyzerActive}
                        timebaseMs={mod.params.displayTime ?? mod.params.timebase ?? 12}
                        vScalePct={(mod.params.displayLevel ?? 1) * 100}
                        triggerMode={Math.round(mod.params.triggerMode ?? 0)}
                        triggerLevel={mod.params.triggerLevel ?? 0}
                        triggerEdge={Math.round(mod.params.triggerEdge ?? 0)}
                        verticalOffset={mod.params.verticalOffset ?? 0}
                      />
                    )}

                    {/* Spectrum Analyzer Before/After Canvas */}
                    {mod.type === 'SpectrumAnalyzer' && (
                      <SpectrumAnalyzerCanvas
                        moduleId={mod.id}
                        active={analyzerActive}
                        smoothingPct={mod.params.smoothing ?? 75}
                        showBefore={(mod.params.showBefore ?? 1) >= 0.5}
                        peakHold={(mod.params.peakHold ?? 1) >= 0.5}
                        dBRange={mod.params.dBRange ?? -96}
                        points={mod.params.points ?? 12}
                      />
                    )}

                    {/* Real-time Frequency Response / Transfer / Tube Curve Graph */}
                    {mod.type === 'TubeSimulator' ? (
                      <TubeSimulatorHud params={mod.params} modId={mod.id} active={analyzerActive} />
                    ) : mod.type === 'Compressor' || mod.type === 'Expander' || mod.type === 'Gate' ? (
                      <DynamicsTransferGraph
                        mode={mod.type}
                        params={mod.params}
                        grDb={modGrDb}
                        active={analyzerActive}
                      />
                    ) : mod.type === 'FiveBandPEQ' || mod.type === 'FifteenBandPEQ' ? (
                      <FiveBandPeqGraph
                        params={mod.params}
                        locked={mod.locked}
                        language={language}
                        bandCount={mod.type === 'FifteenBandPEQ' ? 15 : 5}
                        onUpdateParam={(key, value) => onUpdateParam(mod.id, key, value)}
                      />
                    ) : (
                      mod.type === 'LoPassFilter' ||
                      mod.type === 'HiPassFilter' ||
                      mod.type === 'BandPassFilter' ||
                      mod.type === 'NarrowRange' ||
                      mod.type === 'TiltEQ' ||
                      mod.type === 'ToneControl' ||
                      mod.type === 'FifteenBandGEQ' ||
                      mod.type === 'FiveBandDynamicEQ' ||
                      mod.type === 'EarphoneCableSim' ||
                      mod.type === 'LoudnessEqualizer' ||
                      mod.type === 'CombFilter' ||
                      mod.type === 'TonalBalanceEQ' ||
                      mod.type === 'PhaseSelectEQ'
                    ) ? (
                      <EqResponseGraph type={mod.type} params={mod.params} />
                    ) : (
                      mod.type === 'Saturation' ||
                      mod.type === 'HardClipping' ||
                      mod.type === 'HarmonicDistortion' ||
                      mod.type === 'DynamicSaturation' ||
                      mod.type === 'MultibandSaturation' ||
                      mod.type === 'Exciter' ||
                      mod.type === 'SubSynth'
                    ) ? (
                      <SaturationGraph type={mod.type} params={mod.params} />
                    ) : (
                      mod.type === 'AutoLeveler' ||
                      mod.type === 'MultibandCompressor' ||
                      mod.type === 'MultibandExpander' ||
                      mod.type === 'MultibandTransient' ||
                      mod.type === 'PowerAmpSag' ||
                      mod.type === 'TransientShaper' ||
                      mod.type === 'AMRadioSimulator' ||
                      mod.type === 'FMRadioSimulator' ||
                      mod.type === 'SWRadioSimulator' ||
                      mod.type === 'TVAudioSimulator' ||
                      mod.type === 'DSD64IMDSimulator' ||
                      mod.type === 'VinylSimulator' ||
                      mod.type === 'ClickRemover' ||
                      mod.type === 'ClipRestorer' ||
                      mod.type === 'HumRemover' ||
                      mod.type === 'IRReverb'
                    ) ? (
                      <SpecialtyGraph type={mod.type} params={mod.params} />
                    ) : (
                      hasFxModuleGraph(mod.type) && (
                        <FxModuleGraph type={mod.type} params={mod.params} />
                      )
                    )}

                    {/* IR Reverb WAV Loader & Envelope Preview */}
                    {(mod.type === 'IRReverb' || mod.type === 'CrosstalkCancellation') && (() => {
                      const irInfo = irInfoById[mod.id] ?? dspEngine.getIrInfoForModule(mod.id);
                      const displayName =
                        irInfo?.name ?? mod.irFileName ?? (mod.type === 'IRReverb' ? 'Built-in Studio FDN IR' : 'CTC · 4ch LL/LR/RL/RR');
                      const envelope = irInfo?.envelope ?? [];
                      return (
                        <div className="flex flex-col gap-2 p-2 bg-[#0D0F12] rounded-[4px] border border-[#232730]">
                          <div className="flex items-center justify-between gap-2">
                            <div className="min-w-0 flex-1">
                              <div className="text-[11px] font-medium text-[#F2F4F7] truncate">
                                {displayName}
                              </div>
                              <div className="text-[10px] font-tnum text-[#636B78]">
                                {irInfo
                                  ? `${(irInfo.sampleRate / 1000).toFixed(1)}kHz · ${irInfo.channels}ch · ${irInfo.durationSec.toFixed(2)}s`
                                  : mod.type === 'CrosstalkCancellation' ? '≤ 4096 samples' : (isEn ? 'Default FDN IR (initialized on playback)' : '既定FDN生成IR (再生開始で初期化)')}
                              </div>
                            </div>
                            <label
                              className={`h-7 px-2.5 rounded-[4px] border text-[11px] font-medium flex items-center gap-1 whitespace-nowrap shrink-0 transition-colors ${
                                mod.locked
                                  ? 'bg-[#16191E] border-[#232730] text-[#636B78] cursor-not-allowed'
                                  : 'bg-[#1A313D] border-[#4FA3C7] text-[#F2F4F7] hover:bg-[#224152] cursor-pointer'
                              }`}
                            >
                              <Upload className="w-3 h-3" />
                              <span>{isEn ? 'Load IR (.wav)' : 'IR読込 (.wav)'}</span>
                              <input
                                type="file"
                                accept=".wav,audio/wav,audio/*"
                                disabled={mod.locked}
                                className="hidden"
                                onChange={(e) => {
                                  const f = e.target.files?.[0];
                                  e.target.value = '';
                                  if (!f) return;
                                  void onLoadIrFile(mod.id, f).then((info) => {
                                    if (info) {
                                      setIrInfoById((prev) => ({ ...prev, [mod.id]: info }));
                                    }
                                  });
                                }}
                              />
                            </label>
                          </div>

                          {envelope.length > 0 && (
                            <div className="h-9 w-full bg-[#16191E] rounded-[3px] px-1 py-1 flex items-end gap-[1px]">
                              {envelope.map((v, barIdx) => (
                                <div
                                  key={barIdx}
                                  className="flex-1 bg-[#4FA3C7]/75 rounded-t-[1px]"
                                  style={{ height: `${Math.max(4, Math.round(v * 100))}%` }}
                                />
                              ))}
                            </div>
                          )}
                        </div>
                      );
                    })()}

                    {/* Dedicated Official EffeTune Matrix Routing Grid */}
                    {mod.type === 'Matrix' ? (
                      (() => {
                        const mx = mod.stringParams?.mx ?? mod.stringParams?.matrixRoutes ?? '0011';
                        // 2x2 cell state: 0 = off, 1 = active (+1), 2 = phase invert (-1)
                        const grid: number[][] = [
                          [0, 0],
                          [0, 0],
                        ];
                        let idx = 0;
                        while (idx < mx.length) {
                          let inv = false;
                          if (mx[idx] === 'p') {
                            inv = true;
                            idx++;
                          }
                          if (idx + 1 >= mx.length) break;
                          const inCh = parseInt(mx[idx], 16);
                          const outCh = parseInt(mx[idx + 1], 16);
                          if (!Number.isNaN(inCh) && !Number.isNaN(outCh) && inCh >= 0 && inCh < 2 && outCh >= 0 && outCh < 2) {
                            grid[inCh][outCh] = inv ? 2 : 1;
                          }
                          idx += 2;
                        }
                        const encodeGrid = (g: number[][]): string => {
                          let out = '';
                          for (let i = 0; i < 2; i++) {
                            for (let o = 0; o < 2; o++) {
                              if (g[i][o] === 1) out += `${i.toString(16)}${o.toString(16)}`;
                              else if (g[i][o] === 2) out += `p${i.toString(16)}${o.toString(16)}`;
                            }
                          }
                          return out;
                        };
                        const setMx = (next: string) => {
                          if (mod.locked || !onUpdateStringParam) return;
                          onUpdateStringParam(mod.id, 'mx', next);
                        };
                        const cycleCell = (inCh: number, outCh: number) => {
                          if (mod.locked || !onUpdateStringParam) return;
                          const nextGrid = grid.map((r) => [...r]);
                          nextGrid[inCh][outCh] = (nextGrid[inCh][outCh] + 1) % 3;
                          setMx(encodeGrid(nextGrid));
                        };
                        const isEn = language === 'en';
                        return (
                          <div className="flex flex-col gap-2.5">
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-[11px] font-medium text-[#4FA3C7]">
                                {isEn ? 'CHANNEL ROUTING MATRIX (mx)' : 'チャンネルルーティング (mx)'}
                              </span>
                              <span className="px-1.5 py-0.5 rounded-[3px] border border-[#232730] bg-[#0D0F12] text-[10px] font-mono text-[#E2E6EC]">
                                {mx || (isEn ? '(mute)' : '(ミュート)')}
                              </span>
                            </div>
                            <div className="grid grid-cols-3 gap-1.5 text-[11px] font-tnum">
                              <div className="flex items-center justify-center text-[#636B78] text-[10px]">
                                IN \ OUT
                              </div>
                              <div className="flex items-center justify-center text-[#A1A8B3] font-medium">
                                Out L
                              </div>
                              <div className="flex items-center justify-center text-[#A1A8B3] font-medium">
                                Out R
                              </div>
                              {[0, 1].map((inCh) => (
                                <React.Fragment key={inCh}>
                                  <div className="flex items-center justify-center text-[#A1A8B3] font-medium">
                                    {inCh === 0 ? 'In L' : 'In R'}
                                  </div>
                                  {[0, 1].map((outCh) => {
                                    const state = grid[inCh][outCh];
                                    return (
                                      <button
                                        key={`${inCh}-${outCh}`}
                                        type="button"
                                        disabled={mod.locked}
                                        onClick={() => cycleCell(inCh, outCh)}
                                        className={`h-8 rounded-[3px] border font-mono text-[12px] transition-colors ${
                                          state === 1
                                            ? 'bg-[#4FA3C7]/20 border-[#4FA3C7] text-[#F2F4F7]'
                                            : state === 2
                                            ? 'bg-[#D97757]/20 border-[#D97757] text-[#F2F4F7]'
                                            : 'bg-[#0D0F12] border-[#232730] text-[#636B78] hover:border-[#4FA3C7]/50'
                                        } ${mod.locked ? 'opacity-60 cursor-not-allowed' : ''}`}
                                        title={
                                          state === 1
                                            ? isEn ? 'Active (click to invert phase)' : '有効（タップで位相反転）'
                                            : state === 2
                                            ? isEn ? 'Phase inverted (click to mute)' : '位相反転（タップで無効）'
                                            : isEn ? 'Off (click to enable)' : '無効（タップで有効）'
                                        }
                                      >
                                        {state === 1 ? '+' : state === 2 ? 'Ø' : '—'}
                                      </button>
                                    );
                                  })}
                                </React.Fragment>
                              ))}
                            </div>
                            <div className="flex flex-wrap gap-1.5">
                              {[
                                { label: isEn ? 'Stereo' : 'ステレオ', val: '0011' },
                                { label: isEn ? 'Swap L/R' : 'L/R入替', val: '0110' },
                                { label: isEn ? 'Mono' : 'モノラル', val: '00011011' },
                                { label: isEn ? 'Invert' : '両相反転', val: 'p00p11' },
                              ].map((preset) => (
                                <button
                                  key={preset.val}
                                  type="button"
                                  disabled={mod.locked}
                                  onClick={() => setMx(preset.val)}
                                  className={`h-6 px-2 rounded-[3px] border text-[10px] transition-colors ${
                                    mx === preset.val
                                      ? 'bg-[#4FA3C7]/15 border-[#4FA3C7] text-[#4FA3C7]'
                                      : 'bg-[#0D0F12] border-[#232730] text-[#A1A8B3] hover:text-[#F2F4F7] hover:border-[#4FA3C7]'
                                  } ${mod.locked ? 'opacity-60 cursor-not-allowed' : ''}`}
                                >
                                  {preset.label}
                                </button>
                              ))}
                            </div>
                          </div>
                        );
                      })()
                    ) : mod.type === 'Multiband Comp' ? (
                      (() => {
                        const resolvedMb = resolveMultiband5Params(mod.params);
                        const bandGrs = activeInDsp
                          ? (mbGrById[mod.id] ?? [0, 0, 0, 0, 0])
                          : [0, 0, 0, 0, 0];
                        const selIdx = mbSelectedBandById[mod.id] ?? 0;
                        const bandNum = selIdx + 1;
                        const activeBand = resolvedMb.bands[selIdx];

                        const globalKeys = ['xover1', 'xover2', 'xover3', 'xover4', 'outputGain'];
                        const globalSpecs = def.params.filter((p) => globalKeys.includes(p.key));
                        const bandSpecs = def.params.filter(
                          (p) => p.key.startsWith(`b${bandNum}_`) && p.unit !== 'sw'
                        );

                        const readResolvedValue = (spec: FxParamSpec): number => {
                          if (spec.key === 'xover1') return resolvedMb.xover[0];
                          if (spec.key === 'xover2') return resolvedMb.xover[1];
                          if (spec.key === 'xover3') return resolvedMb.xover[2];
                          if (spec.key === 'xover4') return resolvedMb.xover[3];
                          if (spec.key === 'outputGain') return resolvedMb.outputGainDb;
                          if (spec.key.endsWith('_thresh')) return activeBand.threshold;
                          if (spec.key.endsWith('_ratio')) return activeBand.ratio;
                          if (spec.key.endsWith('_atk')) return activeBand.attack;
                          if (spec.key.endsWith('_rel')) return activeBand.release;
                          if (spec.key.endsWith('_knee')) return activeBand.knee;
                          if (spec.key.endsWith('_gain')) return activeBand.gain;
                          return mod.params[spec.key] ?? spec.defaultValue;
                        };

                        const renderSliderRow = (spec: FxParamSpec) => {
                          const val = readResolvedValue(spec);
                          const pct = ((val - spec.min) / (spec.max - spec.min)) * 100;
                          const decimals = spec.decimals ?? 0;
                          return (
                            <div key={spec.key} className="flex flex-col gap-1">
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-[12px] text-[#A1A8B3]">{spec.label}</span>
                                <FxNumericReadout isEn={isEn}
                                  spec={spec}
                                  value={val}
                                  locked={mod.locked}
                                  longPressMs={longPressMs}
                                  onOpenInput={() =>
                                    setEditingParam({
                                      moduleId: mod.id,
                                      spec,
                                      draft: val.toFixed(decimals),
                                    })
                                  }
                                />
                              </div>
                              <LongPressRangeSlider
                                min={spec.min}
                                max={spec.max}
                                step={spec.step}
                                value={val}
                                disabled={mod.locked}
                                onChange={(nextVal) => onUpdateParam(mod.id, spec.key, nextVal)}
                              />
                            </div>
                          );
                        };

                        return (
                          <div className="flex flex-col gap-3">
                            {/* 5-Band Selector + Live Per-Band GR Meters */}
                            <div className="grid grid-cols-5 gap-1">
                              {MULTIBAND_BAND_LABELS.map((label, bIdx) => {
                                const isSelected = bIdx === selIdx;
                                const isBandActive = resolvedMb.bands[bIdx].active;
                                const bGr = bandGrs[bIdx] ?? 0;
                                const bGrPct = Math.min(100, (bGr / 12) * 100);
                                return (
                                  <button
                                    key={label}
                                    type="button"
                                    onClick={() =>
                                      setMbSelectedBandById((prev) => ({
                                        ...prev,
                                        [mod.id]: bIdx,
                                      }))
                                    }
                                    className={`p-1.5 rounded-[4px] border text-left transition-colors flex flex-col gap-1 ${
                                      isSelected
                                        ? 'bg-[#1A313D] border-[#4FA3C7]'
                                        : 'bg-[#0D0F12] border-[#232730] hover:bg-[#1C2027]'
                                    } ${!isBandActive ? 'opacity-50' : ''}`}
                                  >
                                    <div className="flex items-center justify-between gap-0.5">
                                      <span className="text-[10px] font-medium text-[#F2F4F7] truncate">
                                        {label}
                                      </span>
                                    </div>
                                    <span className="text-[10px] font-tnum text-[#C99E52]">
                                      -{bGr.toFixed(1)}dB
                                    </span>
                                    <div className="h-1 w-full bg-[#16191E] rounded-[1px] overflow-hidden flex justify-end">
                                      <div
                                        className="h-full bg-[#C99E52] transition-[width] duration-75"
                                        style={{ width: `${bGrPct}%` }}
                                      />
                                    </div>
                                  </button>
                                );
                              })}
                            </div>

                            {/* Selected Band Header + Active Switch */}
                            <div className="p-2.5 rounded-[4px] bg-[#0D0F12] border border-[#232730] flex flex-col gap-2.5">
                              <div className="flex items-center justify-between">
                                <span className="text-[11px] font-medium text-[#4FA3C7]">
                                  {MULTIBAND_BAND_LABELS[selIdx]} DYNAMICS
                                </span>
                                <button
                                  type="button"
                                  disabled={mod.locked}
                                  onClick={() =>
                                    onUpdateParam(
                                      mod.id,
                                      `b${bandNum}_active`,
                                      activeBand.active ? 0 : 1
                                    )
                                  }
                                  className={`h-6 px-2 rounded-[3px] border text-[10px] font-tnum transition-colors ${
                                    mod.locked
                                      ? 'bg-[#16191E] border-[#232730] text-[#636B78] cursor-not-allowed'
                                      : activeBand.active
                                      ? 'bg-[#1A313D] border-[#4FA3C7] text-[#F2F4F7]'
                                      : 'bg-[#16191E] border-[#232730] text-[#636B78]'
                                  }`}
                                >
                                  {activeBand.active ? 'BAND ON' : 'BYPASS'}
                                </button>
                              </div>
                              {bandSpecs.map((spec) => renderSliderRow(spec))}
                            </div>

                            {/* Crossover Frequencies & Master Output Gain */}
                            <div className="flex flex-col gap-2.5 pt-1 border-t border-[#232730]/70">
                              <span className="text-[10px] font-tnum tracking-wide text-[#636B78]">
                                LR4 CROSSOVER & OUTPUT
                              </span>
                              {globalSpecs.map((spec) => renderSliderRow(spec))}
                            </div>
                          </div>
                        );
                      })()
                    ) : mod.type === '15Band GEQ' ? (
                      (() => {
                        const preSpec = def.params[0];
                        const preVal = mod.params.preGain ?? 0;
                        const prePct = ((preVal - preSpec.min) / (preSpec.max - preSpec.min)) * 100;
                        const handleResetFlat = () => {
                          if (mod.locked) return;
                          onUpdateParam(mod.id, 'preGain', 0);
                          for (let b = 0; b < 15; b++) {
                            if (Math.abs(mod.params[`g${b}`] ?? 0) > 1e-4) {
                              onUpdateParam(mod.id, `g${b}`, 0);
                            }
                          }
                        };
                        return (
                          <div className="flex flex-col gap-3">
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-[11px] font-medium text-[#4FA3C7]">
                                ISO 2/3-OCTAVE 15-BAND GEQ (±12 dB)
                              </span>
                              <button
                                type="button"
                                disabled={mod.locked}
                                onClick={handleResetFlat}
                                className={`h-6 px-2 rounded-[3px] border text-[10px] font-tnum flex items-center gap-1 transition-colors ${
                                  mod.locked
                                    ? 'bg-[#16191E] border-[#232730] text-[#636B78] cursor-not-allowed'
                                    : 'bg-[#0D0F12] border-[#232730] text-[#A1A8B3] hover:text-[#F2F4F7] hover:border-[#4FA3C7]'
                                }`}
                              >
                                <RotateCcw className="w-2.5 h-2.5" />
                                <span>Flat</span>
                              </button>
                            </div>

                            {/* Pre-Gain Slider */}
                            <div className="flex flex-col gap-1">
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-[12px] text-[#A1A8B3]">{preSpec.label}</span>
                                <FxNumericReadout isEn={isEn}
                                  spec={preSpec}
                                  value={preVal}
                                  locked={mod.locked}
                                  longPressMs={longPressMs}
                                  onOpenInput={() =>
                                    setEditingParam({
                                      moduleId: mod.id,
                                      spec: preSpec,
                                      draft: preVal.toFixed(1),
                                    })
                                  }
                                />
                              </div>
                              <LongPressRangeSlider
                                min={preSpec.min}
                                max={preSpec.max}
                                step={preSpec.step}
                                value={preVal}
                                disabled={mod.locked}
                                onChange={(nextVal) => onUpdateParam(mod.id, 'preGain', nextVal)}
                              />
                            </div>

                            {/* 15-Band Vertical Fader Bank */}
                            <div className="overflow-x-auto pb-1">
                              <div className="grid grid-cols-15 gap-1 min-w-[420px] p-2 rounded-[4px] bg-[#0D0F12] border border-[#232730]">
                                {GEQ15_LABELS.map((freqLbl, bIdx) => {
                                  const key = `g${bIdx}`;
                                  const gVal = mod.params[key] ?? 0;
                                  const normPct = ((gVal + 12) / 24) * 100;
                                  const barTop = gVal >= 0 ? 50 - (gVal / 12) * 50 : 50;
                                  const barHeight = (Math.abs(gVal) / 12) * 50;
                                  const bandSpec = def.params[bIdx + 1];
                                  return (
                                    <div
                                      key={key}
                                      className="flex flex-col items-center gap-1 select-none"
                                    >
                                      <button
                                        type="button"
                                        disabled={mod.locked}
                                        onClick={() => {
                                          if (!mod.locked && bandSpec) {
                                            setEditingParam({
                                              moduleId: mod.id,
                                              spec: bandSpec,
                                              draft: gVal.toFixed(1),
                                            });
                                          }
                                        }}
                                        onDoubleClick={() => {
                                          if (!mod.locked) onUpdateParam(mod.id, key, 0);
                                        }}
                                        title={`${freqLbl} Hz: クリックで数値入力 / ダブルクリックで0dB`}
                                        className={`text-[9px] font-tnum leading-none tabular-nums ${
                                          Math.abs(gVal) < 0.05
                                            ? 'text-[#636B78]'
                                            : gVal > 0
                                            ? 'text-[#4FA3C7]'
                                            : 'text-[#C99E52]'
                                        }`}
                                      >
                                        {gVal > 0 ? `+${gVal.toFixed(1)}` : gVal.toFixed(1)}
                                      </button>
                                      <div className="relative w-5 h-24 flex items-center justify-center">
                                        <div className="relative w-1 h-full bg-[#1C2027] rounded-[1px] overflow-hidden">
                                          <div className="absolute left-0 right-0 top-1/2 h-[1px] bg-[#636B78]/60" />
                                          <div
                                            className={`absolute left-0 right-0 ${
                                              mod.locked
                                                ? 'bg-[#636B78]'
                                                : gVal >= 0
                                                ? 'bg-[#4FA3C7]'
                                                : 'bg-[#C99E52]'
                                            }`}
                                            style={{
                                              top: `${barTop}%`,
                                              height: `${barHeight}%`,
                                            }}
                                          />
                                        </div>
                                        <div
                                          className={`pointer-events-none absolute w-3 h-1.5 rounded-[1px] border ${
                                            mod.locked
                                              ? 'bg-[#232730] border-[#636B78]'
                                              : 'bg-[#F2F4F7] border-[#0D0F12]'
                                          }`}
                                          style={{
                                            bottom: `calc(${Math.max(0, Math.min(100, normPct))}% - 3px)`,
                                          }}
                                        />
                                        <input
                                          type="range"
                                          aria-label={`${freqLbl} Hz`}
                                          min={-12}
                                          max={12}
                                          step={0.2}
                                          value={gVal}
                                          disabled={mod.locked}
                                          onChange={(e) =>
                                            onUpdateParam(mod.id, key, parseFloat(e.target.value))
                                          }
                                          onDoubleClick={() => {
                                            if (!mod.locked) onUpdateParam(mod.id, key, 0);
                                          }}
                                          className="absolute w-24 h-5 -rotate-90 opacity-0 cursor-pointer disabled:cursor-not-allowed"
                                        />
                                      </div>
                                      <span className="text-[9px] font-tnum text-[#A1A8B3] leading-none">
                                        {freqLbl}
                                      </span>
                                    </div>
                                  );
                                })}
                              </div>
                            </div>
                          </div>
                        );
                      })()
                    ) : (
                      def.params.map((spec) => {
                        const val = mod.params[spec.key] ?? spec.defaultValue;
                        const pct = ((val - spec.min) / (spec.max - spec.min)) * 100;
                        const decimals = spec.decimals ?? 0;

                        if (spec.options && spec.options.length > 0) {
                          const activeIdx = optionIndex(mod.type, spec.key, spec.options, val);
                          return (
                            <div key={spec.key} className="flex flex-col gap-1.5">
                              <span className="text-[12px] text-[#A1A8B3]">{spec.label}</span>
                              <div
                                className={`grid gap-1 ${
                                  spec.options.length === 2
                                    ? 'grid-cols-2'
                                    : spec.options.length === 3
                                    ? 'grid-cols-3'
                                    : spec.options.length === 4
                                    ? 'grid-cols-4'
                                    : 'grid-cols-3 sm:grid-cols-5'
                                }`}
                              >
                                {spec.options.map((optLabel, optIdx) => {
                                  const isSel = activeIdx === optIdx;
                                  return (
                                    <button
                                      key={optLabel}
                                      type="button"
                                      disabled={mod.locked}
                                      onClick={() => onUpdateParam(mod.id, spec.key, optionValue(mod.type, spec.key, optLabel, optIdx))}
                                      className={`h-7 px-1.5 rounded-[4px] border text-[11px] font-tnum truncate transition-colors ${
                                        mod.locked
                                          ? 'bg-[#16191E] border-[#232730] text-[#636B78] cursor-not-allowed'
                                          : isSel
                                          ? 'bg-[#1A313D] border-[#4FA3C7] text-[#F2F4F7]'
                                          : 'bg-[#0D0F12] border-[#232730] text-[#A1A8B3] hover:text-[#F2F4F7]'
                                      }`}
                                    >
                                      {optLabel}
                                    </button>
                                  );
                                })}
                              </div>
                            </div>
                          );
                        }

                        if (spec.unit === 'φ') {
                          const inverted = val >= 0.5;
                          return (
                            <div key={spec.key} className="flex items-center justify-between gap-2">
                              <span className="text-[12px] text-[#A1A8B3]">{spec.label}</span>
                              <button
                                type="button"
                                disabled={mod.locked}
                                onClick={() => onUpdateParam(mod.id, spec.key, inverted ? 0 : 1)}
                                className={`h-7 px-2.5 rounded-[4px] border text-[11px] font-tnum whitespace-nowrap shrink-0 transition-colors ${
                                  mod.locked
                                    ? 'bg-[#16191E] border-[#232730] text-[#636B78] cursor-not-allowed'
                                    : inverted
                                    ? 'bg-[#2B2316] border-[#C99E52] text-[#C99E52]'
                                    : 'bg-[#0D0F12] border-[#232730] text-[#A1A8B3] hover:text-[#F2F4F7]'
                                }`}
                              >
                                {inverted ? '180° INVERT' : '0° NORMAL'}
                              </button>
                            </div>
                          );
                        }

                        if (spec.unit === 'sw') {
                          const isOn = val >= 0.5;
                          return (
                            <div key={spec.key} className="flex items-center justify-between gap-2">
                              <span className="text-[12px] text-[#A1A8B3]">{spec.label}</span>
                              <button
                                type="button"
                                disabled={mod.locked}
                                onClick={() => onUpdateParam(mod.id, spec.key, isOn ? 0 : 1)}
                                className={`h-7 px-2.5 rounded-[4px] border text-[11px] font-tnum whitespace-nowrap shrink-0 transition-colors ${
                                  mod.locked
                                    ? 'bg-[#16191E] border-[#232730] text-[#636B78] cursor-not-allowed'
                                    : isOn
                                    ? 'bg-[#1A313D] border-[#4FA3C7] text-[#F2F4F7]'
                                    : 'bg-[#0D0F12] border-[#232730] text-[#636B78] hover:text-[#A1A8B3]'
                                }`}
                              >
                                {isOn ? 'ON' : 'OFF'}
                              </button>
                            </div>
                          );
                        }

                        return (
                          <div key={spec.key} className="flex flex-col gap-1">
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-[12px] text-[#A1A8B3]">{spec.label}</span>
                              <FxNumericReadout isEn={isEn}
                                spec={spec}
                                value={val}
                                locked={mod.locked}
                                longPressMs={longPressMs}
                                onOpenInput={() =>
                                  setEditingParam({
                                    moduleId: mod.id,
                                    spec,
                                    draft: val.toFixed(decimals),
                                  })
                                }
                              />
                            </div>
                            <LongPressRangeSlider
                              min={spec.min}
                              max={spec.max}
                              step={spec.step}
                              value={val}
                              disabled={mod.locked}
                              onChange={(nextVal) => onUpdateParam(mod.id, spec.key, nextVal)}
                            />
                          </div>
                        );
                      })
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* FX Parameter Direct Numeric Input Dialog */}
      {editingParam && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 px-4"
          onClick={() => setEditingParam(null)}
        >
          <form
            onClick={(e) => e.stopPropagation()}
            onSubmit={commitNumericParam}
            className="w-full max-w-[320px] bg-[#16191E] border border-[#232730] rounded-[6px] p-4"
          >
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-[13px] font-medium text-[#F2F4F7]">
                {isEn ? `${editingParam.spec.label} Input` : `${editingParam.spec.label} 数値入力`}
              </h3>
              <span className="text-[12px] font-tnum text-[#636B78]">
                {editingParam.spec.min} – {editingParam.spec.max} {editingParam.spec.unit}
              </span>
            </div>
            <input
              autoFocus
              type="number"
              step="any"
              value={editingParam.draft}
              onChange={(e) =>
                setEditingParam((prev) => (prev ? { ...prev, draft: e.target.value } : null))
              }
              onFocus={(e) => e.target.select()}
              className="w-full h-11 px-3 bg-[#0D0F12] border border-[#232730] focus:border-[#4FA3C7] rounded-[4px] font-tnum text-[14px] text-[#F2F4F7] outline-none"
            />
            <div className="flex items-center justify-end gap-2 mt-4">
              <button
                type="button"
                onClick={() => setEditingParam(null)}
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

      {/* Delete Confirmation Modal */}
      {pendingDeleteMod && (
        <div
          className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4"
          onClick={() => setPendingDeleteMod(null)}
        >
          <div
            className="w-full max-w-sm bg-[#16191E] border border-[#232730] rounded-[6px] p-4 flex flex-col gap-3"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="text-[14px] font-semibold text-[#F2F4F7]">
              {isEn ? 'Confirm Effect Deletion' : 'エフェクトの削除確認'}
            </h3>
            <p className="text-[13px] text-[#A1A8B3]">
              {isEn ? `Delete "${pendingDeleteMod.label}"?` : `「${pendingDeleteMod.label}」を削除しますか？`}
            </p>
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setPendingDeleteMod(null)}
                className="h-9 px-3 rounded-[4px] bg-[#1C2027] text-[12px] text-[#A1A8B3] hover:text-[#F2F4F7]"
              >
                {isEn ? 'Cancel' : 'キャンセル'}
              </button>
              <button
                type="button"
                onClick={() => {
                  onDeleteModule(pendingDeleteMod.id);
                  setPendingDeleteMod(null);
                }}
                className="h-9 px-3.5 rounded-[4px] border border-[#C95C5C] bg-[#3A1E1E] text-[12px] font-medium text-[#F2F4F7]"
              >
                {isEn ? 'Delete' : '削除する'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Full Description Modal */}
      {detailDef && (
        <div
          className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4"
          onClick={() => setDetailDef(null)}
        >
          <div
            className="w-full max-w-md bg-[#16191E] border border-[#232730] rounded-[6px] p-4 flex flex-col gap-3"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <h3 className="text-[15px] font-semibold text-[#F2F4F7]">
                  {detailDef.type}
                </h3>
                <div className="text-[11px] text-[#4FA3C7] mt-0.5">
                  {detailDef.category}
                </div>
              </div>
              <button
                type="button"
                aria-label={isEn ? 'Close' : '閉じる'}
                onClick={() => setDetailDef(null)}
                className="w-8 h-8 rounded-[4px] flex items-center justify-center text-[#A1A8B3] hover:bg-[#1C2027] hover:text-[#F2F4F7] shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-[13px] leading-relaxed text-[#F2F4F7] whitespace-pre-wrap">
              {isEn ? detailDef.description : (detailDef.descriptionJa ?? detailDef.description)}
            </p>
            <div className="flex justify-end pt-1">
              <button
                type="button"
                onClick={() => setDetailDef(null)}
                className="h-9 px-3.5 rounded-[4px] bg-[#1C2027] text-[12px] text-[#F2F4F7]"
              >
                {isEn ? 'Close' : '閉じる'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* New / Save Current FX Preset Modal */}
      {presetModalMode && (
        <div
          className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4"
          onClick={() => setPresetModalMode(null)}
        >
          <form
            onSubmit={submitPresetModal}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm bg-[#16191E] border border-[#232730] rounded-[6px] p-4 flex flex-col gap-3"
          >
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-[14px] font-semibold text-[#F2F4F7]">
                {presetModalMode === 'new'
                  ? isEn
                    ? 'New FX Preset'
                    : 'FXプリセット新規作成'
                  : isEn
                  ? 'Save Current FX Chain'
                  : '現在の構成をプリセット保存'}
              </h3>
              <button
                type="button"
                aria-label={isEn ? 'Close' : '閉じる'}
                onClick={() => setPresetModalMode(null)}
                className="w-7 h-7 rounded-[4px] flex items-center justify-center text-[#A1A8B3] hover:bg-[#1C2027] hover:text-[#F2F4F7]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-[12px] text-[#A1A8B3] leading-snug">
              {presetModalMode === 'new'
                ? isEn
                  ? 'Creates a new empty FX chain preset and switches to it.'
                  : '空の新しいFXチェーンプリセットを作成して切り替えます。'
                : isEn
                ? `Saves the current pipeline (${dspModuleCount} effects) as a new Custom preset.`
                : `現在のパイプライン（${dspModuleCount}個）を新しいカスタムプリセットとして保存します。`}
            </p>
            <input
              type="text"
              autoFocus
              value={presetNameInput}
              onChange={(e) => setPresetNameInput(e.target.value)}
              placeholder={isEn ? 'Preset name...' : 'プリセット名を入力...'}
              className="w-full h-9 px-3 bg-[#0D0F12] border border-[#232730] focus:border-[#4FA3C7] rounded-[4px] text-[13px] text-[#F2F4F7] placeholder:text-[#636B78] outline-none"
            />
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setPresetModalMode(null)}
                className="h-8 px-3 rounded-[4px] bg-[#1C2027] text-[12px] text-[#A1A8B3] hover:text-[#F2F4F7]"
              >
                {isEn ? 'Cancel' : 'キャンセル'}
              </button>
              <button
                type="submit"
                disabled={!presetNameInput.trim()}
                className={`h-8 px-3.5 rounded-[4px] text-[12px] font-medium ${
                  presetNameInput.trim()
                    ? 'bg-[#1A313D] border border-[#4FA3C7] text-[#F2F4F7]'
                    : 'bg-[#1C2027] text-[#636B78] cursor-not-allowed'
                }`}
              >
                {presetModalMode === 'new'
                  ? isEn
                    ? 'Create'
                    : '作成'
                  : isEn
                  ? 'Save'
                  : '保存'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
