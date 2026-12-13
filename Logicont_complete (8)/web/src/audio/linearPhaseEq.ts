import type { EqBand, EqFirTapCount, EqPhaseMode } from '../types/dsp';
import {
  type BiquadCoeff64,
  clamp,
  computeBiquadCoeffs64,
  normalizeEqFilterType,
} from './biquadMath';

export interface LinearPhaseGeometry {
  fftSize: number;
  tapCount: EqFirTapCount;
  halfTaps: number;
  blockSize: number;
}

export const EQ_FIR_TAP_OPTIONS: EqFirTapCount[] = [2049, 4097, 8193, 16385];

export function normalizeEqTapCount(
  raw: number | undefined,
  sampleRateHz = 48000
): EqFirTapCount {
  if (raw === 2049 || raw === 4097 || raw === 8193 || raw === 16385) return raw;
  return sampleRateHz > 64000 ? 16385 : 8193;
}

export function getLinearPhaseGeometry(
  sampleRateHz: number,
  requestedTapCount?: EqFirTapCount
): LinearPhaseGeometry {
  const tapCount = normalizeEqTapCount(requestedTapCount, sampleRateHz);
  if (tapCount === 2049) {
    return { fftSize: 4096, tapCount: 2049, halfTaps: 1024, blockSize: 1024 };
  }
  if (tapCount === 4097) {
    return { fftSize: 8192, tapCount: 4097, halfTaps: 2048, blockSize: 1024 };
  }
  if (tapCount === 8193) {
    return { fftSize: 16384, tapCount: 8193, halfTaps: 4096, blockSize: 2048 };
  }
  return { fftSize: 32768, tapCount: 16385, halfTaps: 8192, blockSize: 4096 };
}

const KAISER_BETA = 6.0;

interface FftPlan64 {
  n: number;
  bitRev: Uint32Array;
  cosTab: Float64Array;
  sinTab: Float64Array;
}

const fftPlanCache = new Map<number, FftPlan64>();

function getFftPlan64(n: number): FftPlan64 {
  const cached = fftPlanCache.get(n);
  if (cached) return cached;

  const bitRev = new Uint32Array(n);
  let bits = 0;
  while (1 << bits < n) bits++;
  for (let i = 0; i < n; i++) {
    let x = i;
    let r = 0;
    for (let b = 0; b < bits; b++) {
      r = (r << 1) | (x & 1);
      x >>= 1;
    }
    bitRev[i] = r;
  }

  const half = n >> 1;
  const cosTab = new Float64Array(half);
  const sinTab = new Float64Array(half);
  for (let k = 0; k < half; k++) {
    const angle = (-2.0 * Math.PI * k) / n;
    cosTab[k] = Math.cos(angle);
    sinTab[k] = Math.sin(angle);
  }

  const plan = { n, bitRev, cosTab, sinTab };
  fftPlanCache.set(n, plan);
  return plan;
}

/**
 * In-place Radix-2 Cooley-Tukey FFT on 64-bit IEEE-754 double Float64Arrays
 * with precomputed 64-bit twiddle factors.
 */
export function fft64(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  const { bitRev, cosTab, sinTab } = getFftPlan64(n);

  for (let i = 0; i < n; i++) {
    const j = bitRev[i];
    if (i < j) {
      const tr = re[i];
      re[i] = re[j];
      re[j] = tr;
      const ti = im[i];
      im[i] = im[j];
      im[j] = ti;
    }
  }

  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1;
    const step = n / len;
    for (let i = 0; i < n; i += len) {
      for (let j = 0, tw = 0; j < half; j++, tw += step) {
        const uIdx = i + j;
        const vIdx = uIdx + half;
        const wRe = cosTab[tw];
        const wIm = sinTab[tw];
        const tRe = re[vIdx] * wRe - im[vIdx] * wIm;
        const tIm = re[vIdx] * wIm + im[vIdx] * wRe;
        re[vIdx] = re[uIdx] - tRe;
        im[vIdx] = im[uIdx] - tIm;
        re[uIdx] += tRe;
        im[uIdx] += tIm;
      }
    }
  }
}

/**
 * In-place Inverse FFT on 64-bit Float64Arrays.
 */
export function ifft64(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  for (let i = 0; i < n; i++) {
    im[i] = -im[i];
  }
  fft64(re, im);
  const invN = 1.0 / n;
  for (let i = 0; i < n; i++) {
    re[i] *= invN;
    im[i] = -im[i] * invN;
  }
}

function besselI0(x: number): number {
  let sum = 1.0;
  let term = 1.0;
  const halfX = 0.5 * x;
  for (let k = 1; k <= 28; k++) {
    const t = halfX / k;
    term *= t * t;
    sum += term;
    if (term < 1e-16 * sum) break;
  }
  return sum;
}

const windowCache = new Map<number, Float64Array>();

function getKaiserWindow64(tapCount: number): Float64Array {
  const cached = windowCache.get(tapCount);
  if (cached) return cached;
  const win = new Float64Array(tapCount);
  const denom = tapCount - 1;
  const i0Beta = besselI0(KAISER_BETA);
  for (let n = 0; n < tapCount; n++) {
    const r = (2.0 * n) / denom - 1.0;
    const arg = KAISER_BETA * Math.sqrt(Math.max(0.0, 1.0 - r * r));
    win[n] = besselI0(arg) / i0Beta;
  }
  const M = (tapCount - 1) >> 1;
  win[M] = 1.0;
  for (let n = 0; n < M; n++) {
    const sym = 0.5 * (win[n] + win[tapCount - 1 - n]);
    win[n] = sym;
    win[tapCount - 1 - n] = sym;
  }
  windowCache.set(tapCount, win);
  return win;
}

function buildActiveBiquadCoeffs64(bands: EqBand[], sampleRateHz: number): BiquadCoeff64[] {
  const coeffs: BiquadCoeff64[] = [];
  for (let i = 0; i < bands.length; i++) {
    const b = bands[i];
    if (!b) continue;
    const c = computeBiquadCoeffs64(b, sampleRateHz);
    if (c) coeffs.push(c);
  }
  return coeffs;
}

export interface LinearPhaseFirKernel64 {
  ir: Float64Array;
  specRe: Float64Array;
  specIm: Float64Array;
  geometry: LinearPhaseGeometry;
}

/**
 * Designs a symmetric Type-I Linear-Phase FIR kernel and its complex FFT spectrum
 * in 64-bit IEEE-754 double precision (`Float64Array`), supporting all 8 filter types.
 */
export function designLinearPhaseFir64(
  preGainDb: number,
  bands: EqBand[],
  sampleRateHz: number,
  customGeomOrTaps?: LinearPhaseGeometry | EqFirTapCount
): LinearPhaseFirKernel64 {
  const sr = Math.max(8000, sampleRateHz || 48000);
  const geom: LinearPhaseGeometry =
    typeof customGeomOrTaps === 'number'
      ? getLinearPhaseGeometry(sr, customGeomOrTaps)
      : customGeomOrTaps ?? getLinearPhaseGeometry(sr);
  const { fftSize, tapCount, halfTaps } = geom;
  const preLinear = Math.pow(10.0, clamp(preGainDb, -24, 12) / 20.0);
  const coeffs = buildActiveBiquadCoeffs64(bands, sr);
  const halfFft = fftSize >> 1;

  const zpRe = new Float64Array(fftSize);
  const zpIm = new Float64Array(fftSize);

  for (let k = 0; k <= halfFft; k++) {
    let mag = preLinear;
    if (coeffs.length > 0) {
      const w = (2.0 * Math.PI * k) / fftSize;
      const cosW = Math.cos(w);
      const cos2W = Math.cos(2.0 * w);
      let magSq = 1.0;
      for (let i = 0; i < coeffs.length; i++) {
        const c = coeffs[i];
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
        if (den > 1e-24) {
          magSq *= Math.max(0.0, num / den);
        }
      }
      mag *= Math.sqrt(magSq);
    }
    zpRe[k] = mag;
    if (k > 0 && k < halfFft) {
      zpRe[fftSize - k] = mag;
    }
  }

  ifft64(zpRe, zpIm);

  const ir = new Float64Array(tapCount);
  const win = getKaiserWindow64(tapCount);
  for (let n = 0; n < tapCount; n++) {
    const idx = (n - halfTaps + fftSize) & (fftSize - 1);
    ir[n] = zpRe[idx] * win[n];
  }

  // Enforce exact even symmetry (constant linear-phase group delay = halfTaps samples)
  for (let n = 0; n <= halfTaps; n++) {
    const sym = 0.5 * (ir[n] + ir[tapCount - 1 - n]);
    ir[n] = sym;
    ir[tapCount - 1 - n] = sym;
  }

  const specRe = new Float64Array(fftSize);
  const specIm = new Float64Array(fftSize);
  specRe.set(ir, 0);
  fft64(specRe, specIm);

  return { ir, specRe, specIm, geometry: geom };
}

/**
 * 64-bit Double Direct Form II Transposed IIR Biquad cascade (Minimum-Phase EQ).
 */
export class MinimumPhaseChannel64 {
  private preLin = 1.0;
  private sections: {
    b0: number; b1: number; b2: number; a1: number; a2: number;
    z1: number; z2: number;
  }[] = [];

  public update(preGainDb: number, bands: EqBand[], sampleRateHz: number): void {
    this.preLin = Math.pow(10.0, clamp(preGainDb, -24, 12) / 20.0);
    const active = buildActiveBiquadCoeffs64(bands, sampleRateHz);
    const nextSections = active.map((c, idx) => {
      const prev = this.sections[idx];
      const invA0 = 1.0 / c.a0;
      return {
        b0: c.b0 * invA0,
        b1: c.b1 * invA0,
        b2: c.b2 * invA0,
        a1: c.a1 * invA0,
        a2: c.a2 * invA0,
        z1: prev ? prev.z1 : 0.0,
        z2: prev ? prev.z2 : 0.0,
      };
    });
    this.sections = nextSections;
  }

  public reset(): void {
    for (const s of this.sections) {
      s.z1 = 0.0;
      s.z2 = 0.0;
    }
  }

  public process(input: Float32Array | Float64Array, output: Float32Array | Float64Array): void {
    const len = input.length;
    const secs = this.sections;
    const pre = this.preLin;
    const nSec = secs.length;
    for (let i = 0; i < len; i++) {
      let x = input[i] * pre;
      for (let s = 0; s < nSec; s++) {
        const st = secs[s];
        const y = st.b0 * x + st.z1;
        st.z1 = st.b1 * x - st.a1 * y + st.z2;
        st.z2 = st.b2 * x - st.a2 * y;
        x = y;
      }
      output[i] = x;
    }
  }
}

export class MinimumPhaseStereoProcessor64 {
  public readonly sampleRateHz: number;
  public readonly left = new MinimumPhaseChannel64();
  public readonly right = new MinimumPhaseChannel64();

  constructor(sampleRateHz: number) {
    this.sampleRateHz = sampleRateHz;
  }

  public updateEq(preGainDb: number, bandsL: EqBand[], bandsR: EqBand[], sampleRateHz = this.sampleRateHz): void {
    this.left.update(preGainDb, bandsL, sampleRateHz);
    this.right.update(preGainDb, bandsR, sampleRateHz);
  }

  public reset(): void {
    this.left.reset();
    this.right.reset();
  }

  public processStereo(
    inL: Float32Array | Float64Array,
    inR: Float32Array | Float64Array,
    outL: Float32Array | Float64Array,
    outR: Float32Array | Float64Array
  ): void {
    this.left.process(inL, outL);
    this.right.process(inR, outR);
  }
}

/**
 * 64-bit Double Overlap-Save linear-phase FIR processor for a single audio channel.
 */
export class LinearPhaseChannel64 {
  public readonly fftSize: number;
  public readonly blockSize: number;
  private readonly inHistory: Float64Array;
  private readonly inStaging: Float64Array;
  private readonly outBlock: Float64Array;
  private readonly workRe: Float64Array;
  private readonly workIm: Float64Array;
  private readonly convRe: Float64Array;
  private readonly convIm: Float64Array;
  private readonly prevConvRe: Float64Array;
  private readonly prevConvIm: Float64Array;

  private currSpecRe: Float64Array;
  private currSpecIm: Float64Array;
  private renderedSpecRe: Float64Array;
  private renderedSpecIm: Float64Array;
  private hasPendingTransition = false;
  private pos = 0;

  constructor(initialKernel: LinearPhaseFirKernel64) {
    this.fftSize = initialKernel.geometry.fftSize;
    this.blockSize = initialKernel.geometry.blockSize;
    this.inHistory = new Float64Array(this.fftSize);
    this.inStaging = new Float64Array(this.blockSize);
    this.outBlock = new Float64Array(this.blockSize);
    this.workRe = new Float64Array(this.fftSize);
    this.workIm = new Float64Array(this.fftSize);
    this.convRe = new Float64Array(this.fftSize);
    this.convIm = new Float64Array(this.fftSize);
    this.prevConvRe = new Float64Array(this.fftSize);
    this.prevConvIm = new Float64Array(this.fftSize);

    this.currSpecRe = initialKernel.specRe;
    this.currSpecIm = initialKernel.specIm;
    this.renderedSpecRe = initialKernel.specRe;
    this.renderedSpecIm = initialKernel.specIm;
  }

  public setKernel(kernel: LinearPhaseFirKernel64): void {
    this.currSpecRe = kernel.specRe;
    this.currSpecIm = kernel.specIm;
    this.hasPendingTransition = true;
  }

  public reset(): void {
    this.inHistory.fill(0);
    this.inStaging.fill(0);
    this.outBlock.fill(0);
    this.renderedSpecRe = this.currSpecRe;
    this.renderedSpecIm = this.currSpecIm;
    this.hasPendingTransition = false;
    this.pos = 0;
  }

  private runBlock(): void {
    const N = this.fftSize;
    const B = this.blockSize;
    const keep = N - B;

    this.inHistory.copyWithin(0, B);
    this.inHistory.set(this.inStaging, keep);

    this.workRe.set(this.inHistory);
    this.workIm.fill(0);
    fft64(this.workRe, this.workIm);

    const hRe = this.currSpecRe;
    const hIm = this.currSpecIm;
    for (let k = 0; k < N; k++) {
      const xr = this.workRe[k];
      const xi = this.workIm[k];
      this.convRe[k] = xr * hRe[k] - xi * hIm[k];
      this.convIm[k] = xr * hIm[k] + xi * hRe[k];
    }
    ifft64(this.convRe, this.convIm);

    if (this.hasPendingTransition) {
      const pRe = this.renderedSpecRe;
      const pIm = this.renderedSpecIm;
      for (let k = 0; k < N; k++) {
        const xr = this.workRe[k];
        const xi = this.workIm[k];
        this.prevConvRe[k] = xr * pRe[k] - xi * pIm[k];
        this.prevConvIm[k] = xr * pIm[k] + xi * pRe[k];
      }
      ifft64(this.prevConvRe, this.prevConvIm);

      for (let i = 0; i < B; i++) {
        const alpha = 0.5 * (1.0 - Math.cos((Math.PI * i) / (B - 1)));
        this.outBlock[i] =
          this.prevConvRe[keep + i] * (1.0 - alpha) + this.convRe[keep + i] * alpha;
      }
      this.renderedSpecRe = hRe;
      this.renderedSpecIm = hIm;
      this.hasPendingTransition = false;
    } else {
      for (let i = 0; i < B; i++) {
        this.outBlock[i] = this.convRe[keep + i];
      }
    }
  }

  public process(input: Float32Array | Float64Array, output: Float32Array | Float64Array): void {
    const len = input.length;
    for (let i = 0; i < len; i++) {
      output[i] = this.outBlock[this.pos];
      this.inStaging[this.pos] = input[i];
      this.pos++;
      if (this.pos >= this.blockSize) {
        this.runBlock();
        this.pos = 0;
      }
    }
  }
}

export class LinearPhaseStereoProcessor64 {
  public readonly sampleRateHz: number;
  public geometry: LinearPhaseGeometry;
  public left: LinearPhaseChannel64;
  public right: LinearPhaseChannel64;

  constructor(sampleRateHz: number, requestedTapCount?: EqFirTapCount) {
    this.sampleRateHz = sampleRateHz;
    this.geometry = getLinearPhaseGeometry(sampleRateHz, requestedTapCount);
    const flat = designLinearPhaseFir64(0, [], sampleRateHz, this.geometry);
    this.left = new LinearPhaseChannel64(flat);
    this.right = new LinearPhaseChannel64(flat);
  }

  public updateEq(
    preGainDb: number,
    bandsL: EqBand[],
    bandsR: EqBand[],
    sampleRateHz = this.sampleRateHz,
    requestedTapCount?: EqFirTapCount
  ): void {
    const nextGeom = getLinearPhaseGeometry(sampleRateHz, requestedTapCount ?? this.geometry.tapCount);
    const kL = designLinearPhaseFir64(preGainDb, bandsL, sampleRateHz, nextGeom);
    const kR = designLinearPhaseFir64(preGainDb, bandsR, sampleRateHz, nextGeom);
    if (nextGeom.tapCount !== this.geometry.tapCount) {
      this.geometry = nextGeom;
      this.left = new LinearPhaseChannel64(kL);
      this.right = new LinearPhaseChannel64(kR);
    } else {
      this.left.setKernel(kL);
      this.right.setKernel(kR);
    }
  }

  public reset(): void {
    this.left.reset();
    this.right.reset();
  }

  public processStereo(
    inL: Float32Array | Float64Array,
    inR: Float32Array | Float64Array,
    outL: Float32Array | Float64Array,
    outR: Float32Array | Float64Array
  ): void {
    this.left.process(inL, outL);
    this.right.process(inR, outR);
  }
}

export interface SerializedEqBandMessage {
  type: string;
  enabled: boolean;
  freqHz: number;
  gainDb: number;
  q: number;
}

export function serializeEqBandsForWorklet(bands: EqBand[]): SerializedEqBandMessage[] {
  return bands.map((b) => ({
    type: normalizeEqFilterType(b.type),
    enabled: b.enabled !== false,
    freqHz: b.freqHz,
    gainDb: b.gainDb,
    q: b.q,
  }));
}

export function normalizeEqPhaseMode(mode?: string): EqPhaseMode {
  return mode === 'minimum' ? 'minimum' : 'linear';
}

/**
 * Generates self-contained AudioWorkletProcessor code executing 64-bit Float64Array
 * Dual-Mode EQ:
 * - Linear-Phase FIR convolution (Overlap-Save, selectable 2049/4097/8193/16385 taps, Kaiser beta=6.0)
 * - Minimum-Phase 64-bit IIR Direct Form II Transposed biquad cascade (zero latency, all 8 filter types)
 */
export function buildLinearPhaseWorkletCode(): string {
  return `
const KAISER_BETA = ${KAISER_BETA};

function clamp64(v, min, max) {
  return v < min ? min : v > max ? max : v;
}

function getGeometry(sr, reqTaps) {
  const taps = (reqTaps === 2049 || reqTaps === 4097 || reqTaps === 8193 || reqTaps === 16385)
    ? reqTaps
    : (sr > 64000 ? 16385 : 8193);
  if (taps === 2049) return { fftSize: 4096, tapCount: 2049, halfTaps: 1024, blockSize: 1024 };
  if (taps === 4097) return { fftSize: 8192, tapCount: 4097, halfTaps: 2048, blockSize: 1024 };
  if (taps === 8193) return { fftSize: 16384, tapCount: 8193, halfTaps: 4096, blockSize: 2048 };
  return { fftSize: 32768, tapCount: 16385, halfTaps: 8192, blockSize: 4096 };
}

function besselI0(x) {
  let sum = 1.0, term = 1.0;
  const halfX = 0.5 * x;
  for (let k = 1; k <= 28; k++) {
    const t = halfX / k;
    term *= t * t;
    sum += term;
    if (term < 1e-16 * sum) break;
  }
  return sum;
}

const PLAN_CACHE = new Map();
function getFftPlan(fftSize) {
  let plan = PLAN_CACHE.get(fftSize);
  if (plan) return plan;
  const bitRev = new Uint32Array(fftSize);
  let bits = 0;
  while ((1 << bits) < fftSize) bits++;
  for (let i = 0; i < fftSize; i++) {
    let x = i, r = 0;
    for (let b = 0; b < bits; b++) { r = (r << 1) | (x & 1); x >>= 1; }
    bitRev[i] = r;
  }
  const half = fftSize >> 1;
  const cosTab = new Float64Array(half);
  const sinTab = new Float64Array(half);
  for (let k = 0; k < half; k++) {
    const a = (-2.0 * Math.PI * k) / fftSize;
    cosTab[k] = Math.cos(a);
    sinTab[k] = Math.sin(a);
  }
  plan = { n: fftSize, bitRev, cosTab, sinTab };
  PLAN_CACHE.set(fftSize, plan);
  return plan;
}

const WIN_CACHE = new Map();
function getKaiserWin(tapCount) {
  let win = WIN_CACHE.get(tapCount);
  if (win) return win;
  win = new Float64Array(tapCount);
  const denom = tapCount - 1;
  const halfTaps = denom >> 1;
  const i0Beta = besselI0(KAISER_BETA);
  for (let n = 0; n < tapCount; n++) {
    const r = (2.0 * n) / denom - 1.0;
    const arg = KAISER_BETA * Math.sqrt(Math.max(0.0, 1.0 - r * r));
    win[n] = besselI0(arg) / i0Beta;
  }
  win[halfTaps] = 1.0;
  for (let n = 0; n < halfTaps; n++) {
    const sym = 0.5 * (win[n] + win[tapCount - 1 - n]);
    win[n] = sym;
    win[tapCount - 1 - n] = sym;
  }
  WIN_CACHE.set(tapCount, win);
  return win;
}

function fft64(re, im, plan) {
  const N = plan.n, bitRev = plan.bitRev, cosTab = plan.cosTab, sinTab = plan.sinTab;
  for (let i = 0; i < N; i++) {
    const j = bitRev[i];
    if (i < j) {
      const tr = re[i]; re[i] = re[j]; re[j] = tr;
      const ti = im[i]; im[i] = im[j]; im[j] = ti;
    }
  }
  for (let len = 2; len <= N; len <<= 1) {
    const half = len >> 1;
    const step = N / len;
    for (let i = 0; i < N; i += len) {
      for (let j = 0, tw = 0; j < half; j++, tw += step) {
        const uIdx = i + j;
        const vIdx = uIdx + half;
        const wRe = cosTab[tw];
        const wIm = sinTab[tw];
        const tRe = re[vIdx] * wRe - im[vIdx] * wIm;
        const tIm = re[vIdx] * wIm + im[vIdx] * wRe;
        re[vIdx] = re[uIdx] - tRe;
        im[vIdx] = im[uIdx] - tIm;
        re[uIdx] += tRe;
        im[uIdx] += tIm;
      }
    }
  }
}

function ifft64(re, im, plan) {
  const N = plan.n;
  for (let i = 0; i < N; i++) im[i] = -im[i];
  fft64(re, im, plan);
  const invN = 1.0 / N;
  for (let i = 0; i < N; i++) {
    re[i] *= invN;
    im[i] = -im[i] * invN;
  }
}

function computeBandCoeffs(bands, sr) {
  const nyquist = sr * 0.495;
  const coeffs = [];
  if (!Array.isArray(bands)) return coeffs;
  for (let i = 0; i < bands.length; i++) {
    const b = bands[i];
    if (!b || b.enabled === false) continue;
    const type = b.type || 'PK';
    const usesGain = type === 'PK' || type === 'LS' || type === 'HS';
    if (usesGain && Math.abs(b.gainDb) < 0.001) continue;
    const fc = clamp64(b.freqHz, 10.0, nyquist);
    const q = clamp64(b.q, 0.05, 40.0);
    const w0 = (2.0 * Math.PI * fc) / sr;
    const sinW0 = Math.sin(w0);
    const cosW0 = Math.cos(w0);
    const alpha = sinW0 / (2.0 * q);
    if (type === 'PK') {
      const A = Math.pow(10.0, clamp64(b.gainDb, -24.0, 24.0) / 40.0);
      coeffs.push({ b0: 1 + alpha * A, b1: -2 * cosW0, b2: 1 - alpha * A, a0: 1 + alpha / A, a1: -2 * cosW0, a2: 1 - alpha / A });
    } else if (type === 'LS') {
      const A = Math.pow(10.0, clamp64(b.gainDb, -24.0, 24.0) / 40.0);
      const twoSqrt = 2.0 * Math.sqrt(A) * alpha;
      coeffs.push({
        b0: A * ((A + 1) - (A - 1) * cosW0 + twoSqrt),
        b1: 2 * A * ((A - 1) - (A + 1) * cosW0),
        b2: A * ((A + 1) - (A - 1) * cosW0 - twoSqrt),
        a0: (A + 1) + (A - 1) * cosW0 + twoSqrt,
        a1: -2 * ((A - 1) + (A + 1) * cosW0),
        a2: (A + 1) + (A - 1) * cosW0 - twoSqrt,
      });
    } else if (type === 'HS') {
      const A = Math.pow(10.0, clamp64(b.gainDb, -24.0, 24.0) / 40.0);
      const twoSqrt = 2.0 * Math.sqrt(A) * alpha;
      coeffs.push({
        b0: A * ((A + 1) + (A - 1) * cosW0 + twoSqrt),
        b1: -2 * A * ((A - 1) + (A + 1) * cosW0),
        b2: A * ((A + 1) + (A - 1) * cosW0 - twoSqrt),
        a0: (A + 1) - (A - 1) * cosW0 + twoSqrt,
        a1: 2 * ((A - 1) - (A + 1) * cosW0),
        a2: (A + 1) - (A - 1) * cosW0 - twoSqrt,
      });
    } else if (type === 'LP') {
      coeffs.push({ b0: (1 - cosW0) * 0.5, b1: 1 - cosW0, b2: (1 - cosW0) * 0.5, a0: 1 + alpha, a1: -2 * cosW0, a2: 1 - alpha });
    } else if (type === 'HP') {
      coeffs.push({ b0: (1 + cosW0) * 0.5, b1: -(1 + cosW0), b2: (1 + cosW0) * 0.5, a0: 1 + alpha, a1: -2 * cosW0, a2: 1 - alpha });
    } else if (type === 'BP') {
      coeffs.push({ b0: alpha, b1: 0, b2: -alpha, a0: 1 + alpha, a1: -2 * cosW0, a2: 1 - alpha });
    } else if (type === 'NO') {
      coeffs.push({ b0: 1, b1: -2 * cosW0, b2: 1, a0: 1 + alpha, a1: -2 * cosW0, a2: 1 - alpha });
    } else if (type === 'AP') {
      coeffs.push({ b0: 1 - alpha, b1: -2 * cosW0, b2: 1 + alpha, a0: 1 + alpha, a1: -2 * cosW0, a2: 1 - alpha });
    }
  }
  return coeffs;
}

function designFirSpectrum64(preGainDb, bands, sr, geom) {
  const fftSize = geom.fftSize, tapCount = geom.tapCount, halfTaps = geom.halfTaps;
  const plan = getFftPlan(fftSize);
  const win = getKaiserWin(tapCount);
  const preLinear = Math.pow(10.0, clamp64(preGainDb, -24.0, 12.0) / 20.0);
  const coeffs = computeBandCoeffs(bands, sr);
  const halfFft = fftSize >> 1;
  const zpRe = new Float64Array(fftSize);
  const zpIm = new Float64Array(fftSize);

  for (let k = 0; k <= halfFft; k++) {
    let mag = preLinear;
    if (coeffs.length > 0) {
      const w = (2.0 * Math.PI * k) / fftSize;
      const cosW = Math.cos(w);
      const cos2W = Math.cos(2.0 * w);
      let magSq = 1.0;
      for (let i = 0; i < coeffs.length; i++) {
        const c = coeffs[i];
        const num = c.b0 * c.b0 + c.b1 * c.b1 + c.b2 * c.b2 +
          2.0 * (c.b0 * c.b1 + c.b1 * c.b2) * cosW + 2.0 * c.b0 * c.b2 * cos2W;
        const den = c.a0 * c.a0 + c.a1 * c.a1 + c.a2 * c.a2 +
          2.0 * (c.a0 * c.a1 + c.a1 * c.a2) * cosW + 2.0 * c.a0 * c.a2 * cos2W;
        if (den > 1e-24) magSq *= Math.max(0.0, num / den);
      }
      mag *= Math.sqrt(magSq);
    }
    zpRe[k] = mag;
    if (k > 0 && k < halfFft) zpRe[fftSize - k] = mag;
  }

  ifft64(zpRe, zpIm, plan);

  const ir = new Float64Array(tapCount);
  for (let n = 0; n < tapCount; n++) {
    const idx = (n - halfTaps + fftSize) & (fftSize - 1);
    ir[n] = zpRe[idx] * win[n];
  }
  for (let n = 0; n <= halfTaps; n++) {
    const sym = 0.5 * (ir[n] + ir[tapCount - 1 - n]);
    ir[n] = sym;
    ir[tapCount - 1 - n] = sym;
  }

  const specRe = new Float64Array(fftSize);
  const specIm = new Float64Array(fftSize);
  specRe.set(ir, 0);
  fft64(specRe, specIm, plan);
  return { specRe, specIm };
}

function makeFirChannelState(geom, initialSpec) {
  return {
    geom,
    plan: getFftPlan(geom.fftSize),
    keepSize: geom.fftSize - geom.blockSize,
    inHistory: new Float64Array(geom.fftSize),
    inStaging: new Float64Array(geom.blockSize),
    outBlock: new Float64Array(geom.blockSize),
    workRe: new Float64Array(geom.fftSize),
    workIm: new Float64Array(geom.fftSize),
    convRe: new Float64Array(geom.fftSize),
    convIm: new Float64Array(geom.fftSize),
    prevConvRe: new Float64Array(geom.fftSize),
    prevConvIm: new Float64Array(geom.fftSize),
    currSpecRe: initialSpec.specRe,
    currSpecIm: initialSpec.specIm,
    renderedSpecRe: initialSpec.specRe,
    renderedSpecIm: initialSpec.specIm,
    hasPendingTransition: false,
    pos: 0,
  };
}

function processFirChannel(ch, input, output) {
  const len = input.length;
  const B = ch.geom.blockSize;
  const N = ch.geom.fftSize;
  const K = ch.keepSize;
  const plan = ch.plan;
  for (let i = 0; i < len; i++) {
    output[i] = ch.outBlock[ch.pos];
    ch.inStaging[ch.pos] = input[i];
    ch.pos++;
    if (ch.pos >= B) {
      ch.inHistory.copyWithin(0, B);
      ch.inHistory.set(ch.inStaging, K);
      ch.workRe.set(ch.inHistory);
      ch.workIm.fill(0);
      fft64(ch.workRe, ch.workIm, plan);

      const hRe = ch.currSpecRe;
      const hIm = ch.currSpecIm;
      for (let k = 0; k < N; k++) {
        const xr = ch.workRe[k];
        const xi = ch.workIm[k];
        ch.convRe[k] = xr * hRe[k] - xi * hIm[k];
        ch.convIm[k] = xr * hIm[k] + xi * hRe[k];
      }
      ifft64(ch.convRe, ch.convIm, plan);

      if (ch.hasPendingTransition) {
        const pRe = ch.renderedSpecRe;
        const pIm = ch.renderedSpecIm;
        for (let k = 0; k < N; k++) {
          const xr = ch.workRe[k];
          const xi = ch.workIm[k];
          ch.prevConvRe[k] = xr * pRe[k] - xi * pIm[k];
          ch.prevConvIm[k] = xr * pIm[k] + xi * pRe[k];
        }
        ifft64(ch.prevConvRe, ch.prevConvIm, plan);
        for (let j = 0; j < B; j++) {
          const alpha = 0.5 * (1.0 - Math.cos((Math.PI * j) / (B - 1)));
          ch.outBlock[j] = ch.prevConvRe[K + j] * (1.0 - alpha) + ch.convRe[K + j] * alpha;
        }
        ch.renderedSpecRe = hRe;
        ch.renderedSpecIm = hIm;
        ch.hasPendingTransition = false;
      } else {
        for (let j = 0; j < B; j++) {
          ch.outBlock[j] = ch.convRe[K + j];
        }
      }
      ch.pos = 0;
    }
  }
}

function makeIirState() {
  return { preLin: 1.0, sections: [] };
}

function updateIirState(st, preGainDb, bands, sr) {
  st.preLin = Math.pow(10.0, clamp64(preGainDb, -24.0, 12.0) / 20.0);
  const raw = computeBandCoeffs(bands, sr);
  st.sections = raw.map((c, idx) => {
    const prev = st.sections[idx];
    const invA0 = 1.0 / c.a0;
    return {
      b0: c.b0 * invA0, b1: c.b1 * invA0, b2: c.b2 * invA0,
      a1: c.a1 * invA0, a2: c.a2 * invA0,
      z1: prev ? prev.z1 : 0.0,
      z2: prev ? prev.z2 : 0.0,
    };
  });
}

function processIirChannel(st, input, output) {
  const len = input.length;
  const secs = st.sections;
  const nSec = secs.length;
  const pre = st.preLin;
  for (let i = 0; i < len; i++) {
    let x = input[i] * pre;
    for (let s = 0; s < nSec; s++) {
      const sec = secs[s];
      const y = sec.b0 * x + sec.z1;
      sec.z1 = sec.b1 * x - sec.a1 * y + sec.z2;
      sec.z2 = sec.b2 * x - sec.a2 * y;
      x = y;
    }
    output[i] = x;
  }
}

class AcousticLinearPhaseEq64 extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.phaseMode = 'linear';
    const init = options && options.processorOptions ? options.processorOptions : null;
    const initTaps = init ? init.tapCount : undefined;
    const initPreL = init && typeof init.preGainDbL === 'number'
      ? init.preGainDbL
      : (init && typeof init.preGainDb === 'number' ? init.preGainDb : 0);
    const initPreR = init && typeof init.preGainDbR === 'number'
      ? init.preGainDbR
      : (init && typeof init.preGainDb === 'number' ? init.preGainDb : 0);
    const initBandsL = init && Array.isArray(init.bandsL) ? init.bandsL : [];
    const initBandsR = init && Array.isArray(init.bandsR) ? init.bandsR : [];
    this.geom = getGeometry(sampleRate, initTaps);
    const specL = designFirSpectrum64(initPreL, initBandsL, sampleRate, this.geom);
    const specR =
      initPreL === initPreR && JSON.stringify(initBandsL) === JSON.stringify(initBandsR)
        ? specL
        : designFirSpectrum64(initPreR, initBandsR, sampleRate, this.geom);
    this.chL = makeFirChannelState(this.geom, specL);
    this.chR = makeFirChannelState(this.geom, specR);
    this.iirL = makeIirState();
    this.iirR = makeIirState();
    this.port.onmessage = (ev) => {
      const d = ev.data;
      if (!d || d.type !== 'update_eq') return;
      this.phaseMode = 'linear';
      const preL = typeof d.preGainDbL === 'number' ? d.preGainDbL : d.preGainDb;
      const preR = typeof d.preGainDbR === 'number' ? d.preGainDbR : d.preGainDb;
      const nextGeom = getGeometry(sampleRate, d.tapCount);
      const nextL = designFirSpectrum64(preL, d.bandsL, sampleRate, nextGeom);
      const nextR = designFirSpectrum64(preR, d.bandsR, sampleRate, nextGeom);
      if (nextGeom.tapCount !== this.geom.tapCount || d.immediate) {
        this.geom = nextGeom;
        this.chL = makeFirChannelState(nextGeom, nextL);
        this.chR = makeFirChannelState(nextGeom, nextR);
      } else {
        this.chL.currSpecRe = nextL.specRe;
        this.chL.currSpecIm = nextL.specIm;
        this.chL.hasPendingTransition = true;
        this.chR.currSpecRe = nextR.specRe;
        this.chR.currSpecIm = nextR.specIm;
        this.chR.hasPendingTransition = true;
      }
    };
  }

  process(inputs, outputs) {
    const inBus = inputs[0];
    const outBus = outputs[0];
    if (!outBus || outBus.length === 0) return true;
    const outL = outBus[0];
    const outR = outBus[1] || outL;
    const inL = inBus && inBus[0] ? inBus[0] : new Float32Array(outL.length);
    const inR = inBus && inBus[1] ? inBus[1] : inL;

    if (this.phaseMode === 'minimum') {
      processIirChannel(this.iirL, inL, outL);
      if (outBus[1]) processIirChannel(this.iirR, inR, outR);
    } else {
      processFirChannel(this.chL, inL, outL);
      if (outBus[1]) processFirChannel(this.chR, inR, outR);
    }
    return true;
  }
}

registerProcessor('acoustic-linear-phase-eq64', AcousticLinearPhaseEq64);
`;
}
