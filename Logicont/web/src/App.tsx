import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Sliders,
  Layers,
  PlusCircle,
  Settings as SettingsIcon,
  Play,
  Pause,
  SkipBack,
  SkipForward,
} from 'lucide-react';
import type {
  AbSlot,
  AppSettings,
  ChannelMode,
  EqBand,
  EqFirTapCount,
  EqPhaseMode,
  EqPreset,
  FxPreset,
  PipelineSlotState,
  TabId,
} from './types/dsp';
import { DEFAULT_BANDS, STOCK_EQ_PRESETS, STOCK_FX_PRESETS } from './data/stockPresets';
import { createFxModuleFromType } from './data/fxCatalog';
import { normalizeEqFilterType } from './audio/biquadMath';
import { normalizeEqPhaseMode, normalizeEqTapCount } from './audio/linearPhaseEq';
import {
  dspEngine,
  type AudioFilePlaybackSnapshot,
  type DspParamsSnapshot,
  type IrInfoSnapshot,
  type MonitorSourceType,
} from './audio/dspEngine';
import { downloadBinaryFile } from './audio/audioEncoders';
import {
  renderAudioFileOffline,
  type OfflineExportOptions,
  type OfflineExportProgress,
  type OfflineExportResult,
} from './audio/offlineRenderer';
import {
  downloadJsonFile,
  downloadTextFile,
  parseImportedPresetFile,
  serializeBundleToJson,
  serializeBundleToTxt,
  serializeEqPresetToJson,
  serializeEqPresetToTxt,
  serializeFxPresetToJson,
  serializeFxPresetToTxt,
  serializePipelineToEffeTuneJson,
} from './utils/presetIo';
import { EqScreen } from './components/EqScreen';
import { FxPipelineScreen } from './components/FxPipelineScreen';
import { FxLibraryScreen } from './components/FxLibraryScreen';
import { SettingsScreen } from './components/SettingsScreen';
import {
  formatTimecode,
  type PlaylistRepeatMode,
  type PlaylistTrack,
} from './components/AudioPlayerExportPanel';
import { PresetBrowserSheet } from './components/PresetBrowserSheet';
import {
  notifyHostDspState,
  notifyHostSettings,
  readHostEnvironmentInfo,
} from './bridge/hostBridge';

const STORAGE_KEY = 'acoustic_dsp_console_v1';

function cloneBands(bands: EqBand[]): EqBand[] {
  return bands.map((b) => ({ ...b }));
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

function detectHostConnected(): boolean {
  return Boolean(readHostEnvironmentInfo().hostConnected);
}

function formatKhz(hz: number): string {
  const khz = hz / 1000;
  return Number.isInteger(khz) ? `${khz}kHz` : `${Number(khz.toFixed(1))}kHz`;
}

function cleanAudioDeviceLabel(rawLabel: string): string {
  return rawLabel
    .replace(/^(Default|既定)\s*[-–:]\s*/i, '')
    .replace(/\s*\([^)]*\)\s*$/g, '')
    .trim();
}

function makeInitialSlotA(): PipelineSlotState {
  const fx = STOCK_FX_PRESETS[0]; // Analog Tube Headphone Stage
  return {
    preGainDb: 0,
    preGainLocked: false,
    eqLocked: false,
    chMode: 'L+R',
    eqPhaseMode: 'linear',
    eqTapCount: 4097,
    lastEditedChannel: 'L',
    bandsL: cloneBands(DEFAULT_BANDS),
    bandsR: cloneBands(DEFAULT_BANDS),
    selectedBandIndex: 0,
    activeEqPresetId: null,
    activeEqPresetName: 'Flat (Default)',
    eqModified: false,
    modules: fx ? fx.modules.map((m) => ({ ...m, params: { ...m.params } })) : [],
    activeFxPresetId: fx?.id ?? null,
    activeFxPresetName: fx?.name ?? 'Direct Wire',
    fxModified: false,
  };
}

function makeInitialSlotB(): PipelineSlotState {
  const fx = STOCK_FX_PRESETS[1] ?? STOCK_FX_PRESETS[0];
  return {
    preGainDb: 0,
    preGainLocked: false,
    eqLocked: false,
    chMode: 'L+R',
    eqPhaseMode: 'linear',
    eqTapCount: 4097,
    lastEditedChannel: 'L',
    bandsL: cloneBands(DEFAULT_BANDS),
    bandsR: cloneBands(DEFAULT_BANDS),
    selectedBandIndex: 0,
    activeEqPresetId: null,
    activeEqPresetName: 'Flat (Default)',
    eqModified: false,
    modules: fx ? fx.modules.map((m) => ({ ...m, params: { ...m.params } })) : [],
    activeFxPresetId: fx?.id ?? null,
    activeFxPresetName: fx?.name ?? 'Direct Wire',
    fxModified: false,
  };
}

interface PersistedState {
  eqPresets: EqPreset[];
  fxPresets: FxPreset[];
  slotA: PipelineSlotState;
  slotB: PipelineSlotState;
  abSlot: AbSlot;
  dspEnabled: boolean;
  eqEnabled?: boolean;
  fxEnabled?: boolean;
  settings: AppSettings;
}

function sanitizeBands(raw: unknown, fallback: EqBand[]): EqBand[] {
  if (!Array.isArray(raw) || raw.length === 0) return fallback;
  const valid = raw.filter(
    (b): b is EqBand =>
      Boolean(b) &&
      typeof b === 'object' &&
      typeof (b as EqBand).freqHz === 'number' &&
      Number.isFinite((b as EqBand).freqHz) &&
      typeof (b as EqBand).gainDb === 'number' &&
      Number.isFinite((b as EqBand).gainDb) &&
      typeof (b as EqBand).q === 'number' &&
      Number.isFinite((b as EqBand).q)
  );
  return valid.length > 0 ? valid : fallback;
}

function migrateSlot(
  raw: Partial<PipelineSlotState> | undefined,
  fallback: PipelineSlotState
): PipelineSlotState {
  if (!raw || typeof raw !== 'object') return fallback;
  const bandsL = sanitizeBands(raw.bandsL, fallback.bandsL);
  const bandsR = sanitizeBands(raw.bandsR, fallback.bandsR);
  const modules = Array.isArray(raw.modules)
    ? raw.modules
        .filter((m) => Boolean(m) && typeof m === 'object' && typeof m.type === 'string')
        .map((m, idx) => {
          const safeParams: Record<string, number> = {};
          if (m.params && typeof m.params === 'object' && !Array.isArray(m.params)) {
            for (const [k, v] of Object.entries(m.params)) {
              const num = Number(v);
              if (Number.isFinite(num)) safeParams[k] = num;
            }
          }
          return {
            ...m,
            id: typeof m.id === 'string' && m.id.trim() ? m.id : `fx_${idx}_${Date.now()}`,
            enabled: m.enabled !== false,
            locked: Boolean(m.locked),
            expanded: Boolean(m.expanded),
            params: safeParams,
          };
        })
    : fallback.modules;
  const chMode: ChannelMode =
    raw.chMode === 'L' || raw.chMode === 'R' || raw.chMode === 'L+R' ? raw.chMode : fallback.chMode;
  return {
    ...fallback,
    ...raw,
    preGainDb: typeof raw.preGainDb === 'number' && Number.isFinite(raw.preGainDb) ? raw.preGainDb : fallback.preGainDb,
    preGainDbL: typeof raw.preGainDbL === 'number' && Number.isFinite(raw.preGainDbL)
      ? raw.preGainDbL
      : (typeof raw.preGainDb === 'number' && Number.isFinite(raw.preGainDb) ? raw.preGainDb : fallback.preGainDb),
    preGainDbR: typeof raw.preGainDbR === 'number' && Number.isFinite(raw.preGainDbR)
      ? raw.preGainDbR
      : (typeof raw.preGainDb === 'number' && Number.isFinite(raw.preGainDb) ? raw.preGainDb : fallback.preGainDb),
    selectedBandIndex:
      typeof raw.selectedBandIndex === 'number' && Number.isFinite(raw.selectedBandIndex)
        ? raw.selectedBandIndex
        : fallback.selectedBandIndex,
    chMode,
    eqPhaseMode: 'linear',
    eqTapCount: normalizeEqTapCount(raw.eqTapCount),
    bandsL,
    bandsR,
    modules,
    eqLocked: typeof raw.eqLocked === 'boolean' ? raw.eqLocked : false,
    lastEditedChannel: raw.lastEditedChannel === 'R' ? 'R' : 'L',
  };
}

function buildCleanSlotForStorage(
  slot: PipelineSlotState,
  eqPresets: EqPreset[],
  fxPresets: FxPreset[]
): PipelineSlotState {
  let result = slot;
  if (slot.eqModified && slot.activeEqPresetId) {
    const eq = eqPresets.find((p) => p.id === slot.activeEqPresetId);
    if (eq) {
      const eqPreL = eq.preGainDbL ?? eq.preGainDb;
      const eqPreR = eq.preGainDbR ?? eq.preGainDb;
      if (eq.targetChannel === 'L') {
        result = {
          ...result,
          preGainDb: slot.preGainLocked ? slot.preGainDb : eqPreL,
          preGainDbL: slot.preGainLocked ? (slot.preGainDbL ?? slot.preGainDb) : eqPreL,
          chMode: 'L',
          lastEditedChannel: 'L',
          bandsL: cloneBands(eq.bandsL),
          eqModified: false,
        };
      } else if (eq.targetChannel === 'R') {
        const rBands = cloneBands(eq.bandsR ?? eq.bandsL);
        result = {
          ...result,
          preGainDb: slot.preGainLocked ? slot.preGainDb : eqPreR,
          preGainDbR: slot.preGainLocked ? (slot.preGainDbR ?? slot.preGainDb) : eqPreR,
          chMode: 'R',
          lastEditedChannel: 'R',
          bandsR: rBands,
          eqModified: false,
        };
      } else {
        const hasSeparateR = eq.bandsR !== null;
        result = {
          ...result,
          preGainDb: slot.preGainLocked ? slot.preGainDb : eqPreL,
          preGainDbL: slot.preGainLocked ? (slot.preGainDbL ?? slot.preGainDb) : eqPreL,
          preGainDbR: slot.preGainLocked ? (slot.preGainDbR ?? slot.preGainDb) : eqPreR,
          chMode: hasSeparateR ? 'L' : 'L+R',
          lastEditedChannel: 'L',
          bandsL: cloneBands(eq.bandsL),
          bandsR: cloneBands(eq.bandsR ?? eq.bandsL),
          eqModified: false,
        };
      }
    }
  }
  if (result.fxModified && result.activeFxPresetId) {
    const fx = fxPresets.find((p) => p.id === result.activeFxPresetId);
    if (fx) {
      result = {
        ...result,
        modules: fx.modules.map((m) => ({
          ...m,
          id: `fx_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          params: { ...m.params },
        })),
        fxModified: false,
      };
    }
  }
  return result;
}

function loadInitialState(): PersistedState {
  const defaults: PersistedState = {
    eqPresets: STOCK_EQ_PRESETS,
    fxPresets: STOCK_FX_PRESETS,
    slotA: makeInitialSlotA(),
    slotB: makeInitialSlotB(),
    abSlot: 'A',
    dspEnabled: true,
    eqEnabled: true,
    fxEnabled: true,
    settings: {
      sampleRateHz: 48000,
      longPressMs: 400,
      persistentNotification: true,
      language: 'ja',
      audioBufferMs: 150,
    },
  };

  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<PersistedState> | null;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return defaults;
    const rawLongPress = parsed.settings?.longPressMs;
    const validLongPress: 250 | 400 | 600 =
      rawLongPress === 250 || rawLongPress === 400 || rawLongPress === 600 ? rawLongPress : 400;
    const rawSr = parsed.settings?.sampleRateHz;
    const validSampleRate: AppSettings['sampleRateHz'] = 48000; const _ignoredSr: unknown =
      rawSr === 'auto' ||
      rawSr === 44100 ||
      rawSr === 48000 ||
      rawSr === 88200 ||
      rawSr === 96000 ||
      rawSr === 192000
        ? rawSr
        : 'auto';
    const validEqPresets = Array.isArray(parsed.eqPresets)
      ? parsed.eqPresets.filter(
          (p): p is EqPreset =>
            Boolean(p) && typeof p === 'object' && typeof p.name === 'string' && Array.isArray(p.bandsL) && p.bandsL.length > 0
        )
      : defaults.eqPresets;
    const validFxPresets = Array.isArray(parsed.fxPresets)
      ? parsed.fxPresets.filter(
          (p): p is FxPreset =>
            Boolean(p) && typeof p === 'object' && typeof p.name === 'string' && Array.isArray(p.modules)
        )
      : defaults.fxPresets;

    return {
      eqPresets: validEqPresets,
      fxPresets: validFxPresets.length > 0 ? validFxPresets : defaults.fxPresets,
      slotA: migrateSlot(parsed.slotA, defaults.slotA),
      slotB: migrateSlot(parsed.slotB, defaults.slotB),
      abSlot: parsed.abSlot === 'B' ? 'B' : 'A',
      dspEnabled: typeof parsed.dspEnabled === 'boolean' ? parsed.dspEnabled : true,
      eqEnabled:
        typeof parsed.eqEnabled === 'boolean'
          ? parsed.eqEnabled
          : typeof parsed.dspEnabled === 'boolean'
            ? parsed.dspEnabled
            : true,
      fxEnabled:
        typeof parsed.fxEnabled === 'boolean'
          ? parsed.fxEnabled
          : typeof parsed.dspEnabled === 'boolean'
            ? parsed.dspEnabled
            : true,
      settings: {
        sampleRateHz: 48000,
        longPressMs: validLongPress,
        persistentNotification:
          typeof parsed.settings?.persistentNotification === 'boolean'
            ? parsed.settings.persistentNotification
            : true,
        language: parsed.settings?.language === 'en' ? 'en' : 'ja',
        audioBufferMs: ([100, 150, 200, 300, 400] as const).includes(parsed.settings?.audioBufferMs as 100 | 150 | 200 | 300 | 400)
          ? (parsed.settings!.audioBufferMs as 100 | 150 | 200 | 300 | 400)
          : 150,
      },
    };
  } catch {
    return defaults;
  }
}

function bandsMatch(a: EqBand[], b: EqBand[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const ba = a[i];
    const bb = b[i];
    if ((ba.type ?? 'PK') !== (bb.type ?? 'PK')) return false;
    if ((ba.enabled ?? true) !== (bb.enabled ?? true)) return false;
    if (Math.abs(ba.freqHz - bb.freqHz) > 0.05) return false;
    if (Math.abs(ba.gainDb - bb.gainDb) > 0.01) return false;
    if (Math.abs(ba.q - bb.q) > 0.005) return false;
  }
  return true;
}

function fxModulesMatch(a: FxModuleState[], b: FxModuleState[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const ma = a[i];
    const mb = b[i];
    if (ma.type !== mb.type) return false;
    if (ma.enabled !== mb.enabled) return false;
    if ((ma.sectionLabel ?? '') !== (mb.sectionLabel ?? '')) return false;
    const keys = new Set([...Object.keys(ma.params || {}), ...Object.keys(mb.params || {})]);
    for (const k of keys) {
      const va = ma.params?.[k];
      const vb = mb.params?.[k];
      if (typeof va === 'number' && typeof vb === 'number') {
        if (Math.abs(va - vb) > 1e-4) return false;
      } else if (va !== vb) {
        return false;
      }
    }
  }
  return true;
}

export default function App() {
  const initial = useMemo(() => loadInitialState(), []);

  const [activeTab, setActiveTab] = useState<TabId>('eq');
  const [abSlot, setAbSlot] = useState<AbSlot>(initial.abSlot);
  const [eqEnabled, setEqEnabled] = useState<boolean>(initial.eqEnabled ?? initial.dspEnabled);
  const [fxEnabled, setFxEnabled] = useState<boolean>(initial.fxEnabled ?? initial.dspEnabled);
  const dspEnabled = eqEnabled || fxEnabled;
  const [holdingMasterBtn, setHoldingMasterBtn] = useState<'eq' | 'fx' | null>(null);
  const masterHoldTimerRef = useRef<number | null>(null);

  const cancelMasterHold = () => {
    if (masterHoldTimerRef.current !== null) {
      window.clearTimeout(masterHoldTimerRef.current);
      masterHoldTimerRef.current = null;
    }
    setHoldingMasterBtn(null);
  };

  const startMasterHold = (target: 'eq' | 'fx') => {
    cancelMasterHold();
    setHoldingMasterBtn(target);
    const holdMs = Math.max(250, settings.longPressMs || 350);
    masterHoldTimerRef.current = window.setTimeout(() => {
      masterHoldTimerRef.current = null;
      setHoldingMasterBtn(null);
      if (target === 'eq') setEqEnabled((v) => !v);
      else setFxEnabled((v) => !v);
      try { navigator.vibrate?.(14); } catch {}
    }, holdMs);
  };
  const [slotA, setSlotA] = useState<PipelineSlotState>(initial.slotA);
  const [slotB, setSlotB] = useState<PipelineSlotState>(initial.slotB);
  const [eqPresets, setEqPresets] = useState<EqPreset[]>(initial.eqPresets);
  const [fxPresets, setFxPresets] = useState<FxPreset[]>(initial.fxPresets);
  const [settings, setSettings] = useState<AppSettings>(initial.settings);

  const [browserKind, setBrowserKind] = useState<'eq' | 'fx' | null>(null);
  const [monitorSource, setMonitorSource] = useState<{
    type: MonitorSourceType;
    fileName: string | null;
  }>({ type: 'off', fileName: null });
  const [feedbackMsg, setFeedbackMsg] = useState<{ text: string; isError?: boolean } | null>(null);

  const [envRouteDisplay, setEnvRouteDisplay] = useState<string>(() => {
    const hostInfo = readHostEnvironmentInfo();
    const sr = hostInfo.sampleRateHz ?? dspEngine.probeEnvironmentSampleRate();
    if (hostInfo.routeLabel) {
      return hostInfo.routeLabel;
    }
    const isAndroid = typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent);
    return isAndroid ? 'Android Audio' : 'System Audio';
  });
  const [shizukuConnected, setShizukuConnected] = useState<boolean>(() =>
    detectHostConnected()
  );

  // Batch 4: Playlist, Playback Transport & Offline Export State
  const [playlist, setPlaylist] = useState<PlaylistTrack[]>([]);
  const [activeTrackIndex, setActiveTrackIndex] = useState<number>(-1);
  const [repeatMode, setRepeatMode] = useState<PlaylistRepeatMode>('all');
  const [playbackSnap, setPlaybackSnap] = useState<AudioFilePlaybackSnapshot>(() =>
    dspEngine.getPlaybackSnapshot()
  );
  const [isExporting, setIsExporting] = useState<boolean>(false);
  const [exportProgress, setExportProgress] = useState<OfflineExportProgress | null>(null);
  const [lastExportSummary, setLastExportSummary] = useState<OfflineExportResult | null>(null);

  const playlistRef = useRef<PlaylistTrack[]>(playlist);
  const activeTrackIdxRef = useRef<number>(activeTrackIndex);
  const repeatModeRef = useRef<PlaylistRepeatMode>(repeatMode);
  playlistRef.current = playlist;
  activeTrackIdxRef.current = activeTrackIndex;
  repeatModeRef.current = repeatMode;

  const currentSlot = abSlot === 'A' ? slotA : slotB;
  const setCurrentSlot = (updater: (prev: PipelineSlotState) => PipelineSlotState) => {
    if (abSlot === 'A') {
      setSlotA(updater);
    } else {
      setSlotB(updater);
    }
  };

  const showFeedback = (text: string, isError = false) => {
    setFeedbackMsg({ text, isError });
    window.setTimeout(() => {
      setFeedbackMsg((prev) => (prev?.text === text ? null : prev));
    }, 2600);
  };

  // Detect connected audio output device, sample rate, and optional native host environment
  useEffect(() => {
    let active = true;
    const refreshEnvironment = async () => {
      const hostInfo = readHostEnvironmentInfo();
      const sr = hostInfo.sampleRateHz ?? dspEngine.probeEnvironmentSampleRate();
      const isAndroid = typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent);
      let deviceLabel = hostInfo.routeLabel || (isAndroid ? 'Android Audio' : 'System Audio');

      if (
        !hostInfo.routeLabel &&
        typeof navigator !== 'undefined' &&
        navigator.mediaDevices?.enumerateDevices
      ) {
        try {
          const devices = await navigator.mediaDevices.enumerateDevices();
          const outputs = devices.filter((d) => d.kind === 'audiooutput');
          const labeled =
            outputs.find((d) => d.deviceId === 'default' && d.label.trim().length > 0) ??
            outputs.find((d) => d.label.trim().length > 0);
          if (labeled) {
            const cleaned = cleanAudioDeviceLabel(labeled.label);
            if (cleaned.length > 0) {
              deviceLabel = cleaned;
            }
          }
        } catch {
          // ignore device enumeration errors
        }
      }

      if (active) {
        setEnvRouteDisplay(deviceLabel);
        setShizukuConnected(Boolean(hostInfo.hostConnected));
      }
    };

    void refreshEnvironment();
    const mediaDevices = typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined;
    const handleDeviceChange = () => {
      void refreshEnvironment();
    };
    mediaDevices?.addEventListener?.('devicechange', handleDeviceChange);
    return () => {
      active = false;
      mediaDevices?.removeEventListener?.('devicechange', handleDeviceChange);
    };
  }, [monitorSource.type]);

  // Persist committed preset state with debounce (never auto-save un-updated preset modifications)
  useEffect(() => {
    const flushPersist = () => {
      try {
        const payload: PersistedState = {
          eqPresets,
          fxPresets,
          slotA: buildCleanSlotForStorage(slotA, eqPresets, fxPresets),
          slotB: buildCleanSlotForStorage(slotB, eqPresets, fxPresets),
          abSlot,
          dspEnabled,
          eqEnabled,
          fxEnabled,
          settings,
        };
        localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
      } catch {
        // ignore storage quota errors
      }
    };
    const timerId = window.setTimeout(flushPersist, 400);
    window.addEventListener('pagehide', flushPersist);
    return () => {
      window.clearTimeout(timerId);
      window.removeEventListener('pagehide', flushPersist);
    };
  }, [eqPresets, fxPresets, slotA, slotB, abSlot, eqEnabled, fxEnabled, settings]);

  // Sync preferred sample rate & settings to DSP engine (and passive host bridge if present)
  useEffect(() => {
    dspEngine.setPreferredSampleRate(settings.sampleRateHz);
    notifyHostSettings(settings);
  }, [settings]);

  // Sync real-time Web Audio DSP engine (including whenever source starts)
  useEffect(() => {
    const snapshot = {
      dspEnabled,
      eqEnabled,
      fxEnabled,
      preGainDb: currentSlot.preGainDb,
      preGainDbL: currentSlot.preGainDbL ?? currentSlot.preGainDb,
      preGainDbR: currentSlot.preGainDbR ?? currentSlot.preGainDb,
      chMode: currentSlot.chMode,
      eqPhaseMode: 'linear' as const,
      eqTapCount: currentSlot.eqTapCount,
      bandsL: currentSlot.bandsL,
      bandsR: currentSlot.bandsR,
      modules: currentSlot.modules,
    };
    dspEngine.updateDspState(snapshot);
    notifyHostDspState(snapshot);
  }, [
    dspEnabled,
    eqEnabled,
    fxEnabled,
    currentSlot.preGainDb,
    currentSlot.preGainDbL,
    currentSlot.preGainDbR,
    currentSlot.chMode,
    currentSlot.eqPhaseMode,
    currentSlot.eqTapCount,
    currentSlot.bandsL,
    currentSlot.bandsR,
    currentSlot.modules,
    monitorSource.type,
    monitorSource.fileName,
  ]);

  // EQ handlers
  const handleUpdateBand = (index: number, patch: Partial<EqBand>) => {
    setCurrentSlot((prev) => {
      if (prev.eqLocked) return prev;
      if (prev.chMode === 'L+R') {
        const refBands = prev.lastEditedChannel === 'R' ? prev.bandsR : prev.bandsL;
        const targetVal = { ...refBands[index], ...patch };
        const nextL = prev.bandsL.map((b, i) => (i === index ? { ...targetVal } : b));
        const nextR = prev.bandsR.map((b, i) => (i === index ? { ...targetVal } : b));
        return {
          ...prev,
          bandsL: nextL,
          bandsR: nextR,
          eqModified: true,
        };
      } else if (prev.chMode === 'L') {
        const nextL = prev.bandsL.map((b, i) => (i === index ? { ...b, ...patch } : b));
        return {
          ...prev,
          bandsL: nextL,
          lastEditedChannel: 'L',
          eqModified: true,
        };
      } else {
        const nextR = prev.bandsR.map((b, i) => (i === index ? { ...b, ...patch } : b));
        return {
          ...prev,
          bandsR: nextR,
          lastEditedChannel: 'R',
          eqModified: true,
        };
      }
    });
  };

  const handleAddBand = () => {
    setCurrentSlot((prev) => {
      if (prev.eqLocked) return prev;
      const activeList =
        prev.chMode === 'R'
          ? prev.bandsR
          : prev.chMode === 'L'
          ? prev.bandsL
          : prev.lastEditedChannel === 'R'
          ? prev.bandsR
          : prev.bandsL;
      if (activeList.length >= 32) return prev;

      const lastBand = activeList[activeList.length - 1];
      const nextFreq = lastBand ? Math.min(18000, Math.round(lastBand.freqHz * 1.25)) : 1000;
      const newBand: EqBand = {
        id: `b_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
        type: 'PK',
        enabled: true,
        freqHz: nextFreq >= 18000 ? 1000 : nextFreq,
        gainDb: 0,
        q: 1.41,
      };

      if (prev.chMode === 'L+R') {
        const nextL = [...prev.bandsL, { ...newBand }];
        const nextR = [...prev.bandsR, { ...newBand, id: `${newBand.id}_r` }];
        return {
          ...prev,
          bandsL: nextL,
          bandsR: nextR,
          selectedBandIndex: nextL.length - 1,
          eqModified: true,
        };
      }
      if (prev.chMode === 'L') {
        const nextL = [...prev.bandsL, newBand];
        return {
          ...prev,
          bandsL: nextL,
          selectedBandIndex: nextL.length - 1,
          lastEditedChannel: 'L',
          eqModified: true,
        };
      }
      const nextR = [...prev.bandsR, newBand];
      return {
        ...prev,
        bandsR: nextR,
        selectedBandIndex: nextR.length - 1,
        lastEditedChannel: 'R',
        eqModified: true,
      };
    });
  };

  const handleDeleteBand = (index: number) => {
    setCurrentSlot((prev) => {
      if (prev.eqLocked) return prev;
      if (prev.chMode === 'L+R') {
        if (prev.bandsL.length <= 1 || prev.bandsR.length <= 1) return prev;
        const nextL = prev.bandsL.filter((_, i) => i !== index);
        const nextR = prev.bandsR.filter((_, i) => i !== index);
        return {
          ...prev,
          bandsL: nextL,
          bandsR: nextR,
          selectedBandIndex: Math.min(prev.selectedBandIndex, Math.max(0, nextL.length - 1)),
          eqModified: true,
        };
      }
      if (prev.chMode === 'L') {
        if (prev.bandsL.length <= 1) return prev;
        const nextL = prev.bandsL.filter((_, i) => i !== index);
        return {
          ...prev,
          bandsL: nextL,
          selectedBandIndex: Math.min(prev.selectedBandIndex, Math.max(0, nextL.length - 1)),
          lastEditedChannel: 'L',
          eqModified: true,
        };
      }
      if (prev.bandsR.length <= 1) return prev;
      const nextR = prev.bandsR.filter((_, i) => i !== index);
      return {
        ...prev,
        bandsR: nextR,
        selectedBandIndex: Math.min(prev.selectedBandIndex, Math.max(0, nextR.length - 1)),
        lastEditedChannel: 'R',
        eqModified: true,
      };
    });
  };

  const handleChangeEqPhaseMode = (mode: EqPhaseMode) => {
    setCurrentSlot((prev) => ({
      ...prev,
      eqPhaseMode: mode,
      eqModified: true,
    }));
  };

  const handleChangeEqTapCount = (taps: EqFirTapCount) => {
    setCurrentSlot((prev) => ({
      ...prev,
      eqTapCount: taps,
      eqModified: true,
    }));
  };

  const handleChangeChannelMode = (mode: ChannelMode) => {
    setCurrentSlot((prev) => {
      const isSplit = bandsDiffer(prev.bandsL, prev.bandsR);
      const safeMode: ChannelMode = isSplit
        ? (mode === 'R' ? 'R' : 'L')
        : 'L+R';
      return {
        ...prev,
        chMode: safeMode,
        lastEditedChannel: safeMode === 'L' ? 'L' : safeMode === 'R' ? 'R' : prev.lastEditedChannel,
      };
    });
  };

  const handleApplyEqPreset = (id: string) => {
    const preset = eqPresets.find((p) => p.id === id);
    if (!preset) return;
    const now = Date.now();
    setEqPresets((prev) =>
      prev.map((p) => (p.id === id ? { ...p, lastUsedEpochMs: now } : p))
    );
    setCurrentSlot((prev) => {
      if (preset.targetChannel === 'L') {
        const pPreL = preset.preGainDbL ?? preset.preGainDb;
        return {
          ...prev,
          preGainDb: prev.preGainLocked ? prev.preGainDb : pPreL,
          preGainDbL: prev.preGainLocked ? (prev.preGainDbL ?? prev.preGainDb) : pPreL,
          chMode: 'L',
          eqPhaseMode: preset.phaseMode ?? prev.eqPhaseMode,
          eqTapCount: preset.tapCount ?? prev.eqTapCount,
          lastEditedChannel: 'L',
          bandsL: cloneBands(preset.bandsL),
          selectedBandIndex: Math.min(prev.selectedBandIndex, Math.max(0, preset.bandsL.length - 1)),
          activeEqPresetId: preset.id,
          activeEqPresetName: preset.name,
          eqModified: false,
        };
      }
      if (preset.targetChannel === 'R') {
        const pPreR = preset.preGainDbR ?? preset.preGainDb;
        const rBands = cloneBands(preset.bandsR ?? preset.bandsL);
        return {
          ...prev,
          preGainDb: prev.preGainLocked ? prev.preGainDb : pPreR,
          preGainDbR: prev.preGainLocked ? (prev.preGainDbR ?? prev.preGainDb) : pPreR,
          chMode: 'R',
          eqPhaseMode: preset.phaseMode ?? prev.eqPhaseMode,
          eqTapCount: preset.tapCount ?? prev.eqTapCount,
          lastEditedChannel: 'R',
          bandsR: rBands,
          selectedBandIndex: Math.min(prev.selectedBandIndex, Math.max(0, rBands.length - 1)),
          activeEqPresetId: preset.id,
          activeEqPresetName: preset.name,
          eqModified: false,
        };
      }
      const hasSeparateR = Array.isArray(preset.bandsR) && preset.bandsR.length > 0;
      const pPreL = preset.preGainDbL ?? preset.preGainDb;
      const pPreR = preset.preGainDbR ?? preset.preGainDb;
      return {
        ...prev,
        preGainDb: prev.preGainLocked ? prev.preGainDb : pPreL,
        preGainDbL: prev.preGainLocked ? (prev.preGainDbL ?? prev.preGainDb) : pPreL,
        preGainDbR: prev.preGainLocked ? (prev.preGainDbR ?? prev.preGainDb) : pPreR,
        chMode: hasSeparateR ? 'L' : 'L+R',
        eqPhaseMode: preset.phaseMode ?? prev.eqPhaseMode,
        eqTapCount: preset.tapCount ?? prev.eqTapCount,
        lastEditedChannel: 'L',
        bandsL: cloneBands(preset.bandsL),
        bandsR: cloneBands(preset.bandsR ?? preset.bandsL),
        selectedBandIndex: Math.min(prev.selectedBandIndex, Math.max(0, preset.bandsL.length - 1)),
        activeEqPresetId: preset.id,
        activeEqPresetName: preset.name,
        eqModified: false,
      };
    });
    setBrowserKind(null);
  };

  const handleUpdateEqPreset = () => {
    if (!currentSlot.activeEqPresetId) return;
    const target = eqPresets.find((p) => p.id === currentSlot.activeEqPresetId);
    if (!target) return;

    const now = Date.now();
    const hasSeparateLR = bandsDiffer(currentSlot.bandsL, currentSlot.bandsR);
    let nextTargetChannel = target.targetChannel ?? 'L+R';
    let nextBandsL = cloneBands(currentSlot.bandsL);
    let nextBandsR: EqBand[] | null = null;

    if (target.targetChannel === 'L' && currentSlot.chMode === 'L') {
      nextTargetChannel = 'L';
      nextBandsL = cloneBands(currentSlot.bandsL);
      nextBandsR = null;
    } else if (target.targetChannel === 'R' && currentSlot.chMode === 'R') {
      nextTargetChannel = 'R';
      nextBandsL = cloneBands(currentSlot.bandsR);
      nextBandsR = cloneBands(currentSlot.bandsR);
    } else if (hasSeparateLR) {
      nextTargetChannel = 'L/R';
      nextBandsL = cloneBands(currentSlot.bandsL);
      nextBandsR = cloneBands(currentSlot.bandsR);
    } else {
      nextTargetChannel = 'L+R';
      nextBandsL = cloneBands(currentSlot.bandsL);
      nextBandsR = null;
    }

    setEqPresets((prev) =>
      prev.map((p) =>
        p.id === target.id
          ? {
              ...p,
              preGainDb: nextTargetChannel === 'R' ? (currentSlot.preGainDbR ?? currentSlot.preGainDb) : (currentSlot.preGainDbL ?? currentSlot.preGainDb),
              preGainDbL: nextTargetChannel === 'R' ? p.preGainDbL : (currentSlot.preGainDbL ?? currentSlot.preGainDb),
              preGainDbR: nextTargetChannel === 'L' ? p.preGainDbR : (currentSlot.preGainDbR ?? currentSlot.preGainDb),
              targetChannel: nextTargetChannel,
              phaseMode: currentSlot.eqPhaseMode,
              tapCount: currentSlot.eqTapCount,
              bandsL: nextBandsL,
              bandsR: nextBandsR,
              lastUsedEpochMs: now,
            }
          : p
      )
    );
    setCurrentSlot((prev) => ({ ...prev, eqModified: false }));
    showFeedback(`EQプリセット「${target.name}」を更新しました`);
  };

  // FX Pipeline handlers
  const handleApplyFxPreset = (id: string) => {
    const preset = fxPresets.find((p) => p.id === id);
    if (!preset) return;
    const now = Date.now();
    setFxPresets((prev) =>
      prev.map((p) => (p.id === id ? { ...p, lastUsedEpochMs: now } : p))
    );
    setCurrentSlot((prev) => ({
      ...prev,
      modules: preset.modules.map((m) => ({
        ...m,
        id: `fx_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        params: { ...m.params },
      })),
      activeFxPresetId: preset.id,
      activeFxPresetName: preset.name,
      fxModified: false,
    }));
    setBrowserKind(null);
  };

  const handleUpdateFxPreset = () => {
    if (!currentSlot.activeFxPresetId) return;
    const target = fxPresets.find((p) => p.id === currentSlot.activeFxPresetId);
    if (!target) return;

    const now = Date.now();
    const clonedModules = currentSlot.modules.map((m) => ({
      ...m,
      params: { ...m.params },
    }));

    setFxPresets((prev) =>
      prev.map((p) =>
        p.id === target.id
          ? {
              ...p,
              modules: clonedModules,
              lastUsedEpochMs: now,
            }
          : p
      )
    );
    setCurrentSlot((prev) => ({ ...prev, fxModified: false }));
    showFeedback(`FXプリセット「${target.name}」を更新しました`);
  };

  const handleAddFxModule = (type: string) => {
    setCurrentSlot((prev) => {
      const newMod = createFxModuleFromType(type);
      return {
        ...prev,
        modules: [...prev.modules, newMod],
        fxModified: true,
      };
    });
    showFeedback(`「${type}」をパイプラインに追加しました`);
  };

  const handleAddSection = () => {
    setCurrentSlot((prev) => {
      const sectionCount = prev.modules.filter((m) => m.type === 'Section').length;
      const newMod = createFxModuleFromType('Section');
      newMod.sectionLabel = `Section ${sectionCount + 1}`;
      return {
        ...prev,
        modules: [...prev.modules, newMod],
        fxModified: true,
      };
    });
  };

  const handleUpdateSectionLabel = (id: string, label: string) => {
    setCurrentSlot((prev) => ({
      ...prev,
      modules: prev.modules.map((m) => (m.id === id ? { ...m, sectionLabel: label } : m)),
      fxModified: true,
    }));
  };

  const handleLoadIrFile = async (id: string, file: File): Promise<IrInfoSnapshot | null> => {
    const res = await dspEngine.loadIrFileForModule(id, file);
    if (!res.ok) {
      showFeedback(res.error ?? `IR「${file.name}」の読込に失敗しました`, true);
      return null;
    }
    setCurrentSlot((prev) => ({
      ...prev,
      modules: prev.modules.map((m) => (m.id === id ? { ...m, irFileName: file.name } : m)),
      fxModified: true,
    }));
    showFeedback(`IR「${file.name}」を読み込みました`);
    return res.info ?? null;
  };

  // Preset Browser actions
  const handleSaveCustomPreset = (name: string) => {
    const now = Date.now();
    if (browserKind === 'eq') {
      const isSingleL = currentSlot.chMode === 'L';
      const isSingleR = currentSlot.chMode === 'R';
      const newEq: EqPreset = {
        id: `eq_custom_${now}`,
        name,
        category: 'Custom',
        isFavorite: false,
        lastUsedEpochMs: now,
        preGainDb: isSingleR ? (currentSlot.preGainDbR ?? currentSlot.preGainDb) : (currentSlot.preGainDbL ?? currentSlot.preGainDb),
        preGainDbL: isSingleR ? undefined : (currentSlot.preGainDbL ?? currentSlot.preGainDb),
        preGainDbR: isSingleL ? undefined : (currentSlot.preGainDbR ?? currentSlot.preGainDb),
        targetChannel: isSingleL ? 'L' : isSingleR ? 'R' : 'L+R',
        phaseMode: currentSlot.eqPhaseMode,
        tapCount: currentSlot.eqTapCount,
        bandsL: cloneBands(isSingleR ? currentSlot.bandsR : currentSlot.bandsL),
        bandsR: isSingleR ? cloneBands(currentSlot.bandsR) : null,
      };
      setEqPresets((prev) => [newEq, ...prev]);
      setCurrentSlot((prev) => ({
        ...prev,
        activeEqPresetId: newEq.id,
        activeEqPresetName: newEq.name,
        eqModified: false,
      }));
      showFeedback(`EQプリセット「${name}」を保存しました`);
    } else if (browserKind === 'fx') {
      const newFx: FxPreset = {
        id: `fx_custom_${now}`,
        name,
        category: 'Custom',
        isFavorite: false,
        lastUsedEpochMs: now,
        modules: currentSlot.modules.map((m) => ({ ...m, params: { ...m.params } })),
      };
      setFxPresets((prev) => [newFx, ...prev]);
      setCurrentSlot((prev) => ({
        ...prev,
        activeFxPresetId: newFx.id,
        activeFxPresetName: newFx.name,
        fxModified: false,
      }));
      showFeedback(`FXプリセット「${name}」を保存しました`);
    }
  };

  const handleDeletePreset = (id: string) => {
    if (browserKind === 'eq') {
      const target = eqPresets.find((p) => p.id === id);
      setEqPresets((prev) => prev.filter((p) => p.id !== id));
      setSlotA((prev) =>
        prev.activeEqPresetId === id
          ? { ...prev, activeEqPresetId: null, eqModified: true }
          : prev
      );
      setSlotB((prev) =>
        prev.activeEqPresetId === id
          ? { ...prev, activeEqPresetId: null, eqModified: true }
          : prev
      );
      if (target) showFeedback(`「${target.name}」を削除しました`);
    } else if (browserKind === 'fx') {
      const target = fxPresets.find((p) => p.id === id);
      setFxPresets((prev) => prev.filter((p) => p.id !== id));
      setSlotA((prev) =>
        prev.activeFxPresetId === id
          ? { ...prev, activeFxPresetId: null, fxModified: true }
          : prev
      );
      setSlotB((prev) =>
        prev.activeFxPresetId === id
          ? { ...prev, activeFxPresetId: null, fxModified: true }
          : prev
      );
      if (target) showFeedback(`「${target.name}」を削除しました`);
    }
  };

  const handleExportAllBundle = () => {
    const content = serializeBundleToTxt(eqPresets, fxPresets);
    const dateStr = new Date().toISOString().slice(0, 10);
    downloadTextFile(`dsp_backup_${dateStr}.txt`, content);
    showFeedback('全EQ・FXプリセットを.txtで書き出しました');
  };

  const handleExportAllBundleJson = () => {
    const content = serializeBundleToJson(eqPresets, fxPresets);
    const dateStr = new Date().toISOString().slice(0, 10);
    downloadJsonFile(`dsp_backup_${dateStr}`, content, '.effetune_preset');
    showFeedback('全EQ・FXプリセットを.effetune_preset (JSON) で書き出しました');
  };

  const handleExportCurrentPipelineJson = () => {
    const now = Date.now();
    const hasSepLR = bandsDiffer(currentSlot.bandsL, currentSlot.bandsR);
    const eqSnapshot: EqPreset = {
      id: currentSlot.activeEqPresetId ?? `eq_live_${now}`,
      name: currentSlot.activeEqPresetName,
      category: 'Custom',
      isFavorite: false,
      lastUsedEpochMs: now,
      preGainDb: currentSlot.preGainDbL ?? currentSlot.preGainDb,
      preGainDbL: currentSlot.preGainDbL ?? currentSlot.preGainDb,
      preGainDbR: currentSlot.preGainDbR ?? currentSlot.preGainDb,
      targetChannel: hasSepLR ? 'L/R' : 'L+R',
      phaseMode: currentSlot.eqPhaseMode,
      tapCount: currentSlot.eqTapCount,
      bandsL: cloneBands(currentSlot.bandsL),
      bandsR: hasSepLR ? cloneBands(currentSlot.bandsR) : null,
    };
    const fxSnapshot: FxPreset = {
      id: currentSlot.activeFxPresetId ?? `fx_live_${now}`,
      name: currentSlot.activeFxPresetName,
      category: 'Custom',
      isFavorite: false,
      lastUsedEpochMs: now,
      modules: currentSlot.modules.map((m) => ({ ...m, params: { ...m.params } })),
    };
    const pipelineName = `${currentSlot.activeEqPresetName} + ${currentSlot.activeFxPresetName}`;
    const content = serializePipelineToEffeTuneJson(pipelineName, eqSnapshot, fxSnapshot);
    downloadJsonFile(
      `slot_${abSlot}_${new Date().toISOString().slice(0, 10)}`,
      content,
      '.effetune_preset'
    );
    showFeedback(`Slot ${abSlot} の現在チェーンを .effetune_preset で書き出しました`);
  };

  const handleExportKindAll = () => {
    const dateStr = new Date().toISOString().slice(0, 10);
    if (browserKind === 'eq') {
      const content = serializeBundleToTxt(eqPresets, []);
      downloadTextFile(`eq_presets_${dateStr}.txt`, content);
      showFeedback(`EQプリセット ${eqPresets.length}件を.txtで書き出しました`);
    } else if (browserKind === 'fx') {
      const content = serializeBundleToTxt([], fxPresets);
      downloadTextFile(`fx_presets_${dateStr}.txt`, content);
      showFeedback(`FXプリセット ${fxPresets.length}件を.txtで書き出しました`);
    }
  };

  const handleExportKindAllJson = () => {
    const dateStr = new Date().toISOString().slice(0, 10);
    if (browserKind === 'eq') {
      const content = serializeBundleToJson(eqPresets, []);
      downloadJsonFile(`eq_presets_${dateStr}`, content, '.effetune_preset');
      showFeedback(`EQプリセット ${eqPresets.length}件をJSONで書き出しました`);
    } else if (browserKind === 'fx') {
      const content = serializeBundleToJson([], fxPresets);
      downloadJsonFile(`fx_presets_${dateStr}`, content, '.effetune_preset');
      showFeedback(`FXプリセット ${fxPresets.length}件をJSONで書き出しました`);
    }
  };

  const handleDownloadSingle = (id: string) => {
    if (browserKind === 'eq') {
      const target = eqPresets.find((p) => p.id === id);
      if (target) {
        downloadTextFile(`${target.name}.txt`, serializeEqPresetToTxt(target));
        showFeedback(`「${target.name}.txt」を保存しました`);
      }
    } else if (browserKind === 'fx') {
      const target = fxPresets.find((p) => p.id === id);
      if (target) {
        downloadTextFile(`${target.name}.txt`, serializeFxPresetToTxt(target));
        showFeedback(`「${target.name}.txt」を保存しました`);
      }
    }
  };

  const handleDownloadSingleJson = (id: string) => {
    if (browserKind === 'eq') {
      const target = eqPresets.find((p) => p.id === id);
      if (target) {
        downloadJsonFile(target.name, serializeEqPresetToJson(target), '.effetune_preset');
        showFeedback(`「${target.name}.effetune_preset」を保存しました`);
      }
    } else if (browserKind === 'fx') {
      const target = fxPresets.find((p) => p.id === id);
      if (target) {
        downloadJsonFile(target.name, serializeFxPresetToJson(target), '.effetune_preset');
        showFeedback(`「${target.name}.effetune_preset」を保存しました`);
      }
    }
  };

  const eqContentSig = (p: EqPreset): string => {
    const ser = (arr: EqBand[] | null | undefined) =>
      (arr ?? [])
        .map((b) => `${normalizeEqFilterType(b.type)}:${b.enabled === false ? 0 : 1}:${Number(b.freqHz).toFixed(2)}:${Number(b.gainDb).toFixed(2)}:${Number(b.q).toFixed(3)}`)
        .join(',');
    const preL = (p.preGainDbL ?? p.preGainDb ?? 0).toFixed(3);
    const preR = (p.preGainDbR ?? p.preGainDb ?? 0).toFixed(3);
    return `${p.name.trim().toLowerCase()}|${p.targetChannel ?? 'L+R'}|${preL}|${preR}|${ser(p.bandsL)}|${ser(p.bandsR)}`;
  };

  const fxContentSig = (p: FxPreset): string => {
    const mods = (p.modules ?? [])
      .map((m) => {
        const ps = Object.keys(m.params ?? {})
          .sort()
          .map((k) => `${k}=${Number(m.params[k] ?? 0).toFixed(3)}`)
          .join(';');
        return `${m.type}:${m.enabled ? 1 : 0}:${m.sectionLabel ?? ''}:${ps}`;
      })
      .join('|');
    return `${p.name.trim().toLowerCase()}||${mods}`;
  };

  const handleImportSplitEqTxt = async (fileL: File, fileR: File, customName?: string) => {
    try {
      const [textL, textR] = await Promise.all([fileL.text(), fileR.text()]);
      const importedL = parseImportedPresetFile(textL, fileL.name);
      const importedR = parseImportedPresetFile(textR, fileR.name);
      const eqL = importedL.eqPresets[0];
      const eqR = importedR.eqPresets[0];
      if (!eqL || !eqR) {
        showFeedback('L/RファイルのいずれかからEQプリセットを読み込めませんでした', true);
        return;
      }
      const baseName =
        customName ||
        `${fileL.name.replace(/\.(txt|json|effetune_preset)$/i, '')} (L/R)`;
      const rSourceBands =
        eqR.bandsR && eqR.bandsR.length > 0 ? eqR.bandsR : eqR.bandsL;
      const preL = eqL.preGainDbL ?? eqL.preGainDb ?? 0;
      const preR = eqR.preGainDbR ?? eqR.preGainDb ?? 0;
      const newPreset: EqPreset = {
        id: `eq_lr_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        name: baseName,
        category: 'Custom',
        isFavorite: false,
        lastUsedEpochMs: Date.now(),
        preGainDb: preL,
        preGainDbL: preL,
        preGainDbR: preR,
        targetChannel: 'L/R',
        phaseMode: 'linear',
        tapCount: eqL.tapCount ?? currentSlot.eqTapCount,
        bandsL: cloneBands(eqL.bandsL),
        bandsR: cloneBands(rSourceBands),
      };
      const dupSig = eqContentSig(newPreset);
      const isDup = eqPresets.some((p) => eqContentSig(p) === dupSig);
      if (isDup) {
        showFeedback(
          settings.language === 'en'
            ? `Skipped duplicate preset "${newPreset.name}"`
            : `同じ内容のプリセット「${newPreset.name}」は既に存在します（スキップ）`
        );
        return;
      }
      setEqPresets((prev) => [newPreset, ...prev]);
      setCurrentSlot((prev) => ({
        ...prev,
        preGainDb: preL,
        preGainDbL: preL,
        preGainDbR: preR,
        chMode: 'L',
        lastEditedChannel: 'L',
        eqPhaseMode: 'linear',
        bandsL: cloneBands(newPreset.bandsL),
        bandsR: cloneBands(rSourceBands),
        selectedBandIndex: 0,
        activeEqPresetId: newPreset.id,
        activeEqPresetName: newPreset.name,
        eqModified: false,
      }));
      showFeedback(`L/R別EQプリセット「${newPreset.name}」をインポートしました`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'L/Rインポートに失敗しました';
      showFeedback(msg, true);
    }
  };

  const handleImportTxt = async (file: File) => {
    try {
      const text = await file.text();
      const imported = parseImportedPresetFile(text, file.name);
      const eqCount = imported.eqPresets.length;
      const fxCount = imported.fxPresets.length;
      if (eqCount === 0 && fxCount === 0) {
        showFeedback('インポート可能なプリセットが見つかりませんでした', true);
        return;
      }

      let addedEq = 0;
      let dupEq = 0;
      if (eqCount > 0) {
        const existingEqSigs = new Set(eqPresets.map(eqContentSig));
        const existingEqIds = new Set(eqPresets.map((p) => p.id));
        const toAddEq: EqPreset[] = [];
        for (const p of imported.eqPresets) {
          const sig = eqContentSig(p);
          if (existingEqSigs.has(sig)) {
            dupEq++;
            continue;
          }
          existingEqSigs.add(sig);
          const safeId = existingEqIds.has(p.id)
            ? `${p.id}_${Math.random().toString(36).slice(2, 6)}`
            : p.id;
          existingEqIds.add(safeId);
          toAddEq.push({ ...p, id: safeId });
        }
        addedEq = toAddEq.length;
        if (toAddEq.length > 0) {
          setEqPresets((prev) => [...toAddEq, ...prev]);
        }
      }

      let addedFx = 0;
      let dupFx = 0;
      if (fxCount > 0) {
        const existingFxSigs = new Set(fxPresets.map(fxContentSig));
        const existingFxIds = new Set(fxPresets.map((p) => p.id));
        const toAddFx: FxPreset[] = [];
        for (const p of imported.fxPresets) {
          const sig = fxContentSig(p);
          if (existingFxSigs.has(sig)) {
            dupFx++;
            continue;
          }
          existingFxSigs.add(sig);
          const safeId = existingFxIds.has(p.id)
            ? `${p.id}_${Math.random().toString(36).slice(2, 6)}`
            : p.id;
          existingFxIds.add(safeId);
          toAddFx.push({ ...p, id: safeId });
        }
        addedFx = toAddFx.length;
        if (toAddFx.length > 0) {
          setFxPresets((prev) => [...toAddFx, ...prev]);
        }
      }

      const dupTotal = dupEq + dupFx;
      const isEn = settings.language === 'en';
      const skippedSuffix =
        imported.skippedPlugins && imported.skippedPlugins.length > 0
          ? isEn
            ? ` (unsupported skipped: ${imported.skippedPlugins.slice(0, 4).join(', ')})`
            : `（未対応除外: ${imported.skippedPlugins.slice(0, 4).join(', ')}）`
          : '';
      const dupSuffix =
        dupTotal > 0
          ? isEn
            ? ` (${dupTotal} duplicate${dupTotal > 1 ? 's' : ''} skipped)`
            : `（重複 ${dupTotal}件をスキップ）`
          : '';
      showFeedback(
        isEn
          ? `Imported EQ ${addedEq} / FX ${addedFx}${dupSuffix}${skippedSuffix}`
          : `EQ ${addedEq}件 / FX ${addedFx}件をインポートしました${dupSuffix}${skippedSuffix}`
      );
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'プリセットの解析に失敗しました。形式 (.txt / .effetune_preset) を確認してください';
      showFeedback(msg, true);
    }
  };

  // Sync repeat mode to dspEngine loop flag
  useEffect(() => {
    dspEngine.setAudioFileLoop(repeatMode === 'one');
  }, [repeatMode]);

  // Poll live audio file playback position while custom_file is active
  useEffect(() => {
    if (monitorSource.type !== 'custom_file') {
      setPlaybackSnap(dspEngine.getPlaybackSnapshot());
      return;
    }
    const poll = () => {
      setPlaybackSnap(dspEngine.getPlaybackSnapshot());
    };
    poll();
    const timerId = window.setInterval(poll, 120);
    return () => window.clearInterval(timerId);
  }, [monitorSource.type, monitorSource.fileName, activeTrackIndex]);

  const loadTrackByIndex = useCallback(
    async (index: number, listOverride?: PlaylistTrack[], autoPlay = true) => {
      const list = listOverride ?? playlistRef.current;
      if (index < 0 || index >= list.length) return;
      const track = list[index];
      setActiveTrackIndex(index);
      const loopOne = repeatModeRef.current === 'one';
      const res = await dspEngine.loadAudioFile(track.file, { loop: loopOne, autoPlay });
      setMonitorSource(dspEngine.getSource());
      setPlaybackSnap(dspEngine.getPlaybackSnapshot());
      if (!res.ok) {
        showFeedback(`「${track.name}」をデコードできませんでした`, true);
        return;
      }
      setPlaylist((prev) =>
        prev.map((item) =>
          item.id === track.id
            ? {
                ...item,
                durationSec: res.durationSec > 0 ? res.durationSec : item.durationSec,
                nativeSampleRate: res.nativeSampleRate ?? item.nativeSampleRate,
                channels: res.channels,
              }
            : item
        )
      );
    },
    []
  );

  // Continuous playlist auto-advance on track end
  useEffect(() => {
    dspEngine.setOnTrackEnded(() => {
      const list = playlistRef.current;
      const idx = activeTrackIdxRef.current;
      const mode = repeatModeRef.current;
      if (list.length === 0 || idx < 0) return;
      if (mode === 'one') {
        void loadTrackByIndex(idx, list, true);
      } else if (idx + 1 < list.length) {
        void loadTrackByIndex(idx + 1, list, true);
      } else if (mode === 'all') {
        void loadTrackByIndex(0, list, true);
      } else {
        setPlaybackSnap(dspEngine.getPlaybackSnapshot());
      }
    });
    return () => {
      dspEngine.setOnTrackEnded(null);
    };
  }, [loadTrackByIndex]);

  const handleAddPlaylistFiles = (files: FileList | File[]) => {
    const arr = Array.from(files);
    if (arr.length === 0) return;
    const now = Date.now();
    const added: PlaylistTrack[] = arr.map((f, i) => ({
      id: `trk_${now}_${i}_${Math.random().toString(36).slice(2, 6)}`,
      file: f,
      name: f.name,
      durationSec: null,
      nativeSampleRate: null,
      channels: null,
    }));
    const nextList = [...playlistRef.current, ...added];
    const startIdx = playlistRef.current.length;
    setPlaylist(nextList);
    if (monitorSource.type !== 'custom_file' || activeTrackIndex < 0) {
      void loadTrackByIndex(startIdx, nextList, true);
    } else {
      showFeedback(`${added.length}曲をプレイリストに追加しました`);
    }
  };

  const handleRemoveTrack = (index: number) => {
    const prev = playlistRef.current;
    if (index < 0 || index >= prev.length) return;
    const next = prev.filter((_, i) => i !== index);
    setPlaylist(next);
    if (next.length === 0) {
      setActiveTrackIndex(-1);
      if (monitorSource.type === 'custom_file') {
        dspEngine.stopSource();
        setMonitorSource(dspEngine.getSource());
        setPlaybackSnap(dspEngine.getPlaybackSnapshot());
      }
      return;
    }
    if (index === activeTrackIndex) {
      const nextIdx = Math.min(index, next.length - 1);
      void loadTrackByIndex(nextIdx, next, playbackSnap.isPlaying);
    } else if (index < activeTrackIndex) {
      setActiveTrackIndex(activeTrackIndex - 1);
    }
  };

  const handleClearPlaylist = () => {
    setPlaylist([]);
    setActiveTrackIndex(-1);
    if (monitorSource.type === 'custom_file') {
      dspEngine.stopSource();
      setMonitorSource(dspEngine.getSource());
      setPlaybackSnap(dspEngine.getPlaybackSnapshot());
    }
  };

  const handleTogglePlayPause = () => {
    if (monitorSource.type === 'custom_file' && playbackSnap.hasFile) {
      dspEngine.toggleAudioFilePlayback();
      setPlaybackSnap(dspEngine.getPlaybackSnapshot());
      return;
    }
    if (playlist.length > 0) {
      const targetIdx = activeTrackIndex >= 0 && activeTrackIndex < playlist.length ? activeTrackIndex : 0;
      void loadTrackByIndex(targetIdx, playlist, true);
    }
  };

  const handleStopPlayback = () => {
    dspEngine.stopSource();
    setMonitorSource(dspEngine.getSource());
    setPlaybackSnap(dspEngine.getPlaybackSnapshot());
  };

  const handlePrevTrack = () => {
    if (playlist.length === 0) return;
    if (playbackSnap.currentTimeSec > 3.0) {
      dspEngine.seekAudioFile(0);
      setPlaybackSnap(dspEngine.getPlaybackSnapshot());
      return;
    }
    const prevIdx = activeTrackIndex > 0 ? activeTrackIndex - 1 : playlist.length - 1;
    void loadTrackByIndex(prevIdx, playlist, true);
  };

  const handleNextTrack = () => {
    if (playlist.length === 0) return;
    const nextIdx = (activeTrackIndex + 1) % playlist.length;
    void loadTrackByIndex(nextIdx, playlist, true);
  };

  const handleSeek = (sec: number) => {
    dspEngine.seekAudioFile(sec);
    setPlaybackSnap(dspEngine.getPlaybackSnapshot());
  };

  const handleCycleRepeatMode = () => {
    setRepeatMode((prev) => (prev === 'all' ? 'one' : prev === 'one' ? 'off' : 'all'));
  };

  const buildCurrentDspSnapshot = (): DspParamsSnapshot => ({
    dspEnabled,
    eqEnabled,
    fxEnabled,
    preGainDb: currentSlot.preGainDb,
    preGainDbL: currentSlot.preGainDbL ?? currentSlot.preGainDb,
    preGainDbR: currentSlot.preGainDbR ?? currentSlot.preGainDb,
    chMode: currentSlot.chMode,
    eqPhaseMode: 'linear',
    eqTapCount: currentSlot.eqTapCount,
    bandsL: currentSlot.bandsL,
    bandsR: currentSlot.bandsR,
    modules: currentSlot.modules,
  });

  const runOfflineExportSingle = async (file: File, options: OfflineExportOptions) => {
    if (isExporting) return;
    setIsExporting(true);
    setExportProgress({ stage: 'decoding', percent: 2, message: `準備中: ${file.name}` });
    try {
      const result = await renderAudioFileOffline(
        file,
        buildCurrentDspSnapshot(),
        options,
        dspEngine.getCustomIrBuffersSnapshot(),
        (prog) => setExportProgress(prog)
      );
      downloadBinaryFile(result.data, result.filename, result.mimeType);
      setLastExportSummary(result);
      showFeedback(
        `書き出し完了: ${result.filename} (${(result.byteLength / (1024 * 1024)).toFixed(2)} MB)`
      );
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'オフライン書き出しに失敗しました';
      showFeedback(`書き出しエラー: ${msg}`, true);
    } finally {
      setIsExporting(false);
    }
  };

  const handleExportCurrentTrack = (options: OfflineExportOptions) => {
    if (activeTrackIndex < 0 || activeTrackIndex >= playlist.length) {
      showFeedback('書き出すトラックを選択してください', true);
      return;
    }
    void runOfflineExportSingle(playlist[activeTrackIndex].file, options);
  };

  const handleExportPickedFile = (file: File, options: OfflineExportOptions) => {
    void runOfflineExportSingle(file, options);
  };

  const handleExportPlaylistBatch = async (options: OfflineExportOptions) => {
    if (isExporting || playlist.length === 0) return;
    setIsExporting(true);
    let completed = 0;
    try {
      const snapshot = buildCurrentDspSnapshot();
      const irMap = dspEngine.getCustomIrBuffersSnapshot();
      for (let i = 0; i < playlist.length; i++) {
        const track = playlist[i];
        const result = await renderAudioFileOffline(
          track.file,
          snapshot,
          options,
          irMap,
          (prog) => {
            const overallPct = Math.round(((i + prog.percent / 100) / playlist.length) * 100);
            setExportProgress({
              stage: prog.stage,
              percent: overallPct,
              message: `[${i + 1}/${playlist.length}] ${prog.message}`,
            });
          }
        );
        downloadBinaryFile(result.data, result.filename, result.mimeType);
        setLastExportSummary(result);
        completed++;
      }
      showFeedback(`プレイリスト ${completed}曲の一括書き出しが完了しました`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '一括書き出し中にエラーが発生しました';
      showFeedback(`一括書き出しエラー (${completed}/${playlist.length}完了): ${msg}`, true);
    } finally {
      setIsExporting(false);
    }
  };

  const handleSelectMonitorSource = (source: MonitorSourceType, file?: File) => {
    if (source === 'off') {
      dspEngine.stopSource();
    } else if (source === 'sine_wave') {
      dspEngine.startSineWave(1000);
    } else if (source === 'pink_noise') {
      dspEngine.startPinkNoise();
    } else if (source === 'warm_chord') {
      dspEngine.startWarmChord();
    } else if (source === 'custom_file' && file) {
      handleAddPlaylistFiles([file]);
      return;
    }
    setMonitorSource(dspEngine.getSource());
    setPlaybackSnap(dspEngine.getPlaybackSnapshot());
  };

  const handleRestartEngine = () => {
    dspEngine.restartEngine();
    dspEngine.updateDspState({
      dspEnabled,
      eqEnabled,
      fxEnabled,
      preGainDb: currentSlot.preGainDb,
      preGainDbL: currentSlot.preGainDbL ?? currentSlot.preGainDb,
      preGainDbR: currentSlot.preGainDbR ?? currentSlot.preGainDb,
      chMode: currentSlot.chMode,
      eqPhaseMode: 'linear',
      eqTapCount: currentSlot.eqTapCount,
      bandsL: currentSlot.bandsL,
      bandsR: currentSlot.bandsR,
      modules: currentSlot.modules,
    });
    setMonitorSource(dspEngine.getSource());
  };

  const activeEqPresetObj = useMemo(
    () => (currentSlot.activeEqPresetId ? eqPresets.find((p) => p.id === currentSlot.activeEqPresetId) ?? null : null),
    [currentSlot.activeEqPresetId, eqPresets]
  );
  const activeFxPresetObj = useMemo(
    () => (currentSlot.activeFxPresetId ? fxPresets.find((p) => p.id === currentSlot.activeFxPresetId) ?? null : null),
    [currentSlot.activeFxPresetId, fxPresets]
  );

  const effectiveEqModified = useMemo(() => {
    if (!activeEqPresetObj) return currentSlot.eqModified;
    const curPreL = currentSlot.preGainDbL ?? currentSlot.preGainDb;
    const curPreR = currentSlot.preGainDbR ?? currentSlot.preGainDb;
    const tgtPreL = activeEqPresetObj.preGainDbL ?? activeEqPresetObj.preGainDb;
    const tgtPreR = activeEqPresetObj.preGainDbR ?? activeEqPresetObj.preGainDb;
    const preMatch = Math.abs(curPreL - tgtPreL) <= 0.01 && Math.abs(curPreR - tgtPreR) <= 0.01;
    const tapMatch = (activeEqPresetObj.tapCount ?? currentSlot.eqTapCount) === currentSlot.eqTapCount;
    const lMatch = bandsMatch(currentSlot.bandsL, activeEqPresetObj.bandsL);
    const rTarget =
      Array.isArray(activeEqPresetObj.bandsR) && activeEqPresetObj.bandsR.length > 0
        ? activeEqPresetObj.bandsR
        : activeEqPresetObj.bandsL;
    const rMatch = bandsMatch(currentSlot.bandsR, rTarget);
    return !(preMatch && tapMatch && lMatch && rMatch);
  }, [activeEqPresetObj, currentSlot.preGainDb, currentSlot.preGainDbL, currentSlot.preGainDbR, currentSlot.eqTapCount, currentSlot.bandsL, currentSlot.bandsR, currentSlot.eqModified]);

  const effectiveFxModified = useMemo(() => {
    if (!activeFxPresetObj) return currentSlot.fxModified;
    return !fxModulesMatch(currentSlot.modules, activeFxPresetObj.modules);
  }, [activeFxPresetObj, currentSlot.modules, currentSlot.fxModified]);

  const handleCreateNewEqPreset = (name: string) => {
    const id = `eq_custom_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const blankBands: EqBand[] = [
      { id: 'b1', type: 'PK', enabled: false, freqHz: 1000, gainDb: 0, q: 1.0 },
    ];
    const newPreset: EqPreset = {
      id,
      name,
      category: 'Custom',
      isFavorite: false,
      lastUsedEpochMs: Date.now(),
      preGainDb: 0,
      preGainDbL: 0,
      preGainDbR: 0,
      targetChannel: 'L+R',
      phaseMode: 'linear',
      tapCount: currentSlot.eqTapCount,
      bandsL: cloneBands(blankBands),
      bandsR: null,
    };
    setEqPresets((prev) => [newPreset, ...prev]);
    setCurrentSlot((prev) => ({
      ...prev,
      preGainDb: 0,
      preGainDbL: 0,
      preGainDbR: 0,
      chMode: 'L+R',
      lastEditedChannel: 'L',
      eqPhaseMode: 'linear',
      bandsL: cloneBands(blankBands),
      bandsR: cloneBands(blankBands),
      selectedBandIndex: 0,
      activeEqPresetId: id,
      activeEqPresetName: name,
      eqModified: false,
    }));
    showFeedback(`新規EQプリセット「${name}」を作成しました`);
  };

  return (
    <div className="h-full min-h-0 w-full bg-[#111317] text-[#F2F4F7] flex justify-center overflow-hidden">
      <div className="w-full max-w-[1040px] h-full flex flex-col bg-[#111317] lg:border-x lg:border-[#232730]">
        {/* Persistent Top Header (Read-Only Environment Status + A/B & DSP Master) */}
        <header className="h-12 px-2.5 sm:px-3.5 bg-[#16191E] border-b border-[#232730] flex items-center justify-between gap-1.5 sm:gap-2 shrink-0 overflow-hidden">
          {/* Left: Environment Audio Route & Shizuku Link Status (Non-tappable) */}
          <div className="flex items-center gap-2 min-w-0">
            <div className="flex items-center gap-2 min-w-0 py-1.5 select-none">
              <span
                className={`w-1.5 h-1.5 shrink-0 ${
                  dspEnabled ? 'bg-[#4FA3C7]' : 'bg-[#636B78]'
                }`}
              />
              <span className="text-[12px] font-tnum font-medium text-[#F2F4F7] truncate">
                {envRouteDisplay}
              </span>
            </div>

            <div
              className={`h-7 px-2 rounded-[4px] border text-[11px] font-tnum flex items-center whitespace-nowrap shrink-0 select-none ${
                shizukuConnected
                  ? 'bg-[#1A313D] border-[#4FA3C7] text-[#4FA3C7]'
                  : 'bg-[#2B2316] border-[#C99E52] text-[#C99E52]'
              }`}
            >
              {shizukuConnected ? 'Shizuku済' : 'Shizuku未'}
            </div>
          </div>

          {/* Right: Independent EQ & FX bypass toggles */}
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              title="長押しでEQのON/OFFを切り替え"
              onPointerDown={() => startMasterHold('eq')}
              onPointerUp={cancelMasterHold}
              onPointerLeave={cancelMasterHold}
              onPointerCancel={cancelMasterHold}
              onContextMenu={(e) => e.preventDefault()}
              className={`h-8 px-2.5 rounded-[4px] border text-[11px] font-tnum font-medium whitespace-nowrap shrink-0 transition-colors select-none ${
                holdingMasterBtn === 'eq'
                  ? 'bg-[#2B2316] border-[#C99E52] text-[#C99E52]'
                  : eqEnabled
                  ? 'bg-[#1A313D] border-[#4FA3C7] text-[#F2F4F7]'
                  : 'bg-[#1C2027] border-[#232730] text-[#636B78]'
              }`}
            >
              {eqEnabled ? 'EQ ON' : 'EQ OFF'}
            </button>

            <button
              type="button"
              title="長押しでFXのON/OFFを切り替え"
              onPointerDown={() => startMasterHold('fx')}
              onPointerUp={cancelMasterHold}
              onPointerLeave={cancelMasterHold}
              onPointerCancel={cancelMasterHold}
              onContextMenu={(e) => e.preventDefault()}
              className={`h-8 px-2.5 rounded-[4px] border text-[11px] font-tnum font-medium whitespace-nowrap shrink-0 transition-colors select-none ${
                holdingMasterBtn === 'fx'
                  ? 'bg-[#2B2316] border-[#C99E52] text-[#C99E52]'
                  : fxEnabled
                  ? 'bg-[#1A313D] border-[#4FA3C7] text-[#F2F4F7]'
                  : 'bg-[#1C2027] border-[#232730] text-[#636B78]'
              }`}
            >
              {fxEnabled ? 'FX ON' : 'FX OFF'}
            </button>
          </div>
        </header>

        {/* Feedback Toast Banner */}
        {feedbackMsg && (
          <div
            className={`px-3.5 py-2 border-b text-[12px] shrink-0 ${
              feedbackMsg.isError
                ? 'bg-[#2B2316] border-[#C99E52] text-[#C99E52]'
                : 'bg-[#1A313D] border-[#4FA3C7] text-[#F2F4F7]'
            }`}
          >
            {feedbackMsg.text}
          </div>
        )}

        {/* Main Screen Content */}
        <main className="flex-1 min-h-0 p-3 overflow-hidden">
          {activeTab === 'eq' && (
            <EqScreen
              activePresetId={currentSlot.activeEqPresetId}
              activePresetName={currentSlot.activeEqPresetName}
              eqPresetCount={eqPresets.length}
              isModified={effectiveEqModified}
              onCreateNewPreset={handleCreateNewEqPreset}
              preGainDb={currentSlot.chMode === 'L' ? (currentSlot.preGainDbL ?? currentSlot.preGainDb) : currentSlot.chMode === 'R' ? (currentSlot.preGainDbR ?? currentSlot.preGainDb) : currentSlot.preGainDb}
              oppositePreGainDb={currentSlot.chMode === 'R' ? (currentSlot.preGainDbL ?? currentSlot.preGainDb) : (currentSlot.preGainDbR ?? currentSlot.preGainDb)}
              preGainLocked={currentSlot.preGainLocked}
              eqLocked={currentSlot.eqLocked}
              chMode={currentSlot.chMode}
              eqPhaseMode={currentSlot.eqPhaseMode}
              eqTapCount={currentSlot.eqTapCount}
              lastEditedChannel={currentSlot.lastEditedChannel}
              bandsL={currentSlot.bandsL}
              bandsR={currentSlot.bandsR}
              selectedBandIndex={currentSlot.selectedBandIndex}
              sampleRateHz={settings.sampleRateHz === 'auto' ? (readHostEnvironmentInfo().sampleRateHz || 48000) : settings.sampleRateHz}
              longPressMs={settings.longPressMs}
              isMonitoring={monitorSource.type !== 'off'}
              onOpenPresetBrowser={() => setBrowserKind('eq')}
              onUpdatePreset={handleUpdateEqPreset}
              onSelectBand={(idx) =>
                setCurrentSlot((prev) => ({ ...prev, selectedBandIndex: idx }))
              }
              onUpdateBand={handleUpdateBand}
              onAddBand={handleAddBand}
              onDeleteBand={handleDeleteBand}
              onChangePreGain={(nextDb) =>
                setCurrentSlot((prev) => {
                  if (prev.chMode === 'L') {
                    return { ...prev, preGainDb: nextDb, preGainDbL: nextDb, eqModified: true };
                  }
                  if (prev.chMode === 'R') {
                    const onlyR = !bandsDiffer(prev.bandsL, prev.bandsR);
                    return {
                      ...prev,
                      preGainDb: onlyR ? nextDb : prev.preGainDb,
                      preGainDbR: nextDb,
                      eqModified: true,
                    };
                  }
                  return { ...prev, preGainDb: nextDb, preGainDbL: nextDb, preGainDbR: nextDb, eqModified: true };
                })
              }
              onTogglePreGainLock={() =>
                setCurrentSlot((prev) => ({
                  ...prev,
                  preGainLocked: !prev.preGainLocked,
                }))
              }
              onToggleEqLock={() =>
                setCurrentSlot((prev) => ({
                  ...prev,
                  eqLocked: !prev.eqLocked,
                }))
              }
              onChangeChannelMode={handleChangeChannelMode}
              onChangeEqPhaseMode={handleChangeEqPhaseMode}
              onChangeEqTapCount={handleChangeEqTapCount}
              language={settings.language ?? 'ja'}
            />
          )}

          {activeTab === 'fx_view' && (
            <FxPipelineScreen
              activePresetId={currentSlot.activeFxPresetId}
              activePresetName={currentSlot.activeFxPresetName}
              fxPresetCount={fxPresets.length}
              isModified={effectiveFxModified}
              modules={currentSlot.modules}
              longPressMs={settings.longPressMs}
              isMonitoring={monitorSource.type !== 'off'}
              onOpenPresetBrowser={() => setBrowserKind('fx')}
              onUpdatePreset={handleUpdateFxPreset}
              onOpenLibrary={() => setActiveTab('fx_pick')}
              onAddSection={handleAddSection}
              onUpdateSectionLabel={handleUpdateSectionLabel}
              onToggleAllExpand={() =>
                setCurrentSlot((prev) => {
                  const anyExpanded = prev.modules.some((m) => m.expanded);
                  return {
                    ...prev,
                    modules: prev.modules.map((m) => ({ ...m, expanded: !anyExpanded })),
                  };
                })
              }
              onToggleExpand={(id) =>
                setCurrentSlot((prev) => ({
                  ...prev,
                  modules: prev.modules.map((m) =>
                    m.id === id ? { ...m, expanded: !m.expanded } : m
                  ),
                }))
              }
              onToggleLock={(id) =>
                setCurrentSlot((prev) => ({
                  ...prev,
                  modules: prev.modules.map((m) =>
                    m.id === id ? { ...m, locked: !m.locked } : m
                  ),
                }))
              }
              onToggleEnabled={(id) =>
                setCurrentSlot((prev) => ({
                  ...prev,
                  modules: prev.modules.map((m) =>
                    m.id === id && !m.locked ? { ...m, enabled: !m.enabled } : m
                  ),
                  fxModified: true,
                }))
              }
              onDeleteModule={(id) =>
                setCurrentSlot((prev) => ({
                  ...prev,
                  modules: prev.modules.filter((m) => m.id !== id),
                  fxModified: true,
                }))
              }
              onReorderModules={(fromIdx, toIdx) =>
                setCurrentSlot((prev) => {
                  const next = [...prev.modules];
                  const [moved] = next.splice(fromIdx, 1);
                  next.splice(toIdx, 0, moved);
                  return { ...prev, modules: next, fxModified: true };
                })
              }
              onUpdateParam={(id, key, value) =>
                setCurrentSlot((prev) => ({
                  ...prev,
                  modules: prev.modules.map((m) =>
                    m.id === id && !m.locked
                      ? { ...m, params: { ...m.params, [key]: value } }
                      : m
                  ),
                  fxModified: true,
                }))
              }
              onLoadIrFile={handleLoadIrFile}
              language={settings.language ?? 'ja'}
            />
          )}

          {activeTab === 'fx_pick' && (
            <FxLibraryScreen
              addedModuleTypes={currentSlot.modules.map((m) => m.type)}
              onAddModule={handleAddFxModule}
            />
          )}

          {activeTab === 'settings' && (
            <SettingsScreen
              settings={settings}
              dspEnabled={dspEnabled}
              shizukuConnected={shizukuConnected}
              envRouteLabel={envRouteDisplay}
              monitorSource={monitorSource}
              playlist={playlist}
              activeTrackIndex={activeTrackIndex}
              repeatMode={repeatMode}
              playback={playbackSnap}
              isExporting={isExporting}
              exportProgress={exportProgress}
              lastExportSummary={lastExportSummary}
              onUpdateSettings={(patch) => setSettings((prev) => ({ ...prev, ...patch }))}
              onExportAll={handleExportAllBundle}
              onExportAllJson={handleExportAllBundleJson}
              onExportCurrentPipelineJson={handleExportCurrentPipelineJson}
              onImportTxt={handleImportTxt}
              onRestartEngine={handleRestartEngine}
              onSelectMonitorSource={handleSelectMonitorSource}
              onAddPlaylistFiles={handleAddPlaylistFiles}
              onSelectTrack={(idx) => void loadTrackByIndex(idx, playlist, true)}
              onRemoveTrack={handleRemoveTrack}
              onClearPlaylist={handleClearPlaylist}
              onTogglePlayPause={handleTogglePlayPause}
              onStopPlayback={handleStopPlayback}
              onPrevTrack={handlePrevTrack}
              onNextTrack={handleNextTrack}
              onSeek={handleSeek}
              onCycleRepeatMode={handleCycleRepeatMode}
              onExportCurrentTrack={handleExportCurrentTrack}
              onExportPickedFile={handleExportPickedFile}
              onExportPlaylistBatch={handleExportPlaylistBatch}
            />
          )}
        </main>

        {/* Compact Mini Transport Bar (visible whenever a playlist track is loaded) */}
        {playlist.length > 0 && activeTrackIndex >= 0 && playlist[activeTrackIndex] && (
          <div className="h-9 px-3 bg-[#16191E] border-t border-[#232730] flex items-center gap-2 shrink-0">
            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                aria-label="前の曲"
                onClick={handlePrevTrack}
                className="w-6 h-6 rounded-[3px] bg-[#1C2027] hover:bg-[#232730] text-[#A1A8B3] hover:text-[#F2F4F7] flex items-center justify-center"
              >
                <SkipBack className="w-3 h-3" />
              </button>
              <button
                type="button"
                aria-label={playbackSnap.isPlaying ? '一時停止' : '再生'}
                onClick={handleTogglePlayPause}
                className="w-7 h-6 rounded-[3px] bg-[#1A313D] border border-[#4FA3C7] text-[#F2F4F7] flex items-center justify-center"
              >
                {playbackSnap.isPlaying ? (
                  <Pause className="w-3 h-3" />
                ) : (
                  <Play className="w-3 h-3" />
                )}
              </button>
              <button
                type="button"
                aria-label="次の曲"
                onClick={handleNextTrack}
                className="w-6 h-6 rounded-[3px] bg-[#1C2027] hover:bg-[#232730] text-[#A1A8B3] hover:text-[#F2F4F7] flex items-center justify-center"
              >
                <SkipForward className="w-3 h-3" />
              </button>
            </div>
            <span className="text-[11px] font-medium text-[#F2F4F7] truncate max-w-[34%]">
              {playlist[activeTrackIndex].name}
            </span>
            <div className="relative flex-1 h-4 flex items-center min-w-[60px]">
              <div className="w-full h-1 bg-[#0D0F12] rounded-[2px] overflow-hidden">
                <div
                  className="h-full bg-[#4FA3C7]"
                  style={{
                    width: `${
                      playbackSnap.durationSec > 0
                        ? Math.min(100, (playbackSnap.currentTimeSec / playbackSnap.durationSec) * 100)
                        : 0
                    }%`,
                  }}
                />
              </div>
              <input
                type="range"
                aria-label="ミニシークバー"
                min={0}
                max={playbackSnap.durationSec > 0 ? playbackSnap.durationSec : 1}
                step={0.1}
                value={
                  playbackSnap.durationSec > 0
                    ? Math.min(playbackSnap.durationSec, playbackSnap.currentTimeSec)
                    : 0
                }
                disabled={!playbackSnap.hasFile || playbackSnap.durationSec <= 0}
                onChange={(e) => handleSeek(parseFloat(e.target.value))}
                className="dsp-slider absolute inset-0 w-full bg-transparent"
              />
            </div>
            <span className="text-[10px] font-tnum text-[#A1A8B3] whitespace-nowrap shrink-0">
              {formatTimecode(playbackSnap.currentTimeSec)} /{' '}
              {formatTimecode(playbackSnap.durationSec || playlist[activeTrackIndex].durationSec || 0)}
            </span>
          </div>
        )}

        {/* Bottom Navigation (4 Tabs: EQ, FX, Select, Option) */}
        <nav className="h-14 bg-[#16191E] border-t border-[#232730] grid grid-cols-4 shrink-0">
          {(
            [
              { id: 'eq', label: 'EQ', Icon: Sliders },
              { id: 'fx_view', label: 'FX', Icon: Layers },
              { id: 'fx_pick', label: 'Select', Icon: PlusCircle },
              { id: 'settings', label: 'Option', Icon: SettingsIcon },
            ] as const
          ).map(({ id, label, Icon }) => {
            const active = activeTab === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => setActiveTab(id)}
                className={`flex flex-col items-center justify-center gap-0.5 transition-colors ${
                  active
                    ? 'bg-[#1C2027] text-[#4FA3C7]'
                    : 'text-[#A1A8B3] hover:text-[#F2F4F7]'
                }`}
              >
                <Icon className="w-4 h-4" />
                <span className="text-[11px] font-medium whitespace-nowrap">{label}</span>
              </button>
            );
          })}
        </nav>
      </div>

      {/* Preset Browser Bottom Sheet (EQ & FX with switcher & .txt I/O) */}
      <PresetBrowserSheet
        open={browserKind !== null}
        kind={browserKind ?? 'eq'}
        eqPresets={eqPresets}
        fxPresets={fxPresets}
        activeEqPresetId={currentSlot.activeEqPresetId}
        activeFxPresetId={currentSlot.activeFxPresetId}
        onSwitchKind={(nextKind) => setBrowserKind(nextKind)}
        onClose={() => setBrowserKind(null)}
        onApplyPreset={(id) => {
          if (browserKind === 'eq') handleApplyEqPreset(id);
          else if (browserKind === 'fx') handleApplyFxPreset(id);
        }}
        onToggleFavorite={(id) => {
          if (browserKind === 'eq') {
            setEqPresets((prev) =>
              prev.map((p) => (p.id === id ? { ...p, isFavorite: !p.isFavorite } : p))
            );
          } else if (browserKind === 'fx') {
            setFxPresets((prev) =>
              prev.map((p) => (p.id === id ? { ...p, isFavorite: !p.isFavorite } : p))
            );
          }
        }}
        onDownloadSingle={handleDownloadSingle}
        onDownloadSingleJson={handleDownloadSingleJson}
        onDeletePreset={handleDeletePreset}
        onSaveCustom={handleSaveCustomPreset}
        onExportAll={handleExportKindAll}
        onExportAllJson={handleExportKindAllJson}
        onImportTxt={handleImportTxt}
        onImportSplitEqTxt={handleImportSplitEqTxt}
      />
    </div>
  );
}
