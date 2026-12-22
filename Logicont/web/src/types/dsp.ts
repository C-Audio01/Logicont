export type TabId = 'eq' | 'fx_view' | 'fx_pick' | 'ai' | 'settings';
export type ChannelMode = 'L+R' | 'L' | 'R';
export type AbSlot = 'A' | 'B';
export type PresetCategoryFilter = 'All' | 'Favorites' | 'Stock' | 'Custom';
export type PresetSortMode = 'recent' | 'name' | 'favorites';
export type PresetTargetChannel = 'L+R' | 'L' | 'R' | 'L/R';

export type EqFilterType = 'PK' | 'LS' | 'HS' | 'LP' | 'HP' | 'BP' | 'NO' | 'AP';
export type EqPhaseMode = 'linear' | 'minimum';
export type EqFirTapCount = 2049 | 4097 | 8193 | 16385;

export type FxCategory =
  | 'All'
  | 'EQ'
  | 'Dynamics'
  | 'Saturation'
  | 'Spatial'
  | 'Reverb'
  | 'Lo-Fi'
  | 'Analyzer'
  | 'Basics'
  | 'Delay'
  | 'Modulation'
  | 'Resonator'
  | 'Restoration'
  | 'Control'
  | 'Other';

export interface EqBand {
  id: string;
  type?: EqFilterType; // defaults to 'PK'
  enabled?: boolean; // defaults to true
  freqHz: number; // 20..20000
  gainDb: number; // -20..20 (PK / LS / HS)
  q: number; // 0.2..15
}

export interface EqPreset {
  id: string;
  name: string;
  category: 'Stock' | 'Custom';
  isFavorite: boolean;
  lastUsedEpochMs: number;
  preGainDb: number;
  preGainDbL?: number;
  preGainDbR?: number;
  phaseMode?: EqPhaseMode;
  tapCount?: EqFirTapCount;
  targetChannel?: PresetTargetChannel;
  bandsL: EqBand[];
  bandsR: EqBand[] | null; // null when L+R linked or single-channel L preset
}

export interface FxModuleState {
  id: string;
  type: string;
  enabled: boolean;
  locked: boolean;
  expanded: boolean;
  params: Record<string, number>;
  stringParams?: Record<string, string>; // used for official EffeTune string params (e.g. Matrix 'mx')
  sectionLabel?: string; // used when type === 'Section'
  irFileName?: string; // used when type === 'IR Reverb'
}

export interface FxPreset {
  id: string;
  name: string;
  category: 'Stock' | 'Custom';
  isFavorite: boolean;
  lastUsedEpochMs: number;
  modules: FxModuleState[];
}

export interface FxParamSpec {
  key: string;
  label: string;
  min: number;
  max: number;
  step: number;
  defaultValue: number;
  unit: string;
  decimals?: number;
  options?: string[];
}

export interface FxDefinition {
  type: string;
  category: Exclude<FxCategory, 'All'>;
  description: string;
  descriptionJa?: string;
  hasGrMeter?: boolean;
  isControlSection?: boolean;
  params: FxParamSpec[];
}

export interface PipelineSlotState {
  // EQ state
  preGainDb: number;
  preGainDbL?: number;
  preGainDbR?: number;
  preGainLocked: boolean;
  eqLocked: boolean;
  eqPhaseMode: EqPhaseMode;
  eqTapCount: EqFirTapCount;
  chMode: ChannelMode;
  lastEditedChannel: 'L' | 'R';
  bandsL: EqBand[];
  bandsR: EqBand[];
  selectedBandIndex: number;
  activeEqPresetId: string | null;
  activeEqPresetName: string;
  eqModified: boolean;

  // FX state
  modules: FxModuleState[];
  activeFxPresetId: string | null;
  activeFxPresetName: string;
  fxModified: boolean;
}

export interface AppSettings {
  sampleRateHz: 'auto' | 44100 | 48000 | 88200 | 96000 | 192000;
  longPressMs: 250 | 400 | 600;
  persistentNotification: boolean;
  language?: 'ja' | 'en';
  audioBufferMs?: 100 | 150 | 200 | 300 | 400;
  ai?: AiSettings;
}

export type AiProvider = 'gemini' | 'openai' | 'anthropic';

export interface AiSettings {
  enabled: boolean;
  provider: AiProvider;
  apiKey: string;
  model: string;
  baseUrl?: string; // OpenAI-compatible custom endpoint
}

export interface AiTentativePreset {
  id: string;
  name: string;
  summary: string;
  modules: FxModuleState[];
  // Optional EQ changes proposed alongside the FX chain
  preGainDb?: number;
  bandsL?: EqBand[];
  savedFxPresetId?: string;
  savedEqPresetId?: string;
}

export interface AiChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  createdAtMs: number;
  preset?: AiTentativePreset;
  effectType?: string;
  isError?: boolean;
}

export interface AiEffectContext {
  type: string;
  category: string;
  description: string;
  paramsSummary: string;
}

