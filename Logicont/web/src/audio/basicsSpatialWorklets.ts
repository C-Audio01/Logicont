import { clamp } from './biquadMath';

export const GEQ15_FREQS = [
  25, 40, 63, 100, 160, 250, 400, 630, 1000, 1600, 2500, 4000, 6300, 10000, 16000,
] as const;

interface BqState {
  b0: number; b1: number; b2: number; a1: number; a2: number;
  x1L: number; x2L: number; y1L: number; y2L: number;
  x1R: number; x2R: number; y1R: number; y2R: number;
}

function makeBq(): BqState {
  return {
    b0: 1, b1: 0, b2: 0, a1: 0, a2: 0,
    x1L: 0, x2L: 0, y1L: 0, y2L: 0,
    x1R: 0, x2R: 0, y1R: 0, y2R: 0,
  };
}

function setRbjPeaking(st: BqState, fc: number, q: number, gainDb: number, sr: number): void {
  if (Math.abs(gainDb) < 1e-4) {
    st.b0 = 1; st.b1 = 0; st.b2 = 0; st.a1 = 0; st.a2 = 0;
    return;
  }
  const f = clamp(fc, 15, sr * 0.46);
  const w0 = (2.0 * Math.PI * f) / sr;
  const cosW = Math.cos(w0);
  const alpha = Math.sin(w0) / (2.0 * Math.max(0.1, q));
  const A = Math.pow(10.0, gainDb / 40.0);
  const a0 = 1.0 + alpha / A;
  st.b0 = (1.0 + alpha * A) / a0;
  st.b1 = (-2.0 * cosW) / a0;
  st.b2 = (1.0 - alpha * A) / a0;
  st.a1 = (-2.0 * cosW) / a0;
  st.a2 = (1.0 - alpha / A) / a0;
}

function setRbjShelf(
  st: BqState,
  kind: 'ls' | 'hs',
  fc: number,
  q: number,
  gainDb: number,
  sr: number
): void {
  if (Math.abs(gainDb) < 1e-4) {
    st.b0 = 1; st.b1 = 0; st.b2 = 0; st.a1 = 0; st.a2 = 0;
    return;
  }
  const f = clamp(fc, 15, sr * 0.46);
  const w0 = (2.0 * Math.PI * f) / sr;
  const cosW = Math.cos(w0);
  const sinW = Math.sin(w0);
  const A = Math.pow(10.0, gainDb / 40.0);
  const alpha = sinW / (2.0 * Math.max(0.1, q));
  const twoSqrtAAlpha = 2.0 * Math.sqrt(A) * alpha;
  if (kind === 'ls') {
    const a0 = (A + 1.0) + (A - 1.0) * cosW + twoSqrtAAlpha;
    st.b0 = (A * ((A + 1.0) - (A - 1.0) * cosW + twoSqrtAAlpha)) / a0;
    st.b1 = (2.0 * A * ((A - 1.0) - (A + 1.0) * cosW)) / a0;
    st.b2 = (A * ((A + 1.0) - (A - 1.0) * cosW - twoSqrtAAlpha)) / a0;
    st.a1 = (-2.0 * ((A - 1.0) + (A + 1.0) * cosW)) / a0;
    st.a2 = ((A + 1.0) + (A - 1.0) * cosW - twoSqrtAAlpha) / a0;
  } else {
    const a0 = (A + 1.0) - (A - 1.0) * cosW + twoSqrtAAlpha;
    st.b0 = (A * ((A + 1.0) + (A - 1.0) * cosW + twoSqrtAAlpha)) / a0;
    st.b1 = (-2.0 * A * ((A - 1.0) + (A + 1.0) * cosW)) / a0;
    st.b2 = (A * ((A + 1.0) + (A - 1.0) * cosW - twoSqrtAAlpha)) / a0;
    st.a1 = (2.0 * ((A - 1.0) - (A + 1.0) * cosW)) / a0;
    st.a2 = ((A + 1.0) - (A - 1.0) * cosW - twoSqrtAAlpha) / a0;
  }
}

function setRbjHpf(st: BqState, fc: number, q: number, sr: number): void {
  const f = clamp(fc, 1, sr * 0.45);
  const w0 = (2.0 * Math.PI * f) / sr;
  const cosW = Math.cos(w0);
  const alpha = Math.sin(w0) / (2.0 * Math.max(0.1, q));
  const a0 = 1.0 + alpha;
  const opc = 1.0 + cosW;
  st.b0 = (0.5 * opc) / a0;
  st.b1 = -opc / a0;
  st.b2 = (0.5 * opc) / a0;
  st.a1 = (-2.0 * cosW) / a0;
  st.a2 = (1.0 - alpha) / a0;
}

function setRbjLpf(st: BqState, fc: number, q: number, sr: number): void {
  const f = clamp(fc, 20, sr * 0.46);
  const w0 = (2.0 * Math.PI * f) / sr;
  const cosW = Math.cos(w0);
  const alpha = Math.sin(w0) / (2.0 * Math.max(0.1, q));
  const a0 = 1.0 + alpha;
  const omc = 1.0 - cosW;
  st.b0 = (0.5 * omc) / a0;
  st.b1 = omc / a0;
  st.b2 = (0.5 * omc) / a0;
  st.a1 = (-2.0 * cosW) / a0;
  st.a2 = (1.0 - alpha) / a0;
}

function setRbjAllpass2(st: BqState, fc: number, q: number, sr: number): void {
  const f = clamp(fc, 15, sr * 0.46);
  const w0 = (2.0 * Math.PI * f) / sr;
  const cosW = Math.cos(w0);
  const alpha = Math.sin(w0) / (2.0 * Math.max(0.1, q));
  const a0 = 1.0 + alpha;
  st.b0 = (1.0 - alpha) / a0;
  st.b1 = (-2.0 * cosW) / a0;
  st.b2 = 1.0;
  st.a1 = (-2.0 * cosW) / a0;
  st.a2 = (1.0 - alpha) / a0;
}

function stepBqL(st: BqState, x: number): number {
  const y = st.b0 * x + st.b1 * st.x1L + st.b2 * st.x2L - st.a1 * st.y1L - st.a2 * st.y2L;
  st.x2L = st.x1L; st.x1L = x; st.y2L = st.y1L; st.y1L = y;
  return y;
}

function stepBqR(st: BqState, x: number): number {
  const y = st.b0 * x + st.b1 * st.x1R + st.b2 * st.x2R - st.a1 * st.y1R - st.a2 * st.y2R;
  st.x2R = st.x1R; st.x1R = x; st.y2R = st.y1R; st.y1R = y;
  return y;
}

function readCubic(buf: Float32Array, mask: number, writePos: number, delaySmp: number): number {
  const d = Math.max(0, delaySmp);
  const dInt = Math.floor(d);
  const frac = d - dInt;
  if (frac < 1e-6) {
    return buf[(writePos - dInt) & mask];
  }
  const xm1 = buf[(writePos - dInt + 1) & mask];
  const x0 = buf[(writePos - dInt) & mask];
  const x1 = buf[(writePos - dInt - 1) & mask];
  const x2 = buf[(writePos - dInt - 2) & mask];
  const c0 = x0;
  const c1 = 0.5 * (x1 - xm1);
  const c2 = xm1 - 2.5 * x0 + 2.0 * x1 - 0.5 * x2;
  const c3 = 0.5 * (x2 - xm1) + 1.5 * (x0 - x1);
  return ((c3 * frac + c2) * frac + c1) * frac + c0;
}

// ============================================================================
// 1. Time Alignment (Sub-millisecond + exact integer sample offset + polarity)
// ============================================================================
export class TimeAlignmentCore64 {
  private readonly sr: number;
  private readonly mask: number;
  private readonly bufL: Float32Array;
  private readonly bufR: Float32Array;
  private wPos = 0;
  private enabled = false;
  private targetDelayL = 0;
  private targetDelayR = 0;
  private curDelayL = 0;
  private curDelayR = 0;
  private signL = 1;
  private signR = 1;

  constructor(sr: number) {
    this.sr = Math.max(8000, sr || 48000);
    let cap = 1024;
    const needed = Math.ceil(0.06 * this.sr) + 512;
    while (cap < needed) cap <<= 1;
    this.mask = cap - 1;
    this.bufL = new Float32Array(cap);
    this.bufR = new Float32Array(cap);
  }

  public setParams(
    enabled: boolean,
    delayLMs: number,
    delayRMs: number,
    samplesL: number,
    samplesR: number,
    invertL: boolean,
    invertR: boolean
  ): void {
    this.enabled = enabled;
    const rawL = clamp(delayLMs, 0, 50) * 0.001 * this.sr + clamp(samplesL, -200, 200);
    const rawR = clamp(delayRMs, 0, 50) * 0.001 * this.sr + clamp(samplesR, -200, 200);
    const shift = Math.min(0, rawL, rawR);
    const maxD = this.mask - 4;
    this.targetDelayL = clamp(rawL - shift, 0, maxD);
    this.targetDelayR = clamp(rawR - shift, 0, maxD);
    this.signL = invertL ? -1 : 1;
    this.signR = invertR ? -1 : 1;
  }

  public processBlock(
    inL: Float32Array | Float32Array,
    inR: Float32Array | Float32Array,
    outL: Float32Array | Float32Array,
    outR: Float32Array | Float32Array
  ): void {
    const len = inL.length;
    if (!this.enabled) {
      for (let i = 0; i < len; i++) {
        outL[i] = inL[i];
        outR[i] = inR[i];
      }
      return;
    }
    const mask = this.mask;
    for (let i = 0; i < len; i++) {
      this.bufL[this.wPos] = inL[i];
      this.bufR[this.wPos] = inR[i];
      this.curDelayL += (this.targetDelayL - this.curDelayL) * 0.02;
      this.curDelayR += (this.targetDelayR - this.curDelayR) * 0.02;
      if (Math.abs(this.targetDelayL - this.curDelayL) < 1e-4) this.curDelayL = this.targetDelayL;
      if (Math.abs(this.targetDelayR - this.curDelayR) < 1e-4) this.curDelayR = this.targetDelayR;

      outL[i] = readCubic(this.bufL, mask, this.wPos, this.curDelayL) * this.signL;
      outR[i] = readCubic(this.bufR, mask, this.wPos, this.curDelayR) * this.signR;
      this.wPos = (this.wPos + 1) & mask;
    }
  }
}

// ============================================================================
// 2. DC Offset (2nd-order Butterworth DC Blocker + Manual DC Bias)
// ============================================================================
export class DcOffsetCore64 {
  private readonly sr: number;
  private readonly hpf = makeBq();
  private enabled = false;
  private removeDc = true;
  private offsetL = 0;
  private offsetR = 0;

  constructor(sr: number) {
    this.sr = Math.max(8000, sr || 48000);
    setRbjHpf(this.hpf, 10, 0.7071067811865476, this.sr);
  }

  public setParams(
    enabled: boolean,
    removeDc: boolean,
    hpfHz: number,
    offsetLPct: number,
    offsetRPct: number
  ): void {
    this.enabled = enabled;
    this.removeDc = removeDc;
    setRbjHpf(this.hpf, clamp(hpfHz, 2, 40), 0.7071067811865476, this.sr);
    this.offsetL = clamp(offsetLPct, -50, 50) * 0.01;
    this.offsetR = clamp(offsetRPct, -50, 50) * 0.01;
  }

  public processBlock(
    inL: Float32Array | Float32Array,
    inR: Float32Array | Float32Array,
    outL: Float32Array | Float32Array,
    outR: Float32Array | Float32Array
  ): void {
    const len = inL.length;
    if (!this.enabled) {
      for (let i = 0; i < len; i++) {
        outL[i] = inL[i];
        outR[i] = inR[i];
      }
      return;
    }
    for (let i = 0; i < len; i++) {
      const xL = this.removeDc ? stepBqL(this.hpf, inL[i]) : inL[i];
      const xR = this.removeDc ? stepBqR(this.hpf, inR[i]) : inR[i];
      outL[i] = xL + this.offsetL;
      outR[i] = xR + this.offsetR;
    }
  }
}

// ============================================================================
// 3. Matrix (Full 2x2 Stereo Routing & Polarity Matrix)
// ============================================================================
export class MatrixCore64 {
  private enabled = false;
  private ll = 1; private lr = 0; private rl = 0; private rr = 1;
  private trim = 1;

  public setParams(
    enabled: boolean,
    llPct: number,
    lrPct: number,
    rlPct: number,
    rrPct: number,
    trimDb: number
  ): void {
    this.enabled = enabled;
    this.ll = clamp(llPct, -200, 200) * 0.01;
    this.lr = clamp(lrPct, -200, 200) * 0.01;
    this.rl = clamp(rlPct, -200, 200) * 0.01;
    this.rr = clamp(rrPct, -200, 200) * 0.01;
    this.trim = Math.pow(10.0, clamp(trimDb, -12, 12) / 20.0);
  }

  public processBlock(
    inL: Float32Array | Float32Array,
    inR: Float32Array | Float32Array,
    outL: Float32Array | Float32Array,
    outR: Float32Array | Float32Array
  ): void {
    const len = inL.length;
    if (!this.enabled) {
      for (let i = 0; i < len; i++) {
        outL[i] = inL[i];
        outR[i] = inR[i];
      }
      return;
    }
    const { ll, lr, rl, rr, trim } = this;
    for (let i = 0; i < len; i++) {
      const l = inL[i];
      const r = inR[i];
      outL[i] = (ll * l + lr * r) * trim;
      outR[i] = (rl * l + rr * r) * trim;
    }
  }
}

// ============================================================================
// 4. Stereo Blend (Width + M/S Balance + Equal-Power Pan + Bass Mono)
// ============================================================================
export class StereoBlendCore64 {
  private readonly sr: number;
  private readonly sideHpf = makeBq();
  private enabled = false;
  private width = 1.0;
  private midGain = 1.0;
  private sideGain = 1.0;
  private panL = 1.0;
  private panR = 1.0;
  private useBassMono = false;

  constructor(sr: number) {
    this.sr = Math.max(8000, sr || 48000);
    setRbjHpf(this.sideHpf, 80, 0.7071067811865476, this.sr);
  }

  public setParams(
    enabled: boolean,
    blendPct: number,
    msBalancePct: number,
    panPct: number,
    bassMonoHz: number
  ): void {
    this.enabled = enabled;
    this.width = clamp(blendPct, 0, 200) * 0.01;
    const ms = clamp(msBalancePct, -100, 100) * 0.01;
    this.midGain = ms > 0 ? 1.0 - 0.5 * ms : 1.0;
    this.sideGain = ms < 0 ? 1.0 + 0.5 * ms : 1.0;
    const p = clamp(panPct, -100, 100) * 0.01;
    const angle = (p + 1.0) * 0.25 * Math.PI;
    this.panL = Math.cos(angle) * Math.SQRT2;
    this.panR = Math.sin(angle) * Math.SQRT2;
    this.useBassMono = bassMonoHz > 24;
    if (this.useBassMono) {
      setRbjHpf(this.sideHpf, clamp(bassMonoHz, 25, 250), 0.7071067811865476, this.sr);
    }
  }

  public processBlock(
    inL: Float32Array | Float32Array,
    inR: Float32Array | Float32Array,
    outL: Float32Array | Float32Array,
    outR: Float32Array | Float32Array
  ): void {
    const len = inL.length;
    if (!this.enabled) {
      for (let i = 0; i < len; i++) {
        outL[i] = inL[i];
        outR[i] = inR[i];
      }
      return;
    }
    const { width, midGain, sideGain, panL, panR, useBassMono } = this;
    for (let i = 0; i < len; i++) {
      const m = 0.5 * (inL[i] + inR[i]) * midGain;
      let s = 0.5 * (inL[i] - inR[i]);
      if (useBassMono) {
        s = stepBqL(this.sideHpf, s);
      }
      s *= width * sideGain;
      outL[i] = (m + s) * panL;
      outR[i] = (m - s) * panR;
    }
  }
}

// ============================================================================
// 5. Crosstalk Cancellation (RACE Recursive Ambiophonic XTC)
// ============================================================================
export class CrosstalkCancellationCore64 {
  private readonly sr: number;
  private readonly mask = 255;
  private readonly fbL = new Float32Array(256);
  private readonly fbR = new Float32Array(256);
  private readonly hp = makeBq();
  private readonly lp = makeBq();
  private wPos = 0;
  private enabled = false;
  private delaySmp = 6.0;
  private alpha = 0.56;
  private norm = 0.87;
  private wet = 1.0;

  constructor(sr: number) {
    this.sr = Math.max(8000, sr || 48000);
    this.setParams(true, 30, -4.5, 150, 6000, 100);
  }

  public setParams(
    enabled: boolean,
    spanDeg: number,
    attenDb: number,
    lowCutHz: number,
    highCutHz: number,
    mixPct: number
  ): void {
    this.enabled = enabled;
    const halfRad = (clamp(spanDeg, 10, 60) * 0.5 * Math.PI) / 180.0;
    // Woodworth spherical-head ITD model (a = 0.0875 m, c = 343 m/s)
    const itdSec = (0.0875 / 343.0) * (halfRad + Math.sin(halfRad));
    this.delaySmp = clamp(itdSec * this.sr, 1.0, 200.0);
    this.alpha = clamp(Math.pow(10.0, clamp(attenDb, -15, -1.5) / 20.0), 0.0, 0.84);
    this.norm = 1.0 / Math.sqrt(1.0 + this.alpha * this.alpha);
    this.wet = clamp(mixPct, 0, 100) * 0.01;
    setRbjHpf(this.hp, clamp(lowCutHz, 60, 500), 0.7071067811865476, this.sr);
    setRbjLpf(this.lp, clamp(highCutHz, 2000, 14000), 0.7071067811865476, this.sr);
  }

  public processBlock(
    inL: Float32Array | Float32Array,
    inR: Float32Array | Float32Array,
    outL: Float32Array | Float32Array,
    outR: Float32Array | Float32Array
  ): void {
    const len = inL.length;
    if (!this.enabled) {
      for (let i = 0; i < len; i++) {
        outL[i] = inL[i];
        outR[i] = inR[i];
      }
      return;
    }
    const { mask, delaySmp, alpha, norm, wet } = this;
    const dry = 1.0 - wet;
    for (let i = 0; i < len; i++) {
      const xL = inL[i];
      const xR = inR[i];
      // Read previous recursive output delayed by ITD
      const prevIdx = (this.wPos - 1) & mask;
      const dR = readCubic(this.fbR, mask, prevIdx, Math.max(0, delaySmp - 1));
      const dL = readCubic(this.fbL, mask, prevIdx, Math.max(0, delaySmp - 1));
      const fR = stepBqL(this.lp, stepBqL(this.hp, dR));
      const fL = stepBqR(this.lp, stepBqR(this.hp, dL));
      const yL = xL - alpha * fR;
      const yR = xR - alpha * fL;
      this.fbL[this.wPos] = clamp(yL, -8, 8);
      this.fbR[this.wPos] = clamp(yR, -8, 8);
      this.wPos = (this.wPos + 1) & mask;
      outL[i] = dry * xL + wet * yL * norm;
      outR[i] = dry * xR + wet * yR * norm;
    }
  }
}

// ============================================================================
// 6. Loudness Equalizer (ISO 226:2003 Equal-Loudness Contour Compensation)
// ============================================================================
export class LoudnessEqCore64 {
  private readonly sr: number;
  private readonly subLs = makeBq();
  private readonly lowLs = makeBq();
  private readonly midPk = makeBq();
  private readonly hiHs = makeBq();
  private enabled = false;

  constructor(sr: number) {
    this.sr = Math.max(8000, sr || 48000);
    this.setParams(true, -15, 100, 100, 100);
  }

  public setParams(
    enabled: boolean,
    levelDb: number,
    amountPct: number,
    bassWeightPct: number,
    trebleWeightPct: number
  ): void {
    this.enabled = enabled;
    const att = clamp(-levelDb, -10, 40) * (clamp(amountPct, 0, 100) * 0.01);
    const bw = clamp(bassWeightPct, 0, 150) * 0.01;
    const tw = clamp(trebleWeightPct, 0, 150) * 0.01;
    setRbjShelf(this.subLs, 'ls', 55, 0.65, att * 0.32 * bw, this.sr);
    setRbjShelf(this.lowLs, 'ls', 180, 0.70, att * 0.14 * bw, this.sr);
    setRbjPeaking(this.midPk, 2800, 0.90, -att * 0.06, this.sr);
    setRbjShelf(this.hiHs, 'hs', 9500, 0.70, att * 0.15 * tw, this.sr);
  }

  public processBlock(
    inL: Float32Array | Float32Array,
    inR: Float32Array | Float32Array,
    outL: Float32Array | Float32Array,
    outR: Float32Array | Float32Array
  ): void {
    const len = inL.length;
    if (!this.enabled) {
      for (let i = 0; i < len; i++) {
        outL[i] = inL[i];
        outR[i] = inR[i];
      }
      return;
    }
    for (let i = 0; i < len; i++) {
      let l = stepBqL(this.subLs, inL[i]);
      l = stepBqL(this.lowLs, l);
      l = stepBqL(this.midPk, l);
      outL[i] = stepBqL(this.hiHs, l);

      let r = stepBqR(this.subLs, inR[i]);
      r = stepBqR(this.lowLs, r);
      r = stepBqR(this.midPk, r);
      outR[i] = stepBqR(this.hiHs, r);
    }
  }
}

// ============================================================================
// 7. 15Band GEQ (ISO 2/3-Octave Constant-Q Graphic Equalizer)
// ============================================================================
export class Geq15Core64 {
  private readonly sr: number;
  private readonly bands: BqState[] = Array.from({ length: 15 }, () => makeBq());
  private readonly active: boolean[] = new Array(15).fill(false);
  private enabled = false;
  private preGainLin = 1.0;

  constructor(sr: number) {
    this.sr = Math.max(8000, sr || 48000);
  }

  public setParams(enabled: boolean, preGainDb: number, gainsDb: number[]): void {
    this.enabled = enabled;
    this.preGainLin = Math.pow(10.0, clamp(preGainDb, -12, 12) / 20.0);
    const q = 2.145; // exact 2/3-octave bandwidth
    for (let i = 0; i < 15; i++) {
      const g = clamp(gainsDb[i] ?? 0, -12, 12);
      this.active[i] = Math.abs(g) >= 0.01;
      setRbjPeaking(this.bands[i], GEQ15_FREQS[i], q, g, this.sr);
    }
  }

  public processBlock(
    inL: Float32Array | Float32Array,
    inR: Float32Array | Float32Array,
    outL: Float32Array | Float32Array,
    outR: Float32Array | Float32Array
  ): void {
    const len = inL.length;
    if (!this.enabled) {
      for (let i = 0; i < len; i++) {
        outL[i] = inL[i];
        outR[i] = inR[i];
      }
      return;
    }
    const pg = this.preGainLin;
    for (let i = 0; i < len; i++) {
      let l = inL[i] * pg;
      let r = inR[i] * pg;
      for (let b = 0; b < 15; b++) {
        if (!this.active[b]) continue;
        l = stepBqL(this.bands[b], l);
        r = stepBqR(this.bands[b], r);
      }
      outL[i] = l;
      outR[i] = r;
    }
  }
}

// ============================================================================
// 8. Group Delay EQ (3-Section Stackable 2nd-Order All-Pass Phase Shaper)
// ============================================================================
export class GroupDelayEqCore64 {
  private readonly sr: number;
  // 3 sections x up to 4 stacked AP2 biquads = 12 all-pass slots
  private readonly aps: BqState[] = Array.from({ length: 12 }, () => makeBq());
  private readonly stages = [1, 0, 0];
  private enabled = false;

  constructor(sr: number) {
    this.sr = Math.max(8000, sr || 48000);
    this.setParams(true, 120, 1.5, 1, 800, 1.2, 0, 3500, 1.0, 0);
  }

  public setParams(
    enabled: boolean,
    f1: number, q1: number, s1: number,
    f2: number, q2: number, s2: number,
    f3: number, q3: number, s3: number
  ): void {
    this.enabled = enabled;
    const cfg = [
      { f: f1, q: q1, s: clamp(Math.round(s1), 0, 4) },
      { f: f2, q: q2, s: clamp(Math.round(s2), 0, 4) },
      { f: f3, q: q3, s: clamp(Math.round(s3), 0, 4) },
    ];
    for (let sec = 0; sec < 3; sec++) {
      this.stages[sec] = cfg[sec].s;
      for (let k = 0; k < 4; k++) {
        setRbjAllpass2(this.aps[sec * 4 + k], cfg[sec].f, cfg[sec].q, this.sr);
      }
    }
  }

  public processBlock(
    inL: Float32Array | Float32Array,
    inR: Float32Array | Float32Array,
    outL: Float32Array | Float32Array,
    outR: Float32Array | Float32Array
  ): void {
    const len = inL.length;
    if (!this.enabled) {
      for (let i = 0; i < len; i++) {
        outL[i] = inL[i];
        outR[i] = inR[i];
      }
      return;
    }
    const s0 = this.stages[0];
    const s1 = this.stages[1];
    const s2 = this.stages[2];
    for (let i = 0; i < len; i++) {
      let l = inL[i];
      let r = inR[i];
      for (let k = 0; k < s0; k++) { l = stepBqL(this.aps[k], l); r = stepBqR(this.aps[k], r); }
      for (let k = 0; k < s1; k++) { l = stepBqL(this.aps[4 + k], l); r = stepBqR(this.aps[4 + k], r); }
      for (let k = 0; k < s2; k++) { l = stepBqL(this.aps[8 + k], l); r = stepBqR(this.aps[8 + k], r); }
      outL[i] = l;
      outR[i] = r;
    }
  }
}

/**
 * Generates self-contained AudioWorklet code registering 8 Basics / Delay / Spatial / EQ processors:
 * - `acoustic-time-alignment64`
 * - `acoustic-dc-offset64`
 * - `acoustic-matrix64`
 * - `acoustic-stereo-blend64`
 * - `acoustic-xtc64`
 * - `acoustic-loudness-eq64`
 * - `acoustic-geq15-64`
 * - `acoustic-group-delay-eq64`
 */
export function buildBasicsSpatialWorkletCode(): string {
  const geqFreqsJson = JSON.stringify(Array.from(GEQ15_FREQS));
  return `
const BS_GEQ15_FREQS = ${geqFreqsJson};
function bsClamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
function bsMakeBq() {
  return { b0:1,b1:0,b2:0,a1:0,a2:0, x1L:0,x2L:0,y1L:0,y2L:0, x1R:0,x2R:0,y1R:0,y2R:0 };
}
function bsStepL(st, x) {
  const y = st.b0*x + st.b1*st.x1L + st.b2*st.x2L - st.a1*st.y1L - st.a2*st.y2L;
  st.x2L = st.x1L; st.x1L = x; st.y2L = st.y1L; st.y1L = y; return y;
}
function bsStepR(st, x) {
  const y = st.b0*x + st.b1*st.x1R + st.b2*st.x2R - st.a1*st.y1R - st.a2*st.y2R;
  st.x2R = st.x1R; st.x1R = x; st.y2R = st.y1R; st.y1R = y; return y;
}
function bsSetPeaking(st, fc, q, gainDb, sr) {
  if (Math.abs(gainDb) < 1e-4) { st.b0=1;st.b1=0;st.b2=0;st.a1=0;st.a2=0; return; }
  const f = bsClamp(fc, 15, sr*0.46), w0 = (2*Math.PI*f)/sr, cw = Math.cos(w0);
  const al = Math.sin(w0)/(2*Math.max(0.1, q)), A = Math.pow(10, gainDb/40), a0 = 1 + al/A;
  st.b0=(1+al*A)/a0; st.b1=(-2*cw)/a0; st.b2=(1-al*A)/a0; st.a1=(-2*cw)/a0; st.a2=(1-al/A)/a0;
}
function bsSetShelf(st, kind, fc, q, gainDb, sr) {
  if (Math.abs(gainDb) < 1e-4) { st.b0=1;st.b1=0;st.b2=0;st.a1=0;st.a2=0; return; }
  const f = bsClamp(fc, 15, sr*0.46), w0 = (2*Math.PI*f)/sr, cw = Math.cos(w0), sw = Math.sin(w0);
  const A = Math.pow(10, gainDb/40), al = sw/(2*Math.max(0.1, q)), tsa = 2*Math.sqrt(A)*al;
  if (kind === 'ls') {
    const a0=(A+1)+(A-1)*cw+tsa;
    st.b0=(A*((A+1)-(A-1)*cw+tsa))/a0; st.b1=(2*A*((A-1)-(A+1)*cw))/a0; st.b2=(A*((A+1)-(A-1)*cw-tsa))/a0;
    st.a1=(-2*((A-1)+(A+1)*cw))/a0; st.a2=((A+1)+(A-1)*cw-tsa)/a0;
  } else {
    const a0=(A+1)-(A-1)*cw+tsa;
    st.b0=(A*((A+1)+(A-1)*cw+tsa))/a0; st.b1=(-2*A*((A-1)+(A+1)*cw))/a0; st.b2=(A*((A+1)+(A-1)*cw-tsa))/a0;
    st.a1=(2*((A-1)-(A+1)*cw))/a0; st.a2=((A+1)-(A-1)*cw-tsa)/a0;
  }
}
function bsSetHpf(st, fc, q, sr) {
  const f = bsClamp(fc, 1, sr*0.45), w0 = (2*Math.PI*f)/sr, cw = Math.cos(w0);
  const al = Math.sin(w0)/(2*Math.max(0.1, q)), a0 = 1+al, opc = 1+cw;
  st.b0=(0.5*opc)/a0; st.b1=-opc/a0; st.b2=(0.5*opc)/a0; st.a1=(-2*cw)/a0; st.a2=(1-al)/a0;
}
function bsSetLpf(st, fc, q, sr) {
  const f = bsClamp(fc, 20, sr*0.46), w0 = (2*Math.PI*f)/sr, cw = Math.cos(w0);
  const al = Math.sin(w0)/(2*Math.max(0.1, q)), a0 = 1+al, omc = 1-cw;
  st.b0=(0.5*omc)/a0; st.b1=omc/a0; st.b2=(0.5*omc)/a0; st.a1=(-2*cw)/a0; st.a2=(1-al)/a0;
}
function bsSetAp2(st, fc, q, sr) {
  const f = bsClamp(fc, 15, sr*0.46), w0 = (2*Math.PI*f)/sr, cw = Math.cos(w0);
  const al = Math.sin(w0)/(2*Math.max(0.1, q)), a0 = 1+al;
  st.b0=(1-al)/a0; st.b1=(-2*cw)/a0; st.b2=1; st.a1=(-2*cw)/a0; st.a2=(1-al)/a0;
}
function bsReadCubic(buf, mask, wPos, d) {
  const dd = d < 0 ? 0 : d;
  const di = Math.floor(dd), fr = dd - di;
  if (fr < 1e-6) return buf[(wPos - di) & mask];
  const xm1 = buf[(wPos - di + 1) & mask], x0 = buf[(wPos - di) & mask];
  const x1 = buf[(wPos - di - 1) & mask], x2 = buf[(wPos - di - 2) & mask];
  const c1 = 0.5*(x1 - xm1), c2 = xm1 - 2.5*x0 + 2*x1 - 0.5*x2, c3 = 0.5*(x2 - xm1) + 1.5*(x0 - x1);
  return ((c3*fr + c2)*fr + c1)*fr + x0;
}

class TimeAlignment64Processor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.sr = sampleRate;
    let cap = 1024; while (cap < Math.ceil(0.06*this.sr) + 512) cap <<= 1;
    this.mask = cap - 1;
    this.bufL = new Float32Array(cap); this.bufR = new Float32Array(cap);
    this.wPos = 0; this.enabled = false;
    this.tL = 0; this.tR = 0; this.cL = 0; this.cR = 0; this.sL = 1; this.sR = 1;
    this.port.onmessage = (e) => {
      const m = e.data; if (!m || m.type !== 'params') return;
      this.enabled = Boolean(m.enabled);
      const rawL = bsClamp(m.delayL ?? 0, 0, 50)*0.001*this.sr + bsClamp(m.samplesL ?? 0, -200, 200);
      const rawR = bsClamp(m.delayR ?? 0, 0, 50)*0.001*this.sr + bsClamp(m.samplesR ?? 0, -200, 200);
      const sh = Math.min(0, rawL, rawR);
      this.tL = bsClamp(rawL - sh, 0, this.mask - 4);
      this.tR = bsClamp(rawR - sh, 0, this.mask - 4);
      this.sL = (m.invertL ?? 0) >= 0.5 ? -1 : 1;
      this.sR = (m.invertR ?? 0) >= 0.5 ? -1 : 1;
    };
  }
  process(inputs, outputs) {
    const ib = inputs[0], ob = outputs[0];
    if (!ib || !ib[0] || !ob || !ob[0]) return true;
    const iL = ib[0], iR = ib[1] || iL, oL = ob[0], oR = ob[1] || ob[0], len = oL.length;
    if (!this.enabled) { oL.set(iL); if (ob[1]) oR.set(iR); return true; }
    for (let i = 0; i < len; i++) {
      this.bufL[this.wPos] = iL[i]; this.bufR[this.wPos] = iR[i];
      this.cL += (this.tL - this.cL)*0.02; this.cR += (this.tR - this.cR)*0.02;
      if (Math.abs(this.tL - this.cL) < 1e-4) this.cL = this.tL;
      if (Math.abs(this.tR - this.cR) < 1e-4) this.cR = this.tR;
      oL[i] = bsReadCubic(this.bufL, this.mask, this.wPos, this.cL)*this.sL;
      if (ob[1]) oR[i] = bsReadCubic(this.bufR, this.mask, this.wPos, this.cR)*this.sR;
      this.wPos = (this.wPos + 1) & this.mask;
    }
    return true;
  }
}

class DcOffset64Processor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.sr = sampleRate; this.hpf = bsMakeBq(); bsSetHpf(this.hpf, 10, 0.7071067811865476, this.sr);
    this.enabled = false; this.removeDc = true; this.offL = 0; this.offR = 0;
    this.port.onmessage = (e) => {
      const m = e.data; if (!m || m.type !== 'params') return;
      this.enabled = Boolean(m.enabled);
      this.removeDc = (m.removeDc ?? 1) >= 0.5;
      bsSetHpf(this.hpf, bsClamp(m.hpfHz ?? 10, 2, 40), 0.7071067811865476, this.sr);
      this.offL = bsClamp(m.offsetL ?? 0, -50, 50)*0.01;
      this.offR = bsClamp(m.offsetR ?? 0, -50, 50)*0.01;
    };
  }
  process(inputs, outputs) {
    const ib = inputs[0], ob = outputs[0];
    if (!ib || !ib[0] || !ob || !ob[0]) return true;
    const iL = ib[0], iR = ib[1] || iL, oL = ob[0], oR = ob[1] || ob[0], len = oL.length;
    if (!this.enabled) { oL.set(iL); if (ob[1]) oR.set(iR); return true; }
    for (let i = 0; i < len; i++) {
      const xL = this.removeDc ? bsStepL(this.hpf, iL[i]) : iL[i];
      const xR = this.removeDc ? bsStepR(this.hpf, iR[i]) : iR[i];
      oL[i] = xL + this.offL; if (ob[1]) oR[i] = xR + this.offR;
    }
    return true;
  }
}

class Matrix64Processor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.enabled = false; this.ll=1; this.lr=0; this.rl=0; this.rr=1; this.trim=1;
    this.port.onmessage = (e) => {
      const m = e.data; if (!m || m.type !== 'params') return;
      this.enabled = Boolean(m.enabled);
      this.ll = bsClamp(m.ll ?? 100, -200, 200)*0.01;
      this.lr = bsClamp(m.lr ?? 0, -200, 200)*0.01;
      this.rl = bsClamp(m.rl ?? 0, -200, 200)*0.01;
      this.rr = bsClamp(m.rr ?? 100, -200, 200)*0.01;
      this.trim = Math.pow(10, bsClamp(m.trim ?? 0, -12, 12)/20);
    };
  }
  process(inputs, outputs) {
    const ib = inputs[0], ob = outputs[0];
    if (!ib || !ib[0] || !ob || !ob[0]) return true;
    const iL = ib[0], iR = ib[1] || iL, oL = ob[0], oR = ob[1] || ob[0], len = oL.length;
    if (!this.enabled) { oL.set(iL); if (ob[1]) oR.set(iR); return true; }
    for (let i = 0; i < len; i++) {
      const l = iL[i], r = iR[i];
      oL[i] = (this.ll*l + this.lr*r)*this.trim;
      if (ob[1]) oR[i] = (this.rl*l + this.rr*r)*this.trim;
    }
    return true;
  }
}

class StereoBlend64Processor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.sr = sampleRate; this.sideHpf = bsMakeBq(); bsSetHpf(this.sideHpf, 80, 0.7071067811865476, this.sr);
    this.enabled = false; this.width=1; this.mG=1; this.sG=1; this.pL=1; this.pR=1; this.bm=false;
    this.port.onmessage = (e) => {
      const m = e.data; if (!m || m.type !== 'params') return;
      this.enabled = Boolean(m.enabled);
      this.width = bsClamp(m.blend ?? 100, 0, 200)*0.01;
      const ms = bsClamp(m.msBalance ?? 0, -100, 100)*0.01;
      this.mG = ms > 0 ? 1 - 0.5*ms : 1; this.sG = ms < 0 ? 1 + 0.5*ms : 1;
      const p = bsClamp(m.pan ?? 0, -100, 100)*0.01, ang = (p+1)*0.25*Math.PI;
      this.pL = Math.cos(ang)*Math.SQRT2; this.pR = Math.sin(ang)*Math.SQRT2;
      const bmHz = m.bassMono ?? 20;
      this.bm = bmHz > 24;
      if (this.bm) bsSetHpf(this.sideHpf, bsClamp(bmHz, 25, 250), 0.7071067811865476, this.sr);
    };
  }
  process(inputs, outputs) {
    const ib = inputs[0], ob = outputs[0];
    if (!ib || !ib[0] || !ob || !ob[0]) return true;
    const iL = ib[0], iR = ib[1] || iL, oL = ob[0], oR = ob[1] || ob[0], len = oL.length;
    if (!this.enabled) { oL.set(iL); if (ob[1]) oR.set(iR); return true; }
    for (let i = 0; i < len; i++) {
      const mid = 0.5*(iL[i]+iR[i])*this.mG;
      let side = 0.5*(iL[i]-iR[i]);
      if (this.bm) side = bsStepL(this.sideHpf, side);
      side *= this.width*this.sG;
      oL[i] = (mid + side)*this.pL; if (ob[1]) oR[i] = (mid - side)*this.pR;
    }
    return true;
  }
}

class Xtc64Processor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.sr = sampleRate; this.mask = 255;
    this.fbL = new Float32Array(256); this.fbR = new Float32Array(256);
    this.hp = bsMakeBq(); this.lp = bsMakeBq();
    this.wPos = 0; this.enabled = false; this.dSmp = 6; this.al = 0.56; this.norm = 0.87; this.wet = 1;
    bsSetHpf(this.hp, 150, 0.7071067811865476, this.sr);
    bsSetLpf(this.lp, 6000, 0.7071067811865476, this.sr);
    this.port.onmessage = (e) => {
      const m = e.data; if (!m || m.type !== 'params') return;
      this.enabled = Boolean(m.enabled);
      const hr = (bsClamp(m.spanDeg ?? 30, 10, 60)*0.5*Math.PI)/180;
      this.dSmp = bsClamp((0.0875/343)*(hr + Math.sin(hr))*this.sr, 1, 200);
      this.al = bsClamp(Math.pow(10, bsClamp(m.attenDb ?? -4.5, -15, -1.5)/20), 0, 0.84);
      this.norm = 1/Math.sqrt(1 + this.al*this.al);
      this.wet = bsClamp(m.mix ?? 100, 0, 100)*0.01;
      bsSetHpf(this.hp, bsClamp(m.lowCut ?? 150, 60, 500), 0.7071067811865476, this.sr);
      bsSetLpf(this.lp, bsClamp(m.highCut ?? 6000, 2000, 14000), 0.7071067811865476, this.sr);
    };
  }
  process(inputs, outputs) {
    const ib = inputs[0], ob = outputs[0];
    if (!ib || !ib[0] || !ob || !ob[0]) return true;
    const iL = ib[0], iR = ib[1] || iL, oL = ob[0], oR = ob[1] || ob[0], len = oL.length;
    if (!this.enabled) { oL.set(iL); if (ob[1]) oR.set(iR); return true; }
    const dry = 1 - this.wet;
    for (let i = 0; i < len; i++) {
      const xL = iL[i], xR = iR[i], pIdx = (this.wPos - 1) & this.mask;
      const dR = bsReadCubic(this.fbR, this.mask, pIdx, Math.max(0, this.dSmp - 1));
      const dL = bsReadCubic(this.fbL, this.mask, pIdx, Math.max(0, this.dSmp - 1));
      const fR = bsStepL(this.lp, bsStepL(this.hp, dR));
      const fL = bsStepR(this.lp, bsStepR(this.hp, dL));
      const yL = xL - this.al*fR, yR = xR - this.al*fL;
      this.fbL[this.wPos] = bsClamp(yL, -8, 8); this.fbR[this.wPos] = bsClamp(yR, -8, 8);
      this.wPos = (this.wPos + 1) & this.mask;
      oL[i] = dry*xL + this.wet*yL*this.norm;
      if (ob[1]) oR[i] = dry*xR + this.wet*yR*this.norm;
    }
    return true;
  }
}

class LoudnessEq64Processor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.sr = sampleRate;
    this.subLs = bsMakeBq(); this.lowLs = bsMakeBq(); this.midPk = bsMakeBq(); this.hiHs = bsMakeBq();
    this.enabled = false;
    this.port.onmessage = (e) => {
      const m = e.data; if (!m || m.type !== 'params') return;
      this.enabled = Boolean(m.enabled);
      const att = bsClamp(-(m.levelDb ?? -15), -10, 40)*(bsClamp(m.amount ?? 100, 0, 100)*0.01);
      const bw = bsClamp(m.bassWeight ?? 100, 0, 150)*0.01;
      const tw = bsClamp(m.trebleWeight ?? 100, 0, 150)*0.01;
      bsSetShelf(this.subLs, 'ls', 55, 0.65, att*0.32*bw, this.sr);
      bsSetShelf(this.lowLs, 'ls', 180, 0.70, att*0.14*bw, this.sr);
      bsSetPeaking(this.midPk, 2800, 0.90, -att*0.06, this.sr);
      bsSetShelf(this.hiHs, 'hs', 9500, 0.70, att*0.15*tw, this.sr);
    };
  }
  process(inputs, outputs) {
    const ib = inputs[0], ob = outputs[0];
    if (!ib || !ib[0] || !ob || !ob[0]) return true;
    const iL = ib[0], iR = ib[1] || iL, oL = ob[0], oR = ob[1] || ob[0], len = oL.length;
    if (!this.enabled) { oL.set(iL); if (ob[1]) oR.set(iR); return true; }
    for (let i = 0; i < len; i++) {
      let l = bsStepL(this.subLs, iL[i]); l = bsStepL(this.lowLs, l); l = bsStepL(this.midPk, l); oL[i] = bsStepL(this.hiHs, l);
      if (ob[1]) {
        let r = bsStepR(this.subLs, iR[i]); r = bsStepR(this.lowLs, r); r = bsStepR(this.midPk, r); oR[i] = bsStepR(this.hiHs, r);
      }
    }
    return true;
  }
}

class Geq15Processor64 extends AudioWorkletProcessor {
  constructor() {
    super();
    this.sr = sampleRate;
    this.bands = Array.from({ length: 15 }, () => bsMakeBq());
    this.active = new Array(15).fill(false);
    this.enabled = false; this.pg = 1;
    this.port.onmessage = (e) => {
      const m = e.data; if (!m || m.type !== 'params') return;
      this.enabled = Boolean(m.enabled);
      this.pg = Math.pow(10, bsClamp(m.preGain ?? 0, -12, 12)/20);
      const gArr = Array.isArray(m.gains) ? m.gains : [];
      for (let b = 0; b < 15; b++) {
        const g = bsClamp(gArr[b] ?? 0, -12, 12);
        this.active[b] = Math.abs(g) >= 0.01;
        bsSetPeaking(this.bands[b], BS_GEQ15_FREQS[b], 2.145, g, this.sr);
      }
    };
  }
  process(inputs, outputs) {
    const ib = inputs[0], ob = outputs[0];
    if (!ib || !ib[0] || !ob || !ob[0]) return true;
    const iL = ib[0], iR = ib[1] || iL, oL = ob[0], oR = ob[1] || ob[0], len = oL.length;
    if (!this.enabled) { oL.set(iL); if (ob[1]) oR.set(iR); return true; }
    for (let i = 0; i < len; i++) {
      let l = iL[i]*this.pg, r = iR[i]*this.pg;
      for (let b = 0; b < 15; b++) {
        if (!this.active[b]) continue;
        l = bsStepL(this.bands[b], l); r = bsStepR(this.bands[b], r);
      }
      oL[i] = l; if (ob[1]) oR[i] = r;
    }
    return true;
  }
}

class GroupDelayEq64Processor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.sr = sampleRate;
    this.aps = Array.from({ length: 12 }, () => bsMakeBq());
    this.stages = [1, 0, 0]; this.enabled = false;
    this.port.onmessage = (e) => {
      const m = e.data; if (!m || m.type !== 'params') return;
      this.enabled = Boolean(m.enabled);
      const cfgs = [
        [m.f1 ?? 120, m.q1 ?? 1.5, bsClamp(Math.round(m.s1 ?? 1), 0, 4)],
        [m.f2 ?? 800, m.q2 ?? 1.2, bsClamp(Math.round(m.s2 ?? 0), 0, 4)],
        [m.f3 ?? 3500, m.q3 ?? 1.0, bsClamp(Math.round(m.s3 ?? 0), 0, 4)],
      ];
      for (let sec = 0; sec < 3; sec++) {
        this.stages[sec] = cfgs[sec][2];
        for (let k = 0; k < 4; k++) bsSetAp2(this.aps[sec*4 + k], cfgs[sec][0], cfgs[sec][1], this.sr);
      }
    };
  }
  process(inputs, outputs) {
    const ib = inputs[0], ob = outputs[0];
    if (!ib || !ib[0] || !ob || !ob[0]) return true;
    const iL = ib[0], iR = ib[1] || iL, oL = ob[0], oR = ob[1] || ob[0], len = oL.length;
    if (!this.enabled) { oL.set(iL); if (ob[1]) oR.set(iR); return true; }
    const s0 = this.stages[0], s1 = this.stages[1], s2 = this.stages[2];
    for (let i = 0; i < len; i++) {
      let l = iL[i], r = iR[i];
      for (let k = 0; k < s0; k++) { l = bsStepL(this.aps[k], l); r = bsStepR(this.aps[k], r); }
      for (let k = 0; k < s1; k++) { l = bsStepL(this.aps[4+k], l); r = bsStepR(this.aps[4+k], r); }
      for (let k = 0; k < s2; k++) { l = bsStepL(this.aps[8+k], l); r = bsStepR(this.aps[8+k], r); }
      oL[i] = l; if (ob[1]) oR[i] = r;
    }
    return true;
  }
}

registerProcessor('acoustic-time-alignment64', TimeAlignment64Processor);
registerProcessor('acoustic-dc-offset64', DcOffset64Processor);
registerProcessor('acoustic-matrix64', Matrix64Processor);
registerProcessor('acoustic-stereo-blend64', StereoBlend64Processor);
registerProcessor('acoustic-xtc64', Xtc64Processor);
registerProcessor('acoustic-loudness-eq64', LoudnessEq64Processor);
registerProcessor('acoustic-geq15-64', Geq15Processor64);
registerProcessor('acoustic-group-delay-eq64', GroupDelayEq64Processor);
`;
}
