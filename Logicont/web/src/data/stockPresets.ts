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

/** FX初期プリセットは本家EffeTuneパラメータ再構築のためリセット済み */
export const STOCK_FX_PRESETS: FxPreset[] = [];
