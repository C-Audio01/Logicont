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

function makeFilter(ctx: BaseAudioContext, type: BiquadFilterType, freq: number): BiquadFilterNode {
  const f = ctx.createBiquadFilter();
  f.type = type;
  f.frequency.value = freq;
  f.Q.value = 0.7071;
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
export function createFxInstance(
  ctx: BaseAudioContext,
  id: string,
  type: string,
  fxWorkletsReady: boolean
): FxInstanceRuntime {
  const nyquist = ctx.sampleRate * 0.48;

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
