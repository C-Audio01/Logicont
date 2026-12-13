import type { EqBand, EqFilterType } from '../types/dsp';

export const MIN_FREQ_HZ = 10;
export const MAX_FREQ_HZ = 20000;
export const MIN_GAIN_DB = -24;
export const MAX_GAIN_DB = 24;
export const MIN_PREGAIN_DB = -24;
export const MAX_PREGAIN_DB = 12;
export const MIN_Q = 0.05;
export const MAX_Q = 40;

export const EQ_FILTER_TYPES: { type: EqFilterType; label: string; shortLabel: string; usesGain: boolean }[] = [
  { type: 'PK', label: 'Peaking', shortLabel: 'PK', usesGain: true },
  { type: 'LS', label: 'Low Shelf', shortLabel: 'LS', usesGain: true },
  { type: 'HS', label: 'High Shelf', shortLabel: 'HS', usesGain: true },
  { type: 'LP', label: 'Low Pass', shortLabel: 'LP', usesGain: false },
  { type: 'HP', label: 'High Pass', shortLabel: 'HP', usesGain: false },
  { type: 'BP', label: 'Band Pass', shortLabel: 'BP', usesGain: false },
  { type: 'NO', label: 'Notch', shortLabel: 'NO', usesGain: false },
  { type: 'AP', label: 'All Pass', shortLabel: 'AP', usesGain: false },
];

export function normalizeEqFilterType(raw?: string | null): EqFilterType {
  if (!raw) return 'PK';
  const u = raw.toUpperCase();
  if (u === 'PK' || u === 'PEAK' || u === 'PEAKING') return 'PK';
  if (u === 'LS' || u === 'LSC' || u === 'LOWSHELF') return 'LS';
  if (u === 'HS' || u === 'HSC' || u === 'HIGHSHELF') return 'HS';
  if (u === 'LP' || u === 'LPQ' || u === 'LOWPASS') return 'LP';
  if (u === 'HP' || u === 'HPQ' || u === 'HIGHPASS') return 'HP';
  if (u === 'BP' || u === 'BANDPASS') return 'BP';
  if (u === 'NO' || u === 'NOTCH') return 'NO';
  if (u === 'AP' || u === 'ALLPASS') return 'AP';
  return 'PK';
}

export function filterTypeUsesGain(type?: EqFilterType): boolean {
  const t = type ?? 'PK';
  return t === 'PK' || t === 'LS' || t === 'HS';
}

const LOG_MIN = Math.log10(MIN_FREQ_HZ);
const LOG_MAX = Math.log10(MAX_FREQ_HZ);
const LOG_SPAN = LOG_MAX - LOG_MIN;

export function clamp(val: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, val));
}

export function freqToNorm(freqHz: number): number {
  const f = clamp(freqHz, MIN_FREQ_HZ, MAX_FREQ_HZ);
  return (Math.log10(f) - LOG_MIN) / LOG_SPAN;
}

export function normToFreq(norm: number): number {
  const n = clamp(norm, 0, 1);
  return Math.pow(10, LOG_MIN + n * LOG_SPAN);
}

export function freqToX(freqHz: number, x0: number, width: number): number {
  return x0 + freqToNorm(freqHz) * width;
}

export function xToFreq(x: number, x0: number, width: number): number {
  if (width <= 0) return MIN_FREQ_HZ;
  return normToFreq((x - x0) / width);
}

export function dbToY(db: number, y0: number, height: number, minDb = -12, maxDb = 12): number {
  const norm = (maxDb - clamp(db, minDb, maxDb)) / (maxDb - minDb);
  return y0 + norm * height;
}

export function yToDb(y: number, y0: number, height: number, minDb = -12, maxDb = 12): number {
  if (height <= 0) return 0;
  const norm = clamp((y - y0) / height, 0, 1);
  return maxDb - norm * (maxDb - minDb);
}

export interface BiquadCoeff64 {
  b0: number;
  b1: number;
  b2: number;
  a0: number;
  a1: number;
  a2: number;
}

/**
 * Robert Bristow-Johnson Audio EQ Cookbook 64-bit coefficients for all 8 filter types.
 * Returns null if the band is disabled or mathematically unity-bypass (e.g. PK/LS/HS with 0 dB gain).
 */
export function computeBiquadCoeffs64(
  band: EqBand,
  sampleRateHz: number
): BiquadCoeff64 | null {
  if (band.enabled === false) return null;
  const type = normalizeEqFilterType(band.type);
  if (filterTypeUsesGain(type) && Math.abs(band.gainDb) < 0.001) return null;

  const sr = Math.max(8000, sampleRateHz || 48000);
  const nyquist = sr * 0.495;
  const fc = clamp(band.freqHz, MIN_FREQ_HZ, nyquist);
  const Q = clamp(band.q, MIN_Q, MAX_Q);
  const w0 = (2.0 * Math.PI * fc) / sr;
  const sinW0 = Math.sin(w0);
  const cosW0 = Math.cos(w0);
  const alpha = sinW0 / (2.0 * Q);

  if (type === 'PK') {
    const A = Math.pow(10.0, clamp(band.gainDb, MIN_GAIN_DB, MAX_GAIN_DB) / 40.0);
    return {
      b0: 1.0 + alpha * A,
      b1: -2.0 * cosW0,
      b2: 1.0 - alpha * A,
      a0: 1.0 + alpha / A,
      a1: -2.0 * cosW0,
      a2: 1.0 - alpha / A,
    };
  }

  if (type === 'LS') {
    const A = Math.pow(10.0, clamp(band.gainDb, MIN_GAIN_DB, MAX_GAIN_DB) / 40.0);
    const twoSqrtAAlpha = 2.0 * Math.sqrt(A) * alpha;
    return {
      b0: A * ((A + 1.0) - (A - 1.0) * cosW0 + twoSqrtAAlpha),
      b1: 2.0 * A * ((A - 1.0) - (A + 1.0) * cosW0),
      b2: A * ((A + 1.0) - (A - 1.0) * cosW0 - twoSqrtAAlpha),
      a0: (A + 1.0) + (A - 1.0) * cosW0 + twoSqrtAAlpha,
      a1: -2.0 * ((A - 1.0) + (A + 1.0) * cosW0),
      a2: (A + 1.0) + (A - 1.0) * cosW0 - twoSqrtAAlpha,
    };
  }

  if (type === 'HS') {
    const A = Math.pow(10.0, clamp(band.gainDb, MIN_GAIN_DB, MAX_GAIN_DB) / 40.0);
    const twoSqrtAAlpha = 2.0 * Math.sqrt(A) * alpha;
    return {
      b0: A * ((A + 1.0) + (A - 1.0) * cosW0 + twoSqrtAAlpha),
      b1: -2.0 * A * ((A - 1.0) + (A + 1.0) * cosW0),
      b2: A * ((A + 1.0) + (A - 1.0) * cosW0 - twoSqrtAAlpha),
      a0: (A + 1.0) - (A - 1.0) * cosW0 + twoSqrtAAlpha,
      a1: 2.0 * ((A - 1.0) - (A + 1.0) * cosW0),
      a2: (A + 1.0) - (A - 1.0) * cosW0 - twoSqrtAAlpha,
    };
  }

  if (type === 'LP') {
    return {
      b0: (1.0 - cosW0) * 0.5,
      b1: 1.0 - cosW0,
      b2: (1.0 - cosW0) * 0.5,
      a0: 1.0 + alpha,
      a1: -2.0 * cosW0,
      a2: 1.0 - alpha,
    };
  }

  if (type === 'HP') {
    return {
      b0: (1.0 + cosW0) * 0.5,
      b1: -(1.0 + cosW0),
      b2: (1.0 + cosW0) * 0.5,
      a0: 1.0 + alpha,
      a1: -2.0 * cosW0,
      a2: 1.0 - alpha,
    };
  }

  if (type === 'BP') {
    return {
      b0: alpha,
      b1: 0.0,
      b2: -alpha,
      a0: 1.0 + alpha,
      a1: -2.0 * cosW0,
      a2: 1.0 - alpha,
    };
  }

  if (type === 'NO') {
    return {
      b0: 1.0,
      b1: -2.0 * cosW0,
      b2: 1.0,
      a0: 1.0 + alpha,
      a1: -2.0 * cosW0,
      a2: 1.0 - alpha,
    };
  }

  // AP (Allpass)
  return {
    b0: 1.0 - alpha,
    b1: -2.0 * cosW0,
    b2: 1.0 + alpha,
    a0: 1.0 + alpha,
    a1: -2.0 * cosW0,
    a2: 1.0 - alpha,
  };
}

export function biquadCoeffMagnitudeSq(c: BiquadCoeff64, w: number): number {
  const cosW = Math.cos(w);
  const cos2W = Math.cos(2.0 * w);
  const num =
    c.b0 * c.b0 +
    c.b1 * c.b1 +
    c.b2 * c.b2 +
    2.0 * (c.b0 * c.b1 + c.b1 * c.b2) * cosW +
    2.0 * c.b0 * c.b2 * cos2W;
  const den =
    c.a0 * c.a0 +
    c.a1 * c.a1 +
    c.a2 * c.a2 +
    2.0 * (c.a0 * c.a1 + c.a1 * c.a2) * cosW +
    2.0 * c.a0 * c.a2 * cos2W;
  if (den <= 1e-24) return 1.0;
  return Math.max(0.0, num / den);
}

/**
 * Exact magnitude response in dB for any EqBand filter type (PK / LS / HS / LP / HP / BP / NO / AP).
 */
export function biquadBandMagnitudeDb(
  freqHz: number,
  band: EqBand,
  sampleRateHz: number
): number {
  const c = computeBiquadCoeffs64(band, sampleRateHz);
  if (!c) return 0;
  const sr = Math.max(8000, sampleRateHz || 48000);
  const f = clamp(freqHz, MIN_FREQ_HZ, sr * 0.495);
  const w = (2.0 * Math.PI * f) / sr;
  const magSq = biquadCoeffMagnitudeSq(c, w);
  if (magSq <= 1e-12) return -120;
  return 10.0 * Math.log10(magSq);
}

export const biquadPeakingMagnitudeDb = biquadBandMagnitudeDb;

export function computeTotalResponseDb(
  freqHz: number,
  preGainDb: number,
  bands: EqBand[],
  sampleRateHz: number
): number {
  let total = preGainDb;
  for (let i = 0; i < bands.length; i++) {
    total += biquadBandMagnitudeDb(freqHz, bands[i], sampleRateHz);
  }
  return total;
}

export function generateLogFrequencies(count = 140): number[] {
  const freqs: number[] = [];
  for (let i = 0; i < count; i++) {
    freqs.push(normToFreq(i / (count - 1)));
  }
  return freqs;
}

export function formatFreq(freqHz: number): string {
  if (freqHz >= 1000) {
    const khz = freqHz / 1000;
    return khz >= 10 ? `${khz.toFixed(1)} kHz` : `${khz.toFixed(2)} kHz`;
  }
  return `${Math.round(freqHz)} Hz`;
}

export function formatFreqCompact(freqHz: number): string {
  if (freqHz >= 1000) {
    const khz = freqHz / 1000;
    return khz >= 10 ? `${khz.toFixed(1)}k` : `${khz.toFixed(2)}k`;
  }
  return `${Math.round(freqHz)}`;
}

export function formatDb(db: number, withUnit = true): string {
  const fixed = db.toFixed(1);
  const signed = db > 0.04 ? `+${fixed}` : fixed === '-0.0' ? '0.0' : fixed;
  return withUnit ? `${signed} dB` : signed;
}
