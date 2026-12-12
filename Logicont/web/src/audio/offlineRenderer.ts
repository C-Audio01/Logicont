import type { EqBand, EqFirTapCount } from '../types/dsp';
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
import { createFxInstance, type FxInstanceRuntime } from './fxInstanceFactory';
import type { DspParamsSnapshot } from './dspEngine';
import { detectAudioFileSampleRate, encodeFlac, encodeWav } from './audioEncoders';

export type OfflineExportFormat = 'wav16' | 'wav24' | 'wav32f' | 'flac16' | 'flac24';
export type OfflineSampleRateOption = 'source' | 44100 | 48000 | 88200 | 96000;

export interface OfflineExportOptions {
  format: OfflineExportFormat;
  sampleRate: OfflineSampleRateOption;
  tailSeconds: number;
}

export interface OfflineExportProgress {
  stage: 'decoding' | 'rendering' | 'encoding' | 'done';
  percent: number;
  message: string;
}

export interface OfflineExportResult {
  data: Uint8Array;
  filename: string;
  mimeType: string;
  sampleRate: number;
  sourceSampleRate: number | null;
  channels: number;
  durationSec: number;
  byteLength: number;
  elapsedMs: number;
  eqEngineUsed: 'worklet_double64' | 'convolver_double64' | 'biquad_fallback';
  activeFxCount: number;
}

function mapToWebAudioBiquadType(
  type: ReturnType<typeof normalizeEqFilterType>
): BiquadFilterType {
  switch (type) {
    case 'LS': return 'lowshelf';
    case 'HS': return 'highshelf';
    case 'LP': return 'lowpass';
    case 'HP': return 'highpass';
    case 'BP': return 'bandpass';
    case 'NO': return 'notch';
    case 'AP': return 'allpass';
    case 'PK':
    default: return 'peaking';
  }
}

function buildOfflineFirBuffer(
  ctx: BaseAudioContext,
  preGainDb: number,
  bands: EqBand[],
  tapCount: EqFirTapCount
): AudioBuffer {
  const { ir } = designLinearPhaseFir64(preGainDb, bands, ctx.sampleRate, tapCount);
  const buf = ctx.createBuffer(1, ir.length, ctx.sampleRate);
  const ch = buf.getChannelData(0);
  for (let i = 0; i < ir.length; i++) ch[i] = ir[i];
  return buf;
}

function buildOfflineMinPhaseChannel(
  ctx: BaseAudioContext,
  inputNode: AudioNode,
  merger: ChannelMergerNode,
  outIdx: 0 | 1,
  preGainDb: number,
  bands: EqBand[]
): void {
  const preGain = ctx.createGain();
  preGain.gain.setValueAtTime(Math.pow(10, preGainDb / 20), 0);
  inputNode.connect(preGain, outIdx);

  const nyquist = ctx.sampleRate * 0.49;
  let prev: AudioNode = preGain;
  for (const b of bands) {
    if (b.enabled === false) continue;
    const type = normalizeEqFilterType(b.type);
    if (filterTypeUsesGain(type) && Math.abs(b.gainDb) < 1e-4) continue;
    const f = ctx.createBiquadFilter();
    f.type = mapToWebAudioBiquadType(type);
    f.frequency.setValueAtTime(clamp(b.freqHz, 10, nyquist), 0);
    f.Q.setValueAtTime(clamp(b.q, 0.1, 20), 0);
    if (filterTypeUsesGain(type)) {
      f.gain.setValueAtTime(clamp(b.gainDb, -24, 24), 0);
    }
    prev.connect(f);
    prev = f;
  }
  prev.connect(merger, 0, outIdx);
}

function copyAudioBufferToContext(
  targetCtx: BaseAudioContext,
  sourceBuf: AudioBuffer
): AudioBuffer {
  if (sourceBuf.sampleRate === targetCtx.sampleRate) {
    const out = targetCtx.createBuffer(
      sourceBuf.numberOfChannels,
      sourceBuf.length,
      targetCtx.sampleRate
    );
    for (let ch = 0; ch < sourceBuf.numberOfChannels; ch++) {
      out.getChannelData(ch).set(sourceBuf.getChannelData(ch));
    }
    return out;
  }
  // Linear resampling if custom IR buffer sample rate differs from target offline export rate
  const ratio = targetCtx.sampleRate / sourceBuf.sampleRate;
  const newLen = Math.max(1, Math.round(sourceBuf.length * ratio));
  const out = targetCtx.createBuffer(sourceBuf.numberOfChannels, newLen, targetCtx.sampleRate);
  for (let ch = 0; ch < sourceBuf.numberOfChannels; ch++) {
    const src = sourceBuf.getChannelData(ch);
    const dst = out.getChannelData(ch);
    for (let i = 0; i < newLen; i++) {
      const pos = i / ratio;
      const i0 = Math.floor(pos);
      const i1 = Math.min(src.length - 1, i0 + 1);
      const frac = pos - i0;
      dst[i] = src[i0] * (1 - frac) + src[i1] * frac;
    }
  }
  return out;
}

function formatExportFilename(
  originalName: string,
  sampleRate: number,
  format: OfflineExportFormat
): { filename: string; mimeType: string } {
  const base = originalName.replace(/\.[^/.]+$/, '').trim() || 'audio';
  const srTag =
    sampleRate % 1000 === 0
      ? `${sampleRate / 1000}k`
      : `${Number((sampleRate / 1000).toFixed(1))}k`;

  switch (format) {
    case 'wav16':
      return { filename: `${base}_dsp_${srTag}_16bit.wav`, mimeType: 'audio/wav' };
    case 'wav24':
      return { filename: `${base}_dsp_${srTag}_24bit.wav`, mimeType: 'audio/wav' };
    case 'wav32f':
      return { filename: `${base}_dsp_${srTag}_32f.wav`, mimeType: 'audio/wav' };
    case 'flac16':
      return { filename: `${base}_dsp_${srTag}_16bit.flac`, mimeType: 'audio/flac' };
    case 'flac24':
      return { filename: `${base}_dsp_${srTag}_24bit.flac`, mimeType: 'audio/flac' };
  }
}

async function registerAllWorkletsOnOfflineContext(ctx: OfflineAudioContext): Promise<boolean> {
  if (
    typeof AudioWorkletNode === 'undefined' ||
    typeof Blob === 'undefined' ||
    typeof URL === 'undefined' ||
    !ctx.audioWorklet
  ) {
    return false;
  }

  const urls: string[] = [];
  const register = async (code: string) => {
    const url = URL.createObjectURL(new Blob([code], { type: 'application/javascript' }));
    urls.push(url);
    await ctx.audioWorklet.addModule(url);
  };

  try {
    await register(buildLinearPhaseWorkletCode());
    await register(buildFxWorkletCode());
    await register(buildAnalyzerWorkletCode());
    await register(buildReverbWorkletCode());
    await register(buildDynamicsWorkletCode());
    await register(buildBasicsSpatialWorkletCode());
    await register(buildModulationWorkletCode());
    await register(buildSaturationRestorationWorkletCode());
    await register(buildLofiOtherWorkletCode());
    return true;
  } catch {
    return false;
  } finally {
    for (const url of urls) URL.revokeObjectURL(url);
  }
}

/**
 * Renders a local audio file faster-than-realtime through the exact active DSP pipeline
 * (Dual-Mode 64-bit EQ, Control Sections, all moduleId-instantiated FX & custom IRs)
 * and encodes the result as WAV (16/24/32f) or lossless FLAC (16/24-bit).
 */
export async function renderAudioFileOffline(
  file: File,
  dspParams: DspParamsSnapshot,
  options: OfflineExportOptions,
  customIrBuffers: Map<string, { buffer: AudioBuffer; name: string }>,
  onProgress?: (p: OfflineExportProgress) => void
): Promise<OfflineExportResult> {
  const tStart = performance.now();
  onProgress?.({ stage: 'decoding', percent: 4, message: `デコード中: ${file.name}` });

  const arrayBuf = await file.arrayBuffer();
  const sourceSampleRate = detectAudioFileSampleRate(arrayBuf);
  const targetSampleRate = clamp(
    options.sampleRate === 'source' ? (sourceSampleRate ?? 48000) : options.sampleRate,
    8000,
    192000
  );

  // Decode directly at targetSampleRate so native file sample rate is preserved cleanly
  const decodeCtx = new OfflineAudioContext(2, 1, targetSampleRate);
  const decoded = await decodeCtx.decodeAudioData(arrayBuf.slice(0));

  onProgress?.({
    stage: 'rendering',
    percent: 15,
    message: `オフラインDSP構築中 (${(targetSampleRate / 1000).toFixed(1)} kHz)...`,
  });

  const phaseMode = normalizeEqPhaseMode(dspParams.eqPhaseMode);
  const tapCount = normalizeEqTapCount(dspParams.eqTapCount, targetSampleRate);
  const linearGeom = getLinearPhaseGeometry(targetSampleRate, tapCount);
  const maxLinearLatency =
    dspParams.dspEnabled && phaseMode === 'linear'
      ? linearGeom.blockSize + linearGeom.halfTaps
      : 0;
  const tailFrames = Math.round(clamp(options.tailSeconds, 0, 10) * targetSampleRate);
  const renderLength = decoded.length + maxLinearLatency + tailFrames;

  const renderCtx = new OfflineAudioContext(2, renderLength, targetSampleRate);
  const workletsReady = await registerAllWorkletsOnOfflineContext(renderCtx);

  const src = renderCtx.createBufferSource();
  src.buffer = decoded;

  const masterIn = renderCtx.createGain();
  masterIn.gain.setValueAtTime(1, 0);
  masterIn.channelCount = 2;
  masterIn.channelCountMode = 'explicit';
  masterIn.channelInterpretation = 'speakers';
  src.connect(masterIn);

  const fxInstances: FxInstanceRuntime[] = [];
  let eqEngineUsed: 'worklet_double64' | 'convolver_double64' | 'biquad_fallback' =
    'worklet_double64';
  let activeFxCount = 0;

  if (!dspParams.dspEnabled) {
    // True bypass offline render
    masterIn.connect(renderCtx.destination);
  } else {
    // === Stage 0: 64-bit Dual-Mode EQ ===
    let stageOut: AudioNode;
    if (workletsReady) {
      const eqNode = new AudioWorkletNode(renderCtx, 'acoustic-linear-phase-eq64', {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [2],
        channelCount: 2,
        channelCountMode: 'explicit',
      });
      eqNode.port.postMessage({
        type: 'update_eq',
        phaseMode,
        tapCount,
        preGainDb: dspParams.preGainDb,
        bandsL: serializeEqBandsForWorklet(dspParams.bandsL),
        bandsR: serializeEqBandsForWorklet(dspParams.bandsR),
      });
      masterIn.connect(eqNode);
      stageOut = eqNode;
      eqEngineUsed = 'worklet_double64';
    } else if (phaseMode === 'minimum') {
      const splitter = renderCtx.createChannelSplitter(2);
      const merger = renderCtx.createChannelMerger(2);
      masterIn.connect(splitter);
      buildOfflineMinPhaseChannel(renderCtx, splitter, merger, 0, dspParams.preGainDb, dspParams.bandsL);
      buildOfflineMinPhaseChannel(renderCtx, splitter, merger, 1, dspParams.preGainDb, dspParams.bandsR);
      stageOut = merger;
      eqEngineUsed = 'biquad_fallback';
    } else {
      const splitter = renderCtx.createChannelSplitter(2);
      const merger = renderCtx.createChannelMerger(2);
      const convL = renderCtx.createConvolver();
      convL.normalize = false;
      convL.buffer = buildOfflineFirBuffer(renderCtx, dspParams.preGainDb, dspParams.bandsL, tapCount);
      const convR = renderCtx.createConvolver();
      convR.normalize = false;
      convR.buffer = buildOfflineFirBuffer(renderCtx, dspParams.preGainDb, dspParams.bandsR, tapCount);
      masterIn.connect(splitter);
      splitter.connect(convL, 0);
      splitter.connect(convR, 1);
      convL.connect(merger, 0, 0);
      convR.connect(merger, 0, 1);
      stageOut = merger;
      eqEngineUsed = 'convolver_double64';
    }

    // === Stage 1..N: moduleId-scoped FX chain respecting Control Section bypass ===
    const resolved = resolveEffectiveModuleStates(dspParams.modules);
    for (const item of resolved) {
      if (item.isSection || !item.effectivelyEnabled) continue;
      // Skip pure display analyzers during offline render (they pass through audio identically anyway)
      if (
        item.module.type === 'LUFS Loudness Meter' ||
        item.module.type === 'Phase Correlation' ||
        item.module.type === 'Stereo Meter' ||
        item.module.type === 'Oscilloscope' ||
        item.module.type === 'Spectrum Analyzer'
      ) {
        continue;
      }

      const inst = createFxInstance(renderCtx, item.module.id, item.module.type, workletsReady);
      const cachedIr = customIrBuffers.get(item.module.id);
      if (cachedIr && inst.loadCustomIr) {
        inst.loadCustomIr(copyAudioBufferToContext(renderCtx, cachedIr.buffer), cachedIr.name);
      }
      inst.applyParams(renderCtx, item.module, true, 0, true);
      stageOut.connect(inst.input);
      stageOut = inst.output;
      fxInstances.push(inst);
      activeFxCount++;
    }

    stageOut.connect(renderCtx.destination);
  }

  // Ensure all Worklet MessagePort parameter messages are processed before frame 0 renders
  if (workletsReady) {
    await new Promise<void>((resolve) => setTimeout(resolve, 40));
  }

  onProgress?.({
    stage: 'rendering',
    percent: 28,
    message: `オフラインDSP処理中 (${activeFxCount} FX / ${phaseMode === 'linear' ? `${tapCount}tap FIR` : 'Min-Phase'})...`,
  });

  src.start(0);
  const renderedBuffer = await renderCtx.startRendering();

  for (const inst of fxInstances) {
    try {
      inst.dispose();
    } catch {
      // ignore
    }
  }

  onProgress?.({ stage: 'encoding', percent: 58, message: `エンコード中 (${options.format.toUpperCase()})...` });

  // Compensate exact Linear-Phase FIR + OLA block latency so exported audio aligns at sample 0
  const exactLatencySamples =
    !dspParams.dspEnabled || phaseMode !== 'linear'
      ? 0
      : eqEngineUsed === 'worklet_double64'
        ? linearGeom.blockSize + linearGeom.halfTaps
        : eqEngineUsed === 'convolver_double64'
          ? linearGeom.halfTaps
          : 0;
  const outFrames = decoded.length + tailFrames;
  const trimStart = Math.min(exactLatencySamples, Math.max(0, renderedBuffer.length - outFrames));
  const outL = renderedBuffer.getChannelData(0).subarray(trimStart, trimStart + outFrames);
  const outR =
    renderedBuffer.numberOfChannels > 1
      ? renderedBuffer.getChannelData(1).subarray(trimStart, trimStart + outFrames)
      : outL;

  const channels = [outL, outR];
  const mapEncodeProgress = (encPct: number) => {
    onProgress?.({
      stage: 'encoding',
      percent: 58 + Math.round(encPct * 0.4),
      message: `エンコード中 (${options.format.toUpperCase()}) ${encPct}%`,
    });
  };

  let data: Uint8Array;
  if (options.format === 'wav16') {
    data = await encodeWav(channels, targetSampleRate, 16, mapEncodeProgress);
  } else if (options.format === 'wav24') {
    data = await encodeWav(channels, targetSampleRate, 24, mapEncodeProgress);
  } else if (options.format === 'wav32f') {
    data = await encodeWav(channels, targetSampleRate, 32, mapEncodeProgress);
  } else if (options.format === 'flac16') {
    data = await encodeFlac(channels, targetSampleRate, 16, mapEncodeProgress);
  } else {
    data = await encodeFlac(channels, targetSampleRate, 24, mapEncodeProgress);
  }

  const { filename, mimeType } = formatExportFilename(file.name, targetSampleRate, options.format);
  const elapsedMs = Math.round(performance.now() - tStart);

  onProgress?.({
    stage: 'done',
    percent: 100,
    message: `完了: ${filename} (${(data.byteLength / (1024 * 1024)).toFixed(2)} MB)`,
  });

  return {
    data,
    filename,
    mimeType,
    sampleRate: targetSampleRate,
    sourceSampleRate,
    channels: 2,
    durationSec: outFrames / targetSampleRate,
    byteLength: data.byteLength,
    elapsedMs,
    eqEngineUsed,
    activeFxCount,
  };
}
