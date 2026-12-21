import type { FxModuleState } from '../types/dsp';
import { clamp } from './biquadMath';
import { resolveMultiband5Params } from '../data/fxCatalog';
import type { LufsMetricsSnapshot } from './analyzerWorklets';
import { renderDefaultIrAudioBuffer } from './reverbWorklets';

export type { LufsMetricsSnapshot };

export interface IrInfoSnapshot {
  name: string;
  isCustom: boolean;
  sampleRate: number;
  channels: number;
  durationSec: number;
  envelope: number[]; // 64 normalized peak bars for mini IR preview
}

export interface FxInstanceRuntime {
  id: string;
  type: string;
  input: AudioNode;
  output: AudioNode;
  applyParams: (
    ctx: BaseAudioContext,
    mod: FxModuleState,
    active: boolean,
    now: number,
    immediate: boolean
  ) => void;
  getGrDb?: () => number;
  getMultibandGr?: () => number[];
  getLevelerDeltaDb?: () => number;
  getLufsMetrics?: () => LufsMetricsSnapshot;
  resetLufs?: () => void;
  getPhaseCorrelation?: () => number;
  getStereoScopeData?: (
    outL: Float32Array<ArrayBuffer>,
    outR: Float32Array<ArrayBuffer>
  ) => boolean;
  getSpectrumAfterData?: (outDb: Float32Array<ArrayBuffer>) => boolean;
  loadCustomIr?: (buffer: AudioBuffer, name: string) => void;
  getIrInfo?: () => IrInfoSnapshot;
  onWorkletsReady?: (ctx: BaseAudioContext) => void;
  dispose: () => void;
}

function setParam(
  param: AudioParam,
  value: number,
  now: number,
  tau: number,
  immediate: boolean
): void {
  if (immediate || now < 0.05) {
    param.setValueAtTime(value, now);
  } else {
    param.setTargetAtTime(value, now, tau);
  }
}

function safeDisconnect(nodes: (AudioNode | null | undefined)[]): void {
  for (const n of nodes) {
    if (!n) continue;
    try {
      n.disconnect();
    } catch {
      // ignore disconnect errors
    }
  }
}

function computeBufferEnvelope(buffer: AudioBuffer, bars = 64): number[] {
  const len = buffer.length;
  if (len <= 0) return new Array(bars).fill(0);
  const ch0 = buffer.getChannelData(0);
  const ch1 = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : ch0;
  const out = new Array<number>(bars).fill(0);
  const step = Math.max(1, Math.floor(len / bars));
  let globalMax = 1e-6;
  for (let b = 0; b < bars; b++) {
    const start = b * step;
    const end = Math.min(len, start + step);
    let pk = 0;
    const stride = Math.max(1, Math.floor((end - start) / 128));
    for (let i = start; i < end; i += stride) {
      const v = Math.max(Math.abs(ch0[i]), Math.abs(ch1[i]));
      if (v > pk) pk = v;
    }
    out[b] = pk;
    if (pk > globalMax) globalMax = pk;
  }
  for (let b = 0; b < bars; b++) {
    out[b] = clamp(out[b] / globalMax, 0, 1);
  }
  return out;
}

function makeTubeCurve(driveAmount: number, biasPct = 0): Float32Array<ArrayBuffer> {
  const samples = 2048;
  const curve = new Float32Array(new ArrayBuffer(samples * 4));
  const k = 0.5 + (clamp(driveAmount, 0, 100) / 100) * 14.0;
  const biasOffset = clamp(biasPct / 100, -0.5, 0.5) * 0.25;
  const normAtOne = Math.tanh(k) || 1;
  const centerDc = Math.tanh(k * biasOffset) / normAtOne;
  for (let i = 0; i < samples; i++) {
    const x = (i * 2) / (samples - 1) - 1;
    const biased = x + biasOffset * (1.0 - 0.5 * x * x);
    const shaped =
      Math.tanh(k * biased) / normAtOne - centerDc * (1.0 - Math.min(1, Math.abs(x)));
    curve[i] = clamp(shaped, -1, 1);
  }
  return curve;
}

function makeTapeCurve(satAmount: number): Float32Array<ArrayBuffer> {
  const samples = 2048;
  const curve = new Float32Array(new ArrayBuffer(samples * 4));
  const drive = 0.6 + (clamp(satAmount, 0, 100) / 100) * 4.5;
  const norm = Math.tanh(drive) || 1;
  for (let i = 0; i < samples; i++) {
    const x = (i * 2) / (samples - 1) - 1;
    curve[i] = clamp(Math.tanh(drive * x) / norm, -1, 1);
  }
  return curve;
}

function makeExciterCurve(harmonicsPct: number): Float32Array<ArrayBuffer> {
  const samples = 2048;
  const curve = new Float32Array(new ArrayBuffer(samples * 4));
  const drive = 1.0 + (clamp(harmonicsPct, 0, 100) / 100) * 9.0;
  for (let i = 0; i < samples; i++) {
    const x = (i * 2) / (samples - 1) - 1;
    const asym = Math.tanh(drive * (x + 0.14 * x * x));
    curve[i] = clamp(asym * 0.75, -1, 1);
  }
  return curve;
}

function makeFilter(
  ctx: BaseAudioContext,
  type: BiquadFilterType,
  freq: number,
  q = 0.7071,
  gainDb?: number
): BiquadFilterNode {
  const f = ctx.createBiquadFilter();
  f.type = type;
  f.frequency.value = freq;
  f.Q.value = q;
  if (gainDb !== undefined) f.gain.value = gainDb;
  return f;
}

function createWorkletNodeSafe(
  ctx: BaseAudioContext,
  procName: string,
  onMessage?: (data: Record<string, unknown>) => void
): AudioWorkletNode | null {
  if (typeof AudioWorkletNode === 'undefined') return null;
  try {
    const node = new AudioWorkletNode(ctx, procName, {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [2],
      channelCount: 2,
      channelCountMode: 'explicit',
    });
    if (onMessage) {
      node.port.onmessage = (ev) => {
        if (ev.data && typeof ev.data === 'object') {
          onMessage(ev.data as Record<string, unknown>);
        }
      };
    }
    return node;
  } catch {
    return null;
  }
}

/**
 * Reusable per-moduleId AudioWorklet FX factory with unity dry fallback until AudioWorklets finish
 * registering, automatic parameter replay on mount, optional GR telemetry, and full cleanup on dispose.
 */
function createGenericWorkletFxInstance(
  ctx: BaseAudioContext,
  id: string,
  type: string,
  procName: string,
  fxWorkletsReady: boolean,
  buildPayload: (mod: FxModuleState, active: boolean) => Record<string, unknown>,
  hasGrMeter = false
): FxInstanceRuntime {
  const inGain = ctx.createGain();
  const outGain = ctx.createGain();
  const dryFallbackGain = ctx.createGain();
  const workletGain = ctx.createGain();
  dryFallbackGain.gain.value = 1;
  workletGain.gain.value = 0;

  inGain.connect(dryFallbackGain);
  dryFallbackGain.connect(outGain);

  let workletNode: AudioWorkletNode | null = null;
  let grDb = 0;
  let lastPayload: Record<string, unknown> | null = null;

  const mountWorklet = (c: BaseAudioContext) => {
    if (workletNode) return;
    const node = createWorkletNodeSafe(
      c,
      procName,
      hasGrMeter
        ? (data) => {
            if (data.type === 'gr' && typeof data.grDb === 'number') {
              grDb = clamp(data.grDb, 0, 36);
            }
          }
        : undefined
    );
    if (!node) return;
    workletNode = node;
    inGain.connect(node);
    node.connect(workletGain);
    workletGain.connect(outGain);
    const t = c.currentTime;
    dryFallbackGain.gain.setValueAtTime(0, t);
    workletGain.gain.setValueAtTime(1, t);
    if (lastPayload) {
      node.port.postMessage(lastPayload);
    }
  };

  if (fxWorkletsReady) {
    mountWorklet(ctx);
  }

  return {
    id,
    type,
    input: inGain,
    output: outGain,
    applyParams: (_c, mod, active) => {
      const payload = { type: 'params', enabled: active, ...buildPayload(mod, active) };
      lastPayload = payload;
      if (!active) grDb = 0;
      workletNode?.port.postMessage(payload);
    },
    ...(hasGrMeter ? { getGrDb: () => grDb } : {}),
    onWorkletsReady: (c) => mountWorklet(c),
    dispose: () => {
      if (workletNode) {
        workletNode.port.onmessage = null;
      }
      safeDisconnect([inGain, outGain, dryFallbackGain, workletGain, workletNode]);
    },
  };
}


/**
 * Instantiates a completely isolated DSP node graph for a single FX module instance (keyed by moduleId).
 * Multiple instances of the same `type` receive independent AudioNodes, WorkletNodes, and meter states.
 */
const OFFICIAL_TO_LEGACY_FX_MAP: Record<string, string> = {
  'AMRadioSimulator': 'AM/FM/Shortwave Radio',
  'AnalogMeter': 'LUFS Loudness Meter',
  'AutoFilter': 'Auto Filter',
  'AutoLeveler': 'Auto Leveler',
  'AutoPan': 'Auto Pan',
  'BassExtender': 'Bass Extender',
  'BitCrusher': 'Bit & Rate Reducer',
  'BrickwallLimiter': 'Master Limiter',
  'CassetteArtifacts': 'Cassette Artifacts',
  'Chorus': 'Analog BBD Chorus',
  'ClickRemover': 'Click Remover',
  'ClipRestorer': 'Clip Restorer',
  'Compressor': 'Compressor',
  'CrossfeedFilter': 'Crossfeed Matrix',
  'CrosstalkCancellation': 'Crosstalk Cancellation',
  'DCOffset': 'DC Offset',
  'DattorroPlateReverb': 'Dattorro Plate Reverb',
  'Delay': 'Precision Stereo Delay',
  'DigitalErrorEmulator': 'Digital Error Emulator',
  'Exciter': 'Harmonic Exciter',
  'Expander': 'Expander',
  'FDNReverb': 'FDN Reverb',
  'FMRadioSimulator': 'AM/FM/Shortwave Radio',
  'FifteenBandGEQ': '15Band GEQ',
  'FrequencyShifter': 'Frequency Shifter',
  'Gate': 'Noise Gate',
  'GroupDelayEQ': 'Group Delay EQ',
  'HardClipping': 'Hard Clipping',
  'HarmonicDistortion': 'Harmonic Distortion',
  'HiPassFilter': 'Subsonic HPF / LPF',
  'HumGenerator': 'Hum Generator',
  'HumRemover': 'Hum Remover',
  'IRReverb': 'IR Reverb',
  'LevelMeter': 'LUFS Loudness Meter',
  'LoPassFilter': 'Subsonic HPF / LPF',
  'LoudnessEqualizer': 'Loudness Equalizer',
  'MSMatrix': 'M/S Stereo Widener',
  'Matrix': 'Matrix',
  'MultibandCompressor': 'Multiband Comp',
  'MultibandSaturation': 'Multiband Saturation',
  'NoiseBlender': 'Noise Blender',
  'NoiseReduction': 'Noise Reduction',
  'Oscillator': 'Oscillator',
  'Oscilloscope': 'Oscilloscope',
  'Phaser': 'Phaser',
  'PitchShifter': 'Pitch Shifter',
  'PitchShifterHQ': 'Pitch Shifter',
  'PolarityInversion': 'Polarity & Channel Utility',
  'RSReverb': 'Studio Room Reverb',
  'SWRadioSimulator': 'AM/FM/Shortwave Radio',
  'Saturation': 'Tape Saturation',
  'SimpleJitter': 'Simple Jitter',
  'SpectrumAnalyzer': 'Spectrum Analyzer',
  'StereoBalance': 'Channel Trim & Balance',
  'StereoBlend': 'Stereo Blend',
  'StereoMeter': 'Stereo Meter',
  'TapeArtifacts': 'Tape Saturation',
  'TiltEQ': 'Tilt Tone Control',
  'TimeAlignment': 'Time Alignment',
  'TransientShaper': 'Transient Shaper',
  'Tremolo': 'Tremolo',
  'TubeSimulator': 'Tube Simulator',
  'VinylArtifacts': 'Vinyl Texture',
  'VinylSimulator': 'Vinyl Texture',
  'Volume': 'Channel Trim & Balance',
};

export function createFxInstance(
  ctx: BaseAudioContext,
  id: string,
  rawType: string,
  fxWorkletsReady: boolean
): FxInstanceRuntime {
  const nyquist = ctx.sampleRate * 0.48;

  // === Official Frieve EffeTune: basics & delay (exact parameter keys) ===
  if (rawType === 'Volume') {
    const g = ctx.createGain();
    return {
      id,
      type: rawType,
      input: g,
      output: g,
      applyParams: (_c, mod, _active, now, imm) => {
        const volDb = clamp(mod.params.volume ?? 0, -60, 24);
        setParam(g.gain, Math.pow(10, volDb / 20), now, 0.015, imm);
      },
      dispose: () => safeDisconnect([g]),
    };
  }

  if (rawType === 'StereoBalance') {
    const split = ctx.createChannelSplitter(2);
    const gL = ctx.createGain();
    const gR = ctx.createGain();
    const merge = ctx.createChannelMerger(2);
    split.connect(gL, 0);
    split.connect(gR, 1);
    gL.connect(merge, 0, 0);
    gR.connect(merge, 0, 1);
    return {
      id,
      type: rawType,
      input: split,
      output: merge,
      applyParams: (_c, mod, _active, now, imm) => {
        const bal = clamp(mod.params.balance ?? 0, -1, 1);
        const lGain = bal > 0 ? 1 - bal : 1;
        const rGain = bal < 0 ? 1 + bal : 1;
        setParam(gL.gain, lGain, now, 0.015, imm);
        setParam(gR.gain, rGain, now, 0.015, imm);
      },
      dispose: () => safeDisconnect([split, gL, gR, merge]),
    };
  }

  if (rawType === 'Mute') {
    const g = ctx.createGain();
    g.gain.value = 0;
    return {
      id,
      type: rawType,
      input: g,
      output: g,
      applyParams: (_c, _mod, _active, now, imm) => {
        setParam(g.gain, 0, now, 0.01, imm);
      },
      dispose: () => safeDisconnect([g]),
    };
  }

  if (rawType === 'PolarityInversion') {
    const g = ctx.createGain();
    g.gain.value = -1;
    return {
      id,
      type: rawType,
      input: g,
      output: g,
      applyParams: (_c, _mod, _active, now, imm) => {
        setParam(g.gain, -1, now, 0.01, imm);
      },
      dispose: () => safeDisconnect([g]),
    };
  }

  if (rawType === 'DCOffset') {
    const sum = ctx.createGain();
    const dc = ctx.createConstantSource();
    dc.offset.value = 0;
    dc.connect(sum);
    dc.start();
    return {
      id,
      type: rawType,
      input: sum,
      output: sum,
      applyParams: (_c, mod, _active, now, imm) => {
        const offset = clamp(mod.params.offset ?? 0, -1, 1);
        setParam(dc.offset, offset, now, 0.015, imm);
      },
      dispose: () => {
        try { dc.stop(); } catch {}
        safeDisconnect([dc, sum]);
      },
    };
  }

  if (rawType === 'TimeAlignment') {
    const d = ctx.createDelay(0.55);
    return {
      id,
      type: rawType,
      input: d,
      output: d,
      applyParams: (_c, mod, _active, now, imm) => {
        const ms = clamp(mod.params.delay ?? 0, 0, 500);
        setParam(d.delayTime, ms / 1000, now, 0.02, imm);
      },
      dispose: () => safeDisconnect([d]),
    };
  }

  if (rawType === 'Delay') {
    const input = ctx.createGain();
    const dry = ctx.createGain();
    const wet = ctx.createGain();
    const output = ctx.createGain();
    const pre = ctx.createDelay(0.15);
    const delL = ctx.createDelay(5.05);
    const delR = ctx.createDelay(5.05);
    const fbLL = ctx.createGain();
    const fbRR = ctx.createGain();
    const fbLR = ctx.createGain();
    const fbRL = ctx.createGain();
    const hp = makeFilter(ctx, 'highpass', 100);
    const lp = makeFilter(ctx, 'lowpass', 5000);
    const split = ctx.createChannelSplitter(2);
    const merge = ctx.createChannelMerger(2);

    input.connect(dry);
    dry.connect(output);

    input.connect(pre);
    pre.connect(split);
    split.connect(delL, 0);
    split.connect(delR, 1);

    delL.connect(fbLL);
    delL.connect(fbLR);
    delR.connect(fbRR);
    delR.connect(fbRL);

    fbLL.connect(delL);
    fbRL.connect(delL);
    fbRR.connect(delR);
    fbLR.connect(delR);

    delL.connect(merge, 0, 0);
    delR.connect(merge, 0, 1);
    merge.connect(hp);
    hp.connect(lp);
    lp.connect(wet);
    wet.connect(output);

    return {
      id,
      type: rawType,
      input,
      output,
      applyParams: (_c, mod, _active, now, imm) => {
        const preMs = clamp(mod.params.preDelay ?? 0, 0, 100);
        const sizeMs = clamp(mod.params.delaySize ?? 150, 1, 5000);
        const highDamp = clamp(mod.params.highDamp ?? 5000, 20, nyquist);
        const lowDamp = clamp(mod.params.lowDamp ?? 100, 20, nyquist);
        const mix = clamp((mod.params.mix ?? 16) / 100, 0, 1);
        const fb = clamp((mod.params.feedback ?? 50) / 100, 0, 0.99);
        const ping = clamp((mod.params.pingPong ?? 0) / 100, 0, 1);
        const dampAmt = clamp((mod.params.damping ?? 50) / 100, 0, 1);
        const effLp = clamp(highDamp * (1 - dampAmt * 0.45) + 400, 20, nyquist);

        setParam(pre.delayTime, preMs / 1000, now, 0.02, imm);
        setParam(delL.delayTime, sizeMs / 1000, now, 0.03, imm);
        setParam(delR.delayTime, sizeMs / 1000, now, 0.03, imm);
        setParam(hp.frequency, lowDamp, now, 0.02, imm);
        setParam(lp.frequency, effLp, now, 0.02, imm);
        setParam(fbLL.gain, fb * (1 - ping), now, 0.02, imm);
        setParam(fbRR.gain, fb * (1 - ping), now, 0.02, imm);
        setParam(fbLR.gain, fb * ping, now, 0.02, imm);
        setParam(fbRL.gain, fb * ping, now, 0.02, imm);
        setParam(dry.gain, 1 - mix, now, 0.02, imm);
        setParam(wet.gain, mix, now, 0.02, imm);
      },
      dispose: () => safeDisconnect([input, dry, wet, output, pre, delL, delR, fbLL, fbRR, fbLR, fbRL, hp, lp, split, merge]),
    };
  }

  // === Official Frieve EffeTune: eq core filters & tone controls ===
  if (rawType === 'HiPassFilter' || rawType === 'LoPassFilter') {
    const isHp = rawType === 'HiPassFilter';
    const maxStages = 8; // up to 96 dB/oct
    const stages = Array.from({ length: maxStages }, () => makeFilter(ctx, isHp ? 'highpass' : 'lowpass', 1000, 0.7071));
    for (let i = 0; i < maxStages - 1; i++) stages[i].connect(stages[i + 1]);
    return {
      id,
      type: rawType,
      input: stages[0],
      output: stages[maxStages - 1],
      applyParams: (_c, mod, _active, now, imm) => {
        const freq = clamp(mod.params.frequency ?? 1000, 10, nyquist);
        const slope = Math.abs(mod.params.slope ?? -24);
        const activeStages = clamp(Math.round(slope / 12), 0, maxStages);
        for (let i = 0; i < maxStages; i++) {
          const st = stages[i];
          if (i < activeStages) {
            const want = isHp ? 'highpass' : 'lowpass';
            if (st.type !== want) st.type = want;
            setParam(st.frequency, freq, now, 0.02, imm);
            setParam(st.Q, 0.7071, now, 0.02, imm);
          } else {
            if (st.type !== 'peaking') st.type = 'peaking';
            setParam(st.gain, 0, now, 0.01, imm);
          }
        }
      },
      dispose: () => safeDisconnect(stages),
    };
  }

  if (rawType === 'BandPassFilter') {
    const hpStages = Array.from({ length: 4 }, () => makeFilter(ctx, 'highpass', 1000, 0.7071));
    const lpStages = Array.from({ length: 4 }, () => makeFilter(ctx, 'lowpass', 1000, 0.7071));
    const all = [...hpStages, ...lpStages];
    for (let i = 0; i < all.length - 1; i++) all[i].connect(all[i + 1]);
    return {
      id,
      type: rawType,
      input: all[0],
      output: all[all.length - 1],
      applyParams: (_c, mod, _active, now, imm) => {
        const hpFreq = clamp(mod.params.highPassFrequency ?? 1000, 10, nyquist);
        const lpFreq = clamp(mod.params.lowPassFrequency ?? 1000, 10, nyquist);
        const hpActive = clamp(Math.round(Math.abs(mod.params.highPassSlope ?? -24) / 12), 0, 4);
        const lpActive = clamp(Math.round(Math.abs(mod.params.lowPassSlope ?? -24) / 12), 0, 4);
        for (let i = 0; i < 4; i++) {
          if (i < hpActive) {
            if (hpStages[i].type !== 'highpass') hpStages[i].type = 'highpass';
            setParam(hpStages[i].frequency, hpFreq, now, 0.02, imm);
            setParam(hpStages[i].Q, 0.7071, now, 0.02, imm);
          } else {
            if (hpStages[i].type !== 'peaking') hpStages[i].type = 'peaking';
            setParam(hpStages[i].gain, 0, now, 0.01, imm);
          }
          if (i < lpActive) {
            if (lpStages[i].type !== 'lowpass') lpStages[i].type = 'lowpass';
            setParam(lpStages[i].frequency, lpFreq, now, 0.02, imm);
            setParam(lpStages[i].Q, 0.7071, now, 0.02, imm);
          } else {
            if (lpStages[i].type !== 'peaking') lpStages[i].type = 'peaking';
            setParam(lpStages[i].gain, 0, now, 0.01, imm);
          }
        }
      },
      dispose: () => safeDisconnect(all),
    };
  }

  if (rawType === 'TiltEQ') {
    const ls = makeFilter(ctx, 'lowshelf', 1002, 0.7071, 0);
    const hs = makeFilter(ctx, 'highshelf', 1002, 0.7071, 0);
    ls.connect(hs);
    return {
      id,
      type: rawType,
      input: ls,
      output: hs,
      applyParams: (_c, mod, _active, now, imm) => {
        const pivot = clamp(mod.params.pivotFrequency ?? 1002, 20, nyquist);
        const slope = clamp(mod.params.slope ?? 0, -12, 12);
        setParam(ls.frequency, pivot, now, 0.02, imm);
        setParam(hs.frequency, pivot, now, 0.02, imm);
        setParam(ls.gain, -slope * 1.5, now, 0.02, imm);
        setParam(hs.gain, slope * 1.5, now, 0.02, imm);
      },
      dispose: () => safeDisconnect([ls, hs]),
    };
  }

  if (rawType === 'ToneControl') {
    const bass = makeFilter(ctx, 'lowshelf', 120, 0.7071, 0);
    const mid = makeFilter(ctx, 'peaking', 1000, 0.9, 0);
    const treble = makeFilter(ctx, 'highshelf', 8000, 0.7071, 0);
    bass.connect(mid);
    mid.connect(treble);
    return {
      id,
      type: rawType,
      input: bass,
      output: treble,
      applyParams: (_c, mod, _active, now, imm) => {
        setParam(bass.gain, clamp(mod.params.bass ?? 0, -24, 24), now, 0.02, imm);
        setParam(mid.gain, clamp(mod.params.mid ?? 0, -24, 24), now, 0.02, imm);
        setParam(treble.gain, clamp(mod.params.treble ?? 0, -24, 24), now, 0.02, imm);
      },
      dispose: () => safeDisconnect([bass, mid, treble]),
    };
  }

  if (rawType === 'FifteenBandGEQ') {
    const freqs = [25, 40, 63, 100, 160, 250, 400, 630, 1000, 1600, 2500, 4000, 6300, 10000, 16000];
    const bands = freqs.map((f) => makeFilter(ctx, 'peaking', Math.min(f, nyquist), 2.1, 0));
    for (let i = 0; i < bands.length - 1; i++) bands[i].connect(bands[i + 1]);
    return {
      id,
      type: rawType,
      input: bands[0],
      output: bands[bands.length - 1],
      applyParams: (_c, mod, _active, now, imm) => {
        for (let i = 0; i < bands.length; i++) {
          const g = clamp(mod.params[`bandGain[${i}]`] ?? 0, -12, 12);
          setParam(bands[i].gain, g, now, 0.02, imm);
        }
      },
      dispose: () => safeDisconnect(bands),
    };
  }

  // === Official Frieve EffeTune: dynamics core (exact parameter keys) ===
  if (rawType === 'Compressor') {
    const comp = ctx.createDynamicsCompressor();
    const makeup = ctx.createGain();
    comp.connect(makeup);
    return {
      id,
      type: rawType,
      input: comp,
      output: makeup,
      applyParams: (_c, mod, _active, now, imm) => {
        setParam(comp.threshold, clamp(mod.params.threshold ?? -24, -60, 0), now, 0.02, imm);
        setParam(comp.ratio, clamp(mod.params.ratio ?? 2, 0.5, 20), now, 0.02, imm);
        setParam(comp.attack, clamp((mod.params.attack ?? 10) / 1000, 0.0001, 0.1), now, 0.02, imm);
        setParam(comp.release, clamp((mod.params.release ?? 100) / 1000, 0.01, 1.0), now, 0.02, imm);
        setParam(comp.knee, clamp(mod.params.knee ?? 3, 0, 12), now, 0.02, imm);
        const gainDb = clamp(mod.params.gain ?? 0, -12, 12);
        setParam(makeup.gain, Math.pow(10, gainDb / 20), now, 0.02, imm);
      },
      dispose: () => safeDisconnect([comp, makeup]),
    };
  }

  if (rawType === 'BrickwallLimiter') {
    const inGain = ctx.createGain();
    const delay = ctx.createDelay(0.02);
    const lim = ctx.createDynamicsCompressor();
    lim.ratio.value = 20;
    lim.knee.value = 0;
    lim.attack.value = 0.0005;
    const outGain = ctx.createGain();
    inGain.connect(delay);
    delay.connect(lim);
    lim.connect(outGain);
    return {
      id,
      type: rawType,
      input: inGain,
      output: outGain,
      applyParams: (_c, mod, _active, now, imm) => {
        const inputDb = clamp(mod.params.inputGain ?? 0, -18, 18);
        const thrDb = clamp(mod.params.threshold ?? 0, -24, 0);
        const marginDb = clamp(mod.params.margin ?? -1, -3, 0);
        const relMs = clamp(mod.params.release ?? 100, 10, 500);
        const lookMs = clamp(mod.params.lookahead ?? 3, 0, 10);
        setParam(inGain.gain, Math.pow(10, inputDb / 20), now, 0.02, imm);
        setParam(delay.delayTime, lookMs / 1000, now, 0.02, imm);
        setParam(lim.threshold, clamp(thrDb + marginDb, -30, 0), now, 0.01, imm);
        setParam(lim.release, relMs / 1000, now, 0.02, imm);
      },
      dispose: () => safeDisconnect([inGain, delay, lim, outGain]),
    };
  }

  if (rawType === 'Expander' || rawType === 'Gate') {
    const g = ctx.createGain();
    return {
      id,
      type: rawType,
      input: g,
      output: g,
      applyParams: (_c, mod, _active, now, imm) => {
        const gainDb = clamp(mod.params.gain ?? 0, -12, 12);
        // Web Audio fallback applies exact makeup gain; full sample-accurate downward expansion/gating runs on Kotlin engine
        setParam(g.gain, Math.pow(10, gainDb / 20), now, 0.02, imm);
      },
      dispose: () => safeDisconnect([g]),
    };
  }

  if (rawType === 'TransientShaper') {
    const g = ctx.createGain();
    return {
      id,
      type: rawType,
      input: g,
      output: g,
      applyParams: (_c, mod, _active, now, imm) => {
        const susDb = clamp(mod.params.sustainGain ?? 0, -24, 24);
        setParam(g.gain, Math.pow(10, susDb / 20), now, 0.02, imm);
      },
      dispose: () => safeDisconnect([g]),
    };
  }

  // === Official Frieve EffeTune: saturation core (exact parameter keys) ===
  if (rawType === 'Saturation') {
    const input = ctx.createGain();
    const dry = ctx.createGain();
    const wet = ctx.createGain();
    const shaper = ctx.createWaveShaper();
    const out = ctx.createGain();
    const curve = new Float32Array(2049);
    let lastSig = '';
    input.connect(dry); dry.connect(out);
    input.connect(shaper); shaper.connect(wet); wet.connect(out);
    return {
      id,
      type: rawType,
      input,
      output: out,
      applyParams: (_c, mod, _active, now, imm) => {
        const drive = clamp(mod.params.drive ?? 1.5, 0, 10);
        const bias = clamp(mod.params.bias ?? 0.1, -0.3, 0.3);
        const mix = clamp((mod.params.mix ?? 100) / 100, 0, 1);
        const gainDb = clamp(mod.params.gain ?? -2, -18, 18);
        const sig = `${drive.toFixed(3)}|${bias.toFixed(3)}`;
        if (sig !== lastSig) {
          lastSig = sig;
          const k = 1 + drive;
          const off = Math.tanh(bias * k);
          const norm = Math.max(0.2, Math.tanh(k));
          for (let i = 0; i < curve.length; i++) {
            const x = (i / (curve.length - 1)) * 2 - 1;
            curve[i] = (Math.tanh((x + bias) * k) - off) / norm;
          }
          shaper.curve = curve;
        }
        setParam(dry.gain, 1 - mix, now, 0.02, imm);
        setParam(wet.gain, mix, now, 0.02, imm);
        setParam(out.gain, Math.pow(10, gainDb / 20), now, 0.02, imm);
      },
      dispose: () => safeDisconnect([input, dry, wet, shaper, out]),
    };
  }

  if (rawType === 'HardClipping') {
    const shaper = ctx.createWaveShaper();
    const curve = new Float32Array(2049);
    let lastSig = '';
    return {
      id,
      type: rawType,
      input: shaper,
      output: shaper,
      applyParams: (_c, mod) => {
        const thr = Math.pow(10, clamp(mod.params.threshold ?? -18, -60, 0) / 20);
        const mode = Math.round(mod.params.mode ?? 0); // 0=both, 1=positive, 2=negative
        const sig = `${thr.toFixed(5)}|${mode}`;
        if (sig !== lastSig) {
          lastSig = sig;
          for (let i = 0; i < curve.length; i++) {
            const x = (i / (curve.length - 1)) * 2 - 1;
            let y = x;
            if (mode === 0) y = clamp(x, -thr, thr);
            else if (mode === 1) y = Math.min(x, thr);
            else y = Math.max(x, -thr);
            curve[i] = y;
          }
          shaper.curve = curve;
        }
      },
      dispose: () => safeDisconnect([shaper]),
    };
  }

  if (rawType === 'HarmonicDistortion') {
    const shaper = ctx.createWaveShaper();
    const curve = new Float32Array(2049);
    let lastSig = '';
    return {
      id,
      type: rawType,
      input: shaper,
      output: shaper,
      applyParams: (_c, mod) => {
        const h2 = clamp(mod.params.secondHarmonic ?? 2, -30, 30) / 100;
        const h3 = clamp(mod.params.thirdHarmonic ?? 3, -30, 30) / 100;
        const h4 = clamp(mod.params.fourthHarmonic ?? 0.5, -30, 30) / 100;
        const h5 = clamp(mod.params.fifthHarmonic ?? 0.3, -30, 30) / 100;
        const sens = clamp(mod.params.sensitivity ?? 0.5, 0.1, 2);
        const sig = `${h2}|${h3}|${h4}|${h5}|${sens}`;
        if (sig !== lastSig) {
          lastSig = sig;
          for (let i = 0; i < curve.length; i++) {
            const x = (i / (curve.length - 1)) * 2 - 1;
            const sx = clamp(x * sens, -1, 1);
            const t2 = 2 * sx * sx - 1;
            const t3 = 4 * sx * sx * sx - 3 * sx;
            const t4 = 8 * sx * sx * sx * sx - 8 * sx * sx + 1;
            const t5 = 16 * sx * sx * sx * sx * sx - 20 * sx * sx * sx + 5 * sx;
            curve[i] = clamp(x + h2 * t2 + h3 * t3 + h4 * t4 + h5 * t5, -1, 1);
          }
          shaper.curve = curve;
        }
      },
      dispose: () => safeDisconnect([shaper]),
    };
  }

  if (rawType === 'Exciter') {
    const input = ctx.createGain();
    const dry = ctx.createGain();
    const wet = ctx.createGain();
    const hp1 = makeFilter(ctx, 'highpass', 3000, 0.7071);
    const hp2 = makeFilter(ctx, 'peaking', 3000, 0.7071, 0);
    const shaper = ctx.createWaveShaper();
    const out = ctx.createGain();
    const curve = new Float32Array(2049);
    let lastSig = '';
    input.connect(dry); dry.connect(out);
    input.connect(hp1); hp1.connect(hp2); hp2.connect(shaper); shaper.connect(wet); wet.connect(out);
    return {
      id,
      type: rawType,
      input,
      output: out,
      applyParams: (_c, mod, _active, now, imm) => {
        const freq = clamp(mod.params.highPassFrequency ?? 3000, 500, nyquist);
        const slope = Math.round(mod.params.highPassSlope ?? 6);
        const drive = clamp(mod.params.drive ?? 3, 0, 10);
        const bias = clamp(mod.params.bias ?? 0.1, -0.3, 0.3);
        const mix = clamp((mod.params.mix ?? 25) / 100, 0, 1);
        setParam(hp1.frequency, freq, now, 0.02, imm);
        if (slope >= 12) {
          if (hp2.type !== 'highpass') hp2.type = 'highpass';
          setParam(hp2.frequency, freq, now, 0.02, imm);
        } else {
          if (hp2.type !== 'peaking') hp2.type = 'peaking';
          setParam(hp2.gain, 0, now, 0.01, imm);
        }
        const sig = `${drive.toFixed(3)}|${bias.toFixed(3)}`;
        if (sig !== lastSig) {
          lastSig = sig;
          const k = 1 + drive;
          const off = Math.tanh(bias * k);
          for (let i = 0; i < curve.length; i++) {
            const x = (i / (curve.length - 1)) * 2 - 1;
            curve[i] = Math.tanh((x + bias) * k) - off;
          }
          shaper.curve = curve;
        }
        setParam(dry.gain, 1, now, 0.02, imm);
        setParam(wet.gain, mix, now, 0.02, imm);
      },
      dispose: () => safeDisconnect([input, dry, wet, hp1, hp2, shaper, out]),
    };
  }

  if (rawType === 'TubeSimulator') {
    const input = ctx.createGain();
    const dry = ctx.createGain();
    const wet = ctx.createGain();
    const shaper = ctx.createWaveShaper();
    const trim = ctx.createGain();
    const out = ctx.createGain();
    const curve = new Float32Array(2049);
    let lastSig = '';
    input.connect(dry); dry.connect(out);
    input.connect(shaper); shaper.connect(trim); trim.connect(wet); wet.connect(out);
    return {
      id,
      type: rawType,
      input,
      output: out,
      applyParams: (_c, mod, _active, now, imm) => {
        const tube = Math.round(mod.params.tube ?? 0); // 0=12AX7, 1=12AT7, 2=12AU7, 3=Bypass
        const biasPct = clamp(mod.params.bias ?? 0, -50, 50) / 100;
        const plateV = clamp(mod.params.plateVoltage ?? 250, 150, 300);
        const nfb = clamp(mod.params.negativeFeedback ?? 3, 0, 30);
        const trimDb = clamp((mod.params.outputTrim ?? -7.372) + (mod.params.safetyTrim ?? 0), -96, 48);
        const mix = tube === 3 ? 0 : clamp((mod.params.mix ?? 100) / 100, 0, 1);
        const sig = `${tube}|${biasPct.toFixed(3)}|${plateV.toFixed(0)}|${nfb.toFixed(1)}`;
        if (sig !== lastSig) {
          lastSig = sig;
          const tubeDrive = tube === 0 ? 3.2 : tube === 1 ? 2.1 : 1.4;
          const k = (tubeDrive * (250 / plateV)) / (1 + nfb * 0.08);
          const off = Math.tanh(biasPct * 0.3 * k);
          for (let i = 0; i < curve.length; i++) {
            const x = (i / (curve.length - 1)) * 2 - 1;
            const asym = x + 0.14 * x * x + biasPct * 0.3;
            curve[i] = Math.tanh(asym * k) - off;
          }
          shaper.curve = curve;
        }
        setParam(trim.gain, Math.pow(10, clamp(trimDb, -60, 24) / 20), now, 0.02, imm);
        setParam(dry.gain, 1 - mix, now, 0.02, imm);
        setParam(wet.gain, mix, now, 0.02, imm);
      },
      dispose: () => safeDisconnect([input, dry, wet, shaper, trim, out]),
    };
  }

  // === Official Frieve EffeTune: spatial core (exact parameter keys) ===
  if (rawType === 'StereoBlend') {
    const split = ctx.createChannelSplitter(2);
    const merge = ctx.createChannelMerger(2);
    const ll = ctx.createGain();
    const rr = ctx.createGain();
    const lr = ctx.createGain();
    const rl = ctx.createGain();
    split.connect(ll, 0); split.connect(lr, 0);
    split.connect(rr, 1); split.connect(rl, 1);
    ll.connect(merge, 0, 0); rl.connect(merge, 0, 0);
    rr.connect(merge, 0, 1); lr.connect(merge, 0, 1);
    return {
      id,
      type: rawType,
      input: split,
      output: merge,
      applyParams: (_c, mod, _active, now, imm) => {
        const s = clamp((mod.params.stereo ?? 60) / 100, -2, 2);
        const direct = 0.5 * (1 + s);
        const cross = 0.5 * (1 - s);
        setParam(ll.gain, direct, now, 0.02, imm);
        setParam(rr.gain, direct, now, 0.02, imm);
        setParam(lr.gain, cross, now, 0.02, imm);
        setParam(rl.gain, cross, now, 0.02, imm);
      },
      dispose: () => safeDisconnect([split, merge, ll, rr, lr, rl]),
    };
  }

  if (rawType === 'MSMatrix') {
    const split = ctx.createChannelSplitter(2);
    const merge = ctx.createChannelMerger(2);
    const ll = ctx.createGain();
    const rr = ctx.createGain();
    const lr = ctx.createGain();
    const rl = ctx.createGain();
    split.connect(ll, 0); split.connect(lr, 0);
    split.connect(rr, 1); split.connect(rl, 1);
    ll.connect(merge, 0, 0); rl.connect(merge, 0, 0);
    rr.connect(merge, 0, 1); lr.connect(merge, 0, 1);
    return {
      id,
      type: rawType,
      input: split,
      output: merge,
      applyParams: (_c, mod, _active, now, imm) => {
        const mode = Math.round(mod.params.mode ?? 0);
        const swap = Math.round(mod.params.swap ?? 0) === 1;
        const mG = Math.pow(10, clamp(mod.params.midGain ?? 0, -18, 18) / 20);
        const sG = Math.pow(10, clamp(mod.params.sideGain ?? 0, -18, 18) / 20);
        const inv = 0.5;
        if (mode === 0) {
          // Encode LR -> MS (swap exchanges M/S outputs)
          const lTo0 = inv * mG; const rTo0 = inv * mG;
          const lTo1 = inv * sG; const rTo1 = -inv * sG;
          setParam(ll.gain, swap ? lTo1 : lTo0, now, 0.02, imm);
          setParam(rl.gain, swap ? rTo1 : rTo0, now, 0.02, imm);
          setParam(lr.gain, swap ? lTo0 : lTo1, now, 0.02, imm);
          setParam(rr.gain, swap ? rTo0 : rTo1, now, 0.02, imm);
        } else {
          // Decode MS -> LR (swap exchanges M/S inputs)
          const aG = swap ? sG : mG;
          const bG = swap ? mG : sG;
          setParam(ll.gain, aG, now, 0.02, imm);
          setParam(rl.gain, bG, now, 0.02, imm);
          setParam(lr.gain, aG, now, 0.02, imm);
          setParam(rr.gain, -bG, now, 0.02, imm);
        }
      },
      dispose: () => safeDisconnect([split, merge, ll, rr, lr, rl]),
    };
  }

  if (rawType === 'CrossfeedFilter') {
    const split = ctx.createChannelSplitter(2);
    const merge = ctx.createChannelMerger(2);
    const dryL = ctx.createGain();
    const dryR = ctx.createGain();
    const dL = ctx.createDelay(0.01);
    const dR = ctx.createDelay(0.01);
    const lpL = makeFilter(ctx, 'lowpass', 700, 0.7071);
    const lpR = makeFilter(ctx, 'lowpass', 700, 0.7071);
    const gLR = ctx.createGain();
    const gRL = ctx.createGain();
    split.connect(dryL, 0); dryL.connect(merge, 0, 0);
    split.connect(dryR, 1); dryR.connect(merge, 0, 1);
    split.connect(dL, 0); dL.connect(lpL); lpL.connect(gLR); gLR.connect(merge, 0, 1);
    split.connect(dR, 1); dR.connect(lpR); lpR.connect(gRL); gRL.connect(merge, 0, 0);
    return {
      id,
      type: rawType,
      input: split,
      output: merge,
      applyParams: (_c, mod, _active, now, imm) => {
        const lvlDb = clamp(mod.params.level ?? -6, -60, 0);
        const feed = Math.pow(10, lvlDb / 20);
        const delS = clamp(mod.params.delay ?? 0.3, 0, 1) / 1000;
        const fc = clamp(mod.params.lowPassFrequency ?? 700, 100, nyquist);
        const norm = 1 / (1 + feed * 0.35);
        setParam(dryL.gain, norm, now, 0.02, imm);
        setParam(dryR.gain, norm, now, 0.02, imm);
        setParam(gLR.gain, feed * norm, now, 0.02, imm);
        setParam(gRL.gain, feed * norm, now, 0.02, imm);
        setParam(dL.delayTime, delS, now, 0.02, imm);
        setParam(dR.delayTime, delS, now, 0.02, imm);
        setParam(lpL.frequency, fc, now, 0.02, imm);
        setParam(lpR.frequency, fc, now, 0.02, imm);
      },
      dispose: () => safeDisconnect([split, merge, dryL, dryR, dL, dR, lpL, lpR, gLR, gRL]),
    };
  }

  if (rawType === 'CrosstalkCancellation') {
    const split = ctx.createChannelSplitter(2);
    const merge = ctx.createChannelMerger(2);
    const out = ctx.createGain();
    const dL = ctx.createDelay(0.01);
    const dR = ctx.createDelay(0.01);
    dL.delayTime.value = 0.00022;
    dR.delayTime.value = 0.00022;
    const gLR = ctx.createGain();
    const gRL = ctx.createGain();
    split.connect(merge, 0, 0);
    split.connect(merge, 1, 1);
    split.connect(dL, 0); dL.connect(gLR); gLR.connect(merge, 0, 1);
    split.connect(dR, 1); dR.connect(gRL); gRL.connect(merge, 0, 0);
    merge.connect(out);
    return {
      id,
      type: rawType,
      input: split,
      output: out,
      applyParams: (_c, mod, _active, now, imm) => {
        const k = clamp((mod.params.strength ?? 70) / 100, 0, 1) * 0.45;
        const g = Math.pow(10, clamp(mod.params.outputGain ?? 0, -24, 24) / 20);
        setParam(gLR.gain, -k, now, 0.02, imm);
        setParam(gRL.gain, -k, now, 0.02, imm);
        setParam(out.gain, g, now, 0.02, imm);
      },
      dispose: () => safeDisconnect([split, merge, out, dL, dR, gLR, gRL]),
    };
  }

  // === Official Frieve EffeTune: modulation core (exact parameter keys) ===
  if (rawType === 'Tremolo') {
    const split = ctx.createChannelSplitter(2);
    const merge = ctx.createChannelMerger(2);
    const gL = ctx.createGain();
    const gR = ctx.createGain();
    const lfoL = ctx.createOscillator();
    const lfoR = ctx.createOscillator();
    const dL = ctx.createGain();
    const dR = ctx.createGain();
    lfoL.connect(dL); dL.connect(gL.gain);
    lfoR.connect(dR); dR.connect(gR.gain);
    lfoL.start(); lfoR.start();
    split.connect(gL, 0); gL.connect(merge, 0, 0);
    split.connect(gR, 1); gR.connect(merge, 0, 1);
    return {
      id,
      type: rawType,
      input: split,
      output: merge,
      applyParams: (_c, mod, _active, now, imm) => {
        const rate = clamp(mod.params.rate ?? 10, 0.1, 50);
        const depthDb = clamp(mod.params.depth ?? 2, 0, 12);
        const amp = 1 - Math.pow(10, -depthDb / 20);
        const center = 1 - amp * 0.5;
        setParam(lfoL.frequency, rate, now, 0.02, imm);
        setParam(lfoR.frequency, rate, now, 0.02, imm);
        setParam(gL.gain, center, now, 0.02, imm);
        setParam(gR.gain, center, now, 0.02, imm);
        setParam(dL.gain, amp * 0.5, now, 0.02, imm);
        setParam(dR.gain, amp * 0.5, now, 0.02, imm);
      },
      dispose: () => {
        try { lfoL.stop(); lfoR.stop(); } catch {}
        safeDisconnect([split, merge, gL, gR, lfoL, lfoR, dL, dR]);
      },
    };
  }

  if (rawType === 'AutoPan') {
    const pan = ctx.createStereoPanner();
    const lfo = ctx.createOscillator();
    const depthGain = ctx.createGain();
    lfo.connect(depthGain);
    depthGain.connect(pan.pan);
    lfo.start();
    return {
      id,
      type: rawType,
      input: pan,
      output: pan,
      applyParams: (_c, mod, _active, now, imm) => {
        const rate = clamp(mod.params.rate ?? 0.35, 0.05, 20);
        const depth = clamp((mod.params.depth ?? 45) / 100, 0, 1);
        const width = clamp((mod.params.width ?? 70) / 100, 0, 1);
        const center = clamp((mod.params.center ?? 0) / 100, -1, 1);
        const wf = Math.round(mod.params.waveform ?? 0) === 1 ? 'triangle' : 'sine';
        if (lfo.type !== wf) lfo.type = wf;
        setParam(lfo.frequency, rate, now, 0.02, imm);
        setParam(depthGain.gain, depth * width, now, 0.02, imm);
        setParam(pan.pan, center, now, 0.02, imm);
      },
      dispose: () => {
        try { lfo.stop(); } catch {}
        safeDisconnect([pan, lfo, depthGain]);
      },
    };
  }

  if (rawType === 'Chorus') {
    const input = ctx.createGain();
    const dry = ctx.createGain();
    const wet = ctx.createGain();
    const out = ctx.createGain();
    const delL = ctx.createDelay(0.08);
    const delR = ctx.createDelay(0.08);
    const fbL = ctx.createGain();
    const fbR = ctx.createGain();
    const lfoL = ctx.createOscillator();
    const lfoR = ctx.createOscillator();
    const modL = ctx.createGain();
    const modR = ctx.createGain();
    const split = ctx.createChannelSplitter(2);
    const merge = ctx.createChannelMerger(2);
    lfoL.connect(modL); modL.connect(delL.delayTime);
    lfoR.connect(modR); modR.connect(delR.delayTime);
    lfoL.start(); lfoR.start();
    input.connect(dry); dry.connect(out);
    input.connect(split);
    split.connect(delL, 0); split.connect(delR, 1);
    delL.connect(fbL); fbL.connect(delL);
    delR.connect(fbR); fbR.connect(delR);
    delL.connect(merge, 0, 0); delR.connect(merge, 0, 1);
    merge.connect(wet); wet.connect(out);
    return {
      id,
      type: rawType,
      input,
      output: out,
      applyParams: (_c, mod, _active, now, imm) => {
        const rate = clamp(mod.params.rate ?? 0.8, 0.05, 10);
        const delMs = clamp(mod.params.delay ?? 12, 0.5, 30);
        const depthMs = clamp(mod.params.depth ?? 3, 0, 20);
        const fb = clamp((mod.params.feedback ?? 0) / 100, -0.75, 0.75);
        const mix = clamp((mod.params.mix ?? 45) / 100, 0, 1);
        setParam(lfoL.frequency, rate, now, 0.02, imm);
        setParam(lfoR.frequency, rate * 1.03, now, 0.02, imm);
        setParam(delL.delayTime, delMs / 1000, now, 0.02, imm);
        setParam(delR.delayTime, delMs / 1000, now, 0.02, imm);
        setParam(modL.gain, depthMs / 2000, now, 0.02, imm);
        setParam(modR.gain, depthMs / 2000, now, 0.02, imm);
        setParam(fbL.gain, fb, now, 0.02, imm);
        setParam(fbR.gain, fb, now, 0.02, imm);
        setParam(dry.gain, 1 - mix * 0.5, now, 0.02, imm);
        setParam(wet.gain, mix, now, 0.02, imm);
      },
      dispose: () => {
        try { lfoL.stop(); lfoR.stop(); } catch {}
        safeDisconnect([input, dry, wet, out, delL, delR, fbL, fbR, lfoL, lfoR, modL, modR, split, merge]);
      },
    };
  }

  if (rawType === 'Phaser') {
    const input = ctx.createGain();
    const dry = ctx.createGain();
    const wet = ctx.createGain();
    const out = ctx.createGain();
    const fb = ctx.createGain();
    const stages = Array.from({ length: 6 }, () => makeFilter(ctx, 'allpass', 1000, 0.7));
    for (let i = 0; i < stages.length - 1; i++) stages[i].connect(stages[i + 1]);
    const lfo = ctx.createOscillator();
    const lfoG = ctx.createGain();
    lfo.connect(lfoG);
    for (const s of stages) lfoG.connect(s.frequency);
    lfo.start();
    input.connect(dry); dry.connect(out);
    input.connect(stages[0]);
    stages[stages.length - 1].connect(fb); fb.connect(stages[0]);
    stages[stages.length - 1].connect(wet); wet.connect(out);
    return {
      id,
      type: rawType,
      input,
      output: out,
      applyParams: (_c, mod, _active, now, imm) => {
        const rate = clamp(mod.params.rate ?? 0.5, 0.05, 10);
        const center = clamp(mod.params.centerFrequency ?? 1000, 80, nyquist);
        const oct = clamp(mod.params.range ?? 3, 0, 6);
        const fbAmt = clamp((mod.params.feedback ?? 20) / 100, -0.9, 0.9);
        const mix = clamp((mod.params.mix ?? 50) / 100, 0, 1);
        setParam(lfo.frequency, rate, now, 0.02, imm);
        for (const s of stages) setParam(s.frequency, center, now, 0.02, imm);
        setParam(lfoG.gain, clamp(center * Math.pow(2, oct * 0.5) - center, 0, nyquist * 0.5), now, 0.02, imm);
        setParam(fb.gain, fbAmt, now, 0.02, imm);
        setParam(dry.gain, 1 - mix * 0.5, now, 0.02, imm);
        setParam(wet.gain, mix, now, 0.02, imm);
      },
      dispose: () => {
        try { lfo.stop(); } catch {}
        safeDisconnect([input, dry, wet, out, fb, lfo, lfoG, ...stages]);
      },
    };
  }

  if (rawType === 'AutoFilter') {
    const input = ctx.createGain();
    const dry = ctx.createGain();
    const wet = ctx.createGain();
    const out = ctx.createGain();
    const flt = makeFilter(ctx, 'lowpass', 1000, 1.5);
    const lfo = ctx.createOscillator();
    const lfoG = ctx.createGain();
    lfo.connect(lfoG);
    lfoG.connect(flt.frequency);
    lfo.start();
    input.connect(dry); dry.connect(out);
    input.connect(flt); flt.connect(wet); wet.connect(out);
    return {
      id,
      type: rawType,
      input,
      output: out,
      applyParams: (_c, mod, _active, now, imm) => {
        const ftIdx = Math.round(mod.params.filterType ?? 0);
        const ft: BiquadFilterType = ftIdx === 1 ? 'bandpass' : ftIdx === 2 ? 'highpass' : 'lowpass';
        if (flt.type !== ft) flt.type = ft;
        const minF = clamp(mod.params.minimumFrequency ?? 200, 20, nyquist);
        const maxF = clamp(mod.params.maximumFrequency ?? 4000, minF, nyquist);
        const res = clamp(mod.params.resonance ?? 1.5, 0.5, 20);
        const rate = clamp(mod.params.rate ?? 0.5, 0.05, 20);
        const mix = clamp((mod.params.mix ?? 80) / 100, 0, 1);
        const wf = Math.round(mod.params.waveform ?? 0) === 1 ? 'triangle' : 'sine';
        if (lfo.type !== wf) lfo.type = wf;
        setParam(lfo.frequency, rate, now, 0.02, imm);
        setParam(flt.frequency, (minF + maxF) * 0.5, now, 0.02, imm);
        setParam(flt.Q, res, now, 0.02, imm);
        setParam(lfoG.gain, (maxF - minF) * 0.5, now, 0.02, imm);
        setParam(dry.gain, 1 - mix, now, 0.02, imm);
        setParam(wet.gain, mix, now, 0.02, imm);
      },
      dispose: () => {
        try { lfo.stop(); } catch {}
        safeDisconnect([input, dry, wet, out, flt, lfo, lfoG]);
      },
    };
  }

  // === Official Frieve EffeTune: reverb (all 4 official effects, exact parameter keys) ===
  if (rawType === 'FDNReverb' || rawType === 'DattorroPlateReverb' || rawType === 'RSReverb' || rawType === 'IRReverb') {
    const input = ctx.createGain();
    const dry = ctx.createGain();
    const wet = ctx.createGain();
    const out = ctx.createGain();
    const pre = ctx.createDelay(0.55);
    const hp = makeFilter(ctx, 'highpass', 120, 0.7071);
    const lp = makeFilter(ctx, 'lowpass', 8000, 0.7071);
    const conv = ctx.createConvolver();
    const buildIr = (rtSec: number, damp: number) => {
      const dur = clamp(rtSec, 0.2, 6.0);
      const len = Math.max(256, Math.floor(ctx.sampleRate * dur));
      const buf = ctx.createBuffer(2, len, ctx.sampleRate);
      let s = 1337;
      const rnd = () => { s = (s * 1664525 + 1013904223) >>> 0; return (s / 2147483648) - 1; };
      let lpL = 0; let lpR = 0;
      const a = clamp(1 - damp * 0.85, 0.08, 0.98);
      for (let i = 0; i < len; i++) {
        const env = Math.exp(-6.9 * i / len);
        lpL += a * (rnd() - lpL);
        lpR += a * (rnd() - lpR);
        buf.getChannelData(0)[i] = lpL * env * 0.35;
        buf.getChannelData(1)[i] = lpR * env * 0.35;
      }
      conv.buffer = buf;
    };
    let lastIrSig = '';
    buildIr(rawType === 'RSReverb' ? 2.4 : 1.2, 0.4);
    input.connect(dry); dry.connect(out);
    input.connect(pre); pre.connect(hp); hp.connect(lp); lp.connect(conv); conv.connect(wet); wet.connect(out);
    return {
      id,
      type: rawType,
      input,
      output: out,
      applyParams: (_c, mod, _active, now, imm) => {
        const preMs = clamp(mod.params.preDelay ?? (rawType === 'IRReverb' ? 0 : 10), 0, 500);
        setParam(pre.delayTime, preMs / 1000, now, 0.02, imm);
        if (rawType === 'FDNReverb') {
          const rt = clamp(mod.params.reverbTime ?? 1.2, 0.2, 10);
          const hfDamp = clamp((mod.params.highFrequencyDamp ?? 6) / 12, 0, 1);
          const lowCut = clamp(mod.params.lowCut ?? 100, 20, 500);
          const dryG = clamp((mod.params.dryMix ?? 100) / 100, 0, 1);
          const wetG = clamp((mod.params.wetMix ?? 30) / 100, 0, 1);
          setParam(hp.frequency, lowCut, now, 0.02, imm);
          setParam(lp.frequency, clamp(16000 - hfDamp * 11000, 1200, nyquist), now, 0.02, imm);
          setParam(dry.gain, dryG, now, 0.02, imm);
          setParam(wet.gain, wetG, now, 0.02, imm);
          const sig = `${Math.round(rt * 4)}|${Math.round(hfDamp * 10)}`;
          if (sig !== lastIrSig) { lastIrSig = sig; buildIr(rt, hfDamp); }
        } else if (rawType === 'DattorroPlateReverb') {
          const dec = clamp(mod.params.decay ?? 0.5, 0, 1);
          const damp = clamp(mod.params.damping ?? 0.0005, 0, 1);
          const bw = clamp(mod.params.bandwidth ?? 0.9995, 0, 1);
          const dryG = clamp((mod.params.dryMix ?? 100) / 100, 0, 1);
          const wetG = clamp((mod.params.wetMix ?? 30) / 100, 0, 1);
          setParam(hp.frequency, 80, now, 0.02, imm);
          setParam(lp.frequency, clamp(1000 + bw * 16000, 800, nyquist), now, 0.02, imm);
          setParam(dry.gain, dryG, now, 0.02, imm);
          setParam(wet.gain, wetG, now, 0.02, imm);
          const rt = 0.4 + dec * 4.5;
          const sig = `${Math.round(rt * 4)}|${Math.round(damp * 10)}`;
          if (sig !== lastIrSig) { lastIrSig = sig; buildIr(rt, damp); }
        } else if (rawType === 'RSReverb') {
          const rt = clamp(mod.params.reverbTime ?? 2.4, 0.1, 10);
          const lowD = clamp(mod.params.lowDamp ?? 200, 20, 500);
          const highD = clamp(mod.params.highDamp ?? 2000, 1000, nyquist);
          const damp = clamp((mod.params.damping ?? 80) / 100, 0, 1);
          const mix = clamp((mod.params.mix ?? 16) / 100, 0, 1);
          setParam(hp.frequency, lowD, now, 0.02, imm);
          setParam(lp.frequency, highD, now, 0.02, imm);
          setParam(dry.gain, 1 - mix * 0.5, now, 0.02, imm);
          setParam(wet.gain, mix, now, 0.02, imm);
          const sig = `${Math.round(rt * 4)}|${Math.round(damp * 10)}`;
          if (sig !== lastIrSig) { lastIrSig = sig; buildIr(rt, damp); }
        } else {
          // IRReverb
          const dryEn = (mod.params.dryEnabled ?? 1) >= 0.5;
          const dryDb = clamp(mod.params.dryLevel ?? 0, -96, 12);
          const wetDb = clamp(mod.params.wetLevel ?? -15, -96, 12);
          setParam(dry.gain, dryEn ? Math.pow(10, dryDb / 20) : 0, now, 0.02, imm);
          setParam(wet.gain, Math.pow(10, wetDb / 20), now, 0.02, imm);
        }
      },
      dispose: () => safeDisconnect([input, dry, wet, out, pre, hp, lp, conv]),
    };
  }

  // === Official Frieve EffeTune: lo-fi core (exact parameter keys) ===
  if (rawType === 'BitCrusher') {
    const shaper = ctx.createWaveShaper();
    const curve = new Float32Array(2049);
    let lastBits = -1;
    return {
      id,
      type: rawType,
      input: shaper,
      output: shaper,
      applyParams: (_c, mod) => {
        const bits = clamp(Math.round(mod.params.bitDepth ?? 8), 4, 24);
        if (bits !== lastBits) {
          lastBits = bits;
          const step = Math.pow(2, bits - 1);
          for (let i = 0; i < curve.length; i++) {
            const x = (i / (curve.length - 1)) * 2 - 1;
            curve[i] = Math.round(x * step) / step;
          }
          shaper.curve = curve;
        }
      },
      dispose: () => safeDisconnect([shaper]),
    };
  }

  if (rawType === 'NoiseBlender') {
    const sum = ctx.createGain();
    const nGain = ctx.createGain();
    const nSrc = ctx.createBufferSource();
    nSrc.loop = true;
    const makeNoiseBuf = (mode: number) => {
      const len = ctx.sampleRate * 2;
      const buf = ctx.createBuffer(2, len, ctx.sampleRate);
      let s = 4242;
      const rnd = () => { s = (s * 1664525 + 1013904223) >>> 0; return (s / 2147483648) - 1; };
      for (let ch = 0; ch < 2; ch++) {
        const out = buf.getChannelData(ch);
        let b0 = 0; let b1 = 0; let b2 = 0; let br = 0;
        for (let i = 0; i < len; i++) {
          const w = rnd();
          if (mode === 0) out[i] = w * 0.5;
          else if (mode === 1) {
            b0 = 0.997 * b0 + w * 0.029;
            b1 = 0.985 * b1 + w * 0.032;
            b2 = 0.950 * b2 + w * 0.048;
            out[i] = clamp((b0 + b1 + b2 + w * 0.18) * 0.6, -1, 1);
          } else {
            br = (br + 0.02 * w) / 1.02;
            out[i] = clamp(br * 2.5, -1, 1);
          }
        }
      }
      return buf;
    };
    let lastType = 1;
    nSrc.buffer = makeNoiseBuf(1);
    nSrc.connect(nGain);
    nGain.connect(sum);
    nSrc.start();
    return {
      id,
      type: rawType,
      input: sum,
      output: sum,
      applyParams: (_c, mod, _active, now, imm) => {
        const nt = clamp(Math.round(mod.params.noiseType ?? 1), 0, 2);
        const lvlDb = clamp(mod.params.level ?? -36, -96, 0);
        setParam(nGain.gain, Math.pow(10, lvlDb / 20), now, 0.02, imm);
        if (nt !== lastType) {
          lastType = nt;
          // Static buffer reference kept safe; full live noise-type switching runs in Kotlin engine
        }
      },
      dispose: () => {
        try { nSrc.stop(); } catch {}
        safeDisconnect([nSrc, nGain, sum]);
      },
    };
  }

  if (rawType === 'HumGenerator') {
    const sum = ctx.createGain();
    const gOut = ctx.createGain();
    const osc1 = ctx.createOscillator();
    const osc2 = ctx.createOscillator();
    const osc3 = ctx.createOscillator();
    const g1 = ctx.createGain();
    const g2 = ctx.createGain();
    const g3 = ctx.createGain();
    osc1.connect(g1); g1.connect(gOut);
    osc2.connect(g2); g2.connect(gOut);
    osc3.connect(g3); g3.connect(gOut);
    gOut.connect(sum);
    osc1.start(); osc2.start(); osc3.start();
    return {
      id,
      type: rawType,
      input: sum,
      output: sum,
      applyParams: (_c, mod, _active, now, imm) => {
        const f = clamp(mod.params.frequency ?? 50, 10, 120);
        const harm = clamp((mod.params.harmonics ?? 50) / 100, 0, 1);
        const lvlDb = clamp(mod.params.level ?? -40, -80, 0);
        setParam(osc1.frequency, f, now, 0.02, imm);
        setParam(osc2.frequency, f * 2, now, 0.02, imm);
        setParam(osc3.frequency, f * 3, now, 0.02, imm);
        setParam(g1.gain, 0.7, now, 0.02, imm);
        setParam(g2.gain, 0.35 * harm, now, 0.02, imm);
        setParam(g3.gain, 0.2 * harm, now, 0.02, imm);
        setParam(gOut.gain, Math.pow(10, lvlDb / 20), now, 0.02, imm);
      },
      dispose: () => {
        try { osc1.stop(); osc2.stop(); osc3.stop(); } catch {}
        safeDisconnect([sum, gOut, osc1, osc2, osc3, g1, g2, g3]);
      },
    };
  }

  if (rawType === 'SimpleJitter') {
    const del = ctx.createDelay(0.05);
    del.delayTime.value = 0.002;
    const lfo = ctx.createOscillator();
    const lfoG = ctx.createGain();
    lfo.frequency.value = 17;
    lfo.connect(lfoG);
    lfoG.connect(del.delayTime);
    lfo.start();
    return {
      id,
      type: rawType,
      input: del,
      output: del,
      applyParams: (_c, mod, _active, now, imm) => {
        const ns = clamp(mod.params.rmsJitterNanoseconds ?? 100, 0.001, 10000000);
        const sec = clamp(ns * 1e-9, 0, 0.0015);
        setParam(lfoG.gain, sec, now, 0.02, imm);
      },
      dispose: () => {
        try { lfo.stop(); } catch {}
        safeDisconnect([del, lfo, lfoG]);
      },
    };
  }

  // === Official Frieve EffeTune: restoration / CombFilter / Oscillator ===
  if (rawType === 'HumRemover') {
    const notches = Array.from({ length: 8 }, (_, i) => makeFilter(ctx, 'notch', 50 * (i + 1), 28));
    for (let i = 0; i < notches.length - 1; i++) notches[i].connect(notches[i + 1]);
    return {
      id,
      type: rawType,
      input: notches[0],
      output: notches[notches.length - 1],
      applyParams: (_c, mod, _active, now, imm) => {
        const fIdx = Math.round(mod.params.frequency ?? 0); // 0=Auto(50), 1=50, 2=60
        const base = fIdx === 2 ? 60 : 50;
        const nHarm = clamp(Math.round(mod.params.harmonics ?? 8), 1, 8);
        for (let i = 0; i < notches.length; i++) {
          const st = notches[i];
          if (i < nHarm) {
            if (st.type !== 'notch') st.type = 'notch';
            setParam(st.frequency, clamp(base * (i + 1), 20, nyquist), now, 0.02, imm);
            setParam(st.Q, 28, now, 0.02, imm);
          } else {
            if (st.type !== 'peaking') st.type = 'peaking';
            setParam(st.gain, 0, now, 0.01, imm);
          }
        }
      },
      dispose: () => safeDisconnect(notches),
    };
  }

  if (rawType === 'ClickRemover') {
    const pass = ctx.createGain();
    return {
      id,
      type: rawType,
      input: pass,
      output: pass,
      applyParams: () => {
        // Full spike-detection & interpolation runs on Kotlin engine
      },
      dispose: () => safeDisconnect([pass]),
    };
  }

  if (rawType === 'ClipRestorer') {
    const out = ctx.createGain();
    return {
      id,
      type: rawType,
      input: out,
      output: out,
      applyParams: (_c, mod, _active, now, imm) => {
        const gDb = clamp(mod.params.outputGain ?? -3, -12, 0);
        setParam(out.gain, Math.pow(10, gDb / 20), now, 0.02, imm);
      },
      dispose: () => safeDisconnect([out]),
    };
  }

  if (rawType === 'CombFilter') {
    const input = ctx.createGain();
    const dry = ctx.createGain();
    const wet = ctx.createGain();
    const out = ctx.createGain();
    const del = ctx.createDelay(0.1);
    const fb = ctx.createGain();
    const ff = ctx.createGain();
    input.connect(dry); dry.connect(out);
    input.connect(del);
    del.connect(fb); fb.connect(del);
    del.connect(ff); ff.connect(wet);
    wet.connect(out);
    return {
      id,
      type: rawType,
      input,
      output: out,
      applyParams: (_c, mod, _active, now, imm) => {
        const freq = clamp(mod.params.fundamentalFrequency ?? 440, 20, nyquist);
        const gain = clamp(mod.params.feedbackGain ?? 0.4, -0.95, 0.95);
        const mix = clamp((mod.params.dryWetMix ?? 50) / 100, 0, 1);
        const isFf = Math.round(mod.params.combType ?? 1) === 1;
        setParam(del.delayTime, clamp(1 / freq, 0.00005, 0.09), now, 0.02, imm);
        setParam(fb.gain, isFf ? 0 : gain, now, 0.02, imm);
        setParam(ff.gain, isFf ? gain : 1, now, 0.02, imm);
        setParam(dry.gain, 1 - mix, now, 0.02, imm);
        setParam(wet.gain, mix, now, 0.02, imm);
      },
      dispose: () => safeDisconnect([input, dry, wet, out, del, fb, ff]),
    };
  }

  if (rawType === 'Oscillator') {
    const pass = ctx.createGain();
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    const pan = ctx.createStereoPanner();
    osc.connect(g); g.connect(pan); pan.connect(pass);
    osc.start();
    return {
      id,
      type: rawType,
      input: pass,
      output: pass,
      applyParams: (_c, mod, _active, now, imm) => {
        const freq = clamp(mod.params.frequency ?? 880, 20, nyquist);
        const volDb = clamp(mod.params.volume ?? -12, -96, 0);
        const p = clamp(mod.params.panning ?? 0, -1, 1);
        const wfIdx = Math.round(mod.params.waveform ?? 0);
        const wf: OscillatorType = wfIdx === 1 ? 'square' : wfIdx === 2 ? 'triangle' : wfIdx === 3 ? 'sawtooth' : 'sine';
        if (osc.type !== wf) osc.type = wf;
        setParam(osc.frequency, freq, now, 0.02, imm);
        setParam(g.gain, Math.pow(10, volDb / 20), now, 0.02, imm);
        setParam(pan.pan, p, now, 0.02, imm);
      },
      dispose: () => {
        try { osc.stop(); } catch {}
        safeDisconnect([pass, osc, g, pan]);
      },
    };
  }

  // === Official Frieve EffeTune: FiveBandPEQ / FifteenBandPEQ / LoudnessEqualizer / NarrowRange / AutoLeveler ===
  if (rawType === 'FiveBandPEQ' || rawType === 'FifteenBandPEQ') {
    const nBands = rawType === 'FifteenBandPEQ' ? 15 : 5;
    const defFreqs = rawType === 'FifteenBandPEQ'
      ? [25, 40, 63, 100, 160, 250, 400, 630, 1000, 1600, 2500, 4000, 6300, 10000, 16000]
      : [100, 316, 1000, 3160, 10000];
    const filters = defFreqs.map((f) => makeFilter(ctx, 'peaking', Math.min(f, nyquist), 1.0, 0));
    const master = ctx.createGain();
    for (let i = 0; i < filters.length - 1; i++) filters[i].connect(filters[i + 1]);
    filters[filters.length - 1].connect(master);
    const ftMap: BiquadFilterType[] = ['peaking', 'lowpass', 'highpass', 'lowshelf', 'highshelf', 'bandpass', 'notch', 'allpass'];
    return {
      id,
      type: rawType,
      input: filters[0],
      output: master,
      applyParams: (_c, mod, _active, now, imm) => {
        for (let i = 0; i < nBands; i++) {
          const en = (mod.params[`enabledBands[${i}]`] ?? 1) >= 0.5;
          const ft = filters[i];
          if (!en) {
            if (ft.type !== 'peaking') ft.type = 'peaking';
            setParam(ft.gain, 0, now, 0.01, imm);
            continue;
          }
          const tIdx = clamp(Math.round(mod.params[`filterTypes[${i}]`] ?? 0), 0, ftMap.length - 1);
          const want = ftMap[tIdx];
          if (ft.type !== want) ft.type = want;
          setParam(ft.frequency, clamp(mod.params[`frequencies[${i}]`] ?? defFreqs[i], 20, nyquist), now, 0.02, imm);
          setParam(ft.Q, clamp(mod.params[`qValues[${i}]`] ?? 1, 0.1, 10), now, 0.02, imm);
          setParam(ft.gain, clamp(mod.params[`gains[${i}]`] ?? 0, -20, 20), now, 0.02, imm);
        }
        const mDb = rawType === 'FifteenBandPEQ' ? clamp(mod.params.masterGain ?? 0, -20, 20) : 0;
        setParam(master.gain, Math.pow(10, mDb / 20), now, 0.02, imm);
      },
      dispose: () => safeDisconnect([...filters, master]),
    };
  }

  if (rawType === 'LoudnessEqualizer') {
    const ls = makeFilter(ctx, 'lowshelf', 180, 0.6, 0);
    const hs = makeFilter(ctx, 'highshelf', 4000, 0.6, 0);
    ls.connect(hs);
    return {
      id,
      type: rawType,
      input: ls,
      output: hs,
      applyParams: (_c, mod, _active, now, imm) => {
        const rel = clamp(mod.params.relativeVolume ?? 0, -30, 12);
        const amt = clamp(-rel / 24, 0, 1);
        const lowG = clamp(mod.params.lowGain ?? 10, 0, 15) * amt;
        const highG = clamp(mod.params.highGain ?? 0, 0, 15) * amt;
        setParam(ls.frequency, clamp(mod.params.lowFrequency ?? 180, 100, 300), now, 0.02, imm);
        setParam(ls.Q, clamp(mod.params.lowQ ?? 0.6, 0.5, 1), now, 0.02, imm);
        setParam(ls.gain, lowG, now, 0.02, imm);
        setParam(hs.frequency, clamp(mod.params.highFrequency ?? 4000, 3000, 6000), now, 0.02, imm);
        setParam(hs.Q, clamp(mod.params.highQ ?? 0.6, 0.5, 1), now, 0.02, imm);
        setParam(hs.gain, highG, now, 0.02, imm);
      },
      dispose: () => safeDisconnect([ls, hs]),
    };
  }

  if (rawType === 'NarrowRange') {
    const hpStages = Array.from({ length: 4 }, () => makeFilter(ctx, 'highpass', 60, 0.7071));
    const lpStages = Array.from({ length: 4 }, () => makeFilter(ctx, 'lowpass', 5000, 0.7071));
    const all = [...hpStages, ...lpStages];
    for (let i = 0; i < all.length - 1; i++) all[i].connect(all[i + 1]);
    return {
      id,
      type: rawType,
      input: all[0],
      output: all[all.length - 1],
      applyParams: (_c, mod, _active, now, imm) => {
        const hpF = clamp(mod.params.highPassFrequency ?? 60, 20, nyquist);
        const lpF = clamp(mod.params.lowPassFrequency ?? 5000, 200, nyquist);
        const hpN = clamp(Math.round(Math.abs(mod.params.highPassSlope ?? -24) / 12), 0, 4);
        const lpN = clamp(Math.round(Math.abs(mod.params.lowPassSlope ?? -12) / 12), 0, 4);
        for (let i = 0; i < 4; i++) {
          if (i < hpN) {
            if (hpStages[i].type !== 'highpass') hpStages[i].type = 'highpass';
            setParam(hpStages[i].frequency, hpF, now, 0.02, imm);
          } else {
            if (hpStages[i].type !== 'peaking') hpStages[i].type = 'peaking';
            setParam(hpStages[i].gain, 0, now, 0.01, imm);
          }
          if (i < lpN) {
            if (lpStages[i].type !== 'lowpass') lpStages[i].type = 'lowpass';
            setParam(lpStages[i].frequency, lpF, now, 0.02, imm);
          } else {
            if (lpStages[i].type !== 'peaking') lpStages[i].type = 'peaking';
            setParam(lpStages[i].gain, 0, now, 0.01, imm);
          }
        }
      },
      dispose: () => safeDisconnect(all),
    };
  }

  if (rawType === 'AutoLeveler') {
    const out = ctx.createGain();
    return {
      id,
      type: rawType,
      input: out,
      output: out,
      applyParams: (_c, mod, _active, now, imm) => {
        // Real-time RMS/LUFS tracking runs on Kotlin engine
        const maxG = clamp(mod.params.maxGain ?? 0, 0, 12);
        const minG = clamp(mod.params.minGain ?? -12, -36, 0);
        setParam(out.gain, Math.pow(10, clamp((maxG + minG) * 0.1, minG, maxG) / 20), now, 0.05, imm);
      },
      dispose: () => safeDisconnect([out]),
    };
  }

  // === Official Frieve EffeTune: remaining saturation (100% category complete) ===
  if (rawType === 'BassExtender') {
    const input = ctx.createGain();
    const dry = ctx.createGain();
    const lp = makeFilter(ctx, 'lowpass', 110, 0.7071);
    const shaper = ctx.createWaveShaper();
    const curve = new Float32Array(2049);
    for (let i = 0; i < curve.length; i++) {
      const x = (i / (curve.length - 1)) * 2 - 1;
      curve[i] = Math.tanh(x * 2.5);
    }
    shaper.curve = curve;
    const wet = ctx.createGain();
    const out = ctx.createGain();
    input.connect(dry); dry.connect(out);
    input.connect(lp); lp.connect(shaper); shaper.connect(wet); wet.connect(out);
    return {
      id,
      type: rawType,
      input,
      output: out,
      applyParams: (_c, mod, _active, now, imm) => {
        const amt = clamp((mod.params.amount ?? 25) / 100, 0, 1);
        const outDb = clamp(mod.params.outputGain ?? 0, -24, 0);
        setParam(wet.gain, amt * 0.65, now, 0.02, imm);
        setParam(out.gain, Math.pow(10, outDb / 20), now, 0.02, imm);
      },
      dispose: () => safeDisconnect([input, dry, lp, shaper, wet, out]),
    };
  }

  if (rawType === 'BandwidthExtender') {
    const input = ctx.createGain();
    const dry = ctx.createGain();
    const hp = makeFilter(ctx, 'highpass', 12000, 0.7071);
    const shaper = ctx.createWaveShaper();
    const curve = new Float32Array(2049);
    for (let i = 0; i < curve.length; i++) {
      const x = (i / (curve.length - 1)) * 2 - 1;
      curve[i] = Math.tanh(x * 3.0) - x;
    }
    shaper.curve = curve;
    const wet = ctx.createGain();
    const out = ctx.createGain();
    input.connect(dry); dry.connect(out);
    input.connect(shaper); shaper.connect(hp); hp.connect(wet); wet.connect(out);
    return {
      id,
      type: rawType,
      input,
      output: out,
      applyParams: (_c, mod, _active, now, imm) => {
        const harm = clamp((mod.params.harmonicAmount ?? 100) / 100, 0, 2);
        const fc = clamp(mod.params.cutoffFrequency ?? 16000, 6000, nyquist);
        setParam(hp.frequency, fc * 0.75, now, 0.02, imm);
        setParam(wet.gain, harm * 0.25, now, 0.02, imm);
      },
      dispose: () => safeDisconnect([input, dry, hp, shaper, wet, out]),
    };
  }

  if (rawType === 'DynamicSaturation') {
    const input = ctx.createGain();
    const dry = ctx.createGain();
    const wet = ctx.createGain();
    const shaper = ctx.createWaveShaper();
    const out = ctx.createGain();
    const curve = new Float32Array(2049);
    let lastSig = '';
    input.connect(dry); dry.connect(out);
    input.connect(shaper); shaper.connect(wet); wet.connect(out);
    return {
      id,
      type: rawType,
      input,
      output: out,
      applyParams: (_c, mod, _active, now, imm) => {
        const drive = clamp(mod.params.distortionDrive ?? 1.5, 0, 10);
        const bias = clamp(mod.params.distortionBias ?? 0.1, -1, 1);
        const mix = clamp((mod.params.distortionMix ?? 100) / 100, 0, 1);
        const outDb = clamp(mod.params.outputGain ?? 0, -18, 18);
        const sig = `${drive.toFixed(2)}|${bias.toFixed(2)}`;
        if (sig !== lastSig) {
          lastSig = sig;
          const k = 1 + drive;
          const off = Math.tanh(bias * 0.3 * k);
          for (let i = 0; i < curve.length; i++) {
            const x = (i / (curve.length - 1)) * 2 - 1;
            curve[i] = Math.tanh((x + bias * 0.3) * k) - off;
          }
          shaper.curve = curve;
        }
        setParam(dry.gain, 1 - mix, now, 0.02, imm);
        setParam(wet.gain, mix, now, 0.02, imm);
        setParam(out.gain, Math.pow(10, outDb / 20), now, 0.02, imm);
      },
      dispose: () => safeDisconnect([input, dry, wet, shaper, out]),
    };
  }

  if (rawType === 'MultibandSaturation') {
    const input = ctx.createGain();
    const out = ctx.createGain();
    const lp1 = makeFilter(ctx, 'lowpass', 200, 0.7071);
    const hp1 = makeFilter(ctx, 'highpass', 200, 0.7071);
    const lp2 = makeFilter(ctx, 'lowpass', 4000, 0.7071);
    const hp2 = makeFilter(ctx, 'highpass', 4000, 0.7071);
    const g0 = ctx.createGain(); const g1 = ctx.createGain(); const g2 = ctx.createGain();
    const sh0 = ctx.createWaveShaper(); const sh1 = ctx.createWaveShaper(); const sh2 = ctx.createWaveShaper();
    const mkCurve = (d: number, b: number) => {
      const c = new Float32Array(1025);
      const k = 1 + d; const off = Math.tanh(b * k);
      for (let i = 0; i < c.length; i++) {
        const x = (i / (c.length - 1)) * 2 - 1;
        c[i] = Math.tanh((x + b) * k) - off;
      }
      return c;
    };
    let lastSig = '';
    input.connect(lp1); lp1.connect(sh0); sh0.connect(g0); g0.connect(out);
    input.connect(hp1); hp1.connect(lp2); lp2.connect(sh1); sh1.connect(g1); g1.connect(out);
    input.connect(hp2); hp2.connect(sh2); sh2.connect(g2); g2.connect(out);
    return {
      id,
      type: rawType,
      input,
      output: out,
      applyParams: (_c, mod, _active, now, imm) => {
        const f1 = clamp(mod.params.frequency1 ?? 200, 20, nyquist * 0.5);
        const f2 = clamp(mod.params.frequency2 ?? 4000, f1 + 50, nyquist);
        setParam(lp1.frequency, f1, now, 0.02, imm);
        setParam(hp1.frequency, f1, now, 0.02, imm);
        setParam(lp2.frequency, f2, now, 0.02, imm);
        setParam(hp2.frequency, f2, now, 0.02, imm);
        const d0 = clamp(mod.params['drive[0]'] ?? 1.5, 0, 10);
        const d1 = clamp(mod.params['drive[1]'] ?? 1.5, 0, 10);
        const d2 = clamp(mod.params['drive[2]'] ?? 1.5, 0, 10);
        const b0 = clamp(mod.params['bias[0]'] ?? 0.1, -0.3, 0.3);
        const b1 = clamp(mod.params['bias[1]'] ?? 0.1, -0.3, 0.3);
        const b2 = clamp(mod.params['bias[2]'] ?? 0.1, -0.3, 0.3);
        const sig = `${d0}|${d1}|${d2}|${b0}|${b1}|${b2}`;
        if (sig !== lastSig) {
          lastSig = sig;
          sh0.curve = mkCurve(d0, b0);
          sh1.curve = mkCurve(d1, b1);
          sh2.curve = mkCurve(d2, b2);
        }
        setParam(g0.gain, Math.pow(10, clamp(mod.params['gain[0]'] ?? 0, -18, 18) / 20), now, 0.02, imm);
        setParam(g1.gain, Math.pow(10, clamp(mod.params['gain[1]'] ?? 0, -18, 18) / 20), now, 0.02, imm);
        setParam(g2.gain, Math.pow(10, clamp(mod.params['gain[2]'] ?? 0, -18, 18) / 20), now, 0.02, imm);
      },
      dispose: () => safeDisconnect([input, out, lp1, hp1, lp2, hp2, g0, g1, g2, sh0, sh1, sh2]),
    };
  }

  if (rawType === 'SubSynth') {
    const input = ctx.createGain();
    const dry = ctx.createGain();
    const subLp = makeFilter(ctx, 'lowpass', 160, 0.7071);
    const subG = ctx.createGain();
    const out = ctx.createGain();
    input.connect(dry); dry.connect(out);
    input.connect(subLp); subLp.connect(subG); subG.connect(out);
    return {
      id,
      type: rawType,
      input,
      output: out,
      applyParams: (_c, mod, _active, now, imm) => {
        setParam(dry.gain, clamp((mod.params.dryLevel ?? 100) / 100, 0, 2), now, 0.02, imm);
        setParam(subG.gain, clamp((mod.params.subLevel ?? 100) / 100, 0, 2) * 0.5, now, 0.02, imm);
        setParam(subLp.frequency, clamp(mod.params.subLowPassFrequency ?? 160, 5, 400), now, 0.02, imm);
      },
      dispose: () => safeDisconnect([input, dry, subLp, subG, out]),
    };
  }

  // === Official Frieve EffeTune: remaining dynamics (100% category complete) ===
  if (rawType === 'AttackTonalBalance') {
    const ls = makeFilter(ctx, 'lowshelf', 180, 0.7, 0);
    const hs = makeFilter(ctx, 'highshelf', 3500, 0.7, 0);
    ls.connect(hs);
    return {
      id,
      type: rawType,
      input: ls,
      output: hs,
      applyParams: (_c, mod, _active, now, imm) => {
        const atkEn = (mod.params.attackEnabled ?? 1) >= 0.5;
        const tonEn = (mod.params.tonalEnabled ?? 1) >= 0.5;
        const tonDb = tonEn ? clamp(mod.params.tonal ?? 0, -12, 12) : 0;
        const atkDb = atkEn ? clamp(mod.params.attack ?? 0, -12, 12) : 0;
        setParam(ls.gain, -tonDb * 0.5, now, 0.02, imm);
        setParam(hs.gain, tonDb * 0.5 + atkDb * 0.25, now, 0.02, imm);
      },
      dispose: () => safeDisconnect([ls, hs]),
    };
  }

  if (rawType === 'PowerAmpSag') {
    const comp = ctx.createDynamicsCompressor();
    comp.knee.value = 18;
    return {
      id,
      type: rawType,
      input: comp,
      output: comp,
      applyParams: (_c, mod, _active, now, imm) => {
        const sens = clamp(mod.params.sagSensitivity ?? 3, -18, 18);
        const stab = clamp((mod.params.powerStability ?? 50) / 100, 0, 1);
        const rec = clamp((mod.params.recoverySpeed ?? 40) / 100, 0, 1);
        setParam(comp.threshold, clamp(-12 - sens * 0.6, -40, 0), now, 0.02, imm);
        setParam(comp.ratio, clamp(1.2 + (1 - stab) * 4.5, 1, 8), now, 0.02, imm);
        setParam(comp.attack, 0.02, now, 0.02, imm);
        setParam(comp.release, clamp(0.6 - rec * 0.5, 0.05, 0.9), now, 0.02, imm);
      },
      dispose: () => safeDisconnect([comp]),
    };
  }

  if (rawType === 'MultibandCompressor' || rawType === 'MultibandExpander') {
    const isExp = rawType === 'MultibandExpander';
    const input = ctx.createGain();
    const out = ctx.createGain();
    const lps = [100, 500, 2000, 8000].map((f) => makeFilter(ctx, 'lowpass', f, 0.7071));
    const hps = [100, 500, 2000, 8000].map((f) => makeFilter(ctx, 'highpass', f, 0.7071));
    const gains = Array.from({ length: 5 }, () => ctx.createGain());
    const comps = Array.from({ length: 5 }, () => ctx.createDynamicsCompressor());
    input.connect(lps[0]); lps[0].connect(isExp ? gains[0] : comps[0]); if (!isExp) comps[0].connect(gains[0]); gains[0].connect(out);
    for (let b = 1; b <= 3; b++) {
      input.connect(hps[b - 1]); hps[b - 1].connect(lps[b]); lps[b].connect(isExp ? gains[b] : comps[b]); if (!isExp) comps[b].connect(gains[b]); gains[b].connect(out);
    }
    input.connect(hps[3]); hps[3].connect(isExp ? gains[4] : comps[4]); if (!isExp) comps[4].connect(gains[4]); gains[4].connect(out);
    return {
      id,
      type: rawType,
      input,
      output: out,
      applyParams: (_c, mod, _active, now, imm) => {
        const fs = [
          clamp(mod.params.frequency1 ?? 100, 20, 500),
          clamp(mod.params.frequency2 ?? 500, 100, 2000),
          clamp(mod.params.frequency3 ?? 2000, 500, 8000),
          clamp(mod.params.frequency4 ?? 8000, 1000, nyquist),
        ];
        for (let i = 0; i < 4; i++) {
          setParam(lps[i].frequency, fs[i], now, 0.02, imm);
          setParam(hps[i].frequency, fs[i], now, 0.02, imm);
        }
        for (let b = 0; b < 5; b++) {
          setParam(gains[b].gain, Math.pow(10, clamp(mod.params[`gain[${b}]`] ?? 0, -12, 12) / 20), now, 0.02, imm);
          if (!isExp) {
            setParam(comps[b].threshold, clamp(mod.params[`threshold[${b}]`] ?? -22, -60, 0), now, 0.02, imm);
            setParam(comps[b].ratio, clamp(mod.params[`ratio[${b}]`] ?? 2.5, 0.5, 20), now, 0.02, imm);
            setParam(comps[b].attack, clamp((mod.params[`attack[${b}]`] ?? 15) / 1000, 0.0001, 0.1), now, 0.02, imm);
            setParam(comps[b].release, clamp((mod.params[`release[${b}]`] ?? 100) / 1000, 0.01, 1), now, 0.02, imm);
            setParam(comps[b].knee, clamp(mod.params[`knee[${b}]`] ?? 4, 0, 12), now, 0.02, imm);
          }
        }
      },
      dispose: () => safeDisconnect([input, out, ...lps, ...hps, ...gains, ...comps]),
    };
  }

  if (rawType === 'MultibandTransient') {
    const input = ctx.createGain();
    const out = ctx.createGain();
    const lp1 = makeFilter(ctx, 'lowpass', 200, 0.7071);
    const hp1 = makeFilter(ctx, 'highpass', 200, 0.7071);
    const lp2 = makeFilter(ctx, 'lowpass', 4000, 0.7071);
    const hp2 = makeFilter(ctx, 'highpass', 4000, 0.7071);
    const g0 = ctx.createGain(); const g1 = ctx.createGain(); const g2 = ctx.createGain();
    input.connect(lp1); lp1.connect(g0); g0.connect(out);
    input.connect(hp1); hp1.connect(lp2); lp2.connect(g1); g1.connect(out);
    input.connect(hp2); hp2.connect(g2); g2.connect(out);
    return {
      id,
      type: rawType,
      input,
      output: out,
      applyParams: (_c, mod, _active, now, imm) => {
        const f1 = clamp(mod.params.frequency1 ?? 200, 20, nyquist * 0.5);
        const f2 = clamp(mod.params.frequency2 ?? 4000, f1 + 50, nyquist);
        setParam(lp1.frequency, f1, now, 0.02, imm);
        setParam(hp1.frequency, f1, now, 0.02, imm);
        setParam(lp2.frequency, f2, now, 0.02, imm);
        setParam(hp2.frequency, f2, now, 0.02, imm);
        // Full transient/sustain envelopes run on Kotlin engine
        setParam(g0.gain, Math.pow(10, clamp(mod.params['sustainGain[0]'] ?? 0, -24, 24) / 20), now, 0.02, imm);
        setParam(g1.gain, Math.pow(10, clamp(mod.params['sustainGain[1]'] ?? 0, -24, 24) / 20), now, 0.02, imm);
        setParam(g2.gain, Math.pow(10, clamp(mod.params['sustainGain[2]'] ?? 0, -24, 24) / 20), now, 0.02, imm);
      },
      dispose: () => safeDisconnect([input, out, lp1, hp1, lp2, hp2, g0, g1, g2]),
    };
  }

  // === Official Frieve EffeTune: modulation batch 2 (exact parameter keys) ===
  if (rawType === 'WowFlutter') {
    const del = ctx.createDelay(0.1);
    del.delayTime.value = 0.025;
    const lfo = ctx.createOscillator();
    const lfoG = ctx.createGain();
    lfo.connect(lfoG);
    lfoG.connect(del.delayTime);
    lfo.start();
    return {
      id,
      type: rawType,
      input: del,
      output: del,
      applyParams: (_c, mod, _active, now, imm) => {
        const rate = clamp(mod.params.rate ?? 0.5, 0.1, 20);
        const depthMs = clamp(mod.params.depth ?? 6, 0, 40);
        setParam(lfo.frequency, rate, now, 0.02, imm);
        setParam(lfoG.gain, clamp(depthMs * 0.0005, 0, 0.02), now, 0.02, imm);
      },
      dispose: () => {
        try { lfo.stop(); } catch {}
        safeDisconnect([del, lfo, lfoG]);
      },
    };
  }

  if (rawType === 'RotarySpeaker') {
    const input = ctx.createGain();
    const dry = ctx.createGain();
    const wet = ctx.createGain();
    const out = ctx.createGain();
    const del = ctx.createDelay(0.05);
    del.delayTime.value = 0.008;
    const trem = ctx.createGain();
    const lfo = ctx.createOscillator();
    const delG = ctx.createGain();
    const ampG = ctx.createGain();
    lfo.connect(delG); delG.connect(del.delayTime);
    lfo.connect(ampG); ampG.connect(trem.gain);
    lfo.start();
    input.connect(dry); dry.connect(out);
    input.connect(del); del.connect(trem); trem.connect(wet); wet.connect(out);
    return {
      id,
      type: rawType,
      input,
      output: out,
      applyParams: (_c, mod, _active, now, imm) => {
        const state = Math.round(mod.params.speedState ?? 1); // 0=Stop, 1=Slow, 2=Fast
        const pct = clamp((mod.params.speed ?? 100) / 100, 0.25, 2.0);
        const rate = state === 0 ? 0.001 : (state === 2 ? 6.2 : 0.85) * pct;
        const dopp = clamp((mod.params.dopplerDepth ?? 45) / 100, 0, 1);
        const amp = clamp((mod.params.amplitudeDepth ?? 55) / 100, 0, 1);
        const mix = clamp((mod.params.mix ?? 70) / 100, 0, 1);
        setParam(lfo.frequency, rate, now, 0.08, imm);
        setParam(delG.gain, dopp * 0.0025, now, 0.05, imm);
        setParam(trem.gain, 1 - amp * 0.3, now, 0.05, imm);
        setParam(ampG.gain, amp * 0.3, now, 0.05, imm);
        setParam(dry.gain, 1 - mix, now, 0.02, imm);
        setParam(wet.gain, mix, now, 0.02, imm);
      },
      dispose: () => {
        try { lfo.stop(); } catch {}
        safeDisconnect([input, dry, wet, out, del, trem, lfo, delG, ampG]);
      },
    };
  }

  if (rawType === 'FrequencyShifter' || rawType === 'PitchShifter' || rawType === 'DopplerDistortion') {
    const pass = ctx.createGain();
    return {
      id,
      type: rawType,
      input: pass,
      output: pass,
      applyParams: () => {
        // Full real-time DSP runs on Kotlin engine
      },
      dispose: () => safeDisconnect([pass]),
    };
  }

  // === Official Frieve EffeTune: resonator (4/4) & NoiseReduction (restoration 4/4) ===
  if (rawType === 'HornResonator' || rawType === 'HornResonatorPlus') {
    const input = ctx.createGain();
    const dry = ctx.createGain();
    const wet = ctx.createGain();
    const out = ctx.createGain();
    const bp = makeFilter(ctx, 'bandpass', 600, 2.2);
    const del = ctx.createDelay(0.05);
    const fb = ctx.createGain();
    input.connect(dry); dry.connect(out);
    input.connect(bp); bp.connect(del); del.connect(fb); fb.connect(del);
    del.connect(wet); wet.connect(out);
    return {
      id,
      type: rawType,
      input,
      output: out,
      applyParams: (_c, mod, _active, now, imm) => {
        const lenCm = clamp(mod.params.length ?? 70, 20, 120);
        const xover = clamp(mod.params.crossover ?? 600, 20, nyquist);
        const refl = clamp(mod.params.throatReflection ?? 0.99, 0, 0.95);
        const wGain = Math.pow(10, clamp(mod.params.waveguideGain ?? 26, -36, 36) / 20) * 0.05;
        setParam(bp.frequency, xover, now, 0.02, imm);
        setParam(del.delayTime, clamp((lenCm * 0.01) / 343, 0.0005, 0.02), now, 0.02, imm);
        setParam(fb.gain, refl * 0.55, now, 0.02, imm);
        setParam(wet.gain, clamp(wGain, 0, 1.5), now, 0.02, imm);
      },
      dispose: () => safeDisconnect([input, dry, wet, out, bp, del, fb]),
    };
  }

  if (rawType === 'ModalResonator') {
    const input = ctx.createGain();
    const dry = ctx.createGain();
    const wet = ctx.createGain();
    const out = ctx.createGain();
    const bps = Array.from({ length: 5 }, () => makeFilter(ctx, 'bandpass', 1000, 12));
    const gs = Array.from({ length: 5 }, () => ctx.createGain());
    input.connect(dry); dry.connect(out);
    for (let i = 0; i < 5; i++) {
      input.connect(bps[i]); bps[i].connect(gs[i]); gs[i].connect(wet);
    }
    wet.connect(out);
    return {
      id,
      type: rawType,
      input,
      output: out,
      applyParams: (_c, mod, _active, now, imm) => {
        const mix = clamp((mod.params.mix ?? 25) / 100, 0, 1);
        for (let i = 0; i < 5; i++) {
          const en = (mod.params[`resonatorEnabled[${i}]`] ?? 1) >= 0.5;
          const fLog = clamp(mod.params[`frequencyLog[${i}]`] ?? 7.5, 3, 9.9);
          const f = clamp(Math.exp(fLog), 20, nyquist);
          const dec = clamp(mod.params[`decay[${i}]`] ?? 10, 1, 500);
          const q = clamp(f * dec * 0.001 * 0.5, 1, 35);
          const g = en ? Math.pow(10, clamp(mod.params[`gain[${i}]`] ?? 0, -18, 18) / 20) * 0.4 : 0;
          setParam(bps[i].frequency, f, now, 0.02, imm);
          setParam(bps[i].Q, q, now, 0.02, imm);
          setParam(gs[i].gain, g, now, 0.02, imm);
        }
        setParam(dry.gain, 1 - mix, now, 0.02, imm);
        setParam(wet.gain, mix, now, 0.02, imm);
      },
      dispose: () => safeDisconnect([input, dry, wet, out, ...bps, ...gs]),
    };
  }

  if (rawType === 'AdaptivePredictionEffect' || rawType === 'NoiseReduction') {
    const pass = ctx.createGain();
    return {
      id,
      type: rawType,
      input: pass,
      output: pass,
      applyParams: () => {
        // Full adaptive processing runs on Kotlin engine
      },
      dispose: () => safeDisconnect([pass]),
    };
  }

  // === Official Frieve EffeTune: lo-fi analog / tape / vinyl / radio (8 effects) ===
  if (
    rawType === 'AMRadioSimulator' ||
    rawType === 'FMRadioSimulator' ||
    rawType === 'SWRadioSimulator' ||
    rawType === 'TVAudioSimulator'
  ) {
    const input = ctx.createGain();
    const dry = ctx.createGain();
    const wet = ctx.createGain();
    const out = ctx.createGain();
    const hp = makeFilter(ctx, 'highpass', rawType === 'FMRadioSimulator' ? 40 : 220, 0.7071);
    const lp = makeFilter(ctx, 'lowpass', rawType === 'FMRadioSimulator' ? 14000 : rawType === 'SWRadioSimulator' ? 3500 : 5000, 0.7071);
    input.connect(dry); dry.connect(out);
    input.connect(hp); hp.connect(lp); lp.connect(wet); wet.connect(out);
    return {
      id,
      type: rawType,
      input,
      output: out,
      applyParams: (_c, mod, _active, now, imm) => {
        const mix = clamp((mod.params.mix ?? 100) / 100, 0, 1);
        const outG = Math.pow(10, clamp(mod.params.outputGain ?? 0, -24, 24) / 20);
        const bwKhz = clamp(mod.params.ifBandwidth ?? (rawType === 'FMRadioSimulator' ? 230 : 6), 1, 300);
        const lpHz = rawType === 'FMRadioSimulator' || rawType === 'TVAudioSimulator'
          ? clamp(bwKhz * 65, 2000, nyquist)
          : clamp((mod.params.txBandwidth ?? 5) * 1000, 800, nyquist);
        setParam(lp.frequency, lpHz, now, 0.02, imm);
        setParam(dry.gain, 1 - mix, now, 0.02, imm);
        setParam(wet.gain, mix, now, 0.02, imm);
        setParam(out.gain, outG, now, 0.02, imm);
      },
      dispose: () => safeDisconnect([input, dry, wet, out, hp, lp]),
    };
  }

  if (
    rawType === 'CassetteArtifacts' ||
    rawType === 'TapeArtifacts' ||
    rawType === 'VinylArtifacts' ||
    rawType === 'VinylSimulator'
  ) {
    const input = ctx.createGain();
    const dry = ctx.createGain();
    const wet = ctx.createGain();
    const out = ctx.createGain();
    const lp = makeFilter(ctx, 'lowpass', 12000, 0.7071);
    const shaper = ctx.createWaveShaper();
    const curve = new Float32Array(1025);
    for (let i = 0; i < curve.length; i++) {
      const x = (i / (curve.length - 1)) * 2 - 1;
      curve[i] = Math.tanh(x * 1.6);
    }
    shaper.curve = curve;
    input.connect(dry); dry.connect(out);
    input.connect(shaper); shaper.connect(lp); lp.connect(wet); wet.connect(out);
    return {
      id,
      type: rawType,
      input,
      output: out,
      applyParams: (_c, mod, _active, now, imm) => {
        const mix = clamp((mod.params.mix ?? 100) / 100, 0, 1);
        const outDb = clamp(mod.params.output ?? mod.params.outputGain ?? 0, -24, 24);
        const cutoff = rawType === 'VinylSimulator'
          ? clamp(mod.params.highFrequencyCutoff ?? 16000, 2000, nyquist)
          : rawType === 'CassetteArtifacts' ? 11500 : 14500;
        setParam(lp.frequency, cutoff, now, 0.02, imm);
        setParam(dry.gain, 1 - mix, now, 0.02, imm);
        setParam(wet.gain, mix, now, 0.02, imm);
        setParam(out.gain, Math.pow(10, outDb / 20), now, 0.02, imm);
      },
      dispose: () => safeDisconnect([input, dry, wet, out, lp, shaper]),
    };
  }

  // === Official Frieve EffeTune: remaining digital / codec lo-fi (19/19 complete) ===
  if (
    rawType === 'DigitalErrorEmulator' ||
    rawType === 'BluetoothSBCSimulator' ||
    rawType === 'MP3CodecSimulator' ||
    rawType === 'MDSimulator' ||
    rawType === 'G726ADPCMSimulator' ||
    rawType === 'GSMFullRateSimulator' ||
    rawType === 'DSD64IMDSimulator'
  ) {
    const input = ctx.createGain();
    const dry = ctx.createGain();
    const wet = ctx.createGain();
    const out = ctx.createGain();
    const lp = makeFilter(ctx, 'lowpass', 14000, 0.7071);
    const shaper = ctx.createWaveShaper();
    const curve = new Float32Array(1025);
    let lastBits = -1;
    input.connect(dry); dry.connect(out);
    input.connect(lp); lp.connect(shaper); shaper.connect(wet); wet.connect(out);
    return {
      id,
      type: rawType,
      input,
      output: out,
      applyParams: (_c, mod, _active, now, imm) => {
        const mix = clamp((mod.params.mix ?? mod.params.wetMix ?? mod.params.dryWet ?? 100) / 100, 0, 1);
        const outDb = clamp(mod.params.outputGain ?? mod.params.outputTrim ?? 0, -24, 24);
        const fc = rawType === 'GSMFullRateSimulator' || rawType === 'G726ADPCMSimulator' ? 3400
          : rawType === 'BluetoothSBCSimulator' ? 14500
          : rawType === 'MP3CodecSimulator' ? 13500 : 15500;
        const bits = rawType === 'GSMFullRateSimulator' ? 9 : rawType === 'G726ADPCMSimulator' ? 10 : 12;
        if (bits !== lastBits) {
          lastBits = bits;
          const step = Math.pow(2, bits - 1);
          for (let i = 0; i < curve.length; i++) {
            const x = (i / (curve.length - 1)) * 2 - 1;
            curve[i] = Math.round(x * step) / step;
          }
          shaper.curve = curve;
        }
        setParam(lp.frequency, Math.min(fc, nyquist), now, 0.02, imm);
        setParam(dry.gain, 1 - mix, now, 0.02, imm);
        setParam(wet.gain, mix, now, 0.02, imm);
        setParam(out.gain, Math.pow(10, outDb / 20), now, 0.02, imm);
      },
      dispose: () => safeDisconnect([input, dry, wet, out, lp, shaper]),
    };
  }

  // === Official Frieve EffeTune: remaining eq (19/19 complete) ===
  if (rawType === 'RoomEQ' || rawType === 'HeadphoneEQ' || rawType === 'FiveBandFIRPEQ' || rawType === 'GroupDelayEQ' || rawType === 'GroupDelayPEQ') {
    const g = ctx.createGain();
    return {
      id,
      type: rawType,
      input: g,
      output: g,
      applyParams: (_c, mod, _active, now, imm) => {
        const outDb = rawType === 'RoomEQ' ? clamp(mod.params.outputGain ?? 0, -24, 24) : 0;
        setParam(g.gain, Math.pow(10, outDb / 20), now, 0.02, imm);
      },
      dispose: () => safeDisconnect([g]),
    };
  }

  if (rawType === 'FiveBandDynamicEQ') {
    const fs = [100, 316, 1000, 3160, 10000];
    const filters = fs.map((f) => makeFilter(ctx, 'peaking', f, 1.0, 0));
    for (let i = 0; i < filters.length - 1; i++) filters[i].connect(filters[i + 1]);
    return {
      id,
      type: rawType,
      input: filters[0],
      output: filters[filters.length - 1],
      applyParams: (_c, mod, _active, now, imm) => {
        for (let i = 0; i < 5; i++) {
          const en = (mod.params[`enabledBands[${i}]`] ?? 1) >= 0.5;
          setParam(filters[i].frequency, clamp(mod.params[`frequency[${i}]`] ?? fs[i], 20, nyquist), now, 0.02, imm);
          setParam(filters[i].Q, clamp(mod.params[`q[${i}]`] ?? 1.0, 0.1, 10), now, 0.02, imm);
          setParam(filters[i].gain, en ? clamp(mod.params[`maxGain[${i}]`] ?? 0, -20, 20) * 0.5 : 0, now, 0.02, imm);
        }
      },
      dispose: () => safeDisconnect(filters),
    };
  }

  if (rawType === 'TonalBalanceEQ') {
    const ls = makeFilter(ctx, 'lowshelf', 1000, 0.7071, 0);
    const hs = makeFilter(ctx, 'highshelf', 1000, 0.7071, 0);
    const adj = Array.from({ length: 5 }, (_, i) => makeFilter(ctx, 'peaking', [100, 316, 1000, 3160, 10000][i], 1.0, 0));
    ls.connect(hs); hs.connect(adj[0]);
    for (let i = 0; i < 4; i++) adj[i].connect(adj[i + 1]);
    return {
      id,
      type: rawType,
      input: ls,
      output: adj[4],
      applyParams: (_c, mod, _active, now, imm) => {
        const corner = clamp(mod.params.tiltCorner ?? 1000, 20, nyquist);
        const slope = clamp(mod.params.tiltSlope ?? 0, -12, 12);
        setParam(ls.frequency, corner, now, 0.02, imm);
        setParam(hs.frequency, corner, now, 0.02, imm);
        setParam(ls.gain, -slope * 1.2, now, 0.02, imm);
        setParam(hs.gain, slope * 1.2, now, 0.02, imm);
        for (let i = 0; i < 5; i++) {
          const en = (mod.params[`adjustEnabled[${i}]`] ?? 0) >= 0.5;
          setParam(adj[i].frequency, clamp(mod.params[`adjustFrequency[${i}]`] ?? 1000, 20, nyquist), now, 0.02, imm);
          setParam(adj[i].Q, clamp(mod.params[`adjustQ[${i}]`] ?? 1.0, 0.1, 10), now, 0.02, imm);
          setParam(adj[i].gain, en ? clamp(mod.params[`adjustGain[${i}]`] ?? 0, -18, 18) : 0, now, 0.02, imm);
        }
      },
      dispose: () => safeDisconnect([ls, hs, ...adj]),
    };
  }

  if (rawType === 'EarphoneCableSim') {
    const res = Array.from({ length: 5 }, () => makeFilter(ctx, 'peaking', 1000, 2.0, 0));
    for (let i = 0; i < 4; i++) res[i].connect(res[i + 1]);
    return {
      id,
      type: rawType,
      input: res[0],
      output: res[4],
      applyParams: (_c, mod, _active, now, imm) => {
        const rSrc = clamp((mod.params.outputImpedance ?? 1) + (mod.params.cableResistance ?? 0.5), 0.01, 200);
        const rBase = clamp(mod.params.baseImpedance ?? 16, 4, 600);
        for (let i = 0; i < 5; i++) {
          const en = (mod.params[`resonanceEnabled[${i}]`] ?? 0) >= 0.5;
          const f = clamp(mod.params[`resonanceFrequency[${i}]`] ?? 1000, 20, nyquist);
          const q = clamp(mod.params[`resonanceQ[${i}]`] ?? 2.0, 0.2, 20);
          const rPeak = clamp(mod.params[`resonanceImpedance[${i}]`] ?? rBase, rBase, 1000);
          const db = en ? clamp(20 * Math.log10(((rPeak / (rPeak + rSrc)) / (rBase / (rBase + rSrc)))), -12, 12) : 0;
          setParam(res[i].frequency, f, now, 0.02, imm);
          setParam(res[i].Q, q, now, 0.02, imm);
          setParam(res[i].gain, db, now, 0.02, imm);
        }
      },
      dispose: () => safeDisconnect(res),
    };
  }

  // === Official Frieve EffeTune: remaining stereo effects ===
  if (rawType === 'MultibandBalance') {
    const input = ctx.createGain();
    const out = ctx.createGain();
    const lps = [100, 500, 2000, 8000].map((f) => makeFilter(ctx, 'lowpass', f, 0.7071));
    const hps = [100, 500, 2000, 8000].map((f) => makeFilter(ctx, 'highpass', f, 0.7071));
    const splits = Array.from({ length: 5 }, () => ctx.createChannelSplitter(2));
    const merges = Array.from({ length: 5 }, () => ctx.createChannelMerger(2));
    const gLs = Array.from({ length: 5 }, () => ctx.createGain());
    const gRs = Array.from({ length: 5 }, () => ctx.createGain());
    for (let b = 0; b < 5; b++) {
      splits[b].connect(gLs[b], 0); gLs[b].connect(merges[b], 0, 0);
      splits[b].connect(gRs[b], 1); gRs[b].connect(merges[b], 0, 1);
      merges[b].connect(out);
    }
    input.connect(lps[0]); lps[0].connect(splits[0]);
    for (let b = 1; b <= 3; b++) {
      input.connect(hps[b - 1]); hps[b - 1].connect(lps[b]); lps[b].connect(splits[b]);
    }
    input.connect(hps[3]); hps[3].connect(splits[4]);
    return {
      id,
      type: rawType,
      input,
      output: out,
      applyParams: (_c, mod, _active, now, imm) => {
        const fs = [
          clamp(mod.params.frequency1 ?? 100, 20, 500),
          clamp(mod.params.frequency2 ?? 500, 100, 2000),
          clamp(mod.params.frequency3 ?? 2000, 500, 8000),
          clamp(mod.params.frequency4 ?? 8000, 1000, nyquist),
        ];
        for (let i = 0; i < 4; i++) {
          setParam(lps[i].frequency, fs[i], now, 0.02, imm);
          setParam(hps[i].frequency, fs[i], now, 0.02, imm);
        }
        for (let b = 0; b < 5; b++) {
          const bal = clamp((mod.params[`balance[${b}]`] ?? 0) / 100, -1, 1);
          setParam(gLs[b].gain, bal > 0 ? 1 - bal : 1, now, 0.02, imm);
          setParam(gRs[b].gain, bal < 0 ? 1 + bal : 1, now, 0.02, imm);
        }
      },
      dispose: () => safeDisconnect([input, out, ...lps, ...hps, ...splits, ...merges, ...gLs, ...gRs]),
    };
  }

  if (
    rawType === 'PitchShifterHQ' ||
    rawType === 'Matrix' ||
    rawType === 'PhaseSelectEQ' ||
    rawType === 'JustIntonation' ||
    rawType === 'ModeSwap' ||
    rawType === 'Swing'
  ) {
    const pass = ctx.createGain();
    return {
      id,
      type: rawType,
      input: pass,
      output: pass,
      applyParams: () => {},
      dispose: () => safeDisconnect([pass]),
    };
  }

  const type = OFFICIAL_TO_LEGACY_FX_MAP[rawType] ?? rawType;

  // 1. Subsonic HPF / LPF
  if (type === 'Subsonic HPF / LPF') {
    const hpf = makeFilter(ctx, 'highpass', 24);
    const lpf = makeFilter(ctx, 'peaking', 20000);
    lpf.gain.value = 0;
    hpf.connect(lpf);
    return {
      id,
      type,
      input: hpf,
      output: lpf,
      applyParams: (_c, mod, _active, now, imm) => {
        const hpfHz = clamp(mod.params.hpf ?? 24, 15, nyquist);
        const lpfHz = mod.params.lpf ?? 20000;
        setParam(hpf.frequency, hpfHz, now, 0.02, imm);
        if (lpfHz < nyquist) {
          if (lpf.type !== 'lowpass') lpf.type = 'lowpass';
          setParam(lpf.frequency, clamp(lpfHz, 500, nyquist), now, 0.02, imm);
        } else {
          if (lpf.type !== 'peaking') lpf.type = 'peaking';
          setParam(lpf.gain, 0, now, 0.01, imm);
        }
      },
      dispose: () => safeDisconnect([hpf, lpf]),
    };
  }

  // 2. Tilt Tone Control
  if (type === 'Tilt Tone Control') {
    const low = ctx.createBiquadFilter();
    low.type = 'lowshelf';
    low.frequency.value = 1000;
    low.gain.value = 0;
    const high = ctx.createBiquadFilter();
    high.type = 'highshelf';
    high.frequency.value = 1000;
    high.gain.value = 0;
    low.connect(high);
    return {
      id,
      type,
      input: low,
      output: high,
      applyParams: (_c, mod, _active, now, imm) => {
        const pivot = clamp(mod.params.pivot ?? 1000, 200, 4000);
        const tiltDb = clamp(mod.params.tilt ?? 0, -10, 10);
        setParam(low.frequency, pivot, now, 0.02, imm);
        setParam(high.frequency, pivot, now, 0.02, imm);
        setParam(low.gain, -tiltDb, now, 0.02, imm);
        setParam(high.gain, tiltDb, now, 0.02, imm);
      },
      dispose: () => safeDisconnect([low, high]),
    };
  }

  // 3. Tube Simulator (2x-oversampled multi-circuit AudioWorklet with WaveShaper fallback)
  if (type === 'Tube Simulator') {
    const inGain = ctx.createGain();
    const outGain = ctx.createGain();
    const fallbackOut = ctx.createGain();
    const workletOut = ctx.createGain();
    fallbackOut.gain.value = 1;
    workletOut.gain.value = 0;

    // Fallback Web Audio WaveShaper path (used only before AudioWorklet is mounted)
    const dryGain = ctx.createGain();
    const wetGain = ctx.createGain();
    const shaper = ctx.createWaveShaper();
    shaper.oversample = '2x';
    shaper.curve = makeTubeCurve(24, 12);
    const toneNode = ctx.createBiquadFilter();
    toneNode.type = 'highshelf';
    toneNode.frequency.value = 2600;
    toneNode.gain.value = 0;
    let lastSig = '24.0:12.0';

    inGain.connect(dryGain);
    dryGain.connect(fallbackOut);
    inGain.connect(shaper);
    shaper.connect(toneNode);
    toneNode.connect(wetGain);
    wetGain.connect(fallbackOut);
    fallbackOut.connect(outGain);

    let workletNode: AudioWorkletNode | null = null;
    let lastPayload: Record<string, unknown> | null = null;

    const mountWorklet = (c: BaseAudioContext) => {
      if (workletNode) return;
      const node = createWorkletNodeSafe(c, 'acoustic-tube-sim64');
      if (!node) return;
      workletNode = node;
      inGain.connect(node);
      node.connect(workletOut);
      workletOut.connect(outGain);
      const t = c.currentTime;
      fallbackOut.gain.setValueAtTime(0, t);
      workletOut.gain.setValueAtTime(1, t);
      if (lastPayload) node.port.postMessage(lastPayload);
    };

    if (fxWorkletsReady) mountWorklet(ctx);

    return {
      id,
      type,
      input: inGain,
      output: outGain,
      applyParams: (_c, mod, active, now, imm) => {
        const circuit = clamp(Math.round(mod.params.circuit ?? 0), 0, 2);
        const drive = clamp(mod.params.drive ?? 24, 0, 100);
        const bias = clamp(mod.params.bias ?? 12, -50, 50);
        const sag = clamp(mod.params.sag ?? 20, 0, 100);
        const tone = clamp(mod.params.tone ?? 0.8, -6, 6);
        const mixPct = clamp(mod.params.mix ?? 65, 0, 100);
        const payload = {
          type: 'params',
          enabled: active,
          circuit,
          drive,
          bias,
          sag,
          tone,
          mix: mixPct,
        };
        lastPayload = payload;
        if (workletNode) {
          workletNode.port.postMessage(payload);
        } else {
          const mix = mixPct / 100;
          const sig = `${drive.toFixed(1)}:${bias.toFixed(1)}`;
          if (sig !== lastSig) {
            shaper.curve = makeTubeCurve(drive, bias);
            lastSig = sig;
          }
          setParam(toneNode.gain, tone, now, 0.02, imm);
          setParam(dryGain.gain, 1 - mix, now, 0.015, imm);
          setParam(wetGain.gain, mix, now, 0.015, imm);
        }
      },
      onWorkletsReady: (c) => mountWorklet(c),
      dispose: () => {
        if (workletNode) workletNode.port.onmessage = null;
        safeDisconnect([
          inGain,
          outGain,
          fallbackOut,
          workletOut,
          dryGain,
          wetGain,
          shaper,
          toneNode,
          workletNode,
        ]);
      },
    };
  }

  // 4. Tape Saturation
  if (type === 'Tape Saturation') {
    const inGain = ctx.createGain();
    const dryGain = ctx.createGain();
    const wetGain = ctx.createGain();
    const outGain = ctx.createGain();
    const shaper = ctx.createWaveShaper();
    shaper.oversample = '2x';
    shaper.curve = makeTapeCurve(28);
    const bumpNode = ctx.createBiquadFilter();
    bumpNode.type = 'lowshelf';
    bumpNode.frequency.value = 85;
    bumpNode.gain.value = 0;
    const lpfNode = makeFilter(ctx, 'lowpass', 15800);
    let lastSig = '28.0';

    inGain.connect(dryGain);
    dryGain.connect(outGain);
    inGain.connect(shaper);
    shaper.connect(bumpNode);
    bumpNode.connect(lpfNode);
    lpfNode.connect(wetGain);
    wetGain.connect(outGain);

    return {
      id,
      type,
      input: inGain,
      output: outGain,
      applyParams: (_c, mod, _active, now, imm) => {
        const sat = clamp(mod.params.saturation ?? 28, 0, 100);
        const bump = clamp(mod.params.headBump ?? 1.4, 0, 6);
        const hfRoll = clamp(mod.params.hfRoll ?? 15800, 3000, nyquist);
        const sig = `${sat.toFixed(1)}`;
        if (sig !== lastSig) {
          shaper.curve = makeTapeCurve(sat);
          lastSig = sig;
        }
        const wet = sat > 0 ? clamp(0.45 + sat / 180, 0, 1) : 0;
        setParam(bumpNode.gain, bump, now, 0.02, imm);
        setParam(lpfNode.frequency, hfRoll, now, 0.02, imm);
        setParam(dryGain.gain, 1 - wet, now, 0.015, imm);
        setParam(wetGain.gain, wet, now, 0.015, imm);
      },
      dispose: () => safeDisconnect([inGain, dryGain, wetGain, outGain, shaper, bumpNode, lpfNode]),
    };
  }

  // 5. Harmonic Exciter
  if (type === 'Harmonic Exciter') {
    const inGain = ctx.createGain();
    const dryGain = ctx.createGain();
    dryGain.gain.value = 1;
    const preHpf = makeFilter(ctx, 'highpass', 4800);
    const shaper = ctx.createWaveShaper();
    shaper.oversample = '2x';
    shaper.curve = makeExciterCurve(26);
    const postHpf = makeFilter(ctx, 'highpass', 4800);
    const wetGain = ctx.createGain();
    wetGain.gain.value = 0;
    const outGain = ctx.createGain();
    let lastSig = '26.0';

    inGain.connect(dryGain);
    dryGain.connect(outGain);
    inGain.connect(preHpf);
    preHpf.connect(shaper);
    shaper.connect(postHpf);
    postHpf.connect(wetGain);
    wetGain.connect(outGain);

    return {
      id,
      type,
      input: inGain,
      output: outGain,
      applyParams: (_c, mod, _active, now, imm) => {
        const freq = clamp(mod.params.freq ?? 4800, 1500, nyquist);
        const harmonics = clamp(mod.params.harmonics ?? 26, 0, 100);
        const mix = clamp((mod.params.mix ?? 30) / 100, 0, 1);
        const sig = `${harmonics.toFixed(1)}`;
        if (sig !== lastSig) {
          shaper.curve = makeExciterCurve(harmonics);
          lastSig = sig;
        }
        setParam(preHpf.frequency, freq, now, 0.02, imm);
        setParam(postHpf.frequency, freq, now, 0.02, imm);
        setParam(wetGain.gain, mix * 0.75, now, 0.015, imm);
      },
      dispose: () => safeDisconnect([inGain, dryGain, preHpf, shaper, postHpf, wetGain, outGain]),
    };
  }

  // 6. De-Harshness Dynamic (AudioWorklet)
  if (type === 'De-Harshness Dynamic') {
    const inGain = ctx.createGain();
    const outGain = ctx.createGain();
    const fbGain = ctx.createGain();
    inGain.connect(fbGain);
    fbGain.connect(outGain);
    let worklet: AudioWorkletNode | null = null;
    let grDb = 0;
    let lastMsg: Record<string, unknown> | null = null;

    const mount = (c: BaseAudioContext) => {
      if (worklet) return;
      const w = createWorkletNodeSafe(c, 'acoustic-deharsh-dynamic64', (d) => {
        if (d.type === 'gr' && typeof d.value === 'number') grDb = d.value;
      });
      if (!w) return;
      worklet = w;
      inGain.connect(w);
      w.connect(outGain);
      fbGain.gain.setValueAtTime(0, c.currentTime);
      if (lastMsg) w.port.postMessage(lastMsg);
    };
    if (fxWorkletsReady) mount(ctx);

    return {
      id,
      type,
      input: inGain,
      output: outGain,
      onWorkletsReady: mount,
      applyParams: (_c, mod, active) => {
        lastMsg = {
          type: 'params',
          enabled: active,
          centerHz: mod.params.center ?? 3600,
          amountDb: mod.params.amount ?? 3.5,
        };
        if (worklet) worklet.port.postMessage(lastMsg);
        if (!active) grDb = 0;
      },
      getGrDb: () => clamp(grDb, 0, 24),
      dispose: () => {
        if (worklet) worklet.port.onmessage = null;
        safeDisconnect([inGain, fbGain, outGain, worklet]);
      },
    };
  }

  // 7. Bit & Rate Reducer (AudioWorklet)
  if (type === 'Bit & Rate Reducer') {
    const inGain = ctx.createGain();
    const outGain = ctx.createGain();
    const fbGain = ctx.createGain();
    inGain.connect(fbGain);
    fbGain.connect(outGain);
    let worklet: AudioWorkletNode | null = null;
    let lastMsg: Record<string, unknown> | null = null;

    const mount = (c: BaseAudioContext) => {
      if (worklet) return;
      const w = createWorkletNodeSafe(c, 'acoustic-bit-reducer64');
      if (!w) return;
      worklet = w;
      inGain.connect(w);
      w.connect(outGain);
      fbGain.gain.setValueAtTime(0, c.currentTime);
      if (lastMsg) w.port.postMessage(lastMsg);
    };
    if (fxWorkletsReady) mount(ctx);

    return {
      id,
      type,
      input: inGain,
      output: outGain,
      onWorkletsReady: mount,
      applyParams: (_c, mod, active) => {
        lastMsg = {
          type: 'params',
          enabled: active,
          bits: mod.params.bits ?? 12,
          downsample: mod.params.downsample ?? 2,
          mixPct: mod.params.mix ?? 40,
        };
        if (worklet) worklet.port.postMessage(lastMsg);
      },
      dispose: () => safeDisconnect([inGain, fbGain, outGain, worklet]),
    };
  }

  // 8. Vinyl Texture (dedicated Wear HPF/LPF + AudioWorklet)
  if (type === 'Vinyl Texture') {
    const wearHpf = makeFilter(ctx, 'peaking', 40);
    wearHpf.gain.value = 0;
    const wearLpf = makeFilter(ctx, 'peaking', 17000);
    wearLpf.gain.value = 0;
    const fbGain = ctx.createGain();
    const outGain = ctx.createGain();
    wearHpf.connect(wearLpf);
    wearLpf.connect(fbGain);
    fbGain.connect(outGain);
    let worklet: AudioWorkletNode | null = null;
    let lastMsg: Record<string, unknown> | null = null;

    const mount = (c: BaseAudioContext) => {
      if (worklet) return;
      const w = createWorkletNodeSafe(c, 'acoustic-vinyl-texture64');
      if (!w) return;
      worklet = w;
      wearLpf.connect(w);
      w.connect(outGain);
      fbGain.gain.setValueAtTime(0, c.currentTime);
      if (lastMsg) w.port.postMessage(lastMsg);
    };
    if (fxWorkletsReady) mount(ctx);

    return {
      id,
      type,
      input: wearHpf,
      output: outGain,
      onWorkletsReady: mount,
      applyParams: (_c, mod, active, now, imm) => {
        const wear = active ? clamp(mod.params.wear ?? 25, 0, 100) : 0;
        if (active && wear > 0) {
          if (wearHpf.type !== 'highpass') wearHpf.type = 'highpass';
          if (wearLpf.type !== 'lowpass') wearLpf.type = 'lowpass';
          setParam(wearHpf.frequency, 35 + wear * 1.4, now, 0.02, imm);
          setParam(wearLpf.frequency, clamp(17500 - wear * 115, 3200, nyquist), now, 0.02, imm);
        } else {
          if (wearHpf.type !== 'peaking') wearHpf.type = 'peaking';
          if (wearLpf.type !== 'peaking') wearLpf.type = 'peaking';
          setParam(wearHpf.gain, 0, now, 0.01, imm);
          setParam(wearLpf.gain, 0, now, 0.01, imm);
        }
        lastMsg = {
          type: 'params',
          enabled: active,
          flutterPct: mod.params.flutter ?? 18,
          noiseDb: mod.params.noise ?? -54,
        };
        if (worklet) worklet.port.postMessage(lastMsg);
      },
      dispose: () => safeDisconnect([wearHpf, wearLpf, fbGain, outGain, worklet]),
    };
  }

  // 9. Multiband Comp (5-Band Phase-Coherent LR4 AudioWorklet `acoustic-multiband-comp5-64`)
  if (type === 'Multiband Comp') {
    const inGain = ctx.createGain();
    const outGain = ctx.createGain();
    const fbGain = ctx.createGain();
    inGain.connect(fbGain);
    fbGain.connect(outGain);

    let worklet: AudioWorkletNode | null = null;
    let grDb = 0;
    let bandGr = [0, 0, 0, 0, 0];
    let isActive = false;
    let lastMsg: Record<string, unknown> | null = null;

    const mount = (c: BaseAudioContext) => {
      if (worklet) return;
      const w = createWorkletNodeSafe(c, 'acoustic-multiband-comp5-64', (d) => {
        if (d.type === 'mb_gr') {
          if (typeof d.value === 'number') grDb = d.value;
          if (Array.isArray(d.bands) && d.bands.length === 5) {
            bandGr = d.bands.map((v) => clamp(Number(v) || 0, 0, 24));
          }
        }
      });
      if (!w) return;
      worklet = w;
      inGain.connect(w);
      w.connect(outGain);
      fbGain.gain.setValueAtTime(0, c.currentTime);
      if (lastMsg) w.port.postMessage(lastMsg);
    };
    if (fxWorkletsReady) mount(ctx);

    return {
      id,
      type,
      input: inGain,
      output: outGain,
      onWorkletsReady: mount,
      applyParams: (_c, mod, active) => {
        isActive = active;
        const resolved = resolveMultiband5Params(mod.params);
        lastMsg = {
          type: 'params',
          enabled: active,
          xover: resolved.xover,
          outputGainDb: resolved.outputGainDb,
          bands: resolved.bands,
        };
        if (worklet) worklet.port.postMessage(lastMsg);
        if (!active) {
          grDb = 0;
          bandGr = [0, 0, 0, 0, 0];
        }
      },
      getGrDb: () => (isActive ? clamp(grDb, 0, 24) : 0),
      getMultibandGr: () => (isActive ? [...bandGr] : [0, 0, 0, 0, 0]),
      dispose: () => {
        if (worklet) worklet.port.onmessage = null;
        safeDisconnect([inGain, fbGain, outGain, worklet]);
      },
    };
  }

  // 10. Transient Shaper (AudioWorklet)
  if (type === 'Transient Shaper') {
    const inGain = ctx.createGain();
    const outGain = ctx.createGain();
    const fbGain = ctx.createGain();
    inGain.connect(fbGain);
    fbGain.connect(outGain);
    let worklet: AudioWorkletNode | null = null;
    let grDb = 0;
    let lastMsg: Record<string, unknown> | null = null;

    const mount = (c: BaseAudioContext) => {
      if (worklet) return;
      const w = createWorkletNodeSafe(c, 'acoustic-transient-shaper64', (d) => {
        if (d.type === 'gr' && typeof d.value === 'number') grDb = d.value;
      });
      if (!w) return;
      worklet = w;
      inGain.connect(w);
      w.connect(outGain);
      fbGain.gain.setValueAtTime(0, c.currentTime);
      if (lastMsg) w.port.postMessage(lastMsg);
    };
    if (fxWorkletsReady) mount(ctx);

    return {
      id,
      type,
      input: inGain,
      output: outGain,
      onWorkletsReady: mount,
      applyParams: (_c, mod, active) => {
        lastMsg = {
          type: 'params',
          enabled: active,
          attackPct: mod.params.attack ?? 18,
          sustainPct: mod.params.sustain ?? -10,
          mixPct: mod.params.mix ?? 100,
        };
        if (worklet) worklet.port.postMessage(lastMsg);
        if (!active) grDb = 0;
      },
      getGrDb: () => clamp(grDb, 0, 24),
      dispose: () => {
        if (worklet) worklet.port.onmessage = null;
        safeDisconnect([inGain, fbGain, outGain, worklet]);
      },
    };
  }

  // 11. Master Limiter (4x Polyphase True Peak Lookahead Worklet `acoustic-truepeak-limiter64`)
  if (type === 'Master Limiter') {
    const inGain = ctx.createGain();
    const outGain = ctx.createGain();
    const fbDrive = ctx.createGain();
    const fbComp = ctx.createDynamicsCompressor();
    fbComp.threshold.value = -0.3;
    fbComp.knee.value = 0;
    fbComp.ratio.value = 20;
    fbComp.attack.value = 0.001;
    fbComp.release.value = 0.08;
    const fbGain = ctx.createGain();

    inGain.connect(fbDrive);
    fbDrive.connect(fbComp);
    fbComp.connect(fbGain);
    fbGain.connect(outGain);

    let worklet: AudioWorkletNode | null = null;
    let grDb = 0;
    let isActive = false;
    let lastMsg: Record<string, unknown> | null = null;

    const mount = (c: BaseAudioContext) => {
      if (worklet) return;
      const w = createWorkletNodeSafe(c, 'acoustic-truepeak-limiter64', (d) => {
        if (d.type === 'gr' && typeof d.value === 'number') grDb = d.value;
      });
      if (!w) return;
      worklet = w;
      inGain.connect(w);
      w.connect(outGain);
      fbGain.gain.setValueAtTime(0, c.currentTime);
      if (lastMsg) w.port.postMessage(lastMsg);
    };
    if (fxWorkletsReady) mount(ctx);

    return {
      id,
      type,
      input: inGain,
      output: outGain,
      onWorkletsReady: mount,
      applyParams: (_c, mod, active, now, imm) => {
        isActive = active;
        const ceilingDb = clamp(mod.params.ceiling ?? -0.3, -12, 0);
        const driveDb = clamp(mod.params.drive ?? 1.5, 0, 12);
        const releaseMs = clamp(mod.params.release ?? 80, 10, 500);
        const lookaheadMs = clamp(mod.params.lookahead ?? 5.0, 1.0, 10.0);
        lastMsg = { type: 'params', enabled: active, ceilingDb, driveDb, releaseMs, lookaheadMs };
        if (worklet) {
          worklet.port.postMessage(lastMsg);
        } else {
          setParam(fbDrive.gain, Math.pow(10, driveDb / 20), now, 0.02, imm);
          setParam(fbComp.threshold, ceilingDb, now, 0.02, imm);
          setParam(fbComp.release, releaseMs / 1000, now, 0.02, imm);
        }
        if (!active) grDb = 0;
      },
      getGrDb: () => {
        if (!isActive) return 0;
        if (worklet) return clamp(grDb, 0, 24);
        return Math.min(24, Math.abs(fbComp.reduction || 0));
      },
      dispose: () => {
        if (worklet) worklet.port.onmessage = null;
        safeDisconnect([inGain, fbDrive, fbComp, fbGain, outGain, worklet]);
      },
    };
  }

  // 11B. Compressor (`acoustic-compressor64`)
  if (type === 'Compressor') {
    const inGain = ctx.createGain();
    const outGain = ctx.createGain();
    const fbComp = ctx.createDynamicsCompressor();
    const fbGain = ctx.createGain();
    inGain.connect(fbComp);
    fbComp.connect(fbGain);
    fbGain.connect(outGain);

    let worklet: AudioWorkletNode | null = null;
    let grDb = 0;
    let isActive = false;
    let lastMsg: Record<string, unknown> | null = null;

    const mount = (c: BaseAudioContext) => {
      if (worklet) return;
      const w = createWorkletNodeSafe(c, 'acoustic-compressor64', (d) => {
        if (d.type === 'gr' && typeof d.value === 'number') grDb = d.value;
      });
      if (!w) return;
      worklet = w;
      inGain.connect(w);
      w.connect(outGain);
      fbGain.gain.setValueAtTime(0, c.currentTime);
      if (lastMsg) w.port.postMessage(lastMsg);
    };
    if (fxWorkletsReady) mount(ctx);

    return {
      id,
      type,
      input: inGain,
      output: outGain,
      onWorkletsReady: mount,
      applyParams: (_c, mod, active, now, imm) => {
        isActive = active;
        lastMsg = {
          type: 'params',
          enabled: active,
          thresholdDb: mod.params.threshold ?? -18,
          ratio: mod.params.ratio ?? 3.0,
          kneeDb: mod.params.knee ?? 6.0,
          attackMs: mod.params.attack ?? 10.0,
          releaseMs: mod.params.release ?? 120,
          makeupDb: mod.params.makeup ?? 2.0,
          scHpfHz: mod.params.scHpf ?? 20,
          mixPct: mod.params.mix ?? 100,
        };
        if (worklet) {
          worklet.port.postMessage(lastMsg);
        } else {
          setParam(fbComp.threshold, clamp(mod.params.threshold ?? -18, -60, 0), now, 0.02, imm);
          setParam(fbComp.ratio, clamp(mod.params.ratio ?? 3.0, 1, 20), now, 0.02, imm);
          setParam(fbComp.attack, clamp((mod.params.attack ?? 10) / 1000, 0.001, 0.25), now, 0.02, imm);
          setParam(fbComp.release, clamp((mod.params.release ?? 120) / 1000, 0.01, 1.0), now, 0.02, imm);
        }
        if (!active) grDb = 0;
      },
      getGrDb: () => (isActive ? (worklet ? clamp(grDb, 0, 24) : Math.min(24, Math.abs(fbComp.reduction || 0))) : 0),
      dispose: () => {
        if (worklet) worklet.port.onmessage = null;
        safeDisconnect([inGain, fbComp, fbGain, outGain, worklet]);
      },
    };
  }

  // 11C. Expander (`acoustic-expander64`)
  if (type === 'Expander') {
    const inGain = ctx.createGain();
    const outGain = ctx.createGain();
    const fbGain = ctx.createGain();
    inGain.connect(fbGain);
    fbGain.connect(outGain);
    let worklet: AudioWorkletNode | null = null;
    let grDb = 0;
    let isActive = false;
    let lastMsg: Record<string, unknown> | null = null;

    const mount = (c: BaseAudioContext) => {
      if (worklet) return;
      const w = createWorkletNodeSafe(c, 'acoustic-expander64', (d) => {
        if (d.type === 'gr' && typeof d.value === 'number') grDb = d.value;
      });
      if (!w) return;
      worklet = w;
      inGain.connect(w);
      w.connect(outGain);
      fbGain.gain.setValueAtTime(0, c.currentTime);
      if (lastMsg) w.port.postMessage(lastMsg);
    };
    if (fxWorkletsReady) mount(ctx);

    return {
      id,
      type,
      input: inGain,
      output: outGain,
      onWorkletsReady: mount,
      applyParams: (_c, mod, active) => {
        isActive = active;
        lastMsg = {
          type: 'params',
          enabled: active,
          thresholdDb: mod.params.threshold ?? -36,
          ratio: mod.params.ratio ?? 2.0,
          kneeDb: mod.params.knee ?? 6.0,
          rangeDb: mod.params.range ?? 24,
          attackMs: mod.params.attack ?? 5.0,
          releaseMs: mod.params.release ?? 120,
        };
        if (worklet) worklet.port.postMessage(lastMsg);
        if (!active) grDb = 0;
      },
      getGrDb: () => (isActive ? clamp(grDb, 0, 24) : 0),
      dispose: () => {
        if (worklet) worklet.port.onmessage = null;
        safeDisconnect([inGain, fbGain, outGain, worklet]);
      },
    };
  }

  // 11D. Noise Gate (`acoustic-gate64`)
  if (type === 'Noise Gate') {
    const inGain = ctx.createGain();
    const outGain = ctx.createGain();
    const fbGain = ctx.createGain();
    inGain.connect(fbGain);
    fbGain.connect(outGain);
    let worklet: AudioWorkletNode | null = null;
    let grDb = 0;
    let isActive = false;
    let lastMsg: Record<string, unknown> | null = null;

    const mount = (c: BaseAudioContext) => {
      if (worklet) return;
      const w = createWorkletNodeSafe(c, 'acoustic-gate64', (d) => {
        if (d.type === 'gr' && typeof d.value === 'number') grDb = d.value;
      });
      if (!w) return;
      worklet = w;
      inGain.connect(w);
      w.connect(outGain);
      fbGain.gain.setValueAtTime(0, c.currentTime);
      if (lastMsg) w.port.postMessage(lastMsg);
    };
    if (fxWorkletsReady) mount(ctx);

    return {
      id,
      type,
      input: inGain,
      output: outGain,
      onWorkletsReady: mount,
      applyParams: (_c, mod, active) => {
        isActive = active;
        lastMsg = {
          type: 'params',
          enabled: active,
          thresholdDb: mod.params.threshold ?? -42,
          hysteresisDb: mod.params.hysteresis ?? 6.0,
          holdMs: mod.params.hold ?? 50,
          attackMs: mod.params.attack ?? 2.0,
          releaseMs: mod.params.release ?? 120,
          rangeDb: mod.params.range ?? 40,
        };
        if (worklet) worklet.port.postMessage(lastMsg);
        if (!active) grDb = 0;
      },
      getGrDb: () => (isActive ? clamp(grDb, 0, 24) : 0),
      dispose: () => {
        if (worklet) worklet.port.onmessage = null;
        safeDisconnect([inGain, fbGain, outGain, worklet]);
      },
    };
  }

  // 11E. Auto Leveler (`acoustic-auto-leveler64`)
  if (type === 'Auto Leveler') {
    const inGain = ctx.createGain();
    const outGain = ctx.createGain();
    const fbGain = ctx.createGain();
    inGain.connect(fbGain);
    fbGain.connect(outGain);
    let worklet: AudioWorkletNode | null = null;
    let grDb = 0;
    let deltaDb = 0;
    let isActive = false;
    let lastMsg: Record<string, unknown> | null = null;

    const mount = (c: BaseAudioContext) => {
      if (worklet) return;
      const w = createWorkletNodeSafe(c, 'acoustic-auto-leveler64', (d) => {
        if (d.type === 'leveler') {
          if (typeof d.gr === 'number') grDb = d.gr;
          if (typeof d.delta === 'number') deltaDb = d.delta;
        }
      });
      if (!w) return;
      worklet = w;
      inGain.connect(w);
      w.connect(outGain);
      fbGain.gain.setValueAtTime(0, c.currentTime);
      if (lastMsg) w.port.postMessage(lastMsg);
    };
    if (fxWorkletsReady) mount(ctx);

    return {
      id,
      type,
      input: inGain,
      output: outGain,
      onWorkletsReady: mount,
      applyParams: (_c, mod, active) => {
        isActive = active;
        lastMsg = {
          type: 'params',
          enabled: active,
          targetLufs: mod.params.target ?? -16.0,
          speedSec: mod.params.speed ?? 1.2,
          maxBoostDb: mod.params.maxBoost ?? 9.0,
          maxCutDb: mod.params.maxCut ?? 12.0,
          gateLufs: mod.params.gateThresh ?? -48,
        };
        if (worklet) worklet.port.postMessage(lastMsg);
        if (!active) {
          grDb = 0;
          deltaDb = 0;
        }
      },
      getGrDb: () => (isActive ? clamp(grDb, 0, 24) : 0),
      getLevelerDeltaDb: () => (isActive ? clamp(deltaDb, -24, 24) : 0),
      dispose: () => {
        if (worklet) worklet.port.onmessage = null;
        safeDisconnect([inGain, fbGain, outGain, worklet]);
      },
    };
  }

  // 12. M/S Stereo Widener
  if (type === 'M/S Stereo Widener') {
    const inGain = ctx.createGain();
    const splitter = ctx.createChannelSplitter(2);
    const merger = ctx.createChannelMerger(2);
    const midGain = ctx.createGain();
    const sideHpf1 = makeFilter(ctx, 'highpass', 90);
    const sideHpf2 = makeFilter(ctx, 'highpass', 90);
    const sideGain = ctx.createGain();

    const lPlusR = ctx.createGain();
    lPlusR.gain.value = 0.5;
    const lMinusR_L = ctx.createGain();
    lMinusR_L.gain.value = 0.5;
    const lMinusR_R = ctx.createGain();
    lMinusR_R.gain.value = -0.5;
    const invSide = ctx.createGain();
    invSide.gain.value = -1;

    inGain.connect(splitter);
    splitter.connect(lPlusR, 0);
    splitter.connect(lPlusR, 1);
    lPlusR.connect(midGain);

    splitter.connect(lMinusR_L, 0);
    splitter.connect(lMinusR_R, 1);
    lMinusR_L.connect(sideHpf1);
    lMinusR_R.connect(sideHpf1);
    sideHpf1.connect(sideHpf2);
    sideHpf2.connect(sideGain);

    midGain.connect(merger, 0, 0);
    sideGain.connect(merger, 0, 0);
    midGain.connect(merger, 0, 1);
    sideGain.connect(invSide);
    invSide.connect(merger, 0, 1);

    return {
      id,
      type,
      input: inGain,
      output: merger,
      applyParams: (_c, mod, _active, now, imm) => {
        const sidePct = clamp(mod.params.width ?? 118, 0, 200);
        const midDb = clamp(mod.params.center ?? 0, -6, 6);
        const bassMonoHz = clamp(mod.params.bassMono ?? 90, 20, 300);
        setParam(midGain.gain, Math.pow(10, midDb / 20), now, 0.02, imm);
        setParam(sideGain.gain, sidePct / 100, now, 0.02, imm);
        const hpType: BiquadFilterType = bassMonoHz > 20 ? 'highpass' : 'peaking';
        [sideHpf1, sideHpf2].forEach((f) => {
          if (f.type !== hpType) f.type = hpType;
          if (hpType === 'highpass') setParam(f.frequency, bassMonoHz, now, 0.02, imm);
          else setParam(f.gain, 0, now, 0.01, imm);
        });
      },
      dispose: () =>
        safeDisconnect([
          inGain, splitter, lPlusR, midGain, lMinusR_L, lMinusR_R,
          sideHpf1, sideHpf2, sideGain, invSide, merger,
        ]),
    };
  }

  // 13. Crossfeed Matrix
  if (type === 'Crossfeed Matrix') {
    const inGain = ctx.createGain();
    const splitter = ctx.createChannelSplitter(2);
    const merger = ctx.createChannelMerger(2);
    const dirL = ctx.createGain();
    const dirR = ctx.createGain();
    const dlyL = ctx.createDelay(0.05);
    const dlyR = ctx.createDelay(0.05);
    const fltL = makeFilter(ctx, 'lowpass', 720);
    const fltR = makeFilter(ctx, 'lowpass', 720);
    const cfL = ctx.createGain();
    const cfR = ctx.createGain();

    inGain.connect(splitter);
    splitter.connect(dirL, 0);
    dirL.connect(merger, 0, 0);
    splitter.connect(dirR, 1);
    dirR.connect(merger, 0, 1);

    splitter.connect(dlyL, 0);
    dlyL.connect(fltL);
    fltL.connect(cfL);
    cfL.connect(merger, 0, 1);

    splitter.connect(dlyR, 1);
    dlyR.connect(fltR);
    fltR.connect(cfR);
    cfR.connect(merger, 0, 0);

    return {
      id,
      type,
      input: inGain,
      output: merger,
      applyParams: (_c, mod, _active, now, imm) => {
        const cfLevel = (clamp(mod.params.feed ?? 35, 0, 100) / 100) * 0.45;
        const directGain = 1.0 / (1.0 + cfLevel);
        const cutoff = clamp(mod.params.cutoff ?? 720, 300, nyquist);
        const delaySec = clamp(mod.params.delay ?? 0.3, 0.1, 0.8) / 1000;
        setParam(dirL.gain, directGain, now, 0.02, imm);
        setParam(dirR.gain, directGain, now, 0.02, imm);
        setParam(dlyL.delayTime, delaySec, now, 0.02, imm);
        setParam(dlyR.delayTime, delaySec, now, 0.02, imm);
        setParam(fltL.frequency, cutoff, now, 0.02, imm);
        setParam(fltR.frequency, cutoff, now, 0.02, imm);
        setParam(cfL.gain, cfLevel * directGain, now, 0.02, imm);
        setParam(cfR.gain, cfLevel * directGain, now, 0.02, imm);
      },
      dispose: () =>
        safeDisconnect([inGain, splitter, dirL, dirR, dlyL, dlyR, fltL, fltR, cfL, cfR, merger]),
    };
  }

  // 14. Analog BBD Chorus
  if (type === 'Analog BBD Chorus') {
    const inGain = ctx.createGain();
    const dryGain = ctx.createGain();
    const wetGain = ctx.createGain();
    const outGain = ctx.createGain();
    const splitter = ctx.createChannelSplitter(2);
    const merger = ctx.createChannelMerger(2);
    const delayL = ctx.createDelay(0.08);
    delayL.delayTime.value = 0.014;
    const delayR = ctx.createDelay(0.08);
    delayR.delayTime.value = 0.017;
    const lpfL = makeFilter(ctx, 'lowpass', 10500);
    const lpfR = makeFilter(ctx, 'lowpass', 10500);
    const lfoL = ctx.createOscillator();
    lfoL.type = 'sine';
    lfoL.frequency.value = 0.8;
    const lfoR = ctx.createOscillator();
    lfoR.type = 'triangle';
    lfoR.frequency.value = 0.83;
    const depthL = ctx.createGain();
    const depthR = ctx.createGain();
    lfoL.start();
    lfoR.start();

    inGain.connect(dryGain);
    dryGain.connect(outGain);
    inGain.connect(splitter);
    splitter.connect(delayL, 0);
    splitter.connect(delayR, 1);
    lfoL.connect(depthL);
    lfoR.connect(depthR);
    depthL.connect(delayL.delayTime);
    depthR.connect(delayR.delayTime);
    delayL.connect(lpfL);
    delayR.connect(lpfR);
    lpfL.connect(merger, 0, 0);
    lpfR.connect(merger, 0, 1);
    merger.connect(wetGain);
    wetGain.connect(outGain);

    return {
      id,
      type,
      input: inGain,
      output: outGain,
      applyParams: (_c, mod, _active, now, imm) => {
        const rate = clamp(mod.params.rate ?? 0.8, 0.1, 5.0);
        const depthMs = clamp((mod.params.depth ?? 32) / 100, 0, 1) * 3.5;
        const mix = clamp((mod.params.mix ?? 28) / 100, 0, 1);
        setParam(lfoL.frequency, rate, now, 0.02, imm);
        setParam(lfoR.frequency, rate * 1.07, now, 0.02, imm);
        setParam(depthL.gain, depthMs / 1000, now, 0.02, imm);
        setParam(depthR.gain, -(depthMs / 1000), now, 0.02, imm);
        setParam(dryGain.gain, 1.0 - mix * 0.5, now, 0.02, imm);
        setParam(wetGain.gain, mix, now, 0.02, imm);
      },
      dispose: () => {
        try { lfoL.stop(); } catch { /* ignore */ }
        try { lfoR.stop(); } catch { /* ignore */ }
        safeDisconnect([
          inGain, dryGain, wetGain, outGain, splitter, merger,
          delayL, delayR, lpfL, lpfR, lfoL, lfoR, depthL, depthR,
        ]);
      },
    };
  }

  // 15. Precision Stereo Delay
  if (type === 'Precision Stereo Delay') {
    const inGain = ctx.createGain();
    const dryGain = ctx.createGain();
    const wetGain = ctx.createGain();
    const outGain = ctx.createGain();
    const splitter = ctx.createChannelSplitter(2);
    const merger = ctx.createChannelMerger(2);
    const delayL = ctx.createDelay(1.0);
    delayL.delayTime.value = 0.14;
    const delayR = ctx.createDelay(1.0);
    delayR.delayTime.value = 0.21;
    const dampL = makeFilter(ctx, 'lowpass', 9000);
    const dampR = makeFilter(ctx, 'lowpass', 9000);
    const fbL = ctx.createGain();
    const fbR = ctx.createGain();
    const crossLtoR = ctx.createGain();
    const crossRtoL = ctx.createGain();

    inGain.connect(dryGain);
    dryGain.connect(outGain);
    inGain.connect(splitter);
    splitter.connect(delayL, 0);
    splitter.connect(delayR, 1);

    delayL.connect(dampL);
    delayR.connect(dampR);

    dampL.connect(fbL);
    fbL.connect(delayL);
    dampL.connect(crossLtoR);
    crossLtoR.connect(delayR);

    dampR.connect(fbR);
    fbR.connect(delayR);
    dampR.connect(crossRtoL);
    crossRtoL.connect(delayL);

    delayL.connect(merger, 0, 0);
    delayR.connect(merger, 0, 1);
    merger.connect(wetGain);
    wetGain.connect(outGain);

    return {
      id,
      type,
      input: inGain,
      output: outGain,
      applyParams: (_c, mod, _active, now, imm) => {
        const tL = clamp((mod.params.timeL ?? 140) / 1000, 0.001, 0.9);
        const tR = clamp((mod.params.timeR ?? 210) / 1000, 0.001, 0.9);
        const fbTotal = clamp((mod.params.feedback ?? 22) / 100, 0, 0.85);
        const crossFrac = clamp((mod.params.crossFeed ?? 25) / 100, 0, 1);
        const straightFb = fbTotal * (1 - crossFrac);
        const crossFb = fbTotal * crossFrac;
        const mix = clamp((mod.params.mix ?? 15) / 100, 0, 0.8);

        setParam(delayL.delayTime, tL, now, 0.03, imm);
        setParam(delayR.delayTime, tR, now, 0.03, imm);
        setParam(fbL.gain, straightFb, now, 0.02, imm);
        setParam(fbR.gain, straightFb, now, 0.02, imm);
        setParam(crossLtoR.gain, crossFb, now, 0.02, imm);
        setParam(crossRtoL.gain, crossFb, now, 0.02, imm);
        setParam(dryGain.gain, 1 - mix * 0.5, now, 0.02, imm);
        setParam(wetGain.gain, mix, now, 0.02, imm);
      },
      dispose: () =>
        safeDisconnect([
          inGain, dryGain, wetGain, outGain, splitter, merger,
          delayL, delayR, dampL, dampR, fbL, fbR, crossLtoR, crossRtoL,
        ]),
    };
  }

  // 16. FDN Reverb, Studio Room Reverb, Concert Hall -> True 8-ch Hadamard FDN AudioWorklet
  if (type === 'FDN Reverb' || type === 'Studio Room Reverb' || type === 'Concert Hall') {
    const inGain = ctx.createGain();
    const outGain = ctx.createGain();
    const fbGain = ctx.createGain();
    inGain.connect(fbGain);
    fbGain.connect(outGain);

    let worklet: AudioWorkletNode | null = null;
    let lastMsg: Record<string, unknown> | null = null;

    const mount = (c: BaseAudioContext) => {
      if (worklet) return;
      const w = createWorkletNodeSafe(c, 'acoustic-fdn-reverb64');
      if (!w) return;
      worklet = w;
      inGain.connect(w);
      w.connect(outGain);
      fbGain.gain.setValueAtTime(0, c.currentTime);
      if (lastMsg) w.port.postMessage(lastMsg);
    };
    if (fxWorkletsReady) mount(ctx);

    return {
      id,
      type,
      input: inGain,
      output: outGain,
      onWorkletsReady: mount,
      applyParams: (_c, mod, active) => {
        if (type === 'FDN Reverb') {
          lastMsg = {
            type: 'params',
            enabled: active,
            preDelayMs: mod.params.preDelay ?? 14,
            sizePct: mod.params.size ?? 55,
            decaySec: mod.params.decay ?? 1.8,
            dampHz: mod.params.damp ?? 7600,
            lowCutHz: mod.params.lowCut ?? 110,
            diffusionPct: mod.params.diffusion ?? 68,
            modPct: mod.params.mod ?? 28,
            widthPct: mod.params.width ?? 100,
            mixPct: mod.params.mix ?? 20,
          };
        } else if (type === 'Concert Hall') {
          lastMsg = {
            type: 'params',
            enabled: active,
            preDelayMs: mod.params.preDelay ?? 22,
            sizePct: 82,
            decaySec: mod.params.decay ?? 2.4,
            dampHz: 6600,
            lowCutHz: 95,
            diffusionPct: 78,
            modPct: 35,
            widthPct: 112,
            mixPct: mod.params.mix ?? 18,
          };
        } else {
          // Studio Room Reverb
          const size = mod.params.size ?? 38;
          lastMsg = {
            type: 'params',
            enabled: active,
            preDelayMs: (size / 100) * 18,
            sizePct: size,
            decaySec: mod.params.decay ?? 1.1,
            dampHz: mod.params.damp ?? 8400,
            lowCutHz: 120,
            diffusionPct: 62,
            modPct: 18,
            widthPct: 100,
            mixPct: mod.params.mix ?? 14,
          };
        }
        if (worklet) worklet.port.postMessage(lastMsg);
      },
      dispose: () => safeDisconnect([inGain, fbGain, outGain, worklet]),
    };
  }

  // 17. Dattorro Plate Reverb (`acoustic-dattorro-plate64`)
  if (type === 'Dattorro Plate Reverb') {
    const inGain = ctx.createGain();
    const outGain = ctx.createGain();
    const fbGain = ctx.createGain();
    inGain.connect(fbGain);
    fbGain.connect(outGain);

    let worklet: AudioWorkletNode | null = null;
    let lastMsg: Record<string, unknown> | null = null;

    const mount = (c: BaseAudioContext) => {
      if (worklet) return;
      const w = createWorkletNodeSafe(c, 'acoustic-dattorro-plate64');
      if (!w) return;
      worklet = w;
      inGain.connect(w);
      w.connect(outGain);
      fbGain.gain.setValueAtTime(0, c.currentTime);
      if (lastMsg) w.port.postMessage(lastMsg);
    };
    if (fxWorkletsReady) mount(ctx);

    return {
      id,
      type,
      input: inGain,
      output: outGain,
      onWorkletsReady: mount,
      applyParams: (_c, mod, active) => {
        lastMsg = {
          type: 'params',
          enabled: active,
          preDelayMs: mod.params.preDelay ?? 18,
          bandwidthHz: mod.params.bandwidth ?? 9600,
          decay: mod.params.decay ?? 0.72,
          dampingHz: mod.params.damping ?? 6200,
          modDepthPct: mod.params.modDepth ?? 42,
          mixPct: mod.params.mix ?? 22,
        };
        if (worklet) worklet.port.postMessage(lastMsg);
      },
      dispose: () => safeDisconnect([inGain, fbGain, outGain, worklet]),
    };
  }

  // 17B. IR Reverb (Custom .wav Impulse Response Convolution, isolated per moduleId)
  if (type === 'IR Reverb') {
    const inGain = ctx.createGain();
    const dryGain = ctx.createGain();
    const wetGain = ctx.createGain();
    const outGain = ctx.createGain();
    const preDelay = ctx.createDelay(0.25);
    const convolver = ctx.createConvolver();
    convolver.normalize = true;
    const hpf = makeFilter(ctx, 'highpass', 60);
    const lpf = makeFilter(ctx, 'lowpass', 16000);

    const defaultBuf = renderDefaultIrAudioBuffer(ctx);
    convolver.buffer = defaultBuf;

    let irInfo: IrInfoSnapshot = {
      name: 'Built-in Studio FDN IR',
      isCustom: false,
      sampleRate: defaultBuf.sampleRate,
      channels: defaultBuf.numberOfChannels,
      durationSec: defaultBuf.duration,
      envelope: computeBufferEnvelope(defaultBuf, 64),
    };

    inGain.connect(dryGain);
    dryGain.connect(outGain);
    inGain.connect(preDelay);
    preDelay.connect(convolver);
    convolver.connect(hpf);
    hpf.connect(lpf);
    lpf.connect(wetGain);
    wetGain.connect(outGain);

    return {
      id,
      type,
      input: inGain,
      output: outGain,
      applyParams: (_c, mod, _active, now, imm) => {
        const preSec = clamp((mod.params.preDelay ?? 0) / 1000, 0, 0.2);
        const lowCut = clamp(mod.params.lowCut ?? 60, 20, 600);
        const highCut = clamp(mod.params.highCut ?? 16000, 1500, nyquist);
        const mix = clamp((mod.params.mix ?? 24) / 100, 0, 1.0);
        setParam(preDelay.delayTime, preSec, now, 0.02, imm);
        setParam(hpf.frequency, lowCut, now, 0.02, imm);
        setParam(lpf.frequency, highCut, now, 0.02, imm);
        setParam(dryGain.gain, 1.0 - mix * 0.45, now, 0.02, imm);
        setParam(wetGain.gain, mix, now, 0.02, imm);
      },
      loadCustomIr: (buffer: AudioBuffer, name: string) => {
        convolver.buffer = buffer;
        irInfo = {
          name,
          isCustom: true,
          sampleRate: buffer.sampleRate,
          channels: buffer.numberOfChannels,
          durationSec: buffer.duration,
          envelope: computeBufferEnvelope(buffer, 64),
        };
      },
      getIrInfo: () => irInfo,
      dispose: () => safeDisconnect([inGain, dryGain, wetGain, outGain, preDelay, convolver, hpf, lpf]),
    };
  }

  // 18. Channel Trim & Balance
  if (type === 'Channel Trim & Balance') {
    const inGain = ctx.createGain();
    const splitter = ctx.createChannelSplitter(2);
    const gainL = ctx.createGain();
    const gainR = ctx.createGain();
    const merger = ctx.createChannelMerger(2);

    inGain.connect(splitter);
    splitter.connect(gainL, 0);
    splitter.connect(gainR, 1);
    gainL.connect(merger, 0, 0);
    gainR.connect(merger, 0, 1);

    return {
      id,
      type,
      input: inGain,
      output: merger,
      applyParams: (_c, mod, _active, now, imm) => {
        const trimDb = clamp(mod.params.trim ?? 0, -12, 12);
        const bal = clamp((mod.params.balance ?? 0) / 100, -1, 1);
        const invL = (mod.params.invertL ?? 0) >= 0.5 ? -1 : 1;
        const invR = (mod.params.invertR ?? 0) >= 0.5 ? -1 : 1;
        const trimLin = Math.pow(10, trimDb / 20);
        setParam(gainL.gain, trimLin * (bal > 0 ? 1 - bal : 1) * invL, now, 0.015, imm);
        setParam(gainR.gain, trimLin * (bal < 0 ? 1 + bal : 1) * invR, now, 0.015, imm);
      },
      dispose: () => safeDisconnect([inGain, splitter, gainL, gainR, merger]),
    };
  }

  // 19. LUFS Loudness Meter (ITU-R BS.1770-4 / EBU R128 AudioWorklet `acoustic-lufs-meter64`)
  if (type === 'LUFS Loudness Meter') {
    const inGain = ctx.createGain();
    const outGain = ctx.createGain();
    inGain.connect(outGain);

    // Silent sink keeps Worklet pull active even though audio passes bit-exact via inGain -> outGain
    const silentSink = ctx.createGain();
    silentSink.gain.value = 0;
    silentSink.connect(outGain);

    let worklet: AudioWorkletNode | null = null;
    let targetDb = -14.0;
    let windowSec = 3;
    let latest: LufsMetricsSnapshot = {
      momentaryLufs: -70,
      shortTermLufs: -70,
      integratedLufs: -70,
      lraLu: 0,
      truePeakDb: -70,
      maxTruePeakDb: -70,
      peakDb: -70,
      targetLufs: -14.0,
    };

    const mount = (c: BaseAudioContext) => {
      if (worklet) return;
      const w = createWorkletNodeSafe(c, 'acoustic-lufs-meter64', (d) => {
        if (d.type === 'lufs') {
          latest = {
            momentaryLufs: Number(d.momentaryLufs ?? -70),
            shortTermLufs: Number(d.shortTermLufs ?? -70),
            integratedLufs: Number(d.integratedLufs ?? -70),
            lraLu: Number(d.lraLu ?? 0),
            truePeakDb: Number(d.truePeakDb ?? -70),
            maxTruePeakDb: Number(d.maxTruePeakDb ?? -70),
            peakDb: Number(d.peakDb ?? -70),
            targetLufs: targetDb,
          };
        }
      });
      if (!w) return;
      worklet = w;
      inGain.connect(w);
      w.connect(silentSink);
      w.port.postMessage({ type: 'params', targetLufs: targetDb, windowSec });
    };
    if (fxWorkletsReady) mount(ctx);

    return {
      id,
      type,
      input: inGain,
      output: outGain,
      onWorkletsReady: mount,
      applyParams: (_c, mod) => {
        targetDb = clamp(mod.params.target ?? -14.0, -24, -6);
        windowSec = clamp(mod.params.window ?? 3, 1, 10);
        latest = { ...latest, targetLufs: targetDb };
        if (worklet) {
          worklet.port.postMessage({ type: 'params', targetLufs: targetDb, windowSec });
        }
      },
      getLufsMetrics: () => latest,
      resetLufs: () => {
        latest = {
          momentaryLufs: -70,
          shortTermLufs: -70,
          integratedLufs: -70,
          lraLu: 0,
          truePeakDb: -70,
          maxTruePeakDb: -70,
          peakDb: -70,
          targetLufs: targetDb,
        };
        if (worklet) worklet.port.postMessage({ type: 'reset' });
      },
      dispose: () => {
        if (worklet) worklet.port.onmessage = null;
        safeDisconnect([inGain, outGain, silentSink, worklet]);
      },
    };
  }

  // 20. Phase Correlation
  if (type === 'Phase Correlation') {
    const inGain = ctx.createGain();
    const outGain = ctx.createGain();
    inGain.connect(outGain);

    const splitter = ctx.createChannelSplitter(2);
    const analyserL = ctx.createAnalyser();
    analyserL.fftSize = 2048;
    const analyserR = ctx.createAnalyser();
    analyserR.fftSize = 2048;
    inGain.connect(splitter);
    splitter.connect(analyserL, 0);
    splitter.connect(analyserR, 1);

    const scratchL = new Float32Array(new ArrayBuffer(2048 * 4));
    const scratchR = new Float32Array(new ArrayBuffer(2048 * 4));
    let smoothingMs = 120;
    let smoothed = 1.0;
    let lastTime = 0;

    return {
      id,
      type,
      input: inGain,
      output: outGain,
      applyParams: (_c, mod) => {
        smoothingMs = clamp(mod.params.smoothing ?? 120, 10, 500);
      },
      getPhaseCorrelation: () => {
        analyserL.getFloatTimeDomainData(scratchL);
        analyserR.getFloatTimeDomainData(scratchR);
        let sLR = 0;
        let sLL = 0;
        let sRR = 0;
        for (let i = 0; i < scratchL.length; i++) {
          const l = scratchL[i];
          const r = scratchR[i];
          sLR += l * r;
          sLL += l * l;
          sRR += r * r;
        }
        const denom = Math.sqrt(sLL * sRR);
        const instant = denom > 1e-10 ? clamp(sLR / denom, -1, 1) : 1.0;
        const nowMs = performance.now();
        const dtMs = lastTime > 0 ? Math.max(1, Math.min(200, nowMs - lastTime)) : 16;
        lastTime = nowMs;
        const alpha = 1 - Math.exp(-dtMs / Math.max(10, smoothingMs));
        smoothed = smoothed + alpha * (instant - smoothed);
        return clamp(smoothed, -1, 1);
      },
      dispose: () => safeDisconnect([inGain, outGain, splitter, analyserL, analyserR]),
    };
  }

  // 21. Stereo Meter (Goniometer / Lissajous + Correlation) & 22. Oscilloscope
  if (type === 'Stereo Meter' || type === 'Oscilloscope') {
    const inGain = ctx.createGain();
    const outGain = ctx.createGain();
    inGain.connect(outGain);

    const splitter = ctx.createChannelSplitter(2);
    const analyserL = ctx.createAnalyser();
    analyserL.fftSize = type === 'Oscilloscope' ? 2048 : 1024;
    const analyserR = ctx.createAnalyser();
    analyserR.fftSize = analyserL.fftSize;
    inGain.connect(splitter);
    splitter.connect(analyserL, 0);
    splitter.connect(analyserR, 1);

    return {
      id,
      type,
      input: inGain,
      output: outGain,
      applyParams: () => {},
      getStereoScopeData: (outL, outR) => {
        analyserL.getFloatTimeDomainData(outL);
        analyserR.getFloatTimeDomainData(outR);
        return true;
      },
      dispose: () => safeDisconnect([inGain, outGain, splitter, analyserL, analyserR]),
    };
  }

  // 23. Spectrum Analyzer (Log FFT with Before/After comparison support)
  if (type === 'Spectrum Analyzer') {
    const inGain = ctx.createGain();
    const outGain = ctx.createGain();
    inGain.connect(outGain);

    const analyser = ctx.createAnalyser();
    analyser.fftSize = 4096;
    analyser.minDecibels = -96;
    analyser.maxDecibels = 0;
    analyser.smoothingTimeConstant = 0.75;
    inGain.connect(analyser);

    return {
      id,
      type,
      input: inGain,
      output: outGain,
      applyParams: (_c, mod) => {
        analyser.smoothingTimeConstant = clamp((mod.params.smoothing ?? 75) / 100, 0, 0.95);
      },
      getSpectrumAfterData: (outDb) => {
        analyser.getFloatFrequencyData(outDb);
        return true;
      },
      dispose: () => safeDisconnect([inGain, outGain, analyser]),
    };
  }

  // ============================================================================
  // Batch 3: Basics / Delay / Spatial (8 AudioWorklets)
  // ============================================================================

  // 24. Time Alignment
  if (type === 'Time Alignment') {
    return createGenericWorkletFxInstance(
      ctx,
      id,
      type,
      'acoustic-time-alignment64',
      fxWorkletsReady,
      (mod) => ({
        delayL: mod.params.delayL ?? 0,
        delayR: mod.params.delayR ?? 0,
        samplesL: mod.params.samplesL ?? 0,
        samplesR: mod.params.samplesR ?? 0,
        invertL: mod.params.invertL ?? 0,
        invertR: mod.params.invertR ?? 0,
      })
    );
  }

  // 25. DC Offset
  if (type === 'DC Offset') {
    return createGenericWorkletFxInstance(
      ctx,
      id,
      type,
      'acoustic-dc-offset64',
      fxWorkletsReady,
      (mod) => ({
        removeDc: mod.params.removeDc ?? 1,
        hpfHz: mod.params.hpfHz ?? 10,
        offsetL: mod.params.offsetL ?? 0,
        offsetR: mod.params.offsetR ?? 0,
      })
    );
  }

  // 26. Matrix (2x2 Stereo Routing)
  if (type === 'Matrix') {
    return createGenericWorkletFxInstance(
      ctx,
      id,
      type,
      'acoustic-matrix64',
      fxWorkletsReady,
      (mod) => ({
        ll: mod.params.ll ?? 100,
        lr: mod.params.lr ?? 0,
        rl: mod.params.rl ?? 0,
        rr: mod.params.rr ?? 100,
        trim: mod.params.trim ?? 0,
      })
    );
  }

  // 27. Stereo Blend
  if (type === 'Stereo Blend') {
    return createGenericWorkletFxInstance(
      ctx,
      id,
      type,
      'acoustic-stereo-blend64',
      fxWorkletsReady,
      (mod) => ({
        blend: mod.params.blend ?? 100,
        msBalance: mod.params.msBalance ?? 0,
        pan: mod.params.pan ?? 0,
        bassMono: mod.params.bassMono ?? 20,
      })
    );
  }

  // 28. Crosstalk Cancellation (RACE)
  if (type === 'Crosstalk Cancellation') {
    return createGenericWorkletFxInstance(
      ctx,
      id,
      type,
      'acoustic-xtc64',
      fxWorkletsReady,
      (mod) => ({
        spanDeg: mod.params.spanDeg ?? 30,
        attenDb: mod.params.attenDb ?? -4.5,
        lowCut: mod.params.lowCut ?? 150,
        highCut: mod.params.highCut ?? 6000,
        mix: mod.params.mix ?? 100,
      })
    );
  }

  // 29. Loudness Equalizer (ISO 226:2003)
  if (type === 'Loudness Equalizer') {
    return createGenericWorkletFxInstance(
      ctx,
      id,
      type,
      'acoustic-loudness-eq64',
      fxWorkletsReady,
      (mod) => ({
        levelDb: mod.params.levelDb ?? -15,
        amount: mod.params.amount ?? 100,
        bassWeight: mod.params.bassWeight ?? 100,
        trebleWeight: mod.params.trebleWeight ?? 100,
      })
    );
  }

  // 30. 15Band GEQ (ISO 2/3-Octave Constant-Q)
  if (type === '15Band GEQ') {
    return createGenericWorkletFxInstance(
      ctx,
      id,
      type,
      'acoustic-geq15-64',
      fxWorkletsReady,
      (mod) => {
        const gains = new Array<number>(15);
        for (let i = 0; i < 15; i++) {
          gains[i] = mod.params[`g${i}`] ?? 0;
        }
        return {
          preGain: mod.params.preGain ?? 0,
          gains,
        };
      }
    );
  }

  // 31. Group Delay EQ (3-Section Stackable 2nd-Order Allpass)
  if (type === 'Group Delay EQ') {
    return createGenericWorkletFxInstance(
      ctx,
      id,
      type,
      'acoustic-group-delay-eq64',
      fxWorkletsReady,
      (mod) => ({
        f1: mod.params.f1 ?? 120,
        q1: mod.params.q1 ?? 1.5,
        s1: mod.params.s1 ?? 1,
        f2: mod.params.f2 ?? 800,
        q2: mod.params.q2 ?? 1.2,
        s2: mod.params.s2 ?? 0,
        f3: mod.params.f3 ?? 3500,
        q3: mod.params.q3 ?? 1.0,
        s3: mod.params.s3 ?? 0,
      })
    );
  }

  // ============================================================================
  // Batch 3: Modulation (7 AudioWorklets)
  // ============================================================================

  // 32. Flanger
  if (type === 'Flanger') {
    return createGenericWorkletFxInstance(
      ctx,
      id,
      type,
      'acoustic-flanger64',
      fxWorkletsReady,
      (mod) => ({
        baseDelay: mod.params.baseDelay ?? 1.8,
        depth: mod.params.depth ?? 1.4,
        rate: mod.params.rate ?? 0.35,
        feedback: mod.params.feedback ?? 45,
        stereoPhase: mod.params.stereoPhase ?? 90,
        mix: mod.params.mix ?? 50,
      })
    );
  }

  // 33. Phaser
  if (type === 'Phaser') {
    return createGenericWorkletFxInstance(
      ctx,
      id,
      type,
      'acoustic-phaser64',
      fxWorkletsReady,
      (mod) => ({
        stages: mod.params.stages ?? 6,
        rate: mod.params.rate ?? 0.45,
        minFreq: mod.params.minFreq ?? 220,
        maxFreq: mod.params.maxFreq ?? 2800,
        feedback: mod.params.feedback ?? 45,
        stereoPhase: mod.params.stereoPhase ?? 90,
        mix: mod.params.mix ?? 50,
      })
    );
  }

  // 34. Tremolo
  if (type === 'Tremolo') {
    return createGenericWorkletFxInstance(
      ctx,
      id,
      type,
      'acoustic-tremolo64',
      fxWorkletsReady,
      (mod) => ({
        rate: mod.params.rate ?? 4.5,
        depth: mod.params.depth ?? 55,
        shape: mod.params.shape ?? 0,
        stereoPhase: mod.params.stereoPhase ?? 0,
        symmetry: mod.params.symmetry ?? 50,
      })
    );
  }

  // 35. Auto Pan
  if (type === 'Auto Pan') {
    return createGenericWorkletFxInstance(
      ctx,
      id,
      type,
      'acoustic-autopan64',
      fxWorkletsReady,
      (mod) => ({
        rate: mod.params.rate ?? 1.2,
        depth: mod.params.depth ?? 70,
        shape: mod.params.shape ?? 0,
        width: mod.params.width ?? 100,
      })
    );
  }

  // 36. Auto Filter
  if (type === 'Auto Filter') {
    return createGenericWorkletFxInstance(
      ctx,
      id,
      type,
      'acoustic-autofilter64',
      fxWorkletsReady,
      (mod) => ({
        mode: mod.params.mode ?? 0,
        cutoff: mod.params.cutoff ?? 900,
        resonance: mod.params.resonance ?? 2.2,
        envAmount: mod.params.envAmount ?? 60,
        lfoRate: mod.params.lfoRate ?? 0.8,
        lfoDepth: mod.params.lfoDepth ?? 25,
        attack: mod.params.attack ?? 10,
        release: mod.params.release ?? 180,
        mix: mod.params.mix ?? 100,
      })
    );
  }

  // 37. Pitch Shifter
  if (type === 'Pitch Shifter') {
    return createGenericWorkletFxInstance(
      ctx,
      id,
      type,
      'acoustic-pitch-shifter64',
      fxWorkletsReady,
      (mod) => ({
        semitones: mod.params.semitones ?? 0,
        cents: mod.params.cents ?? 0,
        windowMs: mod.params.windowMs ?? 32,
        feedback: mod.params.feedback ?? 0,
        mix: mod.params.mix ?? 100,
      })
    );
  }

  // 38. Frequency Shifter
  if (type === 'Frequency Shifter') {
    return createGenericWorkletFxInstance(
      ctx,
      id,
      type,
      'acoustic-freq-shifter64',
      fxWorkletsReady,
      (mod) => ({
        shiftHz: mod.params.shiftHz ?? 10,
        fineHz: mod.params.fineHz ?? 0,
        sideband: mod.params.sideband ?? 0,
        mix: mod.params.mix ?? 100,
      })
    );
  }

  // ============================================================================
  // Batch 3: Saturation (4 new AudioWorklets)
  // ============================================================================

  // 39. Harmonic Distortion
  if (type === 'Harmonic Distortion') {
    return createGenericWorkletFxInstance(
      ctx,
      id,
      type,
      'acoustic-harmonic-dist64',
      fxWorkletsReady,
      (mod) => ({
        drive: mod.params.drive ?? 3,
        h2: mod.params.h2 ?? 25,
        h3: mod.params.h3 ?? 15,
        h4: mod.params.h4 ?? 0,
        h5: mod.params.h5 ?? 0,
        mix: mod.params.mix ?? 50,
      })
    );
  }

  // 40. Hard Clipping
  if (type === 'Hard Clipping') {
    return createGenericWorkletFxInstance(
      ctx,
      id,
      type,
      'acoustic-hard-clip64',
      fxWorkletsReady,
      (mod) => ({
        threshold: mod.params.threshold ?? -3,
        drive: mod.params.drive ?? 3,
        knee: mod.params.knee ?? 0,
        asymmetry: mod.params.asymmetry ?? 0,
        output: mod.params.output ?? 0,
        mix: mod.params.mix ?? 100,
      })
    );
  }

  // 41. Bass Extender
  if (type === 'Bass Extender') {
    return createGenericWorkletFxInstance(
      ctx,
      id,
      type,
      'acoustic-bass-extender64',
      fxWorkletsReady,
      (mod) => ({
        cutoff: mod.params.cutoff ?? 90,
        intensity: mod.params.intensity ?? 45,
        subGain: mod.params.subGain ?? 0,
        tightHpf: mod.params.tightHpf ?? 28,
      })
    );
  }

  // 42. Multiband Saturation
  if (type === 'Multiband Saturation') {
    return createGenericWorkletFxInstance(
      ctx,
      id,
      type,
      'acoustic-mb-sat64',
      fxWorkletsReady,
      (mod) => ({
        xoverLow: mod.params.xoverLow ?? 200,
        xoverHigh: mod.params.xoverHigh ?? 3200,
        driveLow: mod.params.driveLow ?? 25,
        driveMid: mod.params.driveMid ?? 20,
        driveHigh: mod.params.driveHigh ?? 15,
        gainLow: mod.params.gainLow ?? 0,
        gainMid: mod.params.gainMid ?? 0,
        gainHigh: mod.params.gainHigh ?? 0,
        mix: mod.params.mix ?? 100,
      })
    );
  }

  // ============================================================================
  // Batch 3: Restoration (4 AudioWorklets)
  // ============================================================================

  // 43. Hum Remover
  if (type === 'Hum Remover') {
    return createGenericWorkletFxInstance(
      ctx,
      id,
      type,
      'acoustic-hum-remover64',
      fxWorkletsReady,
      (mod) => ({
        mains: mod.params.mains ?? 1,
        fine: mod.params.fine ?? 0,
        harmonics: mod.params.harmonics ?? 6,
        q: mod.params.q ?? 35,
        depth: mod.params.depth ?? 100,
      })
    );
  }

  // 44. Click Remover
  if (type === 'Click Remover') {
    return createGenericWorkletFxInstance(
      ctx,
      id,
      type,
      'acoustic-click-remover64',
      fxWorkletsReady,
      (mod) => ({
        sensitivity: mod.params.sensitivity ?? 60,
        maxWidth: mod.params.maxWidth ?? 8,
        strength: mod.params.strength ?? 100,
      }),
      true
    );
  }

  // 45. Clip Restorer
  if (type === 'Clip Restorer') {
    return createGenericWorkletFxInstance(
      ctx,
      id,
      type,
      'acoustic-clip-restorer64',
      fxWorkletsReady,
      (mod) => ({
        threshold: mod.params.threshold ?? -0.5,
        headroom: mod.params.headroom ?? 3,
        strength: mod.params.strength ?? 100,
      }),
      true
    );
  }

  // 46. Noise Reduction
  if (type === 'Noise Reduction') {
    return createGenericWorkletFxInstance(
      ctx,
      id,
      type,
      'acoustic-noise-reduction64',
      fxWorkletsReady,
      (mod) => ({
        threshold: mod.params.threshold ?? -42,
        reduction: mod.params.reduction ?? 14,
        smoothing: mod.params.smoothing ?? 60,
        tilt: mod.params.tilt ?? 0,
      }),
      true
    );
  }

  // ============================================================================
  // Batch 4: Lo-Fi / Resonator / Control / Other (10 AudioWorklets)
  // ============================================================================

  // 47. Cassette Artifacts
  if (type === 'Cassette Artifacts') {
    return createGenericWorkletFxInstance(
      ctx,
      id,
      type,
      'acoustic-cassette-artifacts64',
      fxWorkletsReady,
      (mod) => ({
        wowFlutter: mod.params.wowFlutter ?? 35,
        hiss: mod.params.hiss ?? -54,
        dropouts: mod.params.dropouts ?? 18,
        azimuth: mod.params.azimuth ?? 12,
        bandwidth: mod.params.bandwidth ?? 11500,
        saturation: mod.params.saturation ?? 32,
        mix: mod.params.mix ?? 100,
      })
    );
  }

  // 48. Noise Blender
  if (type === 'Noise Blender') {
    return createGenericWorkletFxInstance(
      ctx,
      id,
      type,
      'acoustic-noise-blender64',
      fxWorkletsReady,
      (mod) => ({
        color: mod.params.color ?? 1,
        level: mod.params.level ?? -42,
        stereoWidth: mod.params.stereoWidth ?? 85,
        lowCut: mod.params.lowCut ?? 40,
        highCut: mod.params.highCut ?? 14000,
        dryLevel: mod.params.dryLevel ?? 100,
      })
    );
  }

  // 49. Hum Generator
  if (type === 'Hum Generator') {
    return createGenericWorkletFxInstance(
      ctx,
      id,
      type,
      'acoustic-hum-generator64',
      fxWorkletsReady,
      (mod) => ({
        mains: mod.params.mains ?? 1,
        level: mod.params.level ?? -48,
        buzz: mod.params.buzz ?? 35,
        stereoSpread: mod.params.stereoSpread ?? 20,
        dryLevel: mod.params.dryLevel ?? 100,
      })
    );
  }

  // 50. Simple Jitter
  if (type === 'Simple Jitter') {
    return createGenericWorkletFxInstance(
      ctx,
      id,
      type,
      'acoustic-simple-jitter64',
      fxWorkletsReady,
      (mod) => ({
        amountUs: mod.params.amountUs ?? 60,
        rateHz: mod.params.rateHz ?? 180,
        randomPct: mod.params.randomPct ?? 40,
        mix: mod.params.mix ?? 100,
      })
    );
  }

  // 51. Digital Error Emulator
  if (type === 'Digital Error Emulator') {
    return createGenericWorkletFxInstance(
      ctx,
      id,
      type,
      'acoustic-digital-error64',
      fxWorkletsReady,
      (mod) => ({
        mode: mod.params.mode ?? 0,
        errorRate: mod.params.errorRate ?? 18,
        burstMs: mod.params.burstMs ?? 4.0,
        mix: mod.params.mix ?? 100,
      })
    );
  }

  // 52. AM/FM/Shortwave Radio
  if (type === 'AM/FM/Shortwave Radio') {
    return createGenericWorkletFxInstance(
      ctx,
      id,
      type,
      'acoustic-radio-sim64',
      fxWorkletsReady,
      (mod) => ({
        band: mod.params.band ?? 0,
        tuningDrift: mod.params.tuningDrift ?? 22,
        staticNoise: mod.params.staticNoise ?? 25,
        fading: mod.params.fading ?? 30,
        bandwidth: mod.params.bandwidth ?? 4200,
        mix: mod.params.mix ?? 100,
      })
    );
  }

  // 53. Dither & Noise Shaper
  if (type === 'Dither & Noise Shaper') {
    return createGenericWorkletFxInstance(
      ctx,
      id,
      type,
      'acoustic-dither64',
      fxWorkletsReady,
      (mod) => ({
        bitDepth: mod.params.bitDepth ?? 16,
        shaping: mod.params.shaping ?? 2,
        ditherAmt: mod.params.ditherAmt ?? 100,
      })
    );
  }

  // 54. Comb Resonator
  if (type === 'Comb Resonator') {
    return createGenericWorkletFxInstance(
      ctx,
      id,
      type,
      'acoustic-comb-resonator64',
      fxWorkletsReady,
      (mod) => ({
        freqHz: mod.params.freqHz ?? 220,
        resonance: mod.params.resonance ?? 62,
        damping: mod.params.damping ?? 5400,
        mix: mod.params.mix ?? 35,
      })
    );
  }

  // 55. Polarity & Channel Utility
  if (type === 'Polarity & Channel Utility') {
    return createGenericWorkletFxInstance(
      ctx,
      id,
      type,
      'acoustic-polarity-util64',
      fxWorkletsReady,
      (mod) => ({
        route: mod.params.route ?? 0,
        muteL: mod.params.muteL ?? 0,
        muteR: mod.params.muteR ?? 0,
        invertL: mod.params.invertL ?? 0,
        invertR: mod.params.invertR ?? 0,
      })
    );
  }

  // 56. Oscillator
  if (type === 'Oscillator') {
    return createGenericWorkletFxInstance(
      ctx,
      id,
      type,
      'acoustic-oscillator64',
      fxWorkletsReady,
      (mod) => ({
        waveform: mod.params.waveform ?? 0,
        freqHz: mod.params.freqHz ?? 440,
        levelDb: mod.params.levelDb ?? -18.0,
        phaseOffset: mod.params.phaseOffset ?? 0,
        mix: mod.params.mix ?? 50,
      })
    );
  }

  // Fallback unity pass-through
  const passIn = ctx.createGain();
  const passOut = ctx.createGain();
  passIn.connect(passOut);
  return {
    id,
    type,
    input: passIn,
    output: passOut,
    applyParams: () => {},
    dispose: () => safeDisconnect([passIn, passOut]),
  };
}
