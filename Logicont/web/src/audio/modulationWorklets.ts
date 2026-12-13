import { clamp } from './biquadMath';

function readCubicM(buf: Float64Array, mask: number, writePos: number, delaySmp: number): number {
  const d = Math.max(0, delaySmp);
  const dInt = Math.floor(d);
  const frac = d - dInt;
  if (frac < 1e-6) return buf[(writePos - dInt) & mask];
  const xm1 = buf[(writePos - dInt + 1) & mask];
  const x0 = buf[(writePos - dInt) & mask];
  const x1 = buf[(writePos - dInt - 1) & mask];
  const x2 = buf[(writePos - dInt - 2) & mask];
  const c1 = 0.5 * (x1 - xm1);
  const c2 = xm1 - 2.5 * x0 + 2.0 * x1 - 0.5 * x2;
  const c3 = 0.5 * (x2 - xm1) + 1.5 * (x0 - x1);
  return ((c3 * frac + c2) * frac + c1) * frac + x0;
}

function evalLfo(phase01: number, shape: number, symmetry = 0.5): number {
  const p = phase01 - Math.floor(phase01);
  const sym = clamp(symmetry, 0.1, 0.9);
  const warped = p < sym ? (p / sym) * 0.5 : 0.5 + ((p - sym) / (1.0 - sym)) * 0.5;
  if (shape === 1) {
    // Triangle [-1, 1]
    return warped < 0.5 ? warped * 4.0 - 1.0 : 3.0 - warped * 4.0;
  }
  if (shape === 2) {
    // Smooth square [-1, 1]
    return Math.tanh(Math.sin(2.0 * Math.PI * warped) * 4.5);
  }
  return Math.sin(2.0 * Math.PI * warped);
}

// Olli Niemitalo 8-pole (4+4) IIR Hilbert phase-differencing network (>44 dB SSB rejection, ±0.6° 20 Hz..20 kHz)
// Transfer function per section: H(z) = (z^-2 - a^2) / (1 - a^2 * z^-2); coefficients below are pre-squared a^2.
const HILBERT_A2 = [
  0.6923878 * 0.6923878,
  0.9360654322959 * 0.9360654322959,
  0.9882295226860 * 0.9882295226860,
  0.9987488452737 * 0.9987488452737,
] as const;
const HILBERT_B2 = [
  0.4021921162426 * 0.4021921162426,
  0.8561710882420 * 0.8561710882420,
  0.9722909545651 * 0.9722909545651,
  0.9952884791278 * 0.9952884791278,
] as const;

// ============================================================================
// 1. Flanger (Stereo Cubic-Interpolated Delay + Bipolar Feedback)
// ============================================================================
export class FlangerCore64 {
  private readonly sr: number;
  private readonly mask: number;
  private readonly bufL: Float64Array;
  private readonly bufR: Float64Array;
  private wPos = 0;
  private phase = 0;
  private fbL = 0;
  private fbR = 0;
  private enabled = false;
  private baseSmp = 72;
  private depthSmp = 48;
  private phaseInc = 0;
  private feedback = 0.5;
  private stereoOffset = 0.25;
  private wet = 0.5;

  constructor(sr: number) {
    this.sr = Math.max(8000, sr || 48000);
    let cap = 2048;
    while (cap < Math.ceil(0.03 * this.sr) + 64) cap <<= 1;
    this.mask = cap - 1;
    this.bufL = new Float64Array(cap);
    this.bufR = new Float64Array(cap);
    this.setParams(true, 1.8, 1.4, 0.35, 45, 90, 50);
  }

  public setParams(
    enabled: boolean,
    baseDelayMs: number,
    depthMs: number,
    rateHz: number,
    feedbackPct: number,
    stereoPhaseDeg: number,
    mixPct: number
  ): void {
    this.enabled = enabled;
    this.baseSmp = clamp(baseDelayMs, 0.2, 10) * 0.001 * this.sr;
    this.depthSmp = clamp(depthMs, 0, 8) * 0.001 * this.sr;
    this.phaseInc = clamp(rateHz, 0.02, 10) / this.sr;
    this.feedback = clamp(feedbackPct, -95, 95) * 0.01;
    this.stereoOffset = clamp(stereoPhaseDeg, 0, 180) / 360.0;
    this.wet = clamp(mixPct, 0, 100) * 0.01;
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
    const mask = this.mask;
    const maxD = mask - 4;
    const dry = 1.0 - this.wet;
    for (let i = 0; i < len; i++) {
      const lfoL = 0.5 * (1.0 + Math.sin(2.0 * Math.PI * this.phase));
      const lfoR = 0.5 * (1.0 + Math.sin(2.0 * Math.PI * (this.phase + this.stereoOffset)));
      this.phase += this.phaseInc;
      if (this.phase >= 1.0) this.phase -= 1.0;

      const dL = clamp(this.baseSmp + lfoL * this.depthSmp, 1.0, maxD);
      const dR = clamp(this.baseSmp + lfoR * this.depthSmp, 1.0, maxD);

      const xL = inL[i];
      const xR = inR[i];
      this.bufL[this.wPos] = Math.tanh(xL + this.fbL * this.feedback);
      this.bufR[this.wPos] = Math.tanh(xR + this.fbR * this.feedback);

      const tapL = readCubicM(this.bufL, mask, this.wPos, dL);
      const tapR = readCubicM(this.bufR, mask, this.wPos, dR);
      this.fbL = tapL;
      this.fbR = tapR;
      this.wPos = (this.wPos + 1) & mask;

      outL[i] = dry * xL + this.wet * tapL;
      outR[i] = dry * xR + this.wet * tapR;
    }
  }
}

// ============================================================================
// 2. Phaser (2..12 Stage Cascaded 1st-Order All-Pass + Bipolar Feedback)
// ============================================================================
export class PhaserCore64 {
  private readonly sr: number;
  private readonly apL = new Float64Array(12);
  private readonly apR = new Float64Array(12);
  private readonly xL = new Float64Array(12);
  private readonly xR = new Float64Array(12);
  private fbL = 0;
  private fbR = 0;
  private phase = 0;
  private enabled = false;
  private stages = 6;
  private minLogF = Math.log(220);
  private maxLogF = Math.log(2800);
  private phaseInc = 0;
  private feedback = 0.45;
  private stereoOffset = 0.25;
  private wet = 0.5;

  constructor(sr: number) {
    this.sr = Math.max(8000, sr || 48000);
    this.setParams(true, 6, 0.45, 220, 2800, 45, 90, 50);
  }

  public setParams(
    enabled: boolean,
    stages: number,
    rateHz: number,
    minFreqHz: number,
    maxFreqHz: number,
    feedbackPct: number,
    stereoPhaseDeg: number,
    mixPct: number
  ): void {
    this.enabled = enabled;
    const s = clamp(Math.round(stages / 2) * 2, 2, 12);
    this.stages = s;
    this.phaseInc = clamp(rateHz, 0.02, 10) / this.sr;
    const fLo = clamp(minFreqHz, 40, this.sr * 0.3);
    const fHi = clamp(Math.max(fLo * 1.2, maxFreqHz), 100, this.sr * 0.42);
    this.minLogF = Math.log(fLo);
    this.maxLogF = Math.log(fHi);
    this.feedback = clamp(feedbackPct, -90, 90) * 0.01;
    this.stereoOffset = clamp(stereoPhaseDeg, 0, 180) / 360.0;
    this.wet = clamp(mixPct, 0, 100) * 0.01;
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
    const { stages, minLogF, maxLogF, feedback, stereoOffset, wet, sr } = this;
    const span = maxLogF - minLogF;
    const dry = 1.0 - wet;

    for (let i = 0; i < len; i++) {
      const lfoL = 0.5 * (1.0 + Math.sin(2.0 * Math.PI * this.phase));
      const lfoR = 0.5 * (1.0 + Math.sin(2.0 * Math.PI * (this.phase + stereoOffset)));
      this.phase += this.phaseInc;
      if (this.phase >= 1.0) this.phase -= 1.0;

      const tL = Math.tan((Math.PI * Math.exp(minLogF + lfoL * span)) / sr);
      const tR = Math.tan((Math.PI * Math.exp(minLogF + lfoR * span)) / sr);
      const cL = (1.0 - tL) / (1.0 + tL);
      const cR = (1.0 - tR) / (1.0 + tR);

      let sL = inL[i] + this.fbL * feedback;
      let sR = inR[i] + this.fbR * feedback;
      for (let k = 0; k < stages; k++) {
        const yL = -cL * sL + this.xL[k] + cL * this.apL[k];
        this.xL[k] = sL;
        this.apL[k] = yL;
        sL = yL;

        const yR = -cR * sR + this.xR[k] + cR * this.apR[k];
        this.xR[k] = sR;
        this.apR[k] = yR;
        sR = yR;
      }
      this.fbL = Math.tanh(sL);
      this.fbR = Math.tanh(sR);

      outL[i] = dry * inL[i] + wet * sL;
      outR[i] = dry * inR[i] + wet * sR;
    }
  }
}

// ============================================================================
// 3. Tremolo (Multi-Waveform Stereo Amplitude Modulator)
// ============================================================================
export class TremoloCore64 {
  private readonly sr: number;
  private phase = 0;
  private enabled = false;
  private phaseInc = 0;
  private depth = 0.5;
  private shape = 0;
  private stereoOffset = 0;
  private symmetry = 0.5;

  constructor(sr: number) {
    this.sr = Math.max(8000, sr || 48000);
    this.setParams(true, 4.5, 55, 0, 0, 50);
  }

  public setParams(
    enabled: boolean,
    rateHz: number,
    depthPct: number,
    shape: number,
    stereoPhaseDeg: number,
    symmetryPct: number
  ): void {
    this.enabled = enabled;
    this.phaseInc = clamp(rateHz, 0.1, 20) / this.sr;
    this.depth = clamp(depthPct, 0, 100) * 0.01;
    this.shape = clamp(Math.round(shape), 0, 2);
    this.stereoOffset = clamp(stereoPhaseDeg, 0, 180) / 360.0;
    this.symmetry = clamp(symmetryPct, 10, 90) * 0.01;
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
    const { depth, shape, stereoOffset, symmetry } = this;
    for (let i = 0; i < len; i++) {
      const mL = 0.5 * (1.0 - evalLfo(this.phase, shape, symmetry));
      const mR = 0.5 * (1.0 - evalLfo(this.phase + stereoOffset, shape, symmetry));
      this.phase += this.phaseInc;
      if (this.phase >= 1.0) this.phase -= 1.0;

      outL[i] = inL[i] * (1.0 - depth * mL);
      outR[i] = inR[i] * (1.0 - depth * mR);
    }
  }
}

// ============================================================================
// 4. Auto Pan (Equal-Power Constant-Loudness Stereo Auto-Panner)
// ============================================================================
export class AutoPanCore64 {
  private readonly sr: number;
  private phase = 0;
  private enabled = false;
  private phaseInc = 0;
  private depth = 0.7;
  private shape = 0;
  private width = 1.0;

  constructor(sr: number) {
    this.sr = Math.max(8000, sr || 48000);
    this.setParams(true, 1.2, 70, 0, 100);
  }

  public setParams(
    enabled: boolean,
    rateHz: number,
    depthPct: number,
    shape: number,
    widthPct: number
  ): void {
    this.enabled = enabled;
    this.phaseInc = clamp(rateHz, 0.05, 12) / this.sr;
    this.depth = clamp(depthPct, 0, 100) * 0.01;
    this.shape = clamp(Math.round(shape), 0, 2);
    this.width = clamp(widthPct, 0, 100) * 0.01;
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
    const { depth, shape, width } = this;
    for (let i = 0; i < len; i++) {
      const lfo = evalLfo(this.phase, shape, 0.5) * depth * width;
      this.phase += this.phaseInc;
      if (this.phase >= 1.0) this.phase -= 1.0;

      const angle = (lfo + 1.0) * 0.25 * Math.PI;
      const gL = Math.cos(angle) * Math.SQRT2;
      const gR = Math.sin(angle) * Math.SQRT2;
      outL[i] = inL[i] * gL;
      outR[i] = inR[i] * gR;
    }
  }
}

// ============================================================================
// 5. Auto Filter (Zero-Delay-Feedback TPT SVF + Envelope Follower + LFO)
// ============================================================================
export class AutoFilterCore64 {
  private readonly sr: number;
  private ic1L = 0; private ic2L = 0;
  private ic1R = 0; private ic2R = 0;
  private env = 0;
  private phase = 0;
  private enabled = false;
  private mode = 0; // 0=LPF, 1=BPF, 2=HPF
  private baseCutoff = 900;
  private kDamp = 0.5;
  private envAmt = 0.6;
  private lfoInc = 0;
  private lfoDepth = 0.25;
  private atkC = 0.99;
  private relC = 0.999;
  private wet = 1.0;

  constructor(sr: number) {
    this.sr = Math.max(8000, sr || 48000);
    this.setParams(true, 0, 900, 2.2, 60, 0.8, 25, 10, 180, 100);
  }

  public setParams(
    enabled: boolean,
    mode: number,
    cutoffHz: number,
    resonance: number,
    envAmountPct: number,
    lfoRateHz: number,
    lfoDepthPct: number,
    attackMs: number,
    releaseMs: number,
    mixPct: number
  ): void {
    this.enabled = enabled;
    this.mode = clamp(Math.round(mode), 0, 2);
    this.baseCutoff = clamp(cutoffHz, 60, this.sr * 0.4);
    this.kDamp = 1.0 / clamp(resonance, 0.5, 12.0);
    this.envAmt = clamp(envAmountPct, -100, 100) * 0.01;
    this.lfoInc = clamp(lfoRateHz, 0.05, 12) / this.sr;
    this.lfoDepth = clamp(lfoDepthPct, 0, 100) * 0.01;
    this.atkC = Math.exp(-1.0 / (clamp(attackMs, 1, 100) * 0.001 * this.sr));
    this.relC = Math.exp(-1.0 / (clamp(releaseMs, 20, 800) * 0.001 * this.sr));
    this.wet = clamp(mixPct, 0, 100) * 0.01;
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
    const { mode, baseCutoff, kDamp, envAmt, lfoInc, lfoDepth, atkC, relC, wet, sr } = this;
    const dry = 1.0 - wet;
    const maxFc = sr * 0.43;

    for (let i = 0; i < len; i++) {
      const xL = inL[i];
      const xR = inR[i];
      const det = Math.max(Math.abs(xL), Math.abs(xR));
      const c = det > this.env ? atkC : relC;
      this.env = c * this.env + (1.0 - c) * det;

      const lfo = Math.sin(2.0 * Math.PI * this.phase);
      this.phase += lfoInc;
      if (this.phase >= 1.0) this.phase -= 1.0;

      // Octave modulation from envelope (up to +/-3.5 oct) + LFO (up to +/-2.5 oct)
      const modOct = this.env * envAmt * 5.0 + lfo * lfoDepth * 2.5;
      const fc = clamp(baseCutoff * Math.pow(2.0, modOct), 40, maxFc);
      const g = Math.tan((Math.PI * fc) / sr);
      const a1 = 1.0 / (1.0 + g * (g + kDamp));
      const a2 = g * a1;
      const a3 = g * a2;

      // Cytomic TPT SVF L
      const v3L = xL - this.ic2L;
      const v1L = a1 * this.ic1L + a2 * v3L;
      const v2L = this.ic2L + a2 * this.ic1L + a3 * v3L;
      this.ic1L = 2.0 * v1L - this.ic1L;
      this.ic2L = 2.0 * v2L - this.ic2L;
      const yL = mode === 0 ? v2L : mode === 1 ? v1L : xL - kDamp * v1L - v2L;

      // Cytomic TPT SVF R
      const v3R = xR - this.ic2R;
      const v1R = a1 * this.ic1R + a2 * v3R;
      const v2R = this.ic2R + a2 * this.ic1R + a3 * v3R;
      this.ic1R = 2.0 * v1R - this.ic1R;
      this.ic2R = 2.0 * v2R - this.ic2R;
      const yR = mode === 0 ? v2R : mode === 1 ? v1R : xR - kDamp * v1R - v2R;

      outL[i] = dry * xL + wet * yL;
      outR[i] = dry * xR + wet * yR;
    }
  }
}

// ============================================================================
// 6. Pitch Shifter (Dual-Grain Hann Overlap-Add Fractional Delay Shifter)
// ============================================================================
export class PitchShifterCore64 {
  private readonly sr: number;
  private readonly mask: number;
  private readonly bufL: Float64Array;
  private readonly bufR: Float64Array;
  private wPos = 0;
  private ph = 0;
  private fbL = 0;
  private fbR = 0;
  private enabled = false;
  private ratio = 1.0;
  private winSmp = 1440;
  private feedback = 0;
  private wet = 1.0;

  constructor(sr: number) {
    this.sr = Math.max(8000, sr || 48000);
    let cap = 8192;
    while (cap < Math.ceil(0.15 * this.sr) + 128) cap <<= 1;
    this.mask = cap - 1;
    this.bufL = new Float64Array(cap);
    this.bufR = new Float64Array(cap);
    this.setParams(true, 0, 0, 32, 0, 100);
  }

  public setParams(
    enabled: boolean,
    semitones: number,
    cents: number,
    windowMs: number,
    feedbackPct: number,
    mixPct: number
  ): void {
    this.enabled = enabled;
    const totalSt = clamp(semitones, -12, 12) + clamp(cents, -100, 100) * 0.01;
    this.ratio = Math.pow(2.0, totalSt / 12.0);
    this.winSmp = clamp(Math.round(clamp(windowMs, 15, 80) * 0.001 * this.sr), 256, this.mask - 16);
    this.feedback = clamp(feedbackPct, 0, 60) * 0.01;
    this.wet = clamp(mixPct, 0, 100) * 0.01;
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
    const { mask, winSmp, feedback, wet, ratio } = this;
    const dry = 1.0 - wet;
    // Phasor rate: delay decreases at (ratio - 1) samples/sample -> ph advances by (1 - ratio)/winSmp
    const phInc = (1.0 - ratio) / winSmp;

    for (let i = 0; i < len; i++) {
      const xL = inL[i];
      const xR = inR[i];
      this.bufL[this.wPos] = Math.tanh(xL + this.fbL * feedback);
      this.bufR[this.wPos] = Math.tanh(xR + this.fbR * feedback);

      let p1 = this.ph;
      let p2 = p1 + 0.5;
      if (p2 >= 1.0) p2 -= 1.0;

      // Exact COLA Hann window: sin^2(pi*p1) + sin^2(pi*(p1+0.5)) == 1.000
      const s1 = Math.sin(Math.PI * p1);
      const w1 = s1 * s1;
      const w2 = 1.0 - w1;

      const d1 = p1 * winSmp + 2.0;
      const d2 = p2 * winSmp + 2.0;

      const yL =
        readCubicM(this.bufL, mask, this.wPos, d1) * w1 +
        readCubicM(this.bufL, mask, this.wPos, d2) * w2;
      const yR =
        readCubicM(this.bufR, mask, this.wPos, d1) * w1 +
        readCubicM(this.bufR, mask, this.wPos, d2) * w2;

      this.fbL = yL;
      this.fbR = yR;
      this.wPos = (this.wPos + 1) & mask;

      this.ph += phInc;
      if (this.ph >= 1.0) this.ph -= 1.0;
      else if (this.ph < 0.0) this.ph += 1.0;

      outL[i] = dry * xL + wet * yL;
      outR[i] = dry * xR + wet * yR;
    }
  }
}

// ============================================================================
// 7. Frequency Shifter (8-Pole IIR Hilbert Transform SSB Bode Shifter)
// ============================================================================
export class FrequencyShifterCore64 {
  private readonly sr: number;
  // 4 stages x 2 paths (A=in-phase, B=quadrature) x 2 channels
  private readonly aX1L = new Float64Array(4); private readonly aX2L = new Float64Array(4);
  private readonly aY1L = new Float64Array(4); private readonly aY2L = new Float64Array(4);
  private readonly bX1L = new Float64Array(4); private readonly bX2L = new Float64Array(4);
  private readonly bY1L = new Float64Array(4); private readonly bY2L = new Float64Array(4);

  private readonly aX1R = new Float64Array(4); private readonly aX2R = new Float64Array(4);
  private readonly aY1R = new Float64Array(4); private readonly aY2R = new Float64Array(4);
  private readonly bX1R = new Float64Array(4); private readonly bX2R = new Float64Array(4);
  private readonly bY1R = new Float64Array(4); private readonly bY2R = new Float64Array(4);

  private prevAL = 0;
  private prevAR = 0;
  private oscPhase = 0;
  private oscInc = 0;
  private enabled = false;
  private sideband = 0; // 0=Up (+df), 1=Down (-df), 2=Stereo Dual (+df L / -df R)
  private wet = 1.0;

  constructor(sr: number) {
    this.sr = Math.max(8000, sr || 48000);
    this.setParams(true, 10, 0, 0, 100);
  }

  public setParams(
    enabled: boolean,
    shiftHz: number,
    fineHz: number,
    sideband: number,
    mixPct: number
  ): void {
    this.enabled = enabled;
    const totalHz = clamp(shiftHz, -500, 500) + clamp(fineHz, -10, 10);
    this.oscInc = (2.0 * Math.PI * totalHz) / this.sr;
    this.sideband = clamp(Math.round(sideband), 0, 2);
    this.wet = clamp(mixPct, 0, 100) * 0.01;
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
    const { sideband, wet, oscInc } = this;
    const dry = 1.0 - wet;
    const twoPi = 2.0 * Math.PI;

    for (let i = 0; i < len; i++) {
      const xL = inL[i];
      const xR = inR[i];

      // Path A & B all-pass cascade: H(z) = (z^-2 - a^2) / (1 - a^2 z^-2)
      let sAL = xL;
      let sBL = xL;
      let sAR = xR;
      let sBR = xR;
      for (let k = 0; k < 4; k++) {
        const aa = HILBERT_A2[k];
        const yAL = aa * (this.aY2L[k] - sAL) + this.aX2L[k];
        this.aX2L[k] = this.aX1L[k]; this.aX1L[k] = sAL;
        this.aY2L[k] = this.aY1L[k]; this.aY1L[k] = yAL;
        sAL = yAL;

        const yAR = aa * (this.aY2R[k] - sAR) + this.aX2R[k];
        this.aX2R[k] = this.aX1R[k]; this.aX1R[k] = sAR;
        this.aY2R[k] = this.aY1R[k]; this.aY1R[k] = yAR;
        sAR = yAR;

        const bb = HILBERT_B2[k];
        const yBL = bb * (this.bY2L[k] - sBL) + this.bX2L[k];
        this.bX2L[k] = this.bX1L[k]; this.bX1L[k] = sBL;
        this.bY2L[k] = this.bY1L[k]; this.bY1L[k] = yBL;
        sBL = yBL;

        const yBR = bb * (this.bY2R[k] - sBR) + this.bX2R[k];
        this.bX2R[k] = this.bX1R[k]; this.bX1R[k] = sBR;
        this.bY2R[k] = this.bY1R[k]; this.bY1R[k] = yBR;
        sBR = yBR;
      }

      // 1-sample delay on Path A makes z^-1*A lag B by exact 90 deg: iSig=B (cos), qSig=z^-1*A (sin)
      const qSigL = this.prevAL;
      this.prevAL = sAL;
      const iSigL = sBL;

      const qSigR = this.prevAR;
      this.prevAR = sAR;
      const iSigR = sBR;

      const c = Math.cos(this.oscPhase);
      const s = Math.sin(this.oscPhase);
      this.oscPhase += oscInc;
      if (this.oscPhase >= twoPi) this.oscPhase -= twoPi;
      else if (this.oscPhase < -twoPi) this.oscPhase += twoPi;

      let yL: number;
      let yR: number;
      if (sideband === 1) {
        yL = iSigL * c + qSigL * s;
        yR = iSigR * c + qSigR * s;
      } else if (sideband === 2) {
        yL = iSigL * c - qSigL * s;
        yR = iSigR * c + qSigR * s;
      } else {
        yL = iSigL * c - qSigL * s;
        yR = iSigR * c - qSigR * s;
      }

      outL[i] = dry * xL + wet * yL;
      outR[i] = dry * xR + wet * yR;
    }
  }
}

/**
 * Generates self-contained AudioWorklet code registering 7 Modulation processors:
 * - `acoustic-flanger64`
 * - `acoustic-phaser64`
 * - `acoustic-tremolo64`
 * - `acoustic-autopan64`
 * - `acoustic-autofilter64`
 * - `acoustic-pitch-shifter64`
 * - `acoustic-freq-shifter64`
 */
export function buildModulationWorkletCode(): string {
  const haJson = JSON.stringify(Array.from(HILBERT_A2));
  const hbJson = JSON.stringify(Array.from(HILBERT_B2));
  return `
const MOD_HA = ${haJson};
const MOD_HB = ${hbJson};
function modClamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
function modReadCubic(buf, mask, wPos, d) {
  const dd = d < 0 ? 0 : d, di = Math.floor(dd), fr = dd - di;
  if (fr < 1e-6) return buf[(wPos - di) & mask];
  const xm1 = buf[(wPos - di + 1) & mask], x0 = buf[(wPos - di) & mask];
  const x1 = buf[(wPos - di - 1) & mask], x2 = buf[(wPos - di - 2) & mask];
  const c1 = 0.5*(x1 - xm1), c2 = xm1 - 2.5*x0 + 2*x1 - 0.5*x2, c3 = 0.5*(x2 - xm1) + 1.5*(x0 - x1);
  return ((c3*fr + c2)*fr + c1)*fr + x0;
}
function modEvalLfo(ph, shape, sym) {
  const p = ph - Math.floor(ph), s = modClamp(sym, 0.1, 0.9);
  const w = p < s ? (p/s)*0.5 : 0.5 + ((p-s)/(1-s))*0.5;
  if (shape === 1) return w < 0.5 ? w*4 - 1 : 3 - w*4;
  if (shape === 2) return Math.tanh(Math.sin(2*Math.PI*w)*4.5);
  return Math.sin(2*Math.PI*w);
}

class Flanger64Processor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.sr = sampleRate;
    let cap = 2048; while (cap < Math.ceil(0.03*this.sr) + 64) cap <<= 1;
    this.mask = cap - 1; this.bufL = new Float64Array(cap); this.bufR = new Float64Array(cap);
    this.wPos = 0; this.ph = 0; this.fbL = 0; this.fbR = 0;
    this.enabled = false; this.baseSmp = 72; this.depthSmp = 48; this.phInc = 0.35/this.sr;
    this.fb = 0.45; this.stOff = 0.25; this.wet = 0.5;
    this.port.onmessage = (e) => {
      const m = e.data; if (!m || m.type !== 'params') return;
      this.enabled = Boolean(m.enabled);
      this.baseSmp = modClamp(m.baseDelay ?? 1.8, 0.2, 10)*0.001*this.sr;
      this.depthSmp = modClamp(m.depth ?? 1.4, 0, 8)*0.001*this.sr;
      this.phInc = modClamp(m.rate ?? 0.35, 0.02, 10)/this.sr;
      this.fb = modClamp(m.feedback ?? 45, -95, 95)*0.01;
      this.stOff = modClamp(m.stereoPhase ?? 90, 0, 180)/360;
      this.wet = modClamp(m.mix ?? 50, 0, 100)*0.01;
    };
  }
  process(inputs, outputs) {
    const ib = inputs[0], ob = outputs[0];
    if (!ib || !ib[0] || !ob || !ob[0]) return true;
    const iL = ib[0], iR = ib[1] || iL, oL = ob[0], oR = ob[1] || ob[0], len = oL.length;
    if (!this.enabled) { oL.set(iL); if (ob[1]) oR.set(iR); return true; }
    const dry = 1 - this.wet, maxD = this.mask - 4;
    for (let i = 0; i < len; i++) {
      const lL = 0.5*(1 + Math.sin(2*Math.PI*this.ph));
      const lR = 0.5*(1 + Math.sin(2*Math.PI*(this.ph + this.stOff)));
      this.ph += this.phInc; if (this.ph >= 1) this.ph -= 1;
      const dL = modClamp(this.baseSmp + lL*this.depthSmp, 1, maxD);
      const dR = modClamp(this.baseSmp + lR*this.depthSmp, 1, maxD);
      this.bufL[this.wPos] = Math.tanh(iL[i] + this.fbL*this.fb);
      this.bufR[this.wPos] = Math.tanh(iR[i] + this.fbR*this.fb);
      const tL = modReadCubic(this.bufL, this.mask, this.wPos, dL);
      const tR = modReadCubic(this.bufR, this.mask, this.wPos, dR);
      this.fbL = tL; this.fbR = tR; this.wPos = (this.wPos + 1) & this.mask;
      oL[i] = dry*iL[i] + this.wet*tL; if (ob[1]) oR[i] = dry*iR[i] + this.wet*tR;
    }
    return true;
  }
}

class Phaser64Processor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.sr = sampleRate;
    this.apL = new Float64Array(12); this.apR = new Float64Array(12);
    this.xL = new Float64Array(12); this.xR = new Float64Array(12);
    this.fbL = 0; this.fbR = 0; this.ph = 0;
    this.enabled = false; this.stages = 6; this.minLF = Math.log(220); this.maxLF = Math.log(2800);
    this.phInc = 0.45/this.sr; this.fb = 0.45; this.stOff = 0.25; this.wet = 0.5;
    this.port.onmessage = (e) => {
      const m = e.data; if (!m || m.type !== 'params') return;
      this.enabled = Boolean(m.enabled);
      this.stages = modClamp(Math.round((m.stages ?? 6)/2)*2, 2, 12);
      this.phInc = modClamp(m.rate ?? 0.45, 0.02, 10)/this.sr;
      const fLo = modClamp(m.minFreq ?? 220, 40, this.sr*0.3);
      const fHi = modClamp(Math.max(fLo*1.2, m.maxFreq ?? 2800), 100, this.sr*0.42);
      this.minLF = Math.log(fLo); this.maxLF = Math.log(fHi);
      this.fb = modClamp(m.feedback ?? 45, -90, 90)*0.01;
      this.stOff = modClamp(m.stereoPhase ?? 90, 0, 180)/360;
      this.wet = modClamp(m.mix ?? 50, 0, 100)*0.01;
    };
  }
  process(inputs, outputs) {
    const ib = inputs[0], ob = outputs[0];
    if (!ib || !ib[0] || !ob || !ob[0]) return true;
    const iL = ib[0], iR = ib[1] || iL, oL = ob[0], oR = ob[1] || ob[0], len = oL.length;
    if (!this.enabled) { oL.set(iL); if (ob[1]) oR.set(iR); return true; }
    const dry = 1 - this.wet, span = this.maxLF - this.minLF;
    for (let i = 0; i < len; i++) {
      const lL = 0.5*(1 + Math.sin(2*Math.PI*this.ph));
      const lR = 0.5*(1 + Math.sin(2*Math.PI*(this.ph + this.stOff)));
      this.ph += this.phInc; if (this.ph >= 1) this.ph -= 1;
      const tL = Math.tan((Math.PI*Math.exp(this.minLF + lL*span))/this.sr);
      const tR = Math.tan((Math.PI*Math.exp(this.minLF + lR*span))/this.sr);
      const cL = (1-tL)/(1+tL), cR = (1-tR)/(1+tR);
      let sL = iL[i] + this.fbL*this.fb, sR = iR[i] + this.fbR*this.fb;
      for (let k = 0; k < this.stages; k++) {
        const yL = -cL*sL + this.xL[k] + cL*this.apL[k]; this.xL[k] = sL; this.apL[k] = yL; sL = yL;
        const yR = -cR*sR + this.xR[k] + cR*this.apR[k]; this.xR[k] = sR; this.apR[k] = yR; sR = yR;
      }
      this.fbL = Math.tanh(sL); this.fbR = Math.tanh(sR);
      oL[i] = dry*iL[i] + this.wet*sL; if (ob[1]) oR[i] = dry*iR[i] + this.wet*sR;
    }
    return true;
  }
}

class Tremolo64Processor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.sr = sampleRate; this.ph = 0; this.enabled = false;
    this.phInc = 4.5/this.sr; this.depth = 0.55; this.shape = 0; this.stOff = 0; this.sym = 0.5;
    this.port.onmessage = (e) => {
      const m = e.data; if (!m || m.type !== 'params') return;
      this.enabled = Boolean(m.enabled);
      this.phInc = modClamp(m.rate ?? 4.5, 0.1, 20)/this.sr;
      this.depth = modClamp(m.depth ?? 55, 0, 100)*0.01;
      this.shape = modClamp(Math.round(m.shape ?? 0), 0, 2);
      this.stOff = modClamp(m.stereoPhase ?? 0, 0, 180)/360;
      this.sym = modClamp(m.symmetry ?? 50, 10, 90)*0.01;
    };
  }
  process(inputs, outputs) {
    const ib = inputs[0], ob = outputs[0];
    if (!ib || !ib[0] || !ob || !ob[0]) return true;
    const iL = ib[0], iR = ib[1] || iL, oL = ob[0], oR = ob[1] || ob[0], len = oL.length;
    if (!this.enabled) { oL.set(iL); if (ob[1]) oR.set(iR); return true; }
    for (let i = 0; i < len; i++) {
      const mL = 0.5*(1 - modEvalLfo(this.ph, this.shape, this.sym));
      const mR = 0.5*(1 - modEvalLfo(this.ph + this.stOff, this.shape, this.sym));
      this.ph += this.phInc; if (this.ph >= 1) this.ph -= 1;
      oL[i] = iL[i]*(1 - this.depth*mL); if (ob[1]) oR[i] = iR[i]*(1 - this.depth*mR);
    }
    return true;
  }
}

class AutoPan64Processor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.sr = sampleRate; this.ph = 0; this.enabled = false;
    this.phInc = 1.2/this.sr; this.depth = 0.7; this.shape = 0; this.width = 1;
    this.port.onmessage = (e) => {
      const m = e.data; if (!m || m.type !== 'params') return;
      this.enabled = Boolean(m.enabled);
      this.phInc = modClamp(m.rate ?? 1.2, 0.05, 12)/this.sr;
      this.depth = modClamp(m.depth ?? 70, 0, 100)*0.01;
      this.shape = modClamp(Math.round(m.shape ?? 0), 0, 2);
      this.width = modClamp(m.width ?? 100, 0, 100)*0.01;
    };
  }
  process(inputs, outputs) {
    const ib = inputs[0], ob = outputs[0];
    if (!ib || !ib[0] || !ob || !ob[0]) return true;
    const iL = ib[0], iR = ib[1] || iL, oL = ob[0], oR = ob[1] || ob[0], len = oL.length;
    if (!this.enabled) { oL.set(iL); if (ob[1]) oR.set(iR); return true; }
    for (let i = 0; i < len; i++) {
      const lfo = modEvalLfo(this.ph, this.shape, 0.5)*this.depth*this.width;
      this.ph += this.phInc; if (this.ph >= 1) this.ph -= 1;
      const ang = (lfo + 1)*0.25*Math.PI;
      oL[i] = iL[i]*Math.cos(ang)*Math.SQRT2;
      if (ob[1]) oR[i] = iR[i]*Math.sin(ang)*Math.SQRT2;
    }
    return true;
  }
}

class AutoFilter64Processor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.sr = sampleRate;
    this.ic1L=0; this.ic2L=0; this.ic1R=0; this.ic2R=0; this.env=0; this.ph=0;
    this.enabled=false; this.mode=0; this.baseFc=900; this.kDamp=0.45; this.envAmt=0.6;
    this.lfoInc=0.8/this.sr; this.lfoDepth=0.25; this.atkC=0.99; this.relC=0.999; this.wet=1;
    this.port.onmessage = (e) => {
      const m = e.data; if (!m || m.type !== 'params') return;
      this.enabled = Boolean(m.enabled);
      this.mode = modClamp(Math.round(m.mode ?? 0), 0, 2);
      this.baseFc = modClamp(m.cutoff ?? 900, 60, this.sr*0.4);
      this.kDamp = 1/modClamp(m.resonance ?? 2.2, 0.5, 12);
      this.envAmt = modClamp(m.envAmount ?? 60, -100, 100)*0.01;
      this.lfoInc = modClamp(m.lfoRate ?? 0.8, 0.05, 12)/this.sr;
      this.lfoDepth = modClamp(m.lfoDepth ?? 25, 0, 100)*0.01;
      this.atkC = Math.exp(-1/(modClamp(m.attack ?? 10, 1, 100)*0.001*this.sr));
      this.relC = Math.exp(-1/(modClamp(m.release ?? 180, 20, 800)*0.001*this.sr));
      this.wet = modClamp(m.mix ?? 100, 0, 100)*0.01;
    };
  }
  process(inputs, outputs) {
    const ib = inputs[0], ob = outputs[0];
    if (!ib || !ib[0] || !ob || !ob[0]) return true;
    const iL = ib[0], iR = ib[1] || iL, oL = ob[0], oR = ob[1] || ob[0], len = oL.length;
    if (!this.enabled) { oL.set(iL); if (ob[1]) oR.set(iR); return true; }
    const dry = 1 - this.wet, maxFc = this.sr*0.43;
    for (let i = 0; i < len; i++) {
      const xL = iL[i], xR = iR[i], det = Math.max(Math.abs(xL), Math.abs(xR));
      const c = det > this.env ? this.atkC : this.relC;
      this.env = c*this.env + (1 - c)*det;
      const lfo = Math.sin(2*Math.PI*this.ph);
      this.ph += this.lfoInc; if (this.ph >= 1) this.ph -= 1;
      const fc = modClamp(this.baseFc*Math.pow(2, this.env*this.envAmt*5 + lfo*this.lfoDepth*2.5), 40, maxFc);
      const g = Math.tan((Math.PI*fc)/this.sr);
      const a1 = 1/(1 + g*(g + this.kDamp)), a2 = g*a1, a3 = g*a2;
      const v3L = xL - this.ic2L, v1L = a1*this.ic1L + a2*v3L, v2L = this.ic2L + a2*this.ic1L + a3*v3L;
      this.ic1L = 2*v1L - this.ic1L; this.ic2L = 2*v2L - this.ic2L;
      const yL = this.mode===0 ? v2L : this.mode===1 ? v1L : xL - this.kDamp*v1L - v2L;
      oL[i] = dry*xL + this.wet*yL;
      if (ob[1]) {
        const v3R = xR - this.ic2R, v1R = a1*this.ic1R + a2*v3R, v2R = this.ic2R + a2*this.ic1R + a3*v3R;
        this.ic1R = 2*v1R - this.ic1R; this.ic2R = 2*v2R - this.ic2R;
        const yR = this.mode===0 ? v2R : this.mode===1 ? v1R : xR - this.kDamp*v1R - v2R;
        oR[i] = dry*xR + this.wet*yR;
      }
    }
    return true;
  }
}

class PitchShifter64Processor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.sr = sampleRate;
    let cap = 8192; while (cap < Math.ceil(0.15*this.sr) + 128) cap <<= 1;
    this.mask = cap - 1; this.bufL = new Float64Array(cap); this.bufR = new Float64Array(cap);
    this.wPos = 0; this.ph = 0; this.fbL = 0; this.fbR = 0;
    this.enabled = false; this.ratio = 1; this.winSmp = 1440; this.fb = 0; this.wet = 1;
    this.port.onmessage = (e) => {
      const m = e.data; if (!m || m.type !== 'params') return;
      this.enabled = Boolean(m.enabled);
      const st = modClamp(m.semitones ?? 0, -12, 12) + modClamp(m.cents ?? 0, -100, 100)*0.01;
      this.ratio = Math.pow(2, st/12);
      this.winSmp = modClamp(Math.round(modClamp(m.windowMs ?? 32, 15, 80)*0.001*this.sr), 256, this.mask - 16);
      this.fb = modClamp(m.feedback ?? 0, 0, 60)*0.01;
      this.wet = modClamp(m.mix ?? 100, 0, 100)*0.01;
    };
  }
  process(inputs, outputs) {
    const ib = inputs[0], ob = outputs[0];
    if (!ib || !ib[0] || !ob || !ob[0]) return true;
    const iL = ib[0], iR = ib[1] || iL, oL = ob[0], oR = ob[1] || ob[0], len = oL.length;
    if (!this.enabled) { oL.set(iL); if (ob[1]) oR.set(iR); return true; }
    const dry = 1 - this.wet, phInc = (1 - this.ratio)/this.winSmp;
    for (let i = 0; i < len; i++) {
      this.bufL[this.wPos] = Math.tanh(iL[i] + this.fbL*this.fb);
      this.bufR[this.wPos] = Math.tanh(iR[i] + this.fbR*this.fb);
      const p1 = this.ph, p2 = p1 + 0.5 >= 1 ? p1 - 0.5 : p1 + 0.5;
      const s1 = Math.sin(Math.PI*p1), w1 = s1*s1, w2 = 1 - w1;
      const d1 = p1*this.winSmp + 2, d2 = p2*this.winSmp + 2;
      const yL = modReadCubic(this.bufL, this.mask, this.wPos, d1)*w1 + modReadCubic(this.bufL, this.mask, this.wPos, d2)*w2;
      const yR = modReadCubic(this.bufR, this.mask, this.wPos, d1)*w1 + modReadCubic(this.bufR, this.mask, this.wPos, d2)*w2;
      this.fbL = yL; this.fbR = yR; this.wPos = (this.wPos + 1) & this.mask;
      this.ph += phInc; if (this.ph >= 1) this.ph -= 1; else if (this.ph < 0) this.ph += 1;
      oL[i] = dry*iL[i] + this.wet*yL; if (ob[1]) oR[i] = dry*iR[i] + this.wet*yR;
    }
    return true;
  }
}

class FreqShifter64Processor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.sr = sampleRate;
    this.aX1L=new Float64Array(4); this.aX2L=new Float64Array(4); this.aY1L=new Float64Array(4); this.aY2L=new Float64Array(4);
    this.bX1L=new Float64Array(4); this.bX2L=new Float64Array(4); this.bY1L=new Float64Array(4); this.bY2L=new Float64Array(4);
    this.aX1R=new Float64Array(4); this.aX2R=new Float64Array(4); this.aY1R=new Float64Array(4); this.aY2R=new Float64Array(4);
    this.bX1R=new Float64Array(4); this.bX2R=new Float64Array(4); this.bY1R=new Float64Array(4); this.bY2R=new Float64Array(4);
    this.prevAL=0; this.prevAR=0; this.oscPh=0; this.oscInc=0;
    this.enabled=false; this.sb=0; this.wet=1;
    this.port.onmessage = (e) => {
      const m = e.data; if (!m || m.type !== 'params') return;
      this.enabled = Boolean(m.enabled);
      const hz = modClamp(m.shiftHz ?? 10, -500, 500) + modClamp(m.fineHz ?? 0, -10, 10);
      this.oscInc = (2*Math.PI*hz)/this.sr;
      this.sb = modClamp(Math.round(m.sideband ?? 0), 0, 2);
      this.wet = modClamp(m.mix ?? 100, 0, 100)*0.01;
    };
  }
  process(inputs, outputs) {
    const ib = inputs[0], ob = outputs[0];
    if (!ib || !ib[0] || !ob || !ob[0]) return true;
    const iL = ib[0], iR = ib[1] || iL, oL = ob[0], oR = ob[1] || ob[0], len = oL.length;
    if (!this.enabled) { oL.set(iL); if (ob[1]) oR.set(iR); return true; }
    const dry = 1 - this.wet, twoPi = 2*Math.PI;
    for (let i = 0; i < len; i++) {
      let sAL = iL[i], sBL = iL[i], sAR = iR[i], sBR = iR[i];
      for (let k = 0; k < 4; k++) {
        const aa = MOD_HA[k], bb = MOD_HB[k];
        const yAL = aa*(this.aY2L[k] - sAL) + this.aX2L[k];
        this.aX2L[k]=this.aX1L[k]; this.aX1L[k]=sAL; this.aY2L[k]=this.aY1L[k]; this.aY1L[k]=yAL; sAL=yAL;
        const yAR = aa*(this.aY2R[k] - sAR) + this.aX2R[k];
        this.aX2R[k]=this.aX1R[k]; this.aX1R[k]=sAR; this.aY2R[k]=this.aY1R[k]; this.aY1R[k]=yAR; sAR=yAR;
        const yBL = bb*(this.bY2L[k] - sBL) + this.bX2L[k];
        this.bX2L[k]=this.bX1L[k]; this.bX1L[k]=sBL; this.bY2L[k]=this.bY1L[k]; this.bY1L[k]=yBL; sBL=yBL;
        const yBR = bb*(this.bY2R[k] - sBR) + this.bX2R[k];
        this.bX2R[k]=this.bX1R[k]; this.bX1R[k]=sBR; this.bY2R[k]=this.bY1R[k]; this.bY1R[k]=yBR; sBR=yBR;
      }
      const qSL = this.prevAL; this.prevAL = sAL;
      const qSR = this.prevAR; this.prevAR = sAR;
      const c = Math.cos(this.oscPh), s = Math.sin(this.oscPh);
      this.oscPh += this.oscInc; if (this.oscPh >= twoPi) this.oscPh -= twoPi; else if (this.oscPh < -twoPi) this.oscPh += twoPi;
      const yL = this.sb === 1 ? sBL*c + qSL*s : sBL*c - qSL*s;
      const yR = this.sb === 0 ? sBR*c - qSR*s : sBR*c + qSR*s;
      oL[i] = dry*iL[i] + this.wet*yL; if (ob[1]) oR[i] = dry*iR[i] + this.wet*yR;
    }
    return true;
  }
}

registerProcessor('acoustic-flanger64', Flanger64Processor);
registerProcessor('acoustic-phaser64', Phaser64Processor);
registerProcessor('acoustic-tremolo64', Tremolo64Processor);
registerProcessor('acoustic-autopan64', AutoPan64Processor);
registerProcessor('acoustic-autofilter64', AutoFilter64Processor);
registerProcessor('acoustic-pitch-shifter64', PitchShifter64Processor);
registerProcessor('acoustic-freq-shifter64', FreqShifter64Processor);
`;
}
