import React, { useEffect, useRef } from 'react';
import { clamp } from '../audio/biquadMath';

interface FxModuleGraphProps {
  type: string;
  params: Record<string, number>;
}

const SUPPORTED_GRAPH_TYPES = new Set<string>([
  // EQ / Filter / Spatial (15)
  'BandPassFilter',
  'CombFilter',
  'EarphoneCableSim',
  'FifteenBandGEQ',
  'FifteenBandPEQ',
  'FiveBandDynamicEQ',
  'FiveBandPEQ',
  'HiPassFilter',
  'LoPassFilter',
  'LoudnessEqualizer',
  'NarrowRange',
  'PhaseSelectEQ',
  'TiltEQ',
  'TonalBalanceEQ',
  'ToneControl',
  // Dynamics (9)
  'AutoLeveler',
  'Compressor',
  'Expander',
  'Gate',
  'MultibandCompressor',
  'MultibandExpander',
  'MultibandTransient',
  'PowerAmpSag',
  'TransientShaper',
  // Saturation / Tube / Clip / Harmonics / Exciter / SubSynth (8)
  'DynamicSaturation',
  'Exciter',
  'HardClipping',
  'HarmonicDistortion',
  'MultibandSaturation',
  'Saturation',
  'SubSynth',
  'TubeSimulator',
  // Lo-Fi / Radio / TV / DSD / Vinyl (6)
  'AMRadioSimulator',
  'DSD64IMDSimulator',
  'FMRadioSimulator',
  'SWRadioSimulator',
  'TVAudioSimulator',
  'VinylSimulator',
  // Restoration (3)
  'ClickRemover',
  'ClipRestorer',
  'HumRemover',
  // Reverb (1)
  'IRReverb',
]);

export function hasFxModuleGraph(type: string): boolean {
  return SUPPORTED_GRAPH_TYPES.has(type);
}

const GEQ_15_FREQS = [
  25, 40, 63, 100, 160, 250, 400, 630, 1000, 1600, 2500, 4000, 6300, 10000, 16000,
];

const FIVE_BAND_DEFAULTS = [100, 350, 1000, 3500, 10000];
const DYN_FIVE_DEFAULTS = [100, 500, 2000, 6000, 12000];

// Exact RBJ biquad magnitude (dB) at frequency fHz, evaluated in Float64
function biquadMagDb(
  kind: 'lp' | 'hp' | 'pk' | 'ls' | 'hs' | 'bp',
  fc: number,
  q: number,
  gainDb: number,
  fHz: number,
  sr = 48000,
): number {
  const safeFc = clamp(fc, 10, sr * 0.48);
  const safeQ = Math.max(0.1, q);
  const w0 = (2 * Math.PI * safeFc) / sr;
  const cosw0 = Math.cos(w0);
  const sinw0 = Math.sin(w0);
  const alpha = sinw0 / (2 * safeQ);
  const A = Math.pow(10, gainDb / 40);

  let b0 = 1, b1 = 0, b2 = 0, a0 = 1, a1 = 0, a2 = 0;
  if (kind === 'lp') {
    b0 = (1 - cosw0) / 2; b1 = 1 - cosw0; b2 = (1 - cosw0) / 2;
    a0 = 1 + alpha; a1 = -2 * cosw0; a2 = 1 - alpha;
  } else if (kind === 'hp') {
    b0 = (1 + cosw0) / 2; b1 = -(1 + cosw0); b2 = (1 + cosw0) / 2;
    a0 = 1 + alpha; a1 = -2 * cosw0; a2 = 1 - alpha;
  } else if (kind === 'bp') {
    b0 = alpha; b1 = 0; b2 = -alpha;
    a0 = 1 + alpha; a1 = -2 * cosw0; a2 = 1 - alpha;
  } else if (kind === 'pk') {
    b0 = 1 + alpha * A; b1 = -2 * cosw0; b2 = 1 - alpha * A;
    a0 = 1 + alpha / A; a1 = -2 * cosw0; a2 = 1 - alpha / A;
  } else if (kind === 'ls') {
    const sqA = Math.sqrt(A);
    b0 = A * ((A + 1) - (A - 1) * cosw0 + 2 * sqA * alpha);
    b1 = 2 * A * ((A - 1) - (A + 1) * cosw0);
    b2 = A * ((A + 1) - (A - 1) * cosw0 - 2 * sqA * alpha);
    a0 = (A + 1) + (A - 1) * cosw0 + 2 * sqA * alpha;
    a1 = -2 * ((A - 1) + (A + 1) * cosw0);
    a2 = (A + 1) + (A - 1) * cosw0 - 2 * sqA * alpha;
  } else {
    const sqA = Math.sqrt(A);
    b0 = A * ((A + 1) + (A - 1) * cosw0 + 2 * sqA * alpha);
    b1 = -2 * A * ((A - 1) + (A + 1) * cosw0);
    b2 = A * ((A + 1) + (A - 1) * cosw0 - 2 * sqA * alpha);
    a0 = (A + 1) - (A - 1) * cosw0 + 2 * sqA * alpha;
    a1 = 2 * ((A - 1) - (A + 1) * cosw0);
    a2 = (A + 1) - (A - 1) * cosw0 - 2 * sqA * alpha;
  }

  const w = (2 * Math.PI * fHz) / sr;
  const cw = Math.cos(w);
  const sw = Math.sin(w);
  const c2w = Math.cos(2 * w);
  const s2w = Math.sin(2 * w);
  const numRe = (b0 + b1 * cw + b2 * c2w) / a0;
  const numIm = -(b1 * sw + b2 * s2w) / a0;
  const denRe = (a0 + a1 * cw + a2 * c2w) / a0;
  const denIm = -(a1 * sw + a2 * s2w) / a0;
  const magSq = (numRe * numRe + numIm * numIm) / Math.max(1e-18, denRe * denRe + denIm * denIm);
  return 10 * Math.log10(Math.max(1e-12, magSq));
}

function slopeToStages(slopeIdx: number): number {
  return slopeIdx <= 0 ? Math.ceil(-slopeIdx / 12) : slopeIdx;
}

function evalEqResponseDb(type: string, params: Record<string, number>, f: number): number {
  switch (type) {
    case 'LoPassFilter':
      return slopeToStages(Math.round(params.slope ?? 0)) * biquadMagDb('lp', params.frequency ?? 1000, 0.7071, 0, f);
    case 'HiPassFilter':
      return slopeToStages(Math.round(params.slope ?? 0)) * biquadMagDb('hp', params.frequency ?? 100, 0.7071, 0, f);
    case 'BandPassFilter':
    case 'NarrowRange':
      return (
        slopeToStages(Math.round(params.highPassSlope ?? 0)) * biquadMagDb('hp', params.highPassFrequency ?? 200, 0.7071, 0, f) +
        slopeToStages(Math.round(params.lowPassSlope ?? 0)) * biquadMagDb('lp', params.lowPassFrequency ?? 4000, 0.7071, 0, f)
      );
    case 'Exciter':
      return slopeToStages(Math.round(params.highPassSlope ?? 0)) * biquadMagDb('hp', params.highPassFrequency ?? 3000, 0.7071, 0, f);
    case 'TiltEQ': {
      const pivot = clamp(params.pivotFrequency ?? 1000, 100, 10000);
      const slope = clamp(params.slope ?? 0, -12, 12);
      return clamp(slope * (Math.log2(Math.max(10, f) / pivot) / 3.5), -18, 18);
    }
    case 'ToneControl':
      return (
        biquadMagDb('ls', 100, 0.7071, params.bass ?? 0, f) +
        biquadMagDb('pk', 1000, 0.85, params.mid ?? 0, f) +
        biquadMagDb('hs', 8000, 0.7071, params.treble ?? 0, f)
      );
    case 'CombFilter': {
      const f0 = Math.max(20, params.fundamentalFrequency ?? 440);
      const fb = clamp(params.feedbackGain ?? 0.5, -0.95, 0.95);
      const mix = clamp((params.dryWetMix ?? 50) / 100, 0, 1);
      const sign = Math.round(params.combType ?? 0) === 1 ? -1 : 1;
      const theta = (2 * Math.PI * f) / f0;
      const hRe = 1 + sign * fb * Math.cos(theta);
      const hIm = -sign * fb * Math.sin(theta);
      const combMag = 1 / Math.max(0.05, Math.sqrt(hRe * hRe + hIm * hIm));
      return clamp(20 * Math.log10(Math.max(1e-4, (1 - mix) + mix * combMag)), -24, 24);
    }
    case 'FifteenBandGEQ': {
      let db = 0;
      for (let i = 0; i < 15; i++) {
        const g = params[`bandGain_${i}`] ?? params[`g${i}`] ?? 0;
        if (Math.abs(g) > 0.01) db += biquadMagDb('pk', GEQ_15_FREQS[i], 2.1, g, f);
      }
      return db;
    }
    case 'FiveBandPEQ':
    case 'FifteenBandPEQ': {
      const bands = type === 'FiveBandPEQ' ? 5 : 15;
      let db = params.masterGain ?? 0;
      for (let i = 0; i < bands; i++) {
        if ((params[`enabledBands_${i}`] ?? 1) < 0.5) continue;
        const fc = params[`frequencies_${i}`] ?? (type === 'FiveBandPEQ' ? FIVE_BAND_DEFAULTS[i] : GEQ_15_FREQS[i]);
        const g = params[`gains_${i}`] ?? 0;
        const q = params[`qValues_${i}`] ?? 1.4;
        const ft = Math.round(params[`filterTypes_${i}`] ?? 0);
        const kind = ft === 1 ? 'ls' : ft === 2 ? 'hs' : ft === 3 ? 'lp' : ft === 4 ? 'hp' : 'pk';
        if (Math.abs(g) > 0.01 || kind === 'lp' || kind === 'hp') db += biquadMagDb(kind, fc, q, g, f);
      }
      return db;
    }
    case 'FiveBandDynamicEQ': {
      let db = 0;
      for (let i = 0; i < 5; i++) {
        if ((params[`enabledBands_${i}`] ?? 1) < 0.5) continue;
        const fc = params[`frequency_${i}`] ?? DYN_FIVE_DEFAULTS[i];
        const q = params[`q_${i}`] ?? 1.4;
        const g = params[`gain_${i}`] ?? 0;
        const ft = Math.round(params[`filterType_${i}`] ?? 0);
        const kind = ft === 1 ? 'ls' : ft === 2 ? 'hs' : 'pk';
        db += biquadMagDb(kind, fc, q, g, f);
      }
      return db;
    }
    case 'TonalBalanceEQ': {
      let db = 0;
      for (let i = 0; i < 5; i++) {
        if ((params[`adjustEnabled_${i}`] ?? 1) < 0.5) continue;
        const fc = params[`adjustFrequency_${i}`] ?? DYN_FIVE_DEFAULTS[i];
        const q = params[`adjustQ_${i}`] ?? 1.0;
        const g = (params[`adjustGain_${i}`] ?? 0) * ((params.amount ?? 100) / 100);
        const ft = Math.round(params[`adjustType_${i}`] ?? 0);
        const kind = ft === 1 ? 'ls' : ft === 2 ? 'hs' : 'pk';
        db += biquadMagDb(kind, fc, q, g, f);
      }
      return db;
    }
    case 'LoudnessEqualizer': {
      const amount = clamp((params.amount ?? 50) / 100, 0, 1.5);
      return (
        biquadMagDb('ls', 120, 0.7071, (params.lowFrequencyGain ?? 0) + amount * 6.0, f) +
        biquadMagDb('hs', 7500, 0.7071, (params.highFrequencyGain ?? 0) + amount * 3.5, f)
      );
    }
    case 'EarphoneCableSim': {
      const rSrc = Math.max(0.01, params.sourceImpedance ?? 1);
      const rBase = Math.max(4, params.nominalImpedance ?? 16);
      const zLoad = rBase + Math.max(0, params.dcResistance ?? 0);
      let zPeak = 0;
      for (let i = 0; i < 2; i++) {
        if ((params[`resonanceEnabled_${i}`] ?? 1) < 0.5) continue;
        const rf = Math.max(20, params[`resonanceFrequency_${i}`] ?? (i === 0 ? 120 : 2500));
        const rq = Math.max(0.3, params[`resonanceQ_${i}`] ?? 2.0);
        const rz = Math.max(0, params[`resonanceImpedance_${i}`] ?? 20);
        const d = (f / rf - rf / f) * rq;
        zPeak += rz / (1 + d * d);
      }
      const baseRatio = zLoad / (rSrc + zLoad);
      const resRatio = (zLoad + zPeak) / (rSrc + zLoad + zPeak);
      return 20 * Math.log10(Math.max(1e-4, resRatio / Math.max(1e-4, baseRatio)));
    }
    case 'PhaseSelectEQ': {
      if ((params.regionEnabled_0 ?? 1) < 0.5) return 0;
      const loOut = params.outerFrequencyLow_0 ?? 80;
      const loCore = params.coreFrequencyLow_0 ?? 160;
      const hiCore = params.coreFrequencyHigh_0 ?? 4000;
      const hiOut = params.outerFrequencyHigh_0 ?? 8000;
      let w = 0;
      if (f >= loCore && f <= hiCore) w = 1;
      else if (f >= loOut && f < loCore && loCore > loOut) w = (f - loOut) / (loCore - loOut);
      else if (f > hiCore && f <= hiOut && hiOut > hiCore) w = (hiOut - f) / (hiOut - hiCore);
      return w * (params.gain ?? 0);
    }
    case 'HumRemover': {
      const f0 = Math.max(20, params.frequency ?? 60);
      const harmonics = clamp(Math.round(params.harmonics ?? 5), 1, 16);
      const q = 14 + clamp((params.trackingSpeed ?? 50) / 100, 0, 1) * 18;
      let db = 0;
      for (let h = 1; h <= harmonics; h++) {
        const fh = f0 * h;
        if (fh > 20000) break;
        const d = (f / fh - fh / f) * q;
        db -= 24 / (1 + d * d);
      }
      return clamp(db, -30, 0);
    }
    case 'AMRadioSimulator':
    case 'SWRadioSimulator': {
      const txBw = clamp(params.txBandwidth ?? (type === 'AMRadioSimulator' ? 6 : 4.5), 2, 10);
      const ifBw = clamp(params.ifBandwidth ?? (type === 'AMRadioSimulator' ? 12 : 6), 2, 20);
      const tuning = Math.abs(params.tuning ?? 0);
      const tRatio = clamp(tuning / Math.max(0.5, ifBw * 0.5), 0, 2.5);
      const spk = Math.round(params.speaker ?? (type === 'AMRadioSimulator' ? 2 : 1));
      const lpHz = clamp(Math.min(txBw, ifBw * 0.55) * 1000 * (1 - tRatio * 0.25), 500, 18000);
      const hpHz = (type === 'SWRadioSimulator' && Math.round(params.mode ?? 0) !== 0 ? 320 : 200) + tRatio * 180;
      let db = biquadMagDb('hp', hpHz, 0.7071, 0, f) + biquadMagDb('lp', lpHz, 0.7071, 0, f);
      if (spk === 1) db += biquadMagDb('hp', 380, 0.85, 0, f) + biquadMagDb('lp', 3200, 0.9, 0, f);
      else if (spk === 2) db += biquadMagDb('hp', 180, 0.75, 0, f) + biquadMagDb('lp', 4800, 0.8, 0, f);
      return db;
    }
    case 'FMRadioSimulator':
    case 'TVAudioSimulator': {
      const ifBw = clamp(params.ifBandwidth ?? 230, 80, 240);
      const tuning = Math.abs(params.tuning ?? 0);
      const tRatio = clamp(tuning / Math.max(10, ifBw * 0.5), 0, 2.5);
      const stdIdx = Math.round(params.standard ?? 0);
      const baseLp = type === 'TVAudioSimulator'
        ? (stdIdx === 6 ? 11000 : stdIdx === 7 ? 9500 : stdIdx === 4 || stdIdx === 5 ? 15000 : 14000)
        : 15500;
      const lpHz = clamp(Math.min(baseLp, ifBw * 65 * (1 - tRatio * 0.18)), 2500, 18000);
      return biquadMagDb('hp', type === 'FMRadioSimulator' ? 30 : 45, 0.7071, 0, f) + biquadMagDb('lp', lpHz, 0.7071, 0, f);
    }
    case 'VinylSimulator': {
      const hf = clamp(params.highFrequencyCutoff ?? 16000, 4000, 22000);
      const radius = clamp(params.radius ?? 10, 4, 15);
      const speed = Math.round(params.speed ?? 0);
      const innerLoss = clamp((12 - radius) * 0.9 + (speed === 0 ? 0.5 : 0), 0, 8);
      const effHf = clamp(hf * (1 - innerLoss * 0.05), 3500, 20000);
      return (
        biquadMagDb('hp', 22, 0.7071, 0, f) +
        biquadMagDb('lp', effHf, 0.75, 0, f) +
        biquadMagDb('pk', 65, 1.2, clamp((params.trackingForce ?? 2) * 0.35, 0, 2.5), f)
      );
    }
    case 'DSD64IMDSimulator': {
      const hpf = clamp(params.imdPathHpf ?? 8000, 1000, 20000);
      const ultra = clamp(params.ultrasonicLevel ?? -30, -80, 0);
      const amt = clamp((params.amount ?? 50) / 100, 0, 1.5);
      const rise = biquadMagDb('hp', hpf, 0.7071, 0, f);
      return clamp((rise + 24) * 0.45 * amt + (ultra + 40) * 0.12 - 12, -30, 18);
    }
    default:
      return 0;
  }
}

function evalTubeOutput(x: number, params: Record<string, number>): number {
  const inVolDb = clamp(params.inputVolume ?? -44.0059, -96, 0);
  const inputGain = Math.pow(10, inVolDb / 20);
  const tube = Math.round(clamp(params.tube ?? 0, 0, 3));
  const biasPct = clamp(params.bias ?? 0, -50, 50) / 100;
  const plateV = clamp(params.plateVoltage ?? 250, 150, 300);
  const sourceZ = clamp(params.sourceImpedance ?? 10, 0.6, 100);
  const inputRefV = clamp(params.inputReference ?? 2.828, 0.1, 300);
  const nfb = clamp(params.negativeFeedback ?? 3, 0, 30);
  const outputStage = Math.round(clamp(params.outputStage ?? 1, 0, 2));
  const powerTube = Math.round(clamp(params.powerTube ?? 0, 0, 3));
  const powerBPlus = clamp(params.powerBPlus ?? 329.696, 300, 470);
  const cathodeR = clamp(params.cathodeResistor ?? 270, 270, 500);
  const screenTap = Math.round(clamp(params.screenTap ?? 0, 0, 2));
  const primaryZ = [6.0, 6.6, 8.0][Math.round(clamp(params.primaryImpedance ?? 2, 0, 2))] ?? 8.0;
  const speakerLoad = [4.0, 8.0, 15.0, 16.0][Math.round(clamp(params.speakerLoad ?? 2, 0, 3))] ?? 15.0;
  const actualLoad = clamp(params.actualSpeakerLoad ?? 15, 2, 32);
  const autoGainRed = (params.autoGainReduction ?? 1) >= 0.5;
  const seTube = Math.round(clamp(params.seTube ?? 0, 0, 1));
  const seBPlus = clamp(params.seBPlus ?? 400, 250, 450);
  const seCathodeR = clamp(params.seCathodeResistor ?? 1000, 700, 1300);
  const sePrimaryZ = [2.5, 3.5, 5.0][Math.round(clamp(params.sePrimaryImpedance ?? 1, 0, 2))] ?? 3.5;
  const trimDb = clamp((params.outputTrim ?? -7.372) + (params.safetyTrim ?? 0), -96, 48);
  const trim = Math.pow(10, trimDb / 20);
  const mix = clamp((params.mix ?? 100) / 100, 0, 1);

  const preDriveBase = tube === 0 ? 3.2 : tube === 1 ? 2.1 : tube === 2 ? 1.4 : 0;
  const srcAtten = 100 / (100 + sourceZ * 0.4);
  const inScale = clamp(inputGain * (inputRefV / 2.828) * srcAtten * 16.0, 0.02, 16.0);
  const kPre = tube === 3 ? 0 : (preDriveBase * (250 / plateV)) / (1 + nfb * 0.08);
  const bpPre = biasPct * 0.3;
  const offPre = tube === 3 ? 0 : Math.tanh(bpPre * kPre);

  const loadMismatch = clamp(actualLoad / Math.max(1, speakerLoad), 0.25, 4);
  let kOut = 0;
  if (outputStage === 1) {
    const pGain = powerTube === 0 ? 1.35 : powerTube === 1 ? 1.15 : powerTube === 2 ? 1.05 : 0.95;
    const tapLin = screenTap === 0 ? 1.0 : screenTap === 1 ? 0.88 : 0.78;
    kOut =
      (pGain * tapLin * (330 / powerBPlus) * Math.pow(270 / cathodeR, 0.25) * (primaryZ / 8) * Math.pow(loadMismatch, 0.25)) /
      (1 + nfb * 0.06);
  } else if (outputStage === 2) {
    const sGain = seTube === 0 ? 1.25 : 1.45;
    kOut =
      (sGain * (400 / seBPlus) * Math.pow(1000 / seCathodeR, 0.25) * (sePrimaryZ / 3.5) * Math.pow(loadMismatch, 0.25)) /
      (1 + nfb * 0.04);
  }
  const asymOut = outputStage === 2 ? 0.22 : 0.04;
  const agrComp = autoGainRed ? 1 / (1 + 0.15 * kPre + 0.12 * kOut) : 1;

  let w = x;
  if (tube !== 3) {
    const s = w * inScale;
    w = (Math.tanh((s + 0.14 * s * s + bpPre) * kPre) - offPre) / Math.max(0.25, kPre * 0.5);
  }
  if (outputStage !== 0) {
    w = Math.tanh((w + asymOut * w * w) * kOut) / Math.max(0.25, kOut * 0.7);
  }
  const out = w * trim * agrComp;
  return x * (1 - mix) + out * mix;
}

function evalDynamicsOutputDb(type: string, params: Record<string, number>, inDb: number): number {
  if (type === 'AutoLeveler') {
    const target = clamp(params.targetLufs ?? -18, -48, 0);
    const maxG = clamp(params.maxGain ?? 12, 0, 36);
    const minG = clamp(params.minGain ?? -12, -36, 0);
    const gate = clamp(params.noiseGate ?? -50, -80, -10);
    if (inDb < gate) return inDb;
    const needed = clamp(target - inDb, minG, maxG);
    return clamp(inDb + needed, -72, 12);
  }
  const th = params.threshold ?? -24;
  const ratio = Math.max(0.05, params.ratio ?? 4);
  const knee = Math.max(0, params.knee ?? 3);
  const gain = params.gain ?? 0;
  let outDb = inDb;

  if (type === 'Compressor') {
    const diff = inDb - th;
    if (2 * diff < -knee) outDb = inDb;
    else if (2 * Math.abs(diff) <= knee && knee > 0) {
      outDb = inDb + ((1 / ratio - 1) * (diff + knee / 2) * (diff + knee / 2)) / (2 * knee);
    } else outDb = th + diff / ratio;
  } else {
    const diff = th - inDb;
    const under = diff <= -knee / 2 ? 0 : diff >= knee / 2 ? diff : (diff + knee / 2) ** 2 / (2 * knee);
    outDb = inDb + Math.max(-96, (1 - ratio) * under);
  }
  return clamp(outDb + gain, -72, 12);
}

export const FxModuleGraph: React.FC<FxModuleGraphProps> = ({ type, params }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(200, Math.floor(rect.width));
    const h = 112;
    if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#0D0F12';
    ctx.fillRect(0, 0, w, h);

    const padL = 28, padR = 8, padT = 8, padB = 18;
    const pw = w - padL - padR;
    const ph = h - padT - padB;
    ctx.font = '9px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.lineWidth = 1;

    const drawFreqGrid = (dbRange: number) => {
      const minLog = Math.log10(20), maxLog = Math.log10(20000);
      ctx.strokeStyle = '#1E232B';
      for (const freq of [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000]) {
        const x = padL + ((Math.log10(freq) - minLog) / (maxLog - minLog)) * pw;
        ctx.beginPath(); ctx.moveTo(x, padT); ctx.lineTo(x, padT + ph); ctx.stroke();
        if (freq === 20 || freq === 100 || freq === 1000 || freq === 10000 || freq === 20000) {
          ctx.fillStyle = '#636B78'; ctx.textAlign = 'center';
          ctx.fillText(freq >= 1000 ? `${freq / 1000}k` : `${freq}`, x, h - 5);
        }
      }
      for (const db of [-dbRange, 0, dbRange]) {
        const y = padT + (1 - (db + dbRange) / (2 * dbRange)) * ph;
        ctx.strokeStyle = db === 0 ? '#2A303B' : '#1E232B';
        ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(padL + pw, y); ctx.stroke();
        ctx.fillStyle = '#636B78'; ctx.textAlign = 'right';
        ctx.fillText(`${db > 0 ? '+' : ''}${db}`, padL - 4, y + 3);
      }
      return { minLog, maxLog };
    };

    if (type === 'Compressor' || type === 'Expander' || type === 'Gate' || type === 'AutoLeveler') {
      ctx.strokeStyle = '#1E232B';
      for (const db of [-60, -45, -30, -15, 0]) {
        const x = padL + ((db + 60) / 60) * pw;
        const y = padT + (1 - (db + 60) / 60) * ph;
        ctx.beginPath(); ctx.moveTo(x, padT); ctx.lineTo(x, padT + ph); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(padL + pw, y); ctx.stroke();
        ctx.fillStyle = '#636B78';
        ctx.textAlign = 'center'; ctx.fillText(`${db}`, x, h - 5);
        ctx.textAlign = 'right'; ctx.fillText(`${db}`, padL - 4, y + 3);
      }
      ctx.strokeStyle = '#2A303B'; ctx.setLineDash([3, 3]);
      ctx.beginPath(); ctx.moveTo(padL, padT + ph); ctx.lineTo(padL + pw, padT); ctx.stroke();
      ctx.setLineDash([]);
      ctx.strokeStyle = type === 'AutoLeveler' ? '#5EC28A' : '#4FA3C7';
      ctx.lineWidth = 1.75;
      ctx.beginPath();
      for (let i = 0; i <= 120; i++) {
        const inDb = -60 + (i / 120) * 60;
        const outDb = evalDynamicsOutputDb(type, params, inDb);
        const x = padL + ((inDb + 60) / 60) * pw;
        const y = padT + clamp(1 - (outDb + 60) / 60, 0, 1) * ph;
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.stroke();
      if (type === 'AutoLeveler') {
        ctx.fillStyle = '#9BA3B0'; ctx.textAlign = 'left';
        ctx.fillText(`TGT ${(params.targetLufs ?? -18).toFixed(1)} LUFS · GATE ${(params.noiseGate ?? -50).toFixed(0)} dB`, padL + 5, padT + 10);
      }
    } else if (type === 'MultibandCompressor' || type === 'MultibandExpander' || type === 'MultibandTransient') {
      const { minLog, maxLog } = drawFreqGrid(18);
      const xovers = type === 'MultibandTransient'
        ? [params.frequency1 ?? 250, params.frequency2 ?? 2500]
        : [params.frequency1 ?? 120, params.frequency2 ?? 600, params.frequency3 ?? 2500, params.frequency4 ?? 8000];
      ctx.strokeStyle = '#C99E52'; ctx.setLineDash([3, 3]);
      for (const fx of xovers) {
        const x = padL + clamp((Math.log10(Math.max(20, fx)) - minLog) / (maxLog - minLog), 0, 1) * pw;
        ctx.beginPath(); ctx.moveTo(x, padT); ctx.lineTo(x, padT + ph); ctx.stroke();
      }
      ctx.setLineDash([]);
      const midY = padT + ph / 2;
      const gShift = type === 'MultibandTransient' ? clamp(params.transientGain ?? 0, -18, 18) : clamp(params.gain ?? 0, -18, 18);
      ctx.strokeStyle = '#4FA3C7'; ctx.lineWidth = 1.75;
      ctx.beginPath(); ctx.moveTo(padL, midY - (gShift / 18) * (ph / 2)); ctx.lineTo(padL + pw, midY - (gShift / 18) * (ph / 2)); ctx.stroke();
      ctx.fillStyle = '#9BA3B0'; ctx.textAlign = 'left';
      ctx.fillText(
        type === 'MultibandTransient'
          ? `3-BAND · TRANS ${(params.transientGain ?? 0).toFixed(1)} / SUS ${(params.sustainGain ?? 0).toFixed(1)} dB`
          : `5-BAND · TH ${(params.threshold ?? -24).toFixed(0)} dB · R ${(params.ratio ?? 4).toFixed(1)}:1`,
        padL + 5, padT + 10,
      );
    } else if (type === 'TransientShaper' || type === 'PowerAmpSag' || type === 'IRReverb' || type === 'ClickRemover') {
      // Envelope / time-domain response plots
      ctx.strokeStyle = '#1E232B';
      for (let i = 0; i <= 4; i++) {
        const x = padL + (i / 4) * pw;
        const y = padT + (i / 4) * ph;
        ctx.beginPath(); ctx.moveTo(x, padT); ctx.lineTo(x, padT + ph); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(padL + pw, y); ctx.stroke();
      }
      ctx.strokeStyle = type === 'PowerAmpSag' ? '#C99E52' : type === 'ClickRemover' ? '#E06C75' : '#4FA3C7';
      ctx.lineWidth = 1.75;
      ctx.beginPath();
      for (let i = 0; i <= 140; i++) {
        const t = i / 140;
        let v = 0.5;
        if (type === 'TransientShaper') {
          const tGain = clamp(params.transientGain ?? 0, -18, 18) / 18;
          const sGain = clamp(params.sustainGain ?? 0, -18, 18) / 18;
          const fast = Math.exp(-t * (10 / Math.max(0.5, (params.fastAttack ?? 1) * 0.25 + 1)));
          const slow = Math.exp(-t * 2.2) * (1 - Math.exp(-t * 14));
          v = clamp(0.15 + 0.55 * (Math.exp(-t * 3.0) + tGain * 0.45 * fast + sGain * 0.4 * slow), 0.02, 0.98);
        } else if (type === 'PowerAmpSag') {
          const sens = clamp(params.sagSensitivity ?? 50, 0, 100) / 100;
          const stab = clamp(params.powerStability ?? 50, 0, 100) / 100;
          const sagDepth = sens * (1 - stab * 0.65) * 0.7;
          v = t < 0.15 ? 0.9 : 0.9 - sagDepth * (1 - Math.exp(-(t - 0.15) * 6)) * Math.exp(-(t - 0.15) * 1.4);
        } else if (type === 'IRReverb') {
          const preFrac = clamp((params.preDelay ?? 0) / 200, 0, 0.4);
          const wet = clamp(Math.pow(10, clamp(params.wetLevel ?? -6, -48, 6) / 20), 0.05, 1.5);
          if (t < preFrac) v = (params.dryEnabled ?? 1) >= 0.5 && t < 0.03 ? 0.88 : 0.05;
          else v = clamp(0.05 + 0.85 * Math.min(1, wet) * Math.exp(-(t - preFrac) * 4.2), 0.02, 0.98);
        } else {
          // ClickRemover spike & repair window
          const sens = clamp(params.sensitivity ?? 50, 0, 100) / 100;
          const th = 0.85 - sens * 0.55;
          const pulse = Math.exp(-Math.pow((t - 0.5) / 0.025, 2));
          v = Math.min(0.95, 0.18 + pulse * 0.82);
          if (i === 0) {
            ctx.save(); ctx.strokeStyle = '#C99E52'; ctx.setLineDash([3, 3]);
            const ty = padT + (1 - th) * ph;
            ctx.beginPath(); ctx.moveTo(padL, ty); ctx.lineTo(padL + pw, ty); ctx.stroke();
            ctx.restore();
          }
        }
        const x = padL + t * pw;
        const y = padT + (1 - clamp(v, 0, 1)) * ph;
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.stroke();
      ctx.fillStyle = '#9BA3B0'; ctx.textAlign = 'left';
      const label = type === 'PowerAmpSag'
        ? `SAG ${(params.sagSensitivity ?? 50).toFixed(0)}% · ${(params.monoblock ?? 0) >= 0.5 ? 'MONO' : 'SHARED'}`
        : type === 'IRReverb'
          ? `PRE ${(params.preDelay ?? 0).toFixed(0)} ms · WET ${(params.wetLevel ?? -6).toFixed(1)} dB`
          : type === 'ClickRemover'
            ? `SENS ${(params.sensitivity ?? 50).toFixed(0)}% · LEN ${(params.maxRepairLength ?? 32).toFixed(0)}`
            : `ATK ${(params.fastAttack ?? 1).toFixed(1)} ms · REL ${(params.fastRelease ?? 50).toFixed(0)} ms`;
      ctx.fillText(label, padL + 5, padT + 10);
    } else if (type === 'SubSynth') {
      const { minLog, maxLog } = drawFreqGrid(24);
      const drawCurve = (fn: (f: number) => number, color: string) => {
        ctx.strokeStyle = color; ctx.lineWidth = 1.6; ctx.beginPath();
        for (let i = 0; i <= 160; i++) {
          const t = i / 160;
          const f = Math.pow(10, minLog + t * (maxLog - minLog));
          const db = clamp(fn(f), -24, 24);
          const x = padL + t * pw;
          const y = padT + (1 - (db + 24) / 48) * ph;
          if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        }
        ctx.stroke();
      };
      drawCurve(
        (f) =>
          (params.subLevel ?? 0) +
          slopeToStages(Math.round(params.subHighPassSlope ?? 0)) * biquadMagDb('hp', params.subHighPassFrequency ?? 30, 0.7071, 0, f) +
          slopeToStages(Math.round(params.subLowPassSlope ?? 0)) * biquadMagDb('lp', params.subLowPassFrequency ?? 110, 0.7071, 0, f),
        '#C99E52',
      );
      drawCurve(
        (f) =>
          (params.dryLevel ?? 0) +
          slopeToStages(Math.round(params.dryHighPassSlope ?? 0)) * biquadMagDb('hp', params.dryHighPassFrequency ?? 80, 0.7071, 0, f),
        '#4FA3C7',
      );
    } else if (
      type === 'TubeSimulator' ||
      type === 'Saturation' ||
      type === 'HardClipping' ||
      type === 'HarmonicDistortion' ||
      type === 'DynamicSaturation' ||
      type === 'MultibandSaturation' ||
      type === 'ClipRestorer'
    ) {
      ctx.strokeStyle = '#1E232B';
      for (const v of [-1, -0.5, 0, 0.5, 1]) {
        const x = padL + ((v + 1) / 2) * pw;
        const y = padT + (1 - (v + 1) / 2) * ph;
        ctx.beginPath(); ctx.moveTo(x, padT); ctx.lineTo(x, padT + ph); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(padL + pw, y); ctx.stroke();
      }
      ctx.fillStyle = '#636B78';
      ctx.textAlign = 'right'; ctx.fillText('+1', padL - 4, padT + 6); ctx.fillText('0', padL - 4, padT + ph / 2 + 3); ctx.fillText('-1', padL - 4, padT + ph);
      ctx.textAlign = 'center'; ctx.fillText('-1', padL, h - 5); ctx.fillText('0', padL + pw / 2, h - 5); ctx.fillText('+1', padL + pw, h - 5);
      ctx.strokeStyle = '#2A303B'; ctx.setLineDash([3, 3]);
      ctx.beginPath(); ctx.moveTo(padL, padT + ph); ctx.lineTo(padL + pw, padT); ctx.stroke();
      ctx.setLineDash([]);
      ctx.strokeStyle = type === 'TubeSimulator' ? '#C99E52' : type === 'ClipRestorer' ? '#5EC28A' : '#4FA3C7';
      ctx.lineWidth = 1.75;
      ctx.beginPath();
      let maxAbs = 0.001;
      const samples: number[] = [];
      for (let i = 0; i <= 160; i++) {
        const xIn = -1 + (i / 160) * 2;
        let yOut = xIn;
        if (type === 'TubeSimulator') {
          yOut = evalTubeOutput(xIn, params);
        } else if (type === 'HardClipping') {
          const th = Math.pow(10, clamp(params.threshold ?? -6, -48, 0) / 20);
          yOut = Math.round(params.mode ?? 0) === 1 ? Math.tanh(xIn / Math.max(0.05, th)) * th : clamp(xIn, -th, th);
        } else if (type === 'ClipRestorer') {
          const th = Math.pow(10, clamp(params.threshold ?? -1, -24, 0) / 20);
          const og = Math.pow(10, clamp(params.outputGain ?? 0, -24, 12) / 20);
          const a = Math.abs(xIn);
          yOut = (a > th ? Math.sign(xIn) * (th + (a - th) * 1.45) : xIn) * og;
        } else if (type === 'HarmonicDistortion') {
          const sens = clamp(params.sensitivity ?? 1, 0.1, 5);
          const h2 = (params.secondHarmonic ?? 0) / 100;
          const h3 = (params.thirdHarmonic ?? 0) / 100;
          const h4 = (params.fourthHarmonic ?? 0) / 100;
          const h5 = (params.fifthHarmonic ?? 0) / 100;
          const s = xIn * sens;
          yOut = xIn + 0.15 * (h2 * (2 * s * s) + h3 * (4 * s * s * s - 3 * s) + h4 * (8 * s * s * s * s - 8 * s * s) + h5 * (16 * s * s * s * s * s - 20 * s * s * s + 5 * s));
        } else {
          const drive = clamp(params.drive ?? params.distortionDrive ?? 1.5, 0.1, 10);
          const bias = clamp((params.bias ?? params.distortionBias ?? 0) / 100, -1, 1) * 0.35;
          const mix = clamp((params.mix ?? params.distortionMix ?? 100) / 100, 0, 1);
          const g = Math.pow(10, clamp(params.gain ?? params.outputGain ?? 0, -24, 24) / 20);
          const wet = (Math.tanh((xIn + bias) * drive) - Math.tanh(bias * drive)) * g;
          yOut = xIn * (1 - mix) + wet * mix;
        }
        samples.push(yOut);
        maxAbs = Math.max(maxAbs, Math.abs(yOut));
      }
      const normScale = (type === 'TubeSimulator' || type === 'ClipRestorer') && maxAbs > 1.0 ? 1 / maxAbs : 1.0;
      for (let i = 0; i < samples.length; i++) {
        const yv = clamp(samples[i] * normScale, -1.05, 1.05);
        const x = padL + (i / (samples.length - 1)) * pw;
        const y = padT + (1 - (yv + 1) / 2) * ph;
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.stroke();
      if (type === 'TubeSimulator' || type === 'HarmonicDistortion') {
        ctx.fillStyle = '#9BA3B0'; ctx.textAlign = 'left';
        ctx.fillText(
          type === 'TubeSimulator'
            ? `OUT PEAK ${(20 * Math.log10(Math.max(1e-4, maxAbs))).toFixed(1)} dB`
            : `H2:${(params.secondHarmonic ?? 0).toFixed(0)} H3:${(params.thirdHarmonic ?? 0).toFixed(0)}`,
          padL + 5, padT + 10,
        );
      }
    } else {
      // Frequency response curves (EQ, filters, HumRemover, radio/TV/Vinyl/DSD/Exciter)
      const isWide =
        type === 'LoPassFilter' ||
        type === 'HiPassFilter' ||
        type === 'BandPassFilter' ||
        type === 'NarrowRange' ||
        type === 'HumRemover' ||
        type === 'Exciter' ||
        type === 'AMRadioSimulator' ||
        type === 'FMRadioSimulator' ||
        type === 'SWRadioSimulator' ||
        type === 'TVAudioSimulator' ||
        type === 'VinylSimulator' ||
        type === 'DSD64IMDSimulator';
      const dbRange = isWide ? 30 : 18;
      const { minLog, maxLog } = drawFreqGrid(dbRange);

      ctx.strokeStyle =
        type === 'AMRadioSimulator' || type === 'SWRadioSimulator' || type === 'VinylSimulator'
          ? '#C99E52'
          : type === 'HumRemover'
            ? '#E06C75'
            : '#4FA3C7';
      ctx.lineWidth = 1.75;
      ctx.beginPath();
      for (let i = 0; i <= 180; i++) {
        const t = i / 180;
        const f = Math.pow(10, minLog + t * (maxLog - minLog));
        const db = clamp(evalEqResponseDb(type, params, f), -dbRange, dbRange);
        const x = padL + t * pw;
        const y = padT + (1 - (db + dbRange) / (2 * dbRange)) * ph;
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.stroke();

      if (type === 'AMRadioSimulator' || type === 'FMRadioSimulator' || type === 'SWRadioSimulator' || type === 'TVAudioSimulator') {
        ctx.fillStyle = '#9BA3B0'; ctx.textAlign = 'left';
        ctx.fillText(`SIG ${(params.signal ?? 0).toFixed(0)} · IF ${(params.ifBandwidth ?? 0).toFixed(0)} kHz · TUNE ${(params.tuning ?? 0).toFixed(1)}`, padL + 5, padT + 10);
      }
    }
  }, [type, params]);

  return (
    <div className="rounded-[4px] border border-[#232730] bg-[#0D0F12] overflow-hidden">
      <canvas ref={canvasRef} className="block w-full h-[112px]" />
    </div>
  );
};
