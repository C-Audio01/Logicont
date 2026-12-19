import type {
  EqBand,
  EqFilterType,
  EqFirTapCount,
  EqPhaseMode,
  EqPreset,
  FxModuleState,
  FxPreset,
  PresetTargetChannel,
} from '../types/dsp';
import {
  clamp,
  filterTypeUsesGain,
  MAX_FREQ_HZ,
  MAX_GAIN_DB,
  MAX_PREGAIN_DB,
  MAX_Q,
  MIN_FREQ_HZ,
  MIN_GAIN_DB,
  MIN_PREGAIN_DB,
  MIN_Q,
  normalizeEqFilterType,
} from '../audio/biquadMath';
import { normalizeEqPhaseMode, normalizeEqTapCount } from '../audio/linearPhaseEq';
import { createFxModuleFromType, FX_CATALOG } from '../data/fxCatalog';
import { tryHostSaveTextFile } from '../bridge/hostBridge';

export function downloadTextFile(filename: string, textContent: string): void {
  const safeBase = filename
    .replace(/\.effetune_preset$/i, '')
    .replace(/\.json$/i, '')
    .replace(/\.txt$/i, '')
    .replace(/[^a-zA-Z0-9_\-.\u3040-\u309F\u30A0-\u30FF\u4E00-\u9FAF]+/g, '_');
  const finalName = `${safeBase || 'preset'}.txt`;
  if (
    tryHostSaveTextFile({
      filename: finalName,
      mimeType: 'text/plain;charset=utf-8',
      text: textContent,
    })
  ) {
    return;
  }
  const blob = new Blob([textContent], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = finalName;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function downloadJsonFile(
  filename: string,
  jsonContent: string,
  extension: '.effetune_preset' | '.json' = '.effetune_preset'
): void {
  const safeBase = filename
    .replace(/\.effetune_preset$/i, '')
    .replace(/\.json$/i, '')
    .replace(/\.txt$/i, '')
    .replace(/[^a-zA-Z0-9_\-.\u3040-\u309F\u30A0-\u30FF\u4E00-\u9FAF]+/g, '_');
  const finalName = `${safeBase || 'preset'}${extension}`;
  if (
    tryHostSaveTextFile({
      filename: finalName,
      mimeType: 'application/json;charset=utf-8',
      text: jsonContent,
    })
  ) {
    return;
  }
  const blob = new Blob([jsonContent], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = finalName;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function formatNumberClean(val: number, maxDecimals = 4): string {
  return Number(val.toFixed(maxDecimals)).toString();
}

function serializeFilterLines(bands: EqBand[]): string[] {
  return bands.map((b, idx) => {
    const state = b.enabled === false ? 'OFF' : 'ON';
    const type = normalizeEqFilterType(b.type);
    const fc = formatNumberClean(b.freqHz, 2);
    const q = formatNumberClean(b.q, 3);
    if (filterTypeUsesGain(type)) {
      const gain = formatNumberClean(b.gainDb, 2);
      return `Filter ${idx + 1}: ${state} ${type} Fc ${fc} Hz Gain ${gain} dB Q ${q}`;
    }
    return `Filter ${idx + 1}: ${state} ${type} Fc ${fc} Hz Q ${q}`;
  });
}

export function serializeEqPresetToTxt(preset: EqPreset, includeHeader = true): string {
  const lines: string[] = [];
  if (includeHeader) {
    lines.push(`# Preset: ${preset.name}`);
    lines.push(`# Category: ${preset.category}`);
    if (preset.isFavorite) lines.push('# Favorite: true');
    if (preset.phaseMode) lines.push(`# PhaseMode: ${preset.phaseMode}`);
    if (preset.tapCount) lines.push(`# TapCount: ${preset.tapCount}`);
  }

  const preL = preset.preGainDbL ?? preset.preGainDb;
  const preR = preset.preGainDbR ?? preset.preGainDb;
  const preampLineCommon = `Preamp: ${formatNumberClean(preset.preGainDb, 4)} dB`;
  const preampLineL = `Preamp: ${formatNumberClean(preL, 4)} dB`;
  const preampLineR = `Preamp: ${formatNumberClean(preR, 4)} dB`;

  if (preset.targetChannel === 'L') {
    lines.push('Channel:L');
    lines.push(preampLineL);
    lines.push(...serializeFilterLines(preset.bandsL));
  } else if (preset.targetChannel === 'R') {
    lines.push('Channel:R');
    lines.push(preampLineR);
    lines.push(...serializeFilterLines(preset.bandsR ?? preset.bandsL));
  } else if (preset.bandsR !== null) {
    lines.push('Channel:L');
    lines.push(preampLineL);
    lines.push(...serializeFilterLines(preset.bandsL));
    lines.push('Channel:R');
    lines.push(preampLineR);
    lines.push(...serializeFilterLines(preset.bandsR));
  } else {
    lines.push('Channel:L+R');
    lines.push(preampLineCommon);
    lines.push(...serializeFilterLines(preset.bandsL));
  }

  return lines.join('\n') + '\n';
}

export function serializeFxPresetToTxt(preset: FxPreset, includeHeader = true): string {
  const lines: string[] = [];
  if (includeHeader) {
    lines.push(`# FX Preset: ${preset.name}`);
    lines.push(`# Category: ${preset.category}`);
    if (preset.isFavorite) lines.push('# Favorite: true');
  }

  for (const mod of preset.modules) {
    const paramParts = Object.entries(mod.params).map(
      ([k, v]) => `${k}=${formatNumberClean(v, 3)}`
    );
    const parts = [
      mod.type,
      `state=${mod.enabled ? 'ON' : 'OFF'}`,
      `lock=${mod.locked ? 'LOCKED' : 'UNLOCK'}`,
      `expanded=${mod.expanded ? '1' : '0'}`,
    ];
    if (mod.sectionLabel) {
      parts.push(`label=${encodeURIComponent(mod.sectionLabel)}`);
    }
    parts.push(...paramParts);
    lines.push(`FX: ${parts.join(' | ')}`);
  }

  if (preset.modules.length === 0) {
    lines.push('FX: NONE');
  }

  return lines.join('\n') + '\n';
}

export function serializeBundleToTxt(
  eqPresets: EqPreset[],
  fxPresets: FxPreset[]
): string {
  const sections: string[] = [
    '# AcousticDSP Preset Bundle (Equalizer APO / Text Format)',
    `# Exported: ${new Date().toISOString()}`,
    '',
  ];

  for (const eq of eqPresets) {
    sections.push('# === EQ PRESET ===');
    sections.push(serializeEqPresetToTxt(eq, true).trimEnd());
    sections.push('');
  }

  for (const fx of fxPresets) {
    sections.push('# === FX PRESET ===');
    sections.push(serializeFxPresetToTxt(fx, true).trimEnd());
    sections.push('');
  }

  return sections.join('\n');
}

// ============================================================================
// Frieve EffeTune-compatible JSON (.effetune_preset) Serialization
// ============================================================================

export interface EffeTunePipelinePlugin {
  name: string;
  enabled: boolean;
  parameters: Record<string, unknown>;
}

export interface EffeTunePresetJson {
  name: string;
  format?: 'acousticdsp-effetune-v1';
  exportedAt?: string;
  pipeline: EffeTunePipelinePlugin[];
  acousticDsp?: {
    eq?: EqPreset;
    fx?: FxPreset;
    eqPresets?: EqPreset[];
    fxPresets?: FxPreset[];
  };
}

function mapAcousticTypeToEffeTuneName(type: string): string {
  switch (type) {
    case 'Section':
      return 'Section';
    case 'Subsonic HPF / LPF':
      return 'High/Low Pass Filter';
    case 'Tilt Tone Control':
      return 'Tilt EQ';
    case 'Tube Simulator':
      return 'Tube Saturation';
    case 'Tape Saturation':
      return 'Tape Saturation';
    case 'Harmonic Exciter':
      return 'Harmonic Exciter';
    case 'De-Harshness Dynamic':
      return 'De-Harshness Dynamic';
    case 'Bit & Rate Reducer':
      return 'Bit Crusher';
    case 'Vinyl Texture':
      return 'Vinyl Texture';
    case 'Multiband Comp':
      return 'Multiband Compressor';
    case 'Transient Shaper':
      return 'Transient Shaper';
    case 'Master Limiter':
      return 'Brickwall Limiter';
    case 'Compressor':
      return 'Compressor';
    case 'Expander':
      return 'Expander';
    case 'Noise Gate':
      return 'Noise Gate';
    case 'Auto Leveler':
      return 'Auto Leveler';
    case 'M/S Stereo Widener':
      return 'Stereo Width';
    case 'Crossfeed Matrix':
      return 'Crossfeed';
    case 'Analog BBD Chorus':
      return 'Chorus';
    case 'Precision Stereo Delay':
      return 'Stereo Delay';
    case 'FDN Reverb':
      return 'FDN Reverb';
    case 'Dattorro Plate Reverb':
      return 'Dattorro Plate Reverb';
    case 'IR Reverb':
      return 'IR Reverb';
    case 'Studio Room Reverb':
      return 'Room Reverb';
    case 'Concert Hall':
      return 'Hall Reverb';
    case 'Channel Trim & Balance':
      return 'Volume & Balance';
    case 'LUFS Loudness Meter':
      return 'Loudness Meter';
    case 'Phase Correlation':
      return 'Stereo Correlation';
    case 'Stereo Meter':
      return 'Stereo Meter';
    case 'Oscilloscope':
      return 'Oscilloscope';
    case 'Spectrum Analyzer':
      return 'Spectrum Analyzer';
    case 'DC Offset':
      return 'DC Offset';
    case 'Matrix':
      return 'Matrix';
    case 'Loudness Equalizer':
      return 'Loudness Equalizer';
    case '15Band GEQ':
      return '15Band GEQ';
    case 'Time Alignment':
      return 'Time Alignment';
    case 'Group Delay EQ':
      return 'Group Delay EQ';
    case 'Stereo Blend':
      return 'Stereo Blend';
    case 'Crosstalk Cancellation':
      return 'Crosstalk Cancellation';
    case 'Flanger':
      return 'Flanger';
    case 'Phaser':
      return 'Phaser';
    case 'Tremolo':
      return 'Tremolo';
    case 'Auto Pan':
      return 'Auto Pan';
    case 'Auto Filter':
      return 'Auto Filter';
    case 'Pitch Shifter':
      return 'Pitch Shifter';
    case 'Frequency Shifter':
      return 'Frequency Shifter';
    case 'Harmonic Distortion':
      return 'Harmonic Distortion';
    case 'Hard Clipping':
      return 'Hard Clipping';
    case 'Bass Extender':
      return 'Bass Extender';
    case 'Multiband Saturation':
      return 'Multiband Saturation';
    case 'Hum Remover':
      return 'Hum Remover';
    case 'Click Remover':
      return 'Click Remover';
    case 'Clip Restorer':
      return 'Clip Restorer';
    case 'Noise Reduction':
      return 'Noise Reduction';
    case 'Cassette Artifacts':
      return 'Cassette Artifacts';
    case 'Noise Blender':
      return 'Noise Blender';
    case 'Hum Generator':
      return 'Hum Generator';
    case 'Simple Jitter':
      return 'Simple Jitter';
    case 'Digital Error Emulator':
      return 'Digital Error Emulator';
    case 'AM/FM/Shortwave Radio':
      return 'AM/FM/Shortwave Radio';
    case 'Dither & Noise Shaper':
      return 'Dither & Noise Shaper';
    case 'Comb Resonator':
      return 'Comb Resonator';
    case 'Polarity & Channel Utility':
      return 'Polarity & Channel Utility';
    case 'Oscillator':
      return 'Oscillator';
    default:
      return type;
  }
}

function eqPresetToEffeTunePlugin(eq: EqPreset): EffeTunePipelinePlugin {
  const params: Record<string, unknown> = {
    preGainDb: Number(eq.preGainDb.toFixed(4)),
    phaseMode: eq.phaseMode ?? 'linear',
    tapCount: eq.tapCount ?? 4097,
    targetChannel: eq.targetChannel,
    bandsL: eq.bandsL.map((b) => ({
      type: normalizeEqFilterType(b.type),
      enabled: b.enabled !== false,
      freqHz: b.freqHz,
      gainDb: b.gainDb,
      q: b.q,
    })),
  };
  if (eq.bandsR) {
    params.bandsR = eq.bandsR.map((b) => ({
      type: normalizeEqFilterType(b.type),
      enabled: b.enabled !== false,
      freqHz: b.freqHz,
      gainDb: b.gainDb,
      q: b.q,
    }));
  }
  return {
    name: 'Parametric EQ',
    enabled: true,
    parameters: params,
  };
}

function fxModuleToEffeTunePlugin(mod: FxModuleState): EffeTunePipelinePlugin {
  if (mod.type === 'Section') {
    return {
      name: 'Section',
      enabled: mod.enabled,
      parameters: {
        cm: mod.sectionLabel || 'Section',
      },
    };
  }
  return {
    name: mapAcousticTypeToEffeTuneName(mod.type),
    enabled: mod.enabled,
    parameters: { ...mod.params },
  };
}

export function serializeEqPresetToJson(preset: EqPreset): string {
  const payload: EffeTunePresetJson = {
    name: preset.name,
    format: 'acousticdsp-effetune-v1',
    exportedAt: new Date().toISOString(),
    pipeline: [eqPresetToEffeTunePlugin(preset)],
    acousticDsp: { eq: preset },
  };
  return JSON.stringify(payload, null, 2) + '\n';
}

export function serializeFxPresetToJson(preset: FxPreset): string {
  const payload: EffeTunePresetJson = {
    name: preset.name,
    format: 'acousticdsp-effetune-v1',
    exportedAt: new Date().toISOString(),
    pipeline: preset.modules.map(fxModuleToEffeTunePlugin),
    acousticDsp: { fx: preset },
  };
  return JSON.stringify(payload, null, 2) + '\n';
}

export function serializePipelineToEffeTuneJson(
  name: string,
  eq: EqPreset,
  fx: FxPreset
): string {
  const payload: EffeTunePresetJson = {
    name,
    format: 'acousticdsp-effetune-v1',
    exportedAt: new Date().toISOString(),
    pipeline: [eqPresetToEffeTunePlugin(eq), ...fx.modules.map(fxModuleToEffeTunePlugin)],
    acousticDsp: { eq, fx },
  };
  return JSON.stringify(payload, null, 2) + '\n';
}

export function serializeBundleToJson(
  eqPresets: EqPreset[],
  fxPresets: FxPreset[]
): string {
  const leadEq = eqPresets[0];
  const leadFx = fxPresets[0];
  const pipeline: EffeTunePipelinePlugin[] = [];
  if (leadEq) pipeline.push(eqPresetToEffeTunePlugin(leadEq));
  if (leadFx) pipeline.push(...leadFx.modules.map(fxModuleToEffeTunePlugin));

  const payload: EffeTunePresetJson = {
    name: 'AcousticDSP Preset Bundle',
    format: 'acousticdsp-effetune-v1',
    exportedAt: new Date().toISOString(),
    pipeline,
    acousticDsp: {
      eqPresets,
      fxPresets,
    },
  };
  return JSON.stringify(payload, null, 2) + '\n';
}

// ============================================================================
// Equalizer APO .txt Parsing
// ============================================================================

function parseApoFilterType(raw: string): EqFilterType {
  const token = raw.trim().toUpperCase();
  if (token === 'LS' || token === 'LSC' || token === 'LSQ' || token === 'LOWSHELF') return 'LS';
  if (token === 'HS' || token === 'HSC' || token === 'HSQ' || token === 'HIGHSHELF') return 'HS';
  if (token === 'LP' || token === 'LPQ' || token === 'LOWPASS') return 'LP';
  if (token === 'HP' || token === 'HPQ' || token === 'HIGHPASS') return 'HP';
  if (token === 'BP' || token === 'BANDPASS') return 'BP';
  if (token === 'NO' || token === 'NOTCH') return 'NO';
  if (token === 'AP' || token === 'ALLPASS') return 'AP';
  return 'PK';
}

function parseFilterLine(line: string, index: number): EqBand | null {
  const headMatch = line.match(
    /^Filter(?:\s+\d+)?\s*:\s*(ON|OFF)\s+([A-Z0-9_-]+)(?:\s+(6|12)\s*dB)?\s+Fc\s+([+-]?\d+(?:\.\d+)?)\s*Hz(.*)$/i
  );
  if (!headMatch) return null;

  const isOn = headMatch[1].toUpperCase() === 'ON';
  const rawType = headMatch[2];
  const type = parseApoFilterType(rawType);
  const slopeDb = headMatch[3] ? parseInt(headMatch[3], 10) : null;
  const freqHz = clamp(parseFloat(headMatch[4]), MIN_FREQ_HZ, MAX_FREQ_HZ);
  const tail = headMatch[5] || '';

  const gainMatch = tail.match(/Gain\s+([+-]?\d+(?:\.\d+)?)\s*dB/i);
  const qMatch = tail.match(/\bQ\s+([+-]?\d+(?:\.\d+)?)/i);
  const bwMatch = tail.match(/\bBW\s+Oct\s+([+-]?\d+(?:\.\d+)?)/i);

  const rawGain = gainMatch ? parseFloat(gainMatch[1]) : 0;
  const gainDb = filterTypeUsesGain(type) ? clamp(rawGain, MIN_GAIN_DB, MAX_GAIN_DB) : 0;

  let rawQ: number;
  if (qMatch) {
    rawQ = parseFloat(qMatch[1]);
  } else if (bwMatch) {
    const bw = Math.max(0.01, parseFloat(bwMatch[1]));
    rawQ = 1 / (2 * Math.sinh((Math.LN2 / 2) * bw));
  } else if (slopeDb === 6) {
    rawQ = 0.5;
  } else if (slopeDb === 12) {
    rawQ = Math.SQRT1_2;
  } else {
    rawQ = type === 'PK' ? 1.41 : Math.SQRT1_2;
  }
  const q = clamp(rawQ, MIN_Q, MAX_Q);

  if (!Number.isFinite(freqHz) || !Number.isFinite(gainDb) || !Number.isFinite(q)) {
    return null;
  }

  return {
    id: `b${index + 1}`,
    type,
    enabled: isOn,
    freqHz,
    gainDb,
    q,
  };
}

function parseSingleEqBlock(lines: string[], fallbackName: string): EqPreset | null {
  let name = fallbackName;
  let category: 'Stock' | 'Custom' = 'Custom';
  let isFavorite = false;
  let preGainDb = 0;
  let preGainDbL: number | undefined;
  let preGainDbR: number | undefined;
  let phaseMode: EqPhaseMode | undefined;
  let tapCount: EqFirTapCount | undefined;

  let activeCh: 'L+R' | 'L' | 'R' = 'L+R';
  let sawChannelDirective = false;
  let sawL = false;
  let sawR = false;
  let sawLR = false;

  const bandsCommon: EqBand[] = [];
  const bandsL: EqBand[] = [];
  const bandsR: EqBand[] = [];

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    const presetNameMatch = line.match(/^#\s*Preset\s*:\s*(.+)$/i);
    if (presetNameMatch) {
      name = presetNameMatch[1].trim() || fallbackName;
      continue;
    }

    const catMatch = line.match(/^#\s*Category\s*:\s*(Stock|Custom)$/i);
    if (catMatch) {
      category = catMatch[1].toLowerCase() === 'stock' ? 'Stock' : 'Custom';
      continue;
    }

    const favMatch = line.match(/^#\s*Favorite\s*:\s*(true|false)$/i);
    if (favMatch) {
      isFavorite = favMatch[1].toLowerCase() === 'true';
      continue;
    }

    const phaseMatch = line.match(/^#\s*PhaseMode\s*:\s*(linear|minimum)$/i);
    if (phaseMatch) {
      phaseMode = normalizeEqPhaseMode(phaseMatch[1].toLowerCase());
      continue;
    }

    const tapMatch = line.match(/^#\s*TapCount\s*:\s*(\d+)$/i);
    if (tapMatch) {
      tapCount = normalizeEqTapCount(parseInt(tapMatch[1], 10));
      continue;
    }

    if (line.startsWith('#')) continue;

    const chMatch = line.match(/^Channel\s*:\s*(.+)$/i);
    if (chMatch) {
      const val = chMatch[1].trim().toUpperCase().replace(/\s+/g, '');
      sawChannelDirective = true;
      if (val === 'L' || val === 'LEFT' || val === '1') {
        activeCh = 'L';
        sawL = true;
      } else if (val === 'R' || val === 'RIGHT' || val === '2') {
        activeCh = 'R';
        sawR = true;
      } else {
        activeCh = 'L+R';
        sawLR = true;
      }
      continue;
    }

    const preampMatch = line.match(/^Preamp\s*:\s*([+-]?\d+(?:\.\d+)?)\s*dB\b/i);
    if (preampMatch) {
      const val = parseFloat(preampMatch[1]);
      if (Number.isFinite(val)) {
        const clamped = clamp(val, MIN_PREGAIN_DB, MAX_PREGAIN_DB);
        if (activeCh === 'L') {
          preGainDbL = clamped;
          preGainDb = clamped;
        } else if (activeCh === 'R') {
          preGainDbR = clamped;
          if (preGainDbL === undefined) preGainDb = clamped;
        } else {
          preGainDb = clamped;
          preGainDbL = undefined;
          preGainDbR = undefined;
        }
      }
      continue;
    }

    const targetArr =
      activeCh === 'L' ? bandsL : activeCh === 'R' ? bandsR : bandsCommon;
    const parsedBand = parseFilterLine(line, targetArr.length);
    if (parsedBand) {
      targetArr.push(parsedBand);
    }
  }

  const totalCount = bandsCommon.length + bandsL.length + bandsR.length;
  if (totalCount === 0) return null;

  let targetChannel: PresetTargetChannel = 'L+R';
  let finalL: EqBand[] = [];
  let finalR: EqBand[] | null = null;

  if (sawL && sawR) {
    targetChannel = 'L/R';
    finalL = bandsL;
    finalR = bandsR;
  } else if (sawL && !sawR && !sawLR) {
    targetChannel = 'L';
    finalL = bandsL;
    finalR = null;
    if (preGainDbL !== undefined) preGainDb = preGainDbL;
  } else if (sawR && !sawL && !sawLR) {
    targetChannel = 'R';
    finalL = bandsR;
    finalR = bandsR;
    if (preGainDbR !== undefined) preGainDb = preGainDbR;
  } else {
    targetChannel = 'L+R';
    finalL = bandsCommon.length > 0 ? bandsCommon : bandsL.length > 0 ? bandsL : bandsR;
    finalR = null;
    if (sawChannelDirective && finalL.length === 0) return null;
  }

  return {
    id: `eq_import_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    name,
    category,
    isFavorite,
    lastUsedEpochMs: Date.now(),
    preGainDb: Number(preGainDb.toFixed(4)),
    preGainDbL: preGainDbL !== undefined ? Number(preGainDbL.toFixed(4)) : undefined,
    preGainDbR: preGainDbR !== undefined ? Number(preGainDbR.toFixed(4)) : undefined,
    targetChannel,
    phaseMode,
    tapCount,
    bandsL: finalL,
    bandsR: finalR,
  };
}

function parseSingleFxBlock(lines: string[], fallbackName: string): FxPreset | null {
  let name = fallbackName;
  let category: 'Stock' | 'Custom' = 'Custom';
  let isFavorite = false;
  let sawFxLine = false;
  const modules: FxModuleState[] = [];

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    const nameMatch = line.match(/^#\s*FX\s*Preset\s*:\s*(.+)$/i);
    if (nameMatch) {
      name = nameMatch[1].trim() || fallbackName;
      continue;
    }

    const catMatch = line.match(/^#\s*Category\s*:\s*(Stock|Custom)$/i);
    if (catMatch) {
      category = catMatch[1].toLowerCase() === 'stock' ? 'Stock' : 'Custom';
      continue;
    }

    const favMatch = line.match(/^#\s*Favorite\s*:\s*(true|false)$/i);
    if (favMatch) {
      isFavorite = favMatch[1].toLowerCase() === 'true';
      continue;
    }

    if (line.startsWith('#')) continue;

    const fxMatch = line.match(/^FX\s*:\s*(.+)$/i);
    if (fxMatch) {
      sawFxLine = true;
      const body = fxMatch[1].trim();
      if (body.toUpperCase() === 'NONE') continue;

      const segments = body.split('|').map((s) => s.trim()).filter(Boolean);
      if (segments.length === 0) continue;

      const type = segments[0];
      const baseMod = createFxModuleFromType(type);
      let enabled = true;
      let locked = false;
      let expanded = type !== 'Section';
      let sectionLabel = baseMod.sectionLabel;
      const params: Record<string, number> = { ...baseMod.params };

      for (let i = 1; i < segments.length; i++) {
        const eqIdx = segments[i].indexOf('=');
        if (eqIdx < 0) continue;
        const k = segments[i].slice(0, eqIdx).trim();
        const v = segments[i].slice(eqIdx + 1).trim();
        if (k === 'state') {
          enabled = v.toUpperCase() !== 'OFF';
        } else if (k === 'lock') {
          locked = v.toUpperCase() === 'LOCKED';
        } else if (k === 'expanded') {
          expanded = v === '1' || v.toLowerCase() === 'true';
        } else if (k === 'label') {
          try {
            sectionLabel = decodeURIComponent(v);
          } catch {
            sectionLabel = v;
          }
        } else {
          const num = parseFloat(v);
          if (Number.isFinite(num)) {
            params[k] = num;
          }
        }
      }

      modules.push({
        id: `fx_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        type,
        enabled,
        locked,
        expanded,
        sectionLabel,
        params,
      });
    }
  }

  if (!sawFxLine) return null;

  return {
    id: `fx_import_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    name,
    category,
    isFavorite,
    lastUsedEpochMs: Date.now(),
    modules,
  };
}

// ============================================================================
// Unified Import (Equalizer APO .txt + Frieve EffeTune .effetune_preset / .json)
// ============================================================================

export interface ParsedImportResult {
  eqPresets: EqPreset[];
  fxPresets: FxPreset[];
  skippedPlugins?: string[];
}

function sanitizeImportedBand(raw: Record<string, unknown>, idx: number): EqBand | null {
  const freq = Number(raw.freqHz ?? raw.freq ?? raw.fc ?? raw.f);
  if (!Number.isFinite(freq)) return null;
  const type = parseApoFilterType(String(raw.type ?? raw.t ?? 'PK'));
  const rawGain = Number(raw.gainDb ?? raw.gain ?? raw.g ?? 0);
  const rawQ = Number(raw.q ?? raw.Q ?? 1.41);
  const enabled = raw.enabled === undefined ? true : Boolean(raw.enabled);
  return {
    id: `b${idx + 1}`,
    type,
    enabled,
    freqHz: clamp(freq, MIN_FREQ_HZ, MAX_FREQ_HZ),
    gainDb: filterTypeUsesGain(type) && Number.isFinite(rawGain) ? clamp(rawGain, MIN_GAIN_DB, MAX_GAIN_DB) : 0,
    q: Number.isFinite(rawQ) ? clamp(rawQ, MIN_Q, MAX_Q) : 1.41,
  };
}

function sanitizeEqPreset(raw: Partial<EqPreset>, fallbackName: string): EqPreset | null {
  const rawL = Array.isArray(raw.bandsL) ? raw.bandsL : [];
  const bandsL = rawL
    .map((b, i) => sanitizeImportedBand(b as unknown as Record<string, unknown>, i))
    .filter((b): b is EqBand => b !== null);
  if (bandsL.length === 0) return null;

  const bandsR = Array.isArray(raw.bandsR)
    ? raw.bandsR
        .map((b, i) => sanitizeImportedBand(b as unknown as Record<string, unknown>, i))
        .filter((b): b is EqBand => b !== null)
    : null;

  return {
    id: `eq_json_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : fallbackName,
    category: raw.category === 'Stock' ? 'Stock' : 'Custom',
    isFavorite: Boolean(raw.isFavorite),
    lastUsedEpochMs: Date.now(),
    preGainDb: clamp(Number(raw.preGainDb ?? 0) || 0, MIN_PREGAIN_DB, MAX_PREGAIN_DB),
    targetChannel:
      raw.targetChannel === 'L' || raw.targetChannel === 'R' || raw.targetChannel === 'L/R'
        ? raw.targetChannel
        : bandsR
        ? 'L/R'
        : 'L+R',
    phaseMode: raw.phaseMode ? normalizeEqPhaseMode(raw.phaseMode) : undefined,
    tapCount: raw.tapCount ? normalizeEqTapCount(raw.tapCount) : undefined,
    bandsL,
    bandsR,
  };
}

function sanitizeFxPreset(raw: Partial<FxPreset>, fallbackName: string): FxPreset | null {
  if (!Array.isArray(raw.modules)) return null;
  const modules: FxModuleState[] = raw.modules
    .filter((m): m is FxModuleState => Boolean(m && typeof m.type === 'string'))
    .map((m) => {
      const base = createFxModuleFromType(m.type);
      const mergedParams: Record<string, number> = { ...base.params };
      if (m.params && typeof m.params === 'object') {
        for (const [k, v] of Object.entries(m.params)) {
          const num = Number(v);
          if (Number.isFinite(num)) mergedParams[k] = num;
        }
      }
      return {
        id: `fx_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        type: m.type,
        enabled: m.enabled !== false,
        locked: Boolean(m.locked),
        expanded: m.type === 'Section' ? false : Boolean(m.expanded),
        sectionLabel:
          typeof m.sectionLabel === 'string' && m.sectionLabel.trim()
            ? m.sectionLabel.trim()
            : base.sectionLabel,
        params: mergedParams,
      };
    });

  return {
    id: `fx_json_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : fallbackName,
    category: raw.category === 'Stock' ? 'Stock' : 'Custom',
    isFavorite: Boolean(raw.isFavorite),
    lastUsedEpochMs: Date.now(),
    modules,
  };
}

const EFFETUNE_NAME_MAP: Record<string, string> = {
  section: 'Section',
  'high/low pass filter': 'Subsonic HPF / LPF',
  'subsonic filter': 'Subsonic HPF / LPF',
  'tilt eq': 'Tilt Tone Control',
  'tube saturation': 'Tube Simulator',
  'tube': 'Tube Simulator',
  'tape saturation': 'Tape Saturation',
  'analog tape': 'Tape Saturation',
  'harmonic exciter': 'Harmonic Exciter',
  exciter: 'Harmonic Exciter',
  'de-harshness dynamic': 'De-Harshness Dynamic',
  'de-esser': 'De-Harshness Dynamic',
  'bit crusher': 'Bit & Rate Reducer',
  'lo-fi': 'Bit & Rate Reducer',
  'vinyl texture': 'Vinyl Texture',
  vinyl: 'Vinyl Texture',
  'multiband compressor': 'Multiband Comp',
  'multiband comp': 'Multiband Comp',
  'transient shaper': 'Transient Shaper',
  'brickwall limiter': 'Master Limiter',
  limiter: 'Master Limiter',
  compressor: 'Compressor',
  'multiband dynamics': 'Multiband Comp',
  expander: 'Expander',
  'noise gate': 'Noise Gate',
  gate: 'Noise Gate',
  'auto leveler': 'Auto Leveler',
  leveler: 'Auto Leveler',
  'stereo width': 'M/S Stereo Widener',
  'ms matrix': 'M/S Stereo Widener',
  crossfeed: 'Crossfeed Matrix',
  chorus: 'Analog BBD Chorus',
  'stereo delay': 'Precision Stereo Delay',
  delay: 'Precision Stereo Delay',
  'fdn reverb': 'FDN Reverb',
  'dattorro plate reverb': 'Dattorro Plate Reverb',
  'dattorro reverb': 'Dattorro Plate Reverb',
  'plate reverb': 'Dattorro Plate Reverb',
  'ir reverb': 'IR Reverb',
  'convolution reverb': 'IR Reverb',
  'room reverb': 'Studio Room Reverb',
  reverb: 'FDN Reverb',
  'hall reverb': 'Concert Hall',
  'volume & balance': 'Channel Trim & Balance',
  volume: 'Channel Trim & Balance',
  gain: 'Channel Trim & Balance',
  'loudness meter': 'LUFS Loudness Meter',
  'lufs meter': 'LUFS Loudness Meter',
  'level meter': 'LUFS Loudness Meter',
  'stereo correlation': 'Phase Correlation',
  'stereo meter': 'Stereo Meter',
  goniometer: 'Stereo Meter',
  oscilloscope: 'Oscilloscope',
  'spectrum analyzer': 'Spectrum Analyzer',
  'dc offset': 'DC Offset',
  'dc blocker': 'DC Offset',
  matrix: 'Matrix',
  'channel matrix': 'Matrix',
  'loudness equalizer': 'Loudness Equalizer',
  'loudness eq': 'Loudness Equalizer',
  '15band geq': '15Band GEQ',
  '15-band geq': '15Band GEQ',
  '15 band geq': '15Band GEQ',
  'graphic eq': '15Band GEQ',
  'time alignment': 'Time Alignment',
  'group delay eq': 'Group Delay EQ',
  'allpass eq': 'Group Delay EQ',
  'stereo blend': 'Stereo Blend',
  'crosstalk cancellation': 'Crosstalk Cancellation',
  race: 'Crosstalk Cancellation',
  xtc: 'Crosstalk Cancellation',
  flanger: 'Flanger',
  phaser: 'Phaser',
  tremolo: 'Tremolo',
  'auto pan': 'Auto Pan',
  autopan: 'Auto Pan',
  'auto filter': 'Auto Filter',
  autofilter: 'Auto Filter',
  'envelope filter': 'Auto Filter',
  'pitch shifter': 'Pitch Shifter',
  'frequency shifter': 'Frequency Shifter',
  'freq shifter': 'Frequency Shifter',
  'harmonic distortion': 'Harmonic Distortion',
  'hard clipping': 'Hard Clipping',
  'hard clipper': 'Hard Clipping',
  clipper: 'Hard Clipping',
  'bass extender': 'Bass Extender',
  'sub bass': 'Bass Extender',
  'multiband saturation': 'Multiband Saturation',
  'hum remover': 'Hum Remover',
  'de-hum': 'Hum Remover',
  'click remover': 'Click Remover',
  'de-click': 'Click Remover',
  'clip restorer': 'Clip Restorer',
  declipper: 'Clip Restorer',
  'de-clip': 'Clip Restorer',
  'noise reduction': 'Noise Reduction',
  denoiser: 'Noise Reduction',
  'cassette artifacts': 'Cassette Artifacts',
  cassette: 'Cassette Artifacts',
  'noise blender': 'Noise Blender',
  'noise generator': 'Noise Blender',
  'hum generator': 'Hum Generator',
  'simple jitter': 'Simple Jitter',
  jitter: 'Simple Jitter',
  'digital error emulator': 'Digital Error Emulator',
  'digital error': 'Digital Error Emulator',
  'am/fm/shortwave radio': 'AM/FM/Shortwave Radio',
  'radio simulator': 'AM/FM/Shortwave Radio',
  radio: 'AM/FM/Shortwave Radio',
  'dither & noise shaper': 'Dither & Noise Shaper',
  dither: 'Dither & Noise Shaper',
  'comb resonator': 'Comb Resonator',
  resonator: 'Comb Resonator',
  'polarity & channel utility': 'Polarity & Channel Utility',
  polarity: 'Polarity & Channel Utility',
  'channel utility': 'Polarity & Channel Utility',
  oscillator: 'Oscillator',
  'tone generator': 'Oscillator',
};

function resolveEffeTunePluginType(rawName: string): string | null {
  const trimmed = rawName.trim();
  const exact = FX_CATALOG.find((d) => d.type.toLowerCase() === trimmed.toLowerCase());
  if (exact) return exact.type;
  return EFFETUNE_NAME_MAP[trimmed.toLowerCase()] ?? null;
}

function tryParseEffeTuneEqPlugin(
  pluginName: string,
  params: Record<string, unknown>,
  fallbackName: string
): EqPreset | null {
  const lower = pluginName.toLowerCase();
  if (
    !lower.includes('peq') &&
    !lower.includes('parametric eq') &&
    lower !== 'eq'
  ) {
    return null;
  }

  // Style 1: Explicit bandsL array (AcousticDSP EffeTune export)
  if (Array.isArray(params.bandsL)) {
    return sanitizeEqPreset(
      {
        name: fallbackName,
        preGainDb: Number(params.preGainDb ?? 0),
        phaseMode: params.phaseMode as EqPhaseMode | undefined,
        tapCount: params.tapCount as EqFirTapCount | undefined,
        targetChannel: params.targetChannel as PresetTargetChannel | undefined,
        bandsL: params.bandsL as EqBand[],
        bandsR: Array.isArray(params.bandsR) ? (params.bandsR as EqBand[]) : null,
      },
      fallbackName
    );
  }

  // Style 2: Official Frieve EffeTune 5Band PEQ / 15Band PEQ numbered keys (f0/g0/q0/t0/e0 or b0..b14)
  const bands: EqBand[] = [];
  for (let i = 0; i < 32; i++) {
    const f = params[`f${i}`] ?? params[`freq${i}`];
    if (f === undefined) continue;
    const freqHz = Number(f);
    if (!Number.isFinite(freqHz)) continue;
    const g = Number(params[`g${i}`] ?? params[`gain${i}`] ?? 0);
    const q = Number(params[`q${i}`] ?? params[`Q${i}`] ?? 1.41);
    const t = params[`t${i}`] ?? params[`type${i}`] ?? 'PK';
    const e = params[`e${i}`] ?? params[`enabled${i}`] ?? true;
    const type = parseApoFilterType(String(t));
    bands.push({
      id: `b${bands.length + 1}`,
      type,
      enabled: e !== false && e !== 0 && e !== 'OFF',
      freqHz: clamp(freqHz, MIN_FREQ_HZ, MAX_FREQ_HZ),
      gainDb: filterTypeUsesGain(type) && Number.isFinite(g) ? clamp(g, MIN_GAIN_DB, MAX_GAIN_DB) : 0,
      q: Number.isFinite(q) ? clamp(q, MIN_Q, MAX_Q) : 1.41,
    });
  }

  if (bands.length === 0) return null;
  const preGain = Number(params.pg ?? params.preamp ?? params.preGainDb ?? 0);
  return {
    id: `eq_ef_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    name: fallbackName,
    category: 'Custom',
    isFavorite: false,
    lastUsedEpochMs: Date.now(),
    preGainDb: clamp(Number.isFinite(preGain) ? preGain : 0, MIN_PREGAIN_DB, MAX_PREGAIN_DB),
    targetChannel: 'L+R',
    bandsL: bands,
    bandsR: null,
  };
}

export function parseImportedPresetJson(text: string, filename: string): ParsedImportResult {
  const baseName = filename.replace(/\.[^/.]+$/, '').trim() || 'Imported Preset';
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('JSONの構文解析に失敗しました。有効な .effetune_preset / .json ファイルを選択してください。');
  }

  const eqPresets: EqPreset[] = [];
  const fxPresets: FxPreset[] = [];
  const skippedPlugins: string[] = [];

  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    const obj = parsed as Record<string, unknown>;
    const rootName = typeof obj.name === 'string' && obj.name.trim() ? obj.name.trim() : baseName;

    // 1. Lossless AcousticDSP block if present
    if (obj.acousticDsp && typeof obj.acousticDsp === 'object') {
      const ad = obj.acousticDsp as Record<string, unknown>;
      if (ad.eq && typeof ad.eq === 'object') {
        const eq = sanitizeEqPreset(ad.eq as Partial<EqPreset>, rootName);
        if (eq) eqPresets.push(eq);
      }
      if (ad.fx && typeof ad.fx === 'object') {
        const fx = sanitizeFxPreset(ad.fx as Partial<FxPreset>, rootName);
        if (fx) fxPresets.push(fx);
      }
      if (Array.isArray(ad.eqPresets)) {
        for (const item of ad.eqPresets) {
          const eq = sanitizeEqPreset(item as Partial<EqPreset>, rootName);
          if (eq) eqPresets.push(eq);
        }
      }
      if (Array.isArray(ad.fxPresets)) {
        for (const item of ad.fxPresets) {
          const fx = sanitizeFxPreset(item as Partial<FxPreset>, rootName);
          if (fx) fxPresets.push(fx);
        }
      }
      if (eqPresets.length > 0 || fxPresets.length > 0) {
        return { eqPresets, fxPresets };
      }
    }

    // 2. Official Frieve EffeTune `{ name, pipeline: [...] }` format
    if (Array.isArray(obj.pipeline)) {
      const modules: FxModuleState[] = [];
      for (const rawItem of obj.pipeline) {
        if (!rawItem || typeof rawItem !== 'object') continue;
        const item = rawItem as Record<string, unknown>;
        const pluginName = String(item.name ?? item.nm ?? '').trim();
        if (!pluginName) continue;
        const enabled = item.enabled !== false && item.en !== false;
        const rawParams =
          (item.parameters && typeof item.parameters === 'object'
            ? (item.parameters as Record<string, unknown>)
            : {}) ?? {};

        const maybeEq = tryParseEffeTuneEqPlugin(pluginName, rawParams, rootName);
        if (maybeEq) {
          eqPresets.push(maybeEq);
          continue;
        }

        const mappedType = resolveEffeTunePluginType(pluginName);
        if (!mappedType) {
          skippedPlugins.push(pluginName);
          continue;
        }

        const mod = createFxModuleFromType(mappedType);
        mod.enabled = enabled;
        if (mappedType === 'Section') {
          const lbl = rawParams.cm ?? rawParams.label ?? rawParams.name;
          mod.sectionLabel = typeof lbl === 'string' && lbl.trim() ? lbl.trim() : 'Section';
          mod.expanded = false;
        } else {
          for (const [k, v] of Object.entries(rawParams)) {
            const num = Number(v);
            if (Number.isFinite(num) && k in mod.params) {
              mod.params[k] = num;
            }
          }
        }
        modules.push(mod);
      }

      if (modules.length > 0) {
        fxPresets.push({
          id: `fx_ef_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          name: rootName,
          category: 'Custom',
          isFavorite: false,
          lastUsedEpochMs: Date.now(),
          modules,
        });
      }
    }
  }

  if (eqPresets.length === 0 && fxPresets.length === 0) {
    const detail =
      skippedPlugins.length > 0
        ? `（未対応プラグイン: ${skippedPlugins.slice(0, 6).join(', ')}）`
        : '';
    throw new Error(`読み込み可能なEQまたはFXプラグインが見つかりませんでした${detail}`);
  }

  return {
    eqPresets,
    fxPresets,
    skippedPlugins: skippedPlugins.length > 0 ? skippedPlugins : undefined,
  };
}

export function parseImportedPresetTxt(text: string, filename: string): ParsedImportResult {
  const baseName = filename.replace(/\.[^/.]+$/, '').trim() || 'Imported Preset';
  const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = normalized.split('\n');

  const hasBundleMarkers = lines.some((l) =>
    /^#\s*===\s*(EQ|FX)\s*PRESET\s*===/i.test(l.trim())
  );

  const eqPresets: EqPreset[] = [];
  const fxPresets: FxPreset[] = [];

  if (hasBundleMarkers) {
    let currentKind: 'eq' | 'fx' | null = null;
    let buffer: string[] = [];

    const flush = () => {
      if (currentKind === 'eq' && buffer.length > 0) {
        const parsed = parseSingleEqBlock(buffer, baseName);
        if (parsed) eqPresets.push(parsed);
      } else if (currentKind === 'fx' && buffer.length > 0) {
        const parsed = parseSingleFxBlock(buffer, baseName);
        if (parsed) fxPresets.push(parsed);
      }
      buffer = [];
    };

    for (const line of lines) {
      const trimmed = line.trim();
      if (/^#\s*===\s*EQ\s*PRESET\s*===/i.test(trimmed)) {
        flush();
        currentKind = 'eq';
      } else if (/^#\s*===\s*FX\s*PRESET\s*===/i.test(trimmed)) {
        flush();
        currentKind = 'fx';
      } else {
        buffer.push(line);
      }
    }
    flush();
  } else {
    const eq = parseSingleEqBlock(lines, baseName);
    if (eq) eqPresets.push(eq);

    const fx = parseSingleFxBlock(lines, baseName);
    if (fx) fxPresets.push(fx);
  }

  if (eqPresets.length === 0 && fxPresets.length === 0) {
    throw new Error('有効なテキストプリセット形式（Preamp / Filter / Channel / FX）が見つかりません。');
  }

  return { eqPresets, fxPresets };
}

/**
 * Auto-detects JSON (.effetune_preset / .json) vs Equalizer APO text (.txt) and parses accordingly.
 */
export function parseImportedPresetFile(text: string, filename: string): ParsedImportResult {
  const normalized = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const trimmed = normalized.trimStart();
  if (
    /\.effetune_preset$/i.test(filename) ||
    /\.json$/i.test(filename) ||
    trimmed.startsWith('{') ||
    trimmed.startsWith('[')
  ) {
    return parseImportedPresetJson(normalized, filename);
  }
  return parseImportedPresetTxt(normalized, filename);
}
