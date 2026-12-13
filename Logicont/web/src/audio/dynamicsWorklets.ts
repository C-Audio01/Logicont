import { clamp } from './biquadMath';
import { buildTruePeak4xPolyphaseCoeffs, computeKWeightingCoeffs } from './analyzerWorklets';

export interface MultibandBandParams {
  threshold: number; // -60..0 dB
  ratio: number; // 1..20
  attack: number; // ms
  release: number; // ms
  knee: number; // dB
  gain: number; // -12..18 dB makeup
  active?: boolean;
}

export interface Multiband5Params {
  enabled: boolean;
  xover: [number, number, number, number]; // f1 < f2 < f3 < f4
  bands: [
    MultibandBandParams,
    MultibandBandParams,
    MultibandBandParams,
    MultibandBandParams,
    MultibandBandParams,
  ];
  outputGainDb: number;
}

interface Biquad2State {
  b0: number; b1: number; b2: number; a1: number; a2: number;
  x1L: number; x2L: number; y1L: number; y2L: number;
  x1R: number; x2R: number; y1R: number; y2R: number;
}

function makeBiquad2(): Biquad2State {
  return {
    b0: 1, b1: 0, b2: 0, a1: 0, a2: 0,
    x1L: 0, x2L: 0, y1L: 0, y2L: 0,
    x1R: 0, x2R: 0, y1R: 0, y2R: 0,
  };
}

function setButterworth2Coeffs(st: Biquad2State, type: 'lp' | 'hp' | 'ap', fc: number, sr: number): void {
  const f = clamp(fc, 15, sr * 0.45);
  const w0 = (2.0 * Math.PI * f) / sr;
  const cosW = Math.cos(w0);
  const sinW = Math.sin(w0);
  // Q = 1 / sqrt(2) for Butterworth 2nd-order (cascaded x2 = exact LR4; AP2 matches LP4+HP4 phase)
  const alpha = sinW * 0.7071067811865475;
  const a0 = 1.0 + alpha;
  if (type === 'lp') {
    const omc = 1.0 - cosW;
    st.b0 = (0.5 * omc) / a0;
    st.b1 = omc / a0;
    st.b2 = (0.5 * omc) / a0;
    st.a1 = (-2.0 * cosW) / a0;
    st.a2 = (1.0 - alpha) / a0;
  } else if (type === 'hp') {
    const opc = 1.0 + cosW;
    st.b0 = (0.5 * opc) / a0;
    st.b1 = -opc / a0;
    st.b2 = (0.5 * opc) / a0;
    st.a1 = (-2.0 * cosW) / a0;
    st.a2 = (1.0 - alpha) / a0;
  } else {
    st.b0 = (1.0 - alpha) / a0;
    st.b1 = (-2.0 * cosW) / a0;
    st.b2 = 1.0; // (1 + alpha) / a0
    st.a1 = (-2.0 * cosW) / a0;
    st.a2 = (1.0 - alpha) / a0;
  }
}

function stepBiquadL(st: Biquad2State, x: number): number {
  const y = st.b0 * x + st.b1 * st.x1L + st.b2 * st.x2L - st.a1 * st.y1L - st.a2 * st.y2L;
  st.x2L = st.x1L; st.x1L = x; st.y2L = st.y1L; st.y1L = y;
  return y;
}

function stepBiquadR(st: Biquad2State, x: number): number {
  const y = st.b0 * x + st.b1 * st.x1R + st.b2 * st.x2R - st.a1 * st.y1R - st.a2 * st.y2R;
  st.x2R = st.x1R; st.x1R = x; st.y2R = st.y1R; st.y1R = y;
  return y;
}

function softKneeCompGainDb(levelDb: number, threshDb: number, ratio: number, kneeDb: number): number {
  if (ratio <= 1.001) return 0;
  const slope = 1.0 - 1.0 / ratio;
  const over = levelDb - threshDb;
  if (kneeDb <= 0.1) {
    return over > 0 ? -over * slope : 0;
  }
  const halfK = kneeDb * 0.5;
  if (over <= -halfK) return 0;
  if (over >= halfK) return -over * slope;
  const x = over + halfK;
  return -(slope * x * x) / (2.0 * kneeDb);
}

/**
 * 1. 64-bit 4x Polyphase Oversampled True Peak Brickwall Lookahead Limiter Core.
 * Uses 48-tap 4-phase Kaiser-windowed sinc FIR + O(1) monotonic deque sliding window max.
 */
export class TruePeakLimiterCore64 {
  private readonly sr: number;
  private readonly maxDelay: number;
  private readonly dL: Float64Array;
  private readonly dR: Float64Array;
  private readonly tpHistL = new Float64Array(12);
  private readonly tpHistR = new Float64Array(12);
  private readonly tpPhases: Float64Array[];
  private tpIdx = 0;

  // Monotonic deque for O(1) sliding window max over lookahead window
  private readonly dequeVal: Float64Array;
  private readonly dequeSeq: Float64Array;
  private dqHead = 0;
  private dqTail = 0;
  private dqMask: number;
  private sampleSeq = 0;

  private writePos = 0;
  private lookaheadSmp: number;
  private enabled = false;
  private driveLin = 1.0;
  private ceilingLin = Math.pow(10.0, -0.3 / 20.0);
  private relCoeff: number;
  private atkCoeff: number;
  private envGain = 1.0;
  public currentGrDb = 0;

  constructor(sampleRateHz: number) {
    this.sr = Math.max(8000, sampleRateHz || 48000);
    // Max 12 ms lookahead buffer (power of 2)
    let cap = 64;
    const needed = Math.ceil(0.012 * this.sr) + 16;
    while (cap < needed) cap <<= 1;
    this.maxDelay = cap;
    this.dqMask = cap - 1;
    this.dL = new Float64Array(cap);
    this.dR = new Float64Array(cap);
    this.dequeVal = new Float64Array(cap);
    this.dequeSeq = new Float64Array(cap);
    this.tpPhases = buildTruePeak4xPolyphaseCoeffs();
    this.lookaheadSmp = Math.max(16, Math.round(0.005 * this.sr));
    this.atkCoeff = Math.exp(-1.0 / Math.max(4, this.lookaheadSmp * 0.25));
    this.relCoeff = Math.exp(-1.0 / (0.08 * this.sr));
  }

  public setParams(
    enabled: boolean,
    ceilingDb: number,
    driveDb: number,
    releaseMs: number,
    lookaheadMs = 5.0
  ): void {
    this.enabled = enabled;
    this.ceilingLin = Math.pow(10.0, clamp(ceilingDb, -12, 0) / 20.0);
    this.driveLin = Math.pow(10.0, clamp(driveDb, 0, 12) / 20.0);
    this.relCoeff = Math.exp(-1.0 / (clamp(releaseMs / 1000, 0.01, 0.5) * this.sr));
    this.lookaheadSmp = clamp(Math.round((lookaheadMs / 1000) * this.sr), 16, this.maxDelay - 16);
    this.atkCoeff = Math.exp(-1.0 / Math.max(4, this.lookaheadSmp * 0.22));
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

    const mask = this.dqMask;
    const p0 = this.tpPhases[0];
    const p1 = this.tpPhases[1];
    const p2 = this.tpPhases[2];
    const p3 = this.tpPhases[3];
    // Polyphase FIR group delay is ~6 samples; align audio read by lookaheadSmp + 6
    const totalDelay = Math.min(this.maxDelay - 2, this.lookaheadSmp + 6);
    // Window width spans lookaheadSmp + 6 so every true peak reaches envGain before the delayed sample exits
    const winSpan = totalDelay;
    let maxGr = 0;

    for (let i = 0; i < len; i++) {
      const xl = inL[i] * this.driveLin;
      const xr = inR[i] * this.driveLin;

      // 1. 4x polyphase FIR True Peak measurement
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
        Math.abs(xl), Math.abs(xr),
        Math.abs(y0L), Math.abs(y1L), Math.abs(y2L), Math.abs(y3L),
        Math.abs(y0R), Math.abs(y1R), Math.abs(y2R), Math.abs(y3R)
      );

      // 2. Push into monotonic deque (descending order of tp)
      const seq = this.sampleSeq++;
      while (this.dqTail !== this.dqHead) {
        const prevIdx = (this.dqTail - 1) & mask;
        if (this.dequeVal[prevIdx] <= tp) {
          this.dqTail = prevIdx;
        } else {
          break;
        }
      }
      this.dequeVal[this.dqTail] = tp;
      this.dequeSeq[this.dqTail] = seq;
      this.dqTail = (this.dqTail + 1) & mask;

      // Expire samples older than winSpan
      const expireBefore = seq - winSpan;
      while (this.dqHead !== this.dqTail && this.dequeSeq[this.dqHead] <= expireBefore) {
        this.dqHead = (this.dqHead + 1) & mask;
      }
      const winMax = this.dqHead !== this.dqTail ? this.dequeVal[this.dqHead] : tp;

      // 3. Delay line write & read
      this.dL[this.writePos] = xl;
      this.dR[this.writePos] = xr;
      const readPos = (this.writePos - totalDelay) & mask;
      const dl = this.dL[readPos];
      const dr = this.dR[readPos];
      this.writePos = (this.writePos + 1) & mask;

      // 4. Smooth lookahead gain envelope with strict ceiling guarantee
      const targetGain = winMax > this.ceilingLin ? this.ceilingLin / winMax : 1.0;
      if (targetGain < this.envGain) {
        this.envGain = this.atkCoeff * this.envGain + (1.0 - this.atkCoeff) * targetGain;
      } else {
        this.envGain = this.relCoeff * this.envGain + (1.0 - this.relCoeff) * targetGain;
      }
      // Guarantee instantaneous gain is <= ceiling/winMax once lookahead completes
      const appliedGain = Math.min(this.envGain, targetGain);
      const yL = clamp(dl * appliedGain, -this.ceilingLin, this.ceilingLin);
      const yR = clamp(dr * appliedGain, -this.ceilingLin, this.ceilingLin);
      outL[i] = yL;
      outR[i] = yR;

      const gr = -20.0 * Math.log10(Math.max(1e-6, appliedGain));
      if (gr > maxGr) maxGr = gr;
    }
    this.currentGrDb = maxGr;
  }
}

/**
 * 2. 64-bit 5-Band Phase-Coherent LR4 Multiband Compressor Core.
 * Exact binary/serial LR4 split + AP2 phase compensation across all 5 bands
 * guarantees 0.000 dB flat magnitude sum from DC to Nyquist at unity settings.
 */
export class MultibandComp5Core64 {
  private readonly sr: number;
  private enabled = false;
  private xover: [number, number, number, number] = [120, 500, 2200, 8000];
  private outputGainLin = 1.0;

  // Crossover filters:
  // Level 1 (f2): LP4(f2) -> LowHalf, HP4(f2) -> HighHalf
  private readonly f2Lp1 = makeBiquad2(); private readonly f2Lp2 = makeBiquad2();
  private readonly f2Hp1 = makeBiquad2(); private readonly f2Hp2 = makeBiquad2();
  // Level 2A (f1 on LowHalf): LP4(f1) -> B1, HP4(f1) -> B2
  private readonly f1Lp1 = makeBiquad2(); private readonly f1Lp2 = makeBiquad2();
  private readonly f1Hp1 = makeBiquad2(); private readonly f1Hp2 = makeBiquad2();
  // Phase alignment AP2(f3) & AP2(f4) on B1 and B2
  private readonly b1Ap3 = makeBiquad2(); private readonly b1Ap4 = makeBiquad2();
  private readonly b2Ap3 = makeBiquad2(); private readonly b2Ap4 = makeBiquad2();
  // Level 2B (f3 on HighHalf): LP4(f3) -> B3, HP4(f3) -> TopHalf
  private readonly f3Lp1 = makeBiquad2(); private readonly f3Lp2 = makeBiquad2();
  private readonly f3Hp1 = makeBiquad2(); private readonly f3Hp2 = makeBiquad2();
  // Phase alignment AP2(f1) & AP2(f4) on B3
  private readonly b3Ap1 = makeBiquad2(); private readonly b3Ap4 = makeBiquad2();
  // Level 3 (f4 on TopHalf): LP4(f4) -> B4, HP4(f4) -> B5
  private readonly f4Lp1 = makeBiquad2(); private readonly f4Lp2 = makeBiquad2();
  private readonly f4Hp1 = makeBiquad2(); private readonly f4Hp2 = makeBiquad2();
  // Phase alignment AP2(f1) on B4 and B5
  private readonly b4Ap1 = makeBiquad2();
  private readonly b5Ap1 = makeBiquad2();

  // Per-band compressor parameters & envelope state
  private readonly bThresh = new Float64Array([-18, -18, -18, -18, -18]);
  private readonly bRatio = new Float64Array([2.5, 2.5, 2.5, 2.5, 2.5]);
  private readonly bKnee = new Float64Array([6, 6, 6, 6, 6]);
  private readonly bAtkCoeff = new Float64Array(5);
  private readonly bRelCoeff = new Float64Array(5);
  private readonly bGainLin = new Float64Array([1, 1, 1, 1, 1]);
  private readonly bActive = new Uint8Array([1, 1, 1, 1, 1]);
  private readonly bEnvDb = new Float64Array([-90, -90, -90, -90, -90]);

  public readonly bandGrDb = new Float64Array(5);
  public currentGrDb = 0;

  constructor(sampleRateHz: number) {
    this.sr = Math.max(8000, sampleRateHz || 48000);
    for (let b = 0; b < 5; b++) {
      this.bAtkCoeff[b] = Math.exp(-1.0 / (0.015 * this.sr));
      this.bRelCoeff[b] = Math.exp(-1.0 / (0.14 * this.sr));
    }
    this.updateCrossoverCoeffs();
  }

  private updateCrossoverCoeffs(): void {
    const nyq = this.sr * 0.44;
    const f1 = clamp(this.xover[0], 35, Math.min(400, nyq * 0.2));
    const f2 = clamp(Math.max(f1 * 1.4, this.xover[1]), 120, Math.min(2000, nyq * 0.4));
    const f3 = clamp(Math.max(f2 * 1.4, this.xover[2]), 500, Math.min(7000, nyq * 0.7));
    const f4 = clamp(Math.max(f3 * 1.35, this.xover[3]), 2000, nyq);

    setButterworth2Coeffs(this.f2Lp1, 'lp', f2, this.sr);
    setButterworth2Coeffs(this.f2Lp2, 'lp', f2, this.sr);
    setButterworth2Coeffs(this.f2Hp1, 'hp', f2, this.sr);
    setButterworth2Coeffs(this.f2Hp2, 'hp', f2, this.sr);

    setButterworth2Coeffs(this.f1Lp1, 'lp', f1, this.sr);
    setButterworth2Coeffs(this.f1Lp2, 'lp', f1, this.sr);
    setButterworth2Coeffs(this.f1Hp1, 'hp', f1, this.sr);
    setButterworth2Coeffs(this.f1Hp2, 'hp', f1, this.sr);

    setButterworth2Coeffs(this.b1Ap3, 'ap', f3, this.sr);
    setButterworth2Coeffs(this.b1Ap4, 'ap', f4, this.sr);
    setButterworth2Coeffs(this.b2Ap3, 'ap', f3, this.sr);
    setButterworth2Coeffs(this.b2Ap4, 'ap', f4, this.sr);

    setButterworth2Coeffs(this.f3Lp1, 'lp', f3, this.sr);
    setButterworth2Coeffs(this.f3Lp2, 'lp', f3, this.sr);
    setButterworth2Coeffs(this.f3Hp1, 'hp', f3, this.sr);
    setButterworth2Coeffs(this.f3Hp2, 'hp', f3, this.sr);

    setButterworth2Coeffs(this.b3Ap1, 'ap', f1, this.sr);
    setButterworth2Coeffs(this.b3Ap4, 'ap', f4, this.sr);

    setButterworth2Coeffs(this.f4Lp1, 'lp', f4, this.sr);
    setButterworth2Coeffs(this.f4Lp2, 'lp', f4, this.sr);
    setButterworth2Coeffs(this.f4Hp1, 'hp', f4, this.sr);
    setButterworth2Coeffs(this.f4Hp2, 'hp', f4, this.sr);

    setButterworth2Coeffs(this.b4Ap1, 'ap', f1, this.sr);
    setButterworth2Coeffs(this.b5Ap1, 'ap', f1, this.sr);
  }

  public setParams(p: Multiband5Params): void {
    this.enabled = p.enabled;
    const xChanged =
      Math.abs(p.xover[0] - this.xover[0]) > 0.5 ||
      Math.abs(p.xover[1] - this.xover[1]) > 0.5 ||
      Math.abs(p.xover[2] - this.xover[2]) > 0.5 ||
      Math.abs(p.xover[3] - this.xover[3]) > 0.5;
    if (xChanged) {
      this.xover = [p.xover[0], p.xover[1], p.xover[2], p.xover[3]];
      this.updateCrossoverCoeffs();
    }
    this.outputGainLin = Math.pow(10.0, clamp(p.outputGainDb, -12, 12) / 20.0);
    for (let b = 0; b < 5; b++) {
      const bp = p.bands[b];
      this.bThresh[b] = clamp(bp.threshold, -60, 0);
      this.bRatio[b] = clamp(bp.ratio, 1, 20);
      this.bKnee[b] = clamp(bp.knee, 0, 24);
      this.bAtkCoeff[b] = Math.exp(-1.0 / (clamp(bp.attack / 1000, 0.0005, 0.25) * this.sr));
      this.bRelCoeff[b] = Math.exp(-1.0 / (clamp(bp.release / 1000, 0.01, 1.2) * this.sr));
      this.bGainLin[b] = Math.pow(10.0, clamp(bp.gain, -12, 18) / 20.0);
      this.bActive[b] = bp.active === false ? 0 : 1;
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
      this.bandGrDb.fill(0);
      this.currentGrDb = 0;
      for (let i = 0; i < len; i++) {
        outL[i] = inL[i];
        outR[i] = inR[i];
      }
      return;
    }

    const maxGr = [0, 0, 0, 0, 0];
    const bandL = new Float64Array(5);
    const bandR = new Float64Array(5);

    for (let i = 0; i < len; i++) {
      const xl = inL[i];
      const xr = inR[i];

      // Split at f2
      const lowHalfL = stepBiquadL(this.f2Lp2, stepBiquadL(this.f2Lp1, xl));
      const lowHalfR = stepBiquadR(this.f2Lp2, stepBiquadR(this.f2Lp1, xr));
      const highHalfL = stepBiquadL(this.f2Hp2, stepBiquadL(this.f2Hp1, xl));
      const highHalfR = stepBiquadR(this.f2Hp2, stepBiquadR(this.f2Hp1, xr));

      // LowHalf -> B1, B2 (+ AP2(f3), AP2(f4))
      const b1RawL = stepBiquadL(this.f1Lp2, stepBiquadL(this.f1Lp1, lowHalfL));
      const b1RawR = stepBiquadR(this.f1Lp2, stepBiquadR(this.f1Lp1, lowHalfR));
      bandL[0] = stepBiquadL(this.b1Ap4, stepBiquadL(this.b1Ap3, b1RawL));
      bandR[0] = stepBiquadR(this.b1Ap4, stepBiquadR(this.b1Ap3, b1RawR));

      const b2RawL = stepBiquadL(this.f1Hp2, stepBiquadL(this.f1Hp1, lowHalfL));
      const b2RawR = stepBiquadR(this.f1Hp2, stepBiquadR(this.f1Hp1, lowHalfR));
      bandL[1] = stepBiquadL(this.b2Ap4, stepBiquadL(this.b2Ap3, b2RawL));
      bandR[1] = stepBiquadR(this.b2Ap4, stepBiquadR(this.b2Ap3, b2RawR));

      // HighHalf -> B3 (+ AP2(f1), AP2(f4)) and TopHalf
      const b3RawL = stepBiquadL(this.f3Lp2, stepBiquadL(this.f3Lp1, highHalfL));
      const b3RawR = stepBiquadR(this.f3Lp2, stepBiquadR(this.f3Lp1, highHalfR));
      bandL[2] = stepBiquadL(this.b3Ap4, stepBiquadL(this.b3Ap1, b3RawL));
      bandR[2] = stepBiquadR(this.b3Ap4, stepBiquadR(this.b3Ap1, b3RawR));

      const topHalfL = stepBiquadL(this.f3Hp2, stepBiquadL(this.f3Hp1, highHalfL));
      const topHalfR = stepBiquadR(this.f3Hp2, stepBiquadR(this.f3Hp1, highHalfR));

      // TopHalf -> B4 (+ AP2(f1)), B5 (+ AP2(f1))
      const b4RawL = stepBiquadL(this.f4Lp2, stepBiquadL(this.f4Lp1, topHalfL));
      const b4RawR = stepBiquadR(this.f4Lp2, stepBiquadR(this.f4Lp1, topHalfR));
      bandL[3] = stepBiquadL(this.b4Ap1, b4RawL);
      bandR[3] = stepBiquadR(this.b4Ap1, b4RawR);

      const b5RawL = stepBiquadL(this.f4Hp2, stepBiquadL(this.f4Hp1, topHalfL));
      const b5RawR = stepBiquadR(this.f4Hp2, stepBiquadR(this.f4Hp1, topHalfR));
      bandL[4] = stepBiquadL(this.b5Ap1, b5RawL);
      bandR[4] = stepBiquadR(this.b5Ap1, b5RawR);

      let sumL = 0;
      let sumR = 0;

      for (let b = 0; b < 5; b++) {
        if (!this.bActive[b]) {
          sumL += bandL[b];
          sumR += bandR[b];
          continue;
        }
        const det = Math.max(Math.abs(bandL[b]), Math.abs(bandR[b]));
        const detDb = det > 1e-6 ? 20.0 * Math.log10(det) : -120.0;
        const c = detDb > this.bEnvDb[b] ? this.bAtkCoeff[b] : this.bRelCoeff[b];
        const envDb = c * this.bEnvDb[b] + (1.0 - c) * detDb;
        this.bEnvDb[b] = envDb;

        const grDb = softKneeCompGainDb(envDb, this.bThresh[b], this.bRatio[b], this.bKnee[b]);
        const grPos = -grDb;
        if (grPos > maxGr[b]) maxGr[b] = grPos;

        const gLin = Math.pow(10.0, grDb / 20.0) * this.bGainLin[b];
        sumL += bandL[b] * gLin;
        sumR += bandR[b] * gLin;
      }

      outL[i] = sumL * this.outputGainLin;
      outR[i] = sumR * this.outputGainLin;
    }

    let overallGr = 0;
    for (let b = 0; b < 5; b++) {
      this.bandGrDb[b] = maxGr[b];
      if (maxGr[b] > overallGr) overallGr = maxGr[b];
    }
    this.currentGrDb = overallGr;
  }
}

/**
 * 3. 64-bit Stereo Feed-Forward Soft-Knee Compressor with Sidechain HPF & Parallel Mix.
 */
export class CompressorCore64 {
  private readonly sr: number;
  private enabled = false;
  private threshDb = -18;
  private ratio = 3.0;
  private kneeDb = 6.0;
  private atkCoeff: number;
  private relCoeff: number;
  private makeupLin = 1.0;
  private mix = 1.0;
  private scHpfHz = 20;
  private readonly scHpf = makeBiquad2();
  private envDb = -100;
  public currentGrDb = 0;

  constructor(sampleRateHz: number) {
    this.sr = Math.max(8000, sampleRateHz || 48000);
    this.atkCoeff = Math.exp(-1.0 / (0.01 * this.sr));
    this.relCoeff = Math.exp(-1.0 / (0.12 * this.sr));
    setButterworth2Coeffs(this.scHpf, 'hp', 20, this.sr);
  }

  public setParams(
    enabled: boolean,
    thresholdDb: number,
    ratio: number,
    kneeDb: number,
    attackMs: number,
    releaseMs: number,
    makeupDb: number,
    scHpfHz: number,
    mixPct: number
  ): void {
    this.enabled = enabled;
    this.threshDb = clamp(thresholdDb, -60, 0);
    this.ratio = clamp(ratio, 1, 20);
    this.kneeDb = clamp(kneeDb, 0, 24);
    this.atkCoeff = Math.exp(-1.0 / (clamp(attackMs / 1000, 0.0005, 0.25) * this.sr));
    this.relCoeff = Math.exp(-1.0 / (clamp(releaseMs / 1000, 0.01, 1.5) * this.sr));
    this.makeupLin = Math.pow(10.0, clamp(makeupDb, -12, 24) / 20.0);
    this.mix = clamp(mixPct / 100, 0, 1);
    const nextSc = clamp(scHpfHz, 20, 400);
    if (Math.abs(nextSc - this.scHpfHz) > 0.5) {
      this.scHpfHz = nextSc;
      setButterworth2Coeffs(this.scHpf, 'hp', nextSc, this.sr);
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
      this.currentGrDb = 0;
      for (let i = 0; i < len; i++) { outL[i] = inL[i]; outR[i] = inR[i]; }
      return;
    }
    const useSc = this.scHpfHz > 21;
    const dry = 1.0 - this.mix;
    let maxGr = 0;
    for (let i = 0; i < len; i++) {
      const xl = inL[i], xr = inR[i];
      const scL = useSc ? stepBiquadL(this.scHpf, xl) : xl;
      const scR = useSc ? stepBiquadR(this.scHpf, xr) : xr;
      const det = Math.max(Math.abs(scL), Math.abs(scR));
      const detDb = det > 1e-6 ? 20.0 * Math.log10(det) : -120.0;
      const c = detDb > this.envDb ? this.atkCoeff : this.relCoeff;
      this.envDb = c * this.envDb + (1.0 - c) * detDb;

      const grDb = softKneeCompGainDb(this.envDb, this.threshDb, this.ratio, this.kneeDb);
      if (-grDb > maxGr) maxGr = -grDb;
      const g = Math.pow(10.0, grDb / 20.0) * this.makeupLin;
      outL[i] = xl * (dry + g * this.mix);
      outR[i] = xr * (dry + g * this.mix);
    }
    this.currentGrDb = maxGr;
  }
}

/**
 * 4. 64-bit Downward Expander Core.
 */
export class ExpanderCore64 {
  private readonly sr: number;
  private enabled = false;
  private threshDb = -36;
  private ratio = 2.0;
  private kneeDb = 6.0;
  private rangeDb = 24.0;
  private atkCoeff: number;
  private relCoeff: number;
  private envDb = -100;
  public currentGrDb = 0;

  constructor(sampleRateHz: number) {
    this.sr = Math.max(8000, sampleRateHz || 48000);
    this.atkCoeff = Math.exp(-1.0 / (0.005 * this.sr));
    this.relCoeff = Math.exp(-1.0 / (0.12 * this.sr));
  }

  public setParams(
    enabled: boolean,
    thresholdDb: number,
    ratio: number,
    kneeDb: number,
    rangeDb: number,
    attackMs: number,
    releaseMs: number
  ): void {
    this.enabled = enabled;
    this.threshDb = clamp(thresholdDb, -70, -5);
    this.ratio = clamp(ratio, 1, 10);
    this.kneeDb = clamp(kneeDb, 0, 24);
    this.rangeDb = clamp(rangeDb, 0, 60);
    this.atkCoeff = Math.exp(-1.0 / (clamp(attackMs / 1000, 0.0005, 0.15) * this.sr));
    this.relCoeff = Math.exp(-1.0 / (clamp(releaseMs / 1000, 0.01, 1.5) * this.sr));
  }

  public processBlock(
    inL: Float32Array | Float64Array,
    inR: Float32Array | Float64Array,
    outL: Float32Array | Float64Array,
    outR: Float32Array | Float64Array
  ): void {
    const len = inL.length;
    if (!this.enabled) {
      this.currentGrDb = 0;
      for (let i = 0; i < len; i++) { outL[i] = inL[i]; outR[i] = inR[i]; }
      return;
    }
    const slope = this.ratio - 1.0;
    const halfK = this.kneeDb * 0.5;
    let maxGr = 0;
    for (let i = 0; i < len; i++) {
      const xl = inL[i], xr = inR[i];
      const det = Math.max(Math.abs(xl), Math.abs(xr));
      const detDb = det > 1e-6 ? 20.0 * Math.log10(det) : -120.0;
      const c = detDb > this.envDb ? this.atkCoeff : this.relCoeff;
      this.envDb = c * this.envDb + (1.0 - c) * detDb;

      const under = this.threshDb - this.envDb;
      let attenDb = 0;
      if (this.kneeDb <= 0.1) {
        attenDb = under > 0 ? under * slope : 0;
      } else if (under >= halfK) {
        attenDb = under * slope;
      } else if (under > -halfK) {
        const x = under + halfK;
        attenDb = (slope * x * x) / (2.0 * this.kneeDb);
      }
      attenDb = Math.min(this.rangeDb, Math.max(0, attenDb));
      if (attenDb > maxGr) maxGr = attenDb;
      const g = Math.pow(10.0, -attenDb / 20.0);
      outL[i] = xl * g;
      outR[i] = xr * g;
    }
    this.currentGrDb = maxGr;
  }
}

/**
 * 5. 64-bit Precision Hysteresis Noise Gate Core.
 */
export class NoiseGateCore64 {
  private readonly sr: number;
  private enabled = false;
  private openThreshDb = -42;
  private closeThreshDb = -48;
  private holdSmp = 0;
  private rangeLin = 0.001;
  private atkCoeff: number;
  private relCoeff: number;
  private envDb = -100;
  private isOpen = false;
  private holdCounter = 0;
  private gateGain = 1.0;
  public currentGrDb = 0;

  constructor(sampleRateHz: number) {
    this.sr = Math.max(8000, sampleRateHz || 48000);
    this.atkCoeff = Math.exp(-1.0 / (0.002 * this.sr));
    this.relCoeff = Math.exp(-1.0 / (0.12 * this.sr));
  }

  public setParams(
    enabled: boolean,
    thresholdDb: number,
    hysteresisDb: number,
    holdMs: number,
    attackMs: number,
    releaseMs: number,
    rangeDb: number
  ): void {
    this.enabled = enabled;
    this.openThreshDb = clamp(thresholdDb, -80, 0);
    this.closeThreshDb = this.openThreshDb - clamp(hysteresisDb, 0, 18);
    this.holdSmp = Math.round((clamp(holdMs, 0, 500) / 1000) * this.sr);
    this.atkCoeff = Math.exp(-1.0 / (clamp(attackMs / 1000, 0.0002, 0.1) * this.sr));
    this.relCoeff = Math.exp(-1.0 / (clamp(releaseMs / 1000, 0.005, 1.5) * this.sr));
    this.rangeLin = Math.pow(10.0, -clamp(rangeDb, 0, 80) / 20.0);
  }

  public processBlock(
    inL: Float32Array | Float64Array,
    inR: Float32Array | Float64Array,
    outL: Float32Array | Float64Array,
    outR: Float32Array | Float64Array
  ): void {
    const len = inL.length;
    if (!this.enabled) {
      this.gateGain = 1.0;
      this.currentGrDb = 0;
      for (let i = 0; i < len; i++) { outL[i] = inL[i]; outR[i] = inR[i]; }
      return;
    }
    const detFast = Math.exp(-1.0 / (0.001 * this.sr));
    const detSlow = Math.exp(-1.0 / (0.02 * this.sr));
    let maxGr = 0;
    for (let i = 0; i < len; i++) {
      const xl = inL[i], xr = inR[i];
      const det = Math.max(Math.abs(xl), Math.abs(xr));
      const detDb = det > 1e-6 ? 20.0 * Math.log10(det) : -120.0;
      const dc = detDb > this.envDb ? detFast : detSlow;
      this.envDb = dc * this.envDb + (1.0 - dc) * detDb;

      if (this.envDb >= this.openThreshDb) {
        this.isOpen = true;
        this.holdCounter = this.holdSmp;
      } else if (this.isOpen) {
        if (this.envDb < this.closeThreshDb) {
          if (this.holdCounter > 0) this.holdCounter--;
          else this.isOpen = false;
        } else {
          this.holdCounter = this.holdSmp;
        }
      }

      const target = this.isOpen ? 1.0 : this.rangeLin;
      const gc = target > this.gateGain ? this.atkCoeff : this.relCoeff;
      this.gateGain = gc * this.gateGain + (1.0 - gc) * target;
      outL[i] = xl * this.gateGain;
      outR[i] = xr * this.gateGain;

      const gr = -20.0 * Math.log10(Math.max(1e-6, this.gateGain));
      if (gr > maxGr) maxGr = gr;
    }
    this.currentGrDb = maxGr;
  }
}

/**
 * 6. 64-bit K-Weighted Loudness-Riding Auto Leveler Core.
 * Smoothly rides program level toward Target LUFS with noise-floor silence freeze gate.
 */
export class AutoLevelerCore64 {
  private readonly sr: number;
  private readonly kw;
  private enabled = false;
  private targetLufs = -16.0;
  private maxBoostDb = 9.0;
  private maxCutDb = 12.0;
  private gateLufs = -48.0;
  private rmsCoeff: number;
  private gainCoeff: number;

  private s1x1L = 0; private s1x2L = 0; private s1y1L = 0; private s1y2L = 0;
  private s1x1R = 0; private s1x2R = 0; private s1y1R = 0; private s1y2R = 0;
  private s2x1L = 0; private s2x2L = 0; private s2y1L = 0; private s2y2L = 0;
  private s2x1R = 0; private s2x2R = 0; private s2y1R = 0; private s2y2R = 0;

  private meanSq = 1e-6;
  private currentGainDb = 0.0;
  public currentGrDb = 0.0;
  public currentDeltaDb = 0.0;

  constructor(sampleRateHz: number) {
    this.sr = Math.max(8000, sampleRateHz || 48000);
    this.kw = computeKWeightingCoeffs(this.sr);
    this.rmsCoeff = Math.exp(-1.0 / (0.4 * this.sr));
    this.gainCoeff = Math.exp(-1.0 / (1.0 * this.sr));
  }

  public setParams(
    enabled: boolean,
    targetLufs: number,
    speedSec: number,
    maxBoostDb: number,
    maxCutDb: number,
    gateLufs: number
  ): void {
    this.enabled = enabled;
    this.targetLufs = clamp(targetLufs, -30, -6);
    const tau = clamp(speedSec, 0.2, 5.0);
    this.rmsCoeff = Math.exp(-1.0 / (Math.max(0.15, tau * 0.4) * this.sr));
    this.gainCoeff = Math.exp(-1.0 / (tau * this.sr));
    this.maxBoostDb = clamp(maxBoostDb, 0, 18);
    this.maxCutDb = clamp(maxCutDb, 0, 18);
    this.gateLufs = clamp(gateLufs, -65, -20);
  }

  public processBlock(
    inL: Float32Array | Float64Array,
    inR: Float32Array | Float64Array,
    outL: Float32Array | Float64Array,
    outR: Float32Array | Float64Array
  ): void {
    const len = inL.length;
    if (!this.enabled) {
      this.currentGainDb = 0;
      this.currentGrDb = 0;
      this.currentDeltaDb = 0;
      for (let i = 0; i < len; i++) { outL[i] = inL[i]; outR[i] = inR[i]; }
      return;
    }
    const c = this.kw;
    const rc = this.rmsCoeff;
    const invRc = 1.0 - rc;
    const gc = this.gainCoeff;
    const invGc = 1.0 - gc;

    for (let i = 0; i < len; i++) {
      const xl = inL[i], xr = inR[i];
      const s1L = c.s1b0 * xl + c.s1b1 * this.s1x1L + c.s1b2 * this.s1x2L - c.s1a1 * this.s1y1L - c.s1a2 * this.s1y2L;
      this.s1x2L = this.s1x1L; this.s1x1L = xl; this.s1y2L = this.s1y1L; this.s1y1L = s1L;
      const s1R = c.s1b0 * xr + c.s1b1 * this.s1x1R + c.s1b2 * this.s1x2R - c.s1a1 * this.s1y1R - c.s1a2 * this.s1y2R;
      this.s1x2R = this.s1x1R; this.s1x1R = xr; this.s1y2R = this.s1y1R; this.s1y1R = s1R;

      const kL = s1L - 2.0 * this.s2x1L + this.s2x2L - c.s2a1 * this.s2y1L - c.s2a2 * this.s2y2L;
      this.s2x2L = this.s2x1L; this.s2x1L = s1L; this.s2y2L = this.s2y1L; this.s2y1L = kL;
      const kR = s1R - 2.0 * this.s2x1R + this.s2x2R - c.s2a1 * this.s2y1R - c.s2a2 * this.s2y2R;
      this.s2x2R = this.s2x1R; this.s2x1R = s1R; this.s2y2R = this.s2y1R; this.s2y1R = kR;

      this.meanSq = rc * this.meanSq + invRc * (kL * kL + kR * kR);
      const curLufs = this.meanSq > 1e-10 ? -0.691 + 10.0 * Math.log10(this.meanSq) : -90.0;

      // Freeze gain during silence below gate threshold so noise floor isn't boosted
      if (curLufs > this.gateLufs) {
        const desired = clamp(this.targetLufs - curLufs, -this.maxCutDb, this.maxBoostDb);
        this.currentGainDb = gc * this.currentGainDb + invGc * desired;
      }

      const g = Math.pow(10.0, this.currentGainDb / 20.0);
      outL[i] = xl * g;
      outR[i] = xr * g;
    }

    this.currentDeltaDb = this.currentGainDb;
    this.currentGrDb = Math.max(0, -this.currentGainDb);
  }
}

/**
 * Generates self-contained AudioWorklet code registering 6 precision Dynamics processors:
 * - `acoustic-truepeak-limiter64`
 * - `acoustic-multiband-comp5-64`
 * - `acoustic-compressor64`
 * - `acoustic-expander64`
 * - `acoustic-gate64`
 * - `acoustic-auto-leveler64`
 */
export function buildDynamicsWorkletCode(): string {
  const phases = buildTruePeak4xPolyphaseCoeffs().map((arr) => Array.from(arr));
  const phasesJson = JSON.stringify(phases);

  return `
const DYN_TP_PHASES = ${phasesJson};

function clampD(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function makeBq() {
  return { b0: 1, b1: 0, b2: 0, a1: 0, a2: 0, x1L: 0, x2L: 0, y1L: 0, y2L: 0, x1R: 0, x2R: 0, y1R: 0, y2R: 0 };
}

function setBw2(st, type, fc, sr) {
  const f = clampD(fc, 15, sr * 0.45);
  const w0 = (2.0 * Math.PI * f) / sr;
  const cosW = Math.cos(w0);
  const alpha = Math.sin(w0) * 0.7071067811865475;
  const a0 = 1.0 + alpha;
  if (type === 'lp') {
    const omc = 1.0 - cosW;
    st.b0 = (0.5 * omc) / a0; st.b1 = omc / a0; st.b2 = (0.5 * omc) / a0;
    st.a1 = (-2.0 * cosW) / a0; st.a2 = (1.0 - alpha) / a0;
  } else if (type === 'hp') {
    const opc = 1.0 + cosW;
    st.b0 = (0.5 * opc) / a0; st.b1 = -opc / a0; st.b2 = (0.5 * opc) / a0;
    st.a1 = (-2.0 * cosW) / a0; st.a2 = (1.0 - alpha) / a0;
  } else {
    st.b0 = (1.0 - alpha) / a0; st.b1 = (-2.0 * cosW) / a0; st.b2 = 1.0;
    st.a1 = (-2.0 * cosW) / a0; st.a2 = (1.0 - alpha) / a0;
  }
}

function bqL(st, x) {
  const y = st.b0 * x + st.b1 * st.x1L + st.b2 * st.x2L - st.a1 * st.y1L - st.a2 * st.y2L;
  st.x2L = st.x1L; st.x1L = x; st.y2L = st.y1L; st.y1L = y;
  return y;
}

function bqR(st, x) {
  const y = st.b0 * x + st.b1 * st.x1R + st.b2 * st.x2R - st.a1 * st.y1R - st.a2 * st.y2R;
  st.x2R = st.x1R; st.x1R = x; st.y2R = st.y1R; st.y1R = y;
  return y;
}

function compCurveDb(lvlDb, thrDb, ratio, kneeDb) {
  if (ratio <= 1.001) return 0;
  const slope = 1.0 - 1.0 / ratio;
  const over = lvlDb - thrDb;
  if (kneeDb <= 0.1) return over > 0 ? -over * slope : 0;
  const hk = kneeDb * 0.5;
  if (over <= -hk) return 0;
  if (over >= hk) return -over * slope;
  const x = over + hk;
  return -(slope * x * x) / (2.0 * kneeDb);
}

class TruePeakLimiter64Processor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.sr = Math.max(8000, sampleRate || 48000);
    let cap = 64;
    const needed = Math.ceil(0.012 * this.sr) + 16;
    while (cap < needed) cap <<= 1;
    this.maxDelay = cap;
    this.mask = cap - 1;
    this.dL = new Float64Array(cap);
    this.dR = new Float64Array(cap);
    this.dqVal = new Float64Array(cap);
    this.dqSeq = new Float64Array(cap);
    this.dqHead = 0; this.dqTail = 0; this.seq = 0;
    this.tpHistL = new Float64Array(12);
    this.tpHistR = new Float64Array(12);
    this.tpIdx = 0;
    this.wPos = 0;
    this.enabled = false;
    this.driveLin = 1.0;
    this.ceilLin = Math.pow(10.0, -0.3 / 20.0);
    this.lookaheadSmp = Math.max(16, Math.round(0.005 * this.sr));
    this.atkCoeff = Math.exp(-1.0 / Math.max(4, this.lookaheadSmp * 0.22));
    this.relCoeff = Math.exp(-1.0 / (0.08 * this.sr));
    this.envGain = 1.0;
    this.meterCtr = 0;

    this.port.onmessage = (ev) => {
      const d = ev.data;
      if (!d || d.type !== 'params') return;
      this.enabled = Boolean(d.enabled);
      this.ceilLin = Math.pow(10.0, clampD(d.ceilingDb ?? -0.3, -12, 0) / 20.0);
      this.driveLin = Math.pow(10.0, clampD(d.driveDb ?? 0, 0, 12) / 20.0);
      this.relCoeff = Math.exp(-1.0 / (clampD((d.releaseMs ?? 80) / 1000, 0.01, 0.5) * this.sr));
      this.lookaheadSmp = clampD(Math.round(((d.lookaheadMs ?? 5) / 1000) * this.sr), 16, this.maxDelay - 16);
      this.atkCoeff = Math.exp(-1.0 / Math.max(4, this.lookaheadSmp * 0.22));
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
      this.envGain = 1.0;
      outL.set(inL); if (outBus[1]) outR.set(inR);
      if ((this.meterCtr++ & 3) === 0) this.port.postMessage({ type: 'gr', value: 0 });
      return true;
    }

    const mask = this.mask;
    const p0 = DYN_TP_PHASES[0], p1 = DYN_TP_PHASES[1], p2 = DYN_TP_PHASES[2], p3 = DYN_TP_PHASES[3];
    const totalDelay = Math.min(this.maxDelay - 2, this.lookaheadSmp + 6);
    let maxGr = 0;

    for (let i = 0; i < len; i++) {
      const xl = inL[i] * this.driveLin, xr = inR[i] * this.driveLin;
      this.tpHistL[this.tpIdx] = xl; this.tpHistR[this.tpIdx] = xr;
      let y0L = 0, y1L = 0, y2L = 0, y3L = 0, y0R = 0, y1R = 0, y2R = 0, y3R = 0;
      for (let k = 0; k < 12; k++) {
        const idx = (this.tpIdx - k + 12) % 12;
        const hL = this.tpHistL[idx], hR = this.tpHistR[idx];
        y0L += hL * p0[k]; y1L += hL * p1[k]; y2L += hL * p2[k]; y3L += hL * p3[k];
        y0R += hR * p0[k]; y1R += hR * p1[k]; y2R += hR * p2[k]; y3R += hR * p3[k];
      }
      this.tpIdx = (this.tpIdx + 1) % 12;
      const tp = Math.max(
        Math.abs(xl), Math.abs(xr),
        Math.abs(y0L), Math.abs(y1L), Math.abs(y2L), Math.abs(y3L),
        Math.abs(y0R), Math.abs(y1R), Math.abs(y2R), Math.abs(y3R)
      );

      const seq = this.seq++;
      while (this.dqTail !== this.dqHead) {
        const prev = (this.dqTail - 1) & mask;
        if (this.dqVal[prev] <= tp) this.dqTail = prev;
        else break;
      }
      this.dqVal[this.dqTail] = tp;
      this.dqSeq[this.dqTail] = seq;
      this.dqTail = (this.dqTail + 1) & mask;

      const exp = seq - totalDelay;
      while (this.dqHead !== this.dqTail && this.dqSeq[this.dqHead] <= exp) {
        this.dqHead = (this.dqHead + 1) & mask;
      }
      const winMax = this.dqHead !== this.dqTail ? this.dqVal[this.dqHead] : tp;

      this.dL[this.wPos] = xl; this.dR[this.wPos] = xr;
      const rPos = (this.wPos - totalDelay) & mask;
      const dl = this.dL[rPos], dr = this.dR[rPos];
      this.wPos = (this.wPos + 1) & mask;

      const tgt = winMax > this.ceilLin ? this.ceilLin / winMax : 1.0;
      const c = tgt < this.envGain ? this.atkCoeff : this.relCoeff;
      this.envGain = c * this.envGain + (1.0 - c) * tgt;
      const g = Math.min(this.envGain, tgt);
      outL[i] = clampD(dl * g, -this.ceilLin, this.ceilLin);
      if (outBus[1]) outR[i] = clampD(dr * g, -this.ceilLin, this.ceilLin);
      const gr = -20.0 * Math.log10(Math.max(1e-6, g));
      if (gr > maxGr) maxGr = gr;
    }
    if ((this.meterCtr++ & 3) === 0) this.port.postMessage({ type: 'gr', value: maxGr });
    return true;
  }
}

class MultibandComp5Processor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.sr = Math.max(8000, sampleRate || 48000);
    this.enabled = false;
    this.xover = [120, 500, 2200, 8000];
    this.outGainLin = 1.0;

    this.f2Lp1 = makeBq(); this.f2Lp2 = makeBq(); this.f2Hp1 = makeBq(); this.f2Hp2 = makeBq();
    this.f1Lp1 = makeBq(); this.f1Lp2 = makeBq(); this.f1Hp1 = makeBq(); this.f1Hp2 = makeBq();
    this.b1Ap3 = makeBq(); this.b1Ap4 = makeBq(); this.b2Ap3 = makeBq(); this.b2Ap4 = makeBq();
    this.f3Lp1 = makeBq(); this.f3Lp2 = makeBq(); this.f3Hp1 = makeBq(); this.f3Hp2 = makeBq();
    this.b3Ap1 = makeBq(); this.b3Ap4 = makeBq();
    this.f4Lp1 = makeBq(); this.f4Lp2 = makeBq(); this.f4Hp1 = makeBq(); this.f4Hp2 = makeBq();
    this.b4Ap1 = makeBq(); this.b5Ap1 = makeBq();

    this.bThresh = new Float64Array([-18, -18, -18, -18, -18]);
    this.bRatio = new Float64Array([2.5, 2.5, 2.5, 2.5, 2.5]);
    this.bKnee = new Float64Array([6, 6, 6, 6, 6]);
    this.bAtk = new Float64Array(5);
    this.bRel = new Float64Array(5);
    this.bGain = new Float64Array([1, 1, 1, 1, 1]);
    this.bActive = new Uint8Array([1, 1, 1, 1, 1]);
    this.bEnv = new Float64Array([-90, -90, -90, -90, -90]);
    this.bandL = new Float64Array(5);
    this.bandR = new Float64Array(5);
    this.meterCtr = 0;

    for (let b = 0; b < 5; b++) {
      this.bAtk[b] = Math.exp(-1.0 / (0.015 * this.sr));
      this.bRel[b] = Math.exp(-1.0 / (0.14 * this.sr));
    }
    this.updateXover();

    this.port.onmessage = (ev) => {
      const d = ev.data;
      if (!d || d.type !== 'params') return;
      this.enabled = Boolean(d.enabled);
      this.outGainLin = Math.pow(10.0, clampD(d.outputGainDb ?? 0, -12, 12) / 20.0);
      if (Array.isArray(d.xover) && d.xover.length === 4) {
        const ch = Math.abs(d.xover[0] - this.xover[0]) > 0.5 ||
          Math.abs(d.xover[1] - this.xover[1]) > 0.5 ||
          Math.abs(d.xover[2] - this.xover[2]) > 0.5 ||
          Math.abs(d.xover[3] - this.xover[3]) > 0.5;
        if (ch) {
          this.xover = [d.xover[0], d.xover[1], d.xover[2], d.xover[3]];
          this.updateXover();
        }
      }
      if (Array.isArray(d.bands)) {
        for (let b = 0; b < 5; b++) {
          const bp = d.bands[b];
          if (!bp) continue;
          this.bThresh[b] = clampD(bp.threshold ?? -18, -60, 0);
          this.bRatio[b] = clampD(bp.ratio ?? 2.5, 1, 20);
          this.bKnee[b] = clampD(bp.knee ?? 6, 0, 24);
          this.bAtk[b] = Math.exp(-1.0 / (clampD((bp.attack ?? 15) / 1000, 0.0005, 0.25) * this.sr));
          this.bRel[b] = Math.exp(-1.0 / (clampD((bp.release ?? 140) / 1000, 0.01, 1.2) * this.sr));
          this.bGain[b] = Math.pow(10.0, clampD(bp.gain ?? 0, -12, 18) / 20.0);
          this.bActive[b] = bp.active === false ? 0 : 1;
        }
      }
    };
  }

  updateXover() {
    const nyq = this.sr * 0.44;
    const f1 = clampD(this.xover[0], 35, Math.min(400, nyq * 0.2));
    const f2 = clampD(Math.max(f1 * 1.4, this.xover[1]), 120, Math.min(2000, nyq * 0.4));
    const f3 = clampD(Math.max(f2 * 1.4, this.xover[2]), 500, Math.min(7000, nyq * 0.7));
    const f4 = clampD(Math.max(f3 * 1.35, this.xover[3]), 2000, nyq);

    setBw2(this.f2Lp1, 'lp', f2, this.sr); setBw2(this.f2Lp2, 'lp', f2, this.sr);
    setBw2(this.f2Hp1, 'hp', f2, this.sr); setBw2(this.f2Hp2, 'hp', f2, this.sr);
    setBw2(this.f1Lp1, 'lp', f1, this.sr); setBw2(this.f1Lp2, 'lp', f1, this.sr);
    setBw2(this.f1Hp1, 'hp', f1, this.sr); setBw2(this.f1Hp2, 'hp', f1, this.sr);
    setBw2(this.b1Ap3, 'ap', f3, this.sr); setBw2(this.b1Ap4, 'ap', f4, this.sr);
    setBw2(this.b2Ap3, 'ap', f3, this.sr); setBw2(this.b2Ap4, 'ap', f4, this.sr);
    setBw2(this.f3Lp1, 'lp', f3, this.sr); setBw2(this.f3Lp2, 'lp', f3, this.sr);
    setBw2(this.f3Hp1, 'hp', f3, this.sr); setBw2(this.f3Hp2, 'hp', f3, this.sr);
    setBw2(this.b3Ap1, 'ap', f1, this.sr); setBw2(this.b3Ap4, 'ap', f4, this.sr);
    setBw2(this.f4Lp1, 'lp', f4, this.sr); setBw2(this.f4Lp2, 'lp', f4, this.sr);
    setBw2(this.f4Hp1, 'hp', f4, this.sr); setBw2(this.f4Hp2, 'hp', f4, this.sr);
    setBw2(this.b4Ap1, 'ap', f1, this.sr); setBw2(this.b5Ap1, 'ap', f1, this.sr);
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
      if ((this.meterCtr++ & 3) === 0) this.port.postMessage({ type: 'mb_gr', value: 0, bands: [0, 0, 0, 0, 0] });
      return true;
    }

    const maxGr = [0, 0, 0, 0, 0];
    const bL = this.bandL, bR = this.bandR;
    for (let i = 0; i < len; i++) {
      const xl = inL[i], xr = inR[i];
      const lowL = bqL(this.f2Lp2, bqL(this.f2Lp1, xl));
      const lowR = bqR(this.f2Lp2, bqR(this.f2Lp1, xr));
      const hiL = bqL(this.f2Hp2, bqL(this.f2Hp1, xl));
      const hiR = bqR(this.f2Hp2, bqR(this.f2Hp1, xr));

      bL[0] = bqL(this.b1Ap4, bqL(this.b1Ap3, bqL(this.f1Lp2, bqL(this.f1Lp1, lowL))));
      bR[0] = bqR(this.b1Ap4, bqR(this.b1Ap3, bqR(this.f1Lp2, bqR(this.f1Lp1, lowR))));
      bL[1] = bqL(this.b2Ap4, bqL(this.b2Ap3, bqL(this.f1Hp2, bqL(this.f1Hp1, lowL))));
      bR[1] = bqR(this.b2Ap4, bqR(this.b2Ap3, bqR(this.f1Hp2, bqR(this.f1Hp1, lowR))));

      bL[2] = bqL(this.b3Ap4, bqL(this.b3Ap1, bqL(this.f3Lp2, bqL(this.f3Lp1, hiL))));
      bR[2] = bqR(this.b3Ap4, bqR(this.b3Ap1, bqR(this.f3Lp2, bqR(this.f3Lp1, hiR))));
      const topL = bqL(this.f3Hp2, bqL(this.f3Hp1, hiL));
      const topR = bqR(this.f3Hp2, bqR(this.f3Hp1, hiR));

      bL[3] = bqL(this.b4Ap1, bqL(this.f4Lp2, bqL(this.f4Lp1, topL)));
      bR[3] = bqR(this.b4Ap1, bqR(this.f4Lp2, bqR(this.f4Lp1, topR)));
      bL[4] = bqL(this.b5Ap1, bqL(this.f4Hp2, bqL(this.f4Hp1, topL)));
      bR[4] = bqR(this.b5Ap1, bqR(this.f4Hp2, bqR(this.f4Hp1, topR)));

      let sL = 0, sR = 0;
      for (let b = 0; b < 5; b++) {
        if (!this.bActive[b]) { sL += bL[b]; sR += bR[b]; continue; }
        const det = Math.max(Math.abs(bL[b]), Math.abs(bR[b]));
        const detDb = det > 1e-6 ? 20.0 * Math.log10(det) : -120.0;
        const c = detDb > this.bEnv[b] ? this.bAtk[b] : this.bRel[b];
        this.bEnv[b] = c * this.bEnv[b] + (1.0 - c) * detDb;
        const grDb = compCurveDb(this.bEnv[b], this.bThresh[b], this.bRatio[b], this.bKnee[b]);
        if (-grDb > maxGr[b]) maxGr[b] = -grDb;
        const gLin = Math.pow(10.0, grDb / 20.0) * this.bGain[b];
        sL += bL[b] * gLin; sR += bR[b] * gLin;
      }
      outL[i] = sL * this.outGainLin;
      if (outBus[1]) outR[i] = sR * this.outGainLin;
    }
    if ((this.meterCtr++ & 3) === 0) {
      const overall = Math.max(maxGr[0], maxGr[1], maxGr[2], maxGr[3], maxGr[4]);
      this.port.postMessage({ type: 'mb_gr', value: overall, bands: maxGr });
    }
    return true;
  }
}

class Compressor64Processor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.sr = Math.max(8000, sampleRate || 48000);
    this.enabled = false;
    this.threshDb = -18; this.ratio = 3.0; this.kneeDb = 6.0;
    this.atk = Math.exp(-1.0 / (0.01 * this.sr));
    this.rel = Math.exp(-1.0 / (0.12 * this.sr));
    this.makeupLin = 1.0; this.mix = 1.0; this.scHpfHz = 20;
    this.scHpf = makeBq(); setBw2(this.scHpf, 'hp', 20, this.sr);
    this.envDb = -100; this.meterCtr = 0;

    this.port.onmessage = (ev) => {
      const d = ev.data;
      if (!d || d.type !== 'params') return;
      this.enabled = Boolean(d.enabled);
      this.threshDb = clampD(d.thresholdDb ?? -18, -60, 0);
      this.ratio = clampD(d.ratio ?? 3.0, 1, 20);
      this.kneeDb = clampD(d.kneeDb ?? 6.0, 0, 24);
      this.atk = Math.exp(-1.0 / (clampD((d.attackMs ?? 10) / 1000, 0.0005, 0.25) * this.sr));
      this.rel = Math.exp(-1.0 / (clampD((d.releaseMs ?? 120) / 1000, 0.01, 1.5) * this.sr));
      this.makeupLin = Math.pow(10.0, clampD(d.makeupDb ?? 0, -12, 24) / 20.0);
      this.mix = clampD((d.mixPct ?? 100) / 100, 0, 1);
      const nextSc = clampD(d.scHpfHz ?? 20, 20, 400);
      if (Math.abs(nextSc - this.scHpfHz) > 0.5) {
        this.scHpfHz = nextSc;
        setBw2(this.scHpf, 'hp', nextSc, this.sr);
      }
    };
  }
  process(inputs, outputs) {
    const inBus = inputs[0], outBus = outputs[0];
    if (!outBus || outBus.length === 0) return true;
    const outL = outBus[0], outR = outBus[1] || outL;
    const len = outL.length;
    const inL = inBus && inBus[0] ? inBus[0] : null;
    const inR = inBus && inBus[1] ? inBus[1] : inL;
    if (!inL || !inR) { outL.fill(0); if (outBus[1]) outR.fill(0); return true; }
    if (!this.enabled) {
      outL.set(inL); if (outBus[1]) outR.set(inR);
      if ((this.meterCtr++ & 3) === 0) this.port.postMessage({ type: 'gr', value: 0 });
      return true;
    }
    const useSc = this.scHpfHz > 21, dry = 1.0 - this.mix;
    let maxGr = 0;
    for (let i = 0; i < len; i++) {
      const xl = inL[i], xr = inR[i];
      const scL = useSc ? bqL(this.scHpf, xl) : xl;
      const scR = useSc ? bqR(this.scHpf, xr) : xr;
      const det = Math.max(Math.abs(scL), Math.abs(scR));
      const detDb = det > 1e-6 ? 20.0 * Math.log10(det) : -120.0;
      const c = detDb > this.envDb ? this.atk : this.rel;
      this.envDb = c * this.envDb + (1.0 - c) * detDb;
      const grDb = compCurveDb(this.envDb, this.threshDb, this.ratio, this.kneeDb);
      if (-grDb > maxGr) maxGr = -grDb;
      const g = Math.pow(10.0, grDb / 20.0) * this.makeupLin;
      const sc = dry + g * this.mix;
      outL[i] = xl * sc;
      if (outBus[1]) outR[i] = xr * sc;
    }
    if ((this.meterCtr++ & 3) === 0) this.port.postMessage({ type: 'gr', value: maxGr });
    return true;
  }
}

class Expander64Processor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.sr = Math.max(8000, sampleRate || 48000);
    this.enabled = false;
    this.threshDb = -36; this.ratio = 2.0; this.kneeDb = 6.0; this.rangeDb = 24.0;
    this.atk = Math.exp(-1.0 / (0.005 * this.sr));
    this.rel = Math.exp(-1.0 / (0.12 * this.sr));
    this.envDb = -100; this.meterCtr = 0;

    this.port.onmessage = (ev) => {
      const d = ev.data;
      if (!d || d.type !== 'params') return;
      this.enabled = Boolean(d.enabled);
      this.threshDb = clampD(d.thresholdDb ?? -36, -70, -5);
      this.ratio = clampD(d.ratio ?? 2.0, 1, 10);
      this.kneeDb = clampD(d.kneeDb ?? 6.0, 0, 24);
      this.rangeDb = clampD(d.rangeDb ?? 24.0, 0, 60);
      this.atk = Math.exp(-1.0 / (clampD((d.attackMs ?? 5) / 1000, 0.0005, 0.15) * this.sr));
      this.rel = Math.exp(-1.0 / (clampD((d.releaseMs ?? 120) / 1000, 0.01, 1.5) * this.sr));
    };
  }
  process(inputs, outputs) {
    const inBus = inputs[0], outBus = outputs[0];
    if (!outBus || outBus.length === 0) return true;
    const outL = outBus[0], outR = outBus[1] || outL;
    const len = outL.length;
    const inL = inBus && inBus[0] ? inBus[0] : null;
    const inR = inBus && inBus[1] ? inBus[1] : inL;
    if (!inL || !inR) { outL.fill(0); if (outBus[1]) outR.fill(0); return true; }
    if (!this.enabled) {
      outL.set(inL); if (outBus[1]) outR.set(inR);
      if ((this.meterCtr++ & 3) === 0) this.port.postMessage({ type: 'gr', value: 0 });
      return true;
    }
    const slope = this.ratio - 1.0, hk = this.kneeDb * 0.5;
    let maxGr = 0;
    for (let i = 0; i < len; i++) {
      const xl = inL[i], xr = inR[i];
      const det = Math.max(Math.abs(xl), Math.abs(xr));
      const detDb = det > 1e-6 ? 20.0 * Math.log10(det) : -120.0;
      const c = detDb > this.envDb ? this.atk : this.rel;
      this.envDb = c * this.envDb + (1.0 - c) * detDb;
      const under = this.threshDb - this.envDb;
      let atten = 0;
      if (this.kneeDb <= 0.1) atten = under > 0 ? under * slope : 0;
      else if (under >= hk) atten = under * slope;
      else if (under > -hk) { const x = under + hk; atten = (slope * x * x) / (2.0 * this.kneeDb); }
      atten = Math.min(this.rangeDb, Math.max(0, atten));
      if (atten > maxGr) maxGr = atten;
      const g = Math.pow(10.0, -atten / 20.0);
      outL[i] = xl * g;
      if (outBus[1]) outR[i] = xr * g;
    }
    if ((this.meterCtr++ & 3) === 0) this.port.postMessage({ type: 'gr', value: maxGr });
    return true;
  }
}

class NoiseGate64Processor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.sr = Math.max(8000, sampleRate || 48000);
    this.enabled = false;
    this.openDb = -42; this.closeDb = -48; this.holdSmp = Math.round(0.05 * this.sr);
    this.rangeLin = Math.pow(10.0, -40 / 20.0);
    this.atk = Math.exp(-1.0 / (0.002 * this.sr));
    this.rel = Math.exp(-1.0 / (0.12 * this.sr));
    this.detFast = Math.exp(-1.0 / (0.001 * this.sr));
    this.detSlow = Math.exp(-1.0 / (0.02 * this.sr));
    this.envDb = -100; this.isOpen = false; this.holdCtr = 0; this.gateGain = 1.0;
    this.meterCtr = 0;

    this.port.onmessage = (ev) => {
      const d = ev.data;
      if (!d || d.type !== 'params') return;
      this.enabled = Boolean(d.enabled);
      this.openDb = clampD(d.thresholdDb ?? -42, -80, 0);
      this.closeDb = this.openDb - clampD(d.hysteresisDb ?? 6, 0, 18);
      this.holdSmp = Math.round((clampD(d.holdMs ?? 50, 0, 500) / 1000) * this.sr);
      this.atk = Math.exp(-1.0 / (clampD((d.attackMs ?? 2) / 1000, 0.0002, 0.1) * this.sr));
      this.rel = Math.exp(-1.0 / (clampD((d.releaseMs ?? 120) / 1000, 0.005, 1.5) * this.sr));
      this.rangeLin = Math.pow(10.0, -clampD(d.rangeDb ?? 40, 0, 80) / 20.0);
    };
  }
  process(inputs, outputs) {
    const inBus = inputs[0], outBus = outputs[0];
    if (!outBus || outBus.length === 0) return true;
    const outL = outBus[0], outR = outBus[1] || outL;
    const len = outL.length;
    const inL = inBus && inBus[0] ? inBus[0] : null;
    const inR = inBus && inBus[1] ? inBus[1] : inL;
    if (!inL || !inR) { outL.fill(0); if (outBus[1]) outR.fill(0); return true; }
    if (!this.enabled) {
      this.gateGain = 1.0;
      outL.set(inL); if (outBus[1]) outR.set(inR);
      if ((this.meterCtr++ & 3) === 0) this.port.postMessage({ type: 'gr', value: 0 });
      return true;
    }
    let maxGr = 0;
    for (let i = 0; i < len; i++) {
      const xl = inL[i], xr = inR[i];
      const det = Math.max(Math.abs(xl), Math.abs(xr));
      const detDb = det > 1e-6 ? 20.0 * Math.log10(det) : -120.0;
      const dc = detDb > this.envDb ? this.detFast : this.detSlow;
      this.envDb = dc * this.envDb + (1.0 - dc) * detDb;
      if (this.envDb >= this.openDb) { this.isOpen = true; this.holdCtr = this.holdSmp; }
      else if (this.isOpen) {
        if (this.envDb < this.closeDb) {
          if (this.holdCtr > 0) this.holdCtr--; else this.isOpen = false;
        } else this.holdCtr = this.holdSmp;
      }
      const tgt = this.isOpen ? 1.0 : this.rangeLin;
      const gc = tgt > this.gateGain ? this.atk : this.rel;
      this.gateGain = gc * this.gateGain + (1.0 - gc) * tgt;
      outL[i] = xl * this.gateGain;
      if (outBus[1]) outR[i] = xr * this.gateGain;
      const gr = -20.0 * Math.log10(Math.max(1e-6, this.gateGain));
      if (gr > maxGr) maxGr = gr;
    }
    if ((this.meterCtr++ & 3) === 0) this.port.postMessage({ type: 'gr', value: maxGr });
    return true;
  }
}

class AutoLeveler64Processor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.sr = Math.max(8000, sampleRate || 48000);
    // Exact ITU-R BS.1770-4 K-weighting
    const f0_1 = 1681.974450955533, G_1 = 3.999843853973347, Q_1 = 0.7071752369554196;
    const K1 = Math.tan((Math.PI * f0_1) / this.sr);
    const Vh = Math.pow(10.0, G_1 / 20.0), Vb = Math.pow(Vh, 0.4996667741545416);
    const a0_1 = 1.0 + K1 / Q_1 + K1 * K1;
    this.s1b0 = (Vh + (Vb * K1) / Q_1 + K1 * K1) / a0_1;
    this.s1b1 = (2.0 * (K1 * K1 - Vh)) / a0_1;
    this.s1b2 = (Vh - (Vb * K1) / Q_1 + K1 * K1) / a0_1;
    this.s1a1 = (2.0 * (K1 * K1 - 1.0)) / a0_1;
    this.s1a2 = (1.0 - K1 / Q_1 + K1 * K1) / a0_1;
    const f0_2 = 38.13547087602444, Q_2 = 0.5003270373238773;
    const K2 = Math.tan((Math.PI * f0_2) / this.sr);
    const a0_2 = 1.0 + K2 / Q_2 + K2 * K2;
    this.s2a1 = (2.0 * (K2 * K2 - 1.0)) / a0_2;
    this.s2a2 = (1.0 - K2 / Q_2 + K2 * K2) / a0_2;

    this.s1x1L = 0; this.s1x2L = 0; this.s1y1L = 0; this.s1y2L = 0;
    this.s1x1R = 0; this.s1x2R = 0; this.s1y1R = 0; this.s1y2R = 0;
    this.s2x1L = 0; this.s2x2L = 0; this.s2y1L = 0; this.s2y2L = 0;
    this.s2x1R = 0; this.s2x2R = 0; this.s2y1R = 0; this.s2y2R = 0;

    this.enabled = false;
    this.targetLufs = -16.0; this.maxBoost = 9.0; this.maxCut = 12.0; this.gateLufs = -48.0;
    this.rmsC = Math.exp(-1.0 / (0.4 * this.sr));
    this.gainC = Math.exp(-1.0 / (1.0 * this.sr));
    this.meanSq = 1e-6; this.curGainDb = 0; this.meterCtr = 0;

    this.port.onmessage = (ev) => {
      const d = ev.data;
      if (!d || d.type !== 'params') return;
      this.enabled = Boolean(d.enabled);
      this.targetLufs = clampD(d.targetLufs ?? -16, -30, -6);
      const tau = clampD(d.speedSec ?? 1.2, 0.2, 5.0);
      this.rmsC = Math.exp(-1.0 / (Math.max(0.15, tau * 0.4) * this.sr));
      this.gainC = Math.exp(-1.0 / (tau * this.sr));
      this.maxBoost = clampD(d.maxBoostDb ?? 9, 0, 18);
      this.maxCut = clampD(d.maxCutDb ?? 12, 0, 18);
      this.gateLufs = clampD(d.gateLufs ?? -48, -65, -20);
    };
  }
  process(inputs, outputs) {
    const inBus = inputs[0], outBus = outputs[0];
    if (!outBus || outBus.length === 0) return true;
    const outL = outBus[0], outR = outBus[1] || outL;
    const len = outL.length;
    const inL = inBus && inBus[0] ? inBus[0] : null;
    const inR = inBus && inBus[1] ? inBus[1] : inL;
    if (!inL || !inR) { outL.fill(0); if (outBus[1]) outR.fill(0); return true; }
    if (!this.enabled) {
      this.curGainDb = 0;
      outL.set(inL); if (outBus[1]) outR.set(inR);
      if ((this.meterCtr++ & 3) === 0) this.port.postMessage({ type: 'leveler', gr: 0, delta: 0 });
      return true;
    }
    const rc = this.rmsC, invRc = 1.0 - rc, gc = this.gainC, invGc = 1.0 - gc;
    for (let i = 0; i < len; i++) {
      const xl = inL[i], xr = inR[i];
      const s1L = this.s1b0 * xl + this.s1b1 * this.s1x1L + this.s1b2 * this.s1x2L - this.s1a1 * this.s1y1L - this.s1a2 * this.s1y2L;
      this.s1x2L = this.s1x1L; this.s1x1L = xl; this.s1y2L = this.s1y1L; this.s1y1L = s1L;
      const s1R = this.s1b0 * xr + this.s1b1 * this.s1x1R + this.s1b2 * this.s1x2R - this.s1a1 * this.s1y1R - this.s1a2 * this.s1y2R;
      this.s1x2R = this.s1x1R; this.s1x1R = xr; this.s1y2R = this.s1y1R; this.s1y1R = s1R;
      const kL = s1L - 2.0 * this.s2x1L + this.s2x2L - this.s2a1 * this.s2y1L - this.s2a2 * this.s2y2L;
      this.s2x2L = this.s2x1L; this.s2x1L = s1L; this.s2y2L = this.s2y1L; this.s2y1L = kL;
      const kR = s1R - 2.0 * this.s2x1R + this.s2x2R - this.s2a1 * this.s2y1R - this.s2a2 * this.s2y2R;
      this.s2x2R = this.s2x1R; this.s2x1R = s1R; this.s2y2R = this.s2y1R; this.s2y1R = kR;
      this.meanSq = rc * this.meanSq + invRc * (kL * kL + kR * kR);
      const curLufs = this.meanSq > 1e-10 ? -0.691 + 10.0 * Math.log10(this.meanSq) : -90.0;
      if (curLufs > this.gateLufs) {
        const des = clampD(this.targetLufs - curLufs, -this.maxCut, this.maxBoost);
        this.curGainDb = gc * this.curGainDb + invGc * des;
      }
      const g = Math.pow(10.0, this.curGainDb / 20.0);
      outL[i] = xl * g;
      if (outBus[1]) outR[i] = xr * g;
    }
    if ((this.meterCtr++ & 3) === 0) {
      this.port.postMessage({ type: 'leveler', gr: Math.max(0, -this.curGainDb), delta: this.curGainDb });
    }
    return true;
  }
}

registerProcessor('acoustic-truepeak-limiter64', TruePeakLimiter64Processor);
registerProcessor('acoustic-multiband-comp5-64', MultibandComp5Processor);
registerProcessor('acoustic-compressor64', Compressor64Processor);
registerProcessor('acoustic-expander64', Expander64Processor);
registerProcessor('acoustic-gate64', NoiseGate64Processor);
registerProcessor('acoustic-auto-leveler64', AutoLeveler64Processor);
`;
}
