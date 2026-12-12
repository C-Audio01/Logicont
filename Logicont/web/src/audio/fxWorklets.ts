import { clamp } from './biquadMath';

/**
 * Shared 64-bit DSP cores used both inside AudioWorkletProcessors and for Node verification.
 */

export class TransientShaperCore64 {
  private readonly sr: number;
  private fastEnv = 0;
  private slowEnv = 0;
  private smoothedDb = 0;
  private attackPct = 0;
  private sustainPct = 0;
  private mix = 1;
  public currentGrDb = 0;

  private readonly fastAtkCoeff: number;
  private readonly fastRelCoeff: number;
  private readonly slowAtkCoeff: number;
  private readonly slowRelCoeff: number;
  private readonly smoothCoeff: number;

  constructor(sampleRateHz: number) {
    this.sr = Math.max(8000, sampleRateHz || 48000);
    this.fastAtkCoeff = Math.exp(-1.0 / (0.001 * this.sr));
    this.fastRelCoeff = Math.exp(-1.0 / (0.025 * this.sr));
    this.slowAtkCoeff = Math.exp(-1.0 / (0.025 * this.sr));
    this.slowRelCoeff = Math.exp(-1.0 / (0.300 * this.sr));
    this.smoothCoeff = Math.exp(-1.0 / (0.005 * this.sr));
  }

  public setParams(attackPct: number, sustainPct: number, mixPct: number): void {
    this.attackPct = clamp(attackPct, -100, 100);
    this.sustainPct = clamp(sustainPct, -100, 100);
    this.mix = clamp(mixPct / 100, 0, 1);
  }

  public processBlock(
    inL: Float32Array | Float64Array,
    inR: Float32Array | Float64Array,
    outL: Float32Array | Float64Array,
    outR: Float32Array | Float64Array
  ): void {
    const len = inL.length;
    let maxGr = 0;
    for (let i = 0; i < len; i++) {
      const xl = inL[i];
      const xr = inR[i];
      const peak = Math.max(Math.abs(xl), Math.abs(xr));

      const fCoeff = peak > this.fastEnv ? this.fastAtkCoeff : this.fastRelCoeff;
      this.fastEnv = fCoeff * this.fastEnv + (1.0 - fCoeff) * peak;

      const sCoeff = peak > this.slowEnv ? this.slowAtkCoeff : this.slowRelCoeff;
      this.slowEnv = sCoeff * this.slowEnv + (1.0 - sCoeff) * peak;

      const diffDb = 20.0 * Math.log10((this.fastEnv + 1e-7) / (this.slowEnv + 1e-7));
      let targetDb = 0.0;
      if (diffDb > 0.0) {
        targetDb = (this.attackPct / 100.0) * Math.min(18.0, diffDb * 1.5);
      } else {
        targetDb = (this.sustainPct / 100.0) * Math.min(18.0, (-diffDb) * 1.2);
      }
      this.smoothedDb = this.smoothCoeff * this.smoothedDb + (1.0 - this.smoothCoeff) * targetDb;

      const gainLin = Math.pow(10.0, clamp(this.smoothedDb, -18, 18) / 20.0);
      const dry = 1.0 - this.mix;
      const wetScale = dry + gainLin * this.mix;
      outL[i] = xl * wetScale;
      outR[i] = xr * wetScale;

      if (this.smoothedDb < 0) {
        const gr = -this.smoothedDb * this.mix;
        if (gr > maxGr) maxGr = gr;
      }
    }
    this.currentGrDb = maxGr;
  }
}

export class DeHarshnessDynamicCore64 {
  private readonly sr: number;
  private centerHz = 3600;
  private amountDb = 0;
  private enabled = false;

  // Sidechain bandpass state
  private scX1L = 0; private scX2L = 0; private scY1L = 0; private scY2L = 0;
  private scX1R = 0; private scX2R = 0; private scY1R = 0; private scY2R = 0;
  private scB0 = 0; private scB1 = 0; private scB2 = 0; private scA1 = 0; private scA2 = 0;

  // Dynamic peaking cut filter state
  private eqX1L = 0; private eqX2L = 0; private eqY1L = 0; private eqY2L = 0;
  private eqX1R = 0; private eqX2R = 0; private eqY1R = 0; private eqY2R = 0;
  private eqB0 = 1; private eqB1 = 0; private eqB2 = 0; private eqA1 = 0; private eqA2 = 0;

  private bandEnv = 0;
  private currentCutDb = 0;
  private lastCoeffCutDb = 999;
  private lastCoeffCenter = -1;
  private sampleCounter = 0;
  public currentGrDb = 0;

  private readonly envAtkCoeff: number;
  private readonly envRelCoeff: number;
  private readonly gainAtkCoeff: number;
  private readonly gainRelCoeff: number;

  constructor(sampleRateHz: number) {
    this.sr = Math.max(8000, sampleRateHz || 48000);
    this.envAtkCoeff = Math.exp(-1.0 / (0.002 * this.sr));
    this.envRelCoeff = Math.exp(-1.0 / (0.060 * this.sr));
    this.gainAtkCoeff = Math.exp(-1.0 / (0.004 * this.sr));
    this.gainRelCoeff = Math.exp(-1.0 / (0.080 * this.sr));
    this.updateSidechainCoeffs();
    this.updatePeakingCoeffs(0);
  }

  private updateSidechainCoeffs(): void {
    const fc = clamp(this.centerHz, 1200, this.sr * 0.46);
    const Q = 2.0;
    const w0 = (2.0 * Math.PI * fc) / this.sr;
    const alpha = Math.sin(w0) / (2.0 * Q);
    const cosW0 = Math.cos(w0);
    const a0 = 1.0 + alpha;
    this.scB0 = alpha / a0;
    this.scB1 = 0.0;
    this.scB2 = -alpha / a0;
    this.scA1 = (-2.0 * cosW0) / a0;
    this.scA2 = (1.0 - alpha) / a0;
    this.lastCoeffCenter = this.centerHz;
  }

  private updatePeakingCoeffs(gainDb: number): void {
    if (Math.abs(gainDb) < 0.01) {
      this.eqB0 = 1.0; this.eqB1 = 0.0; this.eqB2 = 0.0; this.eqA1 = 0.0; this.eqA2 = 0.0;
      this.lastCoeffCutDb = 0.0;
      return;
    }
    const fc = clamp(this.centerHz, 1200, this.sr * 0.46);
    const Q = 2.0;
    const A = Math.pow(10.0, gainDb / 40.0);
    const w0 = (2.0 * Math.PI * fc) / this.sr;
    const alpha = Math.sin(w0) / (2.0 * Q);
    const cosW0 = Math.cos(w0);
    const a0 = 1.0 + alpha / A;
    this.eqB0 = (1.0 + alpha * A) / a0;
    this.eqB1 = (-2.0 * cosW0) / a0;
    this.eqB2 = (1.0 - alpha * A) / a0;
    this.eqA1 = (-2.0 * cosW0) / a0;
    this.eqA2 = (1.0 - alpha / A) / a0;
    this.lastCoeffCutDb = gainDb;
  }

  public setParams(enabled: boolean, centerHz: number, amountDb: number): void {
    this.enabled = enabled && amountDb > 0.01;
    this.centerHz = clamp(centerHz, 1200, this.sr * 0.46);
    this.amountDb = clamp(amountDb, 0, 18);
    if (Math.abs(this.centerHz - this.lastCoeffCenter) > 1.0) {
      this.updateSidechainCoeffs();
      this.updatePeakingCoeffs(this.currentCutDb);
    }
  }

  public processBlock(
    inL: Float32Array | Float64Array,
    inR: Float32Array | Float64Array,
    outL: Float32Array | Float64Array,
    outR: Float32Array | Float64Array
  ): void {
    const len = inL.length;
    if (!this.enabled) {
      this.currentCutDb = 0;
      this.currentGrDb = 0;
      for (let i = 0; i < len; i++) {
        outL[i] = inL[i];
        outR[i] = inR[i];
      }
      return;
    }

    let maxGr = 0;
    const threshDb = -30.0;
    for (let i = 0; i < len; i++) {
      const xl = inL[i];
      const xr = inR[i];

      // Sidechain bandpass detector
      const bpL =
        this.scB0 * xl + this.scB1 * this.scX1L + this.scB2 * this.scX2L -
        this.scA1 * this.scY1L - this.scA2 * this.scY2L;
      this.scX2L = this.scX1L; this.scX1L = xl;
      this.scY2L = this.scY1L; this.scY1L = bpL;

      const bpR =
        this.scB0 * xr + this.scB1 * this.scX1R + this.scB2 * this.scX2R -
        this.scA1 * this.scY1R - this.scA2 * this.scY2R;
      this.scX2R = this.scX1R; this.scX1R = xr;
      this.scY2R = this.scY1R; this.scY1R = bpR;

      const scLevel = Math.max(Math.abs(bpL), Math.abs(bpR));
      const eCoeff = scLevel > this.bandEnv ? this.envAtkCoeff : this.envRelCoeff;
      this.bandEnv = eCoeff * this.bandEnv + (1.0 - eCoeff) * scLevel;

      const bandDb = 20.0 * Math.log10(Math.max(1e-7, this.bandEnv));
      const overDb = Math.max(0.0, bandDb - threshDb);
      const targetCutDb = -Math.min(this.amountDb, overDb * 0.85);

      const gCoeff = targetCutDb < this.currentCutDb ? this.gainAtkCoeff : this.gainRelCoeff;
      this.currentCutDb = gCoeff * this.currentCutDb + (1.0 - gCoeff) * targetCutDb;

      if ((this.sampleCounter++ & 15) === 0 || Math.abs(this.currentCutDb - this.lastCoeffCutDb) > 0.05) {
        this.updatePeakingCoeffs(this.currentCutDb);
      }

      const yl =
        this.eqB0 * xl + this.eqB1 * this.eqX1L + this.eqB2 * this.eqX2L -
        this.eqA1 * this.eqY1L - this.eqA2 * this.eqY2L;
      this.eqX2L = this.eqX1L; this.eqX1L = xl;
      this.eqY2L = this.eqY1L; this.eqY1L = yl;

      const yr =
        this.eqB0 * xr + this.eqB1 * this.eqX1R + this.eqB2 * this.eqX2R -
        this.eqA1 * this.eqY1R - this.eqA2 * this.eqY2R;
      this.eqX2R = this.eqX1R; this.eqX1R = xr;
      this.eqY2R = this.eqY1R; this.eqY1R = yr;

      outL[i] = yl;
      outR[i] = yr;

      const gr = Math.max(0, -this.currentCutDb);
      if (gr > maxGr) maxGr = gr;
    }
    this.currentGrDb = maxGr;
  }
}

export class BitRateReducerCore64 {
  private bits = 24;
  private rateDiv = 1;
  private mix = 0;
  private enabled = false;

  private holdPhase = 0;
  private heldL = 0;
  private heldR = 0;
  private rngState = 0x13579bdf;

  public setParams(enabled: boolean, bits: number, downsample: number, mixPct: number): void {
    this.enabled = enabled && mixPct > 0.1;
    this.bits = clamp(Math.round(bits), 4, 24);
    this.rateDiv = clamp(Math.round(downsample), 1, 16);
    this.mix = clamp(mixPct / 100, 0, 1);
  }

  private nextRand(): number {
    let x = this.rngState | 0;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.rngState = x;
    return ((x >>> 0) / 4294967296.0) - 0.5;
  }

  public processBlock(
    inL: Float32Array | Float64Array,
    inR: Float32Array | Float64Array,
    outL: Float32Array | Float64Array,
    outR: Float32Array | Float64Array
  ): void {
    const len = inL.length;
    if (!this.enabled) {
      for (let i = 0; i < len; i++) {
        outL[i] = inL[i];
        outR[i] = inR[i];
      }
      return;
    }

    const levels = Math.pow(2.0, this.bits - 1);
    const invLevels = 1.0 / levels;
    const applyDither = this.bits < 24;
    const dry = 1.0 - this.mix;

    for (let i = 0; i < len; i++) {
      const xl = inL[i];
      const xr = inR[i];

      if (this.rateDiv <= 1 || this.holdPhase === 0) {
        const ditherL = applyDither ? (this.nextRand() + this.nextRand()) * invLevels : 0.0;
        const ditherR = applyDither ? (this.nextRand() + this.nextRand()) * invLevels : 0.0;
        this.heldL = clamp(Math.round((xl + ditherL) * levels) * invLevels, -1.0, 1.0);
        this.heldR = clamp(Math.round((xr + ditherR) * levels) * invLevels, -1.0, 1.0);
      }
      if (this.rateDiv > 1) {
        this.holdPhase++;
        if (this.holdPhase >= this.rateDiv) {
          this.holdPhase = 0;
        }
      }

      outL[i] = xl * dry + this.heldL * this.mix;
      outR[i] = xr * dry + this.heldR * this.mix;
    }
  }
}

export class VinylTextureCore64 {
  private readonly sr: number;
  private readonly bufSize = 2048;
  private readonly bufMask = 2047;
  private readonly ringL = new Float64Array(2048);
  private readonly ringR = new Float64Array(2048);
  private writeIdx = 0;
  private phaseWow = 0;
  private phaseFlutter = 0;
  private lpNoiseL = 0;
  private lpNoiseR = 0;
  private rng = 0x2468ace1;

  private enabled = false;
  private flutterPct = 0;
  private noiseLin = 0;

  constructor(sampleRateHz: number) {
    this.sr = Math.max(8000, sampleRateHz || 48000);
  }

  public setParams(enabled: boolean, flutterPct: number, noiseDb: number): void {
    this.enabled = enabled;
    this.flutterPct = clamp(flutterPct, 0, 100);
    this.noiseLin = noiseDb > -71.5 ? Math.pow(10.0, clamp(noiseDb, -72, -24) / 20.0) : 0.0;
  }

  private randBipolar(): number {
    let x = this.rng | 0;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.rng = x;
    return ((x >>> 0) / 2147483648.0) - 1.0;
  }

  public processBlock(
    inL: Float32Array | Float64Array,
    inR: Float32Array | Float64Array,
    outL: Float32Array | Float64Array,
    outR: Float32Array | Float64Array
  ): void {
    const len = inL.length;
    if (!this.enabled || (this.flutterPct <= 0.01 && this.noiseLin <= 1e-6)) {
      for (let i = 0; i < len; i++) {
        outL[i] = inL[i];
        outR[i] = inR[i];
      }
      return;
    }

    const baseDelaySamples = 0.004 * this.sr; // 4ms center
    const wowInc = (2.0 * Math.PI * 1.15) / this.sr;
    const fltInc = (2.0 * Math.PI * 6.80) / this.sr;
    const depthSamples = (this.flutterPct / 100.0) * 0.0022 * this.sr;
    const useFlutter = this.flutterPct > 0.01;

    for (let i = 0; i < len; i++) {
      this.ringL[this.writeIdx] = inL[i];
      this.ringR[this.writeIdx] = inR[i];

      let wetL = inL[i];
      let wetR = inR[i];

      if (useFlutter) {
        this.phaseWow += wowInc;
        this.phaseFlutter += fltInc;
        if (this.phaseWow > 2.0 * Math.PI) this.phaseWow -= 2.0 * Math.PI;
        if (this.phaseFlutter > 2.0 * Math.PI) this.phaseFlutter -= 2.0 * Math.PI;

        const mod = 0.72 * Math.sin(this.phaseWow) + 0.28 * Math.sin(this.phaseFlutter);
        const delaySmp = clamp(baseDelaySamples + mod * depthSamples, 1.0, this.bufSize - 4);
        const readPos = this.writeIdx - delaySmp;
        const i0 = Math.floor(readPos);
        const frac = readPos - i0;
        const idx0 = i0 & this.bufMask;
        const idx1 = (i0 + 1) & this.bufMask;
        // 100% wet interpolated delay => pure pitch modulation without dry comb-filter interference
        wetL = this.ringL[idx0] * (1.0 - frac) + this.ringL[idx1] * frac;
        wetR = this.ringR[idx0] * (1.0 - frac) + this.ringR[idx1] * frac;
      }

      if (this.noiseLin > 1e-6) {
        const wL = this.randBipolar();
        const wR = this.randBipolar();
        this.lpNoiseL = this.lpNoiseL * 0.90 + wL * 0.10;
        this.lpNoiseR = this.lpNoiseR * 0.90 + wR * 0.10;
        const crackleL = Math.abs(this.randBipolar()) > 0.9992 ? this.randBipolar() * 0.55 : 0.0;
        const crackleR = Math.abs(this.randBipolar()) > 0.9992 ? this.randBipolar() * 0.55 : 0.0;
        wetL += (this.lpNoiseL * 0.40 + crackleL) * this.noiseLin;
        wetR += (this.lpNoiseR * 0.40 + crackleR) * this.noiseLin;
      }

      outL[i] = wetL;
      outR[i] = wetR;
      this.writeIdx = (this.writeIdx + 1) & this.bufMask;
    }
  }
}

export class BrickwallLimiterCore64 {
  private readonly sr: number;
  private readonly delayLen: number;
  private readonly delayL: Float64Array;
  private readonly delayR: Float64Array;
  private readonly peakWin: Float64Array;
  private pos = 0;

  private enabled = false;
  private driveLin = 1.0;
  private ceilingLin = Math.pow(10.0, -0.3 / 20.0);
  private releaseCoeff: number;
  private envGain = 1.0;
  private prevL = 0;
  private prevR = 0;
  public currentGrDb = 0;

  constructor(sampleRateHz: number) {
    this.sr = Math.max(8000, sampleRateHz || 48000);
    // 5 ms lookahead buffer
    this.delayLen = Math.max(32, Math.round(0.005 * this.sr));
    this.delayL = new Float64Array(this.delayLen);
    this.delayR = new Float64Array(this.delayLen);
    this.peakWin = new Float64Array(this.delayLen);
    this.releaseCoeff = Math.exp(-1.0 / (0.080 * this.sr));
  }

  public setParams(enabled: boolean, ceilingDb: number, driveDb: number, releaseMs: number): void {
    this.enabled = enabled;
    this.ceilingLin = Math.pow(10.0, clamp(ceilingDb, -12, 0) / 20.0);
    this.driveLin = Math.pow(10.0, clamp(driveDb, 0, 12) / 20.0);
    this.releaseCoeff = Math.exp(-1.0 / (clamp(releaseMs / 1000.0, 0.01, 0.5) * this.sr));
  }

  public processBlock(
    inL: Float32Array | Float64Array,
    inR: Float32Array | Float64Array,
    outL: Float32Array | Float64Array,
    outR: Float32Array | Float64Array
  ): void {
    const len = inL.length;
    if (!this.enabled) {
      this.envGain = 1.0;
      this.currentGrDb = 0;
      for (let i = 0; i < len; i++) {
        outL[i] = inL[i];
        outR[i] = inR[i];
      }
      return;
    }

    let maxGr = 0;
    const N = this.delayLen;
    for (let i = 0; i < len; i++) {
      const xl = inL[i] * this.driveLin;
      const xr = inR[i] * this.driveLin;

      // 4x interpolated inter-sample peak check
      let pk = Math.max(Math.abs(xl), Math.abs(xr));
      for (let q = 1; q <= 3; q++) {
        const t = q * 0.25;
        const il = this.prevL * (1.0 - t) + xl * t;
        const ir = this.prevR * (1.0 - t) + xr * t;
        const p = Math.max(Math.abs(il), Math.abs(ir));
        if (p > pk) pk = p;
      }
      this.prevL = xl;
      this.prevR = xr;

      const delayedL = this.delayL[this.pos];
      const delayedR = this.delayR[this.pos];
      this.delayL[this.pos] = xl;
      this.delayR[this.pos] = xr;
      this.peakWin[this.pos] = pk;

      let winMax = 0.0;
      for (let k = 0; k < N; k++) {
        if (this.peakWin[k] > winMax) winMax = this.peakWin[k];
      }

      const targetGain = winMax > this.ceilingLin ? this.ceilingLin / winMax : 1.0;
      if (targetGain < this.envGain) {
        // Fast lookahead attack across half the window
        const atkCoeff = Math.exp(-1.0 / (0.0012 * this.sr));
        this.envGain = atkCoeff * this.envGain + (1.0 - atkCoeff) * targetGain;
      } else {
        this.envGain = this.releaseCoeff * this.envGain + (1.0 - this.releaseCoeff) * targetGain;
      }

      const yL = clamp(delayedL * this.envGain, -this.ceilingLin, this.ceilingLin);
      const yR = clamp(delayedR * this.envGain, -this.ceilingLin, this.ceilingLin);
      outL[i] = yL;
      outR[i] = yR;

      const gr = -20.0 * Math.log10(Math.max(1e-6, this.envGain));
      if (gr > maxGr) maxGr = gr;

      this.pos++;
      if (this.pos >= N) this.pos = 0;
    }
    this.currentGrDb = maxGr;
  }
}

/**
 * Generates self-contained AudioWorkletModule code registering the 5 precision FX processors.
 */
export function buildFxWorkletCode(): string {
  return `
function clamp(v, min, max) {
  return v < min ? min : v > max ? max : v;
}

class TransientShaperProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.sr = Math.max(8000, sampleRate || 48000);
    this.fastEnv = 0;
    this.slowEnv = 0;
    this.smoothedDb = 0;
    this.attackPct = 0;
    this.sustainPct = 0;
    this.mix = 1;
    this.enabled = false;
    this.fastAtk = Math.exp(-1.0 / (0.001 * this.sr));
    this.fastRel = Math.exp(-1.0 / (0.025 * this.sr));
    this.slowAtk = Math.exp(-1.0 / (0.025 * this.sr));
    this.slowRel = Math.exp(-1.0 / (0.300 * this.sr));
    this.smoothCoeff = Math.exp(-1.0 / (0.005 * this.sr));
    this.meterCtr = 0;
    this.port.onmessage = (ev) => {
      const d = ev.data;
      if (!d || d.type !== 'params') return;
      this.enabled = Boolean(d.enabled);
      this.attackPct = clamp(d.attackPct ?? 0, -100, 100);
      this.sustainPct = clamp(d.sustainPct ?? 0, -100, 100);
      this.mix = clamp((d.mixPct ?? 100) / 100, 0, 1);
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
    const len = outL.length;
    if (!this.enabled || this.mix <= 0.001) {
      for (let i = 0; i < len; i++) { outL[i] = inL[i]; if (outBus[1]) outR[i] = inR[i]; }
      if ((this.meterCtr++ & 3) === 0) this.port.postMessage({ type: 'gr', value: 0 });
      return true;
    }
    let maxGr = 0;
    for (let i = 0; i < len; i++) {
      const xl = inL[i], xr = inR[i];
      const peak = Math.max(Math.abs(xl), Math.abs(xr));
      const fC = peak > this.fastEnv ? this.fastAtk : this.fastRel;
      this.fastEnv = fC * this.fastEnv + (1.0 - fC) * peak;
      const sC = peak > this.slowEnv ? this.slowAtk : this.slowRel;
      this.slowEnv = sC * this.slowEnv + (1.0 - sC) * peak;
      const diffDb = 20.0 * Math.log10((this.fastEnv + 1e-7) / (this.slowEnv + 1e-7));
      const targetDb = diffDb > 0
        ? (this.attackPct / 100.0) * Math.min(18.0, diffDb * 1.5)
        : (this.sustainPct / 100.0) * Math.min(18.0, (-diffDb) * 1.2);
      this.smoothedDb = this.smoothCoeff * this.smoothedDb + (1.0 - this.smoothCoeff) * targetDb;
      const gainLin = Math.pow(10.0, clamp(this.smoothedDb, -18, 18) / 20.0);
      const scale = (1.0 - this.mix) + gainLin * this.mix;
      outL[i] = xl * scale;
      if (outBus[1]) outR[i] = xr * scale;
      if (this.smoothedDb < 0) {
        const gr = -this.smoothedDb * this.mix;
        if (gr > maxGr) maxGr = gr;
      }
    }
    if ((this.meterCtr++ & 3) === 0) this.port.postMessage({ type: 'gr', value: maxGr });
    return true;
  }
}

class DeHarshnessDynamicProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.sr = Math.max(8000, sampleRate || 48000);
    this.enabled = false;
    this.centerHz = 3600;
    this.amountDb = 3.5;
    this.scX1L = 0; this.scX2L = 0; this.scY1L = 0; this.scY2L = 0;
    this.scX1R = 0; this.scX2R = 0; this.scY1R = 0; this.scY2R = 0;
    this.eqX1L = 0; this.eqX2L = 0; this.eqY1L = 0; this.eqY2L = 0;
    this.eqX1R = 0; this.eqX2R = 0; this.eqY1R = 0; this.eqY2R = 0;
    this.bandEnv = 0; this.currentCutDb = 0; this.lastCoeffCutDb = 999; this.lastCoeffCenter = -1;
    this.smpCtr = 0; this.meterCtr = 0;
    this.envAtk = Math.exp(-1.0 / (0.002 * this.sr));
    this.envRel = Math.exp(-1.0 / (0.060 * this.sr));
    this.gainAtk = Math.exp(-1.0 / (0.004 * this.sr));
    this.gainRel = Math.exp(-1.0 / (0.080 * this.sr));
    this.updateSidechain();
    this.updatePeaking(0);
    this.port.onmessage = (ev) => {
      const d = ev.data;
      if (!d || d.type !== 'params') return;
      this.enabled = Boolean(d.enabled) && (d.amountDb ?? 0) > 0.01;
      this.centerHz = clamp(d.centerHz ?? 3600, 1200, this.sr * 0.46);
      this.amountDb = clamp(d.amountDb ?? 3.5, 0, 18);
      if (Math.abs(this.centerHz - this.lastCoeffCenter) > 1.0) {
        this.updateSidechain();
        this.updatePeaking(this.currentCutDb);
      }
    };
  }
  updateSidechain() {
    const fc = clamp(this.centerHz, 1200, this.sr * 0.46);
    const w0 = (2.0 * Math.PI * fc) / this.sr;
    const alpha = Math.sin(w0) / 4.0;
    const cosW0 = Math.cos(w0);
    const a0 = 1.0 + alpha;
    this.scB0 = alpha / a0; this.scB2 = -alpha / a0;
    this.scA1 = (-2.0 * cosW0) / a0; this.scA2 = (1.0 - alpha) / a0;
    this.lastCoeffCenter = this.centerHz;
  }
  updatePeaking(gainDb) {
    if (Math.abs(gainDb) < 0.01) {
      this.eqB0 = 1; this.eqB1 = 0; this.eqB2 = 0; this.eqA1 = 0; this.eqA2 = 0;
      this.lastCoeffCutDb = 0; return;
    }
    const fc = clamp(this.centerHz, 1200, this.sr * 0.46);
    const A = Math.pow(10.0, gainDb / 40.0);
    const w0 = (2.0 * Math.PI * fc) / this.sr;
    const alpha = Math.sin(w0) / 4.0;
    const cosW0 = Math.cos(w0);
    const a0 = 1.0 + alpha / A;
    this.eqB0 = (1.0 + alpha * A) / a0;
    this.eqB1 = (-2.0 * cosW0) / a0;
    this.eqB2 = (1.0 - alpha * A) / a0;
    this.eqA1 = (-2.0 * cosW0) / a0;
    this.eqA2 = (1.0 - alpha / A) / a0;
    this.lastCoeffCutDb = gainDb;
  }
  process(inputs, outputs) {
    const inBus = inputs[0], outBus = outputs[0];
    if (!outBus || outBus.length === 0) return true;
    const outL = outBus[0], outR = outBus[1] || outL;
    const inL = inBus && inBus[0] ? inBus[0] : new Float32Array(outL.length);
    const inR = inBus && inBus[1] ? inBus[1] : inL;
    const len = outL.length;
    if (!this.enabled) {
      this.currentCutDb = 0;
      for (let i = 0; i < len; i++) { outL[i] = inL[i]; if (outBus[1]) outR[i] = inR[i]; }
      if ((this.meterCtr++ & 3) === 0) this.port.postMessage({ type: 'gr', value: 0 });
      return true;
    }
    let maxGr = 0;
    for (let i = 0; i < len; i++) {
      const xl = inL[i], xr = inR[i];
      const bpL = this.scB0 * xl + this.scB2 * this.scX2L - this.scA1 * this.scY1L - this.scA2 * this.scY2L;
      this.scX2L = this.scX1L; this.scX1L = xl; this.scY2L = this.scY1L; this.scY1L = bpL;
      const bpR = this.scB0 * xr + this.scB2 * this.scX2R - this.scA1 * this.scY1R - this.scA2 * this.scY2R;
      this.scX2R = this.scX1R; this.scX1R = xr; this.scY2R = this.scY1R; this.scY1R = bpR;
      const lvl = Math.max(Math.abs(bpL), Math.abs(bpR));
      const eC = lvl > this.bandEnv ? this.envAtk : this.envRel;
      this.bandEnv = eC * this.bandEnv + (1.0 - eC) * lvl;
      const bandDb = 20.0 * Math.log10(Math.max(1e-7, this.bandEnv));
      const targetCut = -Math.min(this.amountDb, Math.max(0, bandDb + 30.0) * 0.85);
      const gC = targetCut < this.currentCutDb ? this.gainAtk : this.gainRel;
      this.currentCutDb = gC * this.currentCutDb + (1.0 - gC) * targetCut;
      if ((this.smpCtr++ & 15) === 0 || Math.abs(this.currentCutDb - this.lastCoeffCutDb) > 0.05) {
        this.updatePeaking(this.currentCutDb);
      }
      const yl = this.eqB0 * xl + this.eqB1 * this.eqX1L + this.eqB2 * this.eqX2L - this.eqA1 * this.eqY1L - this.eqA2 * this.eqY2L;
      this.eqX2L = this.eqX1L; this.eqX1L = xl; this.eqY2L = this.eqY1L; this.eqY1L = yl;
      const yr = this.eqB0 * xr + this.eqB1 * this.eqX1R + this.eqB2 * this.eqX2R - this.eqA1 * this.eqY1R - this.eqA2 * this.eqY2R;
      this.eqX2R = this.eqX1R; this.eqX1R = xr; this.eqY2R = this.eqY1R; this.eqY1R = yr;
      outL[i] = yl;
      if (outBus[1]) outR[i] = yr;
      const gr = Math.max(0, -this.currentCutDb);
      if (gr > maxGr) maxGr = gr;
    }
    if ((this.meterCtr++ & 3) === 0) this.port.postMessage({ type: 'gr', value: maxGr });
    return true;
  }
}

class BitRateReducerProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.enabled = false;
    this.bits = 12;
    this.rateDiv = 1;
    this.mix = 0;
    this.holdPhase = 0;
    this.heldL = 0;
    this.heldR = 0;
    this.rng = 0x13579bdf;
    this.port.onmessage = (ev) => {
      const d = ev.data;
      if (!d || d.type !== 'params') return;
      this.enabled = Boolean(d.enabled) && (d.mixPct ?? 0) > 0.1;
      this.bits = clamp(Math.round(d.bits ?? 12), 4, 24);
      this.rateDiv = clamp(Math.round(d.downsample ?? 1), 1, 16);
      this.mix = clamp((d.mixPct ?? 0) / 100, 0, 1);
    };
  }
  rand() {
    let x = this.rng | 0;
    x ^= x << 13; x ^= x >>> 17; x ^= x << 5;
    this.rng = x;
    return ((x >>> 0) / 4294967296.0) - 0.5;
  }
  process(inputs, outputs) {
    const inBus = inputs[0], outBus = outputs[0];
    if (!outBus || outBus.length === 0) return true;
    const outL = outBus[0], outR = outBus[1] || outL;
    const inL = inBus && inBus[0] ? inBus[0] : new Float32Array(outL.length);
    const inR = inBus && inBus[1] ? inBus[1] : inL;
    const len = outL.length;
    if (!this.enabled) {
      for (let i = 0; i < len; i++) { outL[i] = inL[i]; if (outBus[1]) outR[i] = inR[i]; }
      return true;
    }
    const levels = Math.pow(2.0, this.bits - 1);
    const invLevels = 1.0 / levels;
    const applyDither = this.bits < 24;
    const dry = 1.0 - this.mix;
    for (let i = 0; i < len; i++) {
      const xl = inL[i], xr = inR[i];
      if (this.rateDiv <= 1 || this.holdPhase === 0) {
        const dL = applyDither ? (this.rand() + this.rand()) * invLevels : 0.0;
        const dR = applyDither ? (this.rand() + this.rand()) * invLevels : 0.0;
        this.heldL = clamp(Math.round((xl + dL) * levels) * invLevels, -1.0, 1.0);
        this.heldR = clamp(Math.round((xr + dR) * levels) * invLevels, -1.0, 1.0);
      }
      if (this.rateDiv > 1) {
        this.holdPhase++;
        if (this.holdPhase >= this.rateDiv) this.holdPhase = 0;
      }
      outL[i] = xl * dry + this.heldL * this.mix;
      if (outBus[1]) outR[i] = xr * dry + this.heldR * this.mix;
    }
    return true;
  }
}

class VinylTextureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.sr = Math.max(8000, sampleRate || 48000);
    this.ringL = new Float64Array(2048);
    this.ringR = new Float64Array(2048);
    this.writeIdx = 0;
    this.phaseWow = 0; this.phaseFlt = 0;
    this.lpL = 0; this.lpR = 0;
    this.rng = 0x2468ace1;
    this.enabled = false;
    this.flutterPct = 0;
    this.noiseLin = 0;
    this.port.onmessage = (ev) => {
      const d = ev.data;
      if (!d || d.type !== 'params') return;
      this.enabled = Boolean(d.enabled);
      this.flutterPct = clamp(d.flutterPct ?? 0, 0, 100);
      const nDb = d.noiseDb ?? -72;
      this.noiseLin = nDb > -71.5 ? Math.pow(10.0, clamp(nDb, -72, -24) / 20.0) : 0.0;
    };
  }
  randBi() {
    let x = this.rng | 0;
    x ^= x << 13; x ^= x >>> 17; x ^= x << 5;
    this.rng = x;
    return ((x >>> 0) / 2147483648.0) - 1.0;
  }
  process(inputs, outputs) {
    const inBus = inputs[0], outBus = outputs[0];
    if (!outBus || outBus.length === 0) return true;
    const outL = outBus[0], outR = outBus[1] || outL;
    const inL = inBus && inBus[0] ? inBus[0] : new Float32Array(outL.length);
    const inR = inBus && inBus[1] ? inBus[1] : inL;
    const len = outL.length;
    if (!this.enabled || (this.flutterPct <= 0.01 && this.noiseLin <= 1e-6)) {
      for (let i = 0; i < len; i++) { outL[i] = inL[i]; if (outBus[1]) outR[i] = inR[i]; }
      return true;
    }
    const baseDelay = 0.004 * this.sr;
    const wowInc = (2.0 * Math.PI * 1.15) / this.sr;
    const fltInc = (2.0 * Math.PI * 6.80) / this.sr;
    const depthSmp = (this.flutterPct / 100.0) * 0.0022 * this.sr;
    const useFlt = this.flutterPct > 0.01;
    for (let i = 0; i < len; i++) {
      this.ringL[this.writeIdx] = inL[i];
      this.ringR[this.writeIdx] = inR[i];
      let yL = inL[i], yR = inR[i];
      if (useFlt) {
        this.phaseWow += wowInc; this.phaseFlt += fltInc;
        if (this.phaseWow > 6.283185307179586) this.phaseWow -= 6.283185307179586;
        if (this.phaseFlt > 6.283185307179586) this.phaseFlt -= 6.283185307179586;
        const mod = 0.72 * Math.sin(this.phaseWow) + 0.28 * Math.sin(this.phaseFlt);
        const dSmp = clamp(baseDelay + mod * depthSmp, 1.0, 2044);
        const rPos = this.writeIdx - dSmp;
        const i0 = Math.floor(rPos);
        const frac = rPos - i0;
        const idx0 = i0 & 2047;
        const idx1 = (i0 + 1) & 2047;
        yL = this.ringL[idx0] * (1.0 - frac) + this.ringL[idx1] * frac;
        yR = this.ringR[idx0] * (1.0 - frac) + this.ringR[idx1] * frac;
      }
      if (this.noiseLin > 1e-6) {
        this.lpL = this.lpL * 0.90 + this.randBi() * 0.10;
        this.lpR = this.lpR * 0.90 + this.randBi() * 0.10;
        const crL = Math.abs(this.randBi()) > 0.9992 ? this.randBi() * 0.55 : 0.0;
        const crR = Math.abs(this.randBi()) > 0.9992 ? this.randBi() * 0.55 : 0.0;
        yL += (this.lpL * 0.40 + crL) * this.noiseLin;
        yR += (this.lpR * 0.40 + crR) * this.noiseLin;
      }
      outL[i] = yL;
      if (outBus[1]) outR[i] = yR;
      this.writeIdx = (this.writeIdx + 1) & 2047;
    }
    return true;
  }
}

class BrickwallLimiterProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.sr = Math.max(8000, sampleRate || 48000);
    this.N = Math.max(32, Math.round(0.005 * this.sr));
    this.dL = new Float64Array(this.N);
    this.dR = new Float64Array(this.N);
    this.pWin = new Float64Array(this.N);
    this.pos = 0;
    this.enabled = false;
    this.driveLin = 1.0;
    this.ceilLin = Math.pow(10.0, -0.3 / 20.0);
    this.atkCoeff = Math.exp(-1.0 / (0.0012 * this.sr));
    this.relCoeff = Math.exp(-1.0 / (0.080 * this.sr));
    this.envGain = 1.0;
    this.prevL = 0; this.prevR = 0;
    this.meterCtr = 0;
    this.port.onmessage = (ev) => {
      const d = ev.data;
      if (!d || d.type !== 'params') return;
      this.enabled = Boolean(d.enabled);
      this.ceilLin = Math.pow(10.0, clamp(d.ceilingDb ?? -0.3, -12, 0) / 20.0);
      this.driveLin = Math.pow(10.0, clamp(d.driveDb ?? 0, 0, 12) / 20.0);
      const relSec = clamp((d.releaseMs ?? 80) / 1000, 0.01, 0.5);
      this.relCoeff = Math.exp(-1.0 / (relSec * this.sr));
    };
  }
  process(inputs, outputs) {
    const inBus = inputs[0], outBus = outputs[0];
    if (!outBus || outBus.length === 0) return true;
    const outL = outBus[0], outR = outBus[1] || outL;
    const inL = inBus && inBus[0] ? inBus[0] : new Float32Array(outL.length);
    const inR = inBus && inBus[1] ? inBus[1] : inL;
    const len = outL.length;
    if (!this.enabled) {
      this.envGain = 1.0;
      for (let i = 0; i < len; i++) { outL[i] = inL[i]; if (outBus[1]) outR[i] = inR[i]; }
      if ((this.meterCtr++ & 3) === 0) this.port.postMessage({ type: 'gr', value: 0 });
      return true;
    }
    let maxGr = 0;
    const N = this.N;
    for (let i = 0; i < len; i++) {
      const xl = inL[i] * this.driveLin, xr = inR[i] * this.driveLin;
      let pk = Math.max(Math.abs(xl), Math.abs(xr));
      for (let q = 1; q <= 3; q++) {
        const t = q * 0.25;
        const p = Math.max(Math.abs(this.prevL * (1 - t) + xl * t), Math.abs(this.prevR * (1 - t) + xr * t));
        if (p > pk) pk = p;
      }
      this.prevL = xl; this.prevR = xr;
      const dl = this.dL[this.pos], dr = this.dR[this.pos];
      this.dL[this.pos] = xl; this.dR[this.pos] = xr; this.pWin[this.pos] = pk;
      let wMax = 0;
      for (let k = 0; k < N; k++) if (this.pWin[k] > wMax) wMax = this.pWin[k];
      const tgt = wMax > this.ceilLin ? this.ceilLin / wMax : 1.0;
      const c = tgt < this.envGain ? this.atkCoeff : this.relCoeff;
      this.envGain = c * this.envGain + (1.0 - c) * tgt;
      outL[i] = clamp(dl * this.envGain, -this.ceilLin, this.ceilLin);
      if (outBus[1]) outR[i] = clamp(dr * this.envGain, -this.ceilLin, this.ceilLin);
      const gr = -20.0 * Math.log10(Math.max(1e-6, this.envGain));
      if (gr > maxGr) maxGr = gr;
      if (++this.pos >= N) this.pos = 0;
    }
    if ((this.meterCtr++ & 3) === 0) this.port.postMessage({ type: 'gr', value: maxGr });
    return true;
  }
}

registerProcessor('acoustic-transient-shaper64', TransientShaperProcessor);
registerProcessor('acoustic-deharsh-dynamic64', DeHarshnessDynamicProcessor);
registerProcessor('acoustic-bit-reducer64', BitRateReducerProcessor);
registerProcessor('acoustic-vinyl-texture64', VinylTextureProcessor);
registerProcessor('acoustic-brickwall-limiter64', BrickwallLimiterProcessor);
`;
}
