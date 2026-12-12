import { clamp } from './biquadMath';

// 8 mutually-prime base delay times in ms (spanning ~29 ms to ~73 ms for dense non-metallic modes)
const FDN_BASE_DELAYS_MS = [29.3, 33.7, 39.1, 45.7, 52.3, 59.9, 66.1, 73.3];
const FDN_MOD_RATES_HZ = [0.31, 0.37, 0.43, 0.47, 0.53, 0.59, 0.67, 0.71];
const FDN_INPUT_AP_MS = [4.7, 6.9, 10.3, 14.9];

function nextPow2(n: number): number {
  let p = 1;
  while (p < n) p <<= 1;
  return p;
}

/**
 * 64-bit 8-channel Orthogonal Hadamard Feedback Delay Network (FDN) Reverb Core.
 * Features:
 * - Click-free interpolated pre-delay
 * - 4-stage cascaded input allpass diffusers
 * - 8 mutually prime modulated delay lines with smooth size scaling
 * - Exact unitary 8x8 Hadamard feedback matrix (1 / sqrt(8))
 * - Frequency-dependent RT60 absorption (per-line 1-pole HF damping + subsonic HPF)
 */
export class FdnReverbCore64 {
  private readonly sr: number;
  private enabled = false;

  // Target & smoothed params
  private preDelayTargetSmp = 0;
  private preDelayCurSmp = 0;
  private sizeTarget = 0.5;
  private sizeCur = 0.5;
  private decaySec = 1.6;
  private dampAlpha = 0.5;
  private hpfAlpha = 0.995;
  private diffGain = 0.65;
  private modDepthSmp = 0;
  private width = 1.0;
  private mixTarget = 0.2;
  private mixCur = 0.2;

  // Pre-delay buffers
  private readonly preLen: number;
  private readonly preMask: number;
  private readonly preBufL: Float64Array;
  private readonly preBufR: Float64Array;
  private preIdx = 0;

  // 4-stage input allpass diffusers (stereo)
  private readonly apLen: number[];
  private readonly apBufL: Float64Array[];
  private readonly apBufR: Float64Array[];
  private readonly apIdx = new Int32Array(4);

  // 8 FDN delay lines + state
  private readonly fdnLen: number;
  private readonly fdnMask: number;
  private readonly fdnBuf: Float64Array[];
  private readonly fdnWrite = new Int32Array(8);
  private readonly fdnDampState = new Float64Array(8);
  private readonly fdnHpfPrevIn = new Float64Array(8);
  private readonly fdnHpfPrevOut = new Float64Array(8);
  private readonly lfoPhase = new Float64Array(8);
  private readonly lfoInc = new Float64Array(8);

  private readonly paramSmooth: number;

  constructor(sampleRateHz: number) {
    this.sr = Math.max(8000, sampleRateHz || 48000);
    this.paramSmooth = Math.exp(-1.0 / (0.025 * this.sr));

    this.preLen = nextPow2(Math.ceil(this.sr * 0.16) + 8);
    this.preMask = this.preLen - 1;
    this.preBufL = new Float64Array(this.preLen);
    this.preBufR = new Float64Array(this.preLen);

    this.apLen = FDN_INPUT_AP_MS.map((ms) => Math.max(16, Math.round((ms / 1000) * this.sr)));
    this.apBufL = this.apLen.map((n) => new Float64Array(n));
    this.apBufR = this.apLen.map((n) => new Float64Array(n));

    // Max delay per FDN line: ~73.3ms * 1.65 = ~121ms
    this.fdnLen = nextPow2(Math.ceil(this.sr * 0.16) + 16);
    this.fdnMask = this.fdnLen - 1;
    this.fdnBuf = Array.from({ length: 8 }, () => new Float64Array(this.fdnLen));
    for (let ch = 0; ch < 8; ch++) {
      this.lfoPhase[ch] = (ch * Math.PI) / 4;
      this.lfoInc[ch] = (2.0 * Math.PI * FDN_MOD_RATES_HZ[ch]) / this.sr;
    }

    this.setParams(true, 12, 50, 1.6, 8000, 120, 65, 25, 100, 20);
  }

  public setParams(
    enabled: boolean,
    preDelayMs: number,
    sizePct: number,
    decaySec: number,
    dampHz: number,
    lowCutHz: number,
    diffusionPct: number,
    modPct: number,
    widthPct: number,
    mixPct: number
  ): void {
    this.enabled = enabled;
    this.preDelayTargetSmp = clamp((preDelayMs / 1000) * this.sr, 0, this.preLen - 4);
    this.sizeTarget = clamp(sizePct / 100, 0.1, 1.0);
    this.decaySec = clamp(decaySec, 0.15, 12.0);
    const fcDamp = clamp(dampHz, 800, this.sr * 0.45);
    this.dampAlpha = 1.0 - Math.exp((-2.0 * Math.PI * fcDamp) / this.sr);
    const fcLow = clamp(lowCutHz, 20, 600);
    this.hpfAlpha = Math.exp((-2.0 * Math.PI * fcLow) / this.sr);
    this.diffGain = clamp((diffusionPct / 100) * 0.72, 0.0, 0.75);
    this.modDepthSmp = clamp((modPct / 100) * 0.0007 * this.sr, 0, 64);
    this.width = clamp(widthPct / 100, 0, 1.5);
    this.mixTarget = clamp(mixPct / 100, 0, 1.0);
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

    const sm = this.paramSmooth;
    const invSm = 1.0 - sm;
    const dAlpha = this.dampAlpha;
    const hAlpha = this.hpfAlpha;
    const gDiff = this.diffGain;
    const invSqrt8 = 0.3535533905932738; // 1 / sqrt(8)

    const y = new Float64Array(8);
    const fb = new Float64Array(8);

    for (let i = 0; i < len; i++) {
      this.preDelayCurSmp = sm * this.preDelayCurSmp + invSm * this.preDelayTargetSmp;
      this.sizeCur = sm * this.sizeCur + invSm * this.sizeTarget;
      this.mixCur = sm * this.mixCur + invSm * this.mixTarget;

      const dryL = inL[i];
      const dryR = inR[i];

      // 1. Pre-delay (interpolated)
      this.preBufL[this.preIdx] = dryL;
      this.preBufR[this.preIdx] = dryR;
      const pPos = this.preIdx - this.preDelayCurSmp;
      const p0 = Math.floor(pPos);
      const pf = pPos - p0;
      const pi0 = p0 & this.preMask;
      const pi1 = (p0 + 1) & this.preMask;
      let dL = this.preBufL[pi0] * (1.0 - pf) + this.preBufL[pi1] * pf;
      let dR = this.preBufR[pi0] * (1.0 - pf) + this.preBufR[pi1] * pf;
      this.preIdx = (this.preIdx + 1) & this.preMask;

      // 2. 4-stage cascaded input allpass diffusers
      for (let s = 0; s < 4; s++) {
        const idx = this.apIdx[s];
        const bufL = this.apBufL[s];
        const bufR = this.apBufR[s];
        const vL = bufL[idx];
        const vR = bufR[idx];
        const wL = dL + gDiff * vL;
        const wR = dR + gDiff * vR;
        bufL[idx] = wL;
        bufR[idx] = wR;
        dL = vL - gDiff * wL;
        dR = vR - gDiff * wR;
        this.apIdx[s] = idx + 1 >= this.apLen[s] ? 0 : idx + 1;
      }

      // 3. Read 8 FDN modulated delay lines + frequency-dependent RT60 absorption
      const sizeScale = 0.45 + this.sizeCur * 1.15;
      for (let ch = 0; ch < 8; ch++) {
        this.lfoPhase[ch] += this.lfoInc[ch];
        if (this.lfoPhase[ch] > 6.283185307179586) this.lfoPhase[ch] -= 6.283185307179586;

        const baseDelaySec = (FDN_BASE_DELAYS_MS[ch] / 1000) * sizeScale;
        const delaySmp = clamp(
          baseDelaySec * this.sr + Math.sin(this.lfoPhase[ch]) * this.modDepthSmp,
          4,
          this.fdnLen - 4
        );

        const rPos = this.fdnWrite[ch] - delaySmp;
        const i0 = Math.floor(rPos);
        const frac = rPos - i0;
        const buf = this.fdnBuf[ch];
        const raw = buf[i0 & this.fdnMask] * (1.0 - frac) + buf[(i0 + 1) & this.fdnMask] * frac;

        // Exact RT60 gain g_i = 10^(-3 * tau_i / RT60)
        const rtGain = Math.min(0.996, Math.pow(10.0, (-3.0 * baseDelaySec) / this.decaySec));
        // 1-pole HF damping filter inside loop
        const damped = this.fdnDampState[ch] + dAlpha * (raw - this.fdnDampState[ch]);
        this.fdnDampState[ch] = damped;
        // 1-pole HPF to prevent DC / sub-bass accumulation
        const hp = hAlpha * (this.fdnHpfPrevOut[ch] + damped - this.fdnHpfPrevIn[ch]);
        this.fdnHpfPrevIn[ch] = damped;
        this.fdnHpfPrevOut[ch] = hp;

        y[ch] = hp * rtGain;
      }

      // 4. Orthogonal 8x8 Hadamard Butterfly Matrix (unitary: H8 / sqrt(8))
      const a0 = y[0] + y[1], a1 = y[0] - y[1];
      const a2 = y[2] + y[3], a3 = y[2] - y[3];
      const a4 = y[4] + y[5], a5 = y[4] - y[5];
      const a6 = y[6] + y[7], a7 = y[6] - y[7];

      const b0 = a0 + a2, b1 = a1 + a3, b2 = a0 - a2, b3 = a1 - a3;
      const b4 = a4 + a6, b5 = a5 + a7, b6 = a4 - a6, b7 = a5 - a7;

      fb[0] = (b0 + b4) * invSqrt8;
      fb[1] = (b1 + b5) * invSqrt8;
      fb[2] = (b2 + b6) * invSqrt8;
      fb[3] = (b3 + b7) * invSqrt8;
      fb[4] = (b0 - b4) * invSqrt8;
      fb[5] = (b1 - b5) * invSqrt8;
      fb[6] = (b2 - b6) * invSqrt8;
      fb[7] = (b3 - b7) * invSqrt8;

      // 5. Inject diffused stereo input with orthogonal signs into the 8 FDN lines
      const inScale = 0.5;
      const injL = dL * inScale;
      const injR = dR * inScale;
      const inj = [injL, injR, -injL, -injR, injL, -injR, -injL, injR];
      for (let ch = 0; ch < 8; ch++) {
        const w = this.fdnWrite[ch];
        this.fdnBuf[ch][w] = fb[ch] + inj[ch];
        this.fdnWrite[ch] = (w + 1) & this.fdnMask;
      }

      // 6. Decorrelated stereo output extraction + width
      const rawWetL = (y[0] - y[1] + y[2] - y[3] + y[4] - y[5] + y[6] - y[7]) * invSqrt8;
      const rawWetR = (y[0] + y[1] - y[2] - y[3] + y[4] + y[5] - y[6] - y[7]) * invSqrt8;
      const mid = 0.5 * (rawWetL + rawWetR);
      const side = 0.5 * (rawWetL - rawWetR) * this.width;
      const wetL = mid + side;
      const wetR = mid - side;

      const dryScale = 1.0 - this.mixCur * 0.45;
      outL[i] = dryL * dryScale + wetL * this.mixCur;
      outR[i] = dryR * dryScale + wetR * this.mixCur;
    }
  }
}

/**
 * 64-bit Jon Dattorro (1997) Plate Reverb Core.
 * Implements the canonical 4-stage input diffuser + cross-coupled figure-8 modulated tank
 * + 7-tap stereo output matrix, sample-rate scaled from 29761 Hz.
 */
export class DattorroPlateCore64 {
  private readonly sr: number;
  private readonly scale: number;
  private enabled = false;

  private preDelayTarget = 0;
  private preDelayCur = 0;
  private bwAlpha = 0.7;
  private decay = 0.65;
  private dampAlpha = 0.45;
  private modDepthSmp = 8.0;
  private mixTarget = 0.22;
  private mixCur = 0.22;

  private readonly preLen: number;
  private readonly preMask: number;
  private readonly preBuf: Float64Array;
  private preIdx = 0;
  private bwState = 0;

  // 4 input allpass diffusers
  private readonly inApLens: number[];
  private readonly inApBufs: Float64Array[];
  private readonly inApIdx = new Int32Array(4);

  // Figure-8 tank delay buffers (left half = 0, right half = 1)
  private readonly decAp1Len: [number, number];
  private readonly decAp1Buf: [Float64Array, Float64Array];
  private readonly decAp1Idx: [number, number] = [0, 0];

  private readonly dly1Len: [number, number];
  private readonly dly1Buf: [Float64Array, Float64Array];
  private readonly dly1Idx: [number, number] = [0, 0];

  private readonly decAp2Len: [number, number];
  private readonly decAp2Buf: [Float64Array, Float64Array];
  private readonly decAp2Idx: [number, number] = [0, 0];

  private readonly dly2Len: [number, number];
  private readonly dly2Buf: [Float64Array, Float64Array];
  private readonly dly2Idx: [number, number] = [0, 0];

  private dampState0 = 0;
  private dampState1 = 0;
  private tankOut0 = 0;
  private tankOut1 = 0;
  private lfo0 = 0;
  private lfo1 = 1.57;
  private readonly lfoInc0: number;
  private readonly lfoInc1: number;

  // Scaled output tap indices
  private readonly tapsL: number[];
  private readonly tapsR: number[];
  private readonly paramSmooth: number;

  constructor(sampleRateHz: number) {
    this.sr = Math.max(8000, sampleRateHz || 48000);
    this.scale = this.sr / 29761.0;
    this.paramSmooth = Math.exp(-1.0 / (0.025 * this.sr));
    const sc = (n: number) => Math.max(8, Math.round(n * this.scale));

    this.preLen = nextPow2(Math.ceil(this.sr * 0.16) + 8);
    this.preMask = this.preLen - 1;
    this.preBuf = new Float64Array(this.preLen);

    this.inApLens = [sc(142), sc(107), sc(379), sc(277)];
    this.inApBufs = this.inApLens.map((n) => new Float64Array(n));

    // Add modulation headroom to decAp1 buffers
    const modPad = Math.ceil(24 * this.scale) + 4;
    this.decAp1Len = [nextPow2(sc(672) + modPad), nextPow2(sc(908) + modPad)];
    this.decAp1Buf = [new Float64Array(this.decAp1Len[0]), new Float64Array(this.decAp1Len[1])];

    this.dly1Len = [sc(4453) + 4, sc(4217) + 4];
    this.dly1Buf = [new Float64Array(this.dly1Len[0]), new Float64Array(this.dly1Len[1])];

    this.decAp2Len = [sc(1800) + 4, sc(2656) + 4];
    this.decAp2Buf = [new Float64Array(this.decAp2Len[0]), new Float64Array(this.decAp2Len[1])];

    this.dly2Len = [sc(3720) + 4, sc(3163) + 4];
    this.dly2Buf = [new Float64Array(this.dly2Len[0]), new Float64Array(this.dly2Len[1])];

    // Canonical Dattorro output tap positions scaled to sr
    this.tapsL = [sc(266), sc(2974), sc(1913), sc(1996), sc(1990), sc(187), sc(1066)];
    this.tapsR = [sc(353), sc(3627), sc(1228), sc(2673), sc(2111), sc(335), sc(121)];

    this.lfoInc0 = (2.0 * Math.PI * 1.0) / this.sr;
    this.lfoInc1 = (2.0 * Math.PI * 1.07) / this.sr;
    this.setParams(true, 18, 9500, 0.72, 6200, 45, 22);
  }

  public setParams(
    enabled: boolean,
    preDelayMs: number,
    bandwidthHz: number,
    decay: number,
    dampingHz: number,
    modDepthPct: number,
    mixPct: number
  ): void {
    this.enabled = enabled;
    this.preDelayTarget = clamp((preDelayMs / 1000) * this.sr, 0, this.preLen - 4);
    const fcBw = clamp(bandwidthHz, 1000, this.sr * 0.45);
    this.bwAlpha = 1.0 - Math.exp((-2.0 * Math.PI * fcBw) / this.sr);
    this.decay = clamp(decay, 0.05, 0.96);
    const fcDamp = clamp(dampingHz, 800, this.sr * 0.45);
    this.dampAlpha = 1.0 - Math.exp((-2.0 * Math.PI * fcDamp) / this.sr);
    this.modDepthSmp = clamp((modDepthPct / 100) * 16.0 * this.scale, 0, 20.0 * this.scale);
    this.mixTarget = clamp(mixPct / 100, 0, 1.0);
  }

  private readTap(buf: Float64Array, writeIdx: number, len: number, tapOffset: number): number {
    let idx = writeIdx - tapOffset;
    while (idx < 0) idx += len;
    return buf[idx % len];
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

    const sm = this.paramSmooth;
    const invSm = 1.0 - sm;
    const inApCoeff = [0.75, 0.75, 0.625, 0.625];
    const decDiff1 = 0.70;
    const decDiff2 = clamp(this.decay + 0.15, 0.25, 0.50);
    const baseAp1_0 = Math.round(672 * this.scale);
    const baseAp1_1 = Math.round(908 * this.scale);
    const maskAp0 = this.decAp1Len[0] - 1;
    const maskAp1 = this.decAp1Len[1] - 1;

    for (let i = 0; i < len; i++) {
      this.preDelayCur = sm * this.preDelayCur + invSm * this.preDelayTarget;
      this.mixCur = sm * this.mixCur + invSm * this.mixTarget;

      const dryL = inL[i];
      const dryR = inR[i];
      const monoIn = 0.5 * (dryL + dryR);

      // 1. Pre-delay
      this.preBuf[this.preIdx] = monoIn;
      const pPos = this.preIdx - this.preDelayCur;
      const p0 = Math.floor(pPos);
      const pf = pPos - p0;
      let x =
        this.preBuf[p0 & this.preMask] * (1.0 - pf) +
        this.preBuf[(p0 + 1) & this.preMask] * pf;
      this.preIdx = (this.preIdx + 1) & this.preMask;

      // 2. Input bandwidth 1-pole LPF
      this.bwState += this.bwAlpha * (x - this.bwState);
      x = this.bwState;

      // 3. 4-stage input allpass diffusers
      for (let s = 0; s < 4; s++) {
        const idx = this.inApIdx[s];
        const buf = this.inApBufs[s];
        const g = inApCoeff[s];
        const v = buf[idx];
        const w = x - g * v;
        buf[idx] = w;
        x = v + g * w;
        this.inApIdx[s] = idx + 1 >= this.inApLens[s] ? 0 : idx + 1;
      }

      // 4. Tank LFOs
      this.lfo0 += this.lfoInc0;
      this.lfo1 += this.lfoInc1;
      if (this.lfo0 > 6.283185307179586) this.lfo0 -= 6.283185307179586;
      if (this.lfo1 > 6.283185307179586) this.lfo1 -= 6.283185307179586;

      // --- Left Tank Half (fed by x + decay * tankOut1) ---
      let t0 = x + this.decay * this.tankOut1;
      {
        const dSmp = clamp(baseAp1_0 + Math.sin(this.lfo0) * this.modDepthSmp, 4, this.decAp1Len[0] - 4);
        const rPos = this.decAp1Idx[0] - dSmp;
        const r0 = Math.floor(rPos);
        const rf = rPos - r0;
        const v =
          this.decAp1Buf[0][r0 & maskAp0] * (1.0 - rf) +
          this.decAp1Buf[0][(r0 + 1) & maskAp0] * rf;
        const w = t0 + decDiff1 * v;
        this.decAp1Buf[0][this.decAp1Idx[0]] = w;
        this.decAp1Idx[0] = (this.decAp1Idx[0] + 1) & maskAp0;
        t0 = v - decDiff1 * w;

        const d1i = this.dly1Idx[0];
        const d1v = this.dly1Buf[0][d1i];
        this.dly1Buf[0][d1i] = t0;
        this.dly1Idx[0] = d1i + 1 >= this.dly1Len[0] ? 0 : d1i + 1;

        this.dampState0 += this.dampAlpha * (d1v - this.dampState0);
        t0 = this.dampState0 * this.decay;

        const a2i = this.decAp2Idx[0];
        const a2v = this.decAp2Buf[0][a2i];
        const a2w = t0 - decDiff2 * a2v;
        this.decAp2Buf[0][a2i] = a2w;
        this.decAp2Idx[0] = a2i + 1 >= this.decAp2Len[0] ? 0 : a2i + 1;
        t0 = a2v + decDiff2 * a2w;

        const d2i = this.dly2Idx[0];
        this.tankOut0 = this.dly2Buf[0][d2i];
        this.dly2Buf[0][d2i] = t0;
        this.dly2Idx[0] = d2i + 1 >= this.dly2Len[0] ? 0 : d2i + 1;
      }

      // --- Right Tank Half (fed by x + decay * tankOut0) ---
      let t1 = x + this.decay * this.tankOut0;
      {
        const dSmp = clamp(baseAp1_1 + Math.sin(this.lfo1) * this.modDepthSmp, 4, this.decAp1Len[1] - 4);
        const rPos = this.decAp1Idx[1] - dSmp;
        const r0 = Math.floor(rPos);
        const rf = rPos - r0;
        const v =
          this.decAp1Buf[1][r0 & maskAp1] * (1.0 - rf) +
          this.decAp1Buf[1][(r0 + 1) & maskAp1] * rf;
        const w = t1 + decDiff1 * v;
        this.decAp1Buf[1][this.decAp1Idx[1]] = w;
        this.decAp1Idx[1] = (this.decAp1Idx[1] + 1) & maskAp1;
        t1 = v - decDiff1 * w;

        const d1i = this.dly1Idx[1];
        const d1v = this.dly1Buf[1][d1i];
        this.dly1Buf[1][d1i] = t1;
        this.dly1Idx[1] = d1i + 1 >= this.dly1Len[1] ? 0 : d1i + 1;

        this.dampState1 += this.dampAlpha * (d1v - this.dampState1);
        t1 = this.dampState1 * this.decay;

        const a2i = this.decAp2Idx[1];
        const a2v = this.decAp2Buf[1][a2i];
        const a2w = t1 - decDiff2 * a2v;
        this.decAp2Buf[1][a2i] = a2w;
        this.decAp2Idx[1] = a2i + 1 >= this.decAp2Len[1] ? 0 : a2i + 1;
        t1 = a2v + decDiff2 * a2w;

        const d2i = this.dly2Idx[1];
        this.tankOut1 = this.dly2Buf[1][d2i];
        this.dly2Buf[1][d2i] = t1;
        this.dly2Idx[1] = d2i + 1 >= this.dly2Len[1] ? 0 : d2i + 1;
      }

      // 5. Dattorro 7-tap Stereo Output Matrix
      const wetL =
        0.6 *
        (this.readTap(this.dly1Buf[1], this.dly1Idx[1], this.dly1Len[1], this.tapsL[0]) +
          this.readTap(this.dly1Buf[1], this.dly1Idx[1], this.dly1Len[1], this.tapsL[1]) -
          this.readTap(this.decAp2Buf[1], this.decAp2Idx[1], this.decAp2Len[1], this.tapsL[2]) +
          this.readTap(this.dly2Buf[1], this.dly2Idx[1], this.dly2Len[1], this.tapsL[3]) -
          this.readTap(this.dly1Buf[0], this.dly1Idx[0], this.dly1Len[0], this.tapsL[4]) -
          this.readTap(this.decAp2Buf[0], this.decAp2Idx[0], this.decAp2Len[0], this.tapsL[5]) -
          this.readTap(this.dly2Buf[0], this.dly2Idx[0], this.dly2Len[0], this.tapsL[6]));

      const wetR =
        0.6 *
        (this.readTap(this.dly1Buf[0], this.dly1Idx[0], this.dly1Len[0], this.tapsR[0]) +
          this.readTap(this.dly1Buf[0], this.dly1Idx[0], this.dly1Len[0], this.tapsR[1]) -
          this.readTap(this.decAp2Buf[0], this.decAp2Idx[0], this.decAp2Len[0], this.tapsR[2]) +
          this.readTap(this.dly2Buf[0], this.dly2Idx[0], this.dly2Len[0], this.tapsR[3]) -
          this.readTap(this.dly1Buf[1], this.dly1Idx[1], this.dly1Len[1], this.tapsR[4]) -
          this.readTap(this.decAp2Buf[1], this.decAp2Idx[1], this.decAp2Len[1], this.tapsR[5]) -
          this.readTap(this.dly2Buf[1], this.dly2Idx[1], this.dly2Len[1], this.tapsR[6]));

      const dryScale = 1.0 - this.mixCur * 0.45;
      outL[i] = dryL * dryScale + wetL * this.mixCur;
      outR[i] = dryR * dryScale + wetR * this.mixCur;
    }
  }
}

/**
 * Generates a built-in default stereo impulse response buffer for `IR Reverb`
 * by rendering a unit impulse through our 8-channel Hadamard FDN core (so even
 * the default IR before loading a user .wav file has true FDN acoustic reflections).
 */
export function renderDefaultIrAudioBuffer(ctx: BaseAudioContext): AudioBuffer {
  const sr = ctx.sampleRate;
  const len = Math.max(1024, Math.floor(sr * 1.4));
  const fdn = new FdnReverbCore64(sr);
  fdn.setParams(true, 6, 48, 1.35, 7800, 100, 72, 0, 100, 100);
  const inL = new Float64Array(len);
  const inR = new Float64Array(len);
  const outL = new Float64Array(len);
  const outR = new Float64Array(len);
  inL[0] = 1.0;
  inR[0] = 1.0;
  fdn.processBlock(inL, inR, outL, outR);
  // Remove direct dry impulse so Convolver carries wet IR only
  outL[0] = 0;
  outR[0] = 0;

  const buf = ctx.createBuffer(2, len, sr);
  const ch0 = buf.getChannelData(0);
  const ch1 = buf.getChannelData(1);
  for (let i = 0; i < len; i++) {
    ch0[i] = clamp(outL[i], -1, 1);
    ch1[i] = clamp(outR[i], -1, 1);
  }
  return buf;
}

/**
 * Generates self-contained AudioWorklet code registering:
 * - `acoustic-fdn-reverb64` (8-ch Hadamard FDN Reverb)
 * - `acoustic-dattorro-plate64` (Jon Dattorro 1997 Plate Reverb)
 */
export function buildReverbWorkletCode(): string {
  return `
function clampR(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}
function nextPow2R(n) {
  let p = 1;
  while (p < n) p <<= 1;
  return p;
}

const FDN_BASE_MS = [29.3, 33.7, 39.1, 45.7, 52.3, 59.9, 66.1, 73.3];
const FDN_MOD_HZ = [0.31, 0.37, 0.43, 0.47, 0.53, 0.59, 0.67, 0.71];
const FDN_AP_MS = [4.7, 6.9, 10.3, 14.9];

class FdnReverb64Processor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.sr = Math.max(8000, sampleRate || 48000);
    this.sm = Math.exp(-1.0 / (0.025 * this.sr));
    this.enabled = false;

    this.preLen = nextPow2R(Math.ceil(this.sr * 0.16) + 8);
    this.preMask = this.preLen - 1;
    this.preBufL = new Float64Array(this.preLen);
    this.preBufR = new Float64Array(this.preLen);
    this.preIdx = 0;

    this.apLen = FDN_AP_MS.map((ms) => Math.max(16, Math.round((ms / 1000) * this.sr)));
    this.apBufL = this.apLen.map((n) => new Float64Array(n));
    this.apBufR = this.apLen.map((n) => new Float64Array(n));
    this.apIdx = new Int32Array(4);

    this.fdnLen = nextPow2R(Math.ceil(this.sr * 0.16) + 16);
    this.fdnMask = this.fdnLen - 1;
    this.fdnBuf = Array.from({ length: 8 }, () => new Float64Array(this.fdnLen));
    this.fdnWrite = new Int32Array(8);
    this.fdnDamp = new Float64Array(8);
    this.fdnHpIn = new Float64Array(8);
    this.fdnHpOut = new Float64Array(8);
    this.lfoPhase = new Float64Array(8);
    this.lfoInc = new Float64Array(8);
    for (let ch = 0; ch < 8; ch++) {
      this.lfoPhase[ch] = (ch * Math.PI) / 4;
      this.lfoInc[ch] = (2.0 * Math.PI * FDN_MOD_HZ[ch]) / this.sr;
    }

    this.y = new Float64Array(8);
    this.fb = new Float64Array(8);

    this.preTarget = 0; this.preCur = 0;
    this.sizeTarget = 0.5; this.sizeCur = 0.5;
    this.decaySec = 1.6;
    this.dampAlpha = 0.5;
    this.hpfAlpha = 0.995;
    this.diffGain = 0.5;
    this.modDepthSmp = 0;
    this.width = 1.0;
    this.mixTarget = 0.18; this.mixCur = 0.18;

    this.port.onmessage = (ev) => {
      const d = ev.data;
      if (!d || d.type !== 'params') return;
      this.enabled = Boolean(d.enabled);
      this.preTarget = clampR(((d.preDelayMs ?? 12) / 1000) * this.sr, 0, this.preLen - 4);
      this.sizeTarget = clampR((d.sizePct ?? 50) / 100, 0.1, 1.0);
      this.decaySec = clampR(d.decaySec ?? 1.6, 0.15, 12.0);
      const fcD = clampR(d.dampHz ?? 8000, 800, this.sr * 0.45);
      this.dampAlpha = 1.0 - Math.exp((-2.0 * Math.PI * fcD) / this.sr);
      const fcL = clampR(d.lowCutHz ?? 120, 20, 600);
      this.hpfAlpha = Math.exp((-2.0 * Math.PI * fcL) / this.sr);
      this.diffGain = clampR(((d.diffusionPct ?? 65) / 100) * 0.72, 0, 0.75);
      this.modDepthSmp = clampR(((d.modPct ?? 25) / 100) * 0.0007 * this.sr, 0, 64);
      this.width = clampR((d.widthPct ?? 100) / 100, 0, 1.5);
      this.mixTarget = clampR((d.mixPct ?? 18) / 100, 0, 1.0);
    };
  }

  process(inputs, outputs) {
    const inBus = inputs[0], outBus = outputs[0];
    if (!outBus || outBus.length === 0) return true;
    const outL = outBus[0], outR = outBus[1] || outL;
    const len = outL.length;
    const inL = inBus && inBus[0] ? inBus[0] : null;
    const inR = inBus && inBus[1] ? inBus[1] : inL;
    if (!inL || !inR) {
      outL.fill(0); if (outBus[1]) outR.fill(0);
      return true;
    }
    if (!this.enabled) {
      outL.set(inL); if (outBus[1]) outR.set(inR);
      return true;
    }

    const sm = this.sm, invSm = 1.0 - sm;
    const dAlpha = this.dampAlpha, hAlpha = this.hpfAlpha, gDiff = this.diffGain;
    const invSqrt8 = 0.3535533905932738;
    const y = this.y, fb = this.fb;

    for (let i = 0; i < len; i++) {
      this.preCur = sm * this.preCur + invSm * this.preTarget;
      this.sizeCur = sm * this.sizeCur + invSm * this.sizeTarget;
      this.mixCur = sm * this.mixCur + invSm * this.mixTarget;

      const dryL = inL[i], dryR = inR[i];
      this.preBufL[this.preIdx] = dryL;
      this.preBufR[this.preIdx] = dryR;
      const pPos = this.preIdx - this.preCur;
      const p0 = Math.floor(pPos), pf = pPos - p0;
      const pi0 = p0 & this.preMask, pi1 = (p0 + 1) & this.preMask;
      let dL = this.preBufL[pi0] * (1.0 - pf) + this.preBufL[pi1] * pf;
      let dR = this.preBufR[pi0] * (1.0 - pf) + this.preBufR[pi1] * pf;
      this.preIdx = (this.preIdx + 1) & this.preMask;

      for (let s = 0; s < 4; s++) {
        const idx = this.apIdx[s];
        const bL = this.apBufL[s], bR = this.apBufR[s];
        const vL = bL[idx], vR = bR[idx];
        const wL = dL + gDiff * vL, wR = dR + gDiff * vR;
        bL[idx] = wL; bR[idx] = wR;
        dL = vL - gDiff * wL; dR = vR - gDiff * wR;
        this.apIdx[s] = idx + 1 >= this.apLen[s] ? 0 : idx + 1;
      }

      const sizeScale = 0.45 + this.sizeCur * 1.15;
      for (let ch = 0; ch < 8; ch++) {
        this.lfoPhase[ch] += this.lfoInc[ch];
        if (this.lfoPhase[ch] > 6.283185307179586) this.lfoPhase[ch] -= 6.283185307179586;
        const baseSec = (FDN_BASE_MS[ch] / 1000) * sizeScale;
        const dSmp = clampR(baseSec * this.sr + Math.sin(this.lfoPhase[ch]) * this.modDepthSmp, 4, this.fdnLen - 4);
        const rPos = this.fdnWrite[ch] - dSmp;
        const i0 = Math.floor(rPos), frac = rPos - i0;
        const buf = this.fdnBuf[ch];
        const raw = buf[i0 & this.fdnMask] * (1.0 - frac) + buf[(i0 + 1) & this.fdnMask] * frac;
        const rtGain = Math.min(0.996, Math.pow(10.0, (-3.0 * baseSec) / this.decaySec));
        const damped = this.fdnDamp[ch] + dAlpha * (raw - this.fdnDamp[ch]);
        this.fdnDamp[ch] = damped;
        const hp = hAlpha * (this.fdnHpOut[ch] + damped - this.fdnHpIn[ch]);
        this.fdnHpIn[ch] = damped;
        this.fdnHpOut[ch] = hp;
        y[ch] = hp * rtGain;
      }

      const a0 = y[0] + y[1], a1 = y[0] - y[1];
      const a2 = y[2] + y[3], a3 = y[2] - y[3];
      const a4 = y[4] + y[5], a5 = y[4] - y[5];
      const a6 = y[6] + y[7], a7 = y[6] - y[7];
      const b0 = a0 + a2, b1 = a1 + a3, b2 = a0 - a2, b3 = a1 - a3;
      const b4 = a4 + a6, b5 = a5 + a7, b6 = a4 - a6, b7 = a5 - a7;

      fb[0] = (b0 + b4) * invSqrt8; fb[1] = (b1 + b5) * invSqrt8;
      fb[2] = (b2 + b6) * invSqrt8; fb[3] = (b3 + b7) * invSqrt8;
      fb[4] = (b0 - b4) * invSqrt8; fb[5] = (b1 - b5) * invSqrt8;
      fb[6] = (b2 - b6) * invSqrt8; fb[7] = (b3 - b7) * invSqrt8;

      const injL = dL * 0.5, injR = dR * 0.5;
      const w0 = this.fdnWrite[0]; this.fdnBuf[0][w0] = fb[0] + injL; this.fdnWrite[0] = (w0 + 1) & this.fdnMask;
      const w1 = this.fdnWrite[1]; this.fdnBuf[1][w1] = fb[1] + injR; this.fdnWrite[1] = (w1 + 1) & this.fdnMask;
      const w2 = this.fdnWrite[2]; this.fdnBuf[2][w2] = fb[2] - injL; this.fdnWrite[2] = (w2 + 1) & this.fdnMask;
      const w3 = this.fdnWrite[3]; this.fdnBuf[3][w3] = fb[3] - injR; this.fdnWrite[3] = (w3 + 1) & this.fdnMask;
      const w4 = this.fdnWrite[4]; this.fdnBuf[4][w4] = fb[4] + injL; this.fdnWrite[4] = (w4 + 1) & this.fdnMask;
      const w5 = this.fdnWrite[5]; this.fdnBuf[5][w5] = fb[5] - injR; this.fdnWrite[5] = (w5 + 1) & this.fdnMask;
      const w6 = this.fdnWrite[6]; this.fdnBuf[6][w6] = fb[6] - injL; this.fdnWrite[6] = (w6 + 1) & this.fdnMask;
      const w7 = this.fdnWrite[7]; this.fdnBuf[7][w7] = fb[7] + injR; this.fdnWrite[7] = (w7 + 1) & this.fdnMask;

      const rawWetL = (y[0] - y[1] + y[2] - y[3] + y[4] - y[5] + y[6] - y[7]) * invSqrt8;
      const rawWetR = (y[0] + y[1] - y[2] - y[3] + y[4] + y[5] - y[6] - y[7]) * invSqrt8;
      const mid = 0.5 * (rawWetL + rawWetR);
      const side = 0.5 * (rawWetL - rawWetR) * this.width;
      const dryScale = 1.0 - this.mixCur * 0.45;
      outL[i] = dryL * dryScale + (mid + side) * this.mixCur;
      if (outBus[1]) outR[i] = dryR * dryScale + (mid - side) * this.mixCur;
    }
    return true;
  }
}

class DattorroPlate64Processor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.sr = Math.max(8000, sampleRate || 48000);
    this.scale = this.sr / 29761.0;
    this.sm = Math.exp(-1.0 / (0.025 * this.sr));
    const sc = (n) => Math.max(8, Math.round(n * this.scale));

    this.enabled = false;
    this.preLen = nextPow2R(Math.ceil(this.sr * 0.16) + 8);
    this.preMask = this.preLen - 1;
    this.preBuf = new Float64Array(this.preLen);
    this.preIdx = 0;
    this.bwState = 0;

    this.inApLens = [sc(142), sc(107), sc(379), sc(277)];
    this.inApBufs = this.inApLens.map((n) => new Float64Array(n));
    this.inApIdx = new Int32Array(4);

    const modPad = Math.ceil(24 * this.scale) + 4;
    this.decAp1Len = [nextPow2R(sc(672) + modPad), nextPow2R(sc(908) + modPad)];
    this.decAp1Buf = [new Float64Array(this.decAp1Len[0]), new Float64Array(this.decAp1Len[1])];
    this.decAp1Idx = [0, 0];

    this.dly1Len = [sc(4453) + 4, sc(4217) + 4];
    this.dly1Buf = [new Float64Array(this.dly1Len[0]), new Float64Array(this.dly1Len[1])];
    this.dly1Idx = [0, 0];

    this.decAp2Len = [sc(1800) + 4, sc(2656) + 4];
    this.decAp2Buf = [new Float64Array(this.decAp2Len[0]), new Float64Array(this.decAp2Len[1])];
    this.decAp2Idx = [0, 0];

    this.dly2Len = [sc(3720) + 4, sc(3163) + 4];
    this.dly2Buf = [new Float64Array(this.dly2Len[0]), new Float64Array(this.dly2Len[1])];
    this.dly2Idx = [0, 0];

    this.tapsL = [sc(266), sc(2974), sc(1913), sc(1996), sc(1990), sc(187), sc(1066)];
    this.tapsR = [sc(353), sc(3627), sc(1228), sc(2673), sc(2111), sc(335), sc(121)];

    this.damp0 = 0; this.damp1 = 0;
    this.tank0 = 0; this.tank1 = 0;
    this.lfo0 = 0; this.lfo1 = 1.57;
    this.lfoInc0 = (2.0 * Math.PI * 1.0) / this.sr;
    this.lfoInc1 = (2.0 * Math.PI * 1.07) / this.sr;

    this.preTarget = 0; this.preCur = 0;
    this.bwAlpha = 0.7;
    this.decay = 0.72;
    this.dampAlpha = 0.45;
    this.modDepthSmp = 8.0 * this.scale;
    this.mixTarget = 0.22; this.mixCur = 0.22;

    this.port.onmessage = (ev) => {
      const d = ev.data;
      if (!d || d.type !== 'params') return;
      this.enabled = Boolean(d.enabled);
      this.preTarget = clampR(((d.preDelayMs ?? 18) / 1000) * this.sr, 0, this.preLen - 4);
      const fcBw = clampR(d.bandwidthHz ?? 9500, 1000, this.sr * 0.45);
      this.bwAlpha = 1.0 - Math.exp((-2.0 * Math.PI * fcBw) / this.sr);
      this.decay = clampR(d.decay ?? 0.72, 0.05, 0.96);
      const fcD = clampR(d.dampingHz ?? 6200, 800, this.sr * 0.45);
      this.dampAlpha = 1.0 - Math.exp((-2.0 * Math.PI * fcD) / this.sr);
      this.modDepthSmp = clampR(((d.modDepthPct ?? 45) / 100) * 16.0 * this.scale, 0, 20.0 * this.scale);
      this.mixTarget = clampR((d.mixPct ?? 22) / 100, 0, 1.0);
    };
  }

  readTap(buf, wIdx, len, offset) {
    let idx = wIdx - offset;
    while (idx < 0) idx += len;
    return buf[idx % len];
  }

  process(inputs, outputs) {
    const inBus = inputs[0], outBus = outputs[0];
    if (!outBus || outBus.length === 0) return true;
    const outL = outBus[0], outR = outBus[1] || outL;
    const len = outL.length;
    const inL = inBus && inBus[0] ? inBus[0] : null;
    const inR = inBus && inBus[1] ? inBus[1] : inL;
    if (!inL || !inR) {
      outL.fill(0); if (outBus[1]) outR.fill(0);
      return true;
    }
    if (!this.enabled) {
      outL.set(inL); if (outBus[1]) outR.set(inR);
      return true;
    }

    const sm = this.sm, invSm = 1.0 - sm;
    const inApCoeff = [0.75, 0.75, 0.625, 0.625];
    const decDiff1 = 0.70;
    const decDiff2 = clampR(this.decay + 0.15, 0.25, 0.50);
    const baseAp0 = Math.round(672 * this.scale);
    const baseAp1 = Math.round(908 * this.scale);
    const mask0 = this.decAp1Len[0] - 1;
    const mask1 = this.decAp1Len[1] - 1;

    for (let i = 0; i < len; i++) {
      this.preCur = sm * this.preCur + invSm * this.preTarget;
      this.mixCur = sm * this.mixCur + invSm * this.mixTarget;

      const dryL = inL[i], dryR = inR[i];
      this.preBuf[this.preIdx] = 0.5 * (dryL + dryR);
      const pPos = this.preIdx - this.preCur;
      const p0 = Math.floor(pPos), pf = pPos - p0;
      let x = this.preBuf[p0 & this.preMask] * (1.0 - pf) + this.preBuf[(p0 + 1) & this.preMask] * pf;
      this.preIdx = (this.preIdx + 1) & this.preMask;

      this.bwState += this.bwAlpha * (x - this.bwState);
      x = this.bwState;

      for (let s = 0; s < 4; s++) {
        const idx = this.inApIdx[s];
        const buf = this.inApBufs[s];
        const g = inApCoeff[s];
        const v = buf[idx];
        const w = x - g * v;
        buf[idx] = w;
        x = v + g * w;
        this.inApIdx[s] = idx + 1 >= this.inApLens[s] ? 0 : idx + 1;
      }

      this.lfo0 += this.lfoInc0; this.lfo1 += this.lfoInc1;
      if (this.lfo0 > 6.283185307179586) this.lfo0 -= 6.283185307179586;
      if (this.lfo1 > 6.283185307179586) this.lfo1 -= 6.283185307179586;

      // Left tank half
      let t0 = x + this.decay * this.tank1;
      {
        const dSmp = clampR(baseAp0 + Math.sin(this.lfo0) * this.modDepthSmp, 4, this.decAp1Len[0] - 4);
        const rPos = this.decAp1Idx[0] - dSmp;
        const r0 = Math.floor(rPos), rf = rPos - r0;
        const v = this.decAp1Buf[0][r0 & mask0] * (1.0 - rf) + this.decAp1Buf[0][(r0 + 1) & mask0] * rf;
        const w = t0 + decDiff1 * v;
        this.decAp1Buf[0][this.decAp1Idx[0]] = w;
        this.decAp1Idx[0] = (this.decAp1Idx[0] + 1) & mask0;
        t0 = v - decDiff1 * w;

        const d1i = this.dly1Idx[0];
        const d1v = this.dly1Buf[0][d1i];
        this.dly1Buf[0][d1i] = t0;
        this.dly1Idx[0] = d1i + 1 >= this.dly1Len[0] ? 0 : d1i + 1;

        this.damp0 += this.dampAlpha * (d1v - this.damp0);
        t0 = this.damp0 * this.decay;

        const a2i = this.decAp2Idx[0];
        const a2v = this.decAp2Buf[0][a2i];
        const a2w = t0 - decDiff2 * a2v;
        this.decAp2Buf[0][a2i] = a2w;
        this.decAp2Idx[0] = a2i + 1 >= this.decAp2Len[0] ? 0 : a2i + 1;
        t0 = a2v + decDiff2 * a2w;

        const d2i = this.dly2Idx[0];
        this.tank0 = this.dly2Buf[0][d2i];
        this.dly2Buf[0][d2i] = t0;
        this.dly2Idx[0] = d2i + 1 >= this.dly2Len[0] ? 0 : d2i + 1;
      }

      // Right tank half
      let t1 = x + this.decay * this.tank0;
      {
        const dSmp = clampR(baseAp1 + Math.sin(this.lfo1) * this.modDepthSmp, 4, this.decAp1Len[1] - 4);
        const rPos = this.decAp1Idx[1] - dSmp;
        const r0 = Math.floor(rPos), rf = rPos - r0;
        const v = this.decAp1Buf[1][r0 & mask1] * (1.0 - rf) + this.decAp1Buf[1][(r0 + 1) & mask1] * rf;
        const w = t1 + decDiff1 * v;
        this.decAp1Buf[1][this.decAp1Idx[1]] = w;
        this.decAp1Idx[1] = (this.decAp1Idx[1] + 1) & mask1;
        t1 = v - decDiff1 * w;

        const d1i = this.dly1Idx[1];
        const d1v = this.dly1Buf[1][d1i];
        this.dly1Buf[1][d1i] = t1;
        this.dly1Idx[1] = d1i + 1 >= this.dly1Len[1] ? 0 : d1i + 1;

        this.damp1 += this.dampAlpha * (d1v - this.damp1);
        t1 = this.damp1 * this.decay;

        const a2i = this.decAp2Idx[1];
        const a2v = this.decAp2Buf[1][a2i];
        const a2w = t1 - decDiff2 * a2v;
        this.decAp2Buf[1][a2i] = a2w;
        this.decAp2Idx[1] = a2i + 1 >= this.decAp2Len[1] ? 0 : a2i + 1;
        t1 = a2v + decDiff2 * a2w;

        const d2i = this.dly2Idx[1];
        this.tank1 = this.dly2Buf[1][d2i];
        this.dly2Buf[1][d2i] = t1;
        this.dly2Idx[1] = d2i + 1 >= this.dly2Len[1] ? 0 : d2i + 1;
      }

      const wetL = 0.6 * (
        this.readTap(this.dly1Buf[1], this.dly1Idx[1], this.dly1Len[1], this.tapsL[0]) +
        this.readTap(this.dly1Buf[1], this.dly1Idx[1], this.dly1Len[1], this.tapsL[1]) -
        this.readTap(this.decAp2Buf[1], this.decAp2Idx[1], this.decAp2Len[1], this.tapsL[2]) +
        this.readTap(this.dly2Buf[1], this.dly2Idx[1], this.dly2Len[1], this.tapsL[3]) -
        this.readTap(this.dly1Buf[0], this.dly1Idx[0], this.dly1Len[0], this.tapsL[4]) -
        this.readTap(this.decAp2Buf[0], this.decAp2Idx[0], this.decAp2Len[0], this.tapsL[5]) -
        this.readTap(this.dly2Buf[0], this.dly2Idx[0], this.dly2Len[0], this.tapsL[6])
      );
      const wetR = 0.6 * (
        this.readTap(this.dly1Buf[0], this.dly1Idx[0], this.dly1Len[0], this.tapsR[0]) +
        this.readTap(this.dly1Buf[0], this.dly1Idx[0], this.dly1Len[0], this.tapsR[1]) -
        this.readTap(this.decAp2Buf[0], this.decAp2Idx[0], this.decAp2Len[0], this.tapsR[2]) +
        this.readTap(this.dly2Buf[0], this.dly2Idx[0], this.dly2Len[0], this.tapsR[3]) -
        this.readTap(this.dly1Buf[1], this.dly1Idx[1], this.dly1Len[1], this.tapsR[4]) -
        this.readTap(this.decAp2Buf[1], this.decAp2Idx[1], this.decAp2Len[1], this.tapsR[5]) -
        this.readTap(this.dly2Buf[1], this.dly2Idx[1], this.dly2Len[1], this.tapsR[6])
      );

      const dryScale = 1.0 - this.mixCur * 0.45;
      outL[i] = dryL * dryScale + wetL * this.mixCur;
      if (outBus[1]) outR[i] = dryR * dryScale + wetR * this.mixCur;
    }
    return true;
  }
}

registerProcessor('acoustic-fdn-reverb64', FdnReverb64Processor);
registerProcessor('acoustic-dattorro-plate64', DattorroPlate64Processor);
`;
}
