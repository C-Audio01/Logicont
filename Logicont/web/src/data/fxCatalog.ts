import type { FxCategory, FxDefinition, FxModuleState } from '../types/dsp';
import type { MultibandBandParams } from '../audio/dynamicsWorklets';

export const FX_CATEGORIES: FxCategory[] = [
  'All',
  'EQ',
  'Dynamics',
  'Saturation',
  'Spatial',
  'Reverb',
  'Delay',
  'Modulation',
  'Resonator',
  'Restoration',
  'Lo-Fi',
  'Analyzer',
  'Basics',
  'Control',
  'Other',
];

export const MULTIBAND_BAND_LABELS = ['B1 Sub', 'B2 Low', 'B3 Mid', 'B4 High', 'B5 Air'] as const;

export const GEQ15_LABELS = [
  '25', '40', '63', '100', '160',
  '250', '400', '630', '1k', '1.6k',
  '2.5k', '4k', '6.3k', '10k', '16k',
] as const;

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
  const xover: [number, number, number, number] = [
    params.crossover1 ?? params.xover1 ?? 120,
    params.crossover2 ?? params.xover2 ?? 500,
    params.crossover3 ?? params.xover3 ?? 2200,
    params.crossover4 ?? params.xover4 ?? 8000,
  ];
  const outputGainDb = params.outputGain ?? 0;
  const makeBand = (idx: number): MultibandBandParams => {
    const b = idx + 1;
    const defaultAtk = b <= 2 ? 20 : 10;
    const defaultRel = b <= 2 ? 180 : 120;
    return {
      threshold: params[`threshold[${idx}]`] ?? params[`b${b}_thresh`] ?? -18,
      ratio: params[`ratio[${idx}]`] ?? params[`b${b}_ratio`] ?? 2.5,
      attack: params[`attack[${idx}]`] ?? params[`b${b}_atk`] ?? defaultAtk,
      release: params[`release[${idx}]`] ?? params[`b${b}_rel`] ?? defaultRel,
      knee: params[`knee[${idx}]`] ?? params[`b${b}_knee`] ?? 6.0,
      gain: params[`gain[${idx}]`] ?? params[`b${b}_gain`] ?? 0.0,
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
  {
    "type": "Section",
    "category": "Control",
    "description": "Block header that toggles all following effect modules until the next Section.",
    "isControlSection": true,
    "params": [],
    "descriptionJa": "後続のエフェクトモジュール群を次のSectionまで一括ON/OFF制御するブロックヘッダー。"
  },
  {
    "type": "AnalogMeter",
    "category": "Analyzer",
    "description": "Passes audio through while exposing ballistic needle levels and, in Loudness mode, program loudness, loudness range, and true peak.",
    "params": [
      {
        "key": "mode",
        "label": "Mode",
        "min": 0,
        "max": 6,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "VU",
          "PPM",
          "RMS",
          "Sample Peak",
          "True Peak",
          "Loudness",
          "Custom"
        ]
      },
      {
        "key": "integration",
        "label": "Integration",
        "min": 0.05,
        "max": 3,
        "step": 0.05,
        "defaultValue": 0.3,
        "unit": "s",
        "decimals": 2
      },
      {
        "key": "attack",
        "label": "Attack",
        "min": 1,
        "max": 20,
        "step": 0.1,
        "defaultValue": 5,
        "unit": "ms",
        "decimals": 1
      },
      {
        "key": "release",
        "label": "Release",
        "min": 0.1,
        "max": 5,
        "step": 0.05,
        "defaultValue": 1.5,
        "unit": "s",
        "decimals": 2
      },
      {
        "key": "detector",
        "label": "Detector",
        "min": 0,
        "max": 3,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Average Rectified",
          "RMS",
          "Sample Peak",
          "True Peak"
        ]
      },
      {
        "key": "needleResponse",
        "label": "Needle Response",
        "min": 1,
        "max": 3000,
        "step": 1,
        "defaultValue": 300,
        "unit": "ms",
        "decimals": 0
      },
      {
        "key": "overshoot",
        "label": "Overshoot",
        "min": 0,
        "max": 25,
        "step": 0.1,
        "defaultValue": 1.25,
        "unit": "%",
        "decimals": 1
      }
    ],
    "descriptionJa": "音声を通過させながら、針の弾道応答レベルを表示します。Loudnessモードではプログラムラウドネス、ラウドネスレンジ、トゥルーピークを表示します。"
  },
  {
    "type": "ChromaSpiral",
    "category": "Analyzer",
    "description": "Passes audio through while exposing a high-resolution spectrum for note-and-octave display.",
    "params": [],
    "descriptionJa": "音声を通過させながら、音名・オクターブ表示用の高解像度スペクトラムを出力します。"
  },
  {
    "type": "LevelMeter",
    "category": "Analyzer",
    "description": "Passes audio through while exposing per-channel peak level, RMS level, and clipping.",
    "params": [],
    "descriptionJa": "音声を通過させながら、各チャンネルのピークレベル、RMSレベル、クリッピング状態を表示します。"
  },
  {
    "type": "NoteSpectrogram",
    "category": "Analyzer",
    "description": "Passes audio through while exposing pitch confidence and unrounded estimated cent offsets across the 88-key piano range.",
    "params": [
      {
        "key": "minimumMidi",
        "label": "Minimum Midi",
        "min": 21,
        "max": 108,
        "step": 1,
        "defaultValue": 28,
        "unit": "",
        "decimals": 0
      },
      {
        "key": "maximumMidi",
        "label": "Maximum Midi",
        "min": 21,
        "max": 108,
        "step": 1,
        "defaultValue": 91,
        "unit": "",
        "decimals": 0
      },
      {
        "key": "timbreEnabled",
        "label": "Timbre Enabled",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "chordKeyEnabled",
        "label": "Chord Key Enabled",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      }
    ],
    "descriptionJa": "音声を通過させながら、ピアノ88鍵域のピッチ確度およびセント単位のズレを表示します。"
  },
  {
    "type": "Oscilloscope",
    "category": "Analyzer",
    "description": "Passes audio through while exposing triggered or rolling waveform captures as sample points or minimum/maximum envelopes.",
    "params": [
      {
        "key": "displayTime",
        "label": "Display Time",
        "min": 0.001,
        "max": 10,
        "step": 0.01,
        "defaultValue": 0.01,
        "unit": "s",
        "decimals": 2
      },
      {
        "key": "triggerMode",
        "label": "Trigger Mode",
        "min": 0,
        "max": 2,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Auto",
          "Normal",
          "Off"
        ]
      },
      {
        "key": "triggerLevel",
        "label": "Trigger Level",
        "min": -1,
        "max": 1,
        "step": 0.05,
        "defaultValue": 0,
        "unit": "",
        "decimals": 2
      },
      {
        "key": "triggerEdge",
        "label": "Trigger Edge",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Rising",
          "Falling"
        ]
      },
      {
        "key": "holdoff",
        "label": "Holdoff",
        "min": 0.0001,
        "max": 0.01,
        "step": 0.0001,
        "defaultValue": 0.0001,
        "unit": "s",
        "decimals": 4
      },
      {
        "key": "displayLevel",
        "label": "Display Level",
        "min": -96,
        "max": 0,
        "step": 0.5,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "verticalOffset",
        "label": "Vertical Offset",
        "min": -1,
        "max": 1,
        "step": 0.05,
        "defaultValue": 0,
        "unit": "",
        "decimals": 2
      }
    ],
    "descriptionJa": "音声を通過させながら、トリガーまたはローリング方式で波形を表示します。"
  },
  {
    "type": "PitchMeter",
    "category": "Analyzer",
    "description": "Passes audio through while exposing one detected fundamental pitch, cents offset, confidence, and level.",
    "params": [
      {
        "key": "referenceA4",
        "label": "Reference A4",
        "min": 400,
        "max": 480,
        "step": 0.5,
        "defaultValue": 440,
        "unit": "",
        "decimals": 1
      },
      {
        "key": "minimumMidi",
        "label": "Minimum Midi",
        "min": 21,
        "max": 108,
        "step": 1,
        "defaultValue": 36,
        "unit": "",
        "decimals": 0
      },
      {
        "key": "maximumMidi",
        "label": "Maximum Midi",
        "min": 21,
        "max": 108,
        "step": 1,
        "defaultValue": 96,
        "unit": "",
        "decimals": 0
      }
    ],
    "descriptionJa": "音声を通過させながら、検出した基音のピッチ、セント誤差、確度、レベルを表示します。"
  },
  {
    "type": "RhythmAnalyzer",
    "category": "Analyzer",
    "description": "Passes audio through while exposing detected tempo, beat and onset events, a tempogram, and drum hits.",
    "params": [
      {
        "key": "minimumBpm",
        "label": "Minimum Bpm",
        "min": 40,
        "max": 192,
        "step": 0.5,
        "defaultValue": 40,
        "unit": "",
        "decimals": 1
      },
      {
        "key": "maximumBpm",
        "label": "Maximum Bpm",
        "min": 50,
        "max": 240,
        "step": 0.5,
        "defaultValue": 240,
        "unit": "",
        "decimals": 1
      },
      {
        "key": "metronomeClick",
        "label": "Metronome Click",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "displayMode",
        "label": "Display Mode",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "band",
          "drums"
        ]
      }
    ],
    "descriptionJa": "音声を通過させながら、検出したテンポ、ビート／オンセット、テンポグラム、ドラムヒットを表示します。"
  },
  {
    "type": "Spectrogram",
    "category": "Analyzer",
    "description": "Passes audio through while exposing log-frequency display intensities for each analysis step of a spectrogram.",
    "params": [
      {
        "key": "dBRange",
        "label": "D B Range",
        "min": -144,
        "max": -48,
        "step": 0.5,
        "defaultValue": -96,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "points",
        "label": "Points",
        "min": 8,
        "max": 14,
        "step": 1,
        "defaultValue": 12,
        "unit": "",
        "decimals": 0
      },
      {
        "key": "highQualityLog",
        "label": "High Quality Log",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      }
    ],
    "descriptionJa": "音声を通過させながら、対数周波数軸のスペクトログラムを時間経過に沿って表示します。"
  },
  {
    "type": "SpectrumAnalyzer",
    "category": "Analyzer",
    "description": "Passes audio through while exposing the spectrum as dBFS levels per frequency bin, with peak hold.",
    "params": [
      {
        "key": "dBRange",
        "label": "D B Range",
        "min": -144,
        "max": -48,
        "step": 0.5,
        "defaultValue": -96,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "points",
        "label": "Points",
        "min": 8,
        "max": 14,
        "step": 1,
        "defaultValue": 12,
        "unit": "",
        "decimals": 0
      },
      {
        "key": "highQualityLog",
        "label": "High Quality Log",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      }
    ],
    "descriptionJa": "音声を通過させながら、周波数ビンごとのdBFSレベルをピークホールド付きで表示します。"
  },
  {
    "type": "StereoMeter",
    "category": "Analyzer",
    "description": "Passes audio through while exposing stereo side/mid samples, a polar envelope, correlation, left-right balance, and per-side peaks.",
    "params": [
      {
        "key": "windowTime",
        "label": "Window Time",
        "min": 0.01,
        "max": 1,
        "step": 0.01,
        "defaultValue": 0.1,
        "unit": "s",
        "decimals": 2
      }
    ],
    "descriptionJa": "音声を通過させながら、Mid/Side成分、ポーラー表示、相関、左右バランス、各ピークを表示します。"
  },
  {
    "type": "BassManagement",
    "category": "Basics",
    "description": "Routes managed main-channel bass and dedicated LFE inputs to selected subwoofer outputs.",
    "params": [
      {
        "key": "phase",
        "label": "Phase",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "IIR",
          "Linear"
        ]
      },
      {
        "key": "taps",
        "label": "Taps",
        "min": 0,
        "max": 2,
        "step": 1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 0,
        "options": [
          "8192",
          "16384",
          "32768"
        ]
      },
      {
        "key": "roles[0]",
        "label": "Roles 1",
        "min": 0,
        "max": 3,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0
      },
      {
        "key": "roles[1]",
        "label": "Roles 2",
        "min": 0,
        "max": 3,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0
      },
      {
        "key": "roles[2]",
        "label": "Roles 3",
        "min": 0,
        "max": 3,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0
      },
      {
        "key": "roles[3]",
        "label": "Roles 4",
        "min": 0,
        "max": 3,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0
      },
      {
        "key": "roles[4]",
        "label": "Roles 5",
        "min": 0,
        "max": 3,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0
      },
      {
        "key": "roles[5]",
        "label": "Roles 6",
        "min": 0,
        "max": 3,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0
      },
      {
        "key": "roles[6]",
        "label": "Roles 7",
        "min": 0,
        "max": 3,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0
      },
      {
        "key": "roles[7]",
        "label": "Roles 8",
        "min": 0,
        "max": 3,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0
      },
      {
        "key": "roles[8]",
        "label": "Roles 9",
        "min": 0,
        "max": 3,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0
      },
      {
        "key": "roles[9]",
        "label": "Roles 10",
        "min": 0,
        "max": 3,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0
      },
      {
        "key": "roles[10]",
        "label": "Roles 11",
        "min": 0,
        "max": 3,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0
      },
      {
        "key": "roles[11]",
        "label": "Roles 12",
        "min": 0,
        "max": 3,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0
      },
      {
        "key": "roles[12]",
        "label": "Roles 13",
        "min": 0,
        "max": 3,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0
      },
      {
        "key": "roles[13]",
        "label": "Roles 14",
        "min": 0,
        "max": 3,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0
      },
      {
        "key": "roles[14]",
        "label": "Roles 15",
        "min": 0,
        "max": 3,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0
      },
      {
        "key": "roles[15]",
        "label": "Roles 16",
        "min": 0,
        "max": 3,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0
      },
      {
        "key": "frequencies[0]",
        "label": "Frequencies 1",
        "min": 20,
        "max": 300,
        "step": 1,
        "defaultValue": 80,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "frequencies[1]",
        "label": "Frequencies 2",
        "min": 20,
        "max": 300,
        "step": 1,
        "defaultValue": 80,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "frequencies[2]",
        "label": "Frequencies 3",
        "min": 20,
        "max": 300,
        "step": 1,
        "defaultValue": 80,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "frequencies[3]",
        "label": "Frequencies 4",
        "min": 20,
        "max": 300,
        "step": 1,
        "defaultValue": 80,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "frequencies[4]",
        "label": "Frequencies 5",
        "min": 20,
        "max": 300,
        "step": 1,
        "defaultValue": 80,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "frequencies[5]",
        "label": "Frequencies 6",
        "min": 20,
        "max": 300,
        "step": 1,
        "defaultValue": 80,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "frequencies[6]",
        "label": "Frequencies 7",
        "min": 20,
        "max": 300,
        "step": 1,
        "defaultValue": 80,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "frequencies[7]",
        "label": "Frequencies 8",
        "min": 20,
        "max": 300,
        "step": 1,
        "defaultValue": 80,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "frequencies[8]",
        "label": "Frequencies 9",
        "min": 20,
        "max": 300,
        "step": 1,
        "defaultValue": 80,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "frequencies[9]",
        "label": "Frequencies 10",
        "min": 20,
        "max": 300,
        "step": 1,
        "defaultValue": 80,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "frequencies[10]",
        "label": "Frequencies 11",
        "min": 20,
        "max": 300,
        "step": 1,
        "defaultValue": 80,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "frequencies[11]",
        "label": "Frequencies 12",
        "min": 20,
        "max": 300,
        "step": 1,
        "defaultValue": 80,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "frequencies[12]",
        "label": "Frequencies 13",
        "min": 20,
        "max": 300,
        "step": 1,
        "defaultValue": 80,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "frequencies[13]",
        "label": "Frequencies 14",
        "min": 20,
        "max": 300,
        "step": 1,
        "defaultValue": 80,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "frequencies[14]",
        "label": "Frequencies 15",
        "min": 20,
        "max": 300,
        "step": 1,
        "defaultValue": 80,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "frequencies[15]",
        "label": "Frequencies 16",
        "min": 20,
        "max": 300,
        "step": 1,
        "defaultValue": 80,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "slopes[0]",
        "label": "Slopes 1",
        "min": 0,
        "max": 48,
        "step": 1,
        "defaultValue": 24,
        "unit": "dB/oct",
        "decimals": 0,
        "options": [
          "24",
          "48",
          "96"
        ]
      },
      {
        "key": "slopes[1]",
        "label": "Slopes 2",
        "min": 0,
        "max": 48,
        "step": 1,
        "defaultValue": 24,
        "unit": "dB/oct",
        "decimals": 0,
        "options": [
          "24",
          "48",
          "96"
        ]
      },
      {
        "key": "slopes[2]",
        "label": "Slopes 3",
        "min": 0,
        "max": 48,
        "step": 1,
        "defaultValue": 24,
        "unit": "dB/oct",
        "decimals": 0,
        "options": [
          "24",
          "48",
          "96"
        ]
      },
      {
        "key": "slopes[3]",
        "label": "Slopes 4",
        "min": 0,
        "max": 48,
        "step": 1,
        "defaultValue": 24,
        "unit": "dB/oct",
        "decimals": 0,
        "options": [
          "24",
          "48",
          "96"
        ]
      },
      {
        "key": "slopes[4]",
        "label": "Slopes 5",
        "min": 0,
        "max": 48,
        "step": 1,
        "defaultValue": 24,
        "unit": "dB/oct",
        "decimals": 0,
        "options": [
          "24",
          "48",
          "96"
        ]
      },
      {
        "key": "slopes[5]",
        "label": "Slopes 6",
        "min": 0,
        "max": 48,
        "step": 1,
        "defaultValue": 24,
        "unit": "dB/oct",
        "decimals": 0,
        "options": [
          "24",
          "48",
          "96"
        ]
      },
      {
        "key": "slopes[6]",
        "label": "Slopes 7",
        "min": 0,
        "max": 48,
        "step": 1,
        "defaultValue": 24,
        "unit": "dB/oct",
        "decimals": 0,
        "options": [
          "24",
          "48",
          "96"
        ]
      },
      {
        "key": "slopes[7]",
        "label": "Slopes 8",
        "min": 0,
        "max": 48,
        "step": 1,
        "defaultValue": 24,
        "unit": "dB/oct",
        "decimals": 0,
        "options": [
          "24",
          "48",
          "96"
        ]
      },
      {
        "key": "slopes[8]",
        "label": "Slopes 9",
        "min": 0,
        "max": 48,
        "step": 1,
        "defaultValue": 24,
        "unit": "dB/oct",
        "decimals": 0,
        "options": [
          "24",
          "48",
          "96"
        ]
      },
      {
        "key": "slopes[9]",
        "label": "Slopes 10",
        "min": 0,
        "max": 48,
        "step": 1,
        "defaultValue": 24,
        "unit": "dB/oct",
        "decimals": 0,
        "options": [
          "24",
          "48",
          "96"
        ]
      },
      {
        "key": "slopes[10]",
        "label": "Slopes 11",
        "min": 0,
        "max": 48,
        "step": 1,
        "defaultValue": 24,
        "unit": "dB/oct",
        "decimals": 0,
        "options": [
          "24",
          "48",
          "96"
        ]
      },
      {
        "key": "slopes[11]",
        "label": "Slopes 12",
        "min": 0,
        "max": 48,
        "step": 1,
        "defaultValue": 24,
        "unit": "dB/oct",
        "decimals": 0,
        "options": [
          "24",
          "48",
          "96"
        ]
      },
      {
        "key": "slopes[12]",
        "label": "Slopes 13",
        "min": 0,
        "max": 48,
        "step": 1,
        "defaultValue": 24,
        "unit": "dB/oct",
        "decimals": 0,
        "options": [
          "24",
          "48",
          "96"
        ]
      },
      {
        "key": "slopes[13]",
        "label": "Slopes 14",
        "min": 0,
        "max": 48,
        "step": 1,
        "defaultValue": 24,
        "unit": "dB/oct",
        "decimals": 0,
        "options": [
          "24",
          "48",
          "96"
        ]
      },
      {
        "key": "slopes[14]",
        "label": "Slopes 15",
        "min": 0,
        "max": 48,
        "step": 1,
        "defaultValue": 24,
        "unit": "dB/oct",
        "decimals": 0,
        "options": [
          "24",
          "48",
          "96"
        ]
      },
      {
        "key": "slopes[15]",
        "label": "Slopes 16",
        "min": 0,
        "max": 48,
        "step": 1,
        "defaultValue": 24,
        "unit": "dB/oct",
        "decimals": 0,
        "options": [
          "24",
          "48",
          "96"
        ]
      },
      {
        "key": "routes[0]",
        "label": "Routes 1",
        "min": 0,
        "max": 65535,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0
      },
      {
        "key": "routes[1]",
        "label": "Routes 2",
        "min": 0,
        "max": 65535,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0
      },
      {
        "key": "routes[2]",
        "label": "Routes 3",
        "min": 0,
        "max": 65535,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0
      },
      {
        "key": "routes[3]",
        "label": "Routes 4",
        "min": 0,
        "max": 65535,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0
      },
      {
        "key": "routes[4]",
        "label": "Routes 5",
        "min": 0,
        "max": 65535,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0
      },
      {
        "key": "routes[5]",
        "label": "Routes 6",
        "min": 0,
        "max": 65535,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0
      },
      {
        "key": "routes[6]",
        "label": "Routes 7",
        "min": 0,
        "max": 65535,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0
      },
      {
        "key": "routes[7]",
        "label": "Routes 8",
        "min": 0,
        "max": 65535,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0
      },
      {
        "key": "routes[8]",
        "label": "Routes 9",
        "min": 0,
        "max": 65535,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0
      },
      {
        "key": "routes[9]",
        "label": "Routes 10",
        "min": 0,
        "max": 65535,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0
      },
      {
        "key": "routes[10]",
        "label": "Routes 11",
        "min": 0,
        "max": 65535,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0
      },
      {
        "key": "routes[11]",
        "label": "Routes 12",
        "min": 0,
        "max": 65535,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0
      },
      {
        "key": "routes[12]",
        "label": "Routes 13",
        "min": 0,
        "max": 65535,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0
      },
      {
        "key": "routes[13]",
        "label": "Routes 14",
        "min": 0,
        "max": 65535,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0
      },
      {
        "key": "routes[14]",
        "label": "Routes 15",
        "min": 0,
        "max": 65535,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0
      },
      {
        "key": "routes[15]",
        "label": "Routes 16",
        "min": 0,
        "max": 65535,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0
      },
      {
        "key": "subs",
        "label": "Subs",
        "min": 0,
        "max": 65535,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0
      },
      {
        "key": "lfeFrequency",
        "label": "Lfe Frequency",
        "min": 20,
        "max": 300,
        "step": 1,
        "defaultValue": 120,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "lfeSlope",
        "label": "Lfe Slope",
        "min": 0,
        "max": 48,
        "step": 1,
        "defaultValue": 24,
        "unit": "dB/oct",
        "decimals": 0,
        "options": [
          "24",
          "48",
          "96"
        ]
      },
      {
        "key": "lfeLowpass",
        "label": "Lfe Lowpass",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "bassGain",
        "label": "Bass Gain",
        "min": -24,
        "max": 12,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "lfeGain",
        "label": "Lfe Gain",
        "min": -24,
        "max": 12,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "headroom",
        "label": "Headroom",
        "min": -24,
        "max": 0,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "routeInversions[0]",
        "label": "Route Inversions 1",
        "min": 0,
        "max": 65535,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0
      },
      {
        "key": "routeInversions[1]",
        "label": "Route Inversions 2",
        "min": 0,
        "max": 65535,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0
      },
      {
        "key": "routeInversions[2]",
        "label": "Route Inversions 3",
        "min": 0,
        "max": 65535,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0
      },
      {
        "key": "routeInversions[3]",
        "label": "Route Inversions 4",
        "min": 0,
        "max": 65535,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0
      },
      {
        "key": "routeInversions[4]",
        "label": "Route Inversions 5",
        "min": 0,
        "max": 65535,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0
      },
      {
        "key": "routeInversions[5]",
        "label": "Route Inversions 6",
        "min": 0,
        "max": 65535,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0
      },
      {
        "key": "routeInversions[6]",
        "label": "Route Inversions 7",
        "min": 0,
        "max": 65535,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0
      },
      {
        "key": "routeInversions[7]",
        "label": "Route Inversions 8",
        "min": 0,
        "max": 65535,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0
      },
      {
        "key": "routeInversions[8]",
        "label": "Route Inversions 9",
        "min": 0,
        "max": 65535,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0
      },
      {
        "key": "routeInversions[9]",
        "label": "Route Inversions 10",
        "min": 0,
        "max": 65535,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0
      },
      {
        "key": "routeInversions[10]",
        "label": "Route Inversions 11",
        "min": 0,
        "max": 65535,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0
      },
      {
        "key": "routeInversions[11]",
        "label": "Route Inversions 12",
        "min": 0,
        "max": 65535,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0
      },
      {
        "key": "routeInversions[12]",
        "label": "Route Inversions 13",
        "min": 0,
        "max": 65535,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0
      },
      {
        "key": "routeInversions[13]",
        "label": "Route Inversions 14",
        "min": 0,
        "max": 65535,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0
      },
      {
        "key": "routeInversions[14]",
        "label": "Route Inversions 15",
        "min": 0,
        "max": 65535,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0
      },
      {
        "key": "routeInversions[15]",
        "label": "Route Inversions 16",
        "min": 0,
        "max": 65535,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0
      }
    ],
    "descriptionJa": "メインチャンネルの低域とLFE入力を、選択したサブウーファー出力へルーティングします。"
  },
  {
    "type": "ChannelDivider",
    "category": "Basics",
    "description": "Routes an input channel into selected output channels according to its semantic parameters.",
    "params": [
      {
        "key": "bandCount",
        "label": "Band Count",
        "min": 2,
        "max": 4,
        "step": 1,
        "defaultValue": 2,
        "unit": "",
        "decimals": 0
      },
      {
        "key": "frequency1",
        "label": "Frequency1",
        "min": 10,
        "max": 40000,
        "step": 1,
        "defaultValue": 2000,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "slope1",
        "label": "Slope1",
        "min": -96,
        "max": -12,
        "step": 1,
        "defaultValue": -24,
        "unit": "dB/oct",
        "decimals": 0
      },
      {
        "key": "frequency2",
        "label": "Frequency2",
        "min": 10,
        "max": 40000,
        "step": 1,
        "defaultValue": 4000,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "slope2",
        "label": "Slope2",
        "min": -96,
        "max": -12,
        "step": 1,
        "defaultValue": -24,
        "unit": "dB/oct",
        "decimals": 0
      },
      {
        "key": "frequency3",
        "label": "Frequency3",
        "min": 10,
        "max": 40000,
        "step": 1,
        "defaultValue": 8000,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "slope3",
        "label": "Slope3",
        "min": -96,
        "max": -12,
        "step": 1,
        "defaultValue": -24,
        "unit": "dB/oct",
        "decimals": 0
      }
    ],
    "descriptionJa": "入力チャンネルを設定パラメータに従って選択した出力チャンネルへ分割・ルーティングします。"
  },
  {
    "type": "DCOffset",
    "category": "Basics",
    "description": "Adds a controllable constant offset to the signal.",
    "params": [
      {
        "key": "offset",
        "label": "Offset",
        "min": -1,
        "max": 1,
        "step": 0.05,
        "defaultValue": 0,
        "unit": "",
        "decimals": 2
      }
    ],
    "descriptionJa": "信号に調整可能な一定のDCオフセットを加算します。"
  },
  {
    "type": "FIRCrossover",
    "category": "Basics",
    "description": "Applies an externally prepared FIR crossover impulse response.",
    "params": [
      {
        "key": "latencyMode",
        "label": "Latency Mode",
        "min": 0,
        "max": 4,
        "step": 1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 0,
        "options": [
          "0",
          "128",
          "256",
          "512",
          "1024"
        ]
      },
      {
        "key": "filterDelaySamples",
        "label": "Filter Delay Samples",
        "min": 0,
        "max": 65536,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0
      },
      {
        "key": "bandCount",
        "label": "Band Count",
        "min": 2,
        "max": 4,
        "step": 1,
        "defaultValue": 2,
        "unit": "",
        "decimals": 0
      }
    ],
    "descriptionJa": "外部で準備されたFIRクロスオーバーのインパルス応答を適用します。"
  },
  {
    "type": "Matrix",
    "category": "Basics",
    "description": "Mixes input channels into output channels using an explicit routing matrix.",
    "params": [
      {
        "key": "matrixRoutes",
        "label": "Matrix Routes",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0
      }
    ],
    "descriptionJa": "明示的なルーティングマトリクスを使って入力チャンネルを出力チャンネルへミックスします。"
  },
  {
    "type": "MultiChannelPanel",
    "category": "Basics",
    "description": "Applies per-channel gain, mute, solo, delay, and polarity inversion to multichannel audio.",
    "params": [
      {
        "key": "mute[0]",
        "label": "Mute 1",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "mute[1]",
        "label": "Mute 2",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "mute[2]",
        "label": "Mute 3",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "mute[3]",
        "label": "Mute 4",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "mute[4]",
        "label": "Mute 5",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "mute[5]",
        "label": "Mute 6",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "mute[6]",
        "label": "Mute 7",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "mute[7]",
        "label": "Mute 8",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "mute[8]",
        "label": "Mute 9",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "mute[9]",
        "label": "Mute 10",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "mute[10]",
        "label": "Mute 11",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "mute[11]",
        "label": "Mute 12",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "mute[12]",
        "label": "Mute 13",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "mute[13]",
        "label": "Mute 14",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "mute[14]",
        "label": "Mute 15",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "mute[15]",
        "label": "Mute 16",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "solo[0]",
        "label": "Solo 1",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "solo[1]",
        "label": "Solo 2",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "solo[2]",
        "label": "Solo 3",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "solo[3]",
        "label": "Solo 4",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "solo[4]",
        "label": "Solo 5",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "solo[5]",
        "label": "Solo 6",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "solo[6]",
        "label": "Solo 7",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "solo[7]",
        "label": "Solo 8",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "solo[8]",
        "label": "Solo 9",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "solo[9]",
        "label": "Solo 10",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "solo[10]",
        "label": "Solo 11",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "solo[11]",
        "label": "Solo 12",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "solo[12]",
        "label": "Solo 13",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "solo[13]",
        "label": "Solo 14",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "solo[14]",
        "label": "Solo 15",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "solo[15]",
        "label": "Solo 16",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "volume[0]",
        "label": "Volume 1",
        "min": -20,
        "max": 10,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "volume[1]",
        "label": "Volume 2",
        "min": -20,
        "max": 10,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "volume[2]",
        "label": "Volume 3",
        "min": -20,
        "max": 10,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "volume[3]",
        "label": "Volume 4",
        "min": -20,
        "max": 10,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "volume[4]",
        "label": "Volume 5",
        "min": -20,
        "max": 10,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "volume[5]",
        "label": "Volume 6",
        "min": -20,
        "max": 10,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "volume[6]",
        "label": "Volume 7",
        "min": -20,
        "max": 10,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "volume[7]",
        "label": "Volume 8",
        "min": -20,
        "max": 10,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "volume[8]",
        "label": "Volume 9",
        "min": -20,
        "max": 10,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "volume[9]",
        "label": "Volume 10",
        "min": -20,
        "max": 10,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "volume[10]",
        "label": "Volume 11",
        "min": -20,
        "max": 10,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "volume[11]",
        "label": "Volume 12",
        "min": -20,
        "max": 10,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "volume[12]",
        "label": "Volume 13",
        "min": -20,
        "max": 10,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "volume[13]",
        "label": "Volume 14",
        "min": -20,
        "max": 10,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "volume[14]",
        "label": "Volume 15",
        "min": -20,
        "max": 10,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "volume[15]",
        "label": "Volume 16",
        "min": -20,
        "max": 10,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "delay[0]",
        "label": "Delay 1",
        "min": 0,
        "max": 30,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "ms",
        "decimals": 1
      },
      {
        "key": "delay[1]",
        "label": "Delay 2",
        "min": 0,
        "max": 30,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "ms",
        "decimals": 1
      },
      {
        "key": "delay[2]",
        "label": "Delay 3",
        "min": 0,
        "max": 30,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "ms",
        "decimals": 1
      },
      {
        "key": "delay[3]",
        "label": "Delay 4",
        "min": 0,
        "max": 30,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "ms",
        "decimals": 1
      },
      {
        "key": "delay[4]",
        "label": "Delay 5",
        "min": 0,
        "max": 30,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "ms",
        "decimals": 1
      },
      {
        "key": "delay[5]",
        "label": "Delay 6",
        "min": 0,
        "max": 30,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "ms",
        "decimals": 1
      },
      {
        "key": "delay[6]",
        "label": "Delay 7",
        "min": 0,
        "max": 30,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "ms",
        "decimals": 1
      },
      {
        "key": "delay[7]",
        "label": "Delay 8",
        "min": 0,
        "max": 30,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "ms",
        "decimals": 1
      },
      {
        "key": "delay[8]",
        "label": "Delay 9",
        "min": 0,
        "max": 30,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "ms",
        "decimals": 1
      },
      {
        "key": "delay[9]",
        "label": "Delay 10",
        "min": 0,
        "max": 30,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "ms",
        "decimals": 1
      },
      {
        "key": "delay[10]",
        "label": "Delay 11",
        "min": 0,
        "max": 30,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "ms",
        "decimals": 1
      },
      {
        "key": "delay[11]",
        "label": "Delay 12",
        "min": 0,
        "max": 30,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "ms",
        "decimals": 1
      },
      {
        "key": "delay[12]",
        "label": "Delay 13",
        "min": 0,
        "max": 30,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "ms",
        "decimals": 1
      },
      {
        "key": "delay[13]",
        "label": "Delay 14",
        "min": 0,
        "max": 30,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "ms",
        "decimals": 1
      },
      {
        "key": "delay[14]",
        "label": "Delay 15",
        "min": 0,
        "max": 30,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "ms",
        "decimals": 1
      },
      {
        "key": "delay[15]",
        "label": "Delay 16",
        "min": 0,
        "max": 30,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "ms",
        "decimals": 1
      },
      {
        "key": "link[0]",
        "label": "Link 1",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "link[1]",
        "label": "Link 2",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "link[2]",
        "label": "Link 3",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "link[3]",
        "label": "Link 4",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "link[4]",
        "label": "Link 5",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "link[5]",
        "label": "Link 6",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "link[6]",
        "label": "Link 7",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "link[7]",
        "label": "Link 8",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "link[8]",
        "label": "Link 9",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "link[9]",
        "label": "Link 10",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "link[10]",
        "label": "Link 11",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "link[11]",
        "label": "Link 12",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "link[12]",
        "label": "Link 13",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "link[13]",
        "label": "Link 14",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "link[14]",
        "label": "Link 15",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "invertPolarity[0]",
        "label": "Invert Polarity 1",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "invertPolarity[1]",
        "label": "Invert Polarity 2",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "invertPolarity[2]",
        "label": "Invert Polarity 3",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "invertPolarity[3]",
        "label": "Invert Polarity 4",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "invertPolarity[4]",
        "label": "Invert Polarity 5",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "invertPolarity[5]",
        "label": "Invert Polarity 6",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "invertPolarity[6]",
        "label": "Invert Polarity 7",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "invertPolarity[7]",
        "label": "Invert Polarity 8",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "invertPolarity[8]",
        "label": "Invert Polarity 9",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "invertPolarity[9]",
        "label": "Invert Polarity 10",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "invertPolarity[10]",
        "label": "Invert Polarity 11",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "invertPolarity[11]",
        "label": "Invert Polarity 12",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "invertPolarity[12]",
        "label": "Invert Polarity 13",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "invertPolarity[13]",
        "label": "Invert Polarity 14",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "invertPolarity[14]",
        "label": "Invert Polarity 15",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "invertPolarity[15]",
        "label": "Invert Polarity 16",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      }
    ],
    "descriptionJa": "マルチチャンネル音声に対して、各チャンネルのゲイン、ミュート、ソロ、ディレイ、位相反転を適用します。"
  },
  {
    "type": "Mute",
    "category": "Basics",
    "description": "Silences the selected channels.",
    "params": [],
    "descriptionJa": "選択したチャンネルを無音にします。"
  },
  {
    "type": "PolarityInversion",
    "category": "Basics",
    "description": "Inverts the polarity of the selected channels.",
    "params": [],
    "descriptionJa": "選択したチャンネルの位相（極性）を反転します。"
  },
  {
    "type": "StereoBalance",
    "category": "Basics",
    "description": "Adjusts the relative level of the left and right channels.",
    "params": [
      {
        "key": "balance",
        "label": "Balance",
        "min": -1,
        "max": 1,
        "step": 0.05,
        "defaultValue": 0,
        "unit": "",
        "decimals": 2
      }
    ],
    "descriptionJa": "左右チャンネルの相対的な音量バランスを調整します。"
  },
  {
    "type": "Volume",
    "category": "Basics",
    "description": "Applies a precise gain in decibels.",
    "params": [
      {
        "key": "volume",
        "label": "Volume",
        "min": -60,
        "max": 24,
        "step": 0.5,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      }
    ],
    "descriptionJa": "音量をデシベル（dB）単位で精密に調整します。"
  },
  {
    "type": "Delay",
    "category": "Delay",
    "description": "Adds a delayed signal with controllable feedback and mix.",
    "params": [
      {
        "key": "preDelay",
        "label": "Pre Delay",
        "min": 0,
        "max": 100,
        "step": 0.5,
        "defaultValue": 0,
        "unit": "ms",
        "decimals": 1
      },
      {
        "key": "delaySize",
        "label": "Delay Size",
        "min": 1,
        "max": 5000,
        "step": 1,
        "defaultValue": 150,
        "unit": "ms",
        "decimals": 0
      },
      {
        "key": "damping",
        "label": "Damping",
        "min": 0,
        "max": 100,
        "step": 0.5,
        "defaultValue": 50,
        "unit": "%",
        "decimals": 1
      },
      {
        "key": "highDamp",
        "label": "High Damp",
        "min": 20,
        "max": 20000,
        "step": 1,
        "defaultValue": 5000,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "lowDamp",
        "label": "Low Damp",
        "min": 20,
        "max": 20000,
        "step": 1,
        "defaultValue": 100,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "mix",
        "label": "Mix",
        "min": 0,
        "max": 100,
        "step": 0.5,
        "defaultValue": 16,
        "unit": "%",
        "decimals": 1
      },
      {
        "key": "feedback",
        "label": "Feedback",
        "min": 0,
        "max": 99,
        "step": 0.5,
        "defaultValue": 50,
        "unit": "%",
        "decimals": 1
      },
      {
        "key": "pingPong",
        "label": "Ping Pong",
        "min": 0,
        "max": 100,
        "step": 0.5,
        "defaultValue": 0,
        "unit": "%",
        "decimals": 1
      }
    ],
    "descriptionJa": "フィードバック量とミックス比を調整できるディレイ（遅延音）を加えます。"
  },
  {
    "type": "TimeAlignment",
    "category": "Delay",
    "description": "Delays selected channels to align arrival times.",
    "params": [
      {
        "key": "delay",
        "label": "Delay",
        "min": 0,
        "max": 500,
        "step": 1,
        "defaultValue": 0,
        "unit": "ms",
        "decimals": 0
      }
    ],
    "descriptionJa": "選択したチャンネルに遅延をかけて到達時間を揃えます。"
  },
  {
    "type": "AttackTonalBalance",
    "category": "Dynamics",
    "description": "Balances short broadband attacks and sustained tonal structure.",
    "params": [
      {
        "key": "attack",
        "label": "Attack",
        "min": -12,
        "max": 12,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "tonal",
        "label": "Tonal",
        "min": -12,
        "max": 12,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "attackEnabled",
        "label": "Attack Enabled",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "tonalEnabled",
        "label": "Tonal Enabled",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      }
    ],
    "descriptionJa": "短い広帯域のアタック成分と、持続するトーナル成分のバランスを調整します。"
  },
  {
    "type": "AutoLeveler",
    "category": "Dynamics",
    "description": "Adjusts gain gradually toward a configured target level.",
    "params": [
      {
        "key": "targetLufs",
        "label": "Target Lufs",
        "min": -36,
        "max": 0,
        "step": 0.1,
        "defaultValue": -18,
        "unit": "LUFS",
        "decimals": 1
      },
      {
        "key": "timeWindow",
        "label": "Time Window",
        "min": 1000,
        "max": 10000,
        "step": 1,
        "defaultValue": 3000,
        "unit": "ms",
        "decimals": 0
      },
      {
        "key": "maxGain",
        "label": "Max Gain",
        "min": 0,
        "max": 12,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "minGain",
        "label": "Min Gain",
        "min": -36,
        "max": 0,
        "step": 0.1,
        "defaultValue": -12,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "attack",
        "label": "Attack",
        "min": 1,
        "max": 1000,
        "step": 1,
        "defaultValue": 50,
        "unit": "ms",
        "decimals": 0
      },
      {
        "key": "release",
        "label": "Release",
        "min": 10,
        "max": 10000,
        "step": 1,
        "defaultValue": 5000,
        "unit": "ms",
        "decimals": 0
      },
      {
        "key": "noiseGate",
        "label": "Noise Gate",
        "min": -96,
        "max": -24,
        "step": 0.5,
        "defaultValue": -60,
        "unit": "dB",
        "decimals": 1
      }
    ],
    "descriptionJa": "音量を目標レベルへ向かって滑らかに自動調整します。"
  },
  {
    "type": "BrickwallLimiter",
    "category": "Dynamics",
    "description": "Restricts peaks to a configured ceiling with look-ahead limiting.",
    "params": [
      {
        "key": "threshold",
        "label": "Threshold",
        "min": -24,
        "max": 0,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "release",
        "label": "Release",
        "min": 10,
        "max": 500,
        "step": 1,
        "defaultValue": 100,
        "unit": "ms",
        "decimals": 0
      },
      {
        "key": "lookahead",
        "label": "Lookahead",
        "min": 0,
        "max": 10,
        "step": 0.1,
        "defaultValue": 3,
        "unit": "ms",
        "decimals": 1
      },
      {
        "key": "oversampling",
        "label": "Oversampling",
        "min": 0,
        "max": 2,
        "step": 1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 0,
        "options": [
          "1",
          "2",
          "4",
          "8"
        ]
      },
      {
        "key": "inputGain",
        "label": "Input Gain",
        "min": -18,
        "max": 18,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "margin",
        "label": "Margin",
        "min": -3,
        "max": 0,
        "step": 0.05,
        "defaultValue": -1,
        "unit": "dB",
        "decimals": 2
      }
    ],
    "hasGrMeter": true,
    "descriptionJa": "ルックアヘッド（先読み）リミッティングにより、ピークを設定した上限以下に抑えます。"
  },
  {
    "type": "Compressor",
    "category": "Dynamics",
    "description": "Reduces dynamic range above a configurable threshold.",
    "params": [
      {
        "key": "threshold",
        "label": "Threshold",
        "min": -60,
        "max": 0,
        "step": 0.5,
        "defaultValue": -24,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "ratio",
        "label": "Ratio",
        "min": 0.5,
        "max": 20,
        "step": 0.1,
        "defaultValue": 2,
        "unit": "",
        "decimals": 1
      },
      {
        "key": "attack",
        "label": "Attack",
        "min": 0.1,
        "max": 100,
        "step": 0.5,
        "defaultValue": 10,
        "unit": "ms",
        "decimals": 1
      },
      {
        "key": "release",
        "label": "Release",
        "min": 10,
        "max": 1000,
        "step": 1,
        "defaultValue": 100,
        "unit": "ms",
        "decimals": 0
      },
      {
        "key": "knee",
        "label": "Knee",
        "min": 0,
        "max": 12,
        "step": 0.1,
        "defaultValue": 3,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "gain",
        "label": "Gain",
        "min": -12,
        "max": 12,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      }
    ],
    "hasGrMeter": true,
    "descriptionJa": "しきい値を超えた信号のダイナミックレンジを圧縮します。"
  },
  {
    "type": "Expander",
    "category": "Dynamics",
    "description": "Increases dynamic contrast below a configurable threshold.",
    "params": [
      {
        "key": "threshold",
        "label": "Threshold",
        "min": -60,
        "max": 0,
        "step": 0.5,
        "defaultValue": -24,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "ratio",
        "label": "Ratio",
        "min": 0.05,
        "max": 20,
        "step": 0.1,
        "defaultValue": 2,
        "unit": "",
        "decimals": 1
      },
      {
        "key": "attack",
        "label": "Attack",
        "min": 0.1,
        "max": 100,
        "step": 0.5,
        "defaultValue": 10,
        "unit": "ms",
        "decimals": 1
      },
      {
        "key": "release",
        "label": "Release",
        "min": 10,
        "max": 1000,
        "step": 1,
        "defaultValue": 100,
        "unit": "ms",
        "decimals": 0
      },
      {
        "key": "knee",
        "label": "Knee",
        "min": 0,
        "max": 12,
        "step": 0.1,
        "defaultValue": 3,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "gain",
        "label": "Gain",
        "min": -12,
        "max": 12,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      }
    ],
    "hasGrMeter": true,
    "descriptionJa": "しきい値以下の信号に対してダイナミックレンジのコントラストを広げます。"
  },
  {
    "type": "Gate",
    "category": "Dynamics",
    "description": "Attenuates signals below a configurable threshold.",
    "params": [
      {
        "key": "threshold",
        "label": "Threshold",
        "min": -96,
        "max": 0,
        "step": 0.5,
        "defaultValue": -40,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "ratio",
        "label": "Ratio",
        "min": 1,
        "max": 100,
        "step": 0.5,
        "defaultValue": 10,
        "unit": "",
        "decimals": 1
      },
      {
        "key": "attack",
        "label": "Attack",
        "min": 0.01,
        "max": 50,
        "step": 0.1,
        "defaultValue": 1,
        "unit": "ms",
        "decimals": 1
      },
      {
        "key": "release",
        "label": "Release",
        "min": 10,
        "max": 2000,
        "step": 1,
        "defaultValue": 200,
        "unit": "ms",
        "decimals": 0
      },
      {
        "key": "knee",
        "label": "Knee",
        "min": 0,
        "max": 6,
        "step": 0.1,
        "defaultValue": 1,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "gain",
        "label": "Gain",
        "min": -12,
        "max": 12,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      }
    ],
    "hasGrMeter": true,
    "descriptionJa": "しきい値以下の小さい信号を減衰させます。"
  },
  {
    "type": "MultibandCompressor",
    "category": "Dynamics",
    "description": "Applies independent compression to multiple frequency bands.",
    "params": [
      {
        "key": "frequency1",
        "label": "Frequency1",
        "min": 20,
        "max": 500,
        "step": 1,
        "defaultValue": 100,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "frequency2",
        "label": "Frequency2",
        "min": 100,
        "max": 2000,
        "step": 1,
        "defaultValue": 500,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "frequency3",
        "label": "Frequency3",
        "min": 500,
        "max": 8000,
        "step": 1,
        "defaultValue": 2000,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "frequency4",
        "label": "Frequency4",
        "min": 1000,
        "max": 20000,
        "step": 1,
        "defaultValue": 8000,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "threshold[0]",
        "label": "Threshold 1",
        "min": -60,
        "max": 0,
        "step": 0.5,
        "defaultValue": -20,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "threshold[1]",
        "label": "Threshold 2",
        "min": -60,
        "max": 0,
        "step": 0.5,
        "defaultValue": -22,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "threshold[2]",
        "label": "Threshold 3",
        "min": -60,
        "max": 0,
        "step": 0.5,
        "defaultValue": -25,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "threshold[3]",
        "label": "Threshold 4",
        "min": -60,
        "max": 0,
        "step": 0.5,
        "defaultValue": -28,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "threshold[4]",
        "label": "Threshold 5",
        "min": -60,
        "max": 0,
        "step": 0.5,
        "defaultValue": -18,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "ratio[0]",
        "label": "Ratio 1",
        "min": 0.5,
        "max": 20,
        "step": 0.1,
        "defaultValue": 4,
        "unit": "",
        "decimals": 1
      },
      {
        "key": "ratio[1]",
        "label": "Ratio 2",
        "min": 0.5,
        "max": 20,
        "step": 0.1,
        "defaultValue": 3,
        "unit": "",
        "decimals": 1
      },
      {
        "key": "ratio[2]",
        "label": "Ratio 3",
        "min": 0.5,
        "max": 20,
        "step": 0.1,
        "defaultValue": 2.5,
        "unit": "",
        "decimals": 1
      },
      {
        "key": "ratio[3]",
        "label": "Ratio 4",
        "min": 0.5,
        "max": 20,
        "step": 0.1,
        "defaultValue": 2,
        "unit": "",
        "decimals": 1
      },
      {
        "key": "ratio[4]",
        "label": "Ratio 5",
        "min": 0.5,
        "max": 20,
        "step": 0.1,
        "defaultValue": 5,
        "unit": "",
        "decimals": 1
      },
      {
        "key": "attack[0]",
        "label": "Attack 1",
        "min": 0.1,
        "max": 100,
        "step": 0.5,
        "defaultValue": 30,
        "unit": "ms",
        "decimals": 1
      },
      {
        "key": "attack[1]",
        "label": "Attack 2",
        "min": 0.1,
        "max": 100,
        "step": 0.5,
        "defaultValue": 20,
        "unit": "ms",
        "decimals": 1
      },
      {
        "key": "attack[2]",
        "label": "Attack 3",
        "min": 0.1,
        "max": 100,
        "step": 0.5,
        "defaultValue": 15,
        "unit": "ms",
        "decimals": 1
      },
      {
        "key": "attack[3]",
        "label": "Attack 4",
        "min": 0.1,
        "max": 100,
        "step": 0.5,
        "defaultValue": 10,
        "unit": "ms",
        "decimals": 1
      },
      {
        "key": "attack[4]",
        "label": "Attack 5",
        "min": 0.1,
        "max": 100,
        "step": 0.5,
        "defaultValue": 5,
        "unit": "ms",
        "decimals": 1
      },
      {
        "key": "release[0]",
        "label": "Release 1",
        "min": 10,
        "max": 1000,
        "step": 1,
        "defaultValue": 150,
        "unit": "ms",
        "decimals": 0
      },
      {
        "key": "release[1]",
        "label": "Release 2",
        "min": 10,
        "max": 1000,
        "step": 1,
        "defaultValue": 120,
        "unit": "ms",
        "decimals": 0
      },
      {
        "key": "release[2]",
        "label": "Release 3",
        "min": 10,
        "max": 1000,
        "step": 1,
        "defaultValue": 80,
        "unit": "ms",
        "decimals": 0
      },
      {
        "key": "release[3]",
        "label": "Release 4",
        "min": 10,
        "max": 1000,
        "step": 1,
        "defaultValue": 60,
        "unit": "ms",
        "decimals": 0
      },
      {
        "key": "release[4]",
        "label": "Release 5",
        "min": 10,
        "max": 1000,
        "step": 1,
        "defaultValue": 40,
        "unit": "ms",
        "decimals": 0
      },
      {
        "key": "knee[0]",
        "label": "Knee 1",
        "min": 0,
        "max": 12,
        "step": 0.1,
        "defaultValue": 6,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "knee[1]",
        "label": "Knee 2",
        "min": 0,
        "max": 12,
        "step": 0.1,
        "defaultValue": 4,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "knee[2]",
        "label": "Knee 3",
        "min": 0,
        "max": 12,
        "step": 0.1,
        "defaultValue": 4,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "knee[3]",
        "label": "Knee 4",
        "min": 0,
        "max": 12,
        "step": 0.1,
        "defaultValue": 3,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "knee[4]",
        "label": "Knee 5",
        "min": 0,
        "max": 12,
        "step": 0.1,
        "defaultValue": 2,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "gain[0]",
        "label": "Gain 1",
        "min": -12,
        "max": 12,
        "step": 0.1,
        "defaultValue": -1,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "gain[1]",
        "label": "Gain 2",
        "min": -12,
        "max": 12,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "gain[2]",
        "label": "Gain 3",
        "min": -12,
        "max": 12,
        "step": 0.1,
        "defaultValue": 1,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "gain[3]",
        "label": "Gain 4",
        "min": -12,
        "max": 12,
        "step": 0.1,
        "defaultValue": 1.5,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "gain[4]",
        "label": "Gain 5",
        "min": -12,
        "max": 12,
        "step": 0.1,
        "defaultValue": -2,
        "unit": "dB",
        "decimals": 1
      }
    ],
    "hasGrMeter": true,
    "descriptionJa": "複数の周波数帯域ごとに独立したコンプレッサーを適用します。"
  },
  {
    "type": "MultibandExpander",
    "category": "Dynamics",
    "description": "Applies independent expansion to multiple frequency bands.",
    "params": [
      {
        "key": "frequency1",
        "label": "Frequency1",
        "min": 20,
        "max": 500,
        "step": 1,
        "defaultValue": 100,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "frequency2",
        "label": "Frequency2",
        "min": 100,
        "max": 2000,
        "step": 1,
        "defaultValue": 500,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "frequency3",
        "label": "Frequency3",
        "min": 500,
        "max": 8000,
        "step": 1,
        "defaultValue": 2000,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "frequency4",
        "label": "Frequency4",
        "min": 1000,
        "max": 20000,
        "step": 1,
        "defaultValue": 8000,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "threshold[0]",
        "label": "Threshold 1",
        "min": -60,
        "max": 0,
        "step": 0.5,
        "defaultValue": -30,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "threshold[1]",
        "label": "Threshold 2",
        "min": -60,
        "max": 0,
        "step": 0.5,
        "defaultValue": -16,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "threshold[2]",
        "label": "Threshold 3",
        "min": -60,
        "max": 0,
        "step": 0.5,
        "defaultValue": -24,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "threshold[3]",
        "label": "Threshold 4",
        "min": -60,
        "max": 0,
        "step": 0.5,
        "defaultValue": -36,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "threshold[4]",
        "label": "Threshold 5",
        "min": -60,
        "max": 0,
        "step": 0.5,
        "defaultValue": -48,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "ratio[0]",
        "label": "Ratio 1",
        "min": 0.05,
        "max": 20,
        "step": 0.1,
        "defaultValue": 1.2,
        "unit": "",
        "decimals": 1
      },
      {
        "key": "ratio[1]",
        "label": "Ratio 2",
        "min": 0.05,
        "max": 20,
        "step": 0.1,
        "defaultValue": 1.2,
        "unit": "",
        "decimals": 1
      },
      {
        "key": "ratio[2]",
        "label": "Ratio 3",
        "min": 0.05,
        "max": 20,
        "step": 0.1,
        "defaultValue": 1.2,
        "unit": "",
        "decimals": 1
      },
      {
        "key": "ratio[3]",
        "label": "Ratio 4",
        "min": 0.05,
        "max": 20,
        "step": 0.1,
        "defaultValue": 1.1,
        "unit": "",
        "decimals": 1
      },
      {
        "key": "ratio[4]",
        "label": "Ratio 5",
        "min": 0.05,
        "max": 20,
        "step": 0.1,
        "defaultValue": 1.1,
        "unit": "",
        "decimals": 1
      },
      {
        "key": "attack[0]",
        "label": "Attack 1",
        "min": 0.1,
        "max": 100,
        "step": 0.5,
        "defaultValue": 10,
        "unit": "ms",
        "decimals": 1
      },
      {
        "key": "attack[1]",
        "label": "Attack 2",
        "min": 0.1,
        "max": 100,
        "step": 0.5,
        "defaultValue": 7.75,
        "unit": "ms",
        "decimals": 1
      },
      {
        "key": "attack[2]",
        "label": "Attack 3",
        "min": 0.1,
        "max": 100,
        "step": 0.5,
        "defaultValue": 5.5,
        "unit": "ms",
        "decimals": 1
      },
      {
        "key": "attack[3]",
        "label": "Attack 4",
        "min": 0.1,
        "max": 100,
        "step": 0.5,
        "defaultValue": 3.25,
        "unit": "ms",
        "decimals": 1
      },
      {
        "key": "attack[4]",
        "label": "Attack 5",
        "min": 0.1,
        "max": 100,
        "step": 0.5,
        "defaultValue": 1,
        "unit": "ms",
        "decimals": 1
      },
      {
        "key": "release[0]",
        "label": "Release 1",
        "min": 10,
        "max": 1000,
        "step": 1,
        "defaultValue": 100,
        "unit": "ms",
        "decimals": 0
      },
      {
        "key": "release[1]",
        "label": "Release 2",
        "min": 10,
        "max": 1000,
        "step": 1,
        "defaultValue": 87.5,
        "unit": "ms",
        "decimals": 0
      },
      {
        "key": "release[2]",
        "label": "Release 3",
        "min": 10,
        "max": 1000,
        "step": 1,
        "defaultValue": 75,
        "unit": "ms",
        "decimals": 0
      },
      {
        "key": "release[3]",
        "label": "Release 4",
        "min": 10,
        "max": 1000,
        "step": 1,
        "defaultValue": 62.5,
        "unit": "ms",
        "decimals": 0
      },
      {
        "key": "release[4]",
        "label": "Release 5",
        "min": 10,
        "max": 1000,
        "step": 1,
        "defaultValue": 50,
        "unit": "ms",
        "decimals": 0
      },
      {
        "key": "knee[0]",
        "label": "Knee 1",
        "min": 0,
        "max": 12,
        "step": 0.1,
        "defaultValue": 6,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "knee[1]",
        "label": "Knee 2",
        "min": 0,
        "max": 12,
        "step": 0.1,
        "defaultValue": 4,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "knee[2]",
        "label": "Knee 3",
        "min": 0,
        "max": 12,
        "step": 0.1,
        "defaultValue": 4,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "knee[3]",
        "label": "Knee 4",
        "min": 0,
        "max": 12,
        "step": 0.1,
        "defaultValue": 3,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "knee[4]",
        "label": "Knee 5",
        "min": 0,
        "max": 12,
        "step": 0.1,
        "defaultValue": 2,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "gain[0]",
        "label": "Gain 1",
        "min": -12,
        "max": 12,
        "step": 0.1,
        "defaultValue": 1,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "gain[1]",
        "label": "Gain 2",
        "min": -12,
        "max": 12,
        "step": 0.1,
        "defaultValue": 1,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "gain[2]",
        "label": "Gain 3",
        "min": -12,
        "max": 12,
        "step": 0.1,
        "defaultValue": 1,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "gain[3]",
        "label": "Gain 4",
        "min": -12,
        "max": 12,
        "step": 0.1,
        "defaultValue": 1,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "gain[4]",
        "label": "Gain 5",
        "min": -12,
        "max": 12,
        "step": 0.1,
        "defaultValue": 1,
        "unit": "dB",
        "decimals": 1
      }
    ],
    "hasGrMeter": true,
    "descriptionJa": "複数の周波数帯域ごとに独立したエキスパンダーを適用します。"
  },
  {
    "type": "MultibandTransient",
    "category": "Dynamics",
    "description": "Shapes transient and sustain energy independently across frequency bands.",
    "params": [
      {
        "key": "frequency1",
        "label": "Frequency1",
        "min": 20,
        "max": 2000,
        "step": 1,
        "defaultValue": 200,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "frequency2",
        "label": "Frequency2",
        "min": 200,
        "max": 20000,
        "step": 1,
        "defaultValue": 4000,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "fastAttack[0]",
        "label": "Fast Attack 1",
        "min": 0.1,
        "max": 10,
        "step": 0.1,
        "defaultValue": 5,
        "unit": "ms",
        "decimals": 1
      },
      {
        "key": "fastAttack[1]",
        "label": "Fast Attack 2",
        "min": 0.1,
        "max": 10,
        "step": 0.1,
        "defaultValue": 2,
        "unit": "ms",
        "decimals": 1
      },
      {
        "key": "fastAttack[2]",
        "label": "Fast Attack 3",
        "min": 0.1,
        "max": 10,
        "step": 0.1,
        "defaultValue": 0.5,
        "unit": "ms",
        "decimals": 1
      },
      {
        "key": "fastRelease[0]",
        "label": "Fast Release 1",
        "min": 1,
        "max": 200,
        "step": 0.5,
        "defaultValue": 50,
        "unit": "ms",
        "decimals": 1
      },
      {
        "key": "fastRelease[1]",
        "label": "Fast Release 2",
        "min": 1,
        "max": 200,
        "step": 0.5,
        "defaultValue": 30,
        "unit": "ms",
        "decimals": 1
      },
      {
        "key": "fastRelease[2]",
        "label": "Fast Release 3",
        "min": 1,
        "max": 200,
        "step": 0.5,
        "defaultValue": 20,
        "unit": "ms",
        "decimals": 1
      },
      {
        "key": "slowAttack[0]",
        "label": "Slow Attack 1",
        "min": 1,
        "max": 100,
        "step": 0.5,
        "defaultValue": 25,
        "unit": "ms",
        "decimals": 1
      },
      {
        "key": "slowAttack[1]",
        "label": "Slow Attack 2",
        "min": 1,
        "max": 100,
        "step": 0.5,
        "defaultValue": 10,
        "unit": "ms",
        "decimals": 1
      },
      {
        "key": "slowAttack[2]",
        "label": "Slow Attack 3",
        "min": 1,
        "max": 100,
        "step": 0.5,
        "defaultValue": 5,
        "unit": "ms",
        "decimals": 1
      },
      {
        "key": "slowRelease[0]",
        "label": "Slow Release 1",
        "min": 50,
        "max": 1000,
        "step": 1,
        "defaultValue": 250,
        "unit": "ms",
        "decimals": 0
      },
      {
        "key": "slowRelease[1]",
        "label": "Slow Release 2",
        "min": 50,
        "max": 1000,
        "step": 1,
        "defaultValue": 150,
        "unit": "ms",
        "decimals": 0
      },
      {
        "key": "slowRelease[2]",
        "label": "Slow Release 3",
        "min": 50,
        "max": 1000,
        "step": 1,
        "defaultValue": 100,
        "unit": "ms",
        "decimals": 0
      },
      {
        "key": "transientGain[0]",
        "label": "Transient Gain 1",
        "min": -24,
        "max": 24,
        "step": 0.1,
        "defaultValue": 6,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "transientGain[1]",
        "label": "Transient Gain 2",
        "min": -24,
        "max": 24,
        "step": 0.1,
        "defaultValue": 6,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "transientGain[2]",
        "label": "Transient Gain 3",
        "min": -24,
        "max": 24,
        "step": 0.1,
        "defaultValue": 6,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "sustainGain[0]",
        "label": "Sustain Gain 1",
        "min": -24,
        "max": 24,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "sustainGain[1]",
        "label": "Sustain Gain 2",
        "min": -24,
        "max": 24,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "sustainGain[2]",
        "label": "Sustain Gain 3",
        "min": -24,
        "max": 24,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "gainSmoothing[0]",
        "label": "Gain Smoothing 1",
        "min": 0.1,
        "max": 20,
        "step": 0.1,
        "defaultValue": 5,
        "unit": "ms",
        "decimals": 1
      },
      {
        "key": "gainSmoothing[1]",
        "label": "Gain Smoothing 2",
        "min": 0.1,
        "max": 20,
        "step": 0.1,
        "defaultValue": 5,
        "unit": "ms",
        "decimals": 1
      },
      {
        "key": "gainSmoothing[2]",
        "label": "Gain Smoothing 3",
        "min": 0.1,
        "max": 20,
        "step": 0.1,
        "defaultValue": 5,
        "unit": "ms",
        "decimals": 1
      }
    ],
    "hasGrMeter": true,
    "descriptionJa": "周波数帯域ごとにアタック（トランジェント）とサステイン成分を独立して調整します。"
  },
  {
    "type": "PowerAmpSag",
    "category": "Dynamics",
    "description": "Models level-dependent power-supply sag and recovery.",
    "params": [
      {
        "key": "sagSensitivity",
        "label": "Sag Sensitivity",
        "min": -18,
        "max": 18,
        "step": 0.1,
        "defaultValue": 3,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "powerStability",
        "label": "Power Stability",
        "min": 0,
        "max": 100,
        "step": 1,
        "defaultValue": 50,
        "unit": "%",
        "decimals": 0
      },
      {
        "key": "recoverySpeed",
        "label": "Recovery Speed",
        "min": 0,
        "max": 100,
        "step": 1,
        "defaultValue": 40,
        "unit": "%",
        "decimals": 0
      },
      {
        "key": "monoblock",
        "label": "Monoblock",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      }
    ],
    "descriptionJa": "入力レベルに応じた電源電圧低下（サグ）と回復の挙動をモデリングします。"
  },
  {
    "type": "TransientShaper",
    "category": "Dynamics",
    "description": "Adjusts attack and sustain without using a fixed threshold.",
    "params": [
      {
        "key": "fastAttack",
        "label": "Fast Attack",
        "min": 0.1,
        "max": 10,
        "step": 0.1,
        "defaultValue": 1,
        "unit": "ms",
        "decimals": 1
      },
      {
        "key": "fastRelease",
        "label": "Fast Release",
        "min": 1,
        "max": 200,
        "step": 0.5,
        "defaultValue": 20,
        "unit": "ms",
        "decimals": 1
      },
      {
        "key": "slowAttack",
        "label": "Slow Attack",
        "min": 1,
        "max": 100,
        "step": 0.5,
        "defaultValue": 20,
        "unit": "ms",
        "decimals": 1
      },
      {
        "key": "slowRelease",
        "label": "Slow Release",
        "min": 50,
        "max": 1000,
        "step": 1,
        "defaultValue": 300,
        "unit": "ms",
        "decimals": 0
      },
      {
        "key": "transientGain",
        "label": "Transient Gain",
        "min": -24,
        "max": 24,
        "step": 0.1,
        "defaultValue": 6,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "sustainGain",
        "label": "Sustain Gain",
        "min": -24,
        "max": 24,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "gainSmoothing",
        "label": "Gain Smoothing",
        "min": 0.1,
        "max": 20,
        "step": 0.1,
        "defaultValue": 5,
        "unit": "ms",
        "decimals": 1
      }
    ],
    "hasGrMeter": true,
    "descriptionJa": "固定のしきい値を使わずに、アタックとサステインの量感を調整します。"
  },
  {
    "type": "BandPassFilter",
    "category": "EQ",
    "description": "Retains a configurable frequency band while attenuating frequencies outside it.",
    "params": [
      {
        "key": "highPassFrequency",
        "label": "High Pass Frequency",
        "min": 10,
        "max": 40000,
        "step": 1,
        "defaultValue": 1000,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "lowPassFrequency",
        "label": "Low Pass Frequency",
        "min": 10,
        "max": 40000,
        "step": 1,
        "defaultValue": 1000,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "highPassSlope",
        "label": "High Pass Slope",
        "min": -48,
        "max": 1,
        "step": 1,
        "defaultValue": -24,
        "unit": "dB/oct",
        "decimals": 0,
        "options": [
          "0",
          "-12",
          "-24",
          "-36",
          "-48"
        ]
      },
      {
        "key": "lowPassSlope",
        "label": "Low Pass Slope",
        "min": -48,
        "max": 1,
        "step": 1,
        "defaultValue": -24,
        "unit": "dB/oct",
        "decimals": 0,
        "options": [
          "0",
          "-12",
          "-24",
          "-36",
          "-48"
        ]
      }
    ],
    "descriptionJa": "設定した周波数帯域を残し、それ以外の帯域を減衰させます。"
  },
  {
    "type": "CombFilter",
    "category": "EQ",
    "description": "Creates regularly spaced spectral notches and peaks with a short delay.",
    "params": [
      {
        "key": "fundamentalFrequency",
        "label": "Fundamental Frequency",
        "min": 20,
        "max": 20000,
        "step": 1,
        "defaultValue": 440,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "feedbackGain",
        "label": "Feedback Gain",
        "min": -1,
        "max": 1,
        "step": 0.05,
        "defaultValue": 0.4,
        "unit": "",
        "decimals": 2
      },
      {
        "key": "dryWetMix",
        "label": "Dry Wet Mix",
        "min": 0,
        "max": 100,
        "step": 0.5,
        "defaultValue": 50,
        "unit": "%",
        "decimals": 1
      },
      {
        "key": "combType",
        "label": "Comb Type",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 0,
        "options": [
          "fb",
          "ff"
        ]
      }
    ],
    "descriptionJa": "短いディレイを使って、周波数特性に等間隔のノッチとピーク（くし型特性）を作ります。"
  },
  {
    "type": "EarphoneCableSim",
    "category": "EQ",
    "description": "Models the frequency response caused by earphone cable impedance.",
    "params": [
      {
        "key": "outputImpedance",
        "label": "Output Impedance",
        "min": 0,
        "max": 20,
        "step": 0.1,
        "defaultValue": 0.5,
        "unit": "ohm",
        "decimals": 1
      },
      {
        "key": "cableResistance",
        "label": "Cable Resistance",
        "min": 0,
        "max": 2,
        "step": 0.05,
        "defaultValue": 0.3,
        "unit": "ohm",
        "decimals": 2
      },
      {
        "key": "cableInductance",
        "label": "Cable Inductance",
        "min": 0,
        "max": 5,
        "step": 0.05,
        "defaultValue": 0.5,
        "unit": "uH",
        "decimals": 2
      },
      {
        "key": "voiceCoilInductance",
        "label": "Voice Coil Inductance",
        "min": 0.01,
        "max": 2,
        "step": 0.01,
        "defaultValue": 0.2,
        "unit": "mH",
        "decimals": 2
      },
      {
        "key": "baseImpedance",
        "label": "Base Impedance",
        "min": 4,
        "max": 64,
        "step": 0.5,
        "defaultValue": 16,
        "unit": "ohm",
        "decimals": 1
      },
      {
        "key": "resonanceFrequency[0]",
        "label": "Resonance Frequency 1",
        "min": 20,
        "max": 20000,
        "step": 1,
        "defaultValue": 120,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "resonanceFrequency[1]",
        "label": "Resonance Frequency 2",
        "min": 20,
        "max": 20000,
        "step": 1,
        "defaultValue": 2000,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "resonanceFrequency[2]",
        "label": "Resonance Frequency 3",
        "min": 20,
        "max": 20000,
        "step": 1,
        "defaultValue": 5000,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "resonanceFrequency[3]",
        "label": "Resonance Frequency 4",
        "min": 20,
        "max": 20000,
        "step": 1,
        "defaultValue": 9000,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "resonanceFrequency[4]",
        "label": "Resonance Frequency 5",
        "min": 20,
        "max": 20000,
        "step": 1,
        "defaultValue": 60,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "resonanceQ[0]",
        "label": "Resonance Q 1",
        "min": 0.5,
        "max": 10,
        "step": 0.1,
        "defaultValue": 2,
        "unit": "",
        "decimals": 1
      },
      {
        "key": "resonanceQ[1]",
        "label": "Resonance Q 2",
        "min": 0.5,
        "max": 10,
        "step": 0.1,
        "defaultValue": 1.5,
        "unit": "",
        "decimals": 1
      },
      {
        "key": "resonanceQ[2]",
        "label": "Resonance Q 3",
        "min": 0.5,
        "max": 10,
        "step": 0.1,
        "defaultValue": 2,
        "unit": "",
        "decimals": 1
      },
      {
        "key": "resonanceQ[3]",
        "label": "Resonance Q 4",
        "min": 0.5,
        "max": 10,
        "step": 0.1,
        "defaultValue": 3,
        "unit": "",
        "decimals": 1
      },
      {
        "key": "resonanceQ[4]",
        "label": "Resonance Q 5",
        "min": 0.5,
        "max": 10,
        "step": 0.1,
        "defaultValue": 1.5,
        "unit": "",
        "decimals": 1
      },
      {
        "key": "resonanceImpedance[0]",
        "label": "Resonance Impedance 1",
        "min": 16,
        "max": 116,
        "step": 0.5,
        "defaultValue": 48,
        "unit": "ohm",
        "decimals": 1
      },
      {
        "key": "resonanceImpedance[1]",
        "label": "Resonance Impedance 2",
        "min": 16,
        "max": 116,
        "step": 0.5,
        "defaultValue": 36,
        "unit": "ohm",
        "decimals": 1
      },
      {
        "key": "resonanceImpedance[2]",
        "label": "Resonance Impedance 3",
        "min": 16,
        "max": 116,
        "step": 0.5,
        "defaultValue": 64,
        "unit": "ohm",
        "decimals": 1
      },
      {
        "key": "resonanceImpedance[3]",
        "label": "Resonance Impedance 4",
        "min": 16,
        "max": 116,
        "step": 0.5,
        "defaultValue": 80,
        "unit": "ohm",
        "decimals": 1
      },
      {
        "key": "resonanceImpedance[4]",
        "label": "Resonance Impedance 5",
        "min": 16,
        "max": 116,
        "step": 0.5,
        "defaultValue": 64,
        "unit": "ohm",
        "decimals": 1
      },
      {
        "key": "resonanceEnabled[0]",
        "label": "Resonance Enabled 1",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "resonanceEnabled[1]",
        "label": "Resonance Enabled 2",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "resonanceEnabled[2]",
        "label": "Resonance Enabled 3",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "resonanceEnabled[3]",
        "label": "Resonance Enabled 4",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "resonanceEnabled[4]",
        "label": "Resonance Enabled 5",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      }
    ],
    "descriptionJa": "イヤホンケーブルのインピーダンスによって生じる周波数特性の変化をモデリングします。"
  },
  {
    "type": "FifteenBandGEQ",
    "category": "EQ",
    "description": "Provides fifteen fixed-frequency graphic equalizer bands.",
    "params": [
      {
        "key": "bandGain[0]",
        "label": "Band Gain 1",
        "min": -12,
        "max": 12,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "bandGain[1]",
        "label": "Band Gain 2",
        "min": -12,
        "max": 12,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "bandGain[2]",
        "label": "Band Gain 3",
        "min": -12,
        "max": 12,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "bandGain[3]",
        "label": "Band Gain 4",
        "min": -12,
        "max": 12,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "bandGain[4]",
        "label": "Band Gain 5",
        "min": -12,
        "max": 12,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "bandGain[5]",
        "label": "Band Gain 6",
        "min": -12,
        "max": 12,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "bandGain[6]",
        "label": "Band Gain 7",
        "min": -12,
        "max": 12,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "bandGain[7]",
        "label": "Band Gain 8",
        "min": -12,
        "max": 12,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "bandGain[8]",
        "label": "Band Gain 9",
        "min": -12,
        "max": 12,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "bandGain[9]",
        "label": "Band Gain 10",
        "min": -12,
        "max": 12,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "bandGain[10]",
        "label": "Band Gain 11",
        "min": -12,
        "max": 12,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "bandGain[11]",
        "label": "Band Gain 12",
        "min": -12,
        "max": 12,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "bandGain[12]",
        "label": "Band Gain 13",
        "min": -12,
        "max": 12,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "bandGain[13]",
        "label": "Band Gain 14",
        "min": -12,
        "max": 12,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "bandGain[14]",
        "label": "Band Gain 15",
        "min": -12,
        "max": 12,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      }
    ],
    "descriptionJa": "15バンドの固定周波数グラフィックイコライザーです。"
  },
  {
    "type": "FifteenBandPEQ",
    "category": "EQ",
    "description": "Provides fifteen configurable parametric equalizer bands.",
    "params": [
      {
        "key": "frequencies[0]",
        "label": "Frequencies 1",
        "min": 20,
        "max": 20000,
        "step": 1,
        "defaultValue": 25,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "frequencies[1]",
        "label": "Frequencies 2",
        "min": 20,
        "max": 20000,
        "step": 1,
        "defaultValue": 40,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "frequencies[2]",
        "label": "Frequencies 3",
        "min": 20,
        "max": 20000,
        "step": 1,
        "defaultValue": 63,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "frequencies[3]",
        "label": "Frequencies 4",
        "min": 20,
        "max": 20000,
        "step": 1,
        "defaultValue": 100,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "frequencies[4]",
        "label": "Frequencies 5",
        "min": 20,
        "max": 20000,
        "step": 1,
        "defaultValue": 160,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "frequencies[5]",
        "label": "Frequencies 6",
        "min": 20,
        "max": 20000,
        "step": 1,
        "defaultValue": 250,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "frequencies[6]",
        "label": "Frequencies 7",
        "min": 20,
        "max": 20000,
        "step": 1,
        "defaultValue": 400,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "frequencies[7]",
        "label": "Frequencies 8",
        "min": 20,
        "max": 20000,
        "step": 1,
        "defaultValue": 630,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "frequencies[8]",
        "label": "Frequencies 9",
        "min": 20,
        "max": 20000,
        "step": 1,
        "defaultValue": 1000,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "frequencies[9]",
        "label": "Frequencies 10",
        "min": 20,
        "max": 20000,
        "step": 1,
        "defaultValue": 1600,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "frequencies[10]",
        "label": "Frequencies 11",
        "min": 20,
        "max": 20000,
        "step": 1,
        "defaultValue": 2500,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "frequencies[11]",
        "label": "Frequencies 12",
        "min": 20,
        "max": 20000,
        "step": 1,
        "defaultValue": 4000,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "frequencies[12]",
        "label": "Frequencies 13",
        "min": 20,
        "max": 20000,
        "step": 1,
        "defaultValue": 6300,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "frequencies[13]",
        "label": "Frequencies 14",
        "min": 20,
        "max": 20000,
        "step": 1,
        "defaultValue": 10000,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "frequencies[14]",
        "label": "Frequencies 15",
        "min": 20,
        "max": 20000,
        "step": 1,
        "defaultValue": 16000,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "gains[0]",
        "label": "Gains 1",
        "min": -20,
        "max": 20,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "gains[1]",
        "label": "Gains 2",
        "min": -20,
        "max": 20,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "gains[2]",
        "label": "Gains 3",
        "min": -20,
        "max": 20,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "gains[3]",
        "label": "Gains 4",
        "min": -20,
        "max": 20,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "gains[4]",
        "label": "Gains 5",
        "min": -20,
        "max": 20,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "gains[5]",
        "label": "Gains 6",
        "min": -20,
        "max": 20,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "gains[6]",
        "label": "Gains 7",
        "min": -20,
        "max": 20,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "gains[7]",
        "label": "Gains 8",
        "min": -20,
        "max": 20,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "gains[8]",
        "label": "Gains 9",
        "min": -20,
        "max": 20,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "gains[9]",
        "label": "Gains 10",
        "min": -20,
        "max": 20,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "gains[10]",
        "label": "Gains 11",
        "min": -20,
        "max": 20,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "gains[11]",
        "label": "Gains 12",
        "min": -20,
        "max": 20,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "gains[12]",
        "label": "Gains 13",
        "min": -20,
        "max": 20,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "gains[13]",
        "label": "Gains 14",
        "min": -20,
        "max": 20,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "gains[14]",
        "label": "Gains 15",
        "min": -20,
        "max": 20,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "qValues[0]",
        "label": "Q Values 1",
        "min": 0.1,
        "max": 10,
        "step": 0.1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 1
      },
      {
        "key": "qValues[1]",
        "label": "Q Values 2",
        "min": 0.1,
        "max": 10,
        "step": 0.1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 1
      },
      {
        "key": "qValues[2]",
        "label": "Q Values 3",
        "min": 0.1,
        "max": 10,
        "step": 0.1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 1
      },
      {
        "key": "qValues[3]",
        "label": "Q Values 4",
        "min": 0.1,
        "max": 10,
        "step": 0.1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 1
      },
      {
        "key": "qValues[4]",
        "label": "Q Values 5",
        "min": 0.1,
        "max": 10,
        "step": 0.1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 1
      },
      {
        "key": "qValues[5]",
        "label": "Q Values 6",
        "min": 0.1,
        "max": 10,
        "step": 0.1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 1
      },
      {
        "key": "qValues[6]",
        "label": "Q Values 7",
        "min": 0.1,
        "max": 10,
        "step": 0.1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 1
      },
      {
        "key": "qValues[7]",
        "label": "Q Values 8",
        "min": 0.1,
        "max": 10,
        "step": 0.1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 1
      },
      {
        "key": "qValues[8]",
        "label": "Q Values 9",
        "min": 0.1,
        "max": 10,
        "step": 0.1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 1
      },
      {
        "key": "qValues[9]",
        "label": "Q Values 10",
        "min": 0.1,
        "max": 10,
        "step": 0.1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 1
      },
      {
        "key": "qValues[10]",
        "label": "Q Values 11",
        "min": 0.1,
        "max": 10,
        "step": 0.1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 1
      },
      {
        "key": "qValues[11]",
        "label": "Q Values 12",
        "min": 0.1,
        "max": 10,
        "step": 0.1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 1
      },
      {
        "key": "qValues[12]",
        "label": "Q Values 13",
        "min": 0.1,
        "max": 10,
        "step": 0.1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 1
      },
      {
        "key": "qValues[13]",
        "label": "Q Values 14",
        "min": 0.1,
        "max": 10,
        "step": 0.1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 1
      },
      {
        "key": "qValues[14]",
        "label": "Q Values 15",
        "min": 0.1,
        "max": 10,
        "step": 0.1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 1
      },
      {
        "key": "filterTypes[0]",
        "label": "Filter Types 1",
        "min": 0,
        "max": 7,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "peaking",
          "lowPass",
          "highPass",
          "lowShelf",
          "highShelf",
          "bandPass",
          "notch",
          "allPass"
        ]
      },
      {
        "key": "filterTypes[1]",
        "label": "Filter Types 2",
        "min": 0,
        "max": 7,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "peaking",
          "lowPass",
          "highPass",
          "lowShelf",
          "highShelf",
          "bandPass",
          "notch",
          "allPass"
        ]
      },
      {
        "key": "filterTypes[2]",
        "label": "Filter Types 3",
        "min": 0,
        "max": 7,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "peaking",
          "lowPass",
          "highPass",
          "lowShelf",
          "highShelf",
          "bandPass",
          "notch",
          "allPass"
        ]
      },
      {
        "key": "filterTypes[3]",
        "label": "Filter Types 4",
        "min": 0,
        "max": 7,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "peaking",
          "lowPass",
          "highPass",
          "lowShelf",
          "highShelf",
          "bandPass",
          "notch",
          "allPass"
        ]
      },
      {
        "key": "filterTypes[4]",
        "label": "Filter Types 5",
        "min": 0,
        "max": 7,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "peaking",
          "lowPass",
          "highPass",
          "lowShelf",
          "highShelf",
          "bandPass",
          "notch",
          "allPass"
        ]
      },
      {
        "key": "filterTypes[5]",
        "label": "Filter Types 6",
        "min": 0,
        "max": 7,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "peaking",
          "lowPass",
          "highPass",
          "lowShelf",
          "highShelf",
          "bandPass",
          "notch",
          "allPass"
        ]
      },
      {
        "key": "filterTypes[6]",
        "label": "Filter Types 7",
        "min": 0,
        "max": 7,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "peaking",
          "lowPass",
          "highPass",
          "lowShelf",
          "highShelf",
          "bandPass",
          "notch",
          "allPass"
        ]
      },
      {
        "key": "filterTypes[7]",
        "label": "Filter Types 8",
        "min": 0,
        "max": 7,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "peaking",
          "lowPass",
          "highPass",
          "lowShelf",
          "highShelf",
          "bandPass",
          "notch",
          "allPass"
        ]
      },
      {
        "key": "filterTypes[8]",
        "label": "Filter Types 9",
        "min": 0,
        "max": 7,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "peaking",
          "lowPass",
          "highPass",
          "lowShelf",
          "highShelf",
          "bandPass",
          "notch",
          "allPass"
        ]
      },
      {
        "key": "filterTypes[9]",
        "label": "Filter Types 10",
        "min": 0,
        "max": 7,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "peaking",
          "lowPass",
          "highPass",
          "lowShelf",
          "highShelf",
          "bandPass",
          "notch",
          "allPass"
        ]
      },
      {
        "key": "filterTypes[10]",
        "label": "Filter Types 11",
        "min": 0,
        "max": 7,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "peaking",
          "lowPass",
          "highPass",
          "lowShelf",
          "highShelf",
          "bandPass",
          "notch",
          "allPass"
        ]
      },
      {
        "key": "filterTypes[11]",
        "label": "Filter Types 12",
        "min": 0,
        "max": 7,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "peaking",
          "lowPass",
          "highPass",
          "lowShelf",
          "highShelf",
          "bandPass",
          "notch",
          "allPass"
        ]
      },
      {
        "key": "filterTypes[12]",
        "label": "Filter Types 13",
        "min": 0,
        "max": 7,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "peaking",
          "lowPass",
          "highPass",
          "lowShelf",
          "highShelf",
          "bandPass",
          "notch",
          "allPass"
        ]
      },
      {
        "key": "filterTypes[13]",
        "label": "Filter Types 14",
        "min": 0,
        "max": 7,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "peaking",
          "lowPass",
          "highPass",
          "lowShelf",
          "highShelf",
          "bandPass",
          "notch",
          "allPass"
        ]
      },
      {
        "key": "filterTypes[14]",
        "label": "Filter Types 15",
        "min": 0,
        "max": 7,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "peaking",
          "lowPass",
          "highPass",
          "lowShelf",
          "highShelf",
          "bandPass",
          "notch",
          "allPass"
        ]
      },
      {
        "key": "enabledBands[0]",
        "label": "Enabled Bands 1",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "enabledBands[1]",
        "label": "Enabled Bands 2",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "enabledBands[2]",
        "label": "Enabled Bands 3",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "enabledBands[3]",
        "label": "Enabled Bands 4",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "enabledBands[4]",
        "label": "Enabled Bands 5",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "enabledBands[5]",
        "label": "Enabled Bands 6",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "enabledBands[6]",
        "label": "Enabled Bands 7",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "enabledBands[7]",
        "label": "Enabled Bands 8",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "enabledBands[8]",
        "label": "Enabled Bands 9",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "enabledBands[9]",
        "label": "Enabled Bands 10",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "enabledBands[10]",
        "label": "Enabled Bands 11",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "enabledBands[11]",
        "label": "Enabled Bands 12",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "enabledBands[12]",
        "label": "Enabled Bands 13",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "enabledBands[13]",
        "label": "Enabled Bands 14",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "enabledBands[14]",
        "label": "Enabled Bands 15",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "masterGain",
        "label": "Master Gain",
        "min": -20,
        "max": 20,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      }
    ],
    "descriptionJa": "15バンドの周波数・ゲイン・Q・フィルタ種別を調整できるパラメトリックイコライザーです。"
  },
  {
    "type": "FiveBandDynamicEQ",
    "category": "EQ",
    "description": "Applies level-dependent equalization in five configurable bands.",
    "params": [
      {
        "key": "enabledBands[0]",
        "label": "Enabled Bands 1",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "enabledBands[1]",
        "label": "Enabled Bands 2",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "enabledBands[2]",
        "label": "Enabled Bands 3",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "enabledBands[3]",
        "label": "Enabled Bands 4",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "enabledBands[4]",
        "label": "Enabled Bands 5",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "filterType[0]",
        "label": "Filter Type 1",
        "min": 0,
        "max": 2,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "pk",
          "ls",
          "hs"
        ]
      },
      {
        "key": "filterType[1]",
        "label": "Filter Type 2",
        "min": 0,
        "max": 2,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "pk",
          "ls",
          "hs"
        ]
      },
      {
        "key": "filterType[2]",
        "label": "Filter Type 3",
        "min": 0,
        "max": 2,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "pk",
          "ls",
          "hs"
        ]
      },
      {
        "key": "filterType[3]",
        "label": "Filter Type 4",
        "min": 0,
        "max": 2,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "pk",
          "ls",
          "hs"
        ]
      },
      {
        "key": "filterType[4]",
        "label": "Filter Type 5",
        "min": 0,
        "max": 2,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "pk",
          "ls",
          "hs"
        ]
      },
      {
        "key": "frequency[0]",
        "label": "Frequency 1",
        "min": 20,
        "max": 20000,
        "step": 1,
        "defaultValue": 100,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "frequency[1]",
        "label": "Frequency 2",
        "min": 20,
        "max": 20000,
        "step": 1,
        "defaultValue": 300,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "frequency[2]",
        "label": "Frequency 3",
        "min": 20,
        "max": 20000,
        "step": 1,
        "defaultValue": 1000,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "frequency[3]",
        "label": "Frequency 4",
        "min": 20,
        "max": 20000,
        "step": 1,
        "defaultValue": 3000,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "frequency[4]",
        "label": "Frequency 5",
        "min": 20,
        "max": 20000,
        "step": 1,
        "defaultValue": 10000,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "q[0]",
        "label": "Q 1",
        "min": 0.1,
        "max": 10,
        "step": 0.1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 1
      },
      {
        "key": "q[1]",
        "label": "Q 2",
        "min": 0.1,
        "max": 10,
        "step": 0.1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 1
      },
      {
        "key": "q[2]",
        "label": "Q 3",
        "min": 0.1,
        "max": 10,
        "step": 0.1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 1
      },
      {
        "key": "q[3]",
        "label": "Q 4",
        "min": 0.1,
        "max": 10,
        "step": 0.1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 1
      },
      {
        "key": "q[4]",
        "label": "Q 5",
        "min": 0.1,
        "max": 10,
        "step": 0.1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 1
      },
      {
        "key": "maxGain[0]",
        "label": "Max Gain 1",
        "min": 0,
        "max": 24,
        "step": 0.1,
        "defaultValue": 6,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "maxGain[1]",
        "label": "Max Gain 2",
        "min": 0,
        "max": 24,
        "step": 0.1,
        "defaultValue": 6,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "maxGain[2]",
        "label": "Max Gain 3",
        "min": 0,
        "max": 24,
        "step": 0.1,
        "defaultValue": 6,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "maxGain[3]",
        "label": "Max Gain 4",
        "min": 0,
        "max": 24,
        "step": 0.1,
        "defaultValue": 6,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "maxGain[4]",
        "label": "Max Gain 5",
        "min": 0,
        "max": 24,
        "step": 0.1,
        "defaultValue": 6,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "threshold[0]",
        "label": "Threshold 1",
        "min": -60,
        "max": 0,
        "step": 0.5,
        "defaultValue": -18,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "threshold[1]",
        "label": "Threshold 2",
        "min": -60,
        "max": 0,
        "step": 0.5,
        "defaultValue": -21,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "threshold[2]",
        "label": "Threshold 3",
        "min": -60,
        "max": 0,
        "step": 0.5,
        "defaultValue": -24,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "threshold[3]",
        "label": "Threshold 4",
        "min": -60,
        "max": 0,
        "step": 0.5,
        "defaultValue": -27,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "threshold[4]",
        "label": "Threshold 5",
        "min": -60,
        "max": 0,
        "step": 0.5,
        "defaultValue": -30,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "ratio[0]",
        "label": "Ratio 1",
        "min": 0.1,
        "max": 100,
        "step": 0.5,
        "defaultValue": 2,
        "unit": "",
        "decimals": 1
      },
      {
        "key": "ratio[1]",
        "label": "Ratio 2",
        "min": 0.1,
        "max": 100,
        "step": 0.5,
        "defaultValue": 2,
        "unit": "",
        "decimals": 1
      },
      {
        "key": "ratio[2]",
        "label": "Ratio 3",
        "min": 0.1,
        "max": 100,
        "step": 0.5,
        "defaultValue": 2,
        "unit": "",
        "decimals": 1
      },
      {
        "key": "ratio[3]",
        "label": "Ratio 4",
        "min": 0.1,
        "max": 100,
        "step": 0.5,
        "defaultValue": 2,
        "unit": "",
        "decimals": 1
      },
      {
        "key": "ratio[4]",
        "label": "Ratio 5",
        "min": 0.1,
        "max": 100,
        "step": 0.5,
        "defaultValue": 2,
        "unit": "",
        "decimals": 1
      },
      {
        "key": "knee[0]",
        "label": "Knee 1",
        "min": 0,
        "max": 10,
        "step": 0.1,
        "defaultValue": 3,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "knee[1]",
        "label": "Knee 2",
        "min": 0,
        "max": 10,
        "step": 0.1,
        "defaultValue": 3,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "knee[2]",
        "label": "Knee 3",
        "min": 0,
        "max": 10,
        "step": 0.1,
        "defaultValue": 3,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "knee[3]",
        "label": "Knee 4",
        "min": 0,
        "max": 10,
        "step": 0.1,
        "defaultValue": 3,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "knee[4]",
        "label": "Knee 5",
        "min": 0,
        "max": 10,
        "step": 0.1,
        "defaultValue": 3,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "attack[0]",
        "label": "Attack 1",
        "min": 0.1,
        "max": 100,
        "step": 0.5,
        "defaultValue": 10,
        "unit": "ms",
        "decimals": 1
      },
      {
        "key": "attack[1]",
        "label": "Attack 2",
        "min": 0.1,
        "max": 100,
        "step": 0.5,
        "defaultValue": 10,
        "unit": "ms",
        "decimals": 1
      },
      {
        "key": "attack[2]",
        "label": "Attack 3",
        "min": 0.1,
        "max": 100,
        "step": 0.5,
        "defaultValue": 10,
        "unit": "ms",
        "decimals": 1
      },
      {
        "key": "attack[3]",
        "label": "Attack 4",
        "min": 0.1,
        "max": 100,
        "step": 0.5,
        "defaultValue": 10,
        "unit": "ms",
        "decimals": 1
      },
      {
        "key": "attack[4]",
        "label": "Attack 5",
        "min": 0.1,
        "max": 100,
        "step": 0.5,
        "defaultValue": 10,
        "unit": "ms",
        "decimals": 1
      },
      {
        "key": "release[0]",
        "label": "Release 1",
        "min": 1,
        "max": 1000,
        "step": 1,
        "defaultValue": 100,
        "unit": "ms",
        "decimals": 0
      },
      {
        "key": "release[1]",
        "label": "Release 2",
        "min": 1,
        "max": 1000,
        "step": 1,
        "defaultValue": 100,
        "unit": "ms",
        "decimals": 0
      },
      {
        "key": "release[2]",
        "label": "Release 3",
        "min": 1,
        "max": 1000,
        "step": 1,
        "defaultValue": 100,
        "unit": "ms",
        "decimals": 0
      },
      {
        "key": "release[3]",
        "label": "Release 4",
        "min": 1,
        "max": 1000,
        "step": 1,
        "defaultValue": 100,
        "unit": "ms",
        "decimals": 0
      },
      {
        "key": "release[4]",
        "label": "Release 5",
        "min": 1,
        "max": 1000,
        "step": 1,
        "defaultValue": 100,
        "unit": "ms",
        "decimals": 0
      },
      {
        "key": "sidechainFrequency[0]",
        "label": "Sidechain Frequency 1",
        "min": 20,
        "max": 20000,
        "step": 1,
        "defaultValue": 100,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "sidechainFrequency[1]",
        "label": "Sidechain Frequency 2",
        "min": 20,
        "max": 20000,
        "step": 1,
        "defaultValue": 300,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "sidechainFrequency[2]",
        "label": "Sidechain Frequency 3",
        "min": 20,
        "max": 20000,
        "step": 1,
        "defaultValue": 1000,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "sidechainFrequency[3]",
        "label": "Sidechain Frequency 4",
        "min": 20,
        "max": 20000,
        "step": 1,
        "defaultValue": 3000,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "sidechainFrequency[4]",
        "label": "Sidechain Frequency 5",
        "min": 20,
        "max": 20000,
        "step": 1,
        "defaultValue": 10000,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "sidechainQ[0]",
        "label": "Sidechain Q 1",
        "min": 0.1,
        "max": 10,
        "step": 0.1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 1
      },
      {
        "key": "sidechainQ[1]",
        "label": "Sidechain Q 2",
        "min": 0.1,
        "max": 10,
        "step": 0.1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 1
      },
      {
        "key": "sidechainQ[2]",
        "label": "Sidechain Q 3",
        "min": 0.1,
        "max": 10,
        "step": 0.1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 1
      },
      {
        "key": "sidechainQ[3]",
        "label": "Sidechain Q 4",
        "min": 0.1,
        "max": 10,
        "step": 0.1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 1
      },
      {
        "key": "sidechainQ[4]",
        "label": "Sidechain Q 5",
        "min": 0.1,
        "max": 10,
        "step": 0.1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 1
      }
    ],
    "descriptionJa": "5バンドで入力レベルに応じて動作するダイナミックイコライザーです。"
  },
  {
    "type": "FiveBandFIRPEQ",
    "category": "EQ",
    "description": "Applies an externally prepared FIR response for five-band equalization.",
    "params": [
      {
        "key": "latencyMode",
        "label": "Latency Mode",
        "min": 0,
        "max": 4,
        "step": 1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 0,
        "options": [
          "0",
          "128",
          "256",
          "512",
          "1024"
        ]
      },
      {
        "key": "filterDelaySamples",
        "label": "Filter Delay Samples",
        "min": 0,
        "max": 65536,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0
      }
    ],
    "descriptionJa": "5バンドイコライジング用の外部準備FIR応答を適用します。"
  },
  {
    "type": "FiveBandPEQ",
    "category": "EQ",
    "description": "Provides five configurable parametric equalizer bands.",
    "params": [
      {
        "key": "frequencies[0]",
        "label": "Frequencies 1",
        "min": 20,
        "max": 20000,
        "step": 1,
        "defaultValue": 100,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "frequencies[1]",
        "label": "Frequencies 2",
        "min": 20,
        "max": 20000,
        "step": 1,
        "defaultValue": 316,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "frequencies[2]",
        "label": "Frequencies 3",
        "min": 20,
        "max": 20000,
        "step": 1,
        "defaultValue": 1000,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "frequencies[3]",
        "label": "Frequencies 4",
        "min": 20,
        "max": 20000,
        "step": 1,
        "defaultValue": 3160,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "frequencies[4]",
        "label": "Frequencies 5",
        "min": 20,
        "max": 20000,
        "step": 1,
        "defaultValue": 10000,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "gains[0]",
        "label": "Gains 1",
        "min": -20,
        "max": 20,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "gains[1]",
        "label": "Gains 2",
        "min": -20,
        "max": 20,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "gains[2]",
        "label": "Gains 3",
        "min": -20,
        "max": 20,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "gains[3]",
        "label": "Gains 4",
        "min": -20,
        "max": 20,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "gains[4]",
        "label": "Gains 5",
        "min": -20,
        "max": 20,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "qValues[0]",
        "label": "Q Values 1",
        "min": 0.1,
        "max": 10,
        "step": 0.1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 1
      },
      {
        "key": "qValues[1]",
        "label": "Q Values 2",
        "min": 0.1,
        "max": 10,
        "step": 0.1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 1
      },
      {
        "key": "qValues[2]",
        "label": "Q Values 3",
        "min": 0.1,
        "max": 10,
        "step": 0.1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 1
      },
      {
        "key": "qValues[3]",
        "label": "Q Values 4",
        "min": 0.1,
        "max": 10,
        "step": 0.1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 1
      },
      {
        "key": "qValues[4]",
        "label": "Q Values 5",
        "min": 0.1,
        "max": 10,
        "step": 0.1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 1
      },
      {
        "key": "filterTypes[0]",
        "label": "Filter Types 1",
        "min": 0,
        "max": 7,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "peaking",
          "lowPass",
          "highPass",
          "lowShelf",
          "highShelf",
          "bandPass",
          "notch",
          "allPass"
        ]
      },
      {
        "key": "filterTypes[1]",
        "label": "Filter Types 2",
        "min": 0,
        "max": 7,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "peaking",
          "lowPass",
          "highPass",
          "lowShelf",
          "highShelf",
          "bandPass",
          "notch",
          "allPass"
        ]
      },
      {
        "key": "filterTypes[2]",
        "label": "Filter Types 3",
        "min": 0,
        "max": 7,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "peaking",
          "lowPass",
          "highPass",
          "lowShelf",
          "highShelf",
          "bandPass",
          "notch",
          "allPass"
        ]
      },
      {
        "key": "filterTypes[3]",
        "label": "Filter Types 4",
        "min": 0,
        "max": 7,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "peaking",
          "lowPass",
          "highPass",
          "lowShelf",
          "highShelf",
          "bandPass",
          "notch",
          "allPass"
        ]
      },
      {
        "key": "filterTypes[4]",
        "label": "Filter Types 5",
        "min": 0,
        "max": 7,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "peaking",
          "lowPass",
          "highPass",
          "lowShelf",
          "highShelf",
          "bandPass",
          "notch",
          "allPass"
        ]
      },
      {
        "key": "enabledBands[0]",
        "label": "Enabled Bands 1",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "enabledBands[1]",
        "label": "Enabled Bands 2",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "enabledBands[2]",
        "label": "Enabled Bands 3",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "enabledBands[3]",
        "label": "Enabled Bands 4",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "enabledBands[4]",
        "label": "Enabled Bands 5",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      }
    ],
    "descriptionJa": "5バンドの周波数・ゲイン・Q・フィルタ種別を調整できるパラメトリックイコライザーです。"
  },
  {
    "type": "GroupDelayEQ",
    "category": "EQ",
    "description": "Applies an externally prepared FIR response to adjust group delay.",
    "params": [
      {
        "key": "latencyMode",
        "label": "Latency Mode",
        "min": 0,
        "max": 4,
        "step": 1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 0,
        "options": [
          "0",
          "128",
          "256",
          "512",
          "1024"
        ]
      },
      {
        "key": "filterDelaySamples",
        "label": "Filter Delay Samples",
        "min": 0,
        "max": 65536,
        "step": 1,
        "defaultValue": 8192,
        "unit": "",
        "decimals": 0
      }
    ],
    "descriptionJa": "群遅延特性を調整するための外部準備FIR応答を適用します。"
  },
  {
    "type": "GroupDelayPEQ",
    "category": "EQ",
    "description": "Applies an externally prepared FIR response for five-band parametric group-delay adjustment.",
    "params": [
      {
        "key": "latencyMode",
        "label": "Latency Mode",
        "min": 0,
        "max": 4,
        "step": 1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 0,
        "options": [
          "0",
          "128",
          "256",
          "512",
          "1024"
        ]
      },
      {
        "key": "filterDelaySamples",
        "label": "Filter Delay Samples",
        "min": 0,
        "max": 65536,
        "step": 1,
        "defaultValue": 8192,
        "unit": "",
        "decimals": 0
      }
    ],
    "descriptionJa": "5バンドパラメトリック群遅延調整用の外部準備FIR応答を適用します。"
  },
  {
    "type": "HeadphoneEQ",
    "category": "EQ",
    "description": "Applies an externally prepared FIR response that corrects a headphone toward a target curve.",
    "params": [
      {
        "key": "latencyMode",
        "label": "Latency Mode",
        "min": 0,
        "max": 4,
        "step": 1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 0,
        "options": [
          "0",
          "128",
          "256",
          "512",
          "1024"
        ]
      },
      {
        "key": "filterDelaySamples",
        "label": "Filter Delay Samples",
        "min": 0,
        "max": 65536,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0
      }
    ],
    "descriptionJa": "ヘッドホンをターゲットカーブへ補正する外部準備FIR応答を適用します。"
  },
  {
    "type": "HiPassFilter",
    "category": "EQ",
    "description": "Attenuates frequencies below a configurable cutoff.",
    "params": [
      {
        "key": "frequency",
        "label": "Frequency",
        "min": 10,
        "max": 40000,
        "step": 1,
        "defaultValue": 1000,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "slope",
        "label": "Slope",
        "min": -48,
        "max": 1,
        "step": 1,
        "defaultValue": -24,
        "unit": "dB/oct",
        "decimals": 0,
        "options": [
          "0",
          "-12",
          "-24",
          "-36",
          "-48",
          "-60",
          "-72",
          "-84",
          "-96"
        ]
      }
    ],
    "descriptionJa": "設定したカットオフ周波数より低い帯域を減衰させます。"
  },
  {
    "type": "LoPassFilter",
    "category": "EQ",
    "description": "Attenuates frequencies above a configurable cutoff.",
    "params": [
      {
        "key": "frequency",
        "label": "Frequency",
        "min": 10,
        "max": 40000,
        "step": 1,
        "defaultValue": 1000,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "slope",
        "label": "Slope",
        "min": -48,
        "max": 1,
        "step": 1,
        "defaultValue": -24,
        "unit": "dB/oct",
        "decimals": 0,
        "options": [
          "0",
          "-12",
          "-24",
          "-36",
          "-48",
          "-60",
          "-72",
          "-84",
          "-96"
        ]
      }
    ],
    "descriptionJa": "設定したカットオフ周波数より高い帯域を減衰させます。"
  },
  {
    "type": "LoudnessEqualizer",
    "category": "EQ",
    "description": "Applies level-dependent frequency compensation based on equal-loudness behavior.",
    "params": [
      {
        "key": "averageSpl",
        "label": "Average Spl",
        "min": 60,
        "max": 96,
        "step": 0.1,
        "defaultValue": 65,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "relativeVolume",
        "label": "Relative Volume",
        "min": -30,
        "max": 12,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "lowGain",
        "label": "Low Gain",
        "min": 0,
        "max": 15,
        "step": 0.1,
        "defaultValue": 10,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "lowFrequency",
        "label": "Low Frequency",
        "min": 100,
        "max": 300,
        "step": 1,
        "defaultValue": 180,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "lowQ",
        "label": "Low Q",
        "min": 0.5,
        "max": 1,
        "step": 0.01,
        "defaultValue": 0.6,
        "unit": "",
        "decimals": 2
      },
      {
        "key": "highQ",
        "label": "High Q",
        "min": 0.5,
        "max": 1,
        "step": 0.01,
        "defaultValue": 0.6,
        "unit": "",
        "decimals": 2
      },
      {
        "key": "highGain",
        "label": "High Gain",
        "min": 0,
        "max": 15,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "highFrequency",
        "label": "High Frequency",
        "min": 3000,
        "max": 6000,
        "step": 1,
        "defaultValue": 4000,
        "unit": "Hz",
        "decimals": 0
      }
    ],
    "descriptionJa": "等ラウドネス曲線に基づき、音量レベルに応じた周波数補正を適用します。"
  },
  {
    "type": "NarrowRange",
    "category": "EQ",
    "description": "Restricts audio to a configurable frequency range.",
    "params": [
      {
        "key": "highPassFrequency",
        "label": "High Pass Frequency",
        "min": 20,
        "max": 4000,
        "step": 1,
        "defaultValue": 60,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "highPassSlope",
        "label": "High Pass Slope",
        "min": -48,
        "max": 0,
        "step": 1,
        "defaultValue": -24,
        "unit": "dB/oct",
        "decimals": 0
      },
      {
        "key": "lowPassFrequency",
        "label": "Low Pass Frequency",
        "min": 200,
        "max": 40000,
        "step": 1,
        "defaultValue": 5000,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "lowPassSlope",
        "label": "Low Pass Slope",
        "min": -48,
        "max": 0,
        "step": 1,
        "defaultValue": -12,
        "unit": "dB/oct",
        "decimals": 0
      }
    ],
    "descriptionJa": "音声の再生帯域を設定した周波数範囲内に制限します。"
  },
  {
    "type": "RoomEQ",
    "category": "EQ",
    "description": "Applies an externally prepared room-correction impulse response.",
    "params": [
      {
        "key": "latencyMode",
        "label": "Latency Mode",
        "min": 0,
        "max": 4,
        "step": 1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 0,
        "options": [
          "0",
          "128",
          "256",
          "512",
          "1024"
        ]
      },
      {
        "key": "filterDelaySamples",
        "label": "Filter Delay Samples",
        "min": 0,
        "max": 65536,
        "step": 1,
        "defaultValue": 16384,
        "unit": "",
        "decimals": 0
      },
      {
        "key": "channelDelay",
        "label": "Channel Delay",
        "min": 0,
        "max": 3840,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0
      },
      {
        "key": "outputGain",
        "label": "Output Gain",
        "min": -12,
        "max": 12,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      }
    ],
    "descriptionJa": "外部で準備されたルーム補正用インパルス応答を適用します。"
  },
  {
    "type": "TiltEQ",
    "category": "EQ",
    "description": "Tilts the tonal balance around a configurable pivot frequency.",
    "params": [
      {
        "key": "pivotFrequency",
        "label": "Pivot Frequency",
        "min": 20.085536923187668,
        "max": 19930.370438230297,
        "step": 1,
        "defaultValue": 1002.2472422902518,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "slope",
        "label": "Slope",
        "min": -12,
        "max": 12,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB/oct",
        "decimals": 1
      }
    ],
    "descriptionJa": "指定した中心周波数を軸に、低域と高域のバランスを直線的に傾けます。"
  },
  {
    "type": "TonalBalanceEQ",
    "category": "EQ",
    "description": "Measures the long-term spectrum and gently corrects it toward the typical tonal balance of released music. An averaging time of 100 s means no time limit: the measurement averages everything since creation or reset.",
    "params": [
      {
        "key": "target",
        "label": "Target",
        "min": 0,
        "max": 5,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "All",
          "Classical",
          "Electronic",
          "Pop",
          "Rock",
          "Tilt"
        ]
      },
      {
        "key": "amount",
        "label": "Amount",
        "min": 0,
        "max": 100,
        "step": 0.5,
        "defaultValue": 100,
        "unit": "%",
        "decimals": 1
      },
      {
        "key": "range",
        "label": "Range",
        "min": 0,
        "max": 12,
        "step": 0.1,
        "defaultValue": 6,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "smoothing",
        "label": "Smoothing",
        "min": 0.1667,
        "max": 2,
        "step": 0.01,
        "defaultValue": 0.5,
        "unit": "oct",
        "decimals": 2
      },
      {
        "key": "averagingTime",
        "label": "Averaging Time",
        "min": 0.1,
        "max": 100,
        "step": 0.5,
        "defaultValue": 30,
        "unit": "s",
        "decimals": 1
      },
      {
        "key": "low",
        "label": "Low",
        "min": 20,
        "max": 200,
        "step": 0.5,
        "defaultValue": 20,
        "unit": "Hz",
        "decimals": 1
      },
      {
        "key": "high",
        "label": "High",
        "min": 2000,
        "max": 20000,
        "step": 1,
        "defaultValue": 16000,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "averageSpl",
        "label": "Average Spl",
        "min": 60,
        "max": 96,
        "step": 0.1,
        "defaultValue": 83,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "adjustEnabled[0]",
        "label": "Adjust Enabled 1",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "adjustEnabled[1]",
        "label": "Adjust Enabled 2",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "adjustEnabled[2]",
        "label": "Adjust Enabled 3",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "adjustEnabled[3]",
        "label": "Adjust Enabled 4",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "adjustEnabled[4]",
        "label": "Adjust Enabled 5",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "adjustType[0]",
        "label": "Adjust Type 1",
        "min": 0,
        "max": 2,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "pk",
          "ls",
          "hs"
        ]
      },
      {
        "key": "adjustType[1]",
        "label": "Adjust Type 2",
        "min": 0,
        "max": 2,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "pk",
          "ls",
          "hs"
        ]
      },
      {
        "key": "adjustType[2]",
        "label": "Adjust Type 3",
        "min": 0,
        "max": 2,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "pk",
          "ls",
          "hs"
        ]
      },
      {
        "key": "adjustType[3]",
        "label": "Adjust Type 4",
        "min": 0,
        "max": 2,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "pk",
          "ls",
          "hs"
        ]
      },
      {
        "key": "adjustType[4]",
        "label": "Adjust Type 5",
        "min": 0,
        "max": 2,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "pk",
          "ls",
          "hs"
        ]
      },
      {
        "key": "adjustFrequency[0]",
        "label": "Adjust Frequency 1",
        "min": 20,
        "max": 20000,
        "step": 1,
        "defaultValue": 100,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "adjustFrequency[1]",
        "label": "Adjust Frequency 2",
        "min": 20,
        "max": 20000,
        "step": 1,
        "defaultValue": 316,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "adjustFrequency[2]",
        "label": "Adjust Frequency 3",
        "min": 20,
        "max": 20000,
        "step": 1,
        "defaultValue": 1000,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "adjustFrequency[3]",
        "label": "Adjust Frequency 4",
        "min": 20,
        "max": 20000,
        "step": 1,
        "defaultValue": 3160,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "adjustFrequency[4]",
        "label": "Adjust Frequency 5",
        "min": 20,
        "max": 20000,
        "step": 1,
        "defaultValue": 10000,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "adjustGain[0]",
        "label": "Adjust Gain 1",
        "min": -20,
        "max": 20,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "adjustGain[1]",
        "label": "Adjust Gain 2",
        "min": -20,
        "max": 20,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "adjustGain[2]",
        "label": "Adjust Gain 3",
        "min": -20,
        "max": 20,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "adjustGain[3]",
        "label": "Adjust Gain 4",
        "min": -20,
        "max": 20,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "adjustGain[4]",
        "label": "Adjust Gain 5",
        "min": -20,
        "max": 20,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "adjustQ[0]",
        "label": "Adjust Q 1",
        "min": 0.1,
        "max": 10,
        "step": 0.1,
        "defaultValue": 0.7,
        "unit": "",
        "decimals": 1
      },
      {
        "key": "adjustQ[1]",
        "label": "Adjust Q 2",
        "min": 0.1,
        "max": 10,
        "step": 0.1,
        "defaultValue": 0.7,
        "unit": "",
        "decimals": 1
      },
      {
        "key": "adjustQ[2]",
        "label": "Adjust Q 3",
        "min": 0.1,
        "max": 10,
        "step": 0.1,
        "defaultValue": 0.7,
        "unit": "",
        "decimals": 1
      },
      {
        "key": "adjustQ[3]",
        "label": "Adjust Q 4",
        "min": 0.1,
        "max": 10,
        "step": 0.1,
        "defaultValue": 0.7,
        "unit": "",
        "decimals": 1
      },
      {
        "key": "adjustQ[4]",
        "label": "Adjust Q 5",
        "min": 0.1,
        "max": 10,
        "step": 0.1,
        "defaultValue": 0.7,
        "unit": "",
        "decimals": 1
      },
      {
        "key": "tiltSlope",
        "label": "Tilt Slope",
        "min": -18,
        "max": 0,
        "step": 0.1,
        "defaultValue": -6,
        "unit": "dB/oct",
        "decimals": 1
      },
      {
        "key": "tiltCorner",
        "label": "Tilt Corner",
        "min": 20,
        "max": 1000,
        "step": 1,
        "defaultValue": 250,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "measurementPaused",
        "label": "Measurement Paused",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      }
    ],
    "descriptionJa": "長期スペクトラムを測定し、一般的な音楽のトーナルバランスへ穏やかに補正します（100秒は時間制限なしの全期間平均）。"
  },
  {
    "type": "ToneControl",
    "category": "EQ",
    "description": "Adjusts bass, midrange, and treble with broad tone-control curves.",
    "params": [
      {
        "key": "bass",
        "label": "Bass",
        "min": -24,
        "max": 24,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "mid",
        "label": "Mid",
        "min": -24,
        "max": 24,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "treble",
        "label": "Treble",
        "min": -24,
        "max": 24,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      }
    ],
    "descriptionJa": "低音（Bass）・中音（Mid）・高音（Treble）を広帯域カーブで調整します。"
  },
  {
    "type": "AMRadioSimulator",
    "category": "Lo-Fi",
    "description": "Models bandwidth, distortion, interference, and noise associated with AM radio.",
    "params": [
      {
        "key": "radio",
        "label": "Radio",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "txBandwidth",
        "label": "Tx Bandwidth",
        "min": 2,
        "max": 10,
        "step": 0.1,
        "defaultValue": 6,
        "unit": "kHz",
        "decimals": 1
      },
      {
        "key": "preEmphasis",
        "label": "Pre Emphasis",
        "min": 0,
        "max": 100,
        "step": 0.5,
        "defaultValue": 50,
        "unit": "%",
        "decimals": 1
      },
      {
        "key": "modDepth",
        "label": "Mod Depth",
        "min": 10,
        "max": 125,
        "step": 0.5,
        "defaultValue": 90,
        "unit": "%",
        "decimals": 1
      },
      {
        "key": "compression",
        "label": "Compression",
        "min": 0,
        "max": 20,
        "step": 0.1,
        "defaultValue": 6,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "stereoMode",
        "label": "Stereo Mode",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Mono",
          "C-QUAM"
        ]
      },
      {
        "key": "signal",
        "label": "Signal",
        "min": -50,
        "max": 0,
        "step": 0.5,
        "defaultValue": -12,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "skywave",
        "label": "Skywave",
        "min": 0,
        "max": 100,
        "step": 0.5,
        "defaultValue": 1,
        "unit": "%",
        "decimals": 1
      },
      {
        "key": "fadingSpeed",
        "label": "Fading Speed",
        "min": 0.05,
        "max": 2,
        "step": 0.01,
        "defaultValue": 0.15,
        "unit": "Hz",
        "decimals": 2
      },
      {
        "key": "staticRate",
        "label": "Static Rate",
        "min": 0,
        "max": 100,
        "step": 0.1,
        "defaultValue": 0.3,
        "unit": "/s",
        "decimals": 1
      },
      {
        "key": "interference",
        "label": "Interference",
        "min": -80,
        "max": 0,
        "step": 0.5,
        "defaultValue": -65,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "interferenceOffset",
        "label": "Interference Offset",
        "min": 5,
        "max": 10,
        "step": 0.05,
        "defaultValue": 9,
        "unit": "kHz",
        "decimals": 2
      },
      {
        "key": "tuning",
        "label": "Tuning",
        "min": -30,
        "max": 30,
        "step": 0.5,
        "defaultValue": 0,
        "unit": "kHz",
        "decimals": 1
      },
      {
        "key": "ifBandwidth",
        "label": "If Bandwidth",
        "min": 2,
        "max": 20,
        "step": 0.1,
        "defaultValue": 12,
        "unit": "kHz",
        "decimals": 1
      },
      {
        "key": "agcSpeed",
        "label": "Agc Speed",
        "min": 0,
        "max": 2,
        "step": 1,
        "defaultValue": 2,
        "unit": "",
        "decimals": 0,
        "options": [
          "Slow",
          "Mid",
          "Fast"
        ]
      },
      {
        "key": "detectorRc",
        "label": "Detector Rc",
        "min": 20,
        "max": 500,
        "step": 0.5,
        "defaultValue": 50,
        "unit": "us",
        "decimals": 1
      },
      {
        "key": "hum",
        "label": "Hum",
        "min": -80,
        "max": -20,
        "step": 0.5,
        "defaultValue": -70,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "humFrequency",
        "label": "Hum Frequency",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "50",
          "60"
        ]
      },
      {
        "key": "speaker",
        "label": "Speaker",
        "min": 0,
        "max": 2,
        "step": 1,
        "defaultValue": 2,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "Small",
          "Table"
        ]
      },
      {
        "key": "outputGain",
        "label": "Output Gain",
        "min": -24,
        "max": 24,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "mix",
        "label": "Mix",
        "min": 0,
        "max": 100,
        "step": 0.5,
        "defaultValue": 100,
        "unit": "%",
        "decimals": 1
      }
    ],
    "descriptionJa": "AMラジオ特有の帯域制限、歪み、混信、ノイズをモデリングします。"
  },
  {
    "type": "BitCrusher",
    "category": "Lo-Fi",
    "description": "Reduces amplitude resolution and sample-rate fidelity for digital quantization effects.",
    "params": [
      {
        "key": "bitDepth",
        "label": "Bit Depth",
        "min": 4,
        "max": 24,
        "step": 1,
        "defaultValue": 8,
        "unit": "",
        "decimals": 0
      },
      {
        "key": "tpdfDither",
        "label": "Tpdf Dither",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "zohFrequency",
        "label": "Zoh Frequency",
        "min": 4000,
        "max": 96000,
        "step": 1,
        "defaultValue": 44100,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "bitError",
        "label": "Bit Error",
        "min": 0,
        "max": 10,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "%",
        "decimals": 1
      },
      {
        "key": "seed",
        "label": "Seed",
        "min": 0,
        "max": 1000,
        "step": 1,
        "defaultValue": 11,
        "unit": "",
        "decimals": 0
      }
    ],
    "descriptionJa": "ビット深度とサンプルレートを下げて、デジタル量子化によるLo-Fi効果を加えます。"
  },
  {
    "type": "BluetoothSBCSimulator",
    "category": "Lo-Fi",
    "description": "Models Bluetooth SBC audio coding with bitpool, channel-mode, and seeded packet-loss behavior.",
    "params": [
      {
        "key": "bitpool",
        "label": "Bitpool",
        "min": 2,
        "max": 53,
        "step": 1,
        "defaultValue": 35,
        "unit": "",
        "decimals": 0
      },
      {
        "key": "channelMode",
        "label": "Channel Mode",
        "min": 0,
        "max": 2,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Joint Stereo",
          "Stereo",
          "Dual Channel"
        ]
      },
      {
        "key": "blocks",
        "label": "Blocks",
        "min": 0,
        "max": 3,
        "step": 1,
        "defaultValue": 3,
        "unit": "",
        "decimals": 0,
        "options": [
          "4",
          "8",
          "12",
          "16"
        ]
      },
      {
        "key": "outputGain",
        "label": "Output Gain",
        "min": -24,
        "max": 12,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "mix",
        "label": "Mix",
        "min": 0,
        "max": 100,
        "step": 0.5,
        "defaultValue": 100,
        "unit": "%",
        "decimals": 1
      },
      {
        "key": "packetLoss",
        "label": "Packet Loss",
        "min": 0,
        "max": 20,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "%",
        "decimals": 1
      }
    ],
    "descriptionJa": "ビットプール、チャンネルモード、パケットロスを含むBluetooth SBC音声コーデックをモデリングします。"
  },
  {
    "type": "CassetteArtifacts",
    "category": "Lo-Fi",
    "description": "Models the record and reproduce chain of a compact-cassette deck, including Dolby B/C, saturation, wow and flutter, hiss, dropouts, and azimuth error.",
    "params": [
      {
        "key": "deckGrade",
        "label": "Deck Grade",
        "min": 0,
        "max": 3,
        "step": 1,
        "defaultValue": 2,
        "unit": "",
        "decimals": 0,
        "options": [
          "Reference",
          "Hi-Fi",
          "Consumer",
          "Portable"
        ]
      },
      {
        "key": "tapeType",
        "label": "Tape Type",
        "min": 0,
        "max": 2,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Type I",
          "Type II",
          "Type IV"
        ]
      },
      {
        "key": "noiseReduction",
        "label": "Noise Reduction",
        "min": 0,
        "max": 2,
        "step": 1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "Dolby B",
          "Dolby C"
        ]
      },
      {
        "key": "bias",
        "label": "Bias",
        "min": -6,
        "max": 6,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "recordLevel",
        "label": "Record Level",
        "min": -12,
        "max": 18,
        "step": 0.1,
        "defaultValue": 9,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "wowFlutter",
        "label": "Wow Flutter",
        "min": 0,
        "max": 3,
        "step": 0.05,
        "defaultValue": 0.2,
        "unit": "%",
        "decimals": 2
      },
      {
        "key": "hiss",
        "label": "Hiss",
        "min": -92,
        "max": -42,
        "step": 0.5,
        "defaultValue": -60.5,
        "unit": "dB re 250 nWb/m",
        "decimals": 1
      },
      {
        "key": "dropouts",
        "label": "Dropouts",
        "min": 0,
        "max": 20,
        "step": 0.1,
        "defaultValue": 2,
        "unit": "events/min",
        "decimals": 1
      },
      {
        "key": "azimuth",
        "label": "Azimuth",
        "min": -6,
        "max": 6,
        "step": 0.1,
        "defaultValue": 2,
        "unit": "arcmin",
        "decimals": 1
      },
      {
        "key": "dolbyLevelError",
        "label": "Dolby Level Error",
        "min": -3,
        "max": 3,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "output",
        "label": "Output",
        "min": -24,
        "max": 24,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "mix",
        "label": "Mix",
        "min": 0,
        "max": 100,
        "step": 0.5,
        "defaultValue": 100,
        "unit": "%",
        "decimals": 1
      },
      {
        "key": "mode",
        "label": "Mode",
        "min": 0,
        "max": 4,
        "step": 1,
        "defaultValue": 2,
        "unit": "",
        "decimals": 0,
        "options": [
          "Encode Only",
          "Encode + Artifacts",
          "All",
          "Artifacts + Decode",
          "Decode Only"
        ]
      }
    ],
    "descriptionJa": "Dolby B/C、飽和、ワウ・フラッター、ヒスノイズ、ドロップアウト、アジマス誤差を含むカセットデッキの録音・再生系を再現します。"
  },
  {
    "type": "DigitalErrorEmulator",
    "category": "Lo-Fi",
    "description": "Introduces deterministic seeded digital transmission errors at a controlled rate.",
    "params": [
      {
        "key": "bitErrorRate",
        "label": "Bit Error Rate",
        "min": 1e-12,
        "max": 0.01,
        "step": 1e-06,
        "defaultValue": 1e-06,
        "unit": "",
        "decimals": 6
      },
      {
        "key": "mode",
        "label": "Mode",
        "min": 0,
        "max": 14,
        "step": 1,
        "defaultValue": 14,
        "unit": "",
        "decimals": 0,
        "options": [
          "1",
          "2A",
          "2B",
          "3A",
          "3B",
          "4",
          "5A",
          "5B",
          "5C",
          "6A",
          "6B",
          "8",
          "9",
          "10",
          "10A"
        ]
      },
      {
        "key": "referenceSampleRate",
        "label": "Reference Sample Rate",
        "min": 44.1,
        "max": 192,
        "step": 0.5,
        "defaultValue": 48,
        "unit": "kHz",
        "decimals": 1
      },
      {
        "key": "wetMix",
        "label": "Wet Mix",
        "min": 0,
        "max": 100,
        "step": 0.5,
        "defaultValue": 100,
        "unit": "%",
        "decimals": 1
      }
    ],
    "descriptionJa": "制御された確率で決定論的なデジタル伝送エラーを発生させます。"
  },
  {
    "type": "DSD64IMDSimulator",
    "category": "Lo-Fi",
    "description": "Models ultrasonic-noise intermodulation artifacts associated with DSD64 playback.",
    "params": [
      {
        "key": "amount",
        "label": "Amount",
        "min": -40,
        "max": 50,
        "step": 0.5,
        "defaultValue": 24,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "dryWet",
        "label": "Dry Wet",
        "min": 0,
        "max": 100,
        "step": 1,
        "defaultValue": 50,
        "unit": "%",
        "decimals": 0
      },
      {
        "key": "ultrasonicLevel",
        "label": "Ultrasonic Level",
        "min": -48,
        "max": -18,
        "step": 0.1,
        "defaultValue": -30,
        "unit": "dBFS RMS",
        "decimals": 1
      },
      {
        "key": "noiseColor",
        "label": "Noise Color",
        "min": -100,
        "max": 100,
        "step": 1,
        "defaultValue": 0,
        "unit": "%",
        "decimals": 0
      },
      {
        "key": "analogNonlinearity",
        "label": "Analog Nonlinearity",
        "min": 0,
        "max": 10,
        "step": 0.1,
        "defaultValue": 1.4,
        "unit": "%",
        "decimals": 1
      },
      {
        "key": "evenBias",
        "label": "Even Bias",
        "min": 0,
        "max": 100,
        "step": 1,
        "defaultValue": 20,
        "unit": "%",
        "decimals": 0
      },
      {
        "key": "signalCoupling",
        "label": "Signal Coupling",
        "min": 0,
        "max": 200,
        "step": 1,
        "defaultValue": 150,
        "unit": "%",
        "decimals": 0
      },
      {
        "key": "scratchTone",
        "label": "Scratch Tone",
        "min": 3,
        "max": 14,
        "step": 0.1,
        "defaultValue": 10.5,
        "unit": "kHz",
        "decimals": 1
      },
      {
        "key": "noiseTexture",
        "label": "Noise Texture",
        "min": 0,
        "max": 100,
        "step": 1,
        "defaultValue": 25,
        "unit": "%",
        "decimals": 0
      },
      {
        "key": "crossSideband",
        "label": "Cross Sideband",
        "min": 0,
        "max": 100,
        "step": 1,
        "defaultValue": 75,
        "unit": "%",
        "decimals": 0
      },
      {
        "key": "imdPathHpf",
        "label": "Imd Path Hpf",
        "min": 0,
        "max": 8,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "kHz",
        "decimals": 1
      },
      {
        "key": "outputTrim",
        "label": "Output Trim",
        "min": -24,
        "max": 12,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      }
    ],
    "descriptionJa": "DSD64再生に伴う超音波ノイズの相互変調歪み（IMD）をモデリングします。"
  },
  {
    "type": "FMRadioSimulator",
    "category": "Lo-Fi",
    "description": "Models bandwidth, stereo behavior, distortion, and noise associated with FM radio.",
    "params": [
      {
        "key": "radio",
        "label": "Radio",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "emphasis",
        "label": "Emphasis",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "50us",
          "75us"
        ]
      },
      {
        "key": "processing",
        "label": "Processing",
        "min": 0,
        "max": 18,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "signal",
        "label": "Signal",
        "min": 0,
        "max": 70,
        "step": 0.5,
        "defaultValue": 35,
        "unit": "dBuV",
        "decimals": 1
      },
      {
        "key": "tuning",
        "label": "Tuning",
        "min": -200,
        "max": 200,
        "step": 0.5,
        "defaultValue": 0,
        "unit": "kHz",
        "decimals": 1
      },
      {
        "key": "ifBandwidth",
        "label": "If Bandwidth",
        "min": 80,
        "max": 240,
        "step": 0.5,
        "defaultValue": 230,
        "unit": "kHz",
        "decimals": 1
      },
      {
        "key": "multipath",
        "label": "Multipath",
        "min": 0,
        "max": 100,
        "step": 0.5,
        "defaultValue": 0,
        "unit": "%",
        "decimals": 1
      },
      {
        "key": "pathDelay",
        "label": "Path Delay",
        "min": 0.5,
        "max": 50,
        "step": 0.1,
        "defaultValue": 5,
        "unit": "us",
        "decimals": 1
      },
      {
        "key": "fading",
        "label": "Fading",
        "min": 0,
        "max": 20,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "Hz",
        "decimals": 1
      },
      {
        "key": "stereo",
        "label": "Stereo",
        "min": 0,
        "max": 2,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Auto",
          "Stereo",
          "Mono"
        ]
      },
      {
        "key": "outputGain",
        "label": "Output Gain",
        "min": -24,
        "max": 24,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "mix",
        "label": "Mix",
        "min": 0,
        "max": 100,
        "step": 0.5,
        "defaultValue": 100,
        "unit": "%",
        "decimals": 1
      }
    ],
    "descriptionJa": "FMラジオ特有の帯域制限、ステレオ挙動、歪み、ノイズをモデリングします。"
  },
  {
    "type": "G726ADPCMSimulator",
    "category": "Lo-Fi",
    "description": "Models G.726 ADPCM speech coding from 16 to 40 kbit/s with seeded radio bit errors.",
    "params": [
      {
        "key": "bitrate",
        "label": "Bitrate",
        "min": 0,
        "max": 3,
        "step": 1,
        "defaultValue": 2,
        "unit": "kbit/s",
        "decimals": 0,
        "options": [
          "16",
          "24",
          "32",
          "40"
        ]
      },
      {
        "key": "outputGain",
        "label": "Output Gain",
        "min": -24,
        "max": 12,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "mix",
        "label": "Mix",
        "min": 0,
        "max": 100,
        "step": 1,
        "defaultValue": 100,
        "unit": "%",
        "decimals": 0
      },
      {
        "key": "radioBitErrorRate",
        "label": "Radio Bit Error Rate",
        "min": 1e-06,
        "max": 0.01,
        "step": 1e-06,
        "defaultValue": 1e-06,
        "unit": "",
        "decimals": 6
      }
    ],
    "descriptionJa": "16〜40 kbit/sのG.726 ADPCM音声符号化と無線ビットエラーをモデリングします。"
  },
  {
    "type": "GSMFullRateSimulator",
    "category": "Lo-Fi",
    "description": "Models GSM full-rate speech coding with repeated transcoding and seeded carrier interference.",
    "params": [
      {
        "key": "transcodes",
        "label": "Transcodes",
        "min": 1,
        "max": 3,
        "step": 1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 0
      },
      {
        "key": "outputGain",
        "label": "Output Gain",
        "min": -24,
        "max": 12,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "mix",
        "label": "Mix",
        "min": 0,
        "max": 100,
        "step": 1,
        "defaultValue": 100,
        "unit": "%",
        "decimals": 0
      },
      {
        "key": "carrierToInterference",
        "label": "Carrier To Interference",
        "min": 4,
        "max": 30,
        "step": 0.1,
        "defaultValue": 30,
        "unit": "dB",
        "decimals": 1
      }
    ],
    "descriptionJa": "GSMフルレート音声符号化の多重トランスコードと搬送波干渉をモデリングします。"
  },
  {
    "type": "HumGenerator",
    "category": "Lo-Fi",
    "description": "Adds power-line hum and harmonics at controlled levels.",
    "params": [
      {
        "key": "frequency",
        "label": "Frequency",
        "min": 10,
        "max": 120,
        "step": 0.5,
        "defaultValue": 50,
        "unit": "Hz",
        "decimals": 1
      },
      {
        "key": "humType",
        "label": "Hum Type",
        "min": 0,
        "max": 2,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Standard",
          "Rich",
          "Dirty"
        ]
      },
      {
        "key": "harmonics",
        "label": "Harmonics",
        "min": 0,
        "max": 100,
        "step": 1,
        "defaultValue": 50,
        "unit": "%",
        "decimals": 0
      },
      {
        "key": "tone",
        "label": "Tone",
        "min": 1,
        "max": 20,
        "step": 0.1,
        "defaultValue": 10,
        "unit": "kHz",
        "decimals": 1
      },
      {
        "key": "instability",
        "label": "Instability",
        "min": 0,
        "max": 10,
        "step": 0.1,
        "defaultValue": 1,
        "unit": "%",
        "decimals": 1
      },
      {
        "key": "level",
        "label": "Level",
        "min": -80,
        "max": 0,
        "step": 0.5,
        "defaultValue": -40,
        "unit": "dB",
        "decimals": 1
      }
    ],
    "descriptionJa": "電源ハムノイズとその高調波を調整可能なレベルで付加します。"
  },
  {
    "type": "MDSimulator",
    "category": "Lo-Fi",
    "description": "Models MiniDisc ATRAC encode and decode artifacts across the SP, LP2, and LP4 recording modes.",
    "params": [
      {
        "key": "mode",
        "label": "Mode",
        "min": 0,
        "max": 2,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "SP (292 kbps)",
          "LP2 (132 kbps)",
          "LP4 (66 kbps)"
        ]
      },
      {
        "key": "outputGain",
        "label": "Output Gain",
        "min": -24,
        "max": 12,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "mix",
        "label": "Mix",
        "min": 0,
        "max": 100,
        "step": 0.5,
        "defaultValue": 100,
        "unit": "%",
        "decimals": 1
      }
    ],
    "descriptionJa": "SP・LP2・LP4各モードにおけるMiniDisc（ATRAC）のエンコード・デコード特性を再現します。"
  },
  {
    "type": "MP3CodecSimulator",
    "category": "Lo-Fi",
    "description": "Models MP3 perceptual audio coding artifacts across bitrates, stereo modes, and reservoir use.",
    "params": [
      {
        "key": "codecRate",
        "label": "Codec Rate",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 0,
        "options": [
          "22.05 kHz (MPEG-2)",
          "44.1 kHz (MPEG-1)"
        ]
      },
      {
        "key": "bitrate",
        "label": "Bitrate",
        "min": 0,
        "max": 11,
        "step": 1,
        "defaultValue": 2,
        "unit": "",
        "decimals": 0,
        "options": [
          "32",
          "48",
          "64",
          "80",
          "96",
          "112",
          "128",
          "160",
          "192",
          "224",
          "256",
          "320"
        ]
      },
      {
        "key": "stereoMode",
        "label": "Stereo Mode",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Joint Stereo",
          "Stereo"
        ]
      },
      {
        "key": "bitReservoir",
        "label": "Bit Reservoir",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "outputGain",
        "label": "Output Gain",
        "min": -24,
        "max": 12,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "mix",
        "label": "Mix",
        "min": 0,
        "max": 100,
        "step": 0.5,
        "defaultValue": 100,
        "unit": "%",
        "decimals": 1
      }
    ],
    "descriptionJa": "ビットレート、ステレオモード、ビットリザーバーに応じたMP3の知覚符号化アーティファクトを再現します。"
  },
  {
    "type": "NoiseBlender",
    "category": "Lo-Fi",
    "description": "Adds a configurable blend of generated noise colors.",
    "params": [
      {
        "key": "noiseType",
        "label": "Noise Type",
        "min": 0,
        "max": 2,
        "step": 1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 0,
        "options": [
          "white",
          "pink",
          "brown"
        ]
      },
      {
        "key": "level",
        "label": "Level",
        "min": -96,
        "max": 0,
        "step": 0.5,
        "defaultValue": -36,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "perChannel",
        "label": "Per Channel",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      }
    ],
    "descriptionJa": "ホワイト・ピンク・ブラウンの各種ノイズを調整可能な比率で加算します。"
  },
  {
    "type": "SimpleJitter",
    "category": "Lo-Fi",
    "description": "Applies deterministic seeded sampling-time jitter.",
    "params": [
      {
        "key": "rmsJitterNanoseconds",
        "label": "Rms Jitter Nanoseconds",
        "min": 0.001,
        "max": 10000000,
        "step": 1,
        "defaultValue": 100,
        "unit": "ns",
        "decimals": 0
      }
    ],
    "descriptionJa": "決定論的なサンプリング時間ジッターを付加します。"
  },
  {
    "type": "SWRadioSimulator",
    "category": "Lo-Fi",
    "description": "Models fading, interference, limited bandwidth, and noise associated with shortwave radio.",
    "params": [
      {
        "key": "radio",
        "label": "Radio",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "txBandwidth",
        "label": "Tx Bandwidth",
        "min": 2,
        "max": 10,
        "step": 0.1,
        "defaultValue": 4.5,
        "unit": "kHz",
        "decimals": 1
      },
      {
        "key": "preEmphasis",
        "label": "Pre Emphasis",
        "min": 0,
        "max": 100,
        "step": 0.5,
        "defaultValue": 50,
        "unit": "%",
        "decimals": 1
      },
      {
        "key": "modDepth",
        "label": "Mod Depth",
        "min": 10,
        "max": 125,
        "step": 0.5,
        "defaultValue": 90,
        "unit": "%",
        "decimals": 1
      },
      {
        "key": "compression",
        "label": "Compression",
        "min": 0,
        "max": 20,
        "step": 0.1,
        "defaultValue": 6,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "signal",
        "label": "Signal",
        "min": -50,
        "max": 0,
        "step": 0.5,
        "defaultValue": -15,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "skywave",
        "label": "Skywave",
        "min": 0,
        "max": 100,
        "step": 0.5,
        "defaultValue": 55,
        "unit": "%",
        "decimals": 1
      },
      {
        "key": "fadingSpeed",
        "label": "Fading Speed",
        "min": 0.1,
        "max": 10,
        "step": 0.1,
        "defaultValue": 0.5,
        "unit": "Hz",
        "decimals": 1
      },
      {
        "key": "delaySpread",
        "label": "Delay Spread",
        "min": 0.2,
        "max": 8,
        "step": 0.1,
        "defaultValue": 1.4,
        "unit": "ms",
        "decimals": 1
      },
      {
        "key": "staticRate",
        "label": "Static Rate",
        "min": 0,
        "max": 100,
        "step": 0.5,
        "defaultValue": 2,
        "unit": "/s",
        "decimals": 1
      },
      {
        "key": "interference",
        "label": "Interference",
        "min": -80,
        "max": 0,
        "step": 0.5,
        "defaultValue": -47,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "interferenceOffset",
        "label": "Interference Offset",
        "min": 0.1,
        "max": 10,
        "step": 0.1,
        "defaultValue": 1,
        "unit": "kHz",
        "decimals": 1
      },
      {
        "key": "tuning",
        "label": "Tuning",
        "min": -5,
        "max": 5,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "kHz",
        "decimals": 1
      },
      {
        "key": "ifBandwidth",
        "label": "If Bandwidth",
        "min": 2,
        "max": 10,
        "step": 0.1,
        "defaultValue": 6,
        "unit": "kHz",
        "decimals": 1
      },
      {
        "key": "detector",
        "label": "Detector",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Envelope",
          "Synchronous"
        ]
      },
      {
        "key": "agcSpeed",
        "label": "Agc Speed",
        "min": 0,
        "max": 2,
        "step": 1,
        "defaultValue": 2,
        "unit": "",
        "decimals": 0,
        "options": [
          "Slow",
          "Mid",
          "Fast"
        ]
      },
      {
        "key": "detectorRc",
        "label": "Detector Rc",
        "min": 20,
        "max": 500,
        "step": 0.5,
        "defaultValue": 50,
        "unit": "us",
        "decimals": 1
      },
      {
        "key": "hum",
        "label": "Hum",
        "min": -80,
        "max": -20,
        "step": 0.5,
        "defaultValue": -80,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "humFrequency",
        "label": "Hum Frequency",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "50",
          "60"
        ]
      },
      {
        "key": "speaker",
        "label": "Speaker",
        "min": 0,
        "max": 2,
        "step": 1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "Small",
          "Table"
        ]
      },
      {
        "key": "outputGain",
        "label": "Output Gain",
        "min": -24,
        "max": 24,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "mix",
        "label": "Mix",
        "min": 0,
        "max": 100,
        "step": 0.5,
        "defaultValue": 100,
        "unit": "%",
        "decimals": 1
      },
      {
        "key": "mode",
        "label": "Mode",
        "min": 0,
        "max": 2,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "AM",
          "USB",
          "LSB"
        ]
      },
      {
        "key": "bfoOffset",
        "label": "Bfo Offset",
        "min": -1000,
        "max": 1000,
        "step": 1,
        "defaultValue": 0,
        "unit": "Hz",
        "decimals": 0
      }
    ],
    "descriptionJa": "短波ラジオ特有のフェージング、混信、狭帯域特性、ノイズをモデリングします。"
  },
  {
    "type": "TapeArtifacts",
    "category": "Lo-Fi",
    "description": "Models the record and reproduce chain of a reel-to-reel tape machine, including saturation, wow and flutter, hiss, and head response.",
    "params": [
      {
        "key": "speed",
        "label": "Speed",
        "min": 0,
        "max": 2,
        "step": 1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 0,
        "options": [
          "7.5",
          "15",
          "30"
        ]
      },
      {
        "key": "tape",
        "label": "Tape",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Standard",
          "Master"
        ]
      },
      {
        "key": "bias",
        "label": "Bias",
        "min": -6,
        "max": 6,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "recordLevel",
        "label": "Record Level",
        "min": -12,
        "max": 18,
        "step": 0.1,
        "defaultValue": 6,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "wowFlutter",
        "label": "Wow Flutter",
        "min": 0,
        "max": 1,
        "step": 0.01,
        "defaultValue": 0.16,
        "unit": "%",
        "decimals": 2
      },
      {
        "key": "hiss",
        "label": "Hiss",
        "min": -89,
        "max": -39,
        "step": 0.5,
        "defaultValue": -62.5,
        "unit": "dB re 320 nWb/m",
        "decimals": 1
      },
      {
        "key": "output",
        "label": "Output",
        "min": -24,
        "max": 24,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "mix",
        "label": "Mix",
        "min": 0,
        "max": 100,
        "step": 0.5,
        "defaultValue": 100,
        "unit": "%",
        "decimals": 1
      }
    ],
    "descriptionJa": "オープンリールテープ機の飽和、ワウ・フラッター、ヒスノイズ、ヘッド特性を再現します。"
  },
  {
    "type": "TVAudioSimulator",
    "category": "Lo-Fi",
    "description": "Models analogue and NICAM television sound reception, including bandwidth, stereo and programme behavior, reception impairment, and picture-related buzz.",
    "params": [
      {
        "key": "broadcast",
        "label": "Broadcast",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "standard",
        "label": "Standard",
        "min": 0,
        "max": 7,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "M/EIA-J",
          "M/BTSC",
          "M/A2",
          "B/G A2",
          "B/G NICAM",
          "I NICAM",
          "D/K Mono",
          "L AM"
        ]
      },
      {
        "key": "txMode",
        "label": "Tx Mode",
        "min": 0,
        "max": 2,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Stereo",
          "Mono",
          "Dual"
        ]
      },
      {
        "key": "processing",
        "label": "Processing",
        "min": 0,
        "max": 18,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "signal",
        "label": "Signal",
        "min": 0,
        "max": 70,
        "step": 0.5,
        "defaultValue": 35,
        "unit": "dBuV",
        "decimals": 1
      },
      {
        "key": "tuning",
        "label": "Tuning",
        "min": -200,
        "max": 200,
        "step": 0.5,
        "defaultValue": 0,
        "unit": "kHz",
        "decimals": 1
      },
      {
        "key": "ifBandwidth",
        "label": "If Bandwidth",
        "min": 80,
        "max": 240,
        "step": 0.5,
        "defaultValue": 230,
        "unit": "kHz",
        "decimals": 1
      },
      {
        "key": "multipath",
        "label": "Multipath",
        "min": 0,
        "max": 100,
        "step": 0.5,
        "defaultValue": 0,
        "unit": "%",
        "decimals": 1
      },
      {
        "key": "pathDelay",
        "label": "Path Delay",
        "min": 0.5,
        "max": 50,
        "step": 0.1,
        "defaultValue": 5,
        "unit": "us",
        "decimals": 1
      },
      {
        "key": "fading",
        "label": "Fading",
        "min": 0,
        "max": 20,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "Hz",
        "decimals": 1
      },
      {
        "key": "receiveMode",
        "label": "Receive Mode",
        "min": 0,
        "max": 3,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Auto",
          "Stereo",
          "Main",
          "Sub"
        ]
      },
      {
        "key": "buzz",
        "label": "Buzz",
        "min": -80,
        "max": -20,
        "step": 0.5,
        "defaultValue": -80,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "outputGain",
        "label": "Output Gain",
        "min": -24,
        "max": 24,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "mix",
        "label": "Mix",
        "min": 0,
        "max": 100,
        "step": 0.5,
        "defaultValue": 100,
        "unit": "%",
        "decimals": 1
      }
    ],
    "descriptionJa": "アナログおよびNICAMテレビ音声の帯域、ステレオ挙動、受信障害、映像起因のバズノイズを再現します。"
  },
  {
    "type": "VinylArtifacts",
    "category": "Lo-Fi",
    "description": "Adds deterministic seeded clicks, crackle, and surface artifacts.",
    "params": [
      {
        "key": "popsPerMinute",
        "label": "Pops Per Minute",
        "min": 0,
        "max": 120,
        "step": 1,
        "defaultValue": 20,
        "unit": "",
        "decimals": 0
      },
      {
        "key": "popLevel",
        "label": "Pop Level",
        "min": -80,
        "max": 0,
        "step": 0.5,
        "defaultValue": -24,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "cracklesPerMinute",
        "label": "Crackles Per Minute",
        "min": 0,
        "max": 2000,
        "step": 1,
        "defaultValue": 500,
        "unit": "",
        "decimals": 0
      },
      {
        "key": "crackleLevel",
        "label": "Crackle Level",
        "min": -80,
        "max": 0,
        "step": 0.5,
        "defaultValue": -33,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "hissLevel",
        "label": "Hiss Level",
        "min": -80,
        "max": 0,
        "step": 0.5,
        "defaultValue": -42,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "rumbleLevel",
        "label": "Rumble Level",
        "min": -80,
        "max": 0,
        "step": 0.5,
        "defaultValue": -50,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "crosstalk",
        "label": "Crosstalk",
        "min": 0,
        "max": 100,
        "step": 1,
        "defaultValue": 60,
        "unit": "%",
        "decimals": 0
      },
      {
        "key": "noiseProfile",
        "label": "Noise Profile",
        "min": 0,
        "max": 10,
        "step": 0.1,
        "defaultValue": 10,
        "unit": "",
        "decimals": 1
      },
      {
        "key": "wear",
        "label": "Wear",
        "min": 0,
        "max": 200,
        "step": 1,
        "defaultValue": 100,
        "unit": "%",
        "decimals": 0
      },
      {
        "key": "react",
        "label": "React",
        "min": 0,
        "max": 100,
        "step": 1,
        "defaultValue": 25,
        "unit": "%",
        "decimals": 0
      },
      {
        "key": "reactMode",
        "label": "React Mode",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Velocity",
          "Amplitude"
        ]
      },
      {
        "key": "mix",
        "label": "Mix",
        "min": 0,
        "max": 100,
        "step": 1,
        "defaultValue": 100,
        "unit": "%",
        "decimals": 0
      }
    ],
    "descriptionJa": "決定論的なクリックノイズ、クラックル、レコード表面ノイズを付加します。"
  },
  {
    "type": "VinylSimulator",
    "category": "Lo-Fi",
    "description": "Combines tonal, mechanical, and surface-noise behavior associated with vinyl playback.",
    "params": [
      {
        "key": "cutLevel",
        "label": "Cut Level",
        "min": -20,
        "max": 20,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "highFrequencyCutoff",
        "label": "High Frequency Cutoff",
        "min": 6000,
        "max": 24000,
        "step": 1,
        "defaultValue": 16000,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "bassMonoBelow",
        "label": "Bass Mono Below",
        "min": 50,
        "max": 1000,
        "step": 1,
        "defaultValue": 250,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "sideMix",
        "label": "Side Mix",
        "min": 0,
        "max": 100,
        "step": 0.5,
        "defaultValue": 70,
        "unit": "%",
        "decimals": 1
      },
      {
        "key": "speed",
        "label": "Speed",
        "min": 0,
        "max": 2,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "33⅓",
          "45",
          "78"
        ]
      },
      {
        "key": "radius",
        "label": "Radius",
        "min": 60,
        "max": 146,
        "step": 0.5,
        "defaultValue": 120,
        "unit": "mm",
        "decimals": 1
      },
      {
        "key": "roughness",
        "label": "Roughness",
        "min": 0.1,
        "max": 100,
        "step": 0.5,
        "defaultValue": 13.17,
        "unit": "nm",
        "decimals": 1
      },
      {
        "key": "dustRate",
        "label": "Dust Rate",
        "min": 0,
        "max": 10000,
        "step": 1,
        "defaultValue": 2,
        "unit": "/s",
        "decimals": 0
      },
      {
        "key": "staticRate",
        "label": "Static Rate",
        "min": 0,
        "max": 10000,
        "step": 0.01,
        "defaultValue": 0.08,
        "unit": "/s",
        "decimals": 2
      },
      {
        "key": "scratchRate",
        "label": "Scratch Rate",
        "min": 0,
        "max": 1000,
        "step": 1,
        "defaultValue": 0,
        "unit": "/s",
        "decimals": 0
      },
      {
        "key": "stylusShape",
        "label": "Stylus Shape",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 0,
        "options": [
          "Spherical",
          "Elliptical"
        ]
      },
      {
        "key": "sideRadius",
        "label": "Side Radius",
        "min": 5,
        "max": 25,
        "step": 0.1,
        "defaultValue": 18,
        "unit": "um",
        "decimals": 1
      },
      {
        "key": "scanRadius",
        "label": "Scan Radius",
        "min": 2,
        "max": 25,
        "step": 0.1,
        "defaultValue": 8,
        "unit": "um",
        "decimals": 1
      },
      {
        "key": "trackingForce",
        "label": "Tracking Force",
        "min": 0.5,
        "max": 5,
        "step": 0.05,
        "defaultValue": 2,
        "unit": "g",
        "decimals": 2
      },
      {
        "key": "tipMass",
        "label": "Tip Mass",
        "min": 0.1,
        "max": 1.5,
        "step": 0.01,
        "defaultValue": 0.4,
        "unit": "mg",
        "decimals": 2
      },
      {
        "key": "compliance",
        "label": "Compliance",
        "min": 5,
        "max": 35,
        "step": 0.1,
        "defaultValue": 15,
        "unit": "cu",
        "decimals": 1
      },
      {
        "key": "damping",
        "label": "Damping",
        "min": 0.05,
        "max": 1,
        "step": 0.01,
        "defaultValue": 0.25,
        "unit": "zeta",
        "decimals": 2
      },
      {
        "key": "quality",
        "label": "Quality",
        "min": 0,
        "max": 3,
        "step": 1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 0,
        "options": [
          "Eco",
          "Standard",
          "High",
          "Ultra"
        ]
      },
      {
        "key": "outputGain",
        "label": "Output Gain",
        "min": -24,
        "max": 24,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "mix",
        "label": "Mix",
        "min": 0,
        "max": 100,
        "step": 0.5,
        "defaultValue": 100,
        "unit": "%",
        "decimals": 1
      }
    ],
    "descriptionJa": "アナログレコード再生に伴う音色変化、機械的特性、表面ノイズを統合的に再現します。"
  },
  {
    "type": "AutoFilter",
    "category": "Modulation",
    "description": "Provides Auto Filter sweeps, Envelope Filter response, and Auto Wah movement with a resonant state-variable filter.",
    "params": [
      {
        "key": "mode",
        "label": "Mode",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "LFO",
          "Envelope"
        ]
      },
      {
        "key": "filterType",
        "label": "Filter Type",
        "min": 0,
        "max": 2,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Low-pass",
          "Band-pass",
          "High-pass"
        ]
      },
      {
        "key": "minimumFrequency",
        "label": "Minimum Frequency",
        "min": 20,
        "max": 20000,
        "step": 1,
        "defaultValue": 200,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "maximumFrequency",
        "label": "Maximum Frequency",
        "min": 20,
        "max": 20000,
        "step": 1,
        "defaultValue": 4000,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "resonance",
        "label": "Resonance",
        "min": 0.5,
        "max": 20,
        "step": 0.1,
        "defaultValue": 1.5,
        "unit": "Q",
        "decimals": 1
      },
      {
        "key": "mix",
        "label": "Mix",
        "min": 0,
        "max": 100,
        "step": 0.5,
        "defaultValue": 80,
        "unit": "%",
        "decimals": 1
      },
      {
        "key": "rate",
        "label": "Rate",
        "min": 0.05,
        "max": 20,
        "step": 0.1,
        "defaultValue": 0.5,
        "unit": "Hz",
        "decimals": 1
      },
      {
        "key": "waveform",
        "label": "Waveform",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Sine",
          "Triangle"
        ]
      },
      {
        "key": "stereoPhase",
        "label": "Stereo Phase",
        "min": 0,
        "max": 180,
        "step": 0.5,
        "defaultValue": 0,
        "unit": "deg",
        "decimals": 1
      },
      {
        "key": "sensitivity",
        "label": "Sensitivity",
        "min": 0,
        "max": 60,
        "step": 0.5,
        "defaultValue": 24,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "attack",
        "label": "Attack",
        "min": 1,
        "max": 500,
        "step": 1,
        "defaultValue": 20,
        "unit": "ms",
        "decimals": 0
      },
      {
        "key": "release",
        "label": "Release",
        "min": 10,
        "max": 2000,
        "step": 1,
        "defaultValue": 250,
        "unit": "ms",
        "decimals": 0
      },
      {
        "key": "direction",
        "label": "Direction",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Up",
          "Down"
        ]
      }
    ],
    "descriptionJa": "レゾナント状態変数フィルタにより、オートフィルタ、エンベロープフィルタ、オートワウ効果を与えます。"
  },
  {
    "type": "AutoPan",
    "category": "Modulation",
    "description": "Creates Auto Pan movement by applying periodic complementary gain changes within each stereo pair.",
    "params": [
      {
        "key": "rate",
        "label": "Rate",
        "min": 0.05,
        "max": 20,
        "step": 0.1,
        "defaultValue": 0.35,
        "unit": "Hz",
        "decimals": 1
      },
      {
        "key": "depth",
        "label": "Depth",
        "min": 0,
        "max": 100,
        "step": 0.5,
        "defaultValue": 45,
        "unit": "%",
        "decimals": 1
      },
      {
        "key": "center",
        "label": "Center",
        "min": -100,
        "max": 100,
        "step": 1,
        "defaultValue": 0,
        "unit": "%",
        "decimals": 0
      },
      {
        "key": "width",
        "label": "Width",
        "min": 0,
        "max": 100,
        "step": 0.5,
        "defaultValue": 70,
        "unit": "%",
        "decimals": 1
      },
      {
        "key": "waveform",
        "label": "Waveform",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Sine",
          "Triangle"
        ]
      },
      {
        "key": "phase",
        "label": "Phase",
        "min": 0,
        "max": 360,
        "step": 0.5,
        "defaultValue": 0,
        "unit": "deg",
        "decimals": 1
      }
    ],
    "descriptionJa": "ステレオペアに周期的な逆相ゲイン変化を与え、音像を左右にパンニングします。"
  },
  {
    "type": "Chorus",
    "category": "Modulation",
    "description": "Creates Chorus, Stereo Chorus, Ensemble, Flanger, or Vibrato effects with interpolated moving delay voices.",
    "params": [
      {
        "key": "mode",
        "label": "Mode",
        "min": 0,
        "max": 4,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Chorus",
          "Stereo Chorus",
          "Ensemble",
          "Flanger",
          "Vibrato"
        ]
      },
      {
        "key": "rate",
        "label": "Rate",
        "min": 0.05,
        "max": 10,
        "step": 0.1,
        "defaultValue": 0.8,
        "unit": "Hz",
        "decimals": 1
      },
      {
        "key": "delay",
        "label": "Delay",
        "min": 0.5,
        "max": 30,
        "step": 0.1,
        "defaultValue": 12,
        "unit": "ms",
        "decimals": 1
      },
      {
        "key": "depth",
        "label": "Depth",
        "min": 0,
        "max": 20,
        "step": 0.1,
        "defaultValue": 3,
        "unit": "ms",
        "decimals": 1
      },
      {
        "key": "voices",
        "label": "Voices",
        "min": 1,
        "max": 6,
        "step": 1,
        "defaultValue": 3,
        "unit": "",
        "decimals": 0
      },
      {
        "key": "stereoSpread",
        "label": "Stereo Spread",
        "min": 0,
        "max": 100,
        "step": 0.5,
        "defaultValue": 60,
        "unit": "%",
        "decimals": 1
      },
      {
        "key": "feedback",
        "label": "Feedback",
        "min": -75,
        "max": 75,
        "step": 0.5,
        "defaultValue": 0,
        "unit": "%",
        "decimals": 1
      },
      {
        "key": "mix",
        "label": "Mix",
        "min": 0,
        "max": 100,
        "step": 0.5,
        "defaultValue": 45,
        "unit": "%",
        "decimals": 1
      }
    ],
    "descriptionJa": "補間ディレイボイスを用いて、コーラス、ステレオコーラス、アンサンブル、フランジャー、ビブラート効果を作ります。"
  },
  {
    "type": "DopplerDistortion",
    "category": "Modulation",
    "description": "Modulates delay to model pitch movement caused by changing distance.",
    "params": [
      {
        "key": "coilForce",
        "label": "Coil Force",
        "min": 0,
        "max": 100,
        "step": 0.5,
        "defaultValue": 8,
        "unit": "N / V",
        "decimals": 1
      },
      {
        "key": "speakerMass",
        "label": "Speaker Mass",
        "min": 0.001,
        "max": 0.5,
        "step": 0.01,
        "defaultValue": 0.03,
        "unit": "kg",
        "decimals": 2
      },
      {
        "key": "springConstant",
        "label": "Spring Constant",
        "min": 1,
        "max": 100000,
        "step": 1,
        "defaultValue": 6000,
        "unit": "N/m",
        "decimals": 0
      },
      {
        "key": "dampingFactor",
        "label": "Damping Factor",
        "min": 0,
        "max": 50,
        "step": 0.5,
        "defaultValue": 1.5,
        "unit": "N*s/m",
        "decimals": 1
      }
    ],
    "descriptionJa": "距離変化による音程変動をモデリングするためにディレイを動的に変調します。"
  },
  {
    "type": "FrequencyShifter",
    "category": "Modulation",
    "description": "Provides Frequency Shifter, Ring Modulator, or Barber-pole Frequency Shifter processing with analytic-signal translation or direct multiplication.",
    "params": [
      {
        "key": "mode",
        "label": "Mode",
        "min": 0,
        "max": 2,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Shift",
          "Ring Mod",
          "Barber-pole"
        ]
      },
      {
        "key": "shift",
        "label": "Shift",
        "min": -5000,
        "max": 5000,
        "step": 1,
        "defaultValue": 8,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "carrierFrequency",
        "label": "Carrier Frequency",
        "min": 0.1,
        "max": 10000,
        "step": 1,
        "defaultValue": 440,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "minimumShift",
        "label": "Minimum Shift",
        "min": 0,
        "max": 5000,
        "step": 1,
        "defaultValue": 20,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "maximumShift",
        "label": "Maximum Shift",
        "min": 0,
        "max": 5000,
        "step": 1,
        "defaultValue": 800,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "rate",
        "label": "Rate",
        "min": 0.01,
        "max": 2,
        "step": 0.01,
        "defaultValue": 0.15,
        "unit": "Hz",
        "decimals": 2
      },
      {
        "key": "direction",
        "label": "Direction",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Up",
          "Down"
        ]
      },
      {
        "key": "stereoPhase",
        "label": "Stereo Phase",
        "min": 0,
        "max": 180,
        "step": 0.5,
        "defaultValue": 0,
        "unit": "degrees",
        "decimals": 1
      },
      {
        "key": "mix",
        "label": "Mix",
        "min": 0,
        "max": 100,
        "step": 0.5,
        "defaultValue": 100,
        "unit": "%",
        "decimals": 1
      }
    ],
    "descriptionJa": "解析信号シフトまたは直接乗算により、フリーケンシーシフター、リングモジュレーター、バーバーポールシフターを実現します。"
  },
  {
    "type": "JustIntonation",
    "category": "Modulation",
    "description": "Retunes notes toward just intonation in the detected or selected key.",
    "params": [
      {
        "key": "key",
        "label": "Key",
        "min": 0,
        "max": 11,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "C",
          "C#",
          "D",
          "D#",
          "E",
          "F",
          "F#",
          "G",
          "G#",
          "A",
          "A#",
          "B"
        ]
      },
      {
        "key": "mode",
        "label": "Mode",
        "min": 0,
        "max": 2,
        "step": 1,
        "defaultValue": 2,
        "unit": "",
        "decimals": 0,
        "options": [
          "Major",
          "Minor",
          "Auto"
        ]
      }
    ],
    "descriptionJa": "検出または指定したキーに対して、音程を純正律寄りに補正します。"
  },
  {
    "type": "ModeSwap",
    "category": "Modulation",
    "description": "Converts major to the selected minor scale or minor to major while keeping the tonic.",
    "params": [
      {
        "key": "inputMode",
        "label": "Input Mode",
        "min": 0,
        "max": 2,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Auto",
          "Major",
          "Minor"
        ]
      },
      {
        "key": "key",
        "label": "Key",
        "min": 0,
        "max": 11,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "C",
          "C#",
          "D",
          "D#",
          "E",
          "F",
          "F#",
          "G",
          "G#",
          "A",
          "A#",
          "B"
        ]
      },
      {
        "key": "minorScale",
        "label": "Minor Scale",
        "min": 0,
        "max": 2,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Natural",
          "Harmonic",
          "Melodic"
        ]
      }
    ],
    "descriptionJa": "主音を維持したまま、長調を短調へ（または短調を長調へ）変換します。"
  },
  {
    "type": "Phaser",
    "category": "Modulation",
    "description": "Creates moving peaks and notches as a classic Phaser or Barber-pole Phaser with all-pass sweeps.",
    "params": [
      {
        "key": "mode",
        "label": "Mode",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Classic",
          "Barber-pole"
        ]
      },
      {
        "key": "rate",
        "label": "Rate",
        "min": 0.05,
        "max": 10,
        "step": 0.1,
        "defaultValue": 0.5,
        "unit": "Hz",
        "decimals": 1
      },
      {
        "key": "centerFrequency",
        "label": "Center Frequency",
        "min": 80,
        "max": 8000,
        "step": 1,
        "defaultValue": 1000,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "range",
        "label": "Range",
        "min": 0,
        "max": 6,
        "step": 0.1,
        "defaultValue": 3,
        "unit": "octaves",
        "decimals": 1
      },
      {
        "key": "stages",
        "label": "Stages",
        "min": 0,
        "max": 12,
        "step": 1,
        "defaultValue": 6,
        "unit": "",
        "decimals": 0,
        "options": [
          "2",
          "4",
          "6",
          "8",
          "10",
          "12"
        ]
      },
      {
        "key": "feedback",
        "label": "Feedback",
        "min": -90,
        "max": 90,
        "step": 0.5,
        "defaultValue": 20,
        "unit": "%",
        "decimals": 1
      },
      {
        "key": "stereoPhase",
        "label": "Stereo Phase",
        "min": 0,
        "max": 180,
        "step": 0.5,
        "defaultValue": 90,
        "unit": "degrees",
        "decimals": 1
      },
      {
        "key": "direction",
        "label": "Direction",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Up",
          "Down"
        ]
      },
      {
        "key": "mix",
        "label": "Mix",
        "min": 0,
        "max": 100,
        "step": 0.5,
        "defaultValue": 50,
        "unit": "%",
        "decimals": 1
      }
    ],
    "descriptionJa": "オールパスフィルタのスイープにより、クラシックフェイザーまたはバーバーポールフェイザー効果を作ります。"
  },
  {
    "type": "PitchShifter",
    "category": "Modulation",
    "description": "Shifts pitch while retaining the input duration.",
    "params": [
      {
        "key": "pitchShift",
        "label": "Pitch Shift",
        "min": -6,
        "max": 6,
        "step": 1,
        "defaultValue": 0,
        "unit": "semitones",
        "decimals": 0
      },
      {
        "key": "fineTune",
        "label": "Fine Tune",
        "min": -50,
        "max": 50,
        "step": 1,
        "defaultValue": 0,
        "unit": "cents",
        "decimals": 0
      },
      {
        "key": "windowSize",
        "label": "Window Size",
        "min": 80,
        "max": 500,
        "step": 1,
        "defaultValue": 150,
        "unit": "ms",
        "decimals": 0
      },
      {
        "key": "crossfadeTime",
        "label": "Crossfade Time",
        "min": 20,
        "max": 40,
        "step": 0.1,
        "defaultValue": 35,
        "unit": "ms",
        "decimals": 1
      }
    ],
    "descriptionJa": "再生長を維持したまま音程（ピッチ）を上下させます。"
  },
  {
    "type": "PitchShifterHQ",
    "category": "Modulation",
    "description": "Changes pitch in semitones and cents while preserving playback duration.",
    "params": [
      {
        "key": "pitchShift",
        "label": "Pitch Shift",
        "min": -6,
        "max": 6,
        "step": 1,
        "defaultValue": 0,
        "unit": "semitones",
        "decimals": 0
      },
      {
        "key": "fineTune",
        "label": "Fine Tune",
        "min": -50,
        "max": 50,
        "step": 1,
        "defaultValue": 0,
        "unit": "cents",
        "decimals": 0
      }
    ],
    "descriptionJa": "再生長を維持したまま、半音およびセント単位で高品質に音程を変化させます。"
  },
  {
    "type": "RotarySpeaker",
    "category": "Modulation",
    "description": "Creates rotary motion by varying the amplitudes of crossover-separated horn and drum paths and applying Doppler shifts.",
    "params": [
      {
        "key": "speedState",
        "label": "Speed State",
        "min": 0,
        "max": 2,
        "step": 1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 0,
        "options": [
          "Stop",
          "Slow",
          "Fast"
        ]
      },
      {
        "key": "speed",
        "label": "Speed",
        "min": 25,
        "max": 200,
        "step": 0.5,
        "defaultValue": 100,
        "unit": "%",
        "decimals": 1
      },
      {
        "key": "acceleration",
        "label": "Acceleration",
        "min": 0.1,
        "max": 10,
        "step": 0.1,
        "defaultValue": 2.2,
        "unit": "s",
        "decimals": 1
      },
      {
        "key": "crossover",
        "label": "Crossover",
        "min": 200,
        "max": 2000,
        "step": 1,
        "defaultValue": 800,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "rotorBalance",
        "label": "Rotor Balance",
        "min": -100,
        "max": 100,
        "step": 1,
        "defaultValue": 0,
        "unit": "%",
        "decimals": 0
      },
      {
        "key": "stereoWidth",
        "label": "Stereo Width",
        "min": 0,
        "max": 100,
        "step": 0.5,
        "defaultValue": 75,
        "unit": "%",
        "decimals": 1
      },
      {
        "key": "dopplerDepth",
        "label": "Doppler Depth",
        "min": 0,
        "max": 100,
        "step": 0.5,
        "defaultValue": 45,
        "unit": "%",
        "decimals": 1
      },
      {
        "key": "amplitudeDepth",
        "label": "Amplitude Depth",
        "min": 0,
        "max": 100,
        "step": 0.5,
        "defaultValue": 55,
        "unit": "%",
        "decimals": 1
      },
      {
        "key": "mix",
        "label": "Mix",
        "min": 0,
        "max": 100,
        "step": 0.5,
        "defaultValue": 70,
        "unit": "%",
        "decimals": 1
      }
    ],
    "descriptionJa": "クロスオーバー分割したホーンとドラムの振幅変調とドップラーシフトでロータリースピーカーを再現します。"
  },
  {
    "type": "Swing",
    "category": "Modulation",
    "description": "Moves offbeats earlier or later while preserving pitch.",
    "params": [
      {
        "key": "quarterNote",
        "label": "Quarter Note",
        "min": -12.5,
        "max": 12.5,
        "step": 0.1,
        "defaultValue": 12.5,
        "unit": "%",
        "decimals": 1
      },
      {
        "key": "eighthNote",
        "label": "Eighth Note",
        "min": -12.5,
        "max": 12.5,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "%",
        "decimals": 1
      },
      {
        "key": "sixteenthNote",
        "label": "Sixteenth Note",
        "min": -12.5,
        "max": 12.5,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "%",
        "decimals": 1
      }
    ],
    "descriptionJa": "音程を維持したまま、オフビートのタイミングを前後にずらしてスイング感を与えます。"
  },
  {
    "type": "Tremolo",
    "category": "Modulation",
    "description": "Modulates amplitude periodically at a configurable rate and depth.",
    "params": [
      {
        "key": "rate",
        "label": "Rate",
        "min": 0.1,
        "max": 50,
        "step": 0.1,
        "defaultValue": 10,
        "unit": "Hz",
        "decimals": 1
      },
      {
        "key": "depth",
        "label": "Depth",
        "min": 0,
        "max": 12,
        "step": 0.1,
        "defaultValue": 2,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "randomness",
        "label": "Randomness",
        "min": 0,
        "max": 96,
        "step": 0.5,
        "defaultValue": 6,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "randomnessCutoff",
        "label": "Randomness Cutoff",
        "min": 1,
        "max": 1000,
        "step": 1,
        "defaultValue": 200,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "randomnessSlope",
        "label": "Randomness Slope",
        "min": -12,
        "max": 0,
        "step": 0.1,
        "defaultValue": -6,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "channelPhase",
        "label": "Channel Phase",
        "min": -180,
        "max": 180,
        "step": 0.5,
        "defaultValue": 0,
        "unit": "degrees",
        "decimals": 1
      },
      {
        "key": "channelSync",
        "label": "Channel Sync",
        "min": 0,
        "max": 100,
        "step": 0.5,
        "defaultValue": 100,
        "unit": "%",
        "decimals": 1
      }
    ],
    "descriptionJa": "設定した周期と深さで音量を周期的に変調します。"
  },
  {
    "type": "WowFlutter",
    "category": "Modulation",
    "description": "Applies slow and fast pitch variation associated with imperfect mechanical playback.",
    "params": [
      {
        "key": "rate",
        "label": "Rate",
        "min": 0.1,
        "max": 20,
        "step": 0.1,
        "defaultValue": 0.5,
        "unit": "Hz",
        "decimals": 1
      },
      {
        "key": "depth",
        "label": "Depth",
        "min": 0,
        "max": 40,
        "step": 0.1,
        "defaultValue": 6,
        "unit": "ms",
        "decimals": 1
      },
      {
        "key": "randomness",
        "label": "Randomness",
        "min": 0,
        "max": 40,
        "step": 0.1,
        "defaultValue": 10,
        "unit": "ms",
        "decimals": 1
      },
      {
        "key": "randomnessCutoff",
        "label": "Randomness Cutoff",
        "min": 0.1,
        "max": 20,
        "step": 0.1,
        "defaultValue": 5,
        "unit": "Hz",
        "decimals": 1
      },
      {
        "key": "randomnessSlope",
        "label": "Randomness Slope",
        "min": -12,
        "max": 0,
        "step": 0.1,
        "defaultValue": -6,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "channelPhase",
        "label": "Channel Phase",
        "min": -180,
        "max": 180,
        "step": 0.5,
        "defaultValue": 0,
        "unit": "deg",
        "decimals": 1
      },
      {
        "key": "channelSync",
        "label": "Channel Sync",
        "min": 0,
        "max": 100,
        "step": 0.5,
        "defaultValue": 100,
        "unit": "%",
        "decimals": 1
      }
    ],
    "descriptionJa": "アナログ再生機器の不完全さに起因する、遅い／速いピッチ揺れ（ワウ・フラッター）を再現します。"
  },
  {
    "type": "Oscillator",
    "category": "Other",
    "description": "Generates a periodic test tone without requiring an input signal.",
    "params": [
      {
        "key": "frequency",
        "label": "Frequency",
        "min": 20,
        "max": 96000,
        "step": 1,
        "defaultValue": 880,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "volume",
        "label": "Volume",
        "min": -96,
        "max": 0,
        "step": 0.5,
        "defaultValue": -12,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "panning",
        "label": "Panning",
        "min": -1,
        "max": 1,
        "step": 0.05,
        "defaultValue": 0,
        "unit": "",
        "decimals": 2
      },
      {
        "key": "waveform",
        "label": "Waveform",
        "min": 0,
        "max": 6,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "sine",
          "square",
          "triangle",
          "sawtooth",
          "white",
          "pink",
          "impulse"
        ]
      },
      {
        "key": "mode",
        "label": "Mode",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "continuous",
          "pulsed"
        ]
      },
      {
        "key": "interval",
        "label": "Interval",
        "min": 100,
        "max": 2000,
        "step": 1,
        "defaultValue": 500,
        "unit": "ms",
        "decimals": 0
      },
      {
        "key": "width",
        "label": "Width",
        "min": 2,
        "max": 100,
        "step": 0.5,
        "defaultValue": 5,
        "unit": "ms",
        "decimals": 1
      }
    ],
    "descriptionJa": "入力信号なしで周期的なテストトーンやノイズを生成します。"
  },
  {
    "type": "SoundFontPlayer",
    "category": "Other",
    "description": "Plays MIDI events with a prepared SF2, SF3, or SFZ instrument bank and adds the result to the input.",
    "params": [
      {
        "key": "midiChannel",
        "label": "Midi Channel",
        "min": 0,
        "max": 16,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0
      },
      {
        "key": "maxVoices",
        "label": "Max Voices",
        "min": 1,
        "max": 1024,
        "step": 1,
        "defaultValue": 256,
        "unit": "",
        "decimals": 0
      },
      {
        "key": "outputGain",
        "label": "Output Gain",
        "min": -60,
        "max": 12,
        "step": 0.5,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "sampleQuality",
        "label": "Sample Quality",
        "min": 0,
        "max": 2,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0
      },
      {
        "key": "automaticFallback",
        "label": "Automatic Fallback",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "previewMidi",
        "label": "Preview Midi",
        "min": -1,
        "max": 127,
        "step": 1,
        "defaultValue": -1,
        "unit": "",
        "decimals": 0
      },
      {
        "key": "previewChannel",
        "label": "Preview Channel",
        "min": 0,
        "max": 15,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0
      },
      {
        "key": "sf2Compatibility",
        "label": "Sf2 Compatibility",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0
      },
      {
        "key": "respondGm",
        "label": "Respond Gm",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "respondGs",
        "label": "Respond Gs",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "respondXg",
        "label": "Respond Xg",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "transpose",
        "label": "Transpose",
        "min": -12,
        "max": 12,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0
      },
      {
        "key": "midiChannelsOff",
        "label": "Midi Channels Off",
        "min": 0,
        "max": 65535,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0
      },
      {
        "key": "tuning",
        "label": "Tuning",
        "min": 0,
        "max": 2,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0
      },
      {
        "key": "tuningKey",
        "label": "Tuning Key",
        "min": 0,
        "max": 23,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0
      }
    ],
    "descriptionJa": "SF2 / SF3 / SFZ音源バンクでMIDIイベントを再生し、入力信号へ加算します。"
  },
  {
    "type": "AdaptivePredictionEffect",
    "category": "Resonator",
    "description": "Learns waveform predictions for residual extraction, prediction replacement, and evolving self-feedback sound.",
    "params": [
      {
        "key": "gap",
        "label": "Gap",
        "min": 0,
        "max": 500,
        "step": 1,
        "defaultValue": 1,
        "unit": "ms",
        "decimals": 0
      },
      {
        "key": "learn",
        "label": "Learn",
        "min": 0,
        "max": 0.1,
        "step": 0.001,
        "defaultValue": 0.02,
        "unit": "",
        "decimals": 3
      },
      {
        "key": "weightDecay",
        "label": "Weight Decay",
        "min": 0,
        "max": 60,
        "step": 0.5,
        "defaultValue": 0,
        "unit": "s",
        "decimals": 1
      },
      {
        "key": "autonomy",
        "label": "Autonomy",
        "min": 0,
        "max": 1,
        "step": 0.01,
        "defaultValue": 0,
        "unit": "",
        "decimals": 2
      },
      {
        "key": "original",
        "label": "Original",
        "min": -2,
        "max": 2,
        "step": 0.05,
        "defaultValue": 0,
        "unit": "",
        "decimals": 2
      },
      {
        "key": "residual",
        "label": "Residual",
        "min": -2,
        "max": 2,
        "step": 0.05,
        "defaultValue": 1,
        "unit": "",
        "decimals": 2
      },
      {
        "key": "prediction",
        "label": "Prediction",
        "min": -2,
        "max": 2,
        "step": 0.05,
        "defaultValue": 0,
        "unit": "",
        "decimals": 2
      },
      {
        "key": "freeze",
        "label": "Freeze",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "hold",
        "label": "Hold",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "resetToken",
        "label": "Reset Token",
        "min": 0,
        "max": 16777215,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0
      }
    ],
    "descriptionJa": "波形の予測を学習し、残差抽出・予測置換・自己フィードバックによる音作りを行います。"
  },
  {
    "type": "HornResonator",
    "category": "Resonator",
    "description": "Applies a horn-like resonant response to the input.",
    "params": [
      {
        "key": "crossover",
        "label": "Crossover",
        "min": 20,
        "max": 5000,
        "step": 1,
        "defaultValue": 600,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "length",
        "label": "Length",
        "min": 20,
        "max": 120,
        "step": 0.5,
        "defaultValue": 70,
        "unit": "cm",
        "decimals": 1
      },
      {
        "key": "throatDiameter",
        "label": "Throat Diameter",
        "min": 0.5,
        "max": 50,
        "step": 0.1,
        "defaultValue": 3,
        "unit": "cm",
        "decimals": 1
      },
      {
        "key": "mouthDiameter",
        "label": "Mouth Diameter",
        "min": 5,
        "max": 200,
        "step": 0.5,
        "defaultValue": 60,
        "unit": "cm",
        "decimals": 1
      },
      {
        "key": "curve",
        "label": "Curve",
        "min": -100,
        "max": 100,
        "step": 1,
        "defaultValue": 40,
        "unit": "%",
        "decimals": 0
      },
      {
        "key": "damping",
        "label": "Damping",
        "min": 0,
        "max": 10,
        "step": 0.01,
        "defaultValue": 0.03,
        "unit": "dB/m",
        "decimals": 2
      },
      {
        "key": "throatReflection",
        "label": "Throat Reflection",
        "min": 0,
        "max": 0.99,
        "step": 0.01,
        "defaultValue": 0.99,
        "unit": "",
        "decimals": 2
      },
      {
        "key": "waveguideGain",
        "label": "Waveguide Gain",
        "min": -36,
        "max": 36,
        "step": 0.5,
        "defaultValue": 26,
        "unit": "dB",
        "decimals": 1
      }
    ],
    "descriptionJa": "ホーン型の共鳴特性を入力信号に付加します。"
  },
  {
    "type": "HornResonatorPlus",
    "category": "Resonator",
    "description": "Applies an extended multi-mode horn-like resonant response.",
    "params": [
      {
        "key": "crossover",
        "label": "Crossover",
        "min": 20,
        "max": 5000,
        "step": 1,
        "defaultValue": 600,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "length",
        "label": "Length",
        "min": 20,
        "max": 120,
        "step": 0.5,
        "defaultValue": 70,
        "unit": "cm",
        "decimals": 1
      },
      {
        "key": "throatDiameter",
        "label": "Throat Diameter",
        "min": 0.5,
        "max": 50,
        "step": 0.1,
        "defaultValue": 3,
        "unit": "cm",
        "decimals": 1
      },
      {
        "key": "mouthDiameter",
        "label": "Mouth Diameter",
        "min": 5,
        "max": 200,
        "step": 0.5,
        "defaultValue": 60,
        "unit": "cm",
        "decimals": 1
      },
      {
        "key": "curve",
        "label": "Curve",
        "min": -100,
        "max": 100,
        "step": 1,
        "defaultValue": 40,
        "unit": "%",
        "decimals": 0
      },
      {
        "key": "damping",
        "label": "Damping",
        "min": 0,
        "max": 10,
        "step": 0.01,
        "defaultValue": 0.03,
        "unit": "dB/m",
        "decimals": 2
      },
      {
        "key": "throatReflection",
        "label": "Throat Reflection",
        "min": 0,
        "max": 0.99,
        "step": 0.01,
        "defaultValue": 0.99,
        "unit": "",
        "decimals": 2
      },
      {
        "key": "waveguideGain",
        "label": "Waveguide Gain",
        "min": -36,
        "max": 36,
        "step": 0.5,
        "defaultValue": 26,
        "unit": "dB",
        "decimals": 1
      }
    ],
    "descriptionJa": "拡張マルチモードのホーン型共鳴特性を入力信号に付加します。"
  },
  {
    "type": "ModalResonator",
    "category": "Resonator",
    "description": "Excites configurable resonant modes from the input signal.",
    "params": [
      {
        "key": "resonatorEnabled[0]",
        "label": "Resonator Enabled 1",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "resonatorEnabled[1]",
        "label": "Resonator Enabled 2",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "resonatorEnabled[2]",
        "label": "Resonator Enabled 3",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "resonatorEnabled[3]",
        "label": "Resonator Enabled 4",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "resonatorEnabled[4]",
        "label": "Resonator Enabled 5",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "frequencyLog[0]",
        "label": "Frequency Log 1",
        "min": 3,
        "max": 9.9,
        "step": 0.1,
        "defaultValue": 6.86,
        "unit": "",
        "decimals": 1
      },
      {
        "key": "frequencyLog[1]",
        "label": "Frequency Log 2",
        "min": 3,
        "max": 9.9,
        "step": 0.1,
        "defaultValue": 7.52,
        "unit": "",
        "decimals": 1
      },
      {
        "key": "frequencyLog[2]",
        "label": "Frequency Log 3",
        "min": 3,
        "max": 9.9,
        "step": 0.1,
        "defaultValue": 7.99,
        "unit": "",
        "decimals": 1
      },
      {
        "key": "frequencyLog[3]",
        "label": "Frequency Log 4",
        "min": 3,
        "max": 9.9,
        "step": 0.1,
        "defaultValue": 8.34,
        "unit": "",
        "decimals": 1
      },
      {
        "key": "frequencyLog[4]",
        "label": "Frequency Log 5",
        "min": 3,
        "max": 9.9,
        "step": 0.1,
        "defaultValue": 8.75,
        "unit": "",
        "decimals": 1
      },
      {
        "key": "decay[0]",
        "label": "Decay 1",
        "min": 1,
        "max": 500,
        "step": 1,
        "defaultValue": 15,
        "unit": "ms",
        "decimals": 0
      },
      {
        "key": "decay[1]",
        "label": "Decay 2",
        "min": 1,
        "max": 500,
        "step": 1,
        "defaultValue": 12,
        "unit": "ms",
        "decimals": 0
      },
      {
        "key": "decay[2]",
        "label": "Decay 3",
        "min": 1,
        "max": 500,
        "step": 1,
        "defaultValue": 10,
        "unit": "ms",
        "decimals": 0
      },
      {
        "key": "decay[3]",
        "label": "Decay 4",
        "min": 1,
        "max": 500,
        "step": 1,
        "defaultValue": 8,
        "unit": "ms",
        "decimals": 0
      },
      {
        "key": "decay[4]",
        "label": "Decay 5",
        "min": 1,
        "max": 500,
        "step": 1,
        "defaultValue": 6,
        "unit": "ms",
        "decimals": 0
      },
      {
        "key": "lowPassLog[0]",
        "label": "Low Pass Log 1",
        "min": 3,
        "max": 9.9,
        "step": 0.1,
        "defaultValue": 7.19,
        "unit": "",
        "decimals": 1
      },
      {
        "key": "lowPassLog[1]",
        "label": "Low Pass Log 2",
        "min": 3,
        "max": 9.9,
        "step": 0.1,
        "defaultValue": 7.86,
        "unit": "",
        "decimals": 1
      },
      {
        "key": "lowPassLog[2]",
        "label": "Low Pass Log 3",
        "min": 3,
        "max": 9.9,
        "step": 0.1,
        "defaultValue": 8.33,
        "unit": "",
        "decimals": 1
      },
      {
        "key": "lowPassLog[3]",
        "label": "Low Pass Log 4",
        "min": 3,
        "max": 9.9,
        "step": 0.1,
        "defaultValue": 8.68,
        "unit": "",
        "decimals": 1
      },
      {
        "key": "lowPassLog[4]",
        "label": "Low Pass Log 5",
        "min": 3,
        "max": 9.9,
        "step": 0.1,
        "defaultValue": 9.08,
        "unit": "",
        "decimals": 1
      },
      {
        "key": "highPassLog[0]",
        "label": "High Pass Log 1",
        "min": 3,
        "max": 9.9,
        "step": 0.1,
        "defaultValue": 5.8,
        "unit": "",
        "decimals": 1
      },
      {
        "key": "highPassLog[1]",
        "label": "High Pass Log 2",
        "min": 3,
        "max": 9.9,
        "step": 0.1,
        "defaultValue": 6.48,
        "unit": "",
        "decimals": 1
      },
      {
        "key": "highPassLog[2]",
        "label": "High Pass Log 3",
        "min": 3,
        "max": 9.9,
        "step": 0.1,
        "defaultValue": 6.94,
        "unit": "",
        "decimals": 1
      },
      {
        "key": "highPassLog[3]",
        "label": "High Pass Log 4",
        "min": 3,
        "max": 9.9,
        "step": 0.1,
        "defaultValue": 7.29,
        "unit": "",
        "decimals": 1
      },
      {
        "key": "highPassLog[4]",
        "label": "High Pass Log 5",
        "min": 3,
        "max": 9.9,
        "step": 0.1,
        "defaultValue": 7.7,
        "unit": "",
        "decimals": 1
      },
      {
        "key": "gain[0]",
        "label": "Gain 1",
        "min": -18,
        "max": 18,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "gain[1]",
        "label": "Gain 2",
        "min": -18,
        "max": 18,
        "step": 0.1,
        "defaultValue": -3,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "gain[2]",
        "label": "Gain 3",
        "min": -18,
        "max": 18,
        "step": 0.1,
        "defaultValue": -6,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "gain[3]",
        "label": "Gain 4",
        "min": -18,
        "max": 18,
        "step": 0.1,
        "defaultValue": -9,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "gain[4]",
        "label": "Gain 5",
        "min": -18,
        "max": 18,
        "step": 0.1,
        "defaultValue": -12,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "mix",
        "label": "Mix",
        "min": 0,
        "max": 100,
        "step": 0.5,
        "defaultValue": 25,
        "unit": "%",
        "decimals": 1
      }
    ],
    "descriptionJa": "入力信号によって設定可能な共振モードを励起させます。"
  },
  {
    "type": "ClickRemover",
    "category": "Restoration",
    "description": "Reduces short clicks in playback.",
    "params": [
      {
        "key": "sensitivity",
        "label": "Sensitivity",
        "min": 0,
        "max": 100,
        "step": 0.5,
        "defaultValue": 50,
        "unit": "%",
        "decimals": 1
      },
      {
        "key": "maxRepairLength",
        "label": "Max Repair Length",
        "min": 0.1,
        "max": 2,
        "step": 0.01,
        "defaultValue": 1,
        "unit": "ms",
        "decimals": 2
      }
    ],
    "descriptionJa": "再生音声に含まれる短いクリックノイズ（プチ音）を軽減します。"
  },
  {
    "type": "ClipRestorer",
    "category": "Restoration",
    "description": "Reconstructs clipped waveform peaks.",
    "params": [
      {
        "key": "threshold",
        "label": "Threshold",
        "min": -18,
        "max": 0,
        "step": 0.1,
        "defaultValue": -0.1,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "outputGain",
        "label": "Output Gain",
        "min": -12,
        "max": 0,
        "step": 0.1,
        "defaultValue": -3,
        "unit": "dB",
        "decimals": 1
      }
    ],
    "descriptionJa": "クリッピング（音割れ）によって平らになった波形ピークを復元します。"
  },
  {
    "type": "HumRemover",
    "category": "Restoration",
    "description": "Reduces mains hum and its harmonics.",
    "params": [
      {
        "key": "frequency",
        "label": "Frequency",
        "min": 0,
        "max": 2,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Auto",
          "50 Hz",
          "60 Hz"
        ]
      },
      {
        "key": "harmonics",
        "label": "Harmonics",
        "min": 1,
        "max": 64,
        "step": 1,
        "defaultValue": 8,
        "unit": "",
        "decimals": 0
      },
      {
        "key": "trackingSpeed",
        "label": "Tracking Speed",
        "min": 0,
        "max": 100,
        "step": 0.5,
        "defaultValue": 50,
        "unit": "%",
        "decimals": 1
      }
    ],
    "descriptionJa": "電源由来のハムノイズおよびその高調波を軽減します。"
  },
  {
    "type": "NoiseReduction",
    "category": "Restoration",
    "description": "Reduces steady background noise.",
    "params": [
      {
        "key": "reduction",
        "label": "Reduction",
        "min": 0,
        "max": 24,
        "step": 0.1,
        "defaultValue": 12,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "sensitivity",
        "label": "Sensitivity",
        "min": -12,
        "max": 12,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "smoothing",
        "label": "Smoothing",
        "min": 0,
        "max": 100,
        "step": 0.5,
        "defaultValue": 50,
        "unit": "%",
        "decimals": 1
      },
      {
        "key": "trebleCare",
        "label": "Treble Care",
        "min": 0,
        "max": 100,
        "step": 0.5,
        "defaultValue": 50,
        "unit": "%",
        "decimals": 1
      },
      {
        "key": "mix",
        "label": "Mix",
        "min": 0,
        "max": 100,
        "step": 0.5,
        "defaultValue": 100,
        "unit": "%",
        "decimals": 1
      }
    ],
    "descriptionJa": "定常的な背景ノイズを軽減します。"
  },
  {
    "type": "DattorroPlateReverb",
    "category": "Reverb",
    "description": "Creates a plate-style reverberation using a Dattorro-inspired network.",
    "params": [
      {
        "key": "preDelay",
        "label": "Pre Delay",
        "min": 0,
        "max": 100,
        "step": 0.5,
        "defaultValue": 10,
        "unit": "ms",
        "decimals": 1
      },
      {
        "key": "bandwidth",
        "label": "Bandwidth",
        "min": 0,
        "max": 1,
        "step": 0.01,
        "defaultValue": 0.9995,
        "unit": "",
        "decimals": 2
      },
      {
        "key": "inputDiffusion1",
        "label": "Input Diffusion1",
        "min": 0,
        "max": 1,
        "step": 0.01,
        "defaultValue": 0.75,
        "unit": "",
        "decimals": 2
      },
      {
        "key": "inputDiffusion2",
        "label": "Input Diffusion2",
        "min": 0,
        "max": 1,
        "step": 0.01,
        "defaultValue": 0.625,
        "unit": "",
        "decimals": 2
      },
      {
        "key": "decay",
        "label": "Decay",
        "min": 0,
        "max": 1,
        "step": 0.01,
        "defaultValue": 0.5,
        "unit": "",
        "decimals": 2
      },
      {
        "key": "decayDiffusion1",
        "label": "Decay Diffusion1",
        "min": 0,
        "max": 1,
        "step": 0.01,
        "defaultValue": 0.7,
        "unit": "",
        "decimals": 2
      },
      {
        "key": "damping",
        "label": "Damping",
        "min": 0,
        "max": 1,
        "step": 0.0001,
        "defaultValue": 0.0005,
        "unit": "",
        "decimals": 4
      },
      {
        "key": "modulationDepth",
        "label": "Modulation Depth",
        "min": 0,
        "max": 16,
        "step": 0.1,
        "defaultValue": 1,
        "unit": "samples",
        "decimals": 1
      },
      {
        "key": "modulationRate",
        "label": "Modulation Rate",
        "min": 0,
        "max": 10,
        "step": 0.1,
        "defaultValue": 1,
        "unit": "Hz",
        "decimals": 1
      },
      {
        "key": "wetMix",
        "label": "Wet Mix",
        "min": 0,
        "max": 100,
        "step": 1,
        "defaultValue": 30,
        "unit": "%",
        "decimals": 0
      },
      {
        "key": "dryMix",
        "label": "Dry Mix",
        "min": 0,
        "max": 100,
        "step": 1,
        "defaultValue": 100,
        "unit": "%",
        "decimals": 0
      }
    ],
    "descriptionJa": "Dattorro方式のネットワークによるプレート型リバーブを生成します。"
  },
  {
    "type": "FDNReverb",
    "category": "Reverb",
    "description": "Creates reverberation with a feedback delay network.",
    "params": [
      {
        "key": "reverbTime",
        "label": "Reverb Time",
        "min": 0.2,
        "max": 10,
        "step": 0.1,
        "defaultValue": 1.2,
        "unit": "s",
        "decimals": 1
      },
      {
        "key": "density",
        "label": "Density",
        "min": 4,
        "max": 8,
        "step": 1,
        "defaultValue": 8,
        "unit": "lines",
        "decimals": 0
      },
      {
        "key": "preDelay",
        "label": "Pre Delay",
        "min": 0,
        "max": 100,
        "step": 0.5,
        "defaultValue": 10,
        "unit": "ms",
        "decimals": 1
      },
      {
        "key": "baseDelay",
        "label": "Base Delay",
        "min": 10,
        "max": 60,
        "step": 0.5,
        "defaultValue": 20,
        "unit": "ms",
        "decimals": 1
      },
      {
        "key": "delaySpread",
        "label": "Delay Spread",
        "min": 0,
        "max": 25,
        "step": 0.1,
        "defaultValue": 5,
        "unit": "ms",
        "decimals": 1
      },
      {
        "key": "highFrequencyDamp",
        "label": "High Frequency Damp",
        "min": 0,
        "max": 12,
        "step": 0.1,
        "defaultValue": 6,
        "unit": "dB/s",
        "decimals": 1
      },
      {
        "key": "lowCut",
        "label": "Low Cut",
        "min": 20,
        "max": 500,
        "step": 1,
        "defaultValue": 100,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "modulationDepth",
        "label": "Modulation Depth",
        "min": 0,
        "max": 10,
        "step": 0.1,
        "defaultValue": 3,
        "unit": "ct",
        "decimals": 1
      },
      {
        "key": "modulationRate",
        "label": "Modulation Rate",
        "min": 0.1,
        "max": 5,
        "step": 0.05,
        "defaultValue": 0.3,
        "unit": "Hz",
        "decimals": 2
      },
      {
        "key": "diffusion",
        "label": "Diffusion",
        "min": 0,
        "max": 100,
        "step": 1,
        "defaultValue": 100,
        "unit": "%",
        "decimals": 0
      },
      {
        "key": "wetMix",
        "label": "Wet Mix",
        "min": 0,
        "max": 100,
        "step": 1,
        "defaultValue": 30,
        "unit": "%",
        "decimals": 0
      },
      {
        "key": "dryMix",
        "label": "Dry Mix",
        "min": 0,
        "max": 100,
        "step": 1,
        "defaultValue": 100,
        "unit": "%",
        "decimals": 0
      },
      {
        "key": "stereoWidth",
        "label": "Stereo Width",
        "min": 0,
        "max": 200,
        "step": 1,
        "defaultValue": 100,
        "unit": "%",
        "decimals": 0
      }
    ],
    "descriptionJa": "フィードバックディレイネットワーク（FDN）によるリバーブを生成します。"
  },
  {
    "type": "IRReverb",
    "category": "Reverb",
    "description": "Convolves audio with a caller-supplied impulse response.",
    "params": [
      {
        "key": "channelMode",
        "label": "Channel Mode",
        "min": 0,
        "max": 4,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "automatic",
          "mono",
          "independent",
          "trueStereo",
          "matrix"
        ]
      },
      {
        "key": "latency",
        "label": "Latency",
        "min": 0,
        "max": 256,
        "step": 1,
        "defaultValue": 128,
        "unit": "",
        "decimals": 0,
        "options": [
          "0",
          "128",
          "256",
          "512",
          "1024"
        ]
      },
      {
        "key": "convolutionRate",
        "label": "Convolution Rate",
        "min": 0,
        "max": 3,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "auto",
          "full",
          "half",
          "quarter"
        ]
      },
      {
        "key": "wetLevel",
        "label": "Wet Level",
        "min": -96,
        "max": 12,
        "step": 0.5,
        "defaultValue": -15,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "dryEnabled",
        "label": "Dry Enabled",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "dryLevel",
        "label": "Dry Level",
        "min": -96,
        "max": 12,
        "step": 0.5,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "preDelay",
        "label": "Pre Delay",
        "min": 0,
        "max": 500,
        "step": 1,
        "defaultValue": 0,
        "unit": "ms",
        "decimals": 0
      }
    ],
    "descriptionJa": "指定されたインパルス応答（IR）と音声を畳み込んでリバーブを生成します。"
  },
  {
    "type": "RSReverb",
    "category": "Reverb",
    "description": "Creates algorithmic reverberation with configurable room and decay behavior.",
    "params": [
      {
        "key": "preDelay",
        "label": "Pre Delay",
        "min": 0,
        "max": 50,
        "step": 0.5,
        "defaultValue": 10,
        "unit": "ms",
        "decimals": 1
      },
      {
        "key": "roomSize",
        "label": "Room Size",
        "min": 2,
        "max": 50,
        "step": 0.1,
        "defaultValue": 10,
        "unit": "m",
        "decimals": 1
      },
      {
        "key": "reverbTime",
        "label": "Reverb Time",
        "min": 0.1,
        "max": 10,
        "step": 0.1,
        "defaultValue": 2.4,
        "unit": "s",
        "decimals": 1
      },
      {
        "key": "density",
        "label": "Density",
        "min": 4,
        "max": 8,
        "step": 1,
        "defaultValue": 8,
        "unit": "lines",
        "decimals": 0
      },
      {
        "key": "diffusion",
        "label": "Diffusion",
        "min": 0.2,
        "max": 0.8,
        "step": 0.01,
        "defaultValue": 0.7,
        "unit": "ratio",
        "decimals": 2
      },
      {
        "key": "damping",
        "label": "Damping",
        "min": 0,
        "max": 100,
        "step": 1,
        "defaultValue": 80,
        "unit": "%",
        "decimals": 0
      },
      {
        "key": "highDamp",
        "label": "High Damp",
        "min": 1000,
        "max": 20000,
        "step": 1,
        "defaultValue": 2000,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "lowDamp",
        "label": "Low Damp",
        "min": 20,
        "max": 500,
        "step": 1,
        "defaultValue": 200,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "mix",
        "label": "Mix",
        "min": 0,
        "max": 100,
        "step": 1,
        "defaultValue": 16,
        "unit": "%",
        "decimals": 0
      }
    ],
    "descriptionJa": "部屋の大きさや残響時間を調整できるアルゴリズム型リバーブを生成します。"
  },
  {
    "type": "BandwidthExtender",
    "category": "Saturation",
    "description": "Synthesizes upper-frequency content for bandwidth-limited recordings.",
    "params": [
      {
        "key": "harmonicAmount",
        "label": "Harmonic Amount",
        "min": 0,
        "max": 200,
        "step": 1,
        "defaultValue": 100,
        "unit": "%",
        "decimals": 0
      },
      {
        "key": "noiseAmount",
        "label": "Noise Amount",
        "min": 0,
        "max": 200,
        "step": 1,
        "defaultValue": 100,
        "unit": "%",
        "decimals": 0
      },
      {
        "key": "cutoffMode",
        "label": "Cutoff Mode",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Auto",
          "Manual"
        ]
      },
      {
        "key": "cutoffFrequency",
        "label": "Cutoff Frequency",
        "min": 6000,
        "max": 24000,
        "step": 1,
        "defaultValue": 16000,
        "unit": "Hz",
        "decimals": 0
      }
    ],
    "descriptionJa": "帯域が制限された録音に対して、高域成分を合成・補完します。"
  },
  {
    "type": "BassExtender",
    "category": "Saturation",
    "description": "Generates low bass one octave below suitable low-frequency input content.",
    "params": [
      {
        "key": "amount",
        "label": "Amount",
        "min": 0,
        "max": 100,
        "step": 0.5,
        "defaultValue": 25,
        "unit": "%",
        "decimals": 1
      },
      {
        "key": "outputGain",
        "label": "Output Gain",
        "min": -24,
        "max": 0,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      }
    ],
    "descriptionJa": "低域入力に対して1オクターブ下のサブベース成分を生成します。"
  },
  {
    "type": "DynamicSaturation",
    "category": "Saturation",
    "description": "Applies saturation whose drive responds to the input level.",
    "params": [
      {
        "key": "speakerDrive",
        "label": "Speaker Drive",
        "min": 0,
        "max": 10,
        "step": 0.1,
        "defaultValue": 3,
        "unit": "",
        "decimals": 1
      },
      {
        "key": "speakerStiffness",
        "label": "Speaker Stiffness",
        "min": 0,
        "max": 10,
        "step": 0.1,
        "defaultValue": 2,
        "unit": "",
        "decimals": 1
      },
      {
        "key": "speakerDamping",
        "label": "Speaker Damping",
        "min": 0.1,
        "max": 10,
        "step": 0.1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 1
      },
      {
        "key": "speakerMass",
        "label": "Speaker Mass",
        "min": 0.1,
        "max": 5,
        "step": 0.05,
        "defaultValue": 1,
        "unit": "",
        "decimals": 2
      },
      {
        "key": "distortionDrive",
        "label": "Distortion Drive",
        "min": 0,
        "max": 10,
        "step": 0.1,
        "defaultValue": 1.5,
        "unit": "",
        "decimals": 1
      },
      {
        "key": "distortionBias",
        "label": "Distortion Bias",
        "min": -1,
        "max": 1,
        "step": 0.05,
        "defaultValue": 0.1,
        "unit": "",
        "decimals": 2
      },
      {
        "key": "distortionMix",
        "label": "Distortion Mix",
        "min": 0,
        "max": 100,
        "step": 0.5,
        "defaultValue": 100,
        "unit": "%",
        "decimals": 1
      },
      {
        "key": "coneMotionMix",
        "label": "Cone Motion Mix",
        "min": 0,
        "max": 100,
        "step": 0.5,
        "defaultValue": 20,
        "unit": "%",
        "decimals": 1
      },
      {
        "key": "outputGain",
        "label": "Output Gain",
        "min": -18,
        "max": 18,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "oversampling",
        "label": "Oversampling",
        "min": 0,
        "max": 2,
        "step": 1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 0,
        "options": [
          "1",
          "2",
          "4",
          "8"
        ]
      }
    ],
    "descriptionJa": "入力レベルに応じてドライブ量が変化するサチュレーションを適用します。"
  },
  {
    "type": "Exciter",
    "category": "Saturation",
    "description": "Generates controlled high-frequency harmonics to emphasize detail.",
    "params": [
      {
        "key": "highPassFrequency",
        "label": "High Pass Frequency",
        "min": 500,
        "max": 10000,
        "step": 1,
        "defaultValue": 3000,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "highPassSlope",
        "label": "High Pass Slope",
        "min": 0,
        "max": 12,
        "step": 1,
        "defaultValue": 6,
        "unit": "dB/oct",
        "decimals": 0,
        "options": [
          "0",
          "6",
          "12"
        ]
      },
      {
        "key": "drive",
        "label": "Drive",
        "min": 0,
        "max": 10,
        "step": 0.1,
        "defaultValue": 3,
        "unit": "",
        "decimals": 1
      },
      {
        "key": "bias",
        "label": "Bias",
        "min": -0.3,
        "max": 0.3,
        "step": 0.01,
        "defaultValue": 0.1,
        "unit": "",
        "decimals": 2
      },
      {
        "key": "mix",
        "label": "Mix",
        "min": 0,
        "max": 100,
        "step": 0.5,
        "defaultValue": 25,
        "unit": "%",
        "decimals": 1
      },
      {
        "key": "oversampling",
        "label": "Oversampling",
        "min": 0,
        "max": 2,
        "step": 1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 0,
        "options": [
          "1",
          "2",
          "4",
          "8"
        ]
      }
    ],
    "descriptionJa": "制御された高域倍音を生成し、音のディテールや抜けを強調します。"
  },
  {
    "type": "HardClipping",
    "category": "Saturation",
    "description": "Limits waveform amplitude abruptly at a configurable threshold.",
    "params": [
      {
        "key": "threshold",
        "label": "Threshold",
        "min": -60,
        "max": 0,
        "step": 0.5,
        "defaultValue": -18,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "mode",
        "label": "Mode",
        "min": 0,
        "max": 2,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "both",
          "positive",
          "negative"
        ]
      },
      {
        "key": "oversampling",
        "label": "Oversampling",
        "min": 0,
        "max": 2,
        "step": 1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 0,
        "options": [
          "1",
          "2",
          "4",
          "8",
          "16"
        ]
      }
    ],
    "descriptionJa": "設定したしきい値で波形振幅を鋭く制限（ハードクリップ）します。"
  },
  {
    "type": "HarmonicDistortion",
    "category": "Saturation",
    "description": "Adds configurable harmonic components derived from the input.",
    "params": [
      {
        "key": "secondHarmonic",
        "label": "Second Harmonic",
        "min": -30,
        "max": 30,
        "step": 0.5,
        "defaultValue": 2,
        "unit": "%",
        "decimals": 1
      },
      {
        "key": "thirdHarmonic",
        "label": "Third Harmonic",
        "min": -30,
        "max": 30,
        "step": 0.5,
        "defaultValue": 3,
        "unit": "%",
        "decimals": 1
      },
      {
        "key": "fourthHarmonic",
        "label": "Fourth Harmonic",
        "min": -30,
        "max": 30,
        "step": 0.5,
        "defaultValue": 0.5,
        "unit": "%",
        "decimals": 1
      },
      {
        "key": "fifthHarmonic",
        "label": "Fifth Harmonic",
        "min": -30,
        "max": 30,
        "step": 0.1,
        "defaultValue": 0.3,
        "unit": "%",
        "decimals": 1
      },
      {
        "key": "sensitivity",
        "label": "Sensitivity",
        "min": 0.1,
        "max": 2,
        "step": 0.01,
        "defaultValue": 0.5,
        "unit": "",
        "decimals": 2
      },
      {
        "key": "oversampling",
        "label": "Oversampling",
        "min": 0,
        "max": 2,
        "step": 1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 0,
        "options": [
          "1",
          "2",
          "4",
          "8"
        ]
      }
    ],
    "descriptionJa": "入力信号に基づいた任意の次数の高調波成分を付加します。"
  },
  {
    "type": "MultibandSaturation",
    "category": "Saturation",
    "description": "Applies independent saturation to multiple frequency bands.",
    "params": [
      {
        "key": "frequency1",
        "label": "Frequency1",
        "min": 20,
        "max": 2000,
        "step": 1,
        "defaultValue": 200,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "frequency2",
        "label": "Frequency2",
        "min": 200,
        "max": 20000,
        "step": 1,
        "defaultValue": 4000,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "drive[0]",
        "label": "Drive 1",
        "min": 0,
        "max": 10,
        "step": 0.1,
        "defaultValue": 1.5,
        "unit": "",
        "decimals": 1
      },
      {
        "key": "drive[1]",
        "label": "Drive 2",
        "min": 0,
        "max": 10,
        "step": 0.1,
        "defaultValue": 1.5,
        "unit": "",
        "decimals": 1
      },
      {
        "key": "drive[2]",
        "label": "Drive 3",
        "min": 0,
        "max": 10,
        "step": 0.1,
        "defaultValue": 1.5,
        "unit": "",
        "decimals": 1
      },
      {
        "key": "bias[0]",
        "label": "Bias 1",
        "min": -0.3,
        "max": 0.3,
        "step": 0.01,
        "defaultValue": 0.1,
        "unit": "",
        "decimals": 2
      },
      {
        "key": "bias[1]",
        "label": "Bias 2",
        "min": -0.3,
        "max": 0.3,
        "step": 0.01,
        "defaultValue": 0.1,
        "unit": "",
        "decimals": 2
      },
      {
        "key": "bias[2]",
        "label": "Bias 3",
        "min": -0.3,
        "max": 0.3,
        "step": 0.01,
        "defaultValue": 0.1,
        "unit": "",
        "decimals": 2
      },
      {
        "key": "mix[0]",
        "label": "Mix 1",
        "min": 0,
        "max": 100,
        "step": 0.5,
        "defaultValue": 100,
        "unit": "%",
        "decimals": 1
      },
      {
        "key": "mix[1]",
        "label": "Mix 2",
        "min": 0,
        "max": 100,
        "step": 0.5,
        "defaultValue": 100,
        "unit": "%",
        "decimals": 1
      },
      {
        "key": "mix[2]",
        "label": "Mix 3",
        "min": 0,
        "max": 100,
        "step": 0.5,
        "defaultValue": 100,
        "unit": "%",
        "decimals": 1
      },
      {
        "key": "gain[0]",
        "label": "Gain 1",
        "min": -18,
        "max": 18,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "gain[1]",
        "label": "Gain 2",
        "min": -18,
        "max": 18,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "gain[2]",
        "label": "Gain 3",
        "min": -18,
        "max": 18,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "oversampling",
        "label": "Oversampling",
        "min": 0,
        "max": 2,
        "step": 1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 0,
        "options": [
          "1",
          "2",
          "4",
          "8"
        ]
      }
    ],
    "descriptionJa": "複数の周波数帯域ごとに独立したサチュレーションを適用します。"
  },
  {
    "type": "Saturation",
    "category": "Saturation",
    "description": "Applies smooth nonlinear distortion with controllable drive and mix.",
    "params": [
      {
        "key": "drive",
        "label": "Drive",
        "min": 0,
        "max": 10,
        "step": 0.1,
        "defaultValue": 1.5,
        "unit": "",
        "decimals": 1
      },
      {
        "key": "bias",
        "label": "Bias",
        "min": -0.3,
        "max": 0.3,
        "step": 0.01,
        "defaultValue": 0.1,
        "unit": "",
        "decimals": 2
      },
      {
        "key": "mix",
        "label": "Mix",
        "min": 0,
        "max": 100,
        "step": 0.5,
        "defaultValue": 100,
        "unit": "%",
        "decimals": 1
      },
      {
        "key": "gain",
        "label": "Gain",
        "min": -18,
        "max": 18,
        "step": 0.1,
        "defaultValue": -2,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "oversampling",
        "label": "Oversampling",
        "min": 0,
        "max": 2,
        "step": 1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 0,
        "options": [
          "1",
          "2",
          "4",
          "8"
        ]
      }
    ],
    "descriptionJa": "ドライブ量とミックス比を調整できる滑らかな非線形歪みを加えます。"
  },
  {
    "type": "SubSynth",
    "category": "Saturation",
    "description": "Derives low-frequency harmonic content from the input signal.",
    "params": [
      {
        "key": "subLevel",
        "label": "Sub Level",
        "min": 0,
        "max": 200,
        "step": 1,
        "defaultValue": 100,
        "unit": "%",
        "decimals": 0
      },
      {
        "key": "dryLevel",
        "label": "Dry Level",
        "min": 0,
        "max": 200,
        "step": 1,
        "defaultValue": 100,
        "unit": "%",
        "decimals": 0
      },
      {
        "key": "subLowPassFrequency",
        "label": "Sub Low Pass Frequency",
        "min": 5,
        "max": 400,
        "step": 1,
        "defaultValue": 160,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "subLowPassSlope",
        "label": "Sub Low Pass Slope",
        "min": -24,
        "max": 0,
        "step": 1,
        "defaultValue": -12,
        "unit": "dB/oct",
        "decimals": 0
      },
      {
        "key": "subHighPassFrequency",
        "label": "Sub High Pass Frequency",
        "min": 5,
        "max": 400,
        "step": 1,
        "defaultValue": 5,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "subHighPassSlope",
        "label": "Sub High Pass Slope",
        "min": -24,
        "max": 0,
        "step": 1,
        "defaultValue": -6,
        "unit": "dB/oct",
        "decimals": 0
      },
      {
        "key": "dryHighPassFrequency",
        "label": "Dry High Pass Frequency",
        "min": 5,
        "max": 400,
        "step": 1,
        "defaultValue": 40,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "dryHighPassSlope",
        "label": "Dry High Pass Slope",
        "min": -24,
        "max": 0,
        "step": 1,
        "defaultValue": 0,
        "unit": "dB/oct",
        "decimals": 0
      }
    ],
    "descriptionJa": "入力信号から低周波のサブハーモニック成分を生成します。"
  },
  {
    "type": "TubeSimulator",
    "category": "Saturation",
    "description": "Models vacuum-tube preamplifier and power-stage saturation with supply and speaker-load interaction.",
    "params": [
      {
        "key": "inputVolume",
        "label": "Input Volume",
        "min": -96,
        "max": 0,
        "step": 0.5,
        "defaultValue": -44.0059,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "tube",
        "label": "Tube",
        "min": 0,
        "max": 3,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "12AX7",
          "12AT7",
          "12AU7",
          "Bypass"
        ]
      },
      {
        "key": "bias",
        "label": "Bias",
        "min": -50,
        "max": 50,
        "step": 0.5,
        "defaultValue": 0,
        "unit": "%",
        "decimals": 1
      },
      {
        "key": "plateVoltage",
        "label": "Plate Voltage",
        "min": 150,
        "max": 300,
        "step": 0.5,
        "defaultValue": 250,
        "unit": "V",
        "decimals": 1
      },
      {
        "key": "sourceImpedance",
        "label": "Source Impedance",
        "min": 0.6,
        "max": 100,
        "step": 0.5,
        "defaultValue": 10,
        "unit": "kOhm",
        "decimals": 1
      },
      {
        "key": "supplyImpedance",
        "label": "Supply Impedance",
        "min": 0.1,
        "max": 47,
        "step": 0.1,
        "defaultValue": 10,
        "unit": "kOhm",
        "decimals": 1
      },
      {
        "key": "outputTrim",
        "label": "Output Trim",
        "min": -48,
        "max": 48,
        "step": 0.5,
        "defaultValue": -7.372,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "mix",
        "label": "Mix",
        "min": 0,
        "max": 100,
        "step": 0.5,
        "defaultValue": 100,
        "unit": "%",
        "decimals": 1
      },
      {
        "key": "inputReference",
        "label": "Input Reference",
        "min": 0.1,
        "max": 300,
        "step": 0.5,
        "defaultValue": 2.828,
        "unit": "Vpk",
        "decimals": 1
      },
      {
        "key": "negativeFeedback",
        "label": "Negative Feedback",
        "min": 0,
        "max": 30,
        "step": 0.1,
        "defaultValue": 3,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "outputStage",
        "label": "Output Stage",
        "min": 0,
        "max": 2,
        "step": 1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 0,
        "options": [
          "Line",
          "Power",
          "SingleEnded"
        ]
      },
      {
        "key": "powerTube",
        "label": "Power Tube",
        "min": 0,
        "max": 3,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "EL84",
          "EL34",
          "6L6GC",
          "KT88"
        ]
      },
      {
        "key": "powerBPlus",
        "label": "Power B Plus",
        "min": 300,
        "max": 470,
        "step": 0.5,
        "defaultValue": 329.696,
        "unit": "V",
        "decimals": 1
      },
      {
        "key": "cathodeResistor",
        "label": "Cathode Resistor",
        "min": 270,
        "max": 500,
        "step": 0.5,
        "defaultValue": 270,
        "unit": "Ohm",
        "decimals": 1
      },
      {
        "key": "screenTap",
        "label": "Screen Tap",
        "min": 0,
        "max": 2,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "0",
          "20",
          "43"
        ]
      },
      {
        "key": "primaryImpedance",
        "label": "Primary Impedance",
        "min": 0,
        "max": 2,
        "step": 1,
        "defaultValue": 2,
        "unit": "",
        "decimals": 0,
        "options": [
          "6.0",
          "6.6",
          "8.0"
        ]
      },
      {
        "key": "speakerLoad",
        "label": "Speaker Load",
        "min": 0,
        "max": 3,
        "step": 1,
        "defaultValue": 2,
        "unit": "",
        "decimals": 0,
        "options": [
          "4",
          "8",
          "15",
          "16"
        ]
      },
      {
        "key": "actualSpeakerLoad",
        "label": "Actual Speaker Load",
        "min": 2,
        "max": 32,
        "step": 0.1,
        "defaultValue": 15,
        "unit": "Ohm",
        "decimals": 1
      },
      {
        "key": "safetyTrim",
        "label": "Safety Trim",
        "min": -96,
        "max": 0,
        "step": 0.5,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "autoGainReduction",
        "label": "Auto Gain Reduction",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "seTube",
        "label": "Se Tube",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "300B",
          "2A3"
        ]
      },
      {
        "key": "seBPlus",
        "label": "Se B Plus",
        "min": 250,
        "max": 450,
        "step": 0.5,
        "defaultValue": 400,
        "unit": "V",
        "decimals": 1
      },
      {
        "key": "seCathodeResistor",
        "label": "Se Cathode Resistor",
        "min": 700,
        "max": 1300,
        "step": 0.5,
        "defaultValue": 1000,
        "unit": "Ohm",
        "decimals": 1
      },
      {
        "key": "sePrimaryImpedance",
        "label": "Se Primary Impedance",
        "min": 0,
        "max": 2,
        "step": 1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 0,
        "options": [
          "2.5",
          "3.5",
          "5.0"
        ]
      }
    ],
    "descriptionJa": "電源回路とスピーカー負荷の相互作用を含む、真空管プリ／パワー段のサチュレーションを再現します。"
  },
  {
    "type": "CrossfeedFilter",
    "category": "Spatial",
    "description": "Feeds a filtered portion of each stereo channel into the opposite channel.",
    "params": [
      {
        "key": "level",
        "label": "Level",
        "min": -60,
        "max": 0,
        "step": 0.5,
        "defaultValue": -6,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "delay",
        "label": "Delay",
        "min": 0,
        "max": 1,
        "step": 0.01,
        "defaultValue": 0.3,
        "unit": "ms",
        "decimals": 2
      },
      {
        "key": "lowPassFrequency",
        "label": "Low Pass Frequency",
        "min": 100,
        "max": 20000,
        "step": 1,
        "defaultValue": 700,
        "unit": "Hz",
        "decimals": 0
      }
    ],
    "descriptionJa": "左右それぞれの音声にフィルタを通し、反対チャンネルへ少量ミックスします（ヘッドホン向け定位補正）。"
  },
  {
    "type": "CrosstalkCancellation",
    "category": "Spatial",
    "description": "Applies prepared true-stereo cancellation filters to stereo playback.",
    "params": [
      {
        "key": "latencyMode",
        "label": "Latency Mode",
        "min": 0,
        "max": 4,
        "step": 1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 0,
        "options": [
          "0",
          "128",
          "256",
          "512",
          "1024"
        ]
      },
      {
        "key": "filterDelaySamples",
        "label": "Filter Delay Samples",
        "min": 0,
        "max": 65536,
        "step": 1,
        "defaultValue": 2048,
        "unit": "",
        "decimals": 0
      },
      {
        "key": "strength",
        "label": "Strength",
        "min": 0,
        "max": 100,
        "step": 0.5,
        "defaultValue": 70,
        "unit": "%",
        "decimals": 1
      },
      {
        "key": "outputGain",
        "label": "Output Gain",
        "min": -24,
        "max": 24,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      }
    ],
    "descriptionJa": "外部準備のトゥルーステレオ・クロストークキャンセルフィルタを適用します。"
  },
  {
    "type": "MSMatrix",
    "category": "Spatial",
    "description": "Encodes, decodes, or adjusts mid-side stereo components.",
    "params": [
      {
        "key": "mode",
        "label": "Mode",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0
      },
      {
        "key": "midGain",
        "label": "Mid Gain",
        "min": -18,
        "max": 18,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "sideGain",
        "label": "Side Gain",
        "min": -18,
        "max": 18,
        "step": 0.1,
        "defaultValue": 0,
        "unit": "dB",
        "decimals": 1
      },
      {
        "key": "swap",
        "label": "Swap",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0
      }
    ],
    "descriptionJa": "ステレオ信号のMid/Side（中央／広がり）成分をエンコード・デコード・調整します。"
  },
  {
    "type": "MultibandBalance",
    "category": "Spatial",
    "description": "Adjusts left-right balance independently across frequency bands.",
    "params": [
      {
        "key": "frequency1",
        "label": "Frequency1",
        "min": 20,
        "max": 500,
        "step": 1,
        "defaultValue": 100,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "frequency2",
        "label": "Frequency2",
        "min": 100,
        "max": 2000,
        "step": 1,
        "defaultValue": 500,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "frequency3",
        "label": "Frequency3",
        "min": 500,
        "max": 8000,
        "step": 1,
        "defaultValue": 2000,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "frequency4",
        "label": "Frequency4",
        "min": 1000,
        "max": 20000,
        "step": 1,
        "defaultValue": 8000,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "balance[0]",
        "label": "Balance 1",
        "min": -100,
        "max": 100,
        "step": 1,
        "defaultValue": 0,
        "unit": "%",
        "decimals": 0
      },
      {
        "key": "balance[1]",
        "label": "Balance 2",
        "min": -100,
        "max": 100,
        "step": 1,
        "defaultValue": 0,
        "unit": "%",
        "decimals": 0
      },
      {
        "key": "balance[2]",
        "label": "Balance 3",
        "min": -100,
        "max": 100,
        "step": 1,
        "defaultValue": 0,
        "unit": "%",
        "decimals": 0
      },
      {
        "key": "balance[3]",
        "label": "Balance 4",
        "min": -100,
        "max": 100,
        "step": 1,
        "defaultValue": 0,
        "unit": "%",
        "decimals": 0
      },
      {
        "key": "balance[4]",
        "label": "Balance 5",
        "min": -100,
        "max": 100,
        "step": 1,
        "defaultValue": 0,
        "unit": "%",
        "decimals": 0
      }
    ],
    "descriptionJa": "複数の周波数帯域ごとに独立して左右バランスを調整します。"
  },
  {
    "type": "PhaseSelectEQ",
    "category": "Spatial",
    "description": "Applies gain only where frequency, absolute stereo phase difference, and left/right Balance fall within configured regions.",
    "params": [
      {
        "key": "regionEnabled[0]",
        "label": "Region Enabled 1",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "regionEnabled[1]",
        "label": "Region Enabled 2",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "regionEnabled[2]",
        "label": "Region Enabled 3",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "regionEnabled[3]",
        "label": "Region Enabled 4",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "regionEnabled[4]",
        "label": "Region Enabled 5",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "outerFrequencyLow[0]",
        "label": "Outer Frequency Low 1",
        "min": 20,
        "max": 40000,
        "step": 1,
        "defaultValue": 80,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "outerFrequencyLow[1]",
        "label": "Outer Frequency Low 2",
        "min": 20,
        "max": 40000,
        "step": 1,
        "defaultValue": 80,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "outerFrequencyLow[2]",
        "label": "Outer Frequency Low 3",
        "min": 20,
        "max": 40000,
        "step": 1,
        "defaultValue": 80,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "outerFrequencyLow[3]",
        "label": "Outer Frequency Low 4",
        "min": 20,
        "max": 40000,
        "step": 1,
        "defaultValue": 80,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "outerFrequencyLow[4]",
        "label": "Outer Frequency Low 5",
        "min": 20,
        "max": 40000,
        "step": 1,
        "defaultValue": 80,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "coreFrequencyLow[0]",
        "label": "Core Frequency Low 1",
        "min": 20,
        "max": 40000,
        "step": 1,
        "defaultValue": 100,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "coreFrequencyLow[1]",
        "label": "Core Frequency Low 2",
        "min": 20,
        "max": 40000,
        "step": 1,
        "defaultValue": 100,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "coreFrequencyLow[2]",
        "label": "Core Frequency Low 3",
        "min": 20,
        "max": 40000,
        "step": 1,
        "defaultValue": 100,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "coreFrequencyLow[3]",
        "label": "Core Frequency Low 4",
        "min": 20,
        "max": 40000,
        "step": 1,
        "defaultValue": 100,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "coreFrequencyLow[4]",
        "label": "Core Frequency Low 5",
        "min": 20,
        "max": 40000,
        "step": 1,
        "defaultValue": 100,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "coreFrequencyHigh[0]",
        "label": "Core Frequency High 1",
        "min": 20,
        "max": 40000,
        "step": 1,
        "defaultValue": 10000,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "coreFrequencyHigh[1]",
        "label": "Core Frequency High 2",
        "min": 20,
        "max": 40000,
        "step": 1,
        "defaultValue": 10000,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "coreFrequencyHigh[2]",
        "label": "Core Frequency High 3",
        "min": 20,
        "max": 40000,
        "step": 1,
        "defaultValue": 10000,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "coreFrequencyHigh[3]",
        "label": "Core Frequency High 4",
        "min": 20,
        "max": 40000,
        "step": 1,
        "defaultValue": 10000,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "coreFrequencyHigh[4]",
        "label": "Core Frequency High 5",
        "min": 20,
        "max": 40000,
        "step": 1,
        "defaultValue": 10000,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "outerFrequencyHigh[0]",
        "label": "Outer Frequency High 1",
        "min": 20,
        "max": 40000,
        "step": 1,
        "defaultValue": 12000,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "outerFrequencyHigh[1]",
        "label": "Outer Frequency High 2",
        "min": 20,
        "max": 40000,
        "step": 1,
        "defaultValue": 12000,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "outerFrequencyHigh[2]",
        "label": "Outer Frequency High 3",
        "min": 20,
        "max": 40000,
        "step": 1,
        "defaultValue": 12000,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "outerFrequencyHigh[3]",
        "label": "Outer Frequency High 4",
        "min": 20,
        "max": 40000,
        "step": 1,
        "defaultValue": 12000,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "outerFrequencyHigh[4]",
        "label": "Outer Frequency High 5",
        "min": 20,
        "max": 40000,
        "step": 1,
        "defaultValue": 12000,
        "unit": "Hz",
        "decimals": 0
      },
      {
        "key": "outerPhaseLow[0]",
        "label": "Outer Phase Low 1",
        "min": 0,
        "max": 180,
        "step": 0.5,
        "defaultValue": 0,
        "unit": "degree",
        "decimals": 1
      },
      {
        "key": "outerPhaseLow[1]",
        "label": "Outer Phase Low 2",
        "min": 0,
        "max": 180,
        "step": 0.5,
        "defaultValue": 0,
        "unit": "degree",
        "decimals": 1
      },
      {
        "key": "outerPhaseLow[2]",
        "label": "Outer Phase Low 3",
        "min": 0,
        "max": 180,
        "step": 0.5,
        "defaultValue": 0,
        "unit": "degree",
        "decimals": 1
      },
      {
        "key": "outerPhaseLow[3]",
        "label": "Outer Phase Low 4",
        "min": 0,
        "max": 180,
        "step": 0.5,
        "defaultValue": 0,
        "unit": "degree",
        "decimals": 1
      },
      {
        "key": "outerPhaseLow[4]",
        "label": "Outer Phase Low 5",
        "min": 0,
        "max": 180,
        "step": 0.5,
        "defaultValue": 0,
        "unit": "degree",
        "decimals": 1
      },
      {
        "key": "corePhaseLow[0]",
        "label": "Core Phase Low 1",
        "min": 0,
        "max": 180,
        "step": 0.5,
        "defaultValue": 0,
        "unit": "degree",
        "decimals": 1
      },
      {
        "key": "corePhaseLow[1]",
        "label": "Core Phase Low 2",
        "min": 0,
        "max": 180,
        "step": 0.5,
        "defaultValue": 0,
        "unit": "degree",
        "decimals": 1
      },
      {
        "key": "corePhaseLow[2]",
        "label": "Core Phase Low 3",
        "min": 0,
        "max": 180,
        "step": 0.5,
        "defaultValue": 0,
        "unit": "degree",
        "decimals": 1
      },
      {
        "key": "corePhaseLow[3]",
        "label": "Core Phase Low 4",
        "min": 0,
        "max": 180,
        "step": 0.5,
        "defaultValue": 0,
        "unit": "degree",
        "decimals": 1
      },
      {
        "key": "corePhaseLow[4]",
        "label": "Core Phase Low 5",
        "min": 0,
        "max": 180,
        "step": 0.5,
        "defaultValue": 0,
        "unit": "degree",
        "decimals": 1
      },
      {
        "key": "corePhaseHigh[0]",
        "label": "Core Phase High 1",
        "min": 0,
        "max": 180,
        "step": 0.5,
        "defaultValue": 30,
        "unit": "degree",
        "decimals": 1
      },
      {
        "key": "corePhaseHigh[1]",
        "label": "Core Phase High 2",
        "min": 0,
        "max": 180,
        "step": 0.5,
        "defaultValue": 30,
        "unit": "degree",
        "decimals": 1
      },
      {
        "key": "corePhaseHigh[2]",
        "label": "Core Phase High 3",
        "min": 0,
        "max": 180,
        "step": 0.5,
        "defaultValue": 30,
        "unit": "degree",
        "decimals": 1
      },
      {
        "key": "corePhaseHigh[3]",
        "label": "Core Phase High 4",
        "min": 0,
        "max": 180,
        "step": 0.5,
        "defaultValue": 30,
        "unit": "degree",
        "decimals": 1
      },
      {
        "key": "corePhaseHigh[4]",
        "label": "Core Phase High 5",
        "min": 0,
        "max": 180,
        "step": 0.5,
        "defaultValue": 30,
        "unit": "degree",
        "decimals": 1
      },
      {
        "key": "outerPhaseHigh[0]",
        "label": "Outer Phase High 1",
        "min": 0,
        "max": 180,
        "step": 0.5,
        "defaultValue": 45,
        "unit": "degree",
        "decimals": 1
      },
      {
        "key": "outerPhaseHigh[1]",
        "label": "Outer Phase High 2",
        "min": 0,
        "max": 180,
        "step": 0.5,
        "defaultValue": 45,
        "unit": "degree",
        "decimals": 1
      },
      {
        "key": "outerPhaseHigh[2]",
        "label": "Outer Phase High 3",
        "min": 0,
        "max": 180,
        "step": 0.5,
        "defaultValue": 45,
        "unit": "degree",
        "decimals": 1
      },
      {
        "key": "outerPhaseHigh[3]",
        "label": "Outer Phase High 4",
        "min": 0,
        "max": 180,
        "step": 0.5,
        "defaultValue": 45,
        "unit": "degree",
        "decimals": 1
      },
      {
        "key": "outerPhaseHigh[4]",
        "label": "Outer Phase High 5",
        "min": 0,
        "max": 180,
        "step": 0.5,
        "defaultValue": 45,
        "unit": "degree",
        "decimals": 1
      },
      {
        "key": "gain[0]",
        "label": "Gain 1",
        "min": 0,
        "max": 200,
        "step": 1,
        "defaultValue": 100,
        "unit": "%",
        "decimals": 0
      },
      {
        "key": "gain[1]",
        "label": "Gain 2",
        "min": 0,
        "max": 200,
        "step": 1,
        "defaultValue": 100,
        "unit": "%",
        "decimals": 0
      },
      {
        "key": "gain[2]",
        "label": "Gain 3",
        "min": 0,
        "max": 200,
        "step": 1,
        "defaultValue": 100,
        "unit": "%",
        "decimals": 0
      },
      {
        "key": "gain[3]",
        "label": "Gain 4",
        "min": 0,
        "max": 200,
        "step": 1,
        "defaultValue": 100,
        "unit": "%",
        "decimals": 0
      },
      {
        "key": "gain[4]",
        "label": "Gain 5",
        "min": 0,
        "max": 200,
        "step": 1,
        "defaultValue": 100,
        "unit": "%",
        "decimals": 0
      },
      {
        "key": "regionSolo[0]",
        "label": "Region Solo 1",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "regionSolo[1]",
        "label": "Region Solo 2",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "regionSolo[2]",
        "label": "Region Solo 3",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "regionSolo[3]",
        "label": "Region Solo 4",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "regionSolo[4]",
        "label": "Region Solo 5",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 0,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      },
      {
        "key": "outerBalanceLow[0]",
        "label": "Outer Balance Low 1",
        "min": -100,
        "max": 100,
        "step": 1,
        "defaultValue": -100,
        "unit": "%",
        "decimals": 0
      },
      {
        "key": "outerBalanceLow[1]",
        "label": "Outer Balance Low 2",
        "min": -100,
        "max": 100,
        "step": 1,
        "defaultValue": -100,
        "unit": "%",
        "decimals": 0
      },
      {
        "key": "outerBalanceLow[2]",
        "label": "Outer Balance Low 3",
        "min": -100,
        "max": 100,
        "step": 1,
        "defaultValue": -100,
        "unit": "%",
        "decimals": 0
      },
      {
        "key": "outerBalanceLow[3]",
        "label": "Outer Balance Low 4",
        "min": -100,
        "max": 100,
        "step": 1,
        "defaultValue": -100,
        "unit": "%",
        "decimals": 0
      },
      {
        "key": "outerBalanceLow[4]",
        "label": "Outer Balance Low 5",
        "min": -100,
        "max": 100,
        "step": 1,
        "defaultValue": -100,
        "unit": "%",
        "decimals": 0
      },
      {
        "key": "coreBalanceLow[0]",
        "label": "Core Balance Low 1",
        "min": -100,
        "max": 100,
        "step": 1,
        "defaultValue": -100,
        "unit": "%",
        "decimals": 0
      },
      {
        "key": "coreBalanceLow[1]",
        "label": "Core Balance Low 2",
        "min": -100,
        "max": 100,
        "step": 1,
        "defaultValue": -100,
        "unit": "%",
        "decimals": 0
      },
      {
        "key": "coreBalanceLow[2]",
        "label": "Core Balance Low 3",
        "min": -100,
        "max": 100,
        "step": 1,
        "defaultValue": -100,
        "unit": "%",
        "decimals": 0
      },
      {
        "key": "coreBalanceLow[3]",
        "label": "Core Balance Low 4",
        "min": -100,
        "max": 100,
        "step": 1,
        "defaultValue": -100,
        "unit": "%",
        "decimals": 0
      },
      {
        "key": "coreBalanceLow[4]",
        "label": "Core Balance Low 5",
        "min": -100,
        "max": 100,
        "step": 1,
        "defaultValue": -100,
        "unit": "%",
        "decimals": 0
      },
      {
        "key": "coreBalanceHigh[0]",
        "label": "Core Balance High 1",
        "min": -100,
        "max": 100,
        "step": 1,
        "defaultValue": 100,
        "unit": "%",
        "decimals": 0
      },
      {
        "key": "coreBalanceHigh[1]",
        "label": "Core Balance High 2",
        "min": -100,
        "max": 100,
        "step": 1,
        "defaultValue": 100,
        "unit": "%",
        "decimals": 0
      },
      {
        "key": "coreBalanceHigh[2]",
        "label": "Core Balance High 3",
        "min": -100,
        "max": 100,
        "step": 1,
        "defaultValue": 100,
        "unit": "%",
        "decimals": 0
      },
      {
        "key": "coreBalanceHigh[3]",
        "label": "Core Balance High 4",
        "min": -100,
        "max": 100,
        "step": 1,
        "defaultValue": 100,
        "unit": "%",
        "decimals": 0
      },
      {
        "key": "coreBalanceHigh[4]",
        "label": "Core Balance High 5",
        "min": -100,
        "max": 100,
        "step": 1,
        "defaultValue": 100,
        "unit": "%",
        "decimals": 0
      },
      {
        "key": "outerBalanceHigh[0]",
        "label": "Outer Balance High 1",
        "min": -100,
        "max": 100,
        "step": 1,
        "defaultValue": 100,
        "unit": "%",
        "decimals": 0
      },
      {
        "key": "outerBalanceHigh[1]",
        "label": "Outer Balance High 2",
        "min": -100,
        "max": 100,
        "step": 1,
        "defaultValue": 100,
        "unit": "%",
        "decimals": 0
      },
      {
        "key": "outerBalanceHigh[2]",
        "label": "Outer Balance High 3",
        "min": -100,
        "max": 100,
        "step": 1,
        "defaultValue": 100,
        "unit": "%",
        "decimals": 0
      },
      {
        "key": "outerBalanceHigh[3]",
        "label": "Outer Balance High 4",
        "min": -100,
        "max": 100,
        "step": 1,
        "defaultValue": 100,
        "unit": "%",
        "decimals": 0
      },
      {
        "key": "outerBalanceHigh[4]",
        "label": "Outer Balance High 5",
        "min": -100,
        "max": 100,
        "step": 1,
        "defaultValue": 100,
        "unit": "%",
        "decimals": 0
      }
    ],
    "descriptionJa": "周波数・左右位相差・左右バランスが指定範囲内にある成分のみゲインを調整します。"
  },
  {
    "type": "SpatialMapper",
    "category": "Spatial",
    "description": "Separates direct, diffuse, and residual sound and routes each component across a multichannel bus.",
    "params": [
      {
        "key": "inputChannels",
        "label": "Input Channels",
        "min": 1,
        "max": 16,
        "step": 1,
        "defaultValue": 2,
        "unit": "ch",
        "decimals": 0
      },
      {
        "key": "bands",
        "label": "Bands",
        "min": 0,
        "max": 4,
        "step": 1,
        "defaultValue": 2,
        "unit": "",
        "decimals": 0,
        "options": [
          "8",
          "16",
          "24",
          "32",
          "48"
        ]
      },
      {
        "key": "directness",
        "label": "Directness",
        "min": 0,
        "max": 100,
        "step": 0.5,
        "defaultValue": 50,
        "unit": "%",
        "decimals": 1
      },
      {
        "key": "separation",
        "label": "Separation",
        "min": 0,
        "max": 100,
        "step": 0.5,
        "defaultValue": 50,
        "unit": "%",
        "decimals": 1
      },
      {
        "key": "diffuseExtraction",
        "label": "Diffuse Extraction",
        "min": 0,
        "max": 100,
        "step": 0.5,
        "defaultValue": 50,
        "unit": "%",
        "decimals": 1
      },
      {
        "key": "phaseSensitivity",
        "label": "Phase Sensitivity",
        "min": 0,
        "max": 100,
        "step": 0.5,
        "defaultValue": 50,
        "unit": "%",
        "decimals": 1
      },
      {
        "key": "temporalSmoothing",
        "label": "Temporal Smoothing",
        "min": 0,
        "max": 100,
        "step": 0.5,
        "defaultValue": 50,
        "unit": "%",
        "decimals": 1
      },
      {
        "key": "energyPreservation",
        "label": "Energy Preservation",
        "min": 0,
        "max": 1,
        "step": 1,
        "defaultValue": 1,
        "unit": "",
        "decimals": 0,
        "options": [
          "Off",
          "On"
        ]
      }
    ],
    "descriptionJa": "直接音・拡散音・残差成分を分離し、マルチチャンネルバス上へ再配置します。"
  },
  {
    "type": "StereoBlend",
    "category": "Spatial",
    "description": "Blends stereo channels to adjust width and channel separation.",
    "params": [
      {
        "key": "stereo",
        "label": "Stereo",
        "min": -200,
        "max": 200,
        "step": 1,
        "defaultValue": 60,
        "unit": "%",
        "decimals": 0
      }
    ],
    "descriptionJa": "左右チャンネルをブレンドして、ステレオ幅やセパレーションを調整します。"
  }
];

const FX_MAP = new Map<string, FxDefinition>(FX_CATALOG.map((def) => [def.type, def]));

export function getFxDefinition(type: string): FxDefinition | undefined {
  return FX_MAP.get(type);
}

export function createFxModuleFromType(
  type: string,
  overrides?: Partial<FxModuleState>,
): FxModuleState {
  const def = FX_MAP.get(type);
  const params: Record<string, number> = {};
  if (def) {
    for (const p of def.params) {
      params[p.key] = p.defaultValue;
    }
  }
  const base: FxModuleState = {
    id: `fx_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
    type,
    enabled: true,
    locked: false,
    expanded: false,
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
  sectionChildCount: number;
  instanceOrdinal: number;
  totalOfType: number;
}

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
