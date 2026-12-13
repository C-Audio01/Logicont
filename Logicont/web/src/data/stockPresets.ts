import type { EqBand, EqPreset, FxPreset } from '../types/dsp';

const BAND_FREQS = [32, 64, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];

export function createBands(gains: number[], qs?: number[], freqs?: number[]): EqBand[] {
  return BAND_FREQS.map((defaultFreq, idx) => ({
    id: `b${idx + 1}`,
    freqHz: freqs?.[idx] ?? defaultFreq,
    gainDb: gains[idx] ?? 0,
    q: qs?.[idx] ?? 1.41,
  }));
}

export const DEFAULT_BANDS = createBands([0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);

/** EQ初期プリセットは空 */
export const STOCK_EQ_PRESETS: EqPreset[] = [];

/** FX初期プリセットは Tube 系・空間系の基本的な3種のみ */
export const STOCK_FX_PRESETS: FxPreset[] = [
  {
    id: 'fx_stock_tube_headphone',
    name: 'Analog Tube Headphone Stage',
    category: 'Stock',
    isFavorite: false,
    lastUsedEpochMs: 1700000000001,
    modules: [
      {
        id: 'm1',
        type: 'Tube Simulator',
        enabled: true,
        locked: false,
        expanded: false,
        params: { circuit: 0, drive: 26, bias: 14, sag: 22, tone: 0.8, mix: 70 },
      },
      {
        id: 'm2',
        type: 'Crossfeed Matrix',
        enabled: true,
        locked: false,
        expanded: false,
        params: { feed: 36, cutoff: 720, delay: 0.3 },
      },
      {
        id: 'm3',
        type: 'Studio Room Reverb',
        enabled: true,
        locked: false,
        expanded: false,
        params: { size: 38, decay: 1.0, damp: 8200, mix: 14 },
      },
    ],
  },
  {
    id: 'fx_stock_binaural_hall',
    name: 'Acoustic Concert Hall',
    category: 'Stock',
    isFavorite: false,
    lastUsedEpochMs: 1700000000002,
    modules: [
      {
        id: 'm1',
        type: 'M/S Stereo Widener',
        enabled: true,
        locked: false,
        expanded: false,
        params: { width: 125, center: 0, bassMono: 90 },
      },
      {
        id: 'm2',
        type: 'Concert Hall',
        enabled: true,
        locked: false,
        expanded: false,
        params: { preDelay: 22, decay: 2.2, mix: 18 },
      },
    ],
  },
  {
    id: 'fx_stock_ambient_space',
    name: 'Ambient Stereo Delay',
    category: 'Stock',
    isFavorite: false,
    lastUsedEpochMs: 1700000000003,
    modules: [
      {
        id: 'm1',
        type: 'Analog BBD Chorus',
        enabled: true,
        locked: false,
        expanded: false,
        params: { rate: 0.8, depth: 30, mix: 25 },
      },
      {
        id: 'm2',
        type: 'Precision Stereo Delay',
        enabled: true,
        locked: false,
        expanded: false,
        params: { timeL: 160, timeR: 240, feedback: 22, crossFeed: 30, mix: 15 },
      },
      {
        id: 'm3',
        type: 'Concert Hall',
        enabled: true,
        locked: false,
        expanded: false,
        params: { preDelay: 18, decay: 2.0, mix: 16 },
      },
    ],
  },
];
