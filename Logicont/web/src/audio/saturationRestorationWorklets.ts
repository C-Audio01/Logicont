import { clamp } from './biquadMath';

interface BqSR {
  b0: number; b1: number; b2: number; a1: number; a2: number;
  x1L: number; x2L: number; y1L: number; y2L: number;
  x1R: number; x2R: number; y1R: number; y2R: number;
}

function makeBqSR(): BqSR {
  return {
    b0: 1, b1: 0, b2: 0, a1: 0, a2: 0,
    x1L: 0, x2L: 0, y1L: 0, y2L: 0,
    x1R: 0, x2R: 0, y1R: 0, y2R: 0,
  };
}

function stepSrL(st: BqSR, x: number): number {
  const y = st.b0 * x + st.b1 * st.x1L + st.b2 * st.x2L - st.a1 * st.y1L - st.a2 * st.y2L;
  st.x2L = st.x1L; st.x1L = x; st.y2L = st.y1L; st.y1L = y;
  return y;
}

function stepSrR(st: BqSR, x: number): number {
  const y = st.b0 * x + st.b1 * st.x1R + st.b2 * st.x2R - st.a1 * st.y1R - st.a2 * st.y2R;
  st.x2R = st.x1R; st.x1R = x; st.y2R = st.y1R; st.y1R = y;
  return y;
}

function setBw2(st: BqSR, type: 'lp' | 'hp' | 'ap', fc: number, sr: number): void {
  const f = clamp(fc, 15, sr * 0.45);
  const w0 = (2.0 * Math.PI * f) / sr;
  const cw = Math.cos(w0);
  const al = Math.sin(w0) * 0.7071067811865475;
  const a0 = 1.0 + al;
  if (type === 'lp') {
    const omc = 1.0 - cw;
    st.b0 = (0.5 * omc) / a0; st.b1 = omc / a0; st.b2 = (0.5 * omc) / a0;
    st.a1 = (-2.0 * cw) / a0; st.a2 = (1.0 - al) / a0;
  } else if (type === 'hp') {
    const opc = 1.0 + cw;
    st.b0 = (0.5 * opc) / a0; st.b1 = -opc / a0; st.b2 = (0.5 * opc) / a0;
    st.a1 = (-2.0 * cw) / a0; st.a2 = (1.0 - al) / a0;
  } else {
    st.b0 = (1.0 - al) / a0; st.b1 = (-2.0 * cw) / a0; st.b2 = 1.0;
    st.a1 = (-2.0 * cw) / a0; st.a2 = (1.0 - al) / a0;
  }
}

function setHighShelf(st: BqSR, fc: number, gainDb: number, sr: number): void {
  if (Math.abs(gainDb) < 1e-4) {
    st.b0 = 1; st.b1 = 0; st.b2 = 0; st.a1 = 0; st.a2 = 0;
    return;
  }
  const f = clamp(fc, 200, sr * 0.45);
  const w0 = (2.0 * Math.PI * f) / sr;
  const cw = Math.cos(w0);
  const al = Math.sin(w0) * 0.7071067811865475;
  const A = Math.pow(10.0, gainDb / 40.0);
  const tsa = 2.0 * Math.sqrt(A) * al;
  const a0 = (A + 1.0) - (A - 1.0) * cw + tsa;
  st.b0 = (A * ((A + 1.0) + (A - 1.0) * cw + tsa)) / a0;
  st.b1 = (-2.0 * A * ((A - 1.0) + (A + 1.0) * cw)) / a0;
  st.b2 = (A * ((A + 1.0) + (A - 1.0) * cw - tsa)) / a0;
  st.a1 = (2.0 * ((A - 1.0) - (A + 1.0) * cw)) / a0;
  st.a2 = ((A + 1.0) - (A - 1.0) * cw - tsa) / a0;
}

function setNotch(st: BqSR, fc: number, q: number, sr: number): void {
  const f = clamp(fc, 15, sr * 0.47);
  const w0 = (2.0 * Math.PI * f) / sr;
  const cw = Math.cos(w0);
  const al = Math.sin(w0) / (2.0 * Math.max(0.5, q));
  const a0 = 1.0 + al;
  st.b0 = 1.0 / a0;
  st.b1 = (-2.0 * cw) / a0;
  st.b2 = 1.0 / a0;
  st.a1 = (-2.0 * cw) / a0;
  st.a2 = (1.0 - al) / a0;
}

// ============================================================================
// 1. Tube Simulator (2x-Oversampled Multi-Circuit Triode/Pentode/Class-A)
// ============================================================================
function shapeTubeSample(x: number, k: number, bias: number, circuit: number): number {
  const norm = Math.tanh(k) || 1.0;
  if (circuit === 1) {
    // Pentode EL34: tighter push-pull crunch with stronger odd harmonics
    const xb = x + bias * 0.12;
    const s = Math.tanh(k * 1.25 * xb) / (Math.tanh(k * 1.25) || 1.0);
    return 0.8 * s + 0.2 * Math.tanh(k * 0.6 * x * x * x);
  }
  if (circuit === 2) {
    // Class-A Warm: smooth asymmetric cathode transfer
    const xb = x + bias * 0.3 + 0.12 * x * x;
    return Math.tanh(k * 0.85 * xb) / (Math.tanh(k * 0.85) || 1.0);
  }
  // Triode 12AX7: asymmetric soft grid conduction (rich 2nd harmonic)
  const asym = x >= 0 ? x * (1.0 + 0.28 * Math.min(1, k * 0.1)) : x * (1.0 - 0.14 * Math.min(1, k * 0.1));
  const xb = asym + bias * 0.25;
  return Math.tanh(k * xb) / norm;
}

export class TubeSimulatorCore64 {
  private readonly sr: number;
  private readonly toneBq = makeBqSR();
  private dcX1L = 0; private dcY1L = 0;
  private dcX1R = 0; private dcY1R = 0;
  private prevL = 0; private prevR = 0;
  private sagEnv = 0;
  private enabled = false;
  private circuit = 0;
  private driveK = 3.0;
  private bias = 0.12;
  private sagAmt = 0.2;
  private wet = 0.65;

  constructor(sr: number) {
    this.sr = Math.max(8000, sr || 48000);
    this.setParams(true, 0, 24, 12, 20, 0.8, 65);
  }

  public setParams(
    enabled: boolean,
    circuit: number,
    drivePct: number,
    biasPct: number,
    sagPct: number,
    toneDb: number,
    mixPct: number
  ): void {
    this.enabled = enabled;
    this.circuit = clamp(Math.round(circuit), 0, 2);
    this.driveK = 0.5 + clamp(drivePct, 0, 100) * 0.12;
    this.bias = clamp(biasPct, -50, 50) * 0.01;
    this.sagAmt = clamp(sagPct, 0, 100) * 0.01;
    this.wet = clamp(mixPct, 0, 100) * 0.01;
    setHighShelf(this.toneBq, 3200, clamp(toneDb, -6, 6), this.sr);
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
    const dcR = 1.0 - (2.0 * Math.PI * 10.0) / this.sr;
    const sagAtk = Math.exp(-1.0 / (0.015 * this.sr));
    const sagRel = Math.exp(-1.0 / (0.14 * this.sr));
    const dry = 1.0 - this.wet;

    for (let i = 0; i < len; i++) {
      const xL = inL[i];
      const xR = inR[i];
      const pk = Math.max(Math.abs(xL), Math.abs(xR));
      const sc = pk > this.sagEnv ? sagAtk : sagRel;
      this.sagEnv = sc * this.sagEnv + (1.0 - sc) * pk;
      const dynBias = this.bias - this.sagAmt * this.sagEnv * 0.35;
      const dynGain = 1.0 / (1.0 + this.sagAmt * this.sagEnv * 0.35);

      // 2x oversampled shaping (midpoint + sample average attenuates aliasing)
      const midL = 0.5 * (this.prevL + xL);
      const midR = 0.5 * (this.prevR + xR);
      this.prevL = xL;
      this.prevR = xR;

      const sL =
        0.5 *
        (shapeTubeSample(midL * dynGain, this.driveK, dynBias, this.circuit) +
          shapeTubeSample(xL * dynGain, this.driveK, dynBias, this.circuit));
      const sR =
        0.5 *
        (shapeTubeSample(midR * dynGain, this.driveK, dynBias, this.circuit) +
          shapeTubeSample(xR * dynGain, this.driveK, dynBias, this.circuit));

      // 1st-order DC blocker
      const dL = sL - this.dcX1L + dcR * this.dcY1L;
      this.dcX1L = sL; this.dcY1L = dL;
      const dR = sR - this.dcX1R + dcR * this.dcY1R;
      this.dcX1R = sR; this.dcY1R = dR;

      const tL = stepSrL(this.toneBq, dL);
      const tR = stepSrR(this.toneBq, dR);

      outL[i] = dry * xL + this.wet * tL;
      outR[i] = dry * xR + this.wet * tR;
    }
  }
}

// ============================================================================
// 2. Harmonic Distortion (Chebyshev T2..T5 Independent Harmonic Synthesizer)
// ============================================================================
function evalChebyshev(x: number, h2: number, h3: number, h4: number, h5: number): number {
  const xc = clamp(x, -1.5, 1.5);
  const x2 = xc * xc;
  const x3 = x2 * xc;
  const x4 = x2 * x2;
  const x5 = x4 * xc;
  const t2 = 2.0 * x2 - 1.0;
  const t3 = 4.0 * x3 - 3.0 * xc;
  const t4 = 8.0 * x4 - 8.0 * x2 + 1.0;
  const t5 = 16.0 * x5 - 20.0 * x3 + 5.0 * xc;
  // Scale harmonics cleanly so 100% injects ~-10 dB harmonic without runaway gain
  const added = 0.25 * (h2 * (t2 + 1.0) + h3 * t3 + h4 * (t4 - 1.0) + h5 * t5);
  return Math.tanh(xc + added);
}

export class HarmonicDistortionCore64 {
  private readonly sr: number;
  private prevL = 0; private prevR = 0;
  private dcX1L = 0; private dcY1L = 0;
  private dcX1R = 0; private dcY1R = 0;
  private enabled = false;
  private driveLin = 1.0;
  private invDrive = 1.0;
  private h2 = 0.25; private h3 = 0.15; private h4 = 0; private h5 = 0;
  private wet = 0.5;

  constructor(sr: number) {
    this.sr = Math.max(8000, sr || 48000);
    this.setParams(true, 3, 25, 15, 0, 0, 50);
  }

  public setParams(
    enabled: boolean,
    driveDb: number,
    h2Pct: number,
    h3Pct: number,
    h4Pct: number,
    h5Pct: number,
    mixPct: number
  ): void {
    this.enabled = enabled;
    this.driveLin = Math.pow(10.0, clamp(driveDb, 0, 18) / 20.0);
    this.invDrive = 1.0 / Math.max(1.0, Math.sqrt(this.driveLin));
    this.h2 = clamp(h2Pct, 0, 100) * 0.01;
    this.h3 = clamp(h3Pct, 0, 100) * 0.01;
    this.h4 = clamp(h4Pct, 0, 100) * 0.01;
    this.h5 = clamp(h5Pct, 0, 100) * 0.01;
    this.wet = clamp(mixPct, 0, 100) * 0.01;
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
    const dcR = 1.0 - (2.0 * Math.PI * 10.0) / this.sr;
    const { driveLin, invDrive, h2, h3, h4, h5, wet } = this;
    const dry = 1.0 - wet;

    for (let i = 0; i < len; i++) {
      const xL = inL[i];
      const xR = inR[i];
      const mL = 0.5 * (this.prevL + xL);
      const mR = 0.5 * (this.prevR + xR);
      this.prevL = xL; this.prevR = xR;

      const sL =
        0.5 *
        (evalChebyshev(mL * driveLin, h2, h3, h4, h5) +
          evalChebyshev(xL * driveLin, h2, h3, h4, h5)) *
        invDrive;
      const sR =
        0.5 *
        (evalChebyshev(mR * driveLin, h2, h3, h4, h5) +
          evalChebyshev(xR * driveLin, h2, h3, h4, h5)) *
        invDrive;

      const dL = sL - this.dcX1L + dcR * this.dcY1L;
      this.dcX1L = sL; this.dcY1L = dL;
      const dR = sR - this.dcX1R + dcR * this.dcY1R;
      this.dcX1R = sR; this.dcY1R = dR;

      outL[i] = dry * xL + wet * dL;
      outR[i] = dry * xR + wet * dR;
    }
  }
}

// ============================================================================
// 3. Hard Clipping (4x-Oversampled Anti-Aliased Hard/Soft-Knee Clipper)
// ============================================================================
function clipSample(x: number, thresh: number, knee: number, asym: number): number {
  const posT = thresh * (1.0 + asym * 0.4);
  const negT = thresh * (1.0 - asym * 0.4);
  if (knee <= 0.01) {
    return x > posT ? posT : x < -negT ? -negT : x;
  }
  const lim = x >= 0 ? posT : negT;
  const ax = Math.abs(x);
  const kStart = lim * (1.0 - knee * 0.65);
  if (ax <= kStart) return x;
  const span = Math.max(1e-6, lim - kStart);
  const shaped = kStart + span * Math.tanh((ax - kStart) / span);
  return x >= 0 ? shaped : -shaped;
}

export class HardClippingCore64 {
  private readonly sr: number;
  private prevL = 0; private prevR = 0;
  private dcX1L = 0; private dcY1L = 0;
  private dcX1R = 0; private dcY1R = 0;
  private enabled = false;
  private threshLin = 0.707;
  private driveLin = 1.0;
  private knee = 0.0;
  private asym = 0.0;
  private outGain = 1.0;
  private wet = 1.0;

  constructor(sr: number) {
    this.sr = Math.max(8000, sr || 48000);
    this.setParams(true, -3, 3, 0, 0, 0, 100);
  }

  public setParams(
    enabled: boolean,
    thresholdDb: number,
    driveDb: number,
    kneePct: number,
    asymPct: number,
    outputDb: number,
    mixPct: number
  ): void {
    this.enabled = enabled;
    this.threshLin = Math.pow(10.0, clamp(thresholdDb, -24, 0) / 20.0);
    this.driveLin = Math.pow(10.0, clamp(driveDb, 0, 24) / 20.0);
    this.knee = clamp(kneePct, 0, 100) * 0.01;
    this.asym = clamp(asymPct, -50, 50) * 0.01;
    this.outGain = Math.pow(10.0, clamp(outputDb, -12, 6) / 20.0);
    this.wet = clamp(mixPct, 0, 100) * 0.01;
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
    const dcR = 1.0 - (2.0 * Math.PI * 10.0) / this.sr;
    const { threshLin, driveLin, knee, asym, outGain, wet } = this;
    const dry = 1.0 - wet;

    for (let i = 0; i < len; i++) {
      const xL = inL[i];
      const xR = inR[i];
      // 4x oversampled linear interpolation + box/triangle decimation
      let accL = 0;
      let accR = 0;
      for (let k = 1; k <= 4; k++) {
        const t = k * 0.25;
        const uL = (this.prevL + (xL - this.prevL) * t) * driveLin;
        const uR = (this.prevR + (xR - this.prevR) * t) * driveLin;
        accL += clipSample(uL, threshLin, knee, asym);
        accR += clipSample(uR, threshLin, knee, asym);
      }
      this.prevL = xL;
      this.prevR = xR;
      let yL = accL * 0.25 * outGain;
      let yR = accR * 0.25 * outGain;

      if (Math.abs(asym) > 1e-4) {
        const dL = yL - this.dcX1L + dcR * this.dcY1L;
        this.dcX1L = yL; this.dcY1L = dL; yL = dL;
        const dR = yR - this.dcX1R + dcR * this.dcY1R;
        this.dcX1R = yR; this.dcY1R = dR; yR = dR;
      }
      outL[i] = dry * xL + wet * yL;
      outR[i] = dry * xR + wet * yR;
    }
  }
}

// ============================================================================
// 4. Bass Extender (Psychoacoustic Missing-Fundamental Sub Harmonics)
// ============================================================================
export class BassExtenderCore64 {
  private readonly sr: number;
  private readonly lp1 = makeBqSR();
  private readonly lp2 = makeBqSR();
  private readonly bpHp = makeBqSR();
  private readonly bpLp = makeBqSR();
  private readonly tightHp = makeBqSR();
  private dcX1L = 0; private dcY1L = 0;
  private dcX1R = 0; private dcY1R = 0;
  private enabled = false;
  private intensity = 0.4;
  private subDeltaLin = 0;
  private useTight = false;

  constructor(sr: number) {
    this.sr = Math.max(8000, sr || 48000);
    this.setParams(true, 90, 45, 0, 28);
  }

  public setParams(
    enabled: boolean,
    cutoffHz: number,
    intensityPct: number,
    subGainDb: number,
    tightHpfHz: number
  ): void {
    this.enabled = enabled;
    const fc = clamp(cutoffHz, 40, 180);
    setBw2(this.lp1, 'lp', fc, this.sr);
    setBw2(this.lp2, 'lp', fc, this.sr);
    setBw2(this.bpHp, 'hp', fc * 1.05, this.sr);
    setBw2(this.bpLp, 'lp', clamp(fc * 3.4, 150, 900), this.sr);
    this.intensity = clamp(intensityPct, 0, 100) * 0.01;
    this.subDeltaLin = Math.pow(10.0, clamp(subGainDb, -12, 12) / 20.0) - 1.0;
    this.useTight = tightHpfHz > 22;
    if (this.useTight) {
      setBw2(this.tightHp, 'hp', clamp(tightHpfHz, 22, 80), this.sr);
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
    const dcR = 1.0 - (2.0 * Math.PI * 18.0) / this.sr;
    const { intensity, subDeltaLin, useTight } = this;

    for (let i = 0; i < len; i++) {
      const baseL = useTight ? stepSrL(this.tightHp, inL[i]) : inL[i];
      const baseR = useTight ? stepSrR(this.tightHp, inR[i]) : inR[i];

      const subL = stepSrL(this.lp2, stepSrL(this.lp1, baseL));
      const subR = stepSrR(this.lp2, stepSrR(this.lp1, baseR));

      // Full-wave rectification produces strong 2f + 4f; soft tanh adds 3f
      const rawHL = Math.abs(subL) * 1.15 + 0.35 * Math.tanh(subL * 3.0);
      const rawHR = Math.abs(subR) * 1.15 + 0.35 * Math.tanh(subR * 3.0);

      const dcHL = rawHL - this.dcX1L + dcR * this.dcY1L;
      this.dcX1L = rawHL; this.dcY1L = dcHL;
      const dcHR = rawHR - this.dcX1R + dcR * this.dcY1R;
      this.dcX1R = rawHR; this.dcY1R = dcHR;

      const harmL = stepSrL(this.bpLp, stepSrL(this.bpHp, dcHL));
      const harmR = stepSrR(this.bpLp, stepSrR(this.bpHp, dcHR));

      outL[i] = baseL + subL * subDeltaLin + harmL * intensity * 1.4;
      outR[i] = baseR + subR * subDeltaLin + harmR * intensity * 1.4;
    }
  }
}

// ============================================================================
// 5. Multiband Saturation (3-Band Phase-Coherent LR4 + AP2 Saturator)
// ============================================================================
export class MultibandSatCore64 {
  private readonly sr: number;
  private readonly lp1a = makeBqSR(); private readonly lp1b = makeBqSR();
  private readonly hp1a = makeBqSR(); private readonly hp1b = makeBqSR();
  private readonly lp2a = makeBqSR(); private readonly lp2b = makeBqSR();
  private readonly hp2a = makeBqSR(); private readonly hp2b = makeBqSR();
  private readonly apLow = makeBqSR();
  private enabled = false;
  private kL = 0; private kM = 0; private kH = 0;
  private gL = 1; private gM = 1; private gH = 1;
  private wet = 1.0;

  constructor(sr: number) {
    this.sr = Math.max(8000, sr || 48000);
    this.setParams(true, 200, 3200, 25, 20, 15, 0, 0, 0, 100);
  }

  public setParams(
    enabled: boolean,
    xoverLow: number,
    xoverHigh: number,
    driveLow: number,
    driveMid: number,
    driveHigh: number,
    gainLowDb: number,
    gainMidDb: number,
    gainHighDb: number,
    mixPct: number
  ): void {
    this.enabled = enabled;
    const f1 = clamp(xoverLow, 80, 600);
    const f2 = clamp(Math.max(f1 * 2, xoverHigh), 1000, 10000);
    setBw2(this.lp1a, 'lp', f1, this.sr); setBw2(this.lp1b, 'lp', f1, this.sr);
    setBw2(this.hp1a, 'hp', f1, this.sr); setBw2(this.hp1b, 'hp', f1, this.sr);
    setBw2(this.lp2a, 'lp', f2, this.sr); setBw2(this.lp2b, 'lp', f2, this.sr);
    setBw2(this.hp2a, 'hp', f2, this.sr); setBw2(this.hp2b, 'hp', f2, this.sr);
    setBw2(this.apLow, 'ap', f2, this.sr);

    this.kL = clamp(driveLow, 0, 100) * 0.08;
    this.kM = clamp(driveMid, 0, 100) * 0.08;
    this.kH = clamp(driveHigh, 0, 100) * 0.08;
    this.gL = Math.pow(10.0, clamp(gainLowDb, -12, 12) / 20.0);
    this.gM = Math.pow(10.0, clamp(gainMidDb, -12, 12) / 20.0);
    this.gH = Math.pow(10.0, clamp(gainHighDb, -12, 12) / 20.0);
    this.wet = clamp(mixPct, 0, 100) * 0.01;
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
    const { kL, kM, kH, gL, gM, gH, wet } = this;
    const nL = kL > 1e-4 ? 1.0 / Math.tanh(kL) : 1.0;
    const nM = kM > 1e-4 ? 1.0 / Math.tanh(kM) : 1.0;
    const nH = kH > 1e-4 ? 1.0 / Math.tanh(kH) : 1.0;
    const dry = 1.0 - wet;

    for (let i = 0; i < len; i++) {
      const xL = inL[i];
      const xR = inR[i];

      // LR4 split at f1
      const lowRawL = stepSrL(this.lp1b, stepSrL(this.lp1a, xL));
      const hi1L = stepSrL(this.hp1b, stepSrL(this.hp1a, xL));
      const lowL = stepSrL(this.apLow, lowRawL);
      const midL = stepSrL(this.lp2b, stepSrL(this.lp2a, hi1L));
      const highL = stepSrL(this.hp2b, stepSrL(this.hp2a, hi1L));

      const lowRawR = stepSrR(this.lp1b, stepSrR(this.lp1a, xR));
      const hi1R = stepSrR(this.hp1b, stepSrR(this.hp1a, xR));
      const lowR = stepSrR(this.apLow, lowRawR);
      const midR = stepSrR(this.lp2b, stepSrR(this.lp2a, hi1R));
      const highR = stepSrR(this.hp2b, stepSrR(this.hp2a, hi1R));

      const sLowL = (kL > 1e-4 ? Math.tanh(lowL * kL) * nL : lowL) * gL;
      const sMidL = (kM > 1e-4 ? Math.tanh(midL * kM) * nM : midL) * gM;
      const sHighL = (kH > 1e-4 ? Math.tanh(highL * kH) * nH : highL) * gH;

      const sLowR = (kL > 1e-4 ? Math.tanh(lowR * kL) * nL : lowR) * gL;
      const sMidR = (kM > 1e-4 ? Math.tanh(midR * kM) * nM : midR) * gM;
      const sHighR = (kH > 1e-4 ? Math.tanh(highR * kH) * nH : highR) * gH;

      // Exact phase-coherent LR4 sum (LP4 + HP4 = AP2; with AP2 on Low, Low + Mid + High = unity!)
      const yL = sLowL + sMidL + sHighL;
      const yR = sLowR + sMidR + sHighR;

      outL[i] = dry * xL + wet * yL;
      outR[i] = dry * xR + wet * yR;
    }
  }
}

// ============================================================================
// 6. Hum Remover (50/60 Hz Fundamental + Up to 10 Harmonics Biquad Notch Comb)
// ============================================================================
export class HumRemoverCore64 {
  private readonly sr: number;
  private readonly notches: BqSR[] = Array.from({ length: 10 }, () => makeBqSR());
  private enabled = false;
  private count = 6;
  private depth = 1.0;

  constructor(sr: number) {
    this.sr = Math.max(8000, sr || 48000);
    this.setParams(true, 1, 0, 6, 35, 100);
  }

  public setParams(
    enabled: boolean,
    mainsMode: number, // 0=50Hz, 1=60Hz
    fineHz: number,
    harmonics: number,
    q: number,
    depthPct: number
  ): void {
    this.enabled = enabled;
    const base = (mainsMode >= 0.5 ? 60.0 : 50.0) + clamp(fineHz, -2, 2);
    this.count = clamp(Math.round(harmonics), 1, 10);
    const nq = clamp(q, 10, 80);
    this.depth = clamp(depthPct, 0, 100) * 0.01;
    for (let h = 0; h < this.count; h++) {
      setNotch(this.notches[h], base * (h + 1), nq, this.sr);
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
    const { count, depth } = this;
    const dry = 1.0 - depth;
    for (let i = 0; i < len; i++) {
      let l = inL[i];
      let r = inR[i];
      for (let h = 0; h < count; h++) {
        l = stepSrL(this.notches[h], l);
        r = stepSrR(this.notches[h], r);
      }
      outL[i] = dry * inL[i] + depth * l;
      outR[i] = dry * inR[i] + depth * r;
    }
  }
}

// ============================================================================
// 7. Click Remover (2nd-Order Innovation Impulse Detector + Lookahead Cubic Repair)
// ============================================================================
export class ClickRemoverCore64 {
  private readonly cap = 128;
  private readonly mask = 127;
  private readonly delay = 40;
  private readonly ringL = new Float32Array(128);
  private readonly ringR = new Float32Array(128);
  private wPos = 0;
  private floorL = 1e-4;
  private floorR = 1e-4;
  private enabled = false;
  private threshMult = 8.0;
  private maxWidth = 8;
  private strength = 1.0;
  public currentActivityDb = 0;

  constructor(_sr: number) {
    this.setParams(true, 60, 8, 100);
  }

  public setParams(enabled: boolean, sensitivityPct: number, maxWidth: number, strengthPct: number): void {
    this.enabled = enabled;
    // sensitivity 0..100 -> threshold multiplier 20..4
    this.threshMult = 20.0 - clamp(sensitivityPct, 0, 100) * 0.16;
    this.maxWidth = clamp(Math.round(maxWidth), 1, 16);
    this.strength = clamp(strengthPct, 0, 100) * 0.01;
  }

  private repairChannel(ring: Float32Array, isLeft: boolean): number {
    const mask = this.mask;
    // Inspect sample at inspectPos = wPos - delay + 16 (leaves 16+ samples lookahead after click)
    const inspectPos = (this.wPos - this.delay + 18) & mask;
    const xm2 = ring[(inspectPos - 2) & mask];
    const xm1 = ring[(inspectPos - 1) & mask];
    const x0 = ring[inspectPos];
    const xp1 = ring[(inspectPos + 1) & mask];
    const diff2 = Math.abs(x0 - 0.5 * (xm1 + xp1));

    const floor = isLeft ? this.floorL : this.floorR;
    const thresh = Math.max(0.004, floor * this.threshMult);

    if (diff2 > thresh) {
      // Measure click extent forward up to maxWidth samples
      let width = 1;
      for (let w = 1; w < this.maxWidth; w++) {
        const p = (inspectPos + w) & mask;
        const pm = ring[(p - 1) & mask];
        const pc = ring[p];
        const pp = ring[(p + 1) & mask];
        const d = Math.abs(pc - 0.5 * (pm + pp));
        if (d > thresh * 0.45) width = w + 1;
        else break;
      }
      // Cubic Hermite repair anchored to clean pre/post neighbors
      const a0 = xm1;
      const a1 = ring[(inspectPos + width) & mask];
      const m0 = (xm1 - xm2) * (width + 1);
      const m1 = (ring[(inspectPos + width + 1) & mask] - a1) * (width + 1);
      let maxDelta = 0;
      for (let k = 0; k < width; k++) {
        const t = (k + 1) / (width + 1);
        const t2 = t * t;
        const t3 = t2 * t;
        const h00 = 2 * t3 - 3 * t2 + 1;
        const h10 = t3 - 2 * t2 + t;
        const h01 = -2 * t3 + 3 * t2;
        const h11 = t3 - t2;
        const repaired = h00 * a0 + h10 * m0 + h01 * a1 + h11 * m1;
        const idx = (inspectPos + k) & mask;
        const orig = ring[idx];
        const blended = orig + (repaired - orig) * this.strength;
        ring[idx] = blended;
        const delta = Math.abs(orig - blended);
        if (delta > maxDelta) maxDelta = delta;
      }
      return maxDelta;
    }

    // Update adaptive floor only on non-click samples
    const nextFloor = floor * 0.992 + diff2 * 0.008;
    if (isLeft) this.floorL = nextFloor;
    else this.floorR = nextFloor;
    return 0;
  }

  public processBlock(
    inL: Float32Array | Float32Array,
    inR: Float32Array | Float32Array,
    outL: Float32Array | Float32Array,
    outR: Float32Array | Float32Array
  ): void {
    const len = inL.length;
    if (!this.enabled) {
      this.currentActivityDb = 0;
      for (let i = 0; i < len; i++) {
        outL[i] = inL[i];
        outR[i] = inR[i];
      }
      return;
    }
    let peakDelta = 0;
    for (let i = 0; i < len; i++) {
      this.ringL[this.wPos] = inL[i];
      this.ringR[this.wPos] = inR[i];
      const dL = this.repairChannel(this.ringL, true);
      const dR = this.repairChannel(this.ringR, false);
      if (dL > peakDelta) peakDelta = dL;
      if (dR > peakDelta) peakDelta = dR;

      const rPos = (this.wPos - this.delay) & this.mask;
      outL[i] = this.ringL[rPos];
      outR[i] = this.ringR[rPos];
      this.wPos = (this.wPos + 1) & this.mask;
    }
    const act = peakDelta > 1e-4 ? clamp(peakDelta * 12.0, 0, 12) : 0;
    this.currentActivityDb = Math.max(act, this.currentActivityDb * 0.85);
  }
}

// ============================================================================
// 8. Clip Restorer (Lookahead Flat-Top Declipper with Cubic Hermite Peak Arc)
// ============================================================================
export class ClipRestorerCore64 {
  private readonly mask = 255;
  private readonly delay = 72;
  private readonly ringL = new Float32Array(256);
  private readonly ringR = new Float32Array(256);
  private wPos = 0;
  private runLenL = 0;
  private runLenR = 0;
  private enabled = false;
  private threshLin = 0.94;
  private headroomLin = 0.707;
  private strength = 1.0;
  public currentActivityDb = 0;

  constructor(_sr: number) {
    this.setParams(true, -0.5, 3.0, 100);
  }

  public setParams(enabled: boolean, thresholdDb: number, headroomDb: number, strengthPct: number): void {
    this.enabled = enabled;
    this.threshLin = Math.pow(10.0, clamp(thresholdDb, -6, 0) / 20.0) * 0.995;
    this.headroomLin = Math.pow(10.0, -clamp(headroomDb, 0, 6) / 20.0);
    this.strength = clamp(strengthPct, 0, 100) * 0.01;
  }

  private processChannelClip(ring: Float32Array, sample: number, isLeft: boolean): number {
    const mask = this.mask;
    const isClipped = Math.abs(sample) >= this.threshLin;
    let run = isLeft ? this.runLenL : this.runLenR;
    let restoredBoost = 0;

    if (isClipped && run < 48) {
      run++;
    } else if (run >= 2) {
      // Clipped segment ended at wPos - 1, started at wPos - run
      const startPos = (this.wPos - run) & mask;
      const pre1 = ring[(startPos - 1) & mask];
      const pre2 = ring[(startPos - 2) & mask];
      const post1 = sample;
      const post2 = post1; // approximate exit continuation
      const m0 = (pre1 - pre2) * (run + 1);
      // Use clean entry slope & opposite exit slope to synthesize smooth peak arch
      const exitSlope = (post1 - ring[(this.wPos - 1) & mask]);
      const m1 = (Math.abs(exitSlope) > 1e-4 ? exitSlope : -(pre1 - pre2)) * (run + 1);
      const sign = ring[startPos] >= 0 ? 1 : -1;

      for (let k = 0; k < run; k++) {
        const t = (k + 1) / (run + 1);
        const t2 = t * t;
        const t3 = t2 * t;
        const h00 = 2 * t3 - 3 * t2 + 1;
        const h10 = t3 - 2 * t2 + t;
        const h01 = -2 * t3 + 3 * t2;
        const h11 = t3 - t2;
        let rec = h00 * pre1 + h10 * m0 + h01 * post1 + h11 * m1;
        // Clamp restoration arc to physically reasonable peak (+6 dB max over threshold)
        const maxPeak = this.threshLin * 2.0;
        if (sign > 0) rec = clamp(rec, ring[(startPos + k) & mask], maxPeak);
        else rec = clamp(rec, -maxPeak, ring[(startPos + k) & mask]);

        const idx = (startPos + k) & mask;
        const orig = ring[idx];
        const blended = orig + (rec - orig) * this.strength;
        ring[idx] = blended;
        const boost = Math.abs(blended) - Math.abs(orig);
        if (boost > restoredBoost) restoredBoost = boost;
      }
      run = isClipped ? 1 : 0;
      void post2;
    } else {
      run = isClipped ? 1 : 0;
    }

    if (isLeft) this.runLenL = run;
    else this.runLenR = run;
    return restoredBoost;
  }

  public processBlock(
    inL: Float32Array | Float32Array,
    inR: Float32Array | Float32Array,
    outL: Float32Array | Float32Array,
    outR: Float32Array | Float32Array
  ): void {
    const len = inL.length;
    if (!this.enabled) {
      this.currentActivityDb = 0;
      for (let i = 0; i < len; i++) {
        outL[i] = inL[i];
        outR[i] = inR[i];
      }
      return;
    }
    let maxBoost = 0;
    for (let i = 0; i < len; i++) {
      this.ringL[this.wPos] = inL[i];
      this.ringR[this.wPos] = inR[i];
      const bL = this.processChannelClip(this.ringL, inL[i], true);
      const bR = this.processChannelClip(this.ringR, inR[i], false);
      if (bL > maxBoost) maxBoost = bL;
      if (bR > maxBoost) maxBoost = bR;

      const rPos = (this.wPos - this.delay) & this.mask;
      outL[i] = this.ringL[rPos] * this.headroomLin;
      outR[i] = this.ringR[rPos] * this.headroomLin;
      this.wPos = (this.wPos + 1) & this.mask;
    }
    const act = maxBoost > 1e-4 ? clamp(maxBoost * 16.0, 0, 12) : 0;
    this.currentActivityDb = Math.max(act, this.currentActivityDb * 0.88);
  }
}

// ============================================================================
// 9. Noise Reduction (512-Point 75%-Overlap Hann STFT Wiener Denoiser)
// ============================================================================
function fftRadix2(re: Float32Array, im: Float32Array, inverse: boolean): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      const tr = re[i]; re[i] = re[j]; re[j] = tr;
      const ti = im[i]; im[i] = im[j]; im[j] = ti;
    }
  }
  const sign = inverse ? 1.0 : -1.0;
  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1;
    const ang = (sign * 2.0 * Math.PI) / len;
    const wRe = Math.cos(ang);
    const wIm = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cRe = 1.0;
      let cIm = 0.0;
      for (let j = 0; j < half; j++) {
        const uRe = re[i + j];
        const uIm = im[i + j];
        const vRe = re[i + j + half] * cRe - im[i + j + half] * cIm;
        const vIm = re[i + j + half] * cIm + im[i + j + half] * cRe;
        re[i + j] = uRe + vRe;
        im[i + j] = uIm + vIm;
        re[i + j + half] = uRe - vRe;
        im[i + j + half] = uIm - vIm;
        const nRe = cRe * wRe - cIm * wIm;
        cIm = cRe * wIm + cIm * wRe;
        cRe = nRe;
      }
    }
  }
  if (inverse) {
    const invN = 1.0 / n;
    for (let i = 0; i < n; i++) {
      re[i] *= invN;
      im[i] *= invN;
    }
  }
}

export class NoiseReductionCore64 {
  private readonly N = 512;
  private readonly hop = 128;
  private readonly bins = 257;
  private readonly win = new Float32Array(512);
  private readonly inBufL = new Float32Array(512);
  private readonly inBufR = new Float32Array(512);
  private readonly olaL = new Float32Array(512);
  private readonly olaR = new Float32Array(512);
  private readonly outHopL = new Float32Array(128);
  private readonly outHopR = new Float32Array(128);
  private readonly re = new Float32Array(512);
  private readonly im = new Float32Array(512);
  private readonly smoothGainL = new Float32Array(257).fill(1);
  private readonly smoothGainR = new Float32Array(257).fill(1);
  private hopPos = 0;
  private enabled = false;
  private floorPsd = 1e-4;
  private minGain = 0.25;
  private smooth = 0.6;
  private tiltFactor = 0.0;
  public currentGrDb = 0;

  constructor(_sr: number) {
    for (let i = 0; i < this.N; i++) {
      this.win[i] = 0.5 * (1.0 - Math.cos((2.0 * Math.PI * i) / this.N));
    }
    this.setParams(true, -42, 14, 60, 0);
  }

  public setParams(
    enabled: boolean,
    thresholdDb: number,
    reductionDb: number,
    smoothingPct: number,
    tiltDb: number
  ): void {
    this.enabled = enabled;
    // Reference spectral bin threshold scaled to 512-pt Hann FFT energy
    const refAmp = Math.pow(10.0, clamp(thresholdDb, -75, -10) / 20.0);
    // For white noise of RMS refAmp, per-bin expected power of windowed 512-pt FFT is ~(N * 0.375) * refAmp^2
    this.floorPsd = refAmp * refAmp * (this.N * 0.375);
    this.minGain = Math.pow(10.0, -clamp(reductionDb, 0, 36) / 20.0);
    this.smooth = clamp(smoothingPct, 0, 95) * 0.01;
    this.tiltFactor = clamp(tiltDb, -6, 6);
  }

  private processFrameChannel(
    inBuf: Float32Array,
    ola: Float32Array,
    outHop: Float32Array,
    smoothGain: Float32Array
  ): number {
    const N = this.N;
    const hop = this.hop;
    const re = this.re;
    const im = this.im;
    for (let i = 0; i < N; i++) {
      re[i] = inBuf[i] * this.win[i];
      im[i] = 0;
    }
    fftRadix2(re, im, false);

    let gainSum = 0;
    const s = this.smooth;
    const invS = 1.0 - s;
    const minG = this.minGain;

    for (let k = 0; k < this.bins; k++) {
      const freqFrac = k / (this.bins - 1);
      const tiltMult = Math.pow(10.0, (this.tiltFactor * (freqFrac - 0.5)) / 10.0);
      const noiseP = this.floorPsd * tiltMult;
      const magSq = re[k] * re[k] + im[k] * im[k];
      // Wiener gain: max(minG, (magSq - noiseP) / magSq)
      let g = magSq > 1e-18 ? (magSq - noiseP) / magSq : minG;
      if (g < minG) g = minG;
      else if (g > 1.0) g = 1.0;

      const sg = s * smoothGain[k] + invS * g;
      smoothGain[k] = sg;
      gainSum += sg;

      re[k] *= sg;
      im[k] *= sg;
      if (k > 0 && k < N / 2) {
        re[N - k] *= sg;
        im[N - k] *= sg;
      }
    }

    fftRadix2(re, im, true);

    // Exact 75%-overlap Hann^2 COLA normalization: sum(w^2) == 1.500000
    const colaNorm = 1.0 / 1.5;
    for (let i = 0; i < N; i++) {
      ola[i] += re[i] * this.win[i] * colaNorm;
    }
    for (let i = 0; i < hop; i++) {
      outHop[i] = ola[i];
    }
    ola.copyWithin(0, hop);
    ola.fill(0, N - hop);

    const avgG = gainSum / this.bins;
    return -20.0 * Math.log10(Math.max(1e-4, avgG));
  }

  public processBlock(
    inL: Float32Array | Float32Array,
    inR: Float32Array | Float32Array,
    outL: Float32Array | Float32Array,
    outR: Float32Array | Float32Array
  ): void {
    const len = inL.length;
    if (!this.enabled) {
      this.currentGrDb = 0;
      for (let i = 0; i < len; i++) {
        outL[i] = inL[i];
        outR[i] = inR[i];
      }
      return;
    }
    const N = this.N;
    const hop = this.hop;
    for (let i = 0; i < len; i++) {
      // Shift input buffer when hop completes
      this.inBufL[N - hop + this.hopPos] = inL[i];
      this.inBufR[N - hop + this.hopPos] = inR[i];
      outL[i] = this.outHopL[this.hopPos];
      outR[i] = this.outHopR[this.hopPos];
      this.hopPos++;

      if (this.hopPos >= hop) {
        const grL = this.processFrameChannel(this.inBufL, this.olaL, this.outHopL, this.smoothGainL);
        const grR = this.processFrameChannel(this.inBufR, this.olaR, this.outHopR, this.smoothGainR);
        this.currentGrDb = 0.5 * (grL + grR);
        this.inBufL.copyWithin(0, hop);
        this.inBufR.copyWithin(0, hop);
        this.hopPos = 0;
      }
    }
  }
}

/**
 * Generates self-contained AudioWorklet code registering 9 Saturation & Restoration processors:
 * - `acoustic-tube-sim64`
 * - `acoustic-harmonic-dist64`
 * - `acoustic-hard-clip64`
 * - `acoustic-bass-extender64`
 * - `acoustic-mb-sat64`
 * - `acoustic-hum-remover64`
 * - `acoustic-click-remover64`
 * - `acoustic-clip-restorer64`
 * - `acoustic-noise-reduction64`
 */
export function buildSaturationRestorationWorkletCode(): string {
  return `
function srClamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
function srMakeBq() { return { b0:1,b1:0,b2:0,a1:0,a2:0, x1L:0,x2L:0,y1L:0,y2L:0, x1R:0,x2R:0,y1R:0,y2R:0 }; }
function srStepL(st, x) { const y = st.b0*x+st.b1*st.x1L+st.b2*st.x2L-st.a1*st.y1L-st.a2*st.y2L; st.x2L=st.x1L; st.x1L=x; st.y2L=st.y1L; st.y1L=y; return y; }
function srStepR(st, x) { const y = st.b0*x+st.b1*st.x1R+st.b2*st.x2R-st.a1*st.y1R-st.a2*st.y2R; st.x2R=st.x1R; st.x1R=x; st.y2R=st.y1R; st.y1R=y; return y; }
function srSetBw2(st, type, fc, sr) {
  const f = srClamp(fc, 15, sr*0.45), w0 = (2*Math.PI*f)/sr, cw = Math.cos(w0), al = Math.sin(w0)*0.7071067811865475, a0 = 1+al;
  if (type === 'lp') { const omc = 1-cw; st.b0=0.5*omc/a0; st.b1=omc/a0; st.b2=0.5*omc/a0; st.a1=-2*cw/a0; st.a2=(1-al)/a0; }
  else if (type === 'hp') { const opc = 1+cw; st.b0=0.5*opc/a0; st.b1=-opc/a0; st.b2=0.5*opc/a0; st.a1=-2*cw/a0; st.a2=(1-al)/a0; }
  else { st.b0=(1-al)/a0; st.b1=-2*cw/a0; st.b2=1; st.a1=-2*cw/a0; st.a2=(1-al)/a0; }
}
function srSetHS(st, fc, gDb, sr) {
  if (Math.abs(gDb) < 1e-4) { st.b0=1;st.b1=0;st.b2=0;st.a1=0;st.a2=0; return; }
  const f = srClamp(fc, 200, sr*0.45), w0 = (2*Math.PI*f)/sr, cw = Math.cos(w0), al = Math.sin(w0)*0.7071067811865475;
  const A = Math.pow(10, gDb/40), tsa = 2*Math.sqrt(A)*al, a0 = (A+1)-(A-1)*cw+tsa;
  st.b0=(A*((A+1)+(A-1)*cw+tsa))/a0; st.b1=(-2*A*((A-1)+(A+1)*cw))/a0; st.b2=(A*((A+1)+(A-1)*cw-tsa))/a0;
  st.a1=(2*((A-1)-(A+1)*cw))/a0; st.a2=((A+1)-(A-1)*cw-tsa)/a0;
}
function srSetNotch(st, fc, q, sr) {
  const f = srClamp(fc, 15, sr*0.47), w0 = (2*Math.PI*f)/sr, cw = Math.cos(w0), al = Math.sin(w0)/(2*Math.max(0.5, q)), a0 = 1+al;
  st.b0=1/a0; st.b1=-2*cw/a0; st.b2=1/a0; st.a1=-2*cw/a0; st.a2=(1-al)/a0;
}
function srTubeShape(x, k, bias, circuit) {
  const norm = Math.tanh(k) || 1;
  if (circuit === 1) {
    const xb = x + bias*0.12;
    return 0.8*(Math.tanh(k*1.25*xb)/(Math.tanh(k*1.25)||1)) + 0.2*Math.tanh(k*0.6*x*x*x);
  }
  if (circuit === 2) {
    const xb = x + bias*0.3 + 0.12*x*x;
    return Math.tanh(k*0.85*xb)/(Math.tanh(k*0.85)||1);
  }
  const asym = x >= 0 ? x*(1 + 0.28*Math.min(1, k*0.1)) : x*(1 - 0.14*Math.min(1, k*0.1));
  return Math.tanh(k*(asym + bias*0.25))/norm;
}
function srCheby(x, h2, h3, h4, h5) {
  const xc = srClamp(x, -1.5, 1.5), x2 = xc*xc, x3 = x2*xc, x4 = x2*x2, x5 = x4*xc;
  const added = 0.25*(h2*(2*x2) + h3*(4*x3 - 3*xc) + h4*(8*x4 - 8*x2) + h5*(16*x5 - 20*x3 + 5*xc));
  return Math.tanh(xc + added);
}
function srClip(x, th, knee, asym) {
  const pT = th*(1 + asym*0.4), nT = th*(1 - asym*0.4);
  if (knee <= 0.01) return x > pT ? pT : x < -nT ? -nT : x;
  const lim = x >= 0 ? pT : nT, ax = Math.abs(x), ks = lim*(1 - knee*0.65);
  if (ax <= ks) return x;
  const sp = Math.max(1e-6, lim - ks), sh = ks + sp*Math.tanh((ax - ks)/sp);
  return x >= 0 ? sh : -sh;
}
function srFft(re, im, inv) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1; for (; j & bit; bit >>= 1) j ^= bit; j ^= bit;
    if (i < j) { let t=re[i]; re[i]=re[j]; re[j]=t; t=im[i]; im[i]=im[j]; im[j]=t; }
  }
  const sgn = inv ? 1 : -1;
  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1, ang = (sgn*2*Math.PI)/len, wR = Math.cos(ang), wI = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cR = 1, cI = 0;
      for (let j = 0; j < half; j++) {
        const uR = re[i+j], uI = im[i+j];
        const vR = re[i+j+half]*cR - im[i+j+half]*cI, vI = re[i+j+half]*cI + im[i+j+half]*cR;
        re[i+j]=uR+vR; im[i+j]=uI+vI; re[i+j+half]=uR-vR; im[i+j+half]=uI-vI;
        const nR = cR*wR - cI*wI; cI = cR*wI + cI*wR; cR = nR;
      }
    }
  }
  if (inv) { const k = 1/n; for (let i = 0; i < n; i++) { re[i]*=k; im[i]*=k; } }
}

class TubeSim64Processor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.sr = sampleRate; this.tone = srMakeBq();
    this.dcX1L=0; this.dcY1L=0; this.dcX1R=0; this.dcY1R=0; this.pL=0; this.pR=0; this.sagEnv=0;
    this.enabled=false; this.circuit=0; this.k=3; this.bias=0.12; this.sag=0.2; this.wet=0.65;
    this.port.onmessage = (e) => {
      const m = e.data; if (!m || m.type !== 'params') return;
      this.enabled = Boolean(m.enabled);
      this.circuit = srClamp(Math.round(m.circuit ?? 0), 0, 2);
      this.k = 0.5 + srClamp(m.drive ?? 24, 0, 100)*0.12;
      this.bias = srClamp(m.bias ?? 12, -50, 50)*0.01;
      this.sag = srClamp(m.sag ?? 20, 0, 100)*0.01;
      this.wet = srClamp(m.mix ?? 65, 0, 100)*0.01;
      srSetHS(this.tone, 3200, srClamp(m.tone ?? 0.8, -6, 6), this.sr);
    };
  }
  process(inputs, outputs) {
    const ib = inputs[0], ob = outputs[0];
    if (!ib || !ib[0] || !ob || !ob[0]) return true;
    const iL = ib[0], iR = ib[1] || iL, oL = ob[0], oR = ob[1] || ob[0], len = oL.length;
    if (!this.enabled) { oL.set(iL); if (ob[1]) oR.set(iR); return true; }
    const dcR = 1 - (2*Math.PI*10)/this.sr, sagAtk = Math.exp(-1/(0.015*this.sr)), sagRel = Math.exp(-1/(0.14*this.sr)), dry = 1 - this.wet;
    for (let i = 0; i < len; i++) {
      const xL = iL[i], xR = iR[i], pk = Math.max(Math.abs(xL), Math.abs(xR));
      const sc = pk > this.sagEnv ? sagAtk : sagRel; this.sagEnv = sc*this.sagEnv + (1-sc)*pk;
      const dB = this.bias - this.sag*this.sagEnv*0.35, dG = 1/(1 + this.sag*this.sagEnv*0.35);
      const mL = 0.5*(this.pL + xL), mR = 0.5*(this.pR + xR); this.pL = xL; this.pR = xR;
      const sL = 0.5*(srTubeShape(mL*dG, this.k, dB, this.circuit) + srTubeShape(xL*dG, this.k, dB, this.circuit));
      const sR = 0.5*(srTubeShape(mR*dG, this.k, dB, this.circuit) + srTubeShape(xR*dG, this.k, dB, this.circuit));
      const dL = sL - this.dcX1L + dcR*this.dcY1L; this.dcX1L = sL; this.dcY1L = dL;
      const dR = sR - this.dcX1R + dcR*this.dcY1R; this.dcX1R = sR; this.dcY1R = dR;
      oL[i] = dry*xL + this.wet*srStepL(this.tone, dL);
      if (ob[1]) oR[i] = dry*xR + this.wet*srStepR(this.tone, dR);
    }
    return true;
  }
}

class HarmonicDist64Processor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.sr = sampleRate; this.pL=0; this.pR=0; this.dcX1L=0; this.dcY1L=0; this.dcX1R=0; this.dcY1R=0;
    this.enabled=false; this.drv=1; this.inv=1; this.h2=0.25; this.h3=0.15; this.h4=0; this.h5=0; this.wet=0.5;
    this.port.onmessage = (e) => {
      const m = e.data; if (!m || m.type !== 'params') return;
      this.enabled = Boolean(m.enabled);
      this.drv = Math.pow(10, srClamp(m.drive ?? 3, 0, 18)/20);
      this.inv = 1/Math.max(1, Math.sqrt(this.drv));
      this.h2 = srClamp(m.h2 ?? 25, 0, 100)*0.01;
      this.h3 = srClamp(m.h3 ?? 15, 0, 100)*0.01;
      this.h4 = srClamp(m.h4 ?? 0, 0, 100)*0.01;
      this.h5 = srClamp(m.h5 ?? 0, 0, 100)*0.01;
      this.wet = srClamp(m.mix ?? 50, 0, 100)*0.01;
    };
  }
  process(inputs, outputs) {
    const ib = inputs[0], ob = outputs[0];
    if (!ib || !ib[0] || !ob || !ob[0]) return true;
    const iL = ib[0], iR = ib[1] || iL, oL = ob[0], oR = ob[1] || ob[0], len = oL.length;
    if (!this.enabled) { oL.set(iL); if (ob[1]) oR.set(iR); return true; }
    const dcR = 1 - (2*Math.PI*10)/this.sr, dry = 1 - this.wet;
    for (let i = 0; i < len; i++) {
      const xL = iL[i], xR = iR[i], mL = 0.5*(this.pL+xL), mR = 0.5*(this.pR+xR); this.pL=xL; this.pR=xR;
      const sL = 0.5*(srCheby(mL*this.drv, this.h2, this.h3, this.h4, this.h5) + srCheby(xL*this.drv, this.h2, this.h3, this.h4, this.h5))*this.inv;
      const sR = 0.5*(srCheby(mR*this.drv, this.h2, this.h3, this.h4, this.h5) + srCheby(xR*this.drv, this.h2, this.h3, this.h4, this.h5))*this.inv;
      const dL = sL - this.dcX1L + dcR*this.dcY1L; this.dcX1L=sL; this.dcY1L=dL;
      const dR = sR - this.dcX1R + dcR*this.dcY1R; this.dcX1R=sR; this.dcY1R=dR;
      oL[i] = dry*xL + this.wet*dL; if (ob[1]) oR[i] = dry*xR + this.wet*dR;
    }
    return true;
  }
}

class HardClip64Processor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.sr = sampleRate; this.pL=0; this.pR=0; this.dcX1L=0; this.dcY1L=0; this.dcX1R=0; this.dcY1R=0;
    this.enabled=false; this.th=0.707; this.drv=1; this.knee=0; this.asym=0; this.outG=1; this.wet=1;
    this.port.onmessage = (e) => {
      const m = e.data; if (!m || m.type !== 'params') return;
      this.enabled = Boolean(m.enabled);
      this.th = Math.pow(10, srClamp(m.threshold ?? -3, -24, 0)/20);
      this.drv = Math.pow(10, srClamp(m.drive ?? 3, 0, 24)/20);
      this.knee = srClamp(m.knee ?? 0, 0, 100)*0.01;
      this.asym = srClamp(m.asymmetry ?? 0, -50, 50)*0.01;
      this.outG = Math.pow(10, srClamp(m.output ?? 0, -12, 6)/20);
      this.wet = srClamp(m.mix ?? 100, 0, 100)*0.01;
    };
  }
  process(inputs, outputs) {
    const ib = inputs[0], ob = outputs[0];
    if (!ib || !ib[0] || !ob || !ob[0]) return true;
    const iL = ib[0], iR = ib[1] || iL, oL = ob[0], oR = ob[1] || ob[0], len = oL.length;
    if (!this.enabled) { oL.set(iL); if (ob[1]) oR.set(iR); return true; }
    const dcR = 1 - (2*Math.PI*10)/this.sr, dry = 1 - this.wet;
    for (let i = 0; i < len; i++) {
      const xL = iL[i], xR = iR[i];
      let aL = 0, aR = 0;
      for (let k = 1; k <= 4; k++) {
        const t = k*0.25;
        aL += srClip((this.pL + (xL - this.pL)*t)*this.drv, this.th, this.knee, this.asym);
        aR += srClip((this.pR + (xR - this.pR)*t)*this.drv, this.th, this.knee, this.asym);
      }
      this.pL = xL; this.pR = xR;
      let yL = aL*0.25*this.outG, yR = aR*0.25*this.outG;
      if (Math.abs(this.asym) > 1e-4) {
        const dL = yL - this.dcX1L + dcR*this.dcY1L; this.dcX1L=yL; this.dcY1L=dL; yL=dL;
        const dR = yR - this.dcX1R + dcR*this.dcY1R; this.dcX1R=yR; this.dcY1R=dR; yR=dR;
      }
      oL[i] = dry*xL + this.wet*yL; if (ob[1]) oR[i] = dry*xR + this.wet*yR;
    }
    return true;
  }
}

class BassExtender64Processor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.sr = sampleRate;
    this.lp1=srMakeBq(); this.lp2=srMakeBq(); this.bpH=srMakeBq(); this.bpL=srMakeBq(); this.tHp=srMakeBq();
    this.dcX1L=0; this.dcY1L=0; this.dcX1R=0; this.dcY1R=0;
    this.enabled=false; this.inten=0.45; this.subD=0; this.useT=false;
    this.port.onmessage = (e) => {
      const m = e.data; if (!m || m.type !== 'params') return;
      this.enabled = Boolean(m.enabled);
      const fc = srClamp(m.cutoff ?? 90, 40, 180);
      srSetBw2(this.lp1, 'lp', fc, this.sr); srSetBw2(this.lp2, 'lp', fc, this.sr);
      srSetBw2(this.bpH, 'hp', fc*1.05, this.sr); srSetBw2(this.bpL, 'lp', srClamp(fc*3.4, 150, 900), this.sr);
      this.inten = srClamp(m.intensity ?? 45, 0, 100)*0.01;
      this.subD = Math.pow(10, srClamp(m.subGain ?? 0, -12, 12)/20) - 1;
      const th = m.tightHpf ?? 28; this.useT = th > 22;
      if (this.useT) srSetBw2(this.tHp, 'hp', srClamp(th, 22, 80), this.sr);
    };
  }
  process(inputs, outputs) {
    const ib = inputs[0], ob = outputs[0];
    if (!ib || !ib[0] || !ob || !ob[0]) return true;
    const iL = ib[0], iR = ib[1] || iL, oL = ob[0], oR = ob[1] || ob[0], len = oL.length;
    if (!this.enabled) { oL.set(iL); if (ob[1]) oR.set(iR); return true; }
    const dcR = 1 - (2*Math.PI*18)/this.sr;
    for (let i = 0; i < len; i++) {
      const bL = this.useT ? srStepL(this.tHp, iL[i]) : iL[i];
      const bR = this.useT ? srStepR(this.tHp, iR[i]) : iR[i];
      const sL = srStepL(this.lp2, srStepL(this.lp1, bL));
      const sR = srStepR(this.lp2, srStepR(this.lp1, bR));
      const rL = Math.abs(sL)*1.15 + 0.35*Math.tanh(sL*3);
      const rR = Math.abs(sR)*1.15 + 0.35*Math.tanh(sR*3);
      const dL = rL - this.dcX1L + dcR*this.dcY1L; this.dcX1L=rL; this.dcY1L=dL;
      const dR = rR - this.dcX1R + dcR*this.dcY1R; this.dcX1R=rR; this.dcY1R=dR;
      const hL = srStepL(this.bpL, srStepL(this.bpH, dL));
      const hR = srStepR(this.bpL, srStepR(this.bpH, dR));
      oL[i] = bL + sL*this.subD + hL*this.inten*1.4;
      if (ob[1]) oR[i] = bR + sR*this.subD + hR*this.inten*1.4;
    }
    return true;
  }
}

class MbSat64Processor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.sr = sampleRate;
    this.lp1a=srMakeBq(); this.lp1b=srMakeBq(); this.hp1a=srMakeBq(); this.hp1b=srMakeBq();
    this.lp2a=srMakeBq(); this.lp2b=srMakeBq(); this.hp2a=srMakeBq(); this.hp2b=srMakeBq(); this.apL=srMakeBq();
    this.enabled=false; this.kL=0; this.kM=0; this.kH=0; this.gL=1; this.gM=1; this.gH=1; this.wet=1;
    this.port.onmessage = (e) => {
      const m = e.data; if (!m || m.type !== 'params') return;
      this.enabled = Boolean(m.enabled);
      const f1 = srClamp(m.xoverLow ?? 200, 80, 600), f2 = srClamp(Math.max(f1*2, m.xoverHigh ?? 3200), 1000, 10000);
      srSetBw2(this.lp1a,'lp',f1,this.sr); srSetBw2(this.lp1b,'lp',f1,this.sr);
      srSetBw2(this.hp1a,'hp',f1,this.sr); srSetBw2(this.hp1b,'hp',f1,this.sr);
      srSetBw2(this.lp2a,'lp',f2,this.sr); srSetBw2(this.lp2b,'lp',f2,this.sr);
      srSetBw2(this.hp2a,'hp',f2,this.sr); srSetBw2(this.hp2b,'hp',f2,this.sr);
      srSetBw2(this.apL,'ap',f2,this.sr);
      this.kL = srClamp(m.driveLow ?? 25, 0, 100)*0.08;
      this.kM = srClamp(m.driveMid ?? 20, 0, 100)*0.08;
      this.kH = srClamp(m.driveHigh ?? 15, 0, 100)*0.08;
      this.gL = Math.pow(10, srClamp(m.gainLow ?? 0, -12, 12)/20);
      this.gM = Math.pow(10, srClamp(m.gainMid ?? 0, -12, 12)/20);
      this.gH = Math.pow(10, srClamp(m.gainHigh ?? 0, -12, 12)/20);
      this.wet = srClamp(m.mix ?? 100, 0, 100)*0.01;
    };
  }
  process(inputs, outputs) {
    const ib = inputs[0], ob = outputs[0];
    if (!ib || !ib[0] || !ob || !ob[0]) return true;
    const iL = ib[0], iR = ib[1] || iL, oL = ob[0], oR = ob[1] || ob[0], len = oL.length;
    if (!this.enabled) { oL.set(iL); if (ob[1]) oR.set(iR); return true; }
    const nL = this.kL>1e-4?1/Math.tanh(this.kL):1, nM = this.kM>1e-4?1/Math.tanh(this.kM):1, nH = this.kH>1e-4?1/Math.tanh(this.kH):1;
    const dry = 1 - this.wet;
    for (let i = 0; i < len; i++) {
      const xL = iL[i], xR = iR[i];
      const lL = srStepL(this.apL, srStepL(this.lp1b, srStepL(this.lp1a, xL)));
      const h1L = srStepL(this.hp1b, srStepL(this.hp1a, xL));
      const mL = srStepL(this.lp2b, srStepL(this.lp2a, h1L));
      const hL = srStepL(this.hp2b, srStepL(this.hp2a, h1L));
      const yL = (this.kL>1e-4?Math.tanh(lL*this.kL)*nL:lL)*this.gL + (this.kM>1e-4?Math.tanh(mL*this.kM)*nM:mL)*this.gM + (this.kH>1e-4?Math.tanh(hL*this.kH)*nH:hL)*this.gH;
      oL[i] = dry*xL + this.wet*yL;
      if (ob[1]) {
        const lR = srStepR(this.apL, srStepR(this.lp1b, srStepR(this.lp1a, xR)));
        const h1R = srStepR(this.hp1b, srStepR(this.hp1a, xR));
        const mR = srStepR(this.lp2b, srStepR(this.lp2a, h1R));
        const hR = srStepR(this.hp2b, srStepR(this.hp2a, h1R));
        const yR = (this.kL>1e-4?Math.tanh(lR*this.kL)*nL:lR)*this.gL + (this.kM>1e-4?Math.tanh(mR*this.kM)*nM:mR)*this.gM + (this.kH>1e-4?Math.tanh(hR*this.kH)*nH:hR)*this.gH;
        oR[i] = dry*xR + this.wet*yR;
      }
    }
    return true;
  }
}

class HumRemover64Processor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.sr = sampleRate;
    this.ns = Array.from({ length: 10 }, () => srMakeBq());
    this.enabled = false; this.cnt = 6; this.depth = 1;
    this.port.onmessage = (e) => {
      const m = e.data; if (!m || m.type !== 'params') return;
      this.enabled = Boolean(m.enabled);
      const base = ((m.mains ?? 1) >= 0.5 ? 60 : 50) + srClamp(m.fine ?? 0, -2, 2);
      this.cnt = srClamp(Math.round(m.harmonics ?? 6), 1, 10);
      const q = srClamp(m.q ?? 35, 10, 80);
      this.depth = srClamp(m.depth ?? 100, 0, 100)*0.01;
      for (let h = 0; h < this.cnt; h++) srSetNotch(this.ns[h], base*(h+1), q, this.sr);
    };
  }
  process(inputs, outputs) {
    const ib = inputs[0], ob = outputs[0];
    if (!ib || !ib[0] || !ob || !ob[0]) return true;
    const iL = ib[0], iR = ib[1] || iL, oL = ob[0], oR = ob[1] || ob[0], len = oL.length;
    if (!this.enabled) { oL.set(iL); if (ob[1]) oR.set(iR); return true; }
    const dry = 1 - this.depth;
    for (let i = 0; i < len; i++) {
      let l = iL[i], r = iR[i];
      for (let h = 0; h < this.cnt; h++) { l = srStepL(this.ns[h], l); r = srStepR(this.ns[h], r); }
      oL[i] = dry*iL[i] + this.depth*l; if (ob[1]) oR[i] = dry*iR[i] + this.depth*r;
    }
    return true;
  }
}

class ClickRemover64Processor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.mask = 127; this.delay = 40;
    this.rL = new Float32Array(128); this.rR = new Float32Array(128);
    this.wPos = 0; this.flL = 1e-4; this.flR = 1e-4;
    this.enabled = false; this.thM = 10.4; this.maxW = 8; this.str = 1; this.act = 0; this.mCnt = 0;
    this.port.onmessage = (e) => {
      const m = e.data; if (!m || m.type !== 'params') return;
      this.enabled = Boolean(m.enabled);
      this.thM = 20 - srClamp(m.sensitivity ?? 60, 0, 100)*0.16;
      this.maxW = srClamp(Math.round(m.maxWidth ?? 8), 1, 16);
      this.str = srClamp(m.strength ?? 100, 0, 100)*0.01;
    };
  }
  repCh(ring, isL) {
    const mask = this.mask, ip = (this.wPos - this.delay + 18) & mask;
    const xm2 = ring[(ip-2)&mask], xm1 = ring[(ip-1)&mask], x0 = ring[ip], xp1 = ring[(ip+1)&mask];
    const d2 = Math.abs(x0 - 0.5*(xm1+xp1)), fl = isL ? this.flL : this.flR, th = Math.max(0.004, fl*this.thM);
    if (d2 > th) {
      let w = 1;
      for (let j = 1; j < this.maxW; j++) {
        const p = (ip+j)&mask;
        if (Math.abs(ring[p] - 0.5*(ring[(p-1)&mask]+ring[(p+1)&mask])) > th*0.45) w = j+1; else break;
      }
      const a0 = xm1, a1 = ring[(ip+w)&mask], m0 = (xm1-xm2)*(w+1), m1 = (ring[(ip+w+1)&mask]-a1)*(w+1);
      let md = 0;
      for (let k = 0; k < w; k++) {
        const t = (k+1)/(w+1), t2 = t*t, t3 = t2*t;
        const rep = (2*t3-3*t2+1)*a0 + (t3-2*t2+t)*m0 + (-2*t3+3*t2)*a1 + (t3-t2)*m1;
        const idx = (ip+k)&mask, orig = ring[idx], bl = orig + (rep - orig)*this.str;
        ring[idx] = bl; const dl = Math.abs(orig - bl); if (dl > md) md = dl;
      }
      return md;
    }
    const nf = fl*0.992 + d2*0.008; if (isL) this.flL = nf; else this.flR = nf; return 0;
  }
  process(inputs, outputs) {
    const ib = inputs[0], ob = outputs[0];
    if (!ib || !ib[0] || !ob || !ob[0]) return true;
    const iL = ib[0], iR = ib[1] || iL, oL = ob[0], oR = ob[1] || ob[0], len = oL.length;
    if (!this.enabled) { oL.set(iL); if (ob[1]) oR.set(iR); this.act = 0; return true; }
    let pk = 0;
    for (let i = 0; i < len; i++) {
      this.rL[this.wPos] = iL[i]; this.rR[this.wPos] = iR[i];
      const dL = this.repCh(this.rL, true), dR = this.repCh(this.rR, false);
      if (dL > pk) pk = dL; if (dR > pk) pk = dR;
      const rP = (this.wPos - this.delay) & this.mask;
      oL[i] = this.rL[rP]; if (ob[1]) oR[i] = this.rR[rP];
      this.wPos = (this.wPos + 1) & this.mask;
    }
    const a = pk > 1e-4 ? srClamp(pk*12, 0, 12) : 0;
    this.act = Math.max(a, this.act*0.85);
    if (++this.mCnt >= 6) { this.mCnt = 0; this.port.postMessage({ type: 'gr', grDb: this.act }); }
    return true;
  }
}

class ClipRestorer64Processor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.mask = 255; this.delay = 72;
    this.rL = new Float32Array(256); this.rR = new Float32Array(256);
    this.wPos = 0; this.runL = 0; this.runR = 0;
    this.enabled = false; this.th = 0.94; this.hr = 0.707; this.str = 1; this.act = 0; this.mCnt = 0;
    this.port.onmessage = (e) => {
      const m = e.data; if (!m || m.type !== 'params') return;
      this.enabled = Boolean(m.enabled);
      this.th = Math.pow(10, srClamp(m.threshold ?? -0.5, -6, 0)/20)*0.995;
      this.hr = Math.pow(10, -srClamp(m.headroom ?? 3, 0, 6)/20);
      this.str = srClamp(m.strength ?? 100, 0, 100)*0.01;
    };
  }
  stepClip(ring, smp, isL) {
    const mask = this.mask, isC = Math.abs(smp) >= this.th;
    let run = isL ? this.runL : this.runR, boost = 0;
    if (isC && run < 48) { run++; }
    else if (run >= 2) {
      const sP = (this.wPos - run)&mask, pre1 = ring[(sP-1)&mask], pre2 = ring[(sP-2)&mask];
      const m0 = (pre1-pre2)*(run+1), es = smp - ring[(this.wPos-1)&mask];
      const m1 = (Math.abs(es)>1e-4 ? es : -(pre1-pre2))*(run+1), sgn = ring[sP]>=0?1:-1;
      for (let k = 0; k < run; k++) {
        const t = (k+1)/(run+1), t2 = t*t, t3 = t2*t;
        let rec = (2*t3-3*t2+1)*pre1 + (t3-2*t2+t)*m0 + (-2*t3+3*t2)*smp + (t3-t2)*m1;
        const idx = (sP+k)&mask, orig = ring[idx];
        rec = sgn>0 ? srClamp(rec, orig, this.th*2) : srClamp(rec, -this.th*2, orig);
        const bl = orig + (rec-orig)*this.str; ring[idx] = bl;
        const b = Math.abs(bl) - Math.abs(orig); if (b > boost) boost = b;
      }
      run = isC ? 1 : 0;
    } else { run = isC ? 1 : 0; }
    if (isL) this.runL = run; else this.runR = run; return boost;
  }
  process(inputs, outputs) {
    const ib = inputs[0], ob = outputs[0];
    if (!ib || !ib[0] || !ob || !ob[0]) return true;
    const iL = ib[0], iR = ib[1] || iL, oL = ob[0], oR = ob[1] || ob[0], len = oL.length;
    if (!this.enabled) { oL.set(iL); if (ob[1]) oR.set(iR); this.act = 0; return true; }
    let mb = 0;
    for (let i = 0; i < len; i++) {
      this.rL[this.wPos] = iL[i]; this.rR[this.wPos] = iR[i];
      const bL = this.stepClip(this.rL, iL[i], true), bR = this.stepClip(this.rR, iR[i], false);
      if (bL > mb) mb = bL; if (bR > mb) mb = bR;
      const rP = (this.wPos - this.delay) & this.mask;
      oL[i] = this.rL[rP]*this.hr; if (ob[1]) oR[i] = this.rR[rP]*this.hr;
      this.wPos = (this.wPos + 1) & this.mask;
    }
    const a = mb > 1e-4 ? srClamp(mb*16, 0, 12) : 0;
    this.act = Math.max(a, this.act*0.88);
    if (++this.mCnt >= 6) { this.mCnt = 0; this.port.postMessage({ type: 'gr', grDb: this.act }); }
    return true;
  }
}

class NoiseReduction64Processor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.N = 512; this.hop = 128; this.bins = 257;
    this.win = new Float32Array(512);
    for (let i = 0; i < 512; i++) this.win[i] = 0.5*(1 - Math.cos((2*Math.PI*i)/512));
    this.inL = new Float32Array(512); this.inR = new Float32Array(512);
    this.olaL = new Float32Array(512); this.olaR = new Float32Array(512);
    this.outL = new Float32Array(128); this.outR = new Float32Array(128);
    this.re = new Float32Array(512); this.im = new Float32Array(512);
    this.sgL = new Float32Array(257).fill(1); this.sgR = new Float32Array(257).fill(1);
    this.hp = 0; this.enabled = false; this.flPsd = 1e-4; this.minG = 0.2; this.sm = 0.6; this.tilt = 0; this.mCnt = 0;
    this.port.onmessage = (e) => {
      const m = e.data; if (!m || m.type !== 'params') return;
      this.enabled = Boolean(m.enabled);
      const ra = Math.pow(10, srClamp(m.threshold ?? -42, -75, -10)/20);
      this.flPsd = ra*ra*(512*0.375);
      this.minG = Math.pow(10, -srClamp(m.reduction ?? 14, 0, 36)/20);
      this.sm = srClamp(m.smoothing ?? 60, 0, 95)*0.01;
      this.tilt = srClamp(m.tilt ?? 0, -6, 6);
    };
  }
  runCh(inB, ola, outH, sg) {
    const N = 512, hop = 128, re = this.re, im = this.im;
    for (let i = 0; i < N; i++) { re[i] = inB[i]*this.win[i]; im[i] = 0; }
    srFft(re, im, false);
    let gs = 0; const s = this.sm, is = 1 - s, mg = this.minG;
    for (let k = 0; k < 257; k++) {
      const tm = Math.pow(10, (this.tilt*(k/256 - 0.5))/10), np = this.flPsd*tm;
      const ms = re[k]*re[k] + im[k]*im[k];
      let g = ms > 1e-18 ? (ms - np)/ms : mg;
      if (g < mg) g = mg; else if (g > 1) g = 1;
      const v = s*sg[k] + is*g; sg[k] = v; gs += v;
      re[k] *= v; im[k] *= v;
      if (k > 0 && k < 256) { re[N-k] *= v; im[N-k] *= v; }
    }
    srFft(re, im, true);
    const cn = 1/1.5;
    for (let i = 0; i < N; i++) ola[i] += re[i]*this.win[i]*cn;
    for (let i = 0; i < hop; i++) outH[i] = ola[i];
    ola.copyWithin(0, hop); ola.fill(0, N - hop);
    return -20*Math.log10(Math.max(1e-4, gs/257));
  }
  process(inputs, outputs) {
    const ib = inputs[0], ob = outputs[0];
    if (!ib || !ib[0] || !ob || !ob[0]) return true;
    const iL = ib[0], iR = ib[1] || iL, oL = ob[0], oR = ob[1] || ob[0], len = oL.length;
    if (!this.enabled) { oL.set(iL); if (ob[1]) oR.set(iR); return true; }
    for (let i = 0; i < len; i++) {
      this.inL[384 + this.hp] = iL[i]; this.inR[384 + this.hp] = iR[i];
      oL[i] = this.outL[this.hp]; if (ob[1]) oR[i] = this.outR[this.hp];
      if (++this.hp >= 128) {
        const gL = this.runCh(this.inL, this.olaL, this.outL, this.sgL);
        const gR = this.runCh(this.inR, this.olaR, this.outR, this.sgR);
        this.inL.copyWithin(0, 128); this.inR.copyWithin(0, 128); this.hp = 0;
        if (++this.mCnt >= 3) { this.mCnt = 0; this.port.postMessage({ type: 'gr', grDb: 0.5*(gL+gR) }); }
      }
    }
    return true;
  }
}

registerProcessor('acoustic-tube-sim64', TubeSim64Processor);
registerProcessor('acoustic-harmonic-dist64', HarmonicDist64Processor);
registerProcessor('acoustic-hard-clip64', HardClip64Processor);
registerProcessor('acoustic-bass-extender64', BassExtender64Processor);
registerProcessor('acoustic-mb-sat64', MbSat64Processor);
registerProcessor('acoustic-hum-remover64', HumRemover64Processor);
registerProcessor('acoustic-click-remover64', ClickRemover64Processor);
registerProcessor('acoustic-clip-restorer64', ClipRestorer64Processor);
registerProcessor('acoustic-noise-reduction64', NoiseReduction64Processor);
`;
}
