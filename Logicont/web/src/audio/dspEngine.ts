import { getNativeAnalyzerSnapshot, tryHostLoadIrPcm, tryHostLoadCtcMatrixPcm, getHostBridge } from '../bridge/hostBridge';
import type {
  ChannelMode,
  EqBand,
  EqFirTapCount,
  EqPhaseMode,
  FxModuleState,
} from '../types/dsp';
import { clamp, filterTypeUsesGain, normalizeEqFilterType } from './biquadMath';
import {
  buildLinearPhaseWorkletCode,
  designLinearPhaseFir64,
  getLinearPhaseGeometry,
  normalizeEqPhaseMode,
  normalizeEqTapCount,
  serializeEqBandsForWorklet,
} from './linearPhaseEq';
import { buildFxWorkletCode } from './fxWorklets';
import { buildAnalyzerWorkletCode } from './analyzerWorklets';
import { buildReverbWorkletCode } from './reverbWorklets';
import { buildDynamicsWorkletCode } from './dynamicsWorklets';
import { buildBasicsSpatialWorkletCode } from './basicsSpatialWorklets';
import { buildModulationWorkletCode } from './modulationWorklets';
import { buildSaturationRestorationWorkletCode } from './saturationRestorationWorklets';
import { buildLofiOtherWorkletCode } from './lofiOtherWorklets';
import { resolveEffectiveModuleStates } from '../data/fxCatalog';
import {
  createFxInstance,
  type FxInstanceRuntime,
  type IrInfoSnapshot,
  type LufsMetricsSnapshot,
} from './fxInstanceFactory';

export type { IrInfoSnapshot, LufsMetricsSnapshot };

export interface AudioFilePlaybackSnapshot {
  hasFile: boolean;
  fileName: string | null;
  isPlaying: boolean;
  isPaused: boolean;
  currentTimeSec: number;
  durationSec: number;
  loop: boolean;
  sampleRate: number | null;
  nativeSampleRate: number | null;
  channels: number;
}

export type MonitorSourceType =
  | 'off'
  | 'sine_wave'
  | 'pink_noise'
  | 'warm_chord'
  | 'custom_file';

export type EqEngineMode = 'worklet_double64' | 'convolver_double64' | 'biquad_fallback';

export interface DspParamsSnapshot {
  dspEnabled: boolean;
  eqEnabled?: boolean;
  fxEnabled?: boolean;
  preGainDb: number;
  preGainDbL?: number;
  preGainDbR?: number;
  chMode: ChannelMode;
  eqPhaseMode?: EqPhaseMode;
  eqTapCount?: EqFirTapCount;
  bandsL: EqBand[];
  bandsR: EqBand[];
  modules: FxModuleState[];
}

function mapToWebAudioBiquadType(type: ReturnType<typeof normalizeEqFilterType>): BiquadFilterType {
  switch (type) {
    case 'LS':
      return 'lowshelf';
    case 'HS':
      return 'highshelf';
    case 'LP':
      return 'lowpass';
    case 'HP':
      return 'highpass';
    case 'BP':
      return 'bandpass';
    case 'NO':
      return 'notch';
    case 'AP':
      return 'allpass';
    case 'PK':
    default:
      return 'peaking';
  }
}

class WebAudioDspEngine {
  private ctx: AudioContext | null = null;
  private preferredSampleRate: number = 0;
  private sourceNode: AudioNode | null = null;
  private sourceSeq = 0;

  private mediaAudioEl: HTMLAudioElement | null = null;
  private mediaSourceNode: MediaElementAudioSourceNode | null = null;
  private objectUrl: string | null = null;

  // Core Bypass vs Wet Bus
  private masterSplitGain: GainNode | null = null;
  private dryBypassGain: GainNode | null = null;
  private wetOutGain: GainNode | null = null;

  // Stage 0: 64-bit Dual-Mode EQ (Linear-Phase FIR / Minimum-Phase IIR)
  private eqStageInput: GainNode | null = null;
  private eqStageOutput: GainNode | null = null;
  private eqWorkletGain: GainNode | null = null;
  private eqWorkletNode: AudioWorkletNode | null = null;

  // Fallback A: Linear-Phase ConvolverNode L/R
  private eqLinearFallbackGain: GainNode | null = null;
  private eqSplitter: ChannelSplitterNode | null = null;
  private eqMerger: ChannelMergerNode | null = null;
  private eqConvolverL: ConvolverNode | null = null;
  private eqConvolverR: ConvolverNode | null = null;

  // Fallback B: Minimum-Phase BiquadFilterNode Cascade L/R
  private eqMinFallbackGain: GainNode | null = null;
  private eqMinSplitter: ChannelSplitterNode | null = null;
  private eqMinMerger: ChannelMergerNode | null = null;
  private eqMinPreGainL: GainNode | null = null;
  private eqMinPreGainR: GainNode | null = null;
  private eqMinNodesL: BiquadFilterNode[] = [];
  private eqMinNodesR: BiquadFilterNode[] = [];

  private eqMode: EqEngineMode = 'convolver_double64';
  private activeEqPhaseMode: EqPhaseMode = 'linear';
  private activeEqTapCount: EqFirTapCount = 4097;
  private lastEqSig = '';

  // Dynamic moduleId-keyed FX Runtime Registry (supports multi-instance, arbitrary order, Section bypass)
  private fxInstances = new Map<string, FxInstanceRuntime>();
  private customIrBuffers = new Map<string, { buffer: AudioBuffer; name: string }>();
  private fxWorkletsReady = false;
  private lastChainSig = '';

  // Metering & Output Sink
  private inputAnalyser: AnalyserNode | null = null;
  private beforeSpectrumAnalyser: AnalyserNode | null = null;
  private analyser: AnalyserNode | null = null;
  private outputSinkGain: GainNode | null = null;
  private levelScratch: Float32Array<ArrayBuffer> = new Float32Array(new ArrayBuffer(2048 * 4));

  private currentSource: MonitorSourceType = 'off';
  private currentFileName: string | null = null;
  private decodedFileBuffer: AudioBuffer | null = null;
  private fileNativeSampleRate: number | null = null;
  private fileLoop = false;
  private fileIsPlaying = false;
  private fileIsPaused = false;
  private filePlayStartCtxTime = 0;
  private fileOffsetSec = 0;
  private filePlayToken = 0;
  private fileEndedCallback: (() => void) | null = null;
  private chordTimer: number | null = null;
  private chordOscs: OscillatorNode[] = [];
  private probedSampleRate: number | null = null;
  private lastDspParams: DspParamsSnapshot | null = null;

  public setPreferredSampleRate(sampleRateHz: 'auto' | 44100 | 48000 | 88200 | 96000 | 192000): void {
    const numeric = sampleRateHz === 'auto' ? 0 : sampleRateHz;
    this.preferredSampleRate = numeric;
    if (this.ctx && this.currentSource === 'off') {
      const target = numeric > 0 ? numeric : (this.probedSampleRate ?? this.ctx.sampleRate);
      if (this.ctx.sampleRate !== target) {
        this.restartEngine();
      }
    }
  }

  private createAudioContextInstance(preferredSampleRate?: number): AudioContext {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const targetSr = preferredSampleRate ?? this.preferredSampleRate;
    if (targetSr && targetSr > 0) {
      try {
        return new AudioCtx({ sampleRate: targetSr, latencyHint: 'playback' });
      } catch {
        // Browser or hardware rejected explicit sample rate; fall back to default rate
      }
    }
    try {
      return new AudioCtx({ latencyHint: 'playback' });
    } catch {
      return new AudioCtx();
    }
  }

  private ensureContext(preferredSampleRate?: number): AudioContext {
    if (!this.ctx) {
      this.ctx = this.createAudioContextInstance(preferredSampleRate);
      this.lastEqSig = '';
      this.lastChainSig = '';
      this.fxWorkletsReady = false;
      this.buildGraph(this.ctx);
      if (this.lastDspParams) {
        this.applyParamsToNodes(this.ctx, this.lastDspParams, true);
      }
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  private async resumeContextWithTimeout(ctx: AudioContext, timeoutMs = 450): Promise<void> {
    if (ctx.state === 'running') return;
    try {
      await Promise.race([
        ctx.resume(),
        new Promise<void>((resolve) => setTimeout(resolve, timeoutMs)),
      ]);
    } catch {
      // ignore resume restriction
    }
  }

  private buildLinearPhaseAudioBuffer(
    ctx: AudioContext,
    preGainDb: number,
    bands: EqBand[],
    tapCount?: EqFirTapCount
  ): AudioBuffer {
    const { ir } = designLinearPhaseFir64(preGainDb, bands, ctx.sampleRate, tapCount);
    const buf = ctx.createBuffer(1, ir.length, ctx.sampleRate);
    const ch = buf.getChannelData(0);
    for (let i = 0; i < ir.length; i++) {
      ch[i] = ir[i];
    }
    return buf;
  }

  private rebuildMinimumPhaseFallbackChannel(
    ctx: AudioContext,
    preGainNode: GainNode,
    oldNodes: BiquadFilterNode[],
    merger: ChannelMergerNode,
    outputIndex: 0 | 1,
    preGainDb: number,
    bands: EqBand[]
  ): BiquadFilterNode[] {
    try {
      preGainNode.disconnect();
    } catch {
      // ignore
    }
    for (const n of oldNodes) {
      try {
        n.disconnect();
      } catch {
        // ignore
      }
    }

    const now = ctx.currentTime;
    const nyquist = ctx.sampleRate * 0.49;
    preGainNode.gain.setValueAtTime(Math.pow(10, preGainDb / 20), now);

    const newNodes: BiquadFilterNode[] = [];
    let prev: AudioNode = preGainNode;

    for (const b of bands) {
      if (b.enabled === false) continue;
      const type = normalizeEqFilterType(b.type);
      if (filterTypeUsesGain(type) && Math.abs(b.gainDb) < 1e-4) continue;
      const node = ctx.createBiquadFilter();
      node.type = mapToWebAudioBiquadType(type);
      node.frequency.setValueAtTime(clamp(b.freqHz, 10, nyquist), now);
      node.Q.setValueAtTime(clamp(b.q, 0.1, 20), now);
      if (filterTypeUsesGain(type)) {
        node.gain.setValueAtTime(clamp(b.gainDb, -24, 24), now);
      }
      prev.connect(node);
      prev = node;
      newNodes.push(node);
    }

    prev.connect(merger, 0, outputIndex);
    return newNodes;
  }

  private buildGraph(ctx: AudioContext): void {
    this.disposeAllFxInstances();

    this.masterSplitGain = ctx.createGain();
    this.masterSplitGain.gain.value = 1.0;
    this.masterSplitGain.channelCount = 2;
    this.masterSplitGain.channelCountMode = 'explicit';
    this.masterSplitGain.channelInterpretation = 'speakers';

    this.dryBypassGain = ctx.createGain();
    this.dryBypassGain.gain.value = 0;
    this.dryBypassGain.channelCount = 2;
    this.dryBypassGain.channelCountMode = 'explicit';

    this.wetOutGain = ctx.createGain();
    this.wetOutGain.gain.value = 1;
    this.wetOutGain.channelCount = 2;
    this.wetOutGain.channelCountMode = 'explicit';

    // === Stage 0: 64-bit Dual-Mode EQ (Worklet primary, Linear Convolver + Minimum Biquad fallback) ===
    this.eqStageInput = ctx.createGain();
    this.eqStageInput.gain.value = 1;
    this.eqStageInput.channelCount = 2;
    this.eqStageInput.channelCountMode = 'explicit';

    this.eqStageOutput = ctx.createGain();
    this.eqStageOutput.gain.value = 1;
    this.eqStageOutput.channelCount = 2;
    this.eqStageOutput.channelCountMode = 'explicit';

    this.eqWorkletGain = ctx.createGain();
    this.eqWorkletGain.gain.value = 0;

    // Fallback A: Linear-Phase Convolver L/R
    this.eqLinearFallbackGain = ctx.createGain();
    this.eqLinearFallbackGain.gain.value = 1;
    this.eqSplitter = ctx.createChannelSplitter(2);
    this.eqMerger = ctx.createChannelMerger(2);

    const defaultGeom = getLinearPhaseGeometry(ctx.sampleRate);
    this.activeEqTapCount = defaultGeom.tapCount;

    this.eqConvolverL = ctx.createConvolver();
    this.eqConvolverL.normalize = false;
    this.eqConvolverL.buffer = this.buildLinearPhaseAudioBuffer(ctx, 0, [], defaultGeom.tapCount);

    this.eqConvolverR = ctx.createConvolver();
    this.eqConvolverR.normalize = false;
    this.eqConvolverR.buffer = this.eqConvolverL.buffer;

    this.eqStageInput.connect(this.eqLinearFallbackGain);
    this.eqLinearFallbackGain.connect(this.eqSplitter);
    this.eqSplitter.connect(this.eqConvolverL, 0);
    this.eqSplitter.connect(this.eqConvolverR, 1);
    this.eqConvolverL.connect(this.eqMerger, 0, 0);
    this.eqConvolverR.connect(this.eqMerger, 0, 1);
    this.eqMerger.connect(this.eqStageOutput);

    // Fallback B: Minimum-Phase Biquad Cascade L/R
    this.eqMinFallbackGain = ctx.createGain();
    this.eqMinFallbackGain.gain.value = 0;
    this.eqMinSplitter = ctx.createChannelSplitter(2);
    this.eqMinMerger = ctx.createChannelMerger(2);
    this.eqMinPreGainL = ctx.createGain();
    this.eqMinPreGainR = ctx.createGain();
    this.eqMinNodesL = [];
    this.eqMinNodesR = [];

    this.eqStageInput.connect(this.eqMinFallbackGain);
    this.eqMinFallbackGain.connect(this.eqMinSplitter);
    this.eqMinSplitter.connect(this.eqMinPreGainL, 0);
    this.eqMinSplitter.connect(this.eqMinPreGainR, 1);
    this.eqMinPreGainL.connect(this.eqMinMerger, 0, 0);
    this.eqMinPreGainR.connect(this.eqMinMerger, 0, 1);
    this.eqMinMerger.connect(this.eqStageOutput);

    this.masterSplitGain.connect(this.eqStageInput);
    this.eqMode = 'convolver_double64';
    this.eqWorkletNode = null;

    // === Master Analyser & Output Sink ===
    this.inputAnalyser = ctx.createAnalyser();
    this.inputAnalyser.fftSize = 2048;

    this.beforeSpectrumAnalyser = ctx.createAnalyser();
    this.beforeSpectrumAnalyser.fftSize = 4096;
    this.beforeSpectrumAnalyser.minDecibels = -96;
    this.beforeSpectrumAnalyser.maxDecibels = 0;
    this.beforeSpectrumAnalyser.smoothingTimeConstant = 0.75;

    this.analyser = ctx.createAnalyser();
    this.analyser.fftSize = 2048;
    this.analyser.smoothingTimeConstant = 0.78;

    this.outputSinkGain = ctx.createGain();
    this.outputSinkGain.gain.value = 1;
    this.outputSinkGain.channelCount = 2;
    this.outputSinkGain.channelCountMode = 'explicit';

    try {
      if (ctx.destination.maxChannelCount >= 2) {
        ctx.destination.channelCount = 2;
      }
    } catch {
      // ignore
    }

    this.masterSplitGain.connect(this.inputAnalyser);
    this.masterSplitGain.connect(this.beforeSpectrumAnalyser);
    this.masterSplitGain.connect(this.dryBypassGain);
    this.dryBypassGain.connect(this.analyser);

    // Initial direct EQ -> wetOutGain link (syncFxInstancesAndChain inserts enabled modules in order)
    this.eqStageOutput.connect(this.wetOutGain);
    this.wetOutGain.connect(this.analyser);
    this.analyser.connect(this.outputSinkGain);
    this.outputSinkGain.connect(ctx.destination);

    void this.attachWorklets(ctx);
  }

  private async attachWorklets(ctx: AudioContext): Promise<void> {
    if (
      typeof AudioWorkletNode === 'undefined' ||
      typeof Blob === 'undefined' ||
      typeof URL === 'undefined' ||
      !ctx.audioWorklet ||
      !this.eqStageInput ||
      !this.eqStageOutput ||
      !this.eqWorkletGain ||
      !this.eqLinearFallbackGain ||
      !this.eqMinFallbackGain
    ) {
      return;
    }

    const blobUrls: string[] = [];
    const registerCode = async (code: string) => {
      const url = URL.createObjectURL(new Blob([code], { type: 'application/javascript' }));
      blobUrls.push(url);
      await ctx.audioWorklet.addModule(url);
    };

    try {
      await registerCode(buildLinearPhaseWorkletCode());
      await registerCode(buildFxWorkletCode());
      await registerCode(buildAnalyzerWorkletCode());
      await registerCode(buildReverbWorkletCode());
      await registerCode(buildDynamicsWorkletCode());
      await registerCode(buildBasicsSpatialWorkletCode());
      await registerCode(buildModulationWorkletCode());
      await registerCode(buildSaturationRestorationWorkletCode());
      await registerCode(buildLofiOtherWorkletCode());

      if (this.ctx !== ctx || !this.eqStageInput || !this.eqStageOutput) return;

      // 1. Mount 64-bit Dual-Mode EQ Worklet
      const eqNode = new AudioWorkletNode(ctx, 'acoustic-linear-phase-eq64', {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [2],
        channelCount: 2,
        channelCountMode: 'explicit',
      });
      this.eqStageInput.connect(eqNode);
      eqNode.connect(this.eqWorkletGain);
      this.eqWorkletGain.connect(this.eqStageOutput);

      eqNode.onprocessorerror = () => {
        if (this.ctx !== ctx) return;
        const t = ctx.currentTime;
        this.eqWorkletGain?.gain.setValueAtTime(0, t);
        this.eqWorkletNode = null;
        this.lastEqSig = '';
        if (this.lastDspParams) {
          this.applyEqStage(ctx, this.lastDspParams, true);
        } else {
          this.eqLinearFallbackGain?.gain.setValueAtTime(1, t);
          this.eqMinFallbackGain?.gain.setValueAtTime(0, t);
          this.eqMode = 'convolver_double64';
        }
      };

      const now = ctx.currentTime;
      if (now < 0.05) {
        this.eqWorkletGain.gain.setValueAtTime(1, now);
        this.eqLinearFallbackGain.gain.setValueAtTime(0, now);
        this.eqMinFallbackGain.gain.setValueAtTime(0, now);
      } else {
        this.eqWorkletGain.gain.setTargetAtTime(1, now, 0.005);
        this.eqLinearFallbackGain.gain.setTargetAtTime(0, now, 0.005);
        this.eqMinFallbackGain.gain.setTargetAtTime(0, now, 0.005);
      }

      this.eqWorkletNode = eqNode;
      this.eqMode = 'worklet_double64';
      this.lastEqSig = '';

      // 2. Notify all instantiated dynamic FX modules that all Worklets are registered
      this.fxWorkletsReady = true;
      this.fxInstances.forEach((inst) => {
        inst.onWorkletsReady?.(ctx);
      });

      if (this.lastDspParams) {
        this.applyParamsToNodes(ctx, this.lastDspParams, true);
      }
    } catch {
      this.eqMode = this.activeEqPhaseMode === 'minimum' ? 'biquad_fallback' : 'convolver_double64';
    } finally {
      for (const url of blobUrls) {
        URL.revokeObjectURL(url);
      }
    }
  }

  private disposeAllFxInstances(): void {
    this.fxInstances.forEach((inst) => {
      try {
        inst.dispose();
      } catch {
        // ignore
      }
    });
    this.fxInstances.clear();
    this.lastChainSig = '';
  }

  /**
   * Synchronizes per-moduleId DSP instances, evaluates Control `Section` bulk bypass,
   * pushes parameters to each instance, and rewires the serial chain only when topology changes.
   */
  private syncFxInstancesAndChain(
    ctx: AudioContext,
    modules: FxModuleState[],
    dspEnabled: boolean,
    immediate: boolean
  ): void {
    if (!this.eqStageOutput || !this.wetOutGain) return;

    const resolved = resolveEffectiveModuleStates(modules);
    const liveIds = new Set<string>();
    const activeInstances: FxInstanceRuntime[] = [];
    const activeIds: string[] = [];

    for (const item of resolved) {
      if (item.isSection) continue;
      liveIds.add(item.module.id);

      let inst = this.fxInstances.get(item.module.id);
      if (inst && inst.type !== item.module.type) {
        inst.dispose();
        this.fxInstances.delete(item.module.id);
        inst = undefined;
      }
      if (!inst) {
        inst = createFxInstance(ctx, item.module.id, item.module.type, this.fxWorkletsReady);
        const cachedIr = this.customIrBuffers.get(item.module.id);
        if (cachedIr && inst.loadCustomIr) {
          inst.loadCustomIr(cachedIr.buffer, cachedIr.name);
        }
        this.fxInstances.set(item.module.id, inst);
      }

      if (item.effectivelyEnabled) {
        activeInstances.push(inst);
        activeIds.push(inst.id);
      }
    }

    // Dispose instances whose moduleId was removed from the pipeline
    const removedIds: string[] = [];
    this.fxInstances.forEach((inst, id) => {
      if (!liveIds.has(id)) {
        inst.dispose();
        removedIds.push(id);
      }
    });
    for (const id of removedIds) {
      this.fxInstances.delete(id);
      this.customIrBuffers.delete(id);
    }

    // Rewire serial chain strictly when ordered active moduleId sequence changes
    const chainSig = activeIds.join('>');
    if (chainSig !== this.lastChainSig) {
      this.lastChainSig = chainSig;
      try {
        this.eqStageOutput.disconnect();
      } catch {
        // ignore
      }
      this.fxInstances.forEach((inst) => {
        try {
          inst.output.disconnect();
        } catch {
          // ignore
        }
      });

      let prevOut: AudioNode = this.eqStageOutput;
      for (const inst of activeInstances) {
        prevOut.connect(inst.input);
        prevOut = inst.output;
      }
      prevOut.connect(this.wetOutGain);
    }

    // Apply per-instance parameters (even bypassed worklets get enabled:false so GR resets cleanly)
    const now = ctx.currentTime;
    for (const item of resolved) {
      if (item.isSection) continue;
      const inst = this.fxInstances.get(item.module.id);
      if (!inst) continue;
      const isEffectivelyActive = dspEnabled && item.effectivelyEnabled;
      inst.applyParams(ctx, item.module, isEffectivelyActive, now, immediate);
    }
  }

  public getEqEngineMode(): EqEngineMode {
    return this.eqMode;
  }

  public updateDspState(params: DspParamsSnapshot): void {
    this.lastDspParams = params;
    if (!this.ctx || !this.wetOutGain || !this.dryBypassGain) return;
    if (this.ctx.state === 'suspended' && this.currentSource !== 'off') {
      void this.ctx.resume().catch(() => {});
    }
    this.applyParamsToNodes(this.ctx, params);
  }

  private setParam(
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

  private buildEqSignature(
    params: DspParamsSnapshot,
    sampleRate: number,
    phaseMode: EqPhaseMode,
    tapCount: EqFirTapCount
  ): string {
    const fmt = (bands: EqBand[]) =>
      bands
        .map(
          (b) =>
            `${normalizeEqFilterType(b.type)}:${b.enabled === false ? 0 : 1}:${b.freqHz.toFixed(1)}:${b.gainDb.toFixed(2)}:${b.q.toFixed(2)}`
        )
        .join(',');
    const preL = params.preGainDbL ?? params.preGainDb;
    const preR = params.preGainDbR ?? params.preGainDb;
    return `${sampleRate}|${phaseMode}|${tapCount}|${preL.toFixed(2)}|${preR.toFixed(2)}|${fmt(params.bandsL)}|${fmt(params.bandsR)}`;
  }

  private applyEqStage(
    ctx: AudioContext,
    params: DspParamsSnapshot,
    immediate: boolean
  ): void {
    const phaseMode: EqPhaseMode = 'linear';
    const tapCount = normalizeEqTapCount(params.eqTapCount, ctx.sampleRate);
    this.activeEqPhaseMode = phaseMode;
    this.activeEqTapCount = tapCount;

    const eqSig = this.buildEqSignature(params, ctx.sampleRate, phaseMode, tapCount);
    if (eqSig === this.lastEqSig) return;
    this.lastEqSig = eqSig;

    if (this.eqWorkletNode) {
      this.eqMode = 'worklet_double64';
      this.eqWorkletNode.port.postMessage({
        type: 'update_eq',
        phaseMode: 'linear',
        tapCount,
        preGainDb: params.preGainDb,
        preGainDbL: params.preGainDbL ?? params.preGainDb,
        preGainDbR: params.preGainDbR ?? params.preGainDb,
        immediate,
        bandsL: serializeEqBandsForWorklet(params.bandsL),
        bandsR: serializeEqBandsForWorklet(params.bandsR),
      });
      return;
    }

    // Fallback routes when Worklet is unavailable
    const now = ctx.currentTime;
    if ((phaseMode as EqPhaseMode) === 'minimum') {
      this.eqMode = 'biquad_fallback';
      if (this.eqMinPreGainL && this.eqMinPreGainR && this.eqMinMerger) {
        this.eqMinNodesL = this.rebuildMinimumPhaseFallbackChannel(
          ctx,
          this.eqMinPreGainL,
          this.eqMinNodesL,
          this.eqMinMerger,
          0,
          params.preGainDb,
          params.bandsL
        );
        this.eqMinNodesR = this.rebuildMinimumPhaseFallbackChannel(
          ctx,
          this.eqMinPreGainR,
          this.eqMinNodesR,
          this.eqMinMerger,
          1,
          params.preGainDb,
          params.bandsR
        );
      }
      if (this.eqLinearFallbackGain) {
        this.setParam(this.eqLinearFallbackGain.gain, 0, now, 0.008, immediate);
      }
      if (this.eqMinFallbackGain) {
        this.setParam(this.eqMinFallbackGain.gain, 1, now, 0.008, immediate);
      }
    } else {
      this.eqMode = 'convolver_double64';
      if (this.eqConvolverL && this.eqConvolverR) {
        this.eqConvolverL.buffer = this.buildLinearPhaseAudioBuffer(
          ctx,
          params.preGainDbL ?? params.preGainDb,
          params.bandsL,
          tapCount
        );
        this.eqConvolverR.buffer = this.buildLinearPhaseAudioBuffer(
          ctx,
          params.preGainDbR ?? params.preGainDb,
          params.bandsR,
          tapCount
        );
      }
      if (this.eqLinearFallbackGain) {
        this.setParam(this.eqLinearFallbackGain.gain, 1, now, 0.008, immediate);
      }
      if (this.eqMinFallbackGain) {
        this.setParam(this.eqMinFallbackGain.gain, 0, now, 0.008, immediate);
      }
    }
  }

  private applyParamsToNodes(
    ctx: AudioContext,
    params: DspParamsSnapshot,
    immediate = false
  ): void {
    if (!this.wetOutGain || !this.dryBypassGain) return;
    const now = ctx.currentTime;

    const eqOn = params.eqEnabled ?? params.dspEnabled;
    const fxOn = params.fxEnabled ?? params.dspEnabled;
    const anyOn = eqOn || fxOn;

    if (anyOn) {
      this.setParam(this.wetOutGain.gain, 1, now, 0.015, immediate);
      this.setParam(this.dryBypassGain.gain, 0, now, 0.015, immediate);
    } else {
      this.setParam(this.wetOutGain.gain, 0, now, 0.015, immediate);
      this.setParam(this.dryBypassGain.gain, 1, now, 0.015, immediate);
    }

    // Stage 0: Linear-Phase 64-bit FIR EQ (flat bypass when eqOn is false)
    const eqParams = eqOn
      ? params
      : { ...params, preGainDb: 0, preGainDbL: 0, preGainDbR: 0, bandsL: [], bandsR: [] };
    this.applyEqStage(ctx, eqParams, immediate);

    // Stage 1..N: moduleId-keyed dynamic FX chain (supports multi-instance & Section bulk bypass)
    this.syncFxInstancesAndChain(ctx, params.modules, fxOn, immediate);
  }

  public stopSource(): void {
    this.sourceSeq++;
    this.filePlayToken++;
    if (this.chordTimer !== null) {
      window.clearInterval(this.chordTimer);
      this.chordTimer = null;
    }
    for (const osc of this.chordOscs) {
      try {
        osc.stop();
        osc.disconnect();
      } catch {
        // ignore
      }
    }
    this.chordOscs = [];

    if (this.sourceNode) {
      try {
        if ('onended' in this.sourceNode) {
          (this.sourceNode as AudioBufferSourceNode).onended = null;
        }
        if (
          'stop' in this.sourceNode &&
          typeof (this.sourceNode as AudioBufferSourceNode).stop === 'function'
        ) {
          (this.sourceNode as AudioBufferSourceNode).stop();
        }
        this.sourceNode.disconnect();
      } catch {
        // ignore
      }
      this.sourceNode = null;
    }

    if (this.mediaAudioEl) {
      this.mediaAudioEl.onended = null;
      this.mediaAudioEl.pause();
    }
    this.decodedFileBuffer = null;
    this.fileNativeSampleRate = null;
    this.fileIsPlaying = false;
    this.fileIsPaused = false;
    this.fileOffsetSec = 0;
    this.currentSource = 'off';
    this.currentFileName = null;
  }

  public startSineWave(freqHz = 1000): void {
    const ctx = this.ensureContext();
    void ctx.resume().catch(() => {});
    this.stopSource();
    if (!this.masterSplitGain) return;

    const gain = ctx.createGain();
    gain.gain.value = 0.25;
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.value = clamp(freqHz, 20, ctx.sampleRate * 0.45);
    osc.connect(gain);
    gain.connect(this.masterSplitGain);
    osc.start();

    this.chordOscs = [osc];
    this.sourceNode = gain;
    this.currentSource = 'sine_wave';
    this.currentFileName = `${Math.round(osc.frequency.value)}Hz Sine`;
    if (this.lastDspParams) this.applyParamsToNodes(ctx, this.lastDspParams, true);
  }

  public startPinkNoise(): void {
    const ctx = this.ensureContext();
    void ctx.resume().catch(() => {});
    this.stopSource();
    if (!this.masterSplitGain) return;

    const length = ctx.sampleRate * 4;
    const buffer = ctx.createBuffer(2, length, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const data = buffer.getChannelData(ch);
      let b0 = 0,
        b1 = 0,
        b2 = 0,
        b3 = 0,
        b4 = 0,
        b5 = 0,
        b6 = 0;
      for (let i = 0; i < length; i++) {
        const white = Math.random() * 2 - 1;
        b0 = 0.99886 * b0 + white * 0.0555179;
        b1 = 0.99332 * b1 + white * 0.0750759;
        b2 = 0.969 * b2 + white * 0.153852;
        b3 = 0.8665 * b3 + white * 0.3104856;
        b4 = 0.55 * b4 + white * 0.5329522;
        b5 = -0.7616 * b5 - white * 0.016898;
        data[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.085;
        b6 = white * 0.115926;
      }
    }

    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.loop = true;
    src.connect(this.masterSplitGain);
    src.start();
    this.sourceNode = src;
    this.currentSource = 'pink_noise';
    this.currentFileName = 'Pink Noise';
    if (this.lastDspParams) this.applyParamsToNodes(ctx, this.lastDspParams, true);
  }

  public startWarmChord(): void {
    const ctx = this.ensureContext();
    void ctx.resume().catch(() => {});
    this.stopSource();
    if (!this.masterSplitGain) return;

    const chordGain = ctx.createGain();
    chordGain.gain.value = 0.16;
    chordGain.connect(this.masterSplitGain);

    const freqs = [110, 164.81, 220, 277.18, 329.63, 440, 659.25];
    this.chordOscs = freqs.map((f, idx) => {
      const osc = ctx.createOscillator();
      osc.type = idx % 2 === 0 ? 'sawtooth' : 'triangle';
      osc.frequency.value = f;
      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = 2600;
      const g = ctx.createGain();
      g.gain.value = 0.18 / Math.sqrt(idx + 1);
      osc.connect(filter);
      filter.connect(g);
      g.connect(chordGain);
      osc.start();
      return osc;
    });

    let step = 0;
    const progressions = [
      [110, 164.81, 220, 277.18, 329.63, 440, 659.25],
      [98, 146.83, 196, 246.94, 293.66, 392, 587.33],
      [130.81, 196, 261.63, 329.63, 392, 523.25, 783.99],
      [123.47, 185, 246.94, 311.13, 369.99, 493.88, 739.99],
    ];
    this.chordTimer = window.setInterval(() => {
      if (!this.ctx) return;
      step = (step + 1) % progressions.length;
      const next = progressions[step];
      this.chordOscs.forEach((osc, i) => {
        osc.frequency.setTargetAtTime(next[i], this.ctx!.currentTime, 0.08);
      });
    }, 1800);

    this.sourceNode = chordGain;
    this.currentSource = 'warm_chord';
    this.currentFileName = 'Synth Chord';
    if (this.lastDspParams) this.applyParamsToNodes(ctx, this.lastDspParams, true);
  }

  private detachCurrentBufferSourceOnly(): void {
    this.filePlayToken++;
    if (this.sourceNode) {
      try {
        if ('onended' in this.sourceNode) {
          (this.sourceNode as AudioBufferSourceNode).onended = null;
        }
        if (
          'stop' in this.sourceNode &&
          typeof (this.sourceNode as AudioBufferSourceNode).stop === 'function'
        ) {
          (this.sourceNode as AudioBufferSourceNode).stop();
        }
        this.sourceNode.disconnect();
      } catch {
        // ignore
      }
      this.sourceNode = null;
    }
  }

  private startDecodedBufferFromOffset(ctx: AudioContext, offsetSec: number): void {
    if (!this.decodedFileBuffer || !this.masterSplitGain) return;
    this.detachCurrentBufferSourceOnly();
    const duration = Math.max(0, this.decodedFileBuffer.duration);
    const clampedOffset = duration > 0 ? clamp(offsetSec, 0, Math.max(0, duration - 0.005)) : 0;
    const token = ++this.filePlayToken;

    const src = ctx.createBufferSource();
    src.buffer = this.decodedFileBuffer;
    src.loop = this.fileLoop;
    src.connect(this.masterSplitGain);
    src.onended = () => {
      if (token !== this.filePlayToken || this.fileLoop) return;
      this.fileIsPlaying = false;
      this.fileIsPaused = false;
      this.fileOffsetSec = duration;
      if (this.sourceNode === src) {
        this.sourceNode = null;
      }
      this.fileEndedCallback?.();
    };
    src.start(0, clampedOffset);

    this.sourceNode = src;
    this.fileOffsetSec = clampedOffset;
    this.filePlayStartCtxTime = ctx.currentTime;
    this.fileIsPlaying = true;
    this.fileIsPaused = false;
  }

  public setOnTrackEnded(cb: (() => void) | null): void {
    this.fileEndedCallback = cb;
  }

  public setAudioFileLoop(loop: boolean): void {
    this.fileLoop = loop;
    if (this.sourceNode && 'loop' in this.sourceNode) {
      (this.sourceNode as AudioBufferSourceNode).loop = loop;
    }
    if (this.mediaAudioEl) {
      this.mediaAudioEl.loop = loop;
    }
  }

  public async loadAudioFile(
    file: File,
    options?: { loop?: boolean; autoPlay?: boolean }
  ): Promise<{
    ok: boolean;
    durationSec: number;
    sampleRate: number;
    nativeSampleRate: number | null;
    channels: number;
  }> {
    const ctx = this.ensureContext();
    void ctx.resume().catch(() => {});
    this.stopSource();
    if (!this.masterSplitGain) {
      return { ok: false, durationSec: 0, sampleRate: ctx.sampleRate, nativeSampleRate: null, channels: 2 };
    }

    if (typeof options?.loop === 'boolean') {
      this.fileLoop = options.loop;
    }
    const autoPlay = options?.autoPlay !== false;

    const seq = ++this.sourceSeq;
    this.currentSource = 'custom_file';
    this.currentFileName = file.name;

    try {
      const arrayBuf = await file.arrayBuffer();
      if (seq !== this.sourceSeq || this.ctx !== ctx) {
        return { ok: false, durationSec: 0, sampleRate: ctx.sampleRate, nativeSampleRate: null, channels: 2 };
      }
      const nativeSr: number | null = null;
      const decoded = await ctx.decodeAudioData(arrayBuf.slice(0));
      if (seq !== this.sourceSeq || this.ctx !== ctx || !this.masterSplitGain) {
        return { ok: false, durationSec: 0, sampleRate: ctx.sampleRate, nativeSampleRate: nativeSr, channels: 2 };
      }

      this.decodedFileBuffer = decoded;
      this.fileNativeSampleRate = nativeSr;
      this.fileOffsetSec = 0;

      if (autoPlay) {
        await this.resumeContextWithTimeout(ctx, 400);
        this.startDecodedBufferFromOffset(ctx, 0);
      } else {
        this.fileIsPlaying = false;
        this.fileIsPaused = true;
      }

      if (this.lastDspParams) this.applyParamsToNodes(ctx, this.lastDspParams, true);
      return {
        ok: true,
        durationSec: decoded.duration,
        sampleRate: decoded.sampleRate,
        nativeSampleRate: nativeSr,
        channels: decoded.numberOfChannels,
      };
    } catch {
      if (seq !== this.sourceSeq || this.ctx !== ctx || !this.masterSplitGain) {
        return { ok: false, durationSec: 0, sampleRate: ctx.sampleRate, nativeSampleRate: null, channels: 2 };
      }
    }

    try {
      if (this.objectUrl) {
        URL.revokeObjectURL(this.objectUrl);
      }
      this.objectUrl = URL.createObjectURL(file);
      if (!this.mediaAudioEl) {
        this.mediaAudioEl = new Audio();
        this.mediaAudioEl.crossOrigin = 'anonymous';
        this.mediaSourceNode = ctx.createMediaElementSource(this.mediaAudioEl);
      }
      this.mediaAudioEl.loop = this.fileLoop;
      this.mediaAudioEl.src = this.objectUrl;
      this.mediaAudioEl.currentTime = 0;
      const token = ++this.filePlayToken;
      this.mediaAudioEl.onended = () => {
        if (token !== this.filePlayToken || this.fileLoop) return;
        this.fileIsPlaying = false;
        this.fileIsPaused = false;
        this.fileEndedCallback?.();
      };
      if (this.mediaSourceNode) {
        this.mediaSourceNode.connect(this.masterSplitGain);
      }
      if (autoPlay) {
        await this.mediaAudioEl.play();
        this.fileIsPlaying = true;
        this.fileIsPaused = false;
      } else {
        this.fileIsPlaying = false;
        this.fileIsPaused = true;
      }
      if (this.lastDspParams) this.applyParamsToNodes(ctx, this.lastDspParams, true);
      return {
        ok: true,
        durationSec: Number.isFinite(this.mediaAudioEl.duration) ? this.mediaAudioEl.duration : 0,
        sampleRate: ctx.sampleRate,
        nativeSampleRate: null,
        channels: 2,
      };
    } catch {
      this.stopSource();
      return { ok: false, durationSec: 0, sampleRate: ctx.sampleRate, nativeSampleRate: null, channels: 2 };
    }
  }

  public pauseAudioFile(): void {
    if (this.currentSource !== 'custom_file' || !this.fileIsPlaying) return;
    if (this.decodedFileBuffer && this.ctx) {
      const dur = this.decodedFileBuffer.duration;
      const elapsed = Math.max(0, this.ctx.currentTime - this.filePlayStartCtxTime);
      let pos = this.fileOffsetSec + elapsed;
      if (this.fileLoop && dur > 0) pos = pos % dur;
      else pos = clamp(pos, 0, dur);
      this.detachCurrentBufferSourceOnly();
      this.fileOffsetSec = pos;
      this.fileIsPlaying = false;
      this.fileIsPaused = true;
      return;
    }
    if (this.mediaAudioEl) {
      this.mediaAudioEl.pause();
      this.fileIsPlaying = false;
      this.fileIsPaused = true;
    }
  }

  public resumeAudioFile(): void {
    if (this.currentSource !== 'custom_file') return;
    const ctx = this.ensureContext();
    void ctx.resume().catch(() => {});
    if (this.decodedFileBuffer) {
      const dur = this.decodedFileBuffer.duration;
      const startAt = this.fileOffsetSec >= dur - 0.02 ? 0 : this.fileOffsetSec;
      this.startDecodedBufferFromOffset(ctx, startAt);
      return;
    }
    if (this.mediaAudioEl) {
      if (
        Number.isFinite(this.mediaAudioEl.duration) &&
        this.mediaAudioEl.currentTime >= this.mediaAudioEl.duration - 0.02
      ) {
        this.mediaAudioEl.currentTime = 0;
      }
      void this.mediaAudioEl.play().catch(() => {});
      this.fileIsPlaying = true;
      this.fileIsPaused = false;
    }
  }

  public toggleAudioFilePlayback(): boolean {
    if (this.currentSource !== 'custom_file') return false;
    if (this.fileIsPlaying) {
      this.pauseAudioFile();
      return false;
    }
    this.resumeAudioFile();
    return true;
  }

  public seekAudioFile(positionSec: number): void {
    if (this.currentSource !== 'custom_file') return;
    if (this.decodedFileBuffer) {
      const dur = this.decodedFileBuffer.duration;
      const clamped = clamp(positionSec, 0, Math.max(0, dur));
      if (this.fileIsPlaying && this.ctx) {
        this.startDecodedBufferFromOffset(this.ctx, clamped);
      } else {
        this.fileOffsetSec = clamped;
      }
      return;
    }
    if (this.mediaAudioEl) {
      const dur = Number.isFinite(this.mediaAudioEl.duration) ? this.mediaAudioEl.duration : 0;
      this.mediaAudioEl.currentTime = clamp(positionSec, 0, Math.max(0, dur));
    }
  }

  public getPlaybackSnapshot(): AudioFilePlaybackSnapshot {
    if (this.currentSource !== 'custom_file') {
      return {
        hasFile: false,
        fileName: null,
        isPlaying: false,
        isPaused: false,
        currentTimeSec: 0,
        durationSec: 0,
        loop: this.fileLoop,
        sampleRate: null,
        nativeSampleRate: null,
        channels: 2,
      };
    }

    if (this.decodedFileBuffer) {
      const dur = this.decodedFileBuffer.duration;
      let pos = this.fileOffsetSec;
      if (this.fileIsPlaying && this.ctx) {
        const elapsed = Math.max(0, this.ctx.currentTime - this.filePlayStartCtxTime);
        pos = this.fileOffsetSec + elapsed;
        if (this.fileLoop && dur > 0) pos = pos % dur;
        else pos = clamp(pos, 0, dur);
      }
      return {
        hasFile: true,
        fileName: this.currentFileName,
        isPlaying: this.fileIsPlaying,
        isPaused: this.fileIsPaused,
        currentTimeSec: pos,
        durationSec: dur,
        loop: this.fileLoop,
        sampleRate: this.decodedFileBuffer.sampleRate,
        nativeSampleRate: this.fileNativeSampleRate,
        channels: this.decodedFileBuffer.numberOfChannels,
      };
    }

    if (this.mediaAudioEl) {
      const dur = Number.isFinite(this.mediaAudioEl.duration) ? this.mediaAudioEl.duration : 0;
      return {
        hasFile: true,
        fileName: this.currentFileName,
        isPlaying: !this.mediaAudioEl.paused,
        isPaused: this.mediaAudioEl.paused,
        currentTimeSec: this.mediaAudioEl.currentTime || 0,
        durationSec: dur,
        loop: this.fileLoop,
        sampleRate: this.ctx?.sampleRate ?? null,
        nativeSampleRate: this.fileNativeSampleRate,
        channels: 2,
      };
    }

    return {
      hasFile: false,
      fileName: this.currentFileName,
      isPlaying: false,
      isPaused: false,
      currentTimeSec: 0,
      durationSec: 0,
      loop: this.fileLoop,
      sampleRate: null,
      nativeSampleRate: null,
      channels: 2,
    };
  }

  public getCustomIrBuffersSnapshot(): Map<string, { buffer: AudioBuffer; name: string }> {
    return new Map(this.customIrBuffers);
  }

  public restartEngine(): void {
    const prevSource = this.currentSource;
    this.stopSource();
    this.disposeAllFxInstances();
    this.fxWorkletsReady = false;
    this.lastEqSig = '';
    this.lastChainSig = '';

    this.beforeSpectrumAnalyser = null;
    this.eqWorkletNode = null;
    this.eqMinNodesL = [];
    this.eqMinNodesR = [];
    this.eqMode = 'convolver_double64';

    if (this.ctx) {
      void this.ctx.close().catch(() => {});
      this.ctx = null;
      this.mediaAudioEl = null;
      this.mediaSourceNode = null;
    }

    if (prevSource === 'sine_wave') {
      this.startSineWave();
    } else if (prevSource === 'pink_noise') {
      this.startPinkNoise();
    } else if (prevSource === 'warm_chord') {
      this.startWarmChord();
    }
  }

  public getSource(): { type: MonitorSourceType; fileName: string | null } {
    return { type: this.currentSource, fileName: this.currentFileName };
  }

  /**
   * Returns instantaneous Gain Reduction (dB) for a specific moduleId (preferred)
   * or max across instances of a given module type for backward compatibility.
   */
  public getModuleGainReductionDb(moduleIdOrType: string): number {
    if (this.currentSource === 'off') return 0;
    const direct = this.fxInstances.get(moduleIdOrType);
    if (direct) {
      return direct.getGrDb ? clamp(direct.getGrDb(), 0, 24) : 0;
    }
    let maxGr = 0;
    this.fxInstances.forEach((inst) => {
      if (inst.type === moduleIdOrType && inst.getGrDb) {
        maxGr = Math.max(maxGr, inst.getGrDb());
      }
    });
    return clamp(maxGr, 0, 24);
  }

  public getGainReductionDb(): number {
    if (this.currentSource === 'off') return 0;
    let maxGr = 0;
    this.fxInstances.forEach((inst) => {
      if (inst.getGrDb) {
        maxGr = Math.max(maxGr, inst.getGrDb());
      }
    });
    return clamp(maxGr, 0, 24);
  }

  /**
   * Computes real-time ITU-R BS.1770-4 / EBU R128 Momentary, Short-Term, Integrated LUFS,
   * LRA, and 4x True Peak (dBTP) for a specific moduleId.
   */
  public getLufsMetrics(moduleId?: string): LufsMetricsSnapshot {
    const empty: LufsMetricsSnapshot = {
      momentaryLufs: -70,
      shortTermLufs: -70,
      integratedLufs: -70,
      lraLu: 0,
      truePeakDb: -70,
      maxTruePeakDb: -70,
      peakDb: -70,
      targetLufs: -14.0,
    };
    if (this.currentSource === 'off') return empty;
    if (moduleId) {
      const inst = this.fxInstances.get(moduleId);
      if (inst?.getLufsMetrics) return inst.getLufsMetrics();
      return empty;
    }
    for (const inst of this.fxInstances.values()) {
      if (inst.type === 'LUFS Loudness Meter' && inst.getLufsMetrics) {
        return inst.getLufsMetrics();
      }
    }
    return empty;
  }

  public resetLufsMeter(moduleId: string): void {
    const inst = this.fxInstances.get(moduleId);
    inst?.resetLufs?.();
  }

  /**
   * Returns 5-band instantaneous Gain Reduction (dB) array for a Multiband Comp moduleId.
   */
  public getMultibandGr(moduleId: string): number[] {
    if (this.currentSource === 'off') return [0, 0, 0, 0, 0];
    const inst = this.fxInstances.get(moduleId);
    if (inst?.getMultibandGr) return inst.getMultibandGr();
    return [0, 0, 0, 0, 0];
  }

  /**
   * Returns signed gain adjustment (dB, positive = boost, negative = cut) for an Auto Leveler moduleId.
   */
  public getLevelerDeltaDb(moduleId: string): number {
    if (this.currentSource === 'off') return 0;
    const inst = this.fxInstances.get(moduleId);
    if (inst?.getLevelerDeltaDb) return inst.getLevelerDeltaDb();
    return 0;
  }

  /**
   * Computes real-time L/R stereo phase correlation [-1.0 .. +1.0] for a specific moduleId.
   */
  public getPhaseCorrelation(moduleId?: string): number {
    if (this.currentSource === 'off') return 1.0;
    if (moduleId) {
      const inst = this.fxInstances.get(moduleId);
      if (inst?.getPhaseCorrelation) return inst.getPhaseCorrelation();
      return 1.0;
    }
    for (const inst of this.fxInstances.values()) {
      if (inst.type === 'Phase Correlation' && inst.getPhaseCorrelation) {
        return inst.getPhaseCorrelation();
      }
    }
    return 1.0;
  }

  /**
   * Populates stereo L/R time-domain samples for Stereo Meter (Goniometer) and Oscilloscope modules.
   */
  public getStereoScopeData(
    moduleId: string,
    outL: Float32Array<ArrayBuffer>,
    outR: Float32Array<ArrayBuffer>
  ): boolean {
    if (this.currentSource === 'off') {
      const native = getNativeAnalyzerSnapshot();
      if (!native || native.l.length === 0 || native.r.length === 0) return false;
      const srcLen = Math.min(native.l.length, native.r.length);
      const dstLen = Math.min(outL.length, outR.length);
      for (let i = 0; i < dstLen; i++) {
        const idx = Math.min(srcLen - 1, Math.floor((i / Math.max(1, dstLen - 1)) * (srcLen - 1)));
        outL[i] = native.l[idx];
        outR[i] = native.r[idx];
      }
      return true;
    }
    const inst = this.fxInstances.get(moduleId);
    if (!inst?.getStereoScopeData) return false;
    return inst.getStereoScopeData(outL, outR);
  }

  /**
   * Populates Before-DSP and After-module floating-point FFT magnitudes (dBFS) for Spectrum Analyzer.
   * Both buffers should have length 2048 (matching fftSize = 4096).
   */
  public getModuleSpectrumComparison(
    moduleId: string,
    outBeforeDb: Float32Array<ArrayBuffer>,
    outAfterDb: Float32Array<ArrayBuffer>,
    smoothing?: number
  ): boolean {
    if (this.currentSource === 'off') {
      const native = getNativeAnalyzerSnapshot();
      if (!native || !Array.isArray(native.pre) || !Array.isArray(native.post) || native.post.length < 2) {
        return false;
      }
      const sr = native.sr || 48000;
      const maxFreq = Math.min(20000, sr * 0.45);
      const minLog = Math.log(20);
      const maxLog = Math.log(maxFreq);
      const logSpan = maxLog - minLog;
      const nBins = outAfterDb.length;
      const nyquist = sr * 0.5;
      const bands = native.post.length;
      for (let k = 0; k < nBins; k++) {
        const freq = Math.max(20, Math.min(maxFreq, (k / Math.max(1, nBins - 1)) * nyquist));
        const pos = ((Math.log(freq) - minLog) / logSpan) * (bands - 1);
        const i0 = Math.max(0, Math.min(bands - 1, Math.floor(pos)));
        const i1 = Math.min(bands - 1, i0 + 1);
        const frac = pos - i0;
        outBeforeDb[k] = (native.pre[i0] ?? -100) * (1 - frac) + (native.pre[i1] ?? -100) * frac;
        outAfterDb[k] = (native.post[i0] ?? -100) * (1 - frac) + (native.post[i1] ?? -100) * frac;
      }
      return true;
    }
    if (!this.beforeSpectrumAnalyser) return false;
    const inst = this.fxInstances.get(moduleId);
    if (!inst?.getSpectrumAfterData) return false;
    if (typeof smoothing === 'number' && Number.isFinite(smoothing)) {
      this.beforeSpectrumAnalyser.smoothingTimeConstant = clamp(smoothing, 0, 0.95);
    }
    this.beforeSpectrumAnalyser.getFloatFrequencyData(outBeforeDb);
    return inst.getSpectrumAfterData(outAfterDb);
  }

  /**
   * Loads a custom .wav / audio file as the Impulse Response for a specific IR Reverb moduleId.
   */
  public async loadIrFileForModule(
    moduleId: string,
    file: File,
    ctc = false
  ): Promise<{ ok: boolean; info?: IrInfoSnapshot; error?: string }> {
    try {
      const ctx = this.ensureContext();
      const arrayBuf = await file.arrayBuffer();
      const decoded = await ctx.decodeAudioData(arrayBuf.slice(0));
      this.customIrBuffers.set(moduleId, { buffer: decoded, name: file.name });
      const ch0 = decoded.getChannelData(0);
      const ch1 = decoded.numberOfChannels > 1 ? decoded.getChannelData(1) : ch0;
      if (ctc) {
        if (decoded.numberOfChannels !== 4 || decoded.length > 4096)
          return {ok:false,error:'CTC IR: 4ch LL/LR/RL/RR、最大4096サンプル'};
        if (!tryHostLoadCtcMatrixPcm(moduleId, decoded.sampleRate, ch0, ch1, decoded.getChannelData(2), decoded.getChannelData(3)))
          return {ok:false,error:'CTC IR 読込失敗'};
      } else if (getHostBridge()?.loadIrPcm) {
        const empty = new Float32Array(0);
        const extra = decoded.numberOfChannels >= 4;
        if (!tryHostLoadIrPcm(moduleId + ':extra', decoded.sampleRate, extra ? decoded.getChannelData(2) : empty, extra ? decoded.getChannelData(3) : empty)
            || !tryHostLoadIrPcm(moduleId, decoded.sampleRate, ch0, ch1))
          return {ok:false,error:'IR 読込失敗'};
      }

      const inst = this.fxInstances.get(moduleId);
      if (inst?.loadCustomIr) {
        inst.loadCustomIr(decoded, file.name);
        const info = inst.getIrInfo?.();
        return { ok: true, info };
      }

      return {
        ok: true,
        info: {
          name: file.name,
          isCustom: true,
          sampleRate: decoded.sampleRate,
          channels: decoded.numberOfChannels,
          durationSec: decoded.duration,
          envelope: new Array(64).fill(0.2),
        },
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to decode IR audio file';
      return { ok: false, error: msg };
    }
  }

  public getIrInfoForModule(moduleId: string): IrInfoSnapshot | null {
    const inst = this.fxInstances.get(moduleId);
    return inst?.getIrInfo ? inst.getIrInfo() : null;
  }

  public getIoLevelsDb(): { inputDb: number; outputDb: number } {
    if (this.currentSource === 'off' || !this.inputAnalyser || !this.analyser) {
      return { inputDb: -60, outputDb: -60 };
    }
    const calcDb = (node: AnalyserNode): number => {
      node.getFloatTimeDomainData(this.levelScratch);
      let sum = 0;
      for (let i = 0; i < this.levelScratch.length; i++) {
        const s = this.levelScratch[i];
        sum += s * s;
      }
      const rms = Math.sqrt(sum / this.levelScratch.length);
      if (rms <= 0.0001) return -60;
      return clamp(20 * Math.log10(rms), -60, 0);
    };
    return {
      inputDb: calcDb(this.inputAnalyser),
      outputDb: calcDb(this.analyser),
    };
  }

  public getSpectrumData(outArray: Uint8Array<ArrayBuffer>): boolean {
    if (!this.analyser || this.currentSource === 'off') return false;
    this.analyser.getByteFrequencyData(outArray);
    return true;
  }

  public getSampleRate(): number {
    const nativeSr = getNativeAnalyzerSnapshot()?.sr;
    if (nativeSr && nativeSr > 0) return nativeSr;
    return this.ctx?.sampleRate ?? this.probedSampleRate ?? (this.preferredSampleRate || 48000);
  }

  public probeEnvironmentSampleRate(): number {
    if (this.ctx) {
      this.probedSampleRate = this.ctx.sampleRate;
      return this.ctx.sampleRate;
    }
    if (this.probedSampleRate !== null) {
      return this.probedSampleRate;
    }
    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (AudioCtx) {
        const tempCtx = new AudioCtx();
        this.probedSampleRate = tempCtx.sampleRate;
        void tempCtx.close().catch(() => {});
        return this.probedSampleRate;
      }
    } catch {
      // ignore
    }
    return 48000;
  }
}

export const dspEngine = new WebAudioDspEngine();
