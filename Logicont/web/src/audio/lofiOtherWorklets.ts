import { clamp } from './biquadMath';

// Fast deterministic PRNG (xorshift32 -> [-1, 1]) safe for AudioWorklet & unit verification
class FastRng {
  private s: number;
  constructor(seed = 0x12345678) {
    this.s = seed | 0 || 1;
  }
  public next01(): number {
    let x = this.s;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.s = x | 0;
    return ((x >>> 0) & 0x7fffffff) / 0x80000000;
  }
  public nextBi(): number {
    return this.next01() * 2.0 - 1.0;
  }
}

interface BqLo {
  b0: number; b1: number; b2: number; a1: number; a2: number;
  x1L: number; x2L: number; y1L: number; y2L: number;
  x1R: number; x2R: number; y1R: number; y2R: number;
}

function makeBqLo(): BqLo {
  return { b0: 1, b1: 0, b2: 0, a1: 0, a2: 0, x1L: 0, x2L: 0, y1L: 0, y2L: 0, x1R: 0, x2R: 0, y1R: 0, y2R: 0 };
}
function stepBqLoL(st: BqLo, x: number): number {
  const y = st.b0 * x + st.b1 * st.x1L + st.b2 * st.x2L - st.a1 * st.y1L - st.a2 * st.y2L;
  st.x2L = st.x1L; st.x1L = x; st.y2L = st.y1L; st.y1L = y;
  return y;
}
function stepBqLoR(st: BqLo, x: number): number {
  const y = st.b0 * x + st.b1 * st.x1R + st.b2 * st.x2R - st.a1 * st.y1R - st.a2 * st.y2R;
  st.x2R = st.x1R; st.x1R = x; st.y2R = st.y1R; st.y1R = y;
  return y;
}
function setBqLo(st: BqLo, kind: 'lp' | 'hp' | 'bp', fc: number, q: number, sr: number): void {
  const f = clamp(fc, 15, sr * 0.46);
  const w0 = (2 * Math.PI * f) / sr;
  const cw = Math.cos(w0);
  const sw = Math.sin(w0);
  const al = sw / (2 * Math.max(0.2, q));
  const a0 = 1 + al;
  if (kind === 'lp') {
    const omc = 1 - cw;
    st.b0 = (0.5 * omc) / a0; st.b1 = omc / a0; st.b2 = (0.5 * omc) / a0;
  } else if (kind === 'hp') {
    const opc = 1 + cw;
    st.b0 = (0.5 * opc) / a0; st.b1 = -opc / a0; st.b2 = (0.5 * opc) / a0;
  } else {
    st.b0 = al / a0; st.b1 = 0; st.b2 = -al / a0;
  }
  st.a1 = (-2 * cw) / a0;
  st.a2 = (1 - al) / a0;
}

function readCubicLo(buf: Float32Array, mask: number, wPos: number, d: number): number {
  const dd = d < 0 ? 0 : d;
  const di = Math.floor(dd);
  const fr = dd - di;
  if (fr < 1e-6) return buf[(wPos - di) & mask];
  const xm1 = buf[(wPos - di + 1) & mask];
  const x0 = buf[(wPos - di) & mask];
  const x1 = buf[(wPos - di - 1) & mask];
  const x2 = buf[(wPos - di - 2) & mask];
  const c1 = 0.5 * (x1 - xm1);
  const c2 = xm1 - 2.5 * x0 + 2.0 * x1 - 0.5 * x2;
  const c3 = 0.5 * (x2 - xm1) + 1.5 * (x0 - x1);
  return ((c3 * fr + c2) * fr + c1) * fr + x0;
}

function polyBlep(t: number, dt: number): number {
  if (t < dt) {
    const u = t / dt;
    return u + u - u * u - 1.0;
  }
  if (t > 1.0 - dt) {
    const u = (t - 1.0) / dt;
    return u * u + u + u + 1.0;
  }
  return 0.0;
}

// ============================================================================
// 1. Cassette Artifacts (Wow/Flutter + Tape Hiss + Dropouts + Azimuth + Head Roll-off)
// ============================================================================
export class CassetteArtifactsCore64 {
  private readonly sr: number;
  private readonly mask: number;
  private readonly bufL: Float32Array;
  private readonly bufR: Float32Array;
  private readonly lpf = makeBqLo();
  private readonly hpf = makeBqLo();
  private readonly hissHpf = makeBqLo();
  private readonly rng = new FastRng(0x5a7e1123);
  private wPos = 0;
  private phWow = 0;
  private phFlut = 0;
  private dropGainL = 1;
  private dropGainR = 1;
  private dropTargetL = 1;
  private dropTargetR = 1;
  private dropCount = 0;

  private enabled = false;
  private wfAmt = 0.25;
  private hissLin = 0.002;
  private dropAmt = 0.2;
  private aziSmp = 0.4;
  private satK = 1.6;
  private wet = 1.0;

  constructor(sr: number) {
    this.sr = Math.max(8000, sr || 48000);
    let cap = 2048;
    while (cap < Math.ceil(0.04 * this.sr) + 64) cap <<= 1;
    this.mask = cap - 1;
    this.bufL = new Float32Array(cap);
    this.bufR = new Float32Array(cap);
    setBqLo(this.hpf, 'hp', 42, 0.707, this.sr);
    setBqLo(this.hissHpf, 'hp', 1400, 0.707, this.sr);
    this.setParams(true, 28, -54, 18, 20, 11500, 30, 100);
  }

  public setParams(
    enabled: boolean,
    wowFlutterPct: number,
    hissDb: number,
    dropoutsPct: number,
    azimuthUs: number,
    bandwidthHz: number,
    saturationPct: number,
    mixPct: number
  ): void {
    this.enabled = enabled;
    this.wfAmt = clamp(wowFlutterPct, 0, 100) * 0.01;
    this.hissLin = hissDb <= -83.5 ? 0 : Math.pow(10, clamp(hissDb, -84, -18) / 20);
    this.dropAmt = clamp(dropoutsPct, 0, 100) * 0.01;
    this.aziSmp = clamp(azimuthUs, -100, 100) * 1e-6 * this.sr;
    setBqLo(this.lpf, 'lp', clamp(bandwidthHz, 3500, 18000), 0.707, this.sr);
    this.satK = 0.8 + clamp(saturationPct, 0, 100) * 0.04;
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
      for (let i = 0; i < len; i++) { outL[i] = inL[i]; outR[i] = inR[i]; }
      return;
    }
    const baseSmp = 0.006 * this.sr;
    const wowDepth = this.wfAmt * 0.0028 * this.sr;
    const flutDepth = this.wfAmt * 0.00045 * this.sr;
    const wowInc = (2 * Math.PI * 0.65) / this.sr;
    const flutInc = (2 * Math.PI * 6.2) / this.sr;
    const satNorm = Math.tanh(this.satK) || 1;
    const dry = 1 - this.wet;

    for (let i = 0; i < len; i++) {
      this.bufL[this.wPos] = inL[i];
      this.bufR[this.wPos] = inR[i];

      const mod = Math.sin(this.phWow) * wowDepth + Math.sin(this.phFlut) * flutDepth;
      this.phWow += wowInc; if (this.phWow >= 2 * Math.PI) this.phWow -= 2 * Math.PI;
      this.phFlut += flutInc; if (this.phFlut >= 2 * Math.PI) this.phFlut -= 2 * Math.PI;

      const dL = clamp(baseSmp + mod, 2, this.mask - 4);
      const dR = clamp(baseSmp + mod + this.aziSmp, 2, this.mask - 4);
      let sL = readCubicLo(this.bufL, this.mask, this.wPos, dL);
      let sR = readCubicLo(this.bufR, this.mask, this.wPos, dR);
      this.wPos = (this.wPos + 1) & this.mask;

      // Occasional magnetic tape dropout envelope
      if (++this.dropCount >= 64) {
        this.dropCount = 0;
        if (this.dropAmt > 0.01 && this.rng.next01() < this.dropAmt * 0.035) {
          this.dropTargetL = 1.0 - this.dropAmt * (0.25 + 0.65 * this.rng.next01());
        } else {
          this.dropTargetL = 1.0;
        }
        if (this.dropAmt > 0.01 && this.rng.next01() < this.dropAmt * 0.035) {
          this.dropTargetR = 1.0 - this.dropAmt * (0.25 + 0.65 * this.rng.next01());
        } else {
          this.dropTargetR = 1.0;
        }
      }
      this.dropGainL += (this.dropTargetL - this.dropGainL) * 0.008;
      this.dropGainR += (this.dropTargetR - this.dropGainR) * 0.008;

      const hL = stepBqLoL(this.hissHpf, this.rng.nextBi()) * this.hissLin;
      const hR = stepBqLoR(this.hissHpf, this.rng.nextBi()) * this.hissLin;

      sL = Math.tanh((sL * this.dropGainL + hL) * this.satK) / satNorm;
      sR = Math.tanh((sR * this.dropGainR + hR) * this.satK) / satNorm;
      sL = stepBqLoL(this.lpf, stepBqLoL(this.hpf, sL));
      sR = stepBqLoR(this.lpf, stepBqLoR(this.hpf, sR));

      outL[i] = dry * inL[i] + this.wet * sL;
      outR[i] = dry * inR[i] + this.wet * sR;
    }
  }
}

// ============================================================================
// 2. Noise Blender (White / Pink / Brown / Blue Colored Noise Generator & Blender)
// ============================================================================
export class NoiseBlenderCore64 {
  private readonly sr: number;
  private readonly rng = new FastRng(0x9b1e3411);
  private readonly hp = makeBqLo();
  private readonly lp = makeBqLo();
  // Pink filter state (Paul Kellet) per channel
  private pL = new Float32Array(7);
  private pR = new Float32Array(7);
  private brL = 0; private brR = 0;
  private blL = 0; private blR = 0;
  private enabled = false;
  private color = 1; // 0=White, 1=Pink, 2=Brown, 3=Blue
  private level = 0.01;
  private width = 1.0;
  private dryGain = 1.0;
  private useHp = false;
  private useLp = false;

  constructor(sr: number) {
    this.sr = Math.max(8000, sr || 48000);
    this.setParams(true, 1, -40, 100, 20, 20000, 100);
  }

  public setParams(
    enabled: boolean,
    color: number,
    levelDb: number,
    stereoWidthPct: number,
    lowCutHz: number,
    highCutHz: number,
    dryLevelPct: number
  ): void {
    this.enabled = enabled;
    this.color = clamp(Math.round(color), 0, 3);
    this.level = Math.pow(10, clamp(levelDb, -72, -6) / 20);
    this.width = clamp(stereoWidthPct, 0, 100) * 0.01;
    this.dryGain = clamp(dryLevelPct, 0, 100) * 0.01;
    this.useHp = lowCutHz > 24;
    this.useLp = highCutHz < this.sr * 0.44;
    if (this.useHp) setBqLo(this.hp, 'hp', clamp(lowCutHz, 25, 2000), 0.707, this.sr);
    if (this.useLp) setBqLo(this.lp, 'lp', clamp(highCutHz, 500, this.sr * 0.45), 0.707, this.sr);
  }

  private sampleNoise(p: Float32Array, isL: boolean): number {
    const w = this.rng.nextBi();
    if (this.color === 0) return w * 0.58; // White (~0 dB RMS normalized)
    if (this.color === 1) {
      p[0] = 0.99886 * p[0] + w * 0.0555179;
      p[1] = 0.99332 * p[1] + w * 0.0750759;
      p[2] = 0.96900 * p[2] + w * 0.1538520;
      p[3] = 0.86650 * p[3] + w * 0.3104856;
      p[4] = 0.55000 * p[4] + w * 0.5329522;
      p[5] = -0.7616 * p[5] - w * 0.0168980;
      const out = (p[0] + p[1] + p[2] + p[3] + p[4] + p[5] + p[6] + w * 0.5362) * 0.16;
      p[6] = w * 0.115926;
      return out;
    }
    if (this.color === 2) {
      if (isL) { this.brL = clamp(this.brL * 0.99 + w * 0.14, -1.5, 1.5); return this.brL * 0.85; }
      this.brR = clamp(this.brR * 0.99 + w * 0.14, -1.5, 1.5);
      return this.brR * 0.85;
    }
    // Blue (+3..+6 dB/oct differentiator)
    if (isL) { const d = (w - this.blL) * 0.45; this.blL = w; return d; }
    const d = (w - this.blR) * 0.45; this.blR = w; return d;
  }

  public processBlock(
    inL: Float32Array | Float32Array,
    inR: Float32Array | Float32Array,
    outL: Float32Array | Float32Array,
    outR: Float32Array | Float32Array
  ): void {
    const len = inL.length;
    if (!this.enabled) {
      for (let i = 0; i < len; i++) { outL[i] = inL[i]; outR[i] = inR[i]; }
      return;
    }
    for (let i = 0; i < len; i++) {
      let nL = this.sampleNoise(this.pL, true);
      let nR = this.sampleNoise(this.pR, false);
      const mid = 0.5 * (nL + nR);
      const side = 0.5 * (nL - nR) * this.width;
      nL = mid + side;
      nR = mid - side;
      if (this.useHp) { nL = stepBqLoL(this.hp, nL); nR = stepBqLoR(this.hp, nR); }
      if (this.useLp) { nL = stepBqLoL(this.lp, nL); nR = stepBqLoR(this.lp, nR); }
      outL[i] = inL[i] * this.dryGain + nL * this.level;
      outR[i] = inR[i] * this.dryGain + nR * this.level;
    }
  }
}

// ============================================================================
// 3. Hum Generator (AC Mains 50/60 Hz Fundamental + Harmonic Buzz Synthesizer)
// ============================================================================
export class HumGeneratorCore64 {
  private readonly sr: number;
  private phase = 0;
  private enabled = false;
  private freq = 60.0;
  private level = 0.01;
  private buzz = 0.35;
  private spread = 0.3;
  private dryGain = 1.0;

  constructor(sr: number) {
    this.sr = Math.max(8000, sr || 48000);
    this.setParams(true, 1, -42, 35, 30, 100);
  }

  public setParams(
    enabled: boolean,
    mainsMode: number, // 0=50Hz, 1=60Hz
    levelDb: number,
    buzzPct: number,
    stereoSpreadPct: number,
    dryLevelPct: number
  ): void {
    this.enabled = enabled;
    this.freq = mainsMode >= 0.5 ? 60.0 : 50.0;
    this.level = Math.pow(10, clamp(levelDb, -72, -12) / 20);
    this.buzz = clamp(buzzPct, 0, 100) * 0.01;
    this.spread = clamp(stereoSpreadPct, 0, 100) * 0.01;
    this.dryGain = clamp(dryLevelPct, 0, 100) * 0.01;
  }

  public processBlock(
    inL: Float32Array | Float32Array,
    inR: Float32Array | Float32Array,
    outL: Float32Array | Float32Array,
    outR: Float32Array | Float32Array
  ): void {
    const len = inL.length;
    if (!this.enabled) {
      for (let i = 0; i < len; i++) { outL[i] = inL[i]; outR[i] = inR[i]; }
      return;
    }
    const inc = (2 * Math.PI * this.freq) / this.sr;
    const twoPi = 2 * Math.PI;
    const pOff = this.spread * 0.85;
    const b = this.buzz;
    const norm = 1.0 / (1.0 + b * 0.9);

    for (let i = 0; i < len; i++) {
      const pL = this.phase;
      const pR = this.phase + pOff;
      this.phase += inc;
      if (this.phase >= twoPi) this.phase -= twoPi;

      const hL = (
        Math.sin(pL) +
        b * (0.55 * Math.sin(2 * pL) + 0.35 * Math.sin(3 * pL) + 0.2 * Math.sin(4 * pL) + 0.14 * Math.sin(5 * pL) + 0.09 * Math.sin(6 * pL))
      ) * norm * this.level;
      const hR = (
        Math.sin(pR) +
        b * (0.55 * Math.sin(2 * pR) + 0.35 * Math.sin(3 * pR) + 0.2 * Math.sin(4 * pR) + 0.14 * Math.sin(5 * pR) + 0.09 * Math.sin(6 * pR))
      ) * norm * this.level;

      outL[i] = inL[i] * this.dryGain + hL;
      outR[i] = inR[i] * this.dryGain + hR;
    }
  }
}

// ============================================================================
// 4. Simple Jitter (Periodic + Stochastic Clock Timing Jitter Simulator)
// ============================================================================
export class SimpleJitterCore64 {
  private readonly sr: number;
  private readonly mask = 511;
  private readonly bufL = new Float32Array(512);
  private readonly bufR = new Float32Array(512);
  private readonly rng = new FastRng(0x31415926);
  private wPos = 0;
  private ph = 0;
  private randSmooth = 0;
  private enabled = false;
  private amountSmp = 0.5;
  private phInc = 0;
  private randMix = 0.4;
  private wet = 1.0;

  constructor(sr: number) {
    this.sr = Math.max(8000, sr || 48000);
    this.setParams(true, 60, 180, 40, 100);
  }

  public setParams(
    enabled: boolean,
    amountUs: number,
    rateHz: number,
    randomPct: number,
    mixPct: number
  ): void {
    this.enabled = enabled;
    this.amountSmp = clamp(amountUs, 0, 500) * 1e-6 * this.sr;
    this.phInc = (2 * Math.PI * clamp(rateHz, 1, 2000)) / this.sr;
    this.randMix = clamp(randomPct, 0, 100) * 0.01;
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
      for (let i = 0; i < len; i++) { outL[i] = inL[i]; outR[i] = inR[i]; }
      return;
    }
    const baseDelay = 128.0;
    const dry = 1 - this.wet;
    const twoPi = 2 * Math.PI;
    for (let i = 0; i < len; i++) {
      this.bufL[this.wPos] = inL[i];
      this.bufR[this.wPos] = inR[i];
      const sinJ = Math.sin(this.ph);
      this.ph += this.phInc; if (this.ph >= twoPi) this.ph -= twoPi;
      this.randSmooth = this.randSmooth * 0.85 + this.rng.nextBi() * 0.15;
      const jitter = ((1 - this.randMix) * sinJ + this.randMix * this.randSmooth * 1.8) * this.amountSmp;
      const d = clamp(baseDelay + jitter, 2, this.mask - 4);
      const yL = readCubicLo(this.bufL, this.mask, this.wPos, d);
      const yR = readCubicLo(this.bufR, this.mask, this.wPos, d);
      this.wPos = (this.wPos + 1) & this.mask;
      outL[i] = dry * inL[i] + this.wet * yL;
      outR[i] = dry * inR[i] + this.wet * yR;
    }
  }
}

// ============================================================================
// 5. Digital Error Emulator (Sample Hold / Packet Zero Drop / Bit-Flip Glitch)
// ============================================================================
export class DigitalErrorCore64 {
  private readonly sr: number;
  private readonly rng = new FastRng(0xdeadbeef);
  private enabled = false;
  private probPerSample = 0;
  private burstSamples = 64;
  private mode = 0; // 0=Hold/Repeat, 1=Zero Drop, 2=Bit Flip
  private wet = 1.0;
  private errRemain = 0;
  private heldL = 0;
  private heldR = 0;
  private flipMask = 0x0400;

  constructor(sr: number) {
    this.sr = Math.max(8000, sr || 48000);
    this.setParams(true, 15, 4.0, 0, 100);
  }

  public setParams(
    enabled: boolean,
    errorRatePct: number,
    burstMs: number,
    mode: number,
    mixPct: number
  ): void {
    this.enabled = enabled;
    const rate = clamp(errorRatePct, 0, 100) * 0.01;
    // Quadratic mapping: 10% -> ~0.3 bursts/sec, 50% -> ~7.5 bursts/sec, 100% -> ~30 bursts/sec
    this.probPerSample = (rate * rate * 30.0) / this.sr;
    this.burstSamples = Math.max(1, Math.round(clamp(burstMs, 0.2, 25) * 0.001 * this.sr));
    this.mode = clamp(Math.round(mode), 0, 2);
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
      for (let i = 0; i < len; i++) { outL[i] = inL[i]; outR[i] = inR[i]; }
      return;
    }
    const dry = 1 - this.wet;
    for (let i = 0; i < len; i++) {
      const xL = inL[i];
      const xR = inR[i];
      if (this.errRemain <= 0 && this.probPerSample > 0 && this.rng.next01() < this.probPerSample) {
        this.errRemain = Math.max(1, Math.round(this.burstSamples * (0.4 + 0.9 * this.rng.next01())));
        this.heldL = xL;
        this.heldR = xR;
        const bitIdx = 8 + Math.floor(this.rng.next01() * 7); // bit 8..14
        this.flipMask = 1 << bitIdx;
      }

      let yL = xL;
      let yR = xR;
      if (this.errRemain > 0) {
        this.errRemain--;
        if (this.mode === 0) {
          yL = this.heldL;
          yR = this.heldR;
        } else if (this.mode === 1) {
          yL = 0;
          yR = 0;
        } else {
          // 16-bit signed PCM bit-flip emulation
          const qL = Math.round(clamp(xL, -1, 1) * 32767) ^ this.flipMask;
          const qR = Math.round(clamp(xR, -1, 1) * 32767) ^ this.flipMask;
          yL = ((qL << 16) >> 16) / 32768.0;
          yR = ((qR << 16) >> 16) / 32768.0;
        }
      }
      outL[i] = dry * xL + this.wet * yL;
      outR[i] = dry * xR + this.wet * yR;
    }
  }
}

// ============================================================================
// 6. AM / FM / Shortwave Radio Receiver Emulator
// ============================================================================
export class RadioSimCore64 {
  private readonly sr: number;
  private readonly hp1 = makeBqLo();
  private readonly lp1 = makeBqLo();
  private readonly lp2 = makeBqLo();
  private readonly rng = new FastRng(0x600dface);
  private fadePh = 0;
  private driftPh = 0;
  private agcEnv = 0.25;
  private enabled = false;
  private band = 0; // 0=AM MW, 1=FM Broadcast, 2=Shortwave
  private driftInc = 0;
  private staticLin = 0.008;
  private fadingAmt = 0.25;
  private wet = 1.0;

  constructor(sr: number) {
    this.sr = Math.max(8000, sr || 48000);
    this.setParams(true, 0, 22, 25, 30, 4200, 100);
  }

  public setParams(
    enabled: boolean,
    band: number,
    tuningDriftPct: number,
    staticNoisePct: number,
    fadingPct: number,
    bandwidthHz: number,
    mixPct: number
  ): void {
    this.enabled = enabled;
    this.band = clamp(Math.round(band), 0, 2);
    this.driftInc = (2 * Math.PI * (clamp(tuningDriftPct, 0, 100) * 0.12)) / this.sr;
    const sn = clamp(staticNoisePct, 0, 100) * 0.01;
    this.staticLin = sn <= 0.001 ? 0 : 0.14 * sn * sn;
    this.fadingAmt = clamp(fadingPct, 0, 100) * 0.01;
    this.wet = clamp(mixPct, 0, 100) * 0.01;

    const hpFc = this.band === 1 ? 55 : this.band === 2 ? 320 : 240;
    const maxBw = this.band === 1 ? 15000 : this.band === 2 ? 2800 : 4500;
    const lpFc = clamp(bandwidthHz, 1200, maxBw);
    setBqLo(this.hp1, 'hp', hpFc, 0.75, this.sr);
    setBqLo(this.lp1, 'lp', lpFc, 0.75, this.sr);
    setBqLo(this.lp2, 'lp', lpFc, 0.75, this.sr);
  }

  public processBlock(
    inL: Float32Array | Float32Array,
    inR: Float32Array | Float32Array,
    outL: Float32Array | Float32Array,
    outR: Float32Array | Float32Array
  ): void {
    const len = inL.length;
    if (!this.enabled) {
      for (let i = 0; i < len; i++) { outL[i] = inL[i]; outR[i] = inR[i]; }
      return;
    }
    const fadeInc = (2 * Math.PI * (this.band === 2 ? 0.35 : 0.18)) / this.sr;
    const twoPi = 2 * Math.PI;
    const dry = 1 - this.wet;

    for (let i = 0; i < len; i++) {
      const xL = inL[i];
      const xR = inR[i];
      // AM / Shortwave demodulate to mono; FM preserves stereo with narrowed multipath
      const mono = 0.5 * (xL + xR);
      let sL = this.band === 1 ? xL : mono;
      let sR = this.band === 1 ? xR : mono;

      // Ionospheric QSB fading
      const fade = 1.0 - this.fadingAmt * 0.45 * (0.5 + 0.5 * Math.sin(this.fadePh));
      this.fadePh += fadeInc; if (this.fadePh >= twoPi) this.fadePh -= twoPi;

      // Optional slight carrier detune heterodyne (AM/SW)
      if (Math.abs(this.driftInc) > 1e-7 && this.band !== 1) {
        const het = Math.cos(this.driftPh);
        this.driftPh += this.driftInc;
        if (this.driftPh >= twoPi) this.driftPh -= twoPi;
        else if (this.driftPh < -twoPi) this.driftPh += twoPi;
        sL = sL * (0.65 + 0.35 * het);
        sR = sL;
      }

      // Static + occasional atmospheric crackle
      const crack = this.rng.next01() < 0.0008 ? this.rng.nextBi() * 6.0 : 0;
      const nL = (this.rng.nextBi() + crack) * this.staticLin;
      const nR = this.band === 1 ? (this.rng.nextBi() + crack) * this.staticLin : nL;

      sL = sL * fade + nL;
      sR = sR * fade + nR;

      // Receiver IF bandpass + broadcast AGC soft compression
      sL = stepBqLoL(this.lp2, stepBqLoL(this.lp1, stepBqLoL(this.hp1, sL)));
      sR = stepBqLoR(this.lp2, stepBqLoR(this.lp1, stepBqLoR(this.hp1, sR)));

      const pk = Math.max(Math.abs(sL), Math.abs(sR));
      this.agcEnv = this.agcEnv * 0.9992 + pk * 0.0008;
      const agcG = clamp(0.28 / Math.max(0.08, this.agcEnv), 0.5, 2.2);
      sL = Math.tanh(sL * agcG * 1.15);
      sR = Math.tanh(sR * agcG * 1.15);

      outL[i] = dry * xL + this.wet * sL;
      outR[i] = dry * xR + this.wet * sR;
    }
  }
}

// ============================================================================
// 7. Oscillator (Precision Inline PolyBLEP Reference Signal Generator)
// ============================================================================
export class OscillatorCore64 {
  private readonly sr: number;
  private phase = 0;
  private enabled = false;
  private waveform = 0; // 0=Sine, 1=Triangle, 2=Saw, 3=Square
  private dt = 1000 / 48000;
  private level = 0.25;
  private phaseOff = 0;
  private wet = 1.0;

  constructor(sr: number) {
    this.sr = Math.max(8000, sr || 48000);
    this.setParams(true, 0, 1000, -12, 0, 100);
  }

  public setParams(
    enabled: boolean,
    waveform: number,
    freqHz: number,
    levelDb: number,
    phaseOffsetDeg: number,
    mixPct: number
  ): void {
    this.enabled = enabled;
    this.waveform = clamp(Math.round(waveform), 0, 3);
    this.dt = clamp(freqHz, 20, this.sr * 0.45) / this.sr;
    this.level = Math.pow(10, clamp(levelDb, -60, 0) / 20);
    this.phaseOff = clamp(phaseOffsetDeg, 0, 180) / 360.0;
    this.wet = clamp(mixPct, 0, 100) * 0.01;
  }

  private evalWave(t: number): number {
    if (this.waveform === 0) return Math.sin(2.0 * Math.PI * t);
    if (this.waveform === 1) return t < 0.5 ? t * 4.0 - 1.0 : 3.0 - t * 4.0;
    if (this.waveform === 2) return 2.0 * t - 1.0 - polyBlep(t, this.dt);
    const sq = t < 0.5 ? 1.0 : -1.0;
    const t2 = t + 0.5 >= 1.0 ? t - 0.5 : t + 0.5;
    return sq + polyBlep(t, this.dt) - polyBlep(t2, this.dt);
  }

  public processBlock(
    inL: Float32Array | Float32Array,
    inR: Float32Array | Float32Array,
    outL: Float32Array | Float32Array,
    outR: Float32Array | Float32Array
  ): void {
    const len = inL.length;
    if (!this.enabled) {
      for (let i = 0; i < len; i++) { outL[i] = inL[i]; outR[i] = inR[i]; }
      return;
    }
    const dry = 1 - this.wet;
    for (let i = 0; i < len; i++) {
      const tL = this.phase;
      let tR = this.phase + this.phaseOff;
      if (tR >= 1.0) tR -= 1.0;
      this.phase += this.dt;
      if (this.phase >= 1.0) this.phase -= 1.0;

      outL[i] = dry * inL[i] + this.wet * this.evalWave(tL) * this.level;
      outR[i] = dry * inR[i] + this.wet * this.evalWave(tR) * this.level;
    }
  }
}

// ============================================================================
// 8. Dither & Noise Shaper (TPDF + 1st-Order / F-Weighted 3-Tap Error Feedback)
// ============================================================================
export class DitherNoiseShaperCore64 {
  private readonly rng = new FastRng(0x27182818);
  private e1L = 0; private e2L = 0; private e3L = 0;
  private e1R = 0; private e2R = 0; private e3R = 0;
  private enabled = false;
  private scale = 32768;
  private invScale = 1 / 32768;
  private shaping = 0; // 0=TPDF Flat, 1=1st-Order, 2=F-Weighted (3-tap)
  private ditherAmt = 1.0;

  constructor(_sr: number) {
    this.setParams(true, 16, 0, 100);
  }

  public setParams(enabled: boolean, bitDepth: number, shaping: number, ditherAmtPct: number): void {
    this.enabled = enabled;
    const bits = clamp(Math.round(bitDepth), 4, 24);
    this.scale = Math.pow(2, bits - 1);
    this.invScale = 1.0 / this.scale;
    this.shaping = clamp(Math.round(shaping), 0, 2);
    this.ditherAmt = clamp(ditherAmtPct, 0, 100) * 0.01;
  }

  private quantize(x: number, isL: boolean): number {
    const e1 = isL ? this.e1L : this.e1R;
    const e2 = isL ? this.e2L : this.e2R;
    const e3 = isL ? this.e3L : this.e3R;
    let shaped = x;
    if (this.shaping === 1) {
      shaped -= 0.85 * e1;
    } else if (this.shaping === 2) {
      // Gentle F-weighted 3-tap error feedback pushing quantization energy above 12 kHz
      shaped -= 1.623 * e1 - 0.982 * e2 + 0.109 * e3;
    }
    const tpdf = (this.rng.next01() - this.rng.next01()) * this.ditherAmt * this.invScale;
    const q = Math.round(clamp(shaped + tpdf, -1.0, 1.0 - this.invScale) * this.scale) * this.invScale;
    const err = q - shaped;
    if (isL) { this.e3L = this.e2L; this.e2L = this.e1L; this.e1L = err; }
    else { this.e3R = this.e2R; this.e2R = this.e1R; this.e1R = err; }
    return q;
  }

  public processBlock(
    inL: Float32Array | Float32Array,
    inR: Float32Array | Float32Array,
    outL: Float32Array | Float32Array,
    outR: Float32Array | Float32Array
  ): void {
    const len = inL.length;
    if (!this.enabled) {
      for (let i = 0; i < len; i++) { outL[i] = inL[i]; outR[i] = inR[i]; }
      return;
    }
    for (let i = 0; i < len; i++) {
      outL[i] = this.quantize(inL[i], true);
      outR[i] = this.quantize(inR[i], false);
    }
  }
}

// ============================================================================
// 9. Comb Resonator (Tuned Fractional-Delay Karplus / Feedback Comb Resonator)
// ============================================================================
export class CombResonatorCore64 {
  private readonly sr: number;
  private readonly mask: number;
  private readonly bufL: Float32Array;
  private readonly bufR: Float32Array;
  private wPos = 0;
  private lpL = 0;
  private lpR = 0;
  private enabled = false;
  private delaySmp = 218;
  private fb = 0.72;
  private damp = 0.35;
  private wet = 0.35;

  constructor(sr: number) {
    this.sr = Math.max(8000, sr || 48000);
    let cap = 4096;
    while (cap < Math.ceil(this.sr / 25) + 64) cap <<= 1;
    this.mask = cap - 1;
    this.bufL = new Float32Array(cap);
    this.bufR = new Float32Array(cap);
    this.setParams(true, 220, 62, 5400, 35);
  }

  public setParams(
    enabled: boolean,
    freqHz: number,
    resonancePct: number,
    dampingHz: number,
    mixPct: number
  ): void {
    this.enabled = enabled;
    const fc = clamp(freqHz, 30, 2400);
    this.delaySmp = clamp(this.sr / fc, 4, this.mask - 4);
    this.fb = clamp(resonancePct, -96, 96) * 0.01;
    const dampFc = clamp(dampingHz, 400, this.sr * 0.46);
    this.damp = clamp(Math.exp((-2 * Math.PI * dampFc) / this.sr), 0.01, 0.96);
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
      for (let i = 0; i < len; i++) { outL[i] = inL[i]; outR[i] = inR[i]; }
      return;
    }
    const dry = 1 - this.wet;
    const dampKeep = 1 - this.damp;
    for (let i = 0; i < len; i++) {
      const rL = readCubicLo(this.bufL, this.mask, (this.wPos - 1) & this.mask, Math.max(0, this.delaySmp - 1));
      const rR = readCubicLo(this.bufR, this.mask, (this.wPos - 1) & this.mask, Math.max(0, this.delaySmp - 1));
      this.lpL = dampKeep * rL + this.damp * this.lpL;
      this.lpR = dampKeep * rR + this.damp * this.lpR;
      const yL = Math.tanh(inL[i] + this.lpL * this.fb);
      const yR = Math.tanh(inR[i] + this.lpR * this.fb);
      this.bufL[this.wPos] = yL;
      this.bufR[this.wPos] = yR;
      this.wPos = (this.wPos + 1) & this.mask;
      outL[i] = dry * inL[i] + this.wet * yL;
      outR[i] = dry * inR[i] + this.wet * yR;
    }
  }
}

// ============================================================================
// 10. Polarity & Channel Utility (Stereo / Mono / Swap / Mid / Side + Mute / Invert)
// ============================================================================
export class PolarityUtilityCore64 {
  private enabled = false;
  private route = 0; // 0=Stereo, 1=Mono, 2=Swap L/R, 3=Mid Only, 4=Side Only
  private gL = 1;
  private gR = 1;

  public setParams(
    enabled: boolean,
    route: number,
    muteL: boolean,
    muteR: boolean,
    invertL: boolean,
    invertR: boolean
  ): void {
    this.enabled = enabled;
    this.route = clamp(Math.round(route), 0, 4);
    this.gL = muteL ? 0 : invertL ? -1 : 1;
    this.gR = muteR ? 0 : invertR ? -1 : 1;
  }

  public processBlock(
    inL: Float32Array | Float32Array,
    inR: Float32Array | Float32Array,
    outL: Float32Array | Float32Array,
    outR: Float32Array | Float32Array
  ): void {
    const len = inL.length;
    if (!this.enabled) {
      for (let i = 0; i < len; i++) { outL[i] = inL[i]; outR[i] = inR[i]; }
      return;
    }
    const { route, gL, gR } = this;
    for (let i = 0; i < len; i++) {
      let l = inL[i];
      let r = inR[i];
      if (route === 1) {
        const t = l; l = r; r = t;
      } else if (route === 2 || route === 3) {
        const m = 0.5 * (l + r);
        l = m; r = m;
      } else if (route === 4) {
        const s = 0.5 * (l - r);
        l = s; r = -s;
      }
      outL[i] = l * gL;
      outR[i] = r * gR;
    }
  }
}

/**
 * Generates self-contained AudioWorklet code registering 10 Lo-Fi / Control / Resonator / Other processors:
 * - `acoustic-cassette-artifacts64`
 * - `acoustic-noise-blender64`
 * - `acoustic-hum-generator64`
 * - `acoustic-simple-jitter64`
 * - `acoustic-digital-error64`
 * - `acoustic-radio-sim64`
 * - `acoustic-oscillator64`
 * - `acoustic-dither64`
 * - `acoustic-comb-resonator64`
 * - `acoustic-polarity-util64`
 */
export function buildLofiOtherWorkletCode(): string {
  return `
function loClamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
function loMakeRng(seed) {
  let s = seed | 0 || 1;
  return {
    n01() { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; return ((s >>> 0) & 0x7fffffff) / 0x80000000; },
    bi() { return this.n01() * 2 - 1; }
  };
}
function loMakeBq() { return { b0:1,b1:0,b2:0,a1:0,a2:0, x1L:0,x2L:0,y1L:0,y2L:0, x1R:0,x2R:0,y1R:0,y2R:0 }; }
function loStepL(st, x) { const y = st.b0*x+st.b1*st.x1L+st.b2*st.x2L-st.a1*st.y1L-st.a2*st.y2L; st.x2L=st.x1L; st.x1L=x; st.y2L=st.y1L; st.y1L=y; return y; }
function loStepR(st, x) { const y = st.b0*x+st.b1*st.x1R+st.b2*st.x2R-st.a1*st.y1R-st.a2*st.y2R; st.x2R=st.x1R; st.x1R=x; st.y2R=st.y1R; st.y1R=y; return y; }
function loSetBq(st, kind, fc, q, sr) {
  const f = loClamp(fc, 15, sr*0.46), w0 = (2*Math.PI*f)/sr, cw = Math.cos(w0), al = Math.sin(w0)/(2*Math.max(0.2, q)), a0 = 1+al;
  if (kind === 'lp') { const omc = 1-cw; st.b0=0.5*omc/a0; st.b1=omc/a0; st.b2=0.5*omc/a0; }
  else if (kind === 'hp') { const opc = 1+cw; st.b0=0.5*opc/a0; st.b1=-opc/a0; st.b2=0.5*opc/a0; }
  else { st.b0=al/a0; st.b1=0; st.b2=-al/a0; }
  st.a1=-2*cw/a0; st.a2=(1-al)/a0;
}
function loReadCubic(buf, mask, wPos, d) {
  const dd = d < 0 ? 0 : d, di = Math.floor(dd), fr = dd - di;
  if (fr < 1e-6) return buf[(wPos - di) & mask];
  const xm1 = buf[(wPos-di+1)&mask], x0 = buf[(wPos-di)&mask], x1 = buf[(wPos-di-1)&mask], x2 = buf[(wPos-di-2)&mask];
  const c1 = 0.5*(x1-xm1), c2 = xm1-2.5*x0+2*x1-0.5*x2, c3 = 0.5*(x2-xm1)+1.5*(x0-x1);
  return ((c3*fr+c2)*fr+c1)*fr+x0;
}
function loPolyBlep(t, dt) {
  if (t < dt) { const u = t/dt; return u+u-u*u-1; }
  if (t > 1-dt) { const u = (t-1)/dt; return u*u+u+u+1; }
  return 0;
}

class CassetteArtifacts64Processor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.sr = sampleRate;
    let cap = 2048; while (cap < Math.ceil(0.04*this.sr)+64) cap <<= 1;
    this.mask = cap-1; this.bufL = new Float32Array(cap); this.bufR = new Float32Array(cap);
    this.lpf = loMakeBq(); this.hpf = loMakeBq(); this.hissHpf = loMakeBq();
    loSetBq(this.hpf, 'hp', 42, 0.707, this.sr); loSetBq(this.hissHpf, 'hp', 1400, 0.707, this.sr);
    loSetBq(this.lpf, 'lp', 11500, 0.707, this.sr);
    this.rng = loMakeRng(0x5a7e1123); this.wPos = 0; this.phW = 0; this.phF = 0;
    this.dgL = 1; this.dgR = 1; this.dtL = 1; this.dtR = 1; this.dCnt = 0;
    this.enabled = false; this.wf = 0.28; this.hiss = 0.002; this.drop = 0.18; this.azi = 0.4; this.satK = 2; this.wet = 1;
    this.port.onmessage = (e) => {
      const m = e.data; if (!m || m.type !== 'params') return;
      this.enabled = Boolean(m.enabled);
      this.wf = loClamp(m.wowFlutter ?? 35, 0, 100)*0.01;
      const hd = m.hiss ?? -54; this.hiss = hd <= -83.5 ? 0 : Math.pow(10, loClamp(hd, -84, -18)/20);
      this.drop = loClamp(m.dropouts ?? 18, 0, 100)*0.01;
      this.azi = loClamp(m.azimuth ?? 12, -100, 100)*1e-6*this.sr;
      loSetBq(this.lpf, 'lp', loClamp(m.bandwidth ?? 11500, 3500, 18000), 0.707, this.sr);
      this.satK = 0.8 + loClamp(m.saturation ?? 32, 0, 100)*0.04;
      this.wet = loClamp(m.mix ?? 100, 0, 100)*0.01;
    };
  }
  process(inputs, outputs) {
    const ib = inputs[0], ob = outputs[0];
    if (!ib || !ib[0] || !ob || !ob[0]) return true;
    const iL = ib[0], iR = ib[1] || iL, oL = ob[0], oR = ob[1] || ob[0], len = oL.length;
    if (!this.enabled) { oL.set(iL); if (ob[1]) oR.set(iR); return true; }
    const baseS = 0.006*this.sr, wD = this.wf*0.0028*this.sr, fD = this.wf*0.00045*this.sr;
    const wI = 2*Math.PI*0.65/this.sr, fI = 2*Math.PI*6.2/this.sr, sN = Math.tanh(this.satK)||1, dry = 1-this.wet;
    for (let i = 0; i < len; i++) {
      this.bufL[this.wPos] = iL[i]; this.bufR[this.wPos] = iR[i];
      const mod = Math.sin(this.phW)*wD + Math.sin(this.phF)*fD;
      this.phW += wI; if (this.phW >= 2*Math.PI) this.phW -= 2*Math.PI;
      this.phF += fI; if (this.phF >= 2*Math.PI) this.phF -= 2*Math.PI;
      let vL = loReadCubic(this.bufL, this.mask, this.wPos, loClamp(baseS+mod, 2, this.mask-4));
      let vR = loReadCubic(this.bufR, this.mask, this.wPos, loClamp(baseS+mod+this.azi, 2, this.mask-4));
      this.wPos = (this.wPos+1)&this.mask;
      if (++this.dCnt >= 64) {
        this.dCnt = 0;
        this.dtL = (this.drop>0.01 && this.rng.n01()<this.drop*0.035) ? 1-this.drop*(0.25+0.65*this.rng.n01()) : 1;
        this.dtR = (this.drop>0.01 && this.rng.n01()<this.drop*0.035) ? 1-this.drop*(0.25+0.65*this.rng.n01()) : 1;
      }
      this.dgL += (this.dtL-this.dgL)*0.008; this.dgR += (this.dtR-this.dgR)*0.008;
      const hL = loStepL(this.hissHpf, this.rng.bi())*this.hiss, hR = loStepR(this.hissHpf, this.rng.bi())*this.hiss;
      vL = loStepL(this.lpf, loStepL(this.hpf, Math.tanh((vL*this.dgL+hL)*this.satK)/sN));
      vR = loStepR(this.lpf, loStepR(this.hpf, Math.tanh((vR*this.dgR+hR)*this.satK)/sN));
      oL[i] = dry*iL[i] + this.wet*vL; if (ob[1]) oR[i] = dry*iR[i] + this.wet*vR;
    }
    return true;
  }
}

class NoiseBlender64Processor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.sr = sampleRate; this.rng = loMakeRng(0x9b1e3411);
    this.hp = loMakeBq(); this.lp = loMakeBq();
    this.pL = new Float32Array(7); this.pR = new Float32Array(7);
    this.brL = 0; this.brR = 0; this.blL = 0; this.blR = 0;
    this.enabled = false; this.color = 1; this.lvl = 0.01; this.w = 1; this.dryG = 1; this.uHp = false; this.uLp = false;
    this.port.onmessage = (e) => {
      const m = e.data; if (!m || m.type !== 'params') return;
      this.enabled = Boolean(m.enabled);
      this.color = loClamp(Math.round(m.color ?? 1), 0, 3);
      const lv = m.level ?? -42;
      this.lvl = lv <= -79.5 ? 0 : Math.pow(10, loClamp(lv, -80, -6)/20);
      this.w = loClamp(m.stereoWidth ?? 100, 0, 100)*0.01;
      this.dryG = loClamp(m.dryLevel ?? 100, 0, 100)*0.01;
      const lc = m.lowCut ?? 20, hc = m.highCut ?? 20000;
      this.uHp = lc > 24; this.uLp = hc < this.sr*0.44;
      if (this.uHp) loSetBq(this.hp, 'hp', loClamp(lc, 25, 2000), 0.707, this.sr);
      if (this.uLp) loSetBq(this.lp, 'lp', loClamp(hc, 500, this.sr*0.45), 0.707, this.sr);
    };
  }
  gen(p, isL) {
    const w = this.rng.bi();
    if (this.color === 0) return w*0.58;
    if (this.color === 1) {
      p[0]=0.99886*p[0]+w*0.0555179; p[1]=0.99332*p[1]+w*0.0750759; p[2]=0.969*p[2]+w*0.153852;
      p[3]=0.8665*p[3]+w*0.3104856; p[4]=0.55*p[4]+w*0.5329522; p[5]=-0.7616*p[5]-w*0.016898;
      const o = (p[0]+p[1]+p[2]+p[3]+p[4]+p[5]+p[6]+w*0.5362)*0.16; p[6]=w*0.115926; return o;
    }
    if (this.color === 2) {
      if (isL) { this.brL = loClamp(this.brL*0.99+w*0.14, -1.5, 1.5); return this.brL*0.85; }
      this.brR = loClamp(this.brR*0.99+w*0.14, -1.5, 1.5); return this.brR*0.85;
    }
    if (isL) { const d=(w-this.blL)*0.45; this.blL=w; return d; }
    const d=(w-this.blR)*0.45; this.blR=w; return d;
  }
  process(inputs, outputs) {
    const ib = inputs[0], ob = outputs[0];
    if (!ib || !ib[0] || !ob || !ob[0]) return true;
    const iL = ib[0], iR = ib[1] || iL, oL = ob[0], oR = ob[1] || ob[0], len = oL.length;
    if (!this.enabled) { oL.set(iL); if (ob[1]) oR.set(iR); return true; }
    for (let i = 0; i < len; i++) {
      let nL = this.gen(this.pL, true), nR = this.gen(this.pR, false);
      const m = 0.5*(nL+nR), s = 0.5*(nL-nR)*this.w;
      nL = m+s; nR = m-s;
      if (this.uHp) { nL = loStepL(this.hp, nL); nR = loStepR(this.hp, nR); }
      if (this.uLp) { nL = loStepL(this.lp, nL); nR = loStepR(this.lp, nR); }
      oL[i] = iL[i]*this.dryG + nL*this.lvl; if (ob[1]) oR[i] = iR[i]*this.dryG + nR*this.lvl;
    }
    return true;
  }
}

class HumGenerator64Processor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.sr = sampleRate; this.ph = 0;
    this.enabled = false; this.freq = 60; this.lvl = 0.008; this.buzz = 0.35; this.spr = 0.3; this.dryG = 1;
    this.port.onmessage = (e) => {
      const m = e.data; if (!m || m.type !== 'params') return;
      this.enabled = Boolean(m.enabled);
      this.freq = (m.mains ?? 1) >= 0.5 ? 60 : 50;
      const lv = m.level ?? -48;
      this.lvl = lv <= -79.5 ? 0 : Math.pow(10, loClamp(lv, -80, -12)/20);
      this.buzz = loClamp(m.buzz ?? 35, 0, 100)*0.01;
      this.spr = loClamp(m.stereoSpread ?? 30, 0, 100)*0.01;
      this.dryG = loClamp(m.dryLevel ?? 100, 0, 100)*0.01;
    };
  }
  process(inputs, outputs) {
    const ib = inputs[0], ob = outputs[0];
    if (!ib || !ib[0] || !ob || !ob[0]) return true;
    const iL = ib[0], iR = ib[1] || iL, oL = ob[0], oR = ob[1] || ob[0], len = oL.length;
    if (!this.enabled) { oL.set(iL); if (ob[1]) oR.set(iR); return true; }
    const inc = 2*Math.PI*this.freq/this.sr, twoPi = 2*Math.PI, pOff = this.spr*0.85, b = this.buzz, k = this.lvl/(1+b*0.9);
    for (let i = 0; i < len; i++) {
      const pL = this.ph, pR = this.ph+pOff; this.ph += inc; if (this.ph >= twoPi) this.ph -= twoPi;
      const hL = (Math.sin(pL)+b*(0.55*Math.sin(2*pL)+0.35*Math.sin(3*pL)+0.2*Math.sin(4*pL)+0.14*Math.sin(5*pL)+0.09*Math.sin(6*pL)))*k;
      const hR = (Math.sin(pR)+b*(0.55*Math.sin(2*pR)+0.35*Math.sin(3*pR)+0.2*Math.sin(4*pR)+0.14*Math.sin(5*pR)+0.09*Math.sin(6*pR)))*k;
      oL[i] = iL[i]*this.dryG + hL; if (ob[1]) oR[i] = iR[i]*this.dryG + hR;
    }
    return true;
  }
}

class SimpleJitter64Processor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.sr = sampleRate; this.mask = 511;
    this.bufL = new Float32Array(512); this.bufR = new Float32Array(512);
    this.rng = loMakeRng(0x31415926); this.wPos = 0; this.ph = 0; this.rs = 0;
    this.enabled = false; this.amt = 0.5; this.phInc = 2*Math.PI*180/this.sr; this.rMix = 0.4; this.wet = 1;
    this.port.onmessage = (e) => {
      const m = e.data; if (!m || m.type !== 'params') return;
      this.enabled = Boolean(m.enabled);
      this.amt = loClamp(m.amountUs ?? 60, 0, 500)*1e-6*this.sr;
      this.phInc = 2*Math.PI*loClamp(m.rateHz ?? 180, 1, 2000)/this.sr;
      this.rMix = loClamp(m.randomPct ?? 40, 0, 100)*0.01;
      this.wet = loClamp(m.mix ?? 100, 0, 100)*0.01;
    };
  }
  process(inputs, outputs) {
    const ib = inputs[0], ob = outputs[0];
    if (!ib || !ib[0] || !ob || !ob[0]) return true;
    const iL = ib[0], iR = ib[1] || iL, oL = ob[0], oR = ob[1] || ob[0], len = oL.length;
    if (!this.enabled) { oL.set(iL); if (ob[1]) oR.set(iR); return true; }
    const dry = 1-this.wet, twoPi = 2*Math.PI;
    for (let i = 0; i < len; i++) {
      this.bufL[this.wPos] = iL[i]; this.bufR[this.wPos] = iR[i];
      const sj = Math.sin(this.ph); this.ph += this.phInc; if (this.ph >= twoPi) this.ph -= twoPi;
      this.rs = this.rs*0.85 + this.rng.bi()*0.15;
      const d = loClamp(128 + ((1-this.rMix)*sj + this.rMix*this.rs*1.8)*this.amt, 2, this.mask-4);
      const yL = loReadCubic(this.bufL, this.mask, this.wPos, d);
      const yR = loReadCubic(this.bufR, this.mask, this.wPos, d);
      this.wPos = (this.wPos+1)&this.mask;
      oL[i] = dry*iL[i] + this.wet*yL; if (ob[1]) oR[i] = dry*iR[i] + this.wet*yR;
    }
    return true;
  }
}

class DigitalError64Processor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.sr = sampleRate; this.rng = loMakeRng(0xdeadbeef);
    this.enabled = false; this.prob = 0; this.bSmp = 64; this.mode = 0; this.wet = 1;
    this.rem = 0; this.hL = 0; this.hR = 0; this.fMask = 0x0400;
    this.port.onmessage = (e) => {
      const m = e.data; if (!m || m.type !== 'params') return;
      this.enabled = Boolean(m.enabled);
      const r = loClamp(m.errorRate ?? 15, 0, 100)*0.01;
      this.prob = (r*r*30)/this.sr;
      this.bSmp = Math.max(1, Math.round(loClamp(m.burstMs ?? 4, 0.2, 40)*0.001*this.sr));
      this.mode = loClamp(Math.round(m.mode ?? 0), 0, 2);
      this.wet = loClamp(m.mix ?? 100, 0, 100)*0.01;
    };
  }
  process(inputs, outputs) {
    const ib = inputs[0], ob = outputs[0];
    if (!ib || !ib[0] || !ob || !ob[0]) return true;
    const iL = ib[0], iR = ib[1] || iL, oL = ob[0], oR = ob[1] || ob[0], len = oL.length;
    if (!this.enabled) { oL.set(iL); if (ob[1]) oR.set(iR); return true; }
    const dry = 1-this.wet;
    for (let i = 0; i < len; i++) {
      const xL = iL[i], xR = iR[i];
      if (this.rem <= 0 && this.prob > 0 && this.rng.n01() < this.prob) {
        this.rem = Math.max(1, Math.round(this.bSmp*(0.4+0.9*this.rng.n01())));
        this.hL = xL; this.hR = xR; this.fMask = 1 << (8 + Math.floor(this.rng.n01()*7));
      }
      let yL = xL, yR = xR;
      if (this.rem > 0) {
        this.rem--;
        if (this.mode === 0) { yL = this.hL; yR = this.hR; }
        else if (this.mode === 1) { yL = 0; yR = 0; }
        else {
          const qL = Math.round(loClamp(xL, -1, 1)*32767) ^ this.fMask;
          const qR = Math.round(loClamp(xR, -1, 1)*32767) ^ this.fMask;
          yL = ((qL<<16)>>16)/32768; yR = ((qR<<16)>>16)/32768;
        }
      }
      oL[i] = dry*xL + this.wet*yL; if (ob[1]) oR[i] = dry*xR + this.wet*yR;
    }
    return true;
  }
}

class RadioSim64Processor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.sr = sampleRate; this.hp1 = loMakeBq(); this.lp1 = loMakeBq(); this.lp2 = loMakeBq();
    this.rng = loMakeRng(0x600dface); this.fPh = 0; this.dPh = 0; this.agc = 0.25;
    this.enabled = false; this.band = 0; this.dInc = 0; this.stL = 0.008; this.fad = 0.25; this.wet = 1;
    loSetBq(this.hp1, 'hp', 240, 0.75, this.sr); loSetBq(this.lp1, 'lp', 3600, 0.75, this.sr); loSetBq(this.lp2, 'lp', 3600, 0.75, this.sr);
    this.port.onmessage = (e) => {
      const m = e.data; if (!m || m.type !== 'params') return;
      this.enabled = Boolean(m.enabled);
      this.band = loClamp(Math.round(m.band ?? 0), 0, 2);
      this.dInc = 2*Math.PI*(loClamp(m.tuningDrift ?? 22, 0, 100)*0.12)/this.sr;
      const sn = loClamp(m.staticNoise ?? 25, 0, 100)*0.01;
      this.stL = sn <= 0.001 ? 0 : 0.14*sn*sn;
      this.fad = loClamp(m.fading ?? 30, 0, 100)*0.01;
      this.wet = loClamp(m.mix ?? 100, 0, 100)*0.01;
      const hpF = this.band===1?55:this.band===2?320:240;
      const maxBw = this.band===1?15000:this.band===2?2800:4500;
      const lpF = loClamp(m.bandwidth ?? 4200, 1200, maxBw);
      loSetBq(this.hp1, 'hp', hpF, 0.75, this.sr); loSetBq(this.lp1, 'lp', lpF, 0.75, this.sr); loSetBq(this.lp2, 'lp', lpF, 0.75, this.sr);
    };
  }
  process(inputs, outputs) {
    const ib = inputs[0], ob = outputs[0];
    if (!ib || !ib[0] || !ob || !ob[0]) return true;
    const iL = ib[0], iR = ib[1] || iL, oL = ob[0], oR = ob[1] || ob[0], len = oL.length;
    if (!this.enabled) { oL.set(iL); if (ob[1]) oR.set(iR); return true; }
    const fInc = 2*Math.PI*(this.band===2?0.35:0.18)/this.sr, twoPi = 2*Math.PI, dry = 1-this.wet;
    for (let i = 0; i < len; i++) {
      const xL = iL[i], xR = iR[i], mo = 0.5*(xL+xR);
      let vL = this.band===1?xL:mo, vR = this.band===1?xR:mo;
      const fd = 1 - this.fad*0.45*(0.5+0.5*Math.sin(this.fPh));
      this.fPh += fInc; if (this.fPh >= twoPi) this.fPh -= twoPi;
      if (Math.abs(this.dInc) > 1e-7 && this.band !== 1) {
        const het = Math.cos(this.dPh); this.dPh += this.dInc;
        if (this.dPh >= twoPi) this.dPh -= twoPi; else if (this.dPh < -twoPi) this.dPh += twoPi;
        vL *= (0.65+0.35*het); vR = vL;
      }
      const crk = this.rng.n01()<0.0008 ? this.rng.bi()*6 : 0;
      const nL = (this.rng.bi()+crk)*this.stL, nR = this.band===1?(this.rng.bi()+crk)*this.stL:nL;
      vL = loStepL(this.lp2, loStepL(this.lp1, loStepL(this.hp1, vL*fd+nL)));
      vR = loStepR(this.lp2, loStepR(this.lp1, loStepR(this.hp1, vR*fd+nR)));
      const pk = Math.max(Math.abs(vL), Math.abs(vR));
      this.agc = this.agc*0.9992 + pk*0.0008;
      const g = loClamp(0.28/Math.max(0.08, this.agc), 0.5, 2.2);
      oL[i] = dry*xL + this.wet*Math.tanh(vL*g*1.15);
      if (ob[1]) oR[i] = dry*xR + this.wet*Math.tanh(vR*g*1.15);
    }
    return true;
  }
}

class Oscillator64Processor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.sr = sampleRate; this.ph = 0;
    this.enabled = false; this.wf = 0; this.dt = 1000/this.sr; this.lvl = 0.25; this.pOff = 0; this.wet = 1;
    this.port.onmessage = (e) => {
      const m = e.data; if (!m || m.type !== 'params') return;
      this.enabled = Boolean(m.enabled);
      this.wf = loClamp(Math.round(m.waveform ?? 0), 0, 3);
      this.dt = loClamp(m.freqHz ?? 1000, 20, this.sr*0.45)/this.sr;
      this.lvl = Math.pow(10, loClamp(m.levelDb ?? -12, -60, 0)/20);
      this.pOff = loClamp(m.phaseOffset ?? 0, 0, 180)/360;
      this.wet = loClamp(m.mix ?? 100, 0, 100)*0.01;
    };
  }
  ev(t) {
    if (this.wf === 0) return Math.sin(2*Math.PI*t);
    if (this.wf === 1) return t < 0.5 ? t*4-1 : 3-t*4;
    if (this.wf === 2) return 2*t-1-loPolyBlep(t, this.dt);
    const sq = t<0.5?1:-1, t2 = t+0.5>=1?t-0.5:t+0.5;
    return sq + loPolyBlep(t, this.dt) - loPolyBlep(t2, this.dt);
  }
  process(inputs, outputs) {
    const ib = inputs[0], ob = outputs[0];
    if (!ib || !ib[0] || !ob || !ob[0]) return true;
    const iL = ib[0], iR = ib[1] || iL, oL = ob[0], oR = ob[1] || ob[0], len = oL.length;
    if (!this.enabled) { oL.set(iL); if (ob[1]) oR.set(iR); return true; }
    const dry = 1-this.wet;
    for (let i = 0; i < len; i++) {
      const tL = this.ph, tR = this.ph+this.pOff>=1 ? this.ph+this.pOff-1 : this.ph+this.pOff;
      this.ph += this.dt; if (this.ph >= 1) this.ph -= 1;
      oL[i] = dry*iL[i] + this.wet*this.ev(tL)*this.lvl;
      if (ob[1]) oR[i] = dry*iR[i] + this.wet*this.ev(tR)*this.lvl;
    }
    return true;
  }
}

class Dither64Processor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.rng = loMakeRng(0x27182818);
    this.e1L=0; this.e2L=0; this.e3L=0; this.e1R=0; this.e2R=0; this.e3R=0;
    this.enabled = false; this.sc = 32768; this.inv = 1/32768; this.sh = 0; this.amt = 1;
    this.port.onmessage = (e) => {
      const m = e.data; if (!m || m.type !== 'params') return;
      this.enabled = Boolean(m.enabled);
      this.sc = Math.pow(2, loClamp(Math.round(m.bitDepth ?? 16), 4, 24) - 1);
      this.inv = 1/this.sc;
      this.sh = loClamp(Math.round(m.shaping ?? 0), 0, 2);
      this.amt = loClamp(m.ditherAmt ?? 100, 0, 100)*0.01;
    };
  }
  qnt(x, isL) {
    const e1 = isL?this.e1L:this.e1R, e2 = isL?this.e2L:this.e2R, e3 = isL?this.e3L:this.e3R;
    let sh = x;
    if (this.sh === 1) sh -= 0.85*e1;
    else if (this.sh === 2) sh -= 1.623*e1 - 0.982*e2 + 0.109*e3;
    const tp = (this.rng.n01()-this.rng.n01())*this.amt*this.inv;
    const q = Math.round(loClamp(sh+tp, -1, 1-this.inv)*this.sc)*this.inv;
    const err = q - sh;
    if (isL) { this.e3L=this.e2L; this.e2L=this.e1L; this.e1L=err; }
    else { this.e3R=this.e2R; this.e2R=this.e1R; this.e1R=err; }
    return q;
  }
  process(inputs, outputs) {
    const ib = inputs[0], ob = outputs[0];
    if (!ib || !ib[0] || !ob || !ob[0]) return true;
    const iL = ib[0], iR = ib[1] || iL, oL = ob[0], oR = ob[1] || ob[0], len = oL.length;
    if (!this.enabled) { oL.set(iL); if (ob[1]) oR.set(iR); return true; }
    for (let i = 0; i < len; i++) {
      oL[i] = this.qnt(iL[i], true); if (ob[1]) oR[i] = this.qnt(iR[i], false);
    }
    return true;
  }
}

class CombResonator64Processor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.sr = sampleRate;
    let cap = 4096; while (cap < Math.ceil(this.sr/25)+64) cap <<= 1;
    this.mask = cap-1; this.bufL = new Float32Array(cap); this.bufR = new Float32Array(cap);
    this.wPos = 0; this.lpL = 0; this.lpR = 0;
    this.enabled = false; this.dSmp = 218; this.fb = 0.72; this.dmp = 0.35; this.wet = 0.35;
    this.port.onmessage = (e) => {
      const m = e.data; if (!m || m.type !== 'params') return;
      this.enabled = Boolean(m.enabled);
      this.dSmp = loClamp(this.sr/loClamp(m.freqHz ?? 220, 30, 2400), 4, this.mask-4);
      this.fb = loClamp(m.resonance ?? 62, -96, 96)*0.01;
      const dFc = loClamp(m.damping ?? 5400, 400, this.sr*0.46);
      this.dmp = loClamp(Math.exp((-2*Math.PI*dFc)/this.sr), 0.01, 0.96);
      this.wet = loClamp(m.mix ?? 35, 0, 100)*0.01;
    };
  }
  process(inputs, outputs) {
    const ib = inputs[0], ob = outputs[0];
    if (!ib || !ib[0] || !ob || !ob[0]) return true;
    const iL = ib[0], iR = ib[1] || iL, oL = ob[0], oR = ob[1] || ob[0], len = oL.length;
    if (!this.enabled) { oL.set(iL); if (ob[1]) oR.set(iR); return true; }
    const dry = 1-this.wet, dk = 1-this.dmp;
    for (let i = 0; i < len; i++) {
      const pIdx = (this.wPos-1)&this.mask;
      const rL = loReadCubic(this.bufL, this.mask, pIdx, Math.max(0, this.dSmp-1));
      const rR = loReadCubic(this.bufR, this.mask, pIdx, Math.max(0, this.dSmp-1));
      this.lpL = dk*rL + this.dmp*this.lpL; this.lpR = dk*rR + this.dmp*this.lpR;
      const yL = Math.tanh(iL[i]+this.lpL*this.fb), yR = Math.tanh(iR[i]+this.lpR*this.fb);
      this.bufL[this.wPos] = yL; this.bufR[this.wPos] = yR; this.wPos = (this.wPos+1)&this.mask;
      oL[i] = dry*iL[i] + this.wet*yL; if (ob[1]) oR[i] = dry*iR[i] + this.wet*yR;
    }
    return true;
  }
}

class PolarityUtil64Processor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.enabled = false; this.rt = 0; this.gL = 1; this.gR = 1;
    this.port.onmessage = (e) => {
      const m = e.data; if (!m || m.type !== 'params') return;
      this.enabled = Boolean(m.enabled);
      this.rt = loClamp(Math.round(m.route ?? 0), 0, 4);
      this.gL = (m.muteL ?? 0) >= 0.5 ? 0 : (m.invertL ?? 0) >= 0.5 ? -1 : 1;
      this.gR = (m.muteR ?? 0) >= 0.5 ? 0 : (m.invertR ?? 0) >= 0.5 ? -1 : 1;
    };
  }
  process(inputs, outputs) {
    const ib = inputs[0], ob = outputs[0];
    if (!ib || !ib[0] || !ob || !ob[0]) return true;
    const iL = ib[0], iR = ib[1] || iL, oL = ob[0], oR = ob[1] || ob[0], len = oL.length;
    if (!this.enabled) { oL.set(iL); if (ob[1]) oR.set(iR); return true; }
    for (let i = 0; i < len; i++) {
      let l = iL[i], r = iR[i];
      if (this.rt === 1) { const t = l; l=r; r=t; }
      else if (this.rt === 2 || this.rt === 3) { const m = 0.5*(l+r); l=m; r=m; }
      else if (this.rt === 4) { const s = 0.5*(l-r); l=s; r=-s; }
      oL[i] = l*this.gL; if (ob[1]) oR[i] = r*this.gR;
    }
    return true;
  }
}

registerProcessor('acoustic-cassette-artifacts64', CassetteArtifacts64Processor);
registerProcessor('acoustic-noise-blender64', NoiseBlender64Processor);
registerProcessor('acoustic-hum-generator64', HumGenerator64Processor);
registerProcessor('acoustic-simple-jitter64', SimpleJitter64Processor);
registerProcessor('acoustic-digital-error64', DigitalError64Processor);
registerProcessor('acoustic-radio-sim64', RadioSim64Processor);
registerProcessor('acoustic-oscillator64', Oscillator64Processor);
registerProcessor('acoustic-dither64', Dither64Processor);
registerProcessor('acoustic-comb-resonator64', CombResonator64Processor);
registerProcessor('acoustic-polarity-util64', PolarityUtil64Processor);
`;
}
