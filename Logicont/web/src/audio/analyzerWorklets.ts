import { clamp } from './biquadMath';

export interface LufsMetricsSnapshot {
  momentaryLufs: number;
  shortTermLufs: number;
  integratedLufs: number;
  lraLu: number;
  truePeakDb: number;
  maxTruePeakDb: number;
  peakDb: number;
  targetLufs: number;
}

export interface KWeightingCoeffs {
  s1b0: number;
  s1b1: number;
  s1b2: number;
  s1a1: number;
  s1a2: number;
  s2b0: number;
  s2b1: number;
  s2b2: number;
  s2a1: number;
  s2a2: number;
}

/**
 * Exact ITU-R BS.1770-4 K-weighting two-stage biquad coefficients for arbitrary sample rates.
 * At 48 kHz this reproduces ITU-R BS.1770-4 Table 1 & Table 2 to >12 decimal digits.
 */
export function computeKWeightingCoeffs(sampleRateHz: number): KWeightingCoeffs {
  const sr = Math.max(8000, sampleRateHz || 48000);

  // Stage 1: Acoustic pre-filter high-shelf (+4 dB)
  const f0_1 = 1681.974450955533;
  const G_1 = 3.999843853973347;
  const Q_1 = 0.7071752369554196;
  const K1 = Math.tan((Math.PI * f0_1) / sr);
  const Vh = Math.pow(10.0, G_1 / 20.0);
  const Vb = Math.pow(Vh, 0.4996667741545416);
  const a0_1 = 1.0 + K1 / Q_1 + K1 * K1;
  const s1b0 = (Vh + (Vb * K1) / Q_1 + K1 * K1) / a0_1;
  const s1b1 = (2.0 * (K1 * K1 - Vh)) / a0_1;
  const s1b2 = (Vh - (Vb * K1) / Q_1 + K1 * K1) / a0_1;
  const s1a1 = (2.0 * (K1 * K1 - 1.0)) / a0_1;
  const s1a2 = (1.0 - K1 / Q_1 + K1 * K1) / a0_1;

  // Stage 2: RLB weighting high-pass
  const f0_2 = 38.13547087602444;
  const Q_2 = 0.5003270373238773;
  const K2 = Math.tan((Math.PI * f0_2) / sr);
  const a0_2 = 1.0 + K2 / Q_2 + K2 * K2;
  const s2b0 = 1.0;
  const s2b1 = -2.0;
  const s2b2 = 1.0;
  const s2a1 = (2.0 * (K2 * K2 - 1.0)) / a0_2;
  const s2a2 = (1.0 - K2 / Q_2 + K2 * K2) / a0_2;

  return { s1b0, s1b1, s1b2, s1a1, s1a2, s2b0, s2b1, s2b2, s2a1, s2a2 };
}

function besselI0(x: number): number {
  let sum = 1.0;
  let term = 1.0;
  const halfX = x * 0.5;
  for (let k = 1; k <= 20; k++) {
    term *= (halfX / k) * (halfX / k);
    sum += term;
    if (term < 1e-14 * sum) break;
  }
  return sum;
}

/**
 * Designs a 4-phase polyphase 48-tap (12 taps/phase) Kaiser-windowed sinc FIR
 * for 4x oversampled True Peak estimation per ITU-R BS.1770-4 Annex 2.
 * Each phase is normalized to exact unity DC gain (sum = 1.0).
 */
export function buildTruePeak4xPolyphaseCoeffs(): Float64Array[] {
  const numPhases = 4;
  const tapsPerPhase = 12;
  const totalTaps = numPhases * tapsPerPhase; // 48
  const center = 24.0;
  const beta = 5.5;
  const invI0 = 1.0 / besselI0(beta);
  // Exact 4x oversampling low-pass cutoff: original Nyquist (0.5*fs) / (4*fs) = 0.125 cycles/sample
  const cutoff = 0.125;

  const proto = new Float64Array(totalTaps);
  for (let n = 0; n < totalTaps; n++) {
    const m = n - center;
    const sinc =
      Math.abs(m) < 1e-12
        ? 2.0 * cutoff
        : Math.sin(2.0 * Math.PI * cutoff * m) / (Math.PI * m);
    const ratio = (2.0 * n) / (totalTaps - 1) - 1.0;
    const win = besselI0(beta * Math.sqrt(Math.max(0.0, 1.0 - ratio * ratio))) * invI0;
    proto[n] = sinc * win;
  }

  const phases: Float64Array[] = [];
  for (let p = 0; p < numPhases; p++) {
    const c = new Float64Array(tapsPerPhase);
    let sum = 0.0;
    for (let k = 0; k < tapsPerPhase; k++) {
      const val = proto[k * numPhases + p];
      c[k] = val;
      sum += val;
    }
    const invSum = Math.abs(sum) > 1e-12 ? 1.0 / sum : 1.0;
    for (let k = 0; k < tapsPerPhase; k++) {
      c[k] *= invSum;
    }
    phases.push(c);
  }
  return phases;
}

const HIST_MIN_LUFS = -70.0;
const HIST_STEP = 0.1;
const HIST_BINS = 801; // -70.0 to +10.0 LUFS in 0.1 LU steps

function lufsToBin(lufs: number): number {
  const idx = Math.floor((lufs - HIST_MIN_LUFS) / HIST_STEP + 0.5);
  return idx < 0 ? 0 : idx >= HIST_BINS ? HIST_BINS - 1 : idx;
}

function binToLufs(bin: number): number {
  return HIST_MIN_LUFS + bin * HIST_STEP;
}

/**
 * 64-bit ITU-R BS.1770-4 / EBU R128 Loudness + LRA + 4x True Peak Core.
 * Shared design between Node verification tests and the `acoustic-lufs-meter64` AudioWorklet.
 */
export class LufsLoudnessCore64 {
  private readonly sr: number;
  private readonly coeffs: KWeightingCoeffs;
  private readonly subBlockSamples: number;
  private readonly tpPhases: Float64Array[];

  // K-weighting biquad states (Stage 1 & Stage 2, L & R)
  private s1x1L = 0; private s1x2L = 0; private s1y1L = 0; private s1y2L = 0;
  private s1x1R = 0; private s1x2R = 0; private s1y1R = 0; private s1y2R = 0;
  private s2x1L = 0; private s2x2L = 0; private s2y1L = 0; private s2y2L = 0;
  private s2x1R = 0; private s2x2R = 0; private s2y1R = 0; private s2y2R = 0;

  // 4x True Peak polyphase delay lines (12 taps per channel)
  private readonly tpHistL = new Float64Array(12);
  private readonly tpHistR = new Float64Array(12);
  private tpIdx = 0;

  // 100 ms sub-block accumulator
  private subSumSq = 0;
  private subCount = 0;
  private subTruePeak = 0;
  private subSamplePeak = 0;

  // Sliding 100 ms sub-block ring (up to 100 blocks = 10 s)
  private readonly maxSubBlocks = 100;
  private readonly subRing = new Float64Array(100);
  private subRingPos = 0;
  private totalSubBlocks = 0;

  // Histograms for O(1) memory exact gated Integrated LUFS & LRA
  private readonly intCounts = new Uint32Array(HIST_BINS);
  private readonly intEnergy = new Float64Array(HIST_BINS);
  private intTotalCount = 0;
  private intTotalEnergy = 0;

  private readonly lraCounts = new Uint32Array(HIST_BINS);
  private readonly lraEnergy = new Float64Array(HIST_BINS);
  private lraTotalCount = 0;
  private lraTotalEnergy = 0;

  // Parameters & current snapshot
  private targetLufs = -14.0;
  private shortTermBlocks = 30; // 3.0 s default

  public momentaryLufs = -70.0;
  public shortTermLufs = -70.0;
  public integratedLufs = -70.0;
  public lraLu = 0.0;
  public truePeakDb = -70.0;
  public maxTruePeakDb = -70.0;
  public samplePeakDb = -70.0;

  constructor(sampleRateHz: number) {
    this.sr = Math.max(8000, sampleRateHz || 48000);
    this.coeffs = computeKWeightingCoeffs(this.sr);
    this.subBlockSamples = Math.max(128, Math.round(this.sr * 0.1));
    this.tpPhases = buildTruePeak4xPolyphaseCoeffs();
  }

  public setParams(targetLufs: number, windowSec: number): void {
    this.targetLufs = clamp(targetLufs, -24, -6);
    this.shortTermBlocks = clamp(Math.round(windowSec * 10), 10, 100);
  }

  public reset(): void {
    this.subSumSq = 0;
    this.subCount = 0;
    this.subTruePeak = 0;
    this.subSamplePeak = 0;
    this.subRing.fill(0);
    this.subRingPos = 0;
    this.totalSubBlocks = 0;
    this.intCounts.fill(0);
    this.intEnergy.fill(0);
    this.intTotalCount = 0;
    this.intTotalEnergy = 0;
    this.lraCounts.fill(0);
    this.lraEnergy.fill(0);
    this.lraTotalCount = 0;
    this.lraTotalEnergy = 0;
    this.momentaryLufs = -70.0;
    this.shortTermLufs = -70.0;
    this.integratedLufs = -70.0;
    this.lraLu = 0.0;
    this.truePeakDb = -70.0;
    this.maxTruePeakDb = -70.0;
    this.samplePeakDb = -70.0;
  }

  private energyToLufs(meanSq: number): number {
    if (meanSq <= 1e-10) return -70.0;
    return clamp(-0.691 + 10.0 * Math.log10(meanSq), -70.0, 10.0);
  }

  private linToDb(v: number): number {
    if (v <= 1e-5) return -70.0;
    return clamp(20.0 * Math.log10(v), -70.0, 12.0);
  }

  private ringMean(numBlocks: number): number {
    const avail = Math.min(numBlocks, this.totalSubBlocks);
    if (avail <= 0) return 0;
    let sum = 0;
    for (let k = 0; k < avail; k++) {
      const idx = (this.subRingPos - 1 - k + this.maxSubBlocks) % this.maxSubBlocks;
      sum += this.subRing[idx];
    }
    return sum / avail;
  }

  private recomputeIntegrated(): number {
    if (this.intTotalCount <= 0 || this.intTotalEnergy <= 1e-12) return -70.0;
    const ungatedLufs = -0.691 + 10.0 * Math.log10(this.intTotalEnergy / this.intTotalCount);
    const relThresh = ungatedLufs - 10.0;
    const startBin = lufsToBin(relThresh);
    let gatedCount = 0;
    let gatedEnergy = 0;
    for (let b = startBin; b < HIST_BINS; b++) {
      if (binToLufs(b) > relThresh) {
        gatedCount += this.intCounts[b];
        gatedEnergy += this.intEnergy[b];
      }
    }
    if (gatedCount <= 0 || gatedEnergy <= 1e-12) return -70.0;
    return clamp(-0.691 + 10.0 * Math.log10(gatedEnergy / gatedCount), -70.0, 10.0);
  }

  private recomputeLra(): number {
    if (this.lraTotalCount < 2 || this.lraTotalEnergy <= 1e-12) return 0.0;
    const ungatedSt = -0.691 + 10.0 * Math.log10(this.lraTotalEnergy / this.lraTotalCount);
    const relThresh = ungatedSt - 20.0;
    const startBin = lufsToBin(relThresh);
    let gatedTotal = 0;
    for (let b = startBin; b < HIST_BINS; b++) {
      if (binToLufs(b) > relThresh) {
        gatedTotal += this.lraCounts[b];
      }
    }
    if (gatedTotal < 2) return 0.0;

    const p10Target = gatedTotal * 0.10;
    const p95Target = gatedTotal * 0.95;
    let acc = 0;
    let p10 = HIST_MIN_LUFS;
    let p95 = HIST_MIN_LUFS;
    let found10 = false;
    let found95 = false;

    for (let b = startBin; b < HIST_BINS; b++) {
      if (binToLufs(b) <= relThresh) continue;
      const cnt = this.lraCounts[b];
      if (cnt === 0) continue;
      const prev = acc;
      acc += cnt;
      const val = binToLufs(b);
      if (!found10 && acc >= p10Target) {
        const frac = (p10Target - prev) / cnt;
        p10 = val - 0.5 * HIST_STEP + frac * HIST_STEP;
        found10 = true;
      }
      if (!found95 && acc >= p95Target) {
        const frac = (p95Target - prev) / cnt;
        p95 = val - 0.5 * HIST_STEP + frac * HIST_STEP;
        found95 = true;
        break;
      }
    }
    return Math.max(0.0, p95 - p10);
  }

  private finishSubBlock(): void {
    const subMeanSq = this.subSumSq / Math.max(1, this.subCount);
    this.subRing[this.subRingPos] = subMeanSq;
    this.subRingPos = (this.subRingPos + 1) % this.maxSubBlocks;
    this.totalSubBlocks++;

    // 400 ms Momentary (4 x 100 ms overlapping blocks)
    const mMean = this.ringMean(4);
    this.momentaryLufs = this.energyToLufs(mMean);

    // Configurable Short-Term window (default 3.0 s = 30 x 100 ms)
    const stMean = this.ringMean(this.shortTermBlocks);
    this.shortTermLufs = this.energyToLufs(stMean);

    // ITU-R BS.1770-4 Integrated LUFS gating (requires at least 400 ms)
    if (this.totalSubBlocks >= 4) {
      const mLufsRaw = mMean > 1e-12 ? -0.691 + 10.0 * Math.log10(mMean) : -120.0;
      if (mLufsRaw > -70.0) {
        const bin = lufsToBin(mLufsRaw);
        this.intCounts[bin]++;
        this.intEnergy[bin] += mMean;
        this.intTotalCount++;
        this.intTotalEnergy += mMean;
      }
      this.integratedLufs = this.recomputeIntegrated();
    }

    // EBU Tech 3342 LRA (always computed over exact 3.0 s = 30 x 100 ms blocks)
    if (this.totalSubBlocks >= 30) {
      const st3Mean = this.ringMean(30);
      const st3Raw = st3Mean > 1e-12 ? -0.691 + 10.0 * Math.log10(st3Mean) : -120.0;
      if (st3Raw > -70.0) {
        const bin = lufsToBin(st3Raw);
        this.lraCounts[bin]++;
        this.lraEnergy[bin] += st3Mean;
        this.lraTotalCount++;
        this.lraTotalEnergy += st3Mean;
      }
      this.lraLu = this.recomputeLra();
    }

    this.truePeakDb = this.linToDb(this.subTruePeak);
    this.samplePeakDb = this.linToDb(this.subSamplePeak);
    if (this.truePeakDb > this.maxTruePeakDb) {
      this.maxTruePeakDb = this.truePeakDb;
    }

    this.subSumSq = 0;
    this.subCount = 0;
    this.subTruePeak = 0;
    this.subSamplePeak = 0;
  }

  public processBlock(
    inL: Float32Array | Float64Array,
    inR: Float32Array | Float64Array
  ): boolean {
    const len = inL.length;
    const c = this.coeffs;
    const p0 = this.tpPhases[0];
    const p1 = this.tpPhases[1];
    const p2 = this.tpPhases[2];
    const p3 = this.tpPhases[3];
    let updated = false;

    for (let i = 0; i < len; i++) {
      const xl = inL[i];
      const xr = inR[i];

      // Sample peak
      const sp = Math.max(Math.abs(xl), Math.abs(xr));
      if (sp > this.subSamplePeak) this.subSamplePeak = sp;

      // 4x Oversampled True Peak via 48-tap polyphase FIR
      this.tpHistL[this.tpIdx] = xl;
      this.tpHistR[this.tpIdx] = xr;

      let y0L = 0, y1L = 0, y2L = 0, y3L = 0;
      let y0R = 0, y1R = 0, y2R = 0, y3R = 0;
      for (let k = 0; k < 12; k++) {
        const idx = (this.tpIdx - k + 12) % 12;
        const hL = this.tpHistL[idx];
        const hR = this.tpHistR[idx];
        y0L += hL * p0[k]; y1L += hL * p1[k]; y2L += hL * p2[k]; y3L += hL * p3[k];
        y0R += hR * p0[k]; y1R += hR * p1[k]; y2R += hR * p2[k]; y3R += hR * p3[k];
      }
      this.tpIdx = (this.tpIdx + 1) % 12;

      const tp = Math.max(
        Math.abs(y0L), Math.abs(y1L), Math.abs(y2L), Math.abs(y3L),
        Math.abs(y0R), Math.abs(y1R), Math.abs(y2R), Math.abs(y3R)
      );
      if (tp > this.subTruePeak) this.subTruePeak = tp;

      // K-weighting Stage 1 (pre-filter shelf)
      const s1L =
        c.s1b0 * xl + c.s1b1 * this.s1x1L + c.s1b2 * this.s1x2L -
        c.s1a1 * this.s1y1L - c.s1a2 * this.s1y2L;
      this.s1x2L = this.s1x1L; this.s1x1L = xl;
      this.s1y2L = this.s1y1L; this.s1y1L = s1L;

      const s1R =
        c.s1b0 * xr + c.s1b1 * this.s1x1R + c.s1b2 * this.s1x2R -
        c.s1a1 * this.s1y1R - c.s1a2 * this.s1y2R;
      this.s1x2R = this.s1x1R; this.s1x1R = xr;
      this.s1y2R = this.s1y1R; this.s1y1R = s1R;

      // K-weighting Stage 2 (RLB HPF)
      const kL =
        c.s2b0 * s1L + c.s2b1 * this.s2x1L + c.s2b2 * this.s2x2L -
        c.s2a1 * this.s2y1L - c.s2a2 * this.s2y2L;
      this.s2x2L = this.s2x1L; this.s2x1L = s1L;
      this.s2y2L = this.s2y1L; this.s2y1L = kL;

      const kR =
        c.s2b0 * s1R + c.s2b1 * this.s2x1R + c.s2b2 * this.s2x2R -
        c.s2a1 * this.s2y1R - c.s2a2 * this.s2y2R;
      this.s2x2R = this.s2x1R; this.s2x1R = s1R;
      this.s2y2R = this.s2y1R; this.s2y1R = kR;

      this.subSumSq += kL * kL + kR * kR;
      this.subCount++;
      if (this.subCount >= this.subBlockSamples) {
        this.finishSubBlock();
        updated = true;
      }
    }
    // Reflect short-burst peaks immediately even before a 100 ms sub-block boundary completes
    if (this.subSamplePeak > 0) {
      const spDb = this.linToDb(this.subSamplePeak);
      if (spDb > this.samplePeakDb) this.samplePeakDb = spDb;
    }
    if (this.subTruePeak > 0) {
      const tpDb = this.linToDb(this.subTruePeak);
      if (tpDb > this.truePeakDb) this.truePeakDb = tpDb;
      if (tpDb > this.maxTruePeakDb) this.maxTruePeakDb = tpDb;
    }
    return updated;
  }

  public getSnapshot(): LufsMetricsSnapshot {
    return {
      momentaryLufs: this.momentaryLufs,
      shortTermLufs: this.shortTermLufs,
      integratedLufs: this.integratedLufs,
      lraLu: this.lraLu,
      truePeakDb: this.truePeakDb,
      maxTruePeakDb: this.maxTruePeakDb,
      peakDb: this.samplePeakDb,
      targetLufs: this.targetLufs,
    };
  }
}

/**
 * Generates self-contained AudioWorklet code registering `acoustic-lufs-meter64`
 * (ITU-R BS.1770-4 / EBU R128 400ms gated Integrated LUFS, LRA, 4x polyphase True Peak).
 */
export function buildAnalyzerWorkletCode(): string {
  const phases = buildTruePeak4xPolyphaseCoeffs().map((arr) => Array.from(arr));
  const phasesJson = JSON.stringify(phases);

  return `
const TP_PHASES = ${phasesJson};
const HIST_MIN = -70.0;
const HIST_STEP = 0.1;
const HIST_BINS = 801;

function clampVal(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function lufsToBin(lufs) {
  const idx = Math.floor((lufs - HIST_MIN) / HIST_STEP + 0.5);
  return idx < 0 ? 0 : idx >= HIST_BINS ? HIST_BINS - 1 : idx;
}

class LufsMeter64Processor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.sr = Math.max(8000, sampleRate || 48000);
    this.subBlockSamples = Math.max(128, Math.round(this.sr * 0.1));

    // Exact ITU-R BS.1770-4 K-weighting coefficients for this.sr
    const f0_1 = 1681.974450955533;
    const G_1 = 3.999843853973347;
    const Q_1 = 0.7071752369554196;
    const K1 = Math.tan((Math.PI * f0_1) / this.sr);
    const Vh = Math.pow(10.0, G_1 / 20.0);
    const Vb = Math.pow(Vh, 0.4996667741545416);
    const a0_1 = 1.0 + K1 / Q_1 + K1 * K1;
    this.s1b0 = (Vh + (Vb * K1) / Q_1 + K1 * K1) / a0_1;
    this.s1b1 = (2.0 * (K1 * K1 - Vh)) / a0_1;
    this.s1b2 = (Vh - (Vb * K1) / Q_1 + K1 * K1) / a0_1;
    this.s1a1 = (2.0 * (K1 * K1 - 1.0)) / a0_1;
    this.s1a2 = (1.0 - K1 / Q_1 + K1 * K1) / a0_1;

    const f0_2 = 38.13547087602444;
    const Q_2 = 0.5003270373238773;
    const K2 = Math.tan((Math.PI * f0_2) / this.sr);
    const a0_2 = 1.0 + K2 / Q_2 + K2 * K2;
    this.s2a1 = (2.0 * (K2 * K2 - 1.0)) / a0_2;
    this.s2a2 = (1.0 - K2 / Q_2 + K2 * K2) / a0_2;

    this.s1x1L = 0; this.s1x2L = 0; this.s1y1L = 0; this.s1y2L = 0;
    this.s1x1R = 0; this.s1x2R = 0; this.s1y1R = 0; this.s1y2R = 0;
    this.s2x1L = 0; this.s2x2L = 0; this.s2y1L = 0; this.s2y2L = 0;
    this.s2x1R = 0; this.s2x2R = 0; this.s2y1R = 0; this.s2y2R = 0;

    this.tpHistL = new Float64Array(12);
    this.tpHistR = new Float64Array(12);
    this.tpIdx = 0;

    this.maxSubBlocks = 100;
    this.subRing = new Float64Array(100);
    this.intCounts = new Uint32Array(HIST_BINS);
    this.intEnergy = new Float64Array(HIST_BINS);
    this.lraCounts = new Uint32Array(HIST_BINS);
    this.lraEnergy = new Float64Array(HIST_BINS);

    this.targetLufs = -14.0;
    this.shortTermBlocks = 30;
    this.resetStats();

    this.port.onmessage = (ev) => {
      const d = ev.data;
      if (!d) return;
      if (d.type === 'reset') {
        this.resetStats();
        this.emitMetrics();
      } else if (d.type === 'params') {
        this.targetLufs = clampVal(d.targetLufs ?? -14.0, -24, -6);
        this.shortTermBlocks = clampVal(Math.round((d.windowSec ?? 3) * 10), 10, 100);
      }
    };
  }

  resetStats() {
    this.subSumSq = 0;
    this.subCount = 0;
    this.subTruePeak = 0;
    this.subSamplePeak = 0;
    this.subRing.fill(0);
    this.subRingPos = 0;
    this.totalSubBlocks = 0;
    this.intCounts.fill(0);
    this.intEnergy.fill(0);
    this.intTotalCount = 0;
    this.intTotalEnergy = 0;
    this.lraCounts.fill(0);
    this.lraEnergy.fill(0);
    this.lraTotalCount = 0;
    this.lraTotalEnergy = 0;
    this.momentaryLufs = -70.0;
    this.shortTermLufs = -70.0;
    this.integratedLufs = -70.0;
    this.lraLu = 0.0;
    this.truePeakDb = -70.0;
    this.maxTruePeakDb = -70.0;
    this.samplePeakDb = -70.0;
  }

  energyToLufs(ms) {
    if (ms <= 1e-10) return -70.0;
    return clampVal(-0.691 + 10.0 * Math.log10(ms), -70.0, 10.0);
  }

  linToDb(v) {
    if (v <= 1e-5) return -70.0;
    return clampVal(20.0 * Math.log10(v), -70.0, 12.0);
  }

  ringMean(n) {
    const avail = Math.min(n, this.totalSubBlocks);
    if (avail <= 0) return 0;
    let s = 0;
    for (let k = 0; k < avail; k++) {
      const idx = (this.subRingPos - 1 - k + this.maxSubBlocks) % this.maxSubBlocks;
      s += this.subRing[idx];
    }
    return s / avail;
  }

  recomputeIntegrated() {
    if (this.intTotalCount <= 0 || this.intTotalEnergy <= 1e-12) return -70.0;
    const ungated = -0.691 + 10.0 * Math.log10(this.intTotalEnergy / this.intTotalCount);
    const rel = ungated - 10.0;
    const start = lufsToBin(rel);
    let cnt = 0, en = 0;
    for (let b = start; b < HIST_BINS; b++) {
      if (HIST_MIN + b * HIST_STEP > rel) {
        cnt += this.intCounts[b];
        en += this.intEnergy[b];
      }
    }
    if (cnt <= 0 || en <= 1e-12) return -70.0;
    return clampVal(-0.691 + 10.0 * Math.log10(en / cnt), -70.0, 10.0);
  }

  recomputeLra() {
    if (this.lraTotalCount < 2 || this.lraTotalEnergy <= 1e-12) return 0.0;
    const ungated = -0.691 + 10.0 * Math.log10(this.lraTotalEnergy / this.lraTotalCount);
    const rel = ungated - 20.0;
    const start = lufsToBin(rel);
    let gatedTotal = 0;
    for (let b = start; b < HIST_BINS; b++) {
      if (HIST_MIN + b * HIST_STEP > rel) gatedTotal += this.lraCounts[b];
    }
    if (gatedTotal < 2) return 0.0;
    const t10 = gatedTotal * 0.10;
    const t95 = gatedTotal * 0.95;
    let acc = 0, p10 = HIST_MIN, p95 = HIST_MIN, f10 = false;
    for (let b = start; b < HIST_BINS; b++) {
      const val = HIST_MIN + b * HIST_STEP;
      if (val <= rel) continue;
      const c = this.lraCounts[b];
      if (c === 0) continue;
      const prev = acc;
      acc += c;
      if (!f10 && acc >= t10) {
        p10 = val - 0.5 * HIST_STEP + ((t10 - prev) / c) * HIST_STEP;
        f10 = true;
      }
      if (acc >= t95) {
        p95 = val - 0.5 * HIST_STEP + ((t95 - prev) / c) * HIST_STEP;
        break;
      }
    }
    return Math.max(0.0, p95 - p10);
  }

  emitMetrics() {
    this.port.postMessage({
      type: 'lufs',
      momentaryLufs: this.momentaryLufs,
      shortTermLufs: this.shortTermLufs,
      integratedLufs: this.integratedLufs,
      lraLu: this.lraLu,
      truePeakDb: this.truePeakDb,
      maxTruePeakDb: this.maxTruePeakDb,
      peakDb: this.samplePeakDb,
      targetLufs: this.targetLufs,
    });
  }

  finishSubBlock() {
    const subMean = this.subSumSq / Math.max(1, this.subCount);
    this.subRing[this.subRingPos] = subMean;
    this.subRingPos = (this.subRingPos + 1) % this.maxSubBlocks;
    this.totalSubBlocks++;

    const mMean = this.ringMean(4);
    this.momentaryLufs = this.energyToLufs(mMean);
    const stMean = this.ringMean(this.shortTermBlocks);
    this.shortTermLufs = this.energyToLufs(stMean);

    if (this.totalSubBlocks >= 4) {
      const mRaw = mMean > 1e-12 ? -0.691 + 10.0 * Math.log10(mMean) : -120.0;
      if (mRaw > -70.0) {
        const bin = lufsToBin(mRaw);
        this.intCounts[bin]++;
        this.intEnergy[bin] += mMean;
        this.intTotalCount++;
        this.intTotalEnergy += mMean;
      }
      this.integratedLufs = this.recomputeIntegrated();
    }

    if (this.totalSubBlocks >= 30) {
      const st3Mean = this.ringMean(30);
      const st3Raw = st3Mean > 1e-12 ? -0.691 + 10.0 * Math.log10(st3Mean) : -120.0;
      if (st3Raw > -70.0) {
        const bin = lufsToBin(st3Raw);
        this.lraCounts[bin]++;
        this.lraEnergy[bin] += st3Mean;
        this.lraTotalCount++;
        this.lraTotalEnergy += st3Mean;
      }
      this.lraLu = this.recomputeLra();
    }

    this.truePeakDb = this.linToDb(this.subTruePeak);
    this.samplePeakDb = this.linToDb(this.subSamplePeak);
    if (this.truePeakDb > this.maxTruePeakDb) this.maxTruePeakDb = this.truePeakDb;

    this.subSumSq = 0;
    this.subCount = 0;
    this.subTruePeak = 0;
    this.subSamplePeak = 0;
    this.emitMetrics();
  }

  process(inputs, outputs) {
    const inBus = inputs[0];
    const outBus = outputs[0];
    const len = outBus && outBus[0] ? outBus[0].length : 128;
    const inL = inBus && inBus[0] ? inBus[0] : null;
    const inR = inBus && inBus[1] ? inBus[1] : inL;

    if (outBus && outBus[0] && inL) {
      outBus[0].set(inL);
      if (outBus[1] && inR) outBus[1].set(inR);
    }
    if (!inL || !inR) return true;

    const p0 = TP_PHASES[0], p1 = TP_PHASES[1], p2 = TP_PHASES[2], p3 = TP_PHASES[3];
    for (let i = 0; i < len; i++) {
      const xl = inL[i], xr = inR[i];
      const sp = Math.max(Math.abs(xl), Math.abs(xr));
      if (sp > this.subSamplePeak) this.subSamplePeak = sp;

      this.tpHistL[this.tpIdx] = xl;
      this.tpHistR[this.tpIdx] = xr;
      let y0L = 0, y1L = 0, y2L = 0, y3L = 0;
      let y0R = 0, y1R = 0, y2R = 0, y3R = 0;
      for (let k = 0; k < 12; k++) {
        const idx = (this.tpIdx - k + 12) % 12;
        const hL = this.tpHistL[idx];
        const hR = this.tpHistR[idx];
        y0L += hL * p0[k]; y1L += hL * p1[k]; y2L += hL * p2[k]; y3L += hL * p3[k];
        y0R += hR * p0[k]; y1R += hR * p1[k]; y2R += hR * p2[k]; y3R += hR * p3[k];
      }
      this.tpIdx = (this.tpIdx + 1) % 12;
      const tp = Math.max(
        Math.abs(y0L), Math.abs(y1L), Math.abs(y2L), Math.abs(y3L),
        Math.abs(y0R), Math.abs(y1R), Math.abs(y2R), Math.abs(y3R)
      );
      if (tp > this.subTruePeak) this.subTruePeak = tp;

      const s1L = this.s1b0 * xl + this.s1b1 * this.s1x1L + this.s1b2 * this.s1x2L - this.s1a1 * this.s1y1L - this.s1a2 * this.s1y2L;
      this.s1x2L = this.s1x1L; this.s1x1L = xl; this.s1y2L = this.s1y1L; this.s1y1L = s1L;
      const s1R = this.s1b0 * xr + this.s1b1 * this.s1x1R + this.s1b2 * this.s1x2R - this.s1a1 * this.s1y1R - this.s1a2 * this.s1y2R;
      this.s1x2R = this.s1x1R; this.s1x1R = xr; this.s1y2R = this.s1y1R; this.s1y1R = s1R;

      const kL = s1L - 2.0 * this.s2x1L + this.s2x2L - this.s2a1 * this.s2y1L - this.s2a2 * this.s2y2L;
      this.s2x2L = this.s2x1L; this.s2x1L = s1L; this.s2y2L = this.s2y1L; this.s2y1L = kL;
      const kR = s1R - 2.0 * this.s2x1R + this.s2x2R - this.s2a1 * this.s2y1R - this.s2a2 * this.s2y2R;
      this.s2x2R = this.s2x1R; this.s2x1R = s1R; this.s2y2R = this.s2y1R; this.s2y1R = kR;

      this.subSumSq += kL * kL + kR * kR;
      if (++this.subCount >= this.subBlockSamples) {
        this.finishSubBlock();
      }
    }
    return true;
  }
}

registerProcessor('acoustic-lufs-meter64', LufsMeter64Processor);
`;
}
