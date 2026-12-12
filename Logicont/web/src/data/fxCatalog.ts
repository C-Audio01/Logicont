import type { FxCategory, FxDefinition, FxModuleState, FxParamSpec } from '../types/dsp';
import type { MultibandBandParams } from '../audio/dynamicsWorklets';

export const FX_CATEGORIES: FxCategory[] = [
  'All',
  'Dynamics',
  'Saturation',
  'Spatial',
  'Reverb',
  'Lo-Fi',
  'Analyzer',
  'Basics',
  'Delay',
  'Modulation',
  'Resonator',
  'Restoration',
  'Control',
  'Other',
];

export const MULTIBAND_BAND_LABELS = ['B1 Sub', 'B2 Low', 'B3 Mid', 'B4 High', 'B5 Air'] as const;

export const GEQ15_LABELS = [
  '25', '40', '63', '100', '160',
  '250', '400', '630', '1k', '1.6k',
  '2.5k', '4k', '6.3k', '10k', '16k',
] as const;

const GEQ15_PARAMS: FxParamSpec[] = [
  { key: 'preGain', label: 'Pre-Gain', min: -12, max: 12, step: 0.2, defaultValue: 0.0, unit: 'dB', decimals: 1 },
  ...GEQ15_LABELS.map((lbl, idx): FxParamSpec => ({
    key: `g${idx}`,
    label: `${lbl} Hz`,
    min: -12,
    max: 12,
    step: 0.2,
    defaultValue: 0.0,
    unit: 'dB',
    decimals: 1,
  })),
];


const MULTIBAND_5_PARAMS: FxParamSpec[] = [
  { key: 'xover1', label: 'X-Over 1 (Sub/Low)', min: 40, max: 350, step: 5, defaultValue: 120, unit: 'Hz', decimals: 0 },
  { key: 'xover2', label: 'X-Over 2 (Low/Mid)', min: 250, max: 1400, step: 10, defaultValue: 500, unit: 'Hz', decimals: 0 },
  { key: 'xover3', label: 'X-Over 3 (Mid/High)', min: 1000, max: 5000, step: 50, defaultValue: 2200, unit: 'Hz', decimals: 0 },
  { key: 'xover4', label: 'X-Over 4 (High/Air)', min: 4000, max: 14000, step: 100, defaultValue: 8000, unit: 'Hz', decimals: 0 },
  { key: 'outputGain', label: 'Output Gain', min: -12, max: 12, step: 0.2, defaultValue: 0.0, unit: 'dB', decimals: 1 },
  // Band 1..5 independent parameters
  ...[1, 2, 3, 4, 5].flatMap((b): FxParamSpec[] => [
    { key: `b${b}_thresh`, label: `B${b} Threshold`, min: -60, max: 0, step: 0.5, defaultValue: -18, unit: 'dB', decimals: 1 },
    { key: `b${b}_ratio`, label: `B${b} Ratio`, min: 1, max: 20, step: 0.2, defaultValue: 2.5, unit: ':1', decimals: 1 },
    { key: `b${b}_atk`, label: `B${b} Attack`, min: 0.5, max: 200, step: 0.5, defaultValue: b <= 2 ? 20 : 10, unit: 'ms', decimals: 1 },
    { key: `b${b}_rel`, label: `B${b} Release`, min: 10, max: 1000, step: 5, defaultValue: b <= 2 ? 180 : 120, unit: 'ms', decimals: 0 },
    { key: `b${b}_knee`, label: `B${b} Knee`, min: 0, max: 18, step: 0.5, defaultValue: 6.0, unit: 'dB', decimals: 1 },
    { key: `b${b}_gain`, label: `B${b} Makeup`, min: -12, max: 18, step: 0.2, defaultValue: 1.0, unit: 'dB', decimals: 1 },
    { key: `b${b}_active`, label: `B${b} Active`, min: 0, max: 1, step: 1, defaultValue: 1, unit: 'sw', decimals: 0 },
  ]),
];

/**
 * Resolves 5-band Multiband Comp parameters from both modern 5-band keys and legacy 3-band presets
 * (`{ threshold, ratio, attack, makeup }`) without breaking existing saved presets.
 */
export function resolveMultiband5Params(params: Record<string, number>): {
  xover: [number, number, number, number];
  outputGainDb: number;
  bands: [
    MultibandBandParams,
    MultibandBandParams,
    MultibandBandParams,
    MultibandBandParams,
    MultibandBandParams,
  ];
} {
  const hasPerBand = params.b1_thresh !== undefined || params.b3_thresh !== undefined;
  const legacyThresh = params.threshold ?? -18;
  const legacyRatio = params.ratio ?? 2.5;
  const legacyAtk = params.attack ?? 15;
  const legacyMakeup = params.makeup ?? 0;

  const xover: [number, number, number, number] = [
    params.xover1 ?? 120,
    params.xover2 ?? 500,
    params.xover3 ?? 2200,
    params.xover4 ?? 8000,
  ];
  const outputGainDb = hasPerBand ? (params.outputGain ?? 0) : legacyMakeup;

  const makeBand = (idx: number): MultibandBandParams => {
    const b = idx + 1;
    const defaultAtk = b <= 2 ? 20 : 10;
    const defaultRel = b <= 2 ? 180 : 120;
    const legacyOffsets = [-1.5, -0.5, 0, 0.5, 1.5];
    return {
      threshold: params[`b${b}_thresh`] ?? (hasPerBand ? -18 : legacyThresh + legacyOffsets[idx]),
      ratio: params[`b${b}_ratio`] ?? (hasPerBand ? 2.5 : legacyRatio),
      attack: params[`b${b}_atk`] ?? (hasPerBand ? defaultAtk : legacyAtk),
      release: params[`b${b}_rel`] ?? defaultRel,
      knee: params[`b${b}_knee`] ?? 6.0,
      gain: params[`b${b}_gain`] ?? (hasPerBand ? 1.0 : 0.0),
      active: (params[`b${b}_active`] ?? 1) >= 0.5,
    };
  };

  return {
    xover,
    outputGainDb,
    bands: [makeBand(0), makeBand(1), makeBand(2), makeBand(3), makeBand(4)],
  };
}

export const FX_CATALOG: FxDefinition[] = [
  // Control
  {
    type: 'Section',
    category: 'Control',
    description: '後続のエフェクトモジュール群を次のSectionまで一括ON/OFF制御するブロックヘッダー。',
    isControlSection: true,
    params: [],
  },

  // Dynamics
  {
    type: 'Multiband Comp',
    category: 'Dynamics',
    description: '位相整合LR4 5バンド独立コンプレッサー。クロスオーバー周波数と帯域別ダイナミクスを精密制御。',
    hasGrMeter: true,
    params: MULTIBAND_5_PARAMS,
  },
  {
    type: 'Master Limiter',
    category: 'Dynamics',
    description: '4xオーバーサンプリングTrue Peak検出＋ルックアヘッド付きブリックウォールリミッター。',
    hasGrMeter: true,
    params: [
      { key: 'ceiling', label: 'Ceiling', min: -6, max: 0, step: 0.1, defaultValue: -0.3, unit: 'dBTP', decimals: 1 },
      { key: 'drive', label: 'Drive', min: 0, max: 12, step: 0.2, defaultValue: 1.5, unit: 'dB', decimals: 1 },
      { key: 'lookahead', label: 'Lookahead', min: 1.0, max: 10.0, step: 0.5, defaultValue: 5.0, unit: 'ms', decimals: 1 },
      { key: 'release', label: 'Release', min: 10, max: 500, step: 5, defaultValue: 80, unit: 'ms', decimals: 0 },
    ],
  },
  {
    type: 'Compressor',
    category: 'Dynamics',
    description: 'フィードフォワード式ソフトニー・ステレオコンプレッサー（サイドチェインHPF・パラレルMix対応）。',
    hasGrMeter: true,
    params: [
      { key: 'threshold', label: 'Threshold', min: -60, max: 0, step: 0.5, defaultValue: -18.0, unit: 'dB', decimals: 1 },
      { key: 'ratio', label: 'Ratio', min: 1.0, max: 20.0, step: 0.2, defaultValue: 3.0, unit: ':1', decimals: 1 },
      { key: 'knee', label: 'Knee', min: 0, max: 24, step: 0.5, defaultValue: 6.0, unit: 'dB', decimals: 1 },
      { key: 'attack', label: 'Attack', min: 0.5, max: 200, step: 0.5, defaultValue: 10.0, unit: 'ms', decimals: 1 },
      { key: 'release', label: 'Release', min: 10, max: 1000, step: 5, defaultValue: 120, unit: 'ms', decimals: 0 },
      { key: 'makeup', label: 'Makeup', min: -12, max: 24, step: 0.2, defaultValue: 2.0, unit: 'dB', decimals: 1 },
      { key: 'scHpf', label: 'SC HPF', min: 20, max: 400, step: 5, defaultValue: 20, unit: 'Hz', decimals: 0 },
      { key: 'mix', label: 'Mix', min: 0, max: 100, step: 1, defaultValue: 100, unit: '%', decimals: 0 },
    ],
  },
  {
    type: 'Expander',
    category: 'Dynamics',
    description: 'スレッショルド以下の微小信号やノイズフロアを滑らかに減衰させるダウンワード・エキスパンダー。',
    hasGrMeter: true,
    params: [
      { key: 'threshold', label: 'Threshold', min: -70, max: -5, step: 0.5, defaultValue: -36.0, unit: 'dB', decimals: 1 },
      { key: 'ratio', label: 'Ratio', min: 1.0, max: 10.0, step: 0.2, defaultValue: 2.0, unit: ':1', decimals: 1 },
      { key: 'knee', label: 'Knee', min: 0, max: 24, step: 0.5, defaultValue: 6.0, unit: 'dB', decimals: 1 },
      { key: 'range', label: 'Max Range', min: 0, max: 60, step: 1, defaultValue: 24, unit: 'dB', decimals: 0 },
      { key: 'attack', label: 'Attack', min: 0.5, max: 100, step: 0.5, defaultValue: 5.0, unit: 'ms', decimals: 1 },
      { key: 'release', label: 'Release', min: 10, max: 1000, step: 5, defaultValue: 120, unit: 'ms', decimals: 0 },
    ],
  },
  {
    type: 'Noise Gate',
    category: 'Dynamics',
    description: 'ヒステリシスとホールド時間によりチャタリングを防ぎつつ無音区間を遮断するノイズゲート。',
    hasGrMeter: true,
    params: [
      { key: 'threshold', label: 'Threshold', min: -80, max: 0, step: 0.5, defaultValue: -42.0, unit: 'dB', decimals: 1 },
      { key: 'hysteresis', label: 'Hysteresis', min: 0, max: 18, step: 0.5, defaultValue: 6.0, unit: 'dB', decimals: 1 },
      { key: 'hold', label: 'Hold', min: 0, max: 500, step: 5, defaultValue: 50, unit: 'ms', decimals: 0 },
      { key: 'attack', label: 'Attack', min: 0.2, max: 100, step: 0.2, defaultValue: 2.0, unit: 'ms', decimals: 1 },
      { key: 'release', label: 'Release', min: 10, max: 1000, step: 5, defaultValue: 120, unit: 'ms', decimals: 0 },
      { key: 'range', label: 'Range', min: 0, max: 80, step: 1, defaultValue: 40, unit: 'dB', decimals: 0 },
    ],
  },
  {
    type: 'Auto Leveler',
    category: 'Dynamics',
    description: 'K-weighting準拠の音量監視でターゲットLUFSへ自動追従するラウドネス・レベラー（無音凍結ゲート付）。',
    hasGrMeter: true,
    params: [
      { key: 'target', label: 'Target', min: -30, max: -6, step: 0.5, defaultValue: -16.0, unit: 'LUFS', decimals: 1 },
      { key: 'speed', label: 'Response', min: 0.2, max: 5.0, step: 0.1, defaultValue: 1.2, unit: 's', decimals: 1 },
      { key: 'maxBoost', label: 'Max Boost', min: 0, max: 18, step: 0.5, defaultValue: 9.0, unit: 'dB', decimals: 1 },
      { key: 'maxCut', label: 'Max Cut', min: 0, max: 18, step: 0.5, defaultValue: 12.0, unit: 'dB', decimals: 1 },
      { key: 'gateThresh', label: 'Freeze Gate', min: -65, max: -20, step: 1, defaultValue: -48, unit: 'LUFS', decimals: 0 },
    ],
  },
  {
    type: 'Transient Shaper',
    category: 'Dynamics',
    description: 'アタック成分とサスティン成分を分離してパンチ感を調整。',
    hasGrMeter: true,
    params: [
      { key: 'attack', label: 'Attack', min: -100, max: 100, step: 2, defaultValue: 18, unit: '%', decimals: 0 },
      { key: 'sustain', label: 'Sustain', min: -100, max: 100, step: 2, defaultValue: -10, unit: '%', decimals: 0 },
      { key: 'mix', label: 'Mix', min: 0, max: 100, step: 1, defaultValue: 100, unit: '%', decimals: 0 },
    ],
  },

  // Saturation
  {
    type: 'Tube Simulator',
    category: 'Saturation',
    description: '2xオーバーサンプリング＋3回路切替（12AX7 Triode / EL34 Pentode / Class-A Warm）＆動的カソードサグ搭載の真空管シミュレーター。',
    params: [
      { key: 'circuit', label: 'Tube Circuit', min: 0, max: 2, step: 1, defaultValue: 0, unit: 'mode', options: ['12AX7 Triode', 'EL34 Pentode', 'Class-A Warm'] },
      { key: 'drive', label: 'Drive', min: 0, max: 100, step: 1, defaultValue: 24, unit: '%', decimals: 0 },
      { key: 'bias', label: 'Warmth Bias', min: -50, max: 50, step: 1, defaultValue: 12, unit: '%', decimals: 0 },
      { key: 'sag', label: 'Cathode Sag', min: 0, max: 100, step: 1, defaultValue: 20, unit: '%', decimals: 0 },
      { key: 'tone', label: 'Tone', min: -6, max: 6, step: 0.2, defaultValue: 0.8, unit: 'dB', decimals: 1 },
      { key: 'mix', label: 'Mix', min: 0, max: 100, step: 1, defaultValue: 65, unit: '%', decimals: 0 },
    ],
  },
  {
    type: 'Tape Saturation',
    category: 'Saturation',
    description: 'アナログ磁気テープの飽和特性と高域ロールオフを再現。',
    params: [
      { key: 'saturation', label: 'Saturation', min: 0, max: 100, step: 1, defaultValue: 28, unit: '%', decimals: 0 },
      { key: 'headBump', label: 'Head Bump', min: 0, max: 6, step: 0.2, defaultValue: 1.4, unit: 'dB', decimals: 1 },
      { key: 'hfRoll', label: 'HF Roll-off', min: 6000, max: 20000, step: 200, defaultValue: 15800, unit: 'Hz', decimals: 0 },
    ],
  },
  {
    type: 'Harmonic Distortion',
    category: 'Saturation',
    description: '2xオーバーサンプリングChebyshev多項式（2次〜5次倍音）を独立制御する高精度ハーモニック歪みジェネレーター。',
    params: [
      { key: 'drive', label: 'Input Drive', min: 0, max: 18, step: 0.2, defaultValue: 3.0, unit: 'dB', decimals: 1 },
      { key: 'h2', label: '2nd Harmonic', min: 0, max: 100, step: 1, defaultValue: 25, unit: '%', decimals: 0 },
      { key: 'h3', label: '3rd Harmonic', min: 0, max: 100, step: 1, defaultValue: 15, unit: '%', decimals: 0 },
      { key: 'h4', label: '4th Harmonic', min: 0, max: 100, step: 1, defaultValue: 0, unit: '%', decimals: 0 },
      { key: 'h5', label: '5th Harmonic', min: 0, max: 100, step: 1, defaultValue: 0, unit: '%', decimals: 0 },
      { key: 'mix', label: 'Mix', min: 0, max: 100, step: 1, defaultValue: 50, unit: '%', decimals: 0 },
    ],
  },
  {
    type: 'Hard Clipping',
    category: 'Saturation',
    description: '4xオーバーサンプリング・アンチエイリアシング対応のハード／ソフトニー・ピーククリッパー（非対称制御付）。',
    params: [
      { key: 'threshold', label: 'Threshold', min: -24, max: 0, step: 0.2, defaultValue: -3.0, unit: 'dBFS', decimals: 1 },
      { key: 'drive', label: 'Input Drive', min: 0, max: 24, step: 0.2, defaultValue: 3.0, unit: 'dB', decimals: 1 },
      { key: 'knee', label: 'Soft Knee', min: 0, max: 100, step: 1, defaultValue: 0, unit: '%', decimals: 0 },
      { key: 'asymmetry', label: 'Asymmetry', min: -50, max: 50, step: 1, defaultValue: 0, unit: '%', decimals: 0 },
      { key: 'output', label: 'Output Gain', min: -12, max: 6, step: 0.2, defaultValue: 0.0, unit: 'dB', decimals: 1 },
      { key: 'mix', label: 'Mix', min: 0, max: 100, step: 1, defaultValue: 100, unit: '%', decimals: 0 },
    ],
  },
  {
    type: 'Bass Extender',
    category: 'Saturation',
    description: 'ミッシング・ファンダメンタル心理音響理論に基づき、低域の倍音を合成して小型SPでも重低音感を拡張。',
    params: [
      { key: 'cutoff', label: 'Bass Cutoff', min: 40, max: 180, step: 2, defaultValue: 90, unit: 'Hz', decimals: 0 },
      { key: 'intensity', label: 'Harmonics', min: 0, max: 100, step: 1, defaultValue: 45, unit: '%', decimals: 0 },
      { key: 'subGain', label: 'Sub Level', min: -12, max: 12, step: 0.2, defaultValue: 0.0, unit: 'dB', decimals: 1 },
      { key: 'tightHpf', label: 'Subsonic HPF', min: 20, max: 80, step: 2, defaultValue: 28, unit: 'Hz', decimals: 0 },
    ],
  },
  {
    type: 'Multiband Saturation',
    category: 'Saturation',
    description: '位相整合LR4 3バンド分割（Low/Mid/High）で帯域別に歪み量とレベルを独立制御するマルチバンドサチュレーター。',
    params: [
      { key: 'xoverLow', label: 'Low X-Over', min: 80, max: 600, step: 10, defaultValue: 200, unit: 'Hz', decimals: 0 },
      { key: 'xoverHigh', label: 'High X-Over', min: 1000, max: 10000, step: 100, defaultValue: 3200, unit: 'Hz', decimals: 0 },
      { key: 'driveLow', label: 'Low Drive', min: 0, max: 100, step: 1, defaultValue: 25, unit: '%', decimals: 0 },
      { key: 'driveMid', label: 'Mid Drive', min: 0, max: 100, step: 1, defaultValue: 20, unit: '%', decimals: 0 },
      { key: 'driveHigh', label: 'High Drive', min: 0, max: 100, step: 1, defaultValue: 15, unit: '%', decimals: 0 },
      { key: 'gainLow', label: 'Low Gain', min: -12, max: 12, step: 0.2, defaultValue: 0.0, unit: 'dB', decimals: 1 },
      { key: 'gainMid', label: 'Mid Gain', min: -12, max: 12, step: 0.2, defaultValue: 0.0, unit: 'dB', decimals: 1 },
      { key: 'gainHigh', label: 'High Gain', min: -12, max: 12, step: 0.2, defaultValue: 0.0, unit: 'dB', decimals: 1 },
      { key: 'mix', label: 'Mix', min: 0, max: 100, step: 1, defaultValue: 100, unit: '%', decimals: 0 },
    ],
  },

  // Spatial
  {
    type: 'Crossfeed Matrix',
    category: 'Spatial',
    description: 'ヘッドホン再生時の左右分離感をスピーカー試聴に近い自然な音場へ補正。',
    params: [
      { key: 'feed', label: 'Crossfeed', min: 0, max: 100, step: 1, defaultValue: 35, unit: '%', decimals: 0 },
      { key: 'cutoff', label: 'LP Cutoff', min: 300, max: 2000, step: 20, defaultValue: 720, unit: 'Hz', decimals: 0 },
      { key: 'delay', label: 'ITD Delay', min: 0.1, max: 0.8, step: 0.05, defaultValue: 0.3, unit: 'ms', decimals: 2 },
    ],
  },
  {
    type: 'M/S Stereo Widener',
    category: 'Spatial',
    description: 'Mid/Sideバランス制御と低域モノラル化で音像の定位を維持したまま拡張。',
    params: [
      { key: 'width', label: 'Side Width', min: 0, max: 200, step: 2, defaultValue: 118, unit: '%', decimals: 0 },
      { key: 'bassMono', label: 'Bass Mono', min: 20, max: 250, step: 5, defaultValue: 90, unit: 'Hz', decimals: 0 },
      { key: 'center', label: 'Mid Gain', min: -6, max: 6, step: 0.2, defaultValue: 0.0, unit: 'dB', decimals: 1 },
    ],
  },
  {
    type: 'Stereo Blend',
    category: 'Spatial',
    description: 'ステレオ幅・M/Sバランス・等パワーパン・低域モノラル化を一体制御するステレオブレンド。',
    params: [
      { key: 'blend', label: 'Stereo Blend', min: 0, max: 200, step: 1, defaultValue: 100, unit: '%', decimals: 0 },
      { key: 'msBalance', label: 'M/S Balance', min: -100, max: 100, step: 1, defaultValue: 0, unit: '%', decimals: 0 },
      { key: 'pan', label: 'Equal-Power Pan', min: -100, max: 100, step: 1, defaultValue: 0, unit: '%', decimals: 0 },
      { key: 'bassMono', label: 'Bass Mono', min: 20, max: 250, step: 5, defaultValue: 20, unit: 'Hz', decimals: 0 },
    ],
  },
  {
    type: 'Crosstalk Cancellation',
    category: 'Spatial',
    description: 'RACE（再帰的アンビオフォニクス）方式でスピーカー再生時の左右クロストークを相殺し立体音場を拡大。',
    params: [
      { key: 'spanDeg', label: 'Speaker Span', min: 10, max: 60, step: 1, defaultValue: 30, unit: '°', decimals: 0 },
      { key: 'attenDb', label: 'Cancel Depth', min: -15, max: -1.5, step: 0.1, defaultValue: -4.5, unit: 'dB', decimals: 1 },
      { key: 'lowCut', label: 'Low Cutoff', min: 60, max: 500, step: 10, defaultValue: 150, unit: 'Hz', decimals: 0 },
      { key: 'highCut', label: 'High Cutoff', min: 2000, max: 14000, step: 200, defaultValue: 6000, unit: 'Hz', decimals: 0 },
      { key: 'mix', label: 'Mix', min: 0, max: 100, step: 1, defaultValue: 100, unit: '%', decimals: 0 },
    ],
  },

  // Reverb (Real-time Algorithmic FDN, Dattorro Plate, & Custom WAV IR Convolution)
  {
    type: 'FDN Reverb',
    category: 'Reverb',
    description: '8ch直交Hadamard帰還行列＋周波数依存ダンピングを備えた高精度アルゴリズムFDNリバーブ。',
    params: [
      { key: 'preDelay', label: 'Pre-Delay', min: 0, max: 120, step: 1, defaultValue: 14, unit: 'ms', decimals: 0 },
      { key: 'size', label: 'Room Size', min: 10, max: 100, step: 1, defaultValue: 55, unit: '%', decimals: 0 },
      { key: 'decay', label: 'Decay (RT60)', min: 0.2, max: 10.0, step: 0.1, defaultValue: 1.8, unit: 's', decimals: 1 },
      { key: 'damp', label: 'HF Damp', min: 1000, max: 18000, step: 200, defaultValue: 7600, unit: 'Hz', decimals: 0 },
      { key: 'lowCut', label: 'Low Cut', min: 20, max: 500, step: 10, defaultValue: 110, unit: 'Hz', decimals: 0 },
      { key: 'diffusion', label: 'Diffusion', min: 0, max: 100, step: 1, defaultValue: 68, unit: '%', decimals: 0 },
      { key: 'mod', label: 'Modulation', min: 0, max: 100, step: 1, defaultValue: 28, unit: '%', decimals: 0 },
      { key: 'width', label: 'Stereo Width', min: 0, max: 150, step: 2, defaultValue: 100, unit: '%', decimals: 0 },
      { key: 'mix', label: 'Wet Mix', min: 0, max: 100, step: 1, defaultValue: 20, unit: '%', decimals: 0 },
    ],
  },
  {
    type: 'Dattorro Plate Reverb',
    category: 'Reverb',
    description: 'Jon Dattorro (1997) 8の字タンク＋4段入力ディフューザーによる高密度プレート残響。',
    params: [
      { key: 'preDelay', label: 'Pre-Delay', min: 0, max: 120, step: 1, defaultValue: 18, unit: 'ms', decimals: 0 },
      { key: 'bandwidth', label: 'Input BW', min: 1500, max: 18000, step: 200, defaultValue: 9600, unit: 'Hz', decimals: 0 },
      { key: 'decay', label: 'Decay', min: 0.10, max: 0.95, step: 0.01, defaultValue: 0.72, unit: '', decimals: 2 },
      { key: 'damping', label: 'Tank Damp', min: 1000, max: 16000, step: 200, defaultValue: 6200, unit: 'Hz', decimals: 0 },
      { key: 'modDepth', label: 'Tank Mod', min: 0, max: 100, step: 1, defaultValue: 42, unit: '%', decimals: 0 },
      { key: 'mix', label: 'Wet Mix', min: 0, max: 100, step: 1, defaultValue: 22, unit: '%', decimals: 0 },
    ],
  },
  {
    type: 'IR Reverb',
    category: 'Reverb',
    description: '任意の .wav インパルス応答を読み込んでリアルタイム畳み込み再生するIRコンボリューションリバーブ。',
    params: [
      { key: 'preDelay', label: 'Pre-Delay', min: 0, max: 150, step: 1, defaultValue: 0, unit: 'ms', decimals: 0 },
      { key: 'lowCut', label: 'Wet HPF', min: 20, max: 500, step: 10, defaultValue: 60, unit: 'Hz', decimals: 0 },
      { key: 'highCut', label: 'Wet LPF', min: 2000, max: 20000, step: 200, defaultValue: 16000, unit: 'Hz', decimals: 0 },
      { key: 'mix', label: 'Wet Mix', min: 0, max: 100, step: 1, defaultValue: 24, unit: '%', decimals: 0 },
    ],
  },
  {
    type: 'Studio Room Reverb',
    category: 'Reverb',
    description: '8ch Hadamard FDNエンジンによる透明度の高いリアルタイム・スタジオ残響（パラメータ変更途切れ無し）。',
    params: [
      { key: 'size', label: 'Room Size', min: 10, max: 100, step: 1, defaultValue: 38, unit: '%', decimals: 0 },
      { key: 'decay', label: 'Decay', min: 0.2, max: 4.5, step: 0.1, defaultValue: 1.1, unit: 's', decimals: 1 },
      { key: 'damp', label: 'HF Damp', min: 2000, max: 18000, step: 200, defaultValue: 8400, unit: 'Hz', decimals: 0 },
      { key: 'mix', label: 'Wet Mix', min: 0, max: 60, step: 1, defaultValue: 14, unit: '%', decimals: 0 },
    ],
  },
  {
    type: 'Concert Hall',
    category: 'Reverb',
    description: '8ch Hadamard FDNエンジンによる豊かな拡散感と自然な減衰を持つクラシックホール残響。',
    params: [
      { key: 'preDelay', label: 'Pre-Delay', min: 0, max: 80, step: 1, defaultValue: 22, unit: 'ms', decimals: 0 },
      { key: 'decay', label: 'Decay', min: 0.8, max: 6.0, step: 0.1, defaultValue: 2.4, unit: 's', decimals: 1 },
      { key: 'mix', label: 'Wet Mix', min: 0, max: 60, step: 1, defaultValue: 18, unit: '%', decimals: 0 },
    ],
  },

  // Lo-Fi
  {
    type: 'Bit & Rate Reducer',
    category: 'Lo-Fi',
    description: '量子化ビット深度とサンプルレートを下げてヴィンテージサンプラー質感を生成。',
    params: [
      { key: 'bits', label: 'Bit Depth', min: 4, max: 24, step: 1, defaultValue: 12, unit: 'bit', decimals: 0 },
      { key: 'downsample', label: 'Rate Div', min: 1, max: 16, step: 1, defaultValue: 2, unit: 'x', decimals: 0 },
      { key: 'mix', label: 'Mix', min: 0, max: 100, step: 1, defaultValue: 40, unit: '%', decimals: 0 },
    ],
  },
  {
    type: 'Vinyl Texture',
    category: 'Lo-Fi',
    description: 'レコード盤の微細なワウフラッターと帯域制限を追加。',
    params: [
      { key: 'wear', label: 'Wear', min: 0, max: 100, step: 1, defaultValue: 25, unit: '%', decimals: 0 },
      { key: 'flutter', label: 'Flutter', min: 0, max: 100, step: 1, defaultValue: 18, unit: '%', decimals: 0 },
      { key: 'noise', label: 'Floor', min: -72, max: -24, step: 1, defaultValue: -54, unit: 'dB', decimals: 0 },
    ],
  },
  {
    type: 'Cassette Artifacts',
    category: 'Lo-Fi',
    description: 'カセットテープ特有のワウフラッター・ヒスノイズ・ドロップアウト・アジマスずれ・帯域制限・磁気飽和を統合再現。',
    params: [
      { key: 'wowFlutter', label: 'Wow & Flutter', min: 0, max: 100, step: 1, defaultValue: 35, unit: '%', decimals: 0 },
      { key: 'hiss', label: 'Tape Hiss', min: -84, max: -18, step: 1, defaultValue: -54, unit: 'dB', decimals: 0 },
      { key: 'dropouts', label: 'Dropouts', min: 0, max: 100, step: 1, defaultValue: 18, unit: '%', decimals: 0 },
      { key: 'azimuth', label: 'Azimuth Skew', min: -100, max: 100, step: 2, defaultValue: 12, unit: 'µs', decimals: 0 },
      { key: 'bandwidth', label: 'Bandwidth', min: 3500, max: 18000, step: 100, defaultValue: 11500, unit: 'Hz', decimals: 0 },
      { key: 'saturation', label: 'Tape Sat', min: 0, max: 100, step: 1, defaultValue: 32, unit: '%', decimals: 0 },
      { key: 'mix', label: 'Mix', min: 0, max: 100, step: 1, defaultValue: 100, unit: '%', decimals: 0 },
    ],
  },
  {
    type: 'Noise Blender',
    category: 'Lo-Fi',
    description: 'White / Pink / Brown / Blue 4色ノイズを帯域フィルタ・ステレオ幅制御付きで信号へブレンド。',
    params: [
      { key: 'color', label: 'Noise Color', min: 0, max: 3, step: 1, defaultValue: 1, unit: 'mode', options: ['White', 'Pink', 'Brown', 'Blue'] },
      { key: 'level', label: 'Noise Level', min: -80, max: -6, step: 1, defaultValue: -42, unit: 'dB', decimals: 0 },
      { key: 'stereoWidth', label: 'Stereo Width', min: 0, max: 100, step: 1, defaultValue: 85, unit: '%', decimals: 0 },
      { key: 'lowCut', label: 'Low Cut', min: 20, max: 2000, step: 10, defaultValue: 40, unit: 'Hz', decimals: 0 },
      { key: 'highCut', label: 'High Cut', min: 1000, max: 20000, step: 100, defaultValue: 14000, unit: 'Hz', decimals: 0 },
      { key: 'dryLevel', label: 'Dry Through', min: 0, max: 100, step: 1, defaultValue: 100, unit: '%', decimals: 0 },
    ],
  },
  {
    type: 'Hum Generator',
    category: 'Lo-Fi',
    description: '50/60 Hz 商用電源ハム基音＋奇数・偶数高調波バズを付与するアナログ電源ノイズジェネレーター。',
    params: [
      { key: 'mains', label: 'Mains Freq', min: 0, max: 1, step: 1, defaultValue: 1, unit: 'mode', options: ['50 Hz', '60 Hz'] },
      { key: 'level', label: 'Hum Level', min: -80, max: -12, step: 1, defaultValue: -48, unit: 'dB', decimals: 0 },
      { key: 'buzz', label: 'Harmonic Buzz', min: 0, max: 100, step: 1, defaultValue: 35, unit: '%', decimals: 0 },
      { key: 'stereoSpread', label: 'L/R Phase', min: 0, max: 100, step: 1, defaultValue: 20, unit: '%', decimals: 0 },
      { key: 'dryLevel', label: 'Dry Through', min: 0, max: 100, step: 1, defaultValue: 100, unit: '%', decimals: 0 },
    ],
  },
  {
    type: 'Simple Jitter',
    category: 'Lo-Fi',
    description: '分数サンプル3次補間ディレイによるデジタルクロック・ジッター（正弦＋ランダム位相揺らぎ）シミュレーター。',
    params: [
      { key: 'amountUs', label: 'Jitter Depth', min: 0, max: 500, step: 5, defaultValue: 60, unit: 'µs', decimals: 0 },
      { key: 'rateHz', label: 'Mod Rate', min: 1, max: 2000, step: 5, defaultValue: 180, unit: 'Hz', decimals: 0 },
      { key: 'randomPct', label: 'Randomness', min: 0, max: 100, step: 1, defaultValue: 40, unit: '%', decimals: 0 },
      { key: 'mix', label: 'Mix', min: 0, max: 100, step: 1, defaultValue: 100, unit: '%', decimals: 0 },
    ],
  },
  {
    type: 'Digital Error Emulator',
    category: 'Lo-Fi',
    description: 'パケット欠落・サンプルホールド・ビット反転などのデジタル伝送／CD読取エラーを再現。',
    params: [
      { key: 'mode', label: 'Error Mode', min: 0, max: 2, step: 1, defaultValue: 0, unit: 'mode', options: ['Sample Hold', 'Zero Drop', 'Bit Flip'] },
      { key: 'errorRate', label: 'Error Rate', min: 0, max: 100, step: 1, defaultValue: 18, unit: '%', decimals: 0 },
      { key: 'burstMs', label: 'Burst Length', min: 0.2, max: 40, step: 0.2, defaultValue: 4.0, unit: 'ms', decimals: 1 },
      { key: 'mix', label: 'Mix', min: 0, max: 100, step: 1, defaultValue: 100, unit: '%', decimals: 0 },
    ],
  },
  {
    type: 'AM/FM/Shortwave Radio',
    category: 'Lo-Fi',
    description: 'AM中波・FMモノラル・短波（SW）の帯域制限・電離層フェージング・同調ドリフト・空電ノイズをシミュレート。',
    params: [
      { key: 'band', label: 'Radio Band', min: 0, max: 2, step: 1, defaultValue: 0, unit: 'mode', options: ['AM (MW)', 'FM Mono', 'Shortwave'] },
      { key: 'tuningDrift', label: 'Detune / Drift', min: 0, max: 100, step: 1, defaultValue: 22, unit: '%', decimals: 0 },
      { key: 'staticNoise', label: 'Static Noise', min: 0, max: 100, step: 1, defaultValue: 25, unit: '%', decimals: 0 },
      { key: 'fading', label: 'Signal Fading', min: 0, max: 100, step: 1, defaultValue: 30, unit: '%', decimals: 0 },
      { key: 'bandwidth', label: 'IF Bandwidth', min: 1500, max: 15000, step: 100, defaultValue: 4200, unit: 'Hz', decimals: 0 },
      { key: 'mix', label: 'Mix', min: 0, max: 100, step: 1, defaultValue: 100, unit: '%', decimals: 0 },
    ],
  },
  {
    type: 'Dither & Noise Shaper',
    category: 'Lo-Fi',
    description: 'TPDFディザ＋1次／F-Weighted聴感重み付けノイズシェーピング対応の語長リダクション・量子化プロセッサ。',
    params: [
      { key: 'bitDepth', label: 'Bit Depth', min: 4, max: 24, step: 1, defaultValue: 16, unit: 'bit', decimals: 0 },
      { key: 'shaping', label: 'Noise Shaping', min: 0, max: 2, step: 1, defaultValue: 2, unit: 'mode', options: ['None', '1st Order', 'F-Weighted'] },
      { key: 'ditherAmt', label: 'TPDF Dither', min: 0, max: 100, step: 1, defaultValue: 100, unit: '%', decimals: 0 },
    ],
  },

  // Analyzer
  {
    type: 'LUFS Loudness Meter',
    category: 'Analyzer',
    description: 'ITU-R BS.1770-4 / EBU R128 AudioWorklet計測（400msゲーティングIntegrated LUFS / LRA / 4x True Peak）。',
    params: [
      { key: 'target', label: 'Target', min: -24, max: -6, step: 0.5, defaultValue: -14.0, unit: 'LUFS', decimals: 1 },
      { key: 'window', label: 'ST Window', min: 1, max: 10, step: 1, defaultValue: 3, unit: 's', decimals: 0 },
    ],
  },
  {
    type: 'Phase Correlation',
    category: 'Analyzer',
    description: 'ステレオ位相差とモノラル互換性をリアルタイム監視。',
    params: [
      { key: 'smoothing', label: 'Smoothing', min: 10, max: 500, step: 10, defaultValue: 120, unit: 'ms', decimals: 0 },
    ],
  },
  {
    type: 'Stereo Meter',
    category: 'Analyzer',
    description: 'ゴニオメーター（Lissajousベクトルスコープ）＋L/Rバランス・ステレオ広がり可視化。',
    params: [
      { key: 'scale', label: 'Gain Scale', min: 50, max: 300, step: 10, defaultValue: 100, unit: '%', decimals: 0 },
      { key: 'persistence', label: 'Decay', min: 10, max: 95, step: 5, defaultValue: 65, unit: '%', decimals: 0 },
    ],
  },
  {
    type: 'Oscilloscope',
    category: 'Analyzer',
    description: '立ち上がりゼロクロス・トリガー付きL/R 2chリアルタイム波形オシロスコープ。',
    params: [
      { key: 'timebase', label: 'Window', min: 2, max: 40, step: 1, defaultValue: 12, unit: 'ms', decimals: 0 },
      { key: 'gain', label: 'V-Scale', min: 50, max: 400, step: 10, defaultValue: 100, unit: '%', decimals: 0 },
    ],
  },
  {
    type: 'Spectrum Analyzer',
    category: 'Analyzer',
    description: '対数周波数FFTスペクトラムアナライザー（DSP処理前 Before / 処理後 After の重ね合わせ比較対応）。',
    params: [
      { key: 'smoothing', label: 'Smoothing', min: 0, max: 95, step: 5, defaultValue: 75, unit: '%', decimals: 0 },
      { key: 'showBefore', label: 'Before Overlay', min: 0, max: 1, step: 1, defaultValue: 1, unit: 'sw', decimals: 0 },
      { key: 'peakHold', label: 'Peak Hold', min: 0, max: 1, step: 1, defaultValue: 1, unit: 'sw', decimals: 0 },
    ],
  },

  // Basics
  {
    type: 'Subsonic HPF / LPF',
    category: 'Basics',
    description: '超低域の不要なDC/ランブル成分と超高域ノイズをシャープにカット。',
    params: [
      { key: 'hpf', label: 'HPF Freq', min: 15, max: 160, step: 1, defaultValue: 24, unit: 'Hz', decimals: 0 },
      { key: 'lpf', label: 'LPF Freq', min: 8000, max: 22000, step: 200, defaultValue: 20000, unit: 'Hz', decimals: 0 },
    ],
  },
  {
    type: 'Tilt Tone Control',
    category: 'Basics',
    description: '1kHzを支点に全帯域の明暗バランスを単一操作で滑らかに傾斜調整。',
    params: [
      { key: 'tilt', label: 'Tilt', min: -6, max: 6, step: 0.2, defaultValue: 0.0, unit: 'dB', decimals: 1 },
      { key: 'pivot', label: 'Pivot', min: 300, max: 3000, step: 50, defaultValue: 1000, unit: 'Hz', decimals: 0 },
    ],
  },
  {
    type: 'DC Offset',
    category: 'Basics',
    description: '2次Butterworth DCブロッカーで直流成分を除去、またはL/R手動DCバイアスを付与。',
    params: [
      { key: 'removeDc', label: 'DC Blocker', min: 0, max: 1, step: 1, defaultValue: 1, unit: 'sw', decimals: 0 },
      { key: 'hpfHz', label: 'Blocker Cutoff', min: 2, max: 40, step: 1, defaultValue: 10, unit: 'Hz', decimals: 0 },
      { key: 'offsetL', label: 'Manual Bias L', min: -50, max: 50, step: 1, defaultValue: 0, unit: '%', decimals: 0 },
      { key: 'offsetR', label: 'Manual Bias R', min: -50, max: 50, step: 1, defaultValue: 0, unit: '%', decimals: 0 },
    ],
  },
  {
    type: 'Matrix',
    category: 'Basics',
    description: 'L/R 2×2ルーティング行列で左右入替・モノ合成・位相反転・クロストーク混合を自由設定。',
    params: [
      { key: 'll', label: 'L → L', min: -200, max: 200, step: 1, defaultValue: 100, unit: '%', decimals: 0 },
      { key: 'lr', label: 'R → L', min: -200, max: 200, step: 1, defaultValue: 0, unit: '%', decimals: 0 },
      { key: 'rl', label: 'L → R', min: -200, max: 200, step: 1, defaultValue: 0, unit: '%', decimals: 0 },
      { key: 'rr', label: 'R → R', min: -200, max: 200, step: 1, defaultValue: 100, unit: '%', decimals: 0 },
      { key: 'trim', label: 'Output Trim', min: -12, max: 12, step: 0.2, defaultValue: 0.0, unit: 'dB', decimals: 1 },
    ],
  },
  {
    type: 'Loudness Equalizer',
    category: 'Basics',
    description: 'ISO 226:2003 等ラウドネス曲線に基づき、小音量再生時の低域・高域の聴感低下を自動補正。',
    params: [
      { key: 'levelDb', label: 'Listening Level', min: -40, max: 10, step: 0.5, defaultValue: -15.0, unit: 'dB', decimals: 1 },
      { key: 'amount', label: 'Compensation', min: 0, max: 100, step: 1, defaultValue: 100, unit: '%', decimals: 0 },
      { key: 'bassWeight', label: 'Bass Weight', min: 0, max: 150, step: 1, defaultValue: 100, unit: '%', decimals: 0 },
      { key: 'trebleWeight', label: 'Treble Weight', min: 0, max: 150, step: 1, defaultValue: 100, unit: '%', decimals: 0 },
    ],
  },
  {
    type: '15Band GEQ',
    category: 'Basics',
    description: 'ISO 2/3オクターブ間隔（25 Hz〜16 kHz）コンスタントQ・15バンドグラフィックイコライザー。',
    params: GEQ15_PARAMS,
  },

  // Delay
  {
    type: 'Precision Stereo Delay',
    category: 'Delay',
    description: 'L/R独立ミリ秒ディレイとクロスフィードバックによる空間エコー。',
    params: [
      { key: 'timeL', label: 'Delay L', min: 1, max: 800, step: 1, defaultValue: 140, unit: 'ms', decimals: 0 },
      { key: 'timeR', label: 'Delay R', min: 1, max: 800, step: 1, defaultValue: 210, unit: 'ms', decimals: 0 },
      { key: 'feedback', label: 'Feedback', min: 0, max: 85, step: 1, defaultValue: 22, unit: '%', decimals: 0 },
      { key: 'crossFeed', label: 'Cross Feed', min: 0, max: 100, step: 1, defaultValue: 25, unit: '%', decimals: 0 },
      { key: 'mix', label: 'Mix', min: 0, max: 60, step: 1, defaultValue: 15, unit: '%', decimals: 0 },
    ],
  },
  {
    type: 'Time Alignment',
    category: 'Delay',
    description: 'サブミリ秒補間＋整数サンプル遅延＋位相反転によるスピーカー／ドライバ間タイムアライメント補正。',
    params: [
      { key: 'delayL', label: 'Delay L', min: 0, max: 50, step: 0.05, defaultValue: 0.0, unit: 'ms', decimals: 2 },
      { key: 'delayR', label: 'Delay R', min: 0, max: 50, step: 0.05, defaultValue: 0.0, unit: 'ms', decimals: 2 },
      { key: 'samplesL', label: 'Fine Samples L', min: -200, max: 200, step: 1, defaultValue: 0, unit: 'smp', decimals: 0 },
      { key: 'samplesR', label: 'Fine Samples R', min: -200, max: 200, step: 1, defaultValue: 0, unit: 'smp', decimals: 0 },
      { key: 'invertL', label: 'Invert L Phase', min: 0, max: 1, step: 1, defaultValue: 0, unit: 'φ', decimals: 0 },
      { key: 'invertR', label: 'Invert R Phase', min: 0, max: 1, step: 1, defaultValue: 0, unit: 'φ', decimals: 0 },
    ],
  },
  {
    type: 'Group Delay EQ',
    category: 'Delay',
    description: '振幅特性を0.00 dBフラットに保ったまま最大3セクション×4段の2次オールパスで位相・群遅延を精密補正。',
    params: [
      { key: 'f1', label: 'Sec 1 Freq', min: 20, max: 12000, step: 10, defaultValue: 120, unit: 'Hz', decimals: 0 },
      { key: 'q1', label: 'Sec 1 Q', min: 0.3, max: 10.0, step: 0.1, defaultValue: 1.5, unit: '', decimals: 1 },
      { key: 's1', label: 'Sec 1 Stages', min: 0, max: 4, step: 1, defaultValue: 1, unit: 'stg', decimals: 0 },
      { key: 'f2', label: 'Sec 2 Freq', min: 20, max: 12000, step: 10, defaultValue: 800, unit: 'Hz', decimals: 0 },
      { key: 'q2', label: 'Sec 2 Q', min: 0.3, max: 10.0, step: 0.1, defaultValue: 1.2, unit: '', decimals: 1 },
      { key: 's2', label: 'Sec 2 Stages', min: 0, max: 4, step: 1, defaultValue: 0, unit: 'stg', decimals: 0 },
      { key: 'f3', label: 'Sec 3 Freq', min: 20, max: 12000, step: 10, defaultValue: 3500, unit: 'Hz', decimals: 0 },
      { key: 'q3', label: 'Sec 3 Q', min: 0.3, max: 10.0, step: 0.1, defaultValue: 1.0, unit: '', decimals: 1 },
      { key: 's3', label: 'Sec 3 Stages', min: 0, max: 4, step: 1, defaultValue: 0, unit: 'stg', decimals: 0 },
    ],
  },

  // Modulation
  {
    type: 'Analog BBD Chorus',
    category: 'Modulation',
    description: 'BBD素子を模した温かみのあるステレオコーラス変調。',
    params: [
      { key: 'rate', label: 'Rate', min: 0.1, max: 5.0, step: 0.1, defaultValue: 0.8, unit: 'Hz', decimals: 1 },
      { key: 'depth', label: 'Depth', min: 0, max: 100, step: 1, defaultValue: 32, unit: '%', decimals: 0 },
      { key: 'mix', label: 'Mix', min: 0, max: 100, step: 1, defaultValue: 28, unit: '%', decimals: 0 },
    ],
  },
  {
    type: 'Flanger',
    category: 'Modulation',
    description: '3次補間ショートディレイ＋正負フィードバックによるジェット・コムフィルタ変調フランジャー。',
    params: [
      { key: 'baseDelay', label: 'Base Delay', min: 0.2, max: 10.0, step: 0.1, defaultValue: 1.8, unit: 'ms', decimals: 1 },
      { key: 'depth', label: 'Mod Depth', min: 0.0, max: 8.0, step: 0.1, defaultValue: 1.4, unit: 'ms', decimals: 1 },
      { key: 'rate', label: 'LFO Rate', min: 0.05, max: 8.0, step: 0.05, defaultValue: 0.35, unit: 'Hz', decimals: 2 },
      { key: 'feedback', label: 'Feedback', min: -95, max: 95, step: 1, defaultValue: 45, unit: '%', decimals: 0 },
      { key: 'stereoPhase', label: 'Stereo Phase', min: 0, max: 180, step: 5, defaultValue: 90, unit: '°', decimals: 0 },
      { key: 'mix', label: 'Mix', min: 0, max: 100, step: 1, defaultValue: 50, unit: '%', decimals: 0 },
    ],
  },
  {
    type: 'Phaser',
    category: 'Modulation',
    description: '2〜12段カスケード1次オールパス＋対数スイープLFOによる多段フェイザー。',
    params: [
      { key: 'stages', label: 'Allpass Stages', min: 2, max: 12, step: 2, defaultValue: 6, unit: 'stg', decimals: 0 },
      { key: 'rate', label: 'LFO Rate', min: 0.05, max: 8.0, step: 0.05, defaultValue: 0.45, unit: 'Hz', decimals: 2 },
      { key: 'minFreq', label: 'Min Freq', min: 40, max: 2000, step: 10, defaultValue: 220, unit: 'Hz', decimals: 0 },
      { key: 'maxFreq', label: 'Max Freq', min: 300, max: 12000, step: 50, defaultValue: 2800, unit: 'Hz', decimals: 0 },
      { key: 'feedback', label: 'Feedback', min: -90, max: 90, step: 1, defaultValue: 45, unit: '%', decimals: 0 },
      { key: 'stereoPhase', label: 'Stereo Phase', min: 0, max: 180, step: 5, defaultValue: 90, unit: '°', decimals: 0 },
      { key: 'mix', label: 'Mix', min: 0, max: 100, step: 1, defaultValue: 50, unit: '%', decimals: 0 },
    ],
  },
  {
    type: 'Tremolo',
    category: 'Modulation',
    description: '波形選択（Sine/Triangle/Square）・対称性・ステレオ位相差を備えた振幅変調トレモロ。',
    params: [
      { key: 'rate', label: 'Rate', min: 0.1, max: 20.0, step: 0.1, defaultValue: 4.5, unit: 'Hz', decimals: 1 },
      { key: 'depth', label: 'Depth', min: 0, max: 100, step: 1, defaultValue: 55, unit: '%', decimals: 0 },
      { key: 'shape', label: 'LFO Shape', min: 0, max: 2, step: 1, defaultValue: 0, unit: 'mode', options: ['Sine', 'Triangle', 'Square'] },
      { key: 'stereoPhase', label: 'Stereo Phase', min: 0, max: 180, step: 5, defaultValue: 0, unit: '°', decimals: 0 },
      { key: 'symmetry', label: 'Symmetry', min: 10, max: 90, step: 1, defaultValue: 50, unit: '%', decimals: 0 },
    ],
  },
  {
    type: 'Auto Pan',
    category: 'Modulation',
    description: '等パワー（Constant-Power）パン則により音量を一定に保ちながら左右定位を自動スイープ。',
    params: [
      { key: 'rate', label: 'Rate', min: 0.05, max: 12.0, step: 0.05, defaultValue: 1.2, unit: 'Hz', decimals: 2 },
      { key: 'depth', label: 'Depth', min: 0, max: 100, step: 1, defaultValue: 70, unit: '%', decimals: 0 },
      { key: 'shape', label: 'LFO Shape', min: 0, max: 2, step: 1, defaultValue: 0, unit: 'mode', options: ['Sine', 'Triangle', 'Square'] },
      { key: 'width', label: 'Pan Width', min: 0, max: 100, step: 1, defaultValue: 100, unit: '%', decimals: 0 },
    ],
  },
  {
    type: 'Auto Filter',
    category: 'Modulation',
    description: 'Cytomic TPT ZDF状態変数フィルタ（LPF/BPF/HPF）をエンベロープフォロワー＋LFOで動的変調。',
    params: [
      { key: 'mode', label: 'Filter Mode', min: 0, max: 2, step: 1, defaultValue: 0, unit: 'mode', options: ['LPF', 'BPF', 'HPF'] },
      { key: 'cutoff', label: 'Base Cutoff', min: 60, max: 12000, step: 20, defaultValue: 900, unit: 'Hz', decimals: 0 },
      { key: 'resonance', label: 'Resonance', min: 0.5, max: 12.0, step: 0.1, defaultValue: 2.2, unit: 'Q', decimals: 1 },
      { key: 'envAmount', label: 'Env Amount', min: -100, max: 100, step: 2, defaultValue: 60, unit: '%', decimals: 0 },
      { key: 'lfoRate', label: 'LFO Rate', min: 0.05, max: 12.0, step: 0.05, defaultValue: 0.8, unit: 'Hz', decimals: 2 },
      { key: 'lfoDepth', label: 'LFO Depth', min: 0, max: 100, step: 1, defaultValue: 25, unit: '%', decimals: 0 },
      { key: 'attack', label: 'Env Attack', min: 1, max: 100, step: 1, defaultValue: 10, unit: 'ms', decimals: 0 },
      { key: 'release', label: 'Env Release', min: 20, max: 800, step: 10, defaultValue: 180, unit: 'ms', decimals: 0 },
      { key: 'mix', label: 'Mix', min: 0, max: 100, step: 1, defaultValue: 100, unit: '%', decimals: 0 },
    ],
  },
  {
    type: 'Pitch Shifter',
    category: 'Modulation',
    description: 'デュアルグレインHannオーバーラップ加算＋3次分数ディレイによる±1オクターブ・ピッチシフター。',
    params: [
      { key: 'semitones', label: 'Semitones', min: -12, max: 12, step: 1, defaultValue: 0, unit: 'st', decimals: 0 },
      { key: 'cents', label: 'Fine Cents', min: -100, max: 100, step: 1, defaultValue: 0, unit: 'ct', decimals: 0 },
      { key: 'windowMs', label: 'Grain Size', min: 15, max: 80, step: 1, defaultValue: 32, unit: 'ms', decimals: 0 },
      { key: 'feedback', label: 'Feedback', min: 0, max: 60, step: 1, defaultValue: 0, unit: '%', decimals: 0 },
      { key: 'mix', label: 'Mix', min: 0, max: 100, step: 1, defaultValue: 100, unit: '%', decimals: 0 },
    ],
  },
  {
    type: 'Frequency Shifter',
    category: 'Modulation',
    description: '8極IIRヒルベルト変換による単側波帯（SSB）Bode式フリーケンシーシフター（Up / Down / Dual）。',
    params: [
      { key: 'shiftHz', label: 'Shift Freq', min: -500, max: 500, step: 1, defaultValue: 10, unit: 'Hz', decimals: 0 },
      { key: 'fineHz', label: 'Fine Shift', min: -10, max: 10, step: 0.1, defaultValue: 0.0, unit: 'Hz', decimals: 1 },
      { key: 'sideband', label: 'Sideband', min: 0, max: 2, step: 1, defaultValue: 0, unit: 'mode', options: ['Up (+Δf)', 'Down (-Δf)', 'Dual (±Δf)'] },
      { key: 'mix', label: 'Mix', min: 0, max: 100, step: 1, defaultValue: 100, unit: '%', decimals: 0 },
    ],
  },

  // Resonator
  {
    type: 'Harmonic Exciter',
    category: 'Resonator',
    description: '高域の倍音成分を精密に合成して空気感と輪郭を強調。',
    params: [
      { key: 'freq', label: 'Cutoff', min: 2000, max: 12000, step: 100, defaultValue: 4800, unit: 'Hz', decimals: 0 },
      { key: 'harmonics', label: 'Harmonics', min: 0, max: 100, step: 1, defaultValue: 26, unit: '%', decimals: 0 },
      { key: 'mix', label: 'Mix', min: 0, max: 100, step: 1, defaultValue: 30, unit: '%', decimals: 0 },
    ],
  },
  {
    type: 'Comb Resonator',
    category: 'Resonator',
    description: 'チューニング可能な分数ディレイ＋ダンピング帰還コムフィルタで共鳴ピークや金属的レゾナンスを付加。',
    params: [
      { key: 'freqHz', label: 'Resonance Freq', min: 30, max: 2400, step: 1, defaultValue: 220, unit: 'Hz', decimals: 0 },
      { key: 'resonance', label: 'Feedback', min: -95, max: 95, step: 1, defaultValue: 62, unit: '%', decimals: 0 },
      { key: 'damping', label: 'HF Damping', min: 400, max: 18000, step: 100, defaultValue: 5400, unit: 'Hz', decimals: 0 },
      { key: 'mix', label: 'Mix', min: 0, max: 100, step: 1, defaultValue: 35, unit: '%', decimals: 0 },
    ],
  },

  // Restoration
  {
    type: 'De-Harshness Dynamic',
    category: 'Restoration',
    description: '2kHz〜6kHzの耳障りな歯擦音・共振ピークのみを動的に抑制。',
    hasGrMeter: true,
    params: [
      { key: 'center', label: 'Center', min: 1800, max: 8000, step: 100, defaultValue: 3600, unit: 'Hz', decimals: 0 },
      { key: 'amount', label: 'Reduction', min: 0, max: 12, step: 0.2, defaultValue: 3.5, unit: 'dB', decimals: 1 },
    ],
  },
  {
    type: 'Hum Remover',
    category: 'Restoration',
    description: '50/60 Hz電源ハム基音＋最大10次高調波を急峻なコムノッチフィルタで精密除去。',
    params: [
      { key: 'mains', label: 'Mains Freq', min: 0, max: 1, step: 1, defaultValue: 1, unit: 'mode', options: ['50 Hz', '60 Hz'] },
      { key: 'fine', label: 'Fine Tune', min: -2.0, max: 2.0, step: 0.05, defaultValue: 0.0, unit: 'Hz', decimals: 2 },
      { key: 'harmonics', label: 'Harmonics', min: 1, max: 10, step: 1, defaultValue: 6, unit: '', decimals: 0 },
      { key: 'q', label: 'Notch Q', min: 10, max: 80, step: 1, defaultValue: 35, unit: '', decimals: 0 },
      { key: 'depth', label: 'Depth', min: 0, max: 100, step: 1, defaultValue: 100, unit: '%', decimals: 0 },
    ],
  },
  {
    type: 'Click Remover',
    category: 'Restoration',
    description: '2次イノベーション検出＋ルックアヘッド3次Hermite補間でプチノイズ・スクラッチをリアルタイム修復。',
    hasGrMeter: true,
    params: [
      { key: 'sensitivity', label: 'Sensitivity', min: 0, max: 100, step: 1, defaultValue: 60, unit: '%', decimals: 0 },
      { key: 'maxWidth', label: 'Max Width', min: 1, max: 16, step: 1, defaultValue: 8, unit: 'smp', decimals: 0 },
      { key: 'strength', label: 'Strength', min: 0, max: 100, step: 1, defaultValue: 100, unit: '%', decimals: 0 },
    ],
  },
  {
    type: 'Clip Restorer',
    category: 'Restoration',
    description: '飽和して平坦化したクリップ波形を検出し、3次Hermite曲線でピーク頂点を再構築するデクリッパー。',
    hasGrMeter: true,
    params: [
      { key: 'threshold', label: 'Clip Thresh', min: -6.0, max: 0.0, step: 0.1, defaultValue: -0.5, unit: 'dB', decimals: 1 },
      { key: 'headroom', label: 'Headroom', min: 0.0, max: 6.0, step: 0.2, defaultValue: 3.0, unit: 'dB', decimals: 1 },
      { key: 'strength', label: 'Strength', min: 0, max: 100, step: 1, defaultValue: 100, unit: '%', decimals: 0 },
    ],
  },
  {
    type: 'Noise Reduction',
    category: 'Restoration',
    description: '512pt Hann 75%オーバーラップSTFT Wienerフィルタで定常バックグラウンドノイズを抑圧。',
    hasGrMeter: true,
    params: [
      { key: 'threshold', label: 'Noise Floor', min: -75, max: -10, step: 1, defaultValue: -42, unit: 'dB', decimals: 0 },
      { key: 'reduction', label: 'Max Reduction', min: 0, max: 36, step: 1, defaultValue: 14, unit: 'dB', decimals: 0 },
      { key: 'smoothing', label: 'Smoothing', min: 0, max: 95, step: 1, defaultValue: 60, unit: '%', decimals: 0 },
      { key: 'tilt', label: 'Spectral Tilt', min: -6, max: 6, step: 0.2, defaultValue: 0.0, unit: 'dB', decimals: 1 },
    ],
  },

  // Control
  {
    type: 'Channel Trim & Balance',
    category: 'Control',
    description: '最終段のL/R出力バランス微調整と位相反転コントロール。',
    params: [
      { key: 'trim', label: 'Output Trim', min: -12, max: 6, step: 0.1, defaultValue: 0.0, unit: 'dB', decimals: 1 },
      { key: 'balance', label: 'L/R Balance', min: -100, max: 100, step: 1, defaultValue: 0, unit: '%', decimals: 0 },
      { key: 'invertL', label: 'Invert L Phase', min: 0, max: 1, step: 1, defaultValue: 0, unit: 'φ', decimals: 0 },
      { key: 'invertR', label: 'Invert R Phase', min: 0, max: 1, step: 1, defaultValue: 0, unit: 'φ', decimals: 0 },
    ],
  },
  {
    type: 'Polarity & Channel Utility',
    category: 'Control',
    description: 'Stereo / Swap L-R / Mono Sum / Mid Only / Side Only のルーティング切替とL/R個別ミュート・位相反転。',
    params: [
      { key: 'route', label: 'Routing Mode', min: 0, max: 4, step: 1, defaultValue: 0, unit: 'mode', options: ['Stereo', 'Swap L/R', 'Mono Sum', 'Mid Only', 'Side Only'] },
      { key: 'muteL', label: 'Mute L', min: 0, max: 1, step: 1, defaultValue: 0, unit: 'sw', decimals: 0 },
      { key: 'muteR', label: 'Mute R', min: 0, max: 1, step: 1, defaultValue: 0, unit: 'sw', decimals: 0 },
      { key: 'invertL', label: 'Invert L Phase', min: 0, max: 1, step: 1, defaultValue: 0, unit: 'φ', decimals: 0 },
      { key: 'invertR', label: 'Invert R Phase', min: 0, max: 1, step: 1, defaultValue: 0, unit: 'φ', decimals: 0 },
    ],
  },

  // Other
  {
    type: 'Oscillator',
    category: 'Other',
    description: 'PolyBLEP帯域制限オシレーター（Sine / Triangle / Saw / Square）。テスト信号注入やL/R位相差チェックに最適。',
    params: [
      { key: 'waveform', label: 'Waveform', min: 0, max: 3, step: 1, defaultValue: 0, unit: 'mode', options: ['Sine', 'Triangle', 'Sawtooth', 'Square'] },
      { key: 'freqHz', label: 'Frequency', min: 20, max: 18000, step: 1, defaultValue: 440, unit: 'Hz', decimals: 0 },
      { key: 'levelDb', label: 'Level', min: -60, max: 0, step: 0.5, defaultValue: -18.0, unit: 'dBFS', decimals: 1 },
      { key: 'phaseOffset', label: 'R Phase Offset', min: 0, max: 180, step: 5, defaultValue: 0, unit: '°', decimals: 0 },
      { key: 'mix', label: 'Mix (Dry→Osc)', min: 0, max: 100, step: 1, defaultValue: 50, unit: '%', decimals: 0 },
    ],
  },
];

export function getFxDefinition(type: string): FxDefinition | undefined {
  return FX_CATALOG.find((item) => item.type === type);
}

export function createFxModuleFromType(type: string, overrides?: Partial<FxModuleState>): FxModuleState {
  const def = getFxDefinition(type);
  const params: Record<string, number> = {};
  if (def) {
    for (const p of def.params) {
      params[p.key] = p.defaultValue;
    }
  }
  const base: FxModuleState = {
    id: `fx_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    type,
    enabled: true,
    locked: false,
    expanded: type !== 'Section',
    params,
  };
  if (type === 'Section') {
    base.sectionLabel = 'Section';
  }
  return {
    ...base,
    ...overrides,
  };
}

export interface ResolvedFxModuleState {
  module: FxModuleState;
  isSection: boolean;
  sectionOwnerId: string | null;
  sectionBypassed: boolean;
  effectivelyEnabled: boolean;
  /** For Section headers: number of child modules belonging to this Section */
  sectionChildCount: number;
  /** 1-based ordinal among same-type modules when totalOfType > 1 */
  instanceOrdinal: number;
  totalOfType: number;
}

/**
 * Resolves Section grouping & effective bypass status across the ordered pipeline.
 * Matches Frieve EffeTune's Section semantics: a Section header controls all subsequent
 * non-Section modules until the next Section header.
 */
export function resolveEffectiveModuleStates(modules: FxModuleState[]): ResolvedFxModuleState[] {
  const typeTotals = new Map<string, number>();
  for (const m of modules) {
    typeTotals.set(m.type, (typeTotals.get(m.type) ?? 0) + 1);
  }
  const typeSeen = new Map<string, number>();

  let currentSectionId: string | null = null;
  let currentSectionEnabled = true;

  const resolved: ResolvedFxModuleState[] = modules.map((mod) => {
    const ord = (typeSeen.get(mod.type) ?? 0) + 1;
    typeSeen.set(mod.type, ord);
    const totalOfType = typeTotals.get(mod.type) ?? 1;

    if (mod.type === 'Section') {
      currentSectionId = mod.id;
      currentSectionEnabled = mod.enabled;
      return {
        module: mod,
        isSection: true,
        sectionOwnerId: null,
        sectionBypassed: false,
        effectivelyEnabled: false,
        sectionChildCount: 0,
        instanceOrdinal: ord,
        totalOfType,
      };
    }

    const sectionBypassed = currentSectionId !== null && !currentSectionEnabled;
    return {
      module: mod,
      isSection: false,
      sectionOwnerId: currentSectionId,
      sectionBypassed,
      effectivelyEnabled: mod.enabled && !sectionBypassed,
      sectionChildCount: 0,
      instanceOrdinal: ord,
      totalOfType,
    };
  });

  const countsBySection = new Map<string, number>();
  for (const r of resolved) {
    if (r.sectionOwnerId) {
      countsBySection.set(r.sectionOwnerId, (countsBySection.get(r.sectionOwnerId) ?? 0) + 1);
    }
  }
  for (const r of resolved) {
    if (r.isSection) {
      r.sectionChildCount = countsBySection.get(r.module.id) ?? 0;
    }
  }

  return resolved;
}
