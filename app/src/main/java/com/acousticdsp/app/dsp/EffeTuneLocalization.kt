package com.acousticdsp.app.dsp

data class LocalizedEffectText(
    val jaName: String,
    val jaDescription: String,
    val hasGrMeter: Boolean = false
)

object EffeTuneLocalization {
    val categoryLabels: Map<String, String> = mapOf(
        "All" to "All",
        "Analyzer" to "アナライザー",
        "Basics" to "基本・ゲイン",
        "Delay" to "ディレイ",
        "Dynamics" to "ダイナミクス",
        "EQ" to "EQ・フィルター",
        "Lo-Fi" to "Lo-Fi・機器模倣",
        "Modulation" to "モジュレーション",
        "Resonator" to "レゾネーター",
        "Restoration" to "修復・ノイズ除去",
        "Reverb" to "リバーブ",
        "Saturation" to "サチュレーション",
        "Spatial" to "空間・ステレオ",
        "Others" to "その他",
        "Control" to "制御・ネットワーク"
    )

    private val entries: Map<String, LocalizedEffectText> = mapOf(
        "AnalogMeterPlugin" to LocalizedEffectText("アナログメーター", "VU / PPM / RMS / ラウドネス計測メーター"),
        "ChromaSpiralPlugin" to LocalizedEffectText("クロマスパイラル", "音階・倍音成分の螺旋スペクトラム解析"),
        "LevelMeterPlugin" to LocalizedEffectText("レベルメーター", "チャンネル別のピーク・RMSレベル監視"),
        "NoteSpectrogramPlugin" to LocalizedEffectText("ノートスペクトログラム", "音高（MIDI音階）ごとの時間周波数解析"),
        "OscilloscopePlugin" to LocalizedEffectText("オシロスコープ", "リアルタイム波形表示モニタ"),
        "PitchMeterPlugin" to LocalizedEffectText("ピッチメーター", "基音周波数とセント誤差の精密検出"),
        "RhythmAnalyzerPlugin" to LocalizedEffectText("リズムアナライザー", "ビート・テンポ・ドラムアタック解析"),
        "SpectrogramPlugin" to LocalizedEffectText("スペクトログラム", "時系列の対数周波数ヒートマップ解析"),
        "SpectrumAnalyzerPlugin" to LocalizedEffectText("スペクトラムアナライザー", "リアルタイム周波数スペクトラム解析"),
        "StereoMeterPlugin" to LocalizedEffectText("ステレオメーター", "位相差（相関係数）とステレオバランス監視"),

        "BassManagementPlugin" to LocalizedEffectText("ベースマネジメント", "低域クロスオーバーとサブウーファー統合"),
        "ChannelDividerPlugin" to LocalizedEffectText("チャンネルディバイダー", "マルチウェイ帯域分割フィルター"),
        "DCOffsetPlugin" to LocalizedEffectText("DCオフセット除去", "超低域の直流成分（DCバイアス）を遮断"),
        "FIRCrossoverPlugin" to LocalizedEffectText("FIRクロスオーバー", "直線位相FIRによる高精度帯域分割"),
        "MatrixPlugin" to LocalizedEffectText("マトリクスルーティング", "チャンネル間の自由なミキシングと位相反転"),
        "MultiChannelPanelPlugin" to LocalizedEffectText("マルチチャンネルパネル", "多チャンネルのレベル・ミュート一括制御"),
        "MutePlugin" to LocalizedEffectText("ミュート", "出力の完全消音"),
        "PolarityInversionPlugin" to LocalizedEffectText("位相反転", "オーディオ信号の極性（正相/逆相）を反転"),
        "StereoBalancePlugin" to LocalizedEffectText("ステレオバランス", "左右チャンネルの定位バランスを調整"),
        "VolumePlugin" to LocalizedEffectText("ボリューム", "精密な出力ゲイン（dB）調整"),

        "DelayPlugin" to LocalizedEffectText("ディレイ", "精密ステレオディレイとフィードバック"),
        "TimeAlignmentPlugin" to LocalizedEffectText("タイムアライメント", "左右・各チャンネルの微小到達時間差を補正"),

        "AttackTonalBalancePlugin" to LocalizedEffectText("アタック・トーナルバランス", "過渡応答と音色バランスを動的に最適化", true),
        "AutoLevelerPlugin" to LocalizedEffectText("オートレベラー", "番組・楽曲間の聴感音量を自動均一化", true),
        "BrickwallLimiterPlugin" to LocalizedEffectText("ブリックウォールリミッター", "トゥルーピーク対応の先読みクリッピング防止", true),
        "CompressorPlugin" to LocalizedEffectText("コンプレッサー", "ダイナミックレンジを滑らかに圧縮", true),
        "ExpanderPlugin" to LocalizedEffectText("エキスパンダー", "微小信号を抑えてダイナミクスを拡張", true),
        "GatePlugin" to LocalizedEffectText("ノイズゲート", "設定しきい値以下の暗騒音をカット", true),
        "MultibandCompressorPlugin" to LocalizedEffectText("マルチバンドコンプレッサー", "複数帯域ごとに独立したダイナミクス圧縮", true),
        "MultibandExpanderPlugin" to LocalizedEffectText("マルチバンドエキスパンダー", "帯域別の動的ノイズ抑制・レンジ拡張", true),
        "MultibandTransientPlugin" to LocalizedEffectText("マルチバンドトランジェント", "帯域ごとにアタックとサスティンを独立制御", true),
        "PowerAmpSagPlugin" to LocalizedEffectText("パワーアンプサグ", "真空管パワー段の電源電圧降下による圧縮感を再現", true),
        "TransientShaperPlugin" to LocalizedEffectText("トランジェントシェイパー", "音のアタック感と余韻（サスティン）を増減", true),

        "BandPassFilterPlugin" to LocalizedEffectText("バンドパスフィルター", "指定帯域のみを通過させる帯域通過フィルター"),
        "CombFilterPlugin" to LocalizedEffectText("コムフィルター", "櫛形周波数特性による共鳴・定在波シミュレーション"),
        "EarphoneCableSimPlugin" to LocalizedEffectText("イヤホンケーブルシミュレーター", "出力インピーダンス・容量成分による高域変化を再現"),
        "FifteenBandGEQPlugin" to LocalizedEffectText("15バンド GEQ", "固定15バンドのグラフィックイコライザー"),
        "FifteenBandPEQPlugin" to LocalizedEffectText("15バンド PEQ", "15バンド高精度パラメトリックイコライザー"),
        "FiveBandDynamicEQ" to LocalizedEffectText("5バンドダイナミックEQ", "入力レベルに応じてゲインが変動する5バンドEQ", true),
        "FiveBandFIRPEQPlugin" to LocalizedEffectText("5バンド FIR PEQ", "直線位相FIR方式の5バンドパラメトリックEQ"),
        "FiveBandPEQPlugin" to LocalizedEffectText("5バンド PEQ", "軽量・高精細な5バンドパラメトリックEQ"),
        "GroupDelayEqPlugin" to LocalizedEffectText("群遅延EQ", "スピーカーや機器の位相・群遅延特性を補正"),
        "GroupDelayPEQPlugin" to LocalizedEffectText("群遅延PEQ", "オールパスフィルターで帯域別の位相遅延を調整"),
        "HeadphoneEQPlugin" to LocalizedEffectText("ヘッドホンEQ", "測定データに基づくヘッドホン特性補正（要資産）"),
        "HiPassFilterPlugin" to LocalizedEffectText("ハイパスフィルター", "指定周波数以下の超低域をカット"),
        "LoPassFilterPlugin" to LocalizedEffectText("ローパスフィルター", "指定周波数以上の超高域をカット"),
        "LoudnessEqualizerPlugin" to LocalizedEffectText("ラウドネスイコライザー", "小音量時に不足する低域・高域を等ラウドネス曲線で補正"),
        "NarrowRangePlugin" to LocalizedEffectText("ナローレンジ", "再生帯域を狭めて小型機器や電話風モニターを再現"),
        "RoomEqPlugin" to LocalizedEffectText("ルームEQ", "室内音響の定在波・周波数特性を補正（要資産）"),
        "TiltEQPlugin" to LocalizedEffectText("チルトEQ", "中心周波数を支点に全体の明暗バランスを一括傾斜"),
        "TonalBalanceEQPlugin" to LocalizedEffectText("トーナルバランスEQ", "ターゲット特性に向けて全体の周波数傾向を自動補正"),
        "ToneControlPlugin" to LocalizedEffectText("トーンコントロール", "シンプルなBASS / TREBLE音質調整"),

        "AMRadioSimulatorPlugin" to LocalizedEffectText("AMラジオシミュレーター", "中波AM放送の帯域・検波歪み・フェージングを再現"),
        "BitCrusherPlugin" to LocalizedEffectText("ビットクラッシャー", "量子化ビット数とサンプルレートを下げたデジタル質感"),
        "BluetoothSBCSimulatorPlugin" to LocalizedEffectText("Bluetooth SBC シミュレーター", "SBCコーデック特有の圧縮帯域・量子化ノイズを再現"),
        "CassetteArtifactsPlugin" to LocalizedEffectText("カセットテープ質感", "カセット磁気テープの飽和・ヒス・高域劣化を再現"),
        "DigitalErrorEmulatorPlugin" to LocalizedEffectText("デジタルエラーエミュレーター", "伝送エラー・ジッター・ドロップアウトを模擬"),
        "DSD64IMDSimulatorPlugin" to LocalizedEffectText("DSD64 IMD シミュレーター", "1bit変調と超高域ノイズシェーピング特性を再現"),
        "FMRadioSimulatorPlugin" to LocalizedEffectText("FMラジオシミュレーター", "FMステレオ変調・マルチパス・受信感度劣化を再現"),
        "G726ADPCMSimulatorPlugin" to LocalizedEffectText("G.726 ADPCM 通話模擬", "固定電話・音声通話コーデックの音質を再現"),
        "GSMFullRateSimulatorPlugin" to LocalizedEffectText("GSM フルレート通話模擬", "初期携帯電話音声コーデック特有の質感を再現"),
        "HumGeneratorPlugin" to LocalizedEffectText("ハムノイズジェネレーター", "50/60Hz 電源ハムと高調波を付加"),
        "MDSimulatorPlugin" to LocalizedEffectText("MD（ATRAC）シミュレーター", "ミニディスクの聴覚心理圧縮質感を再現"),
        "MP3CodecSimulatorPlugin" to LocalizedEffectText("MP3 コーデックシミュレーター", "低ビットレートMP3のプリエコー・圧縮歪みを再現"),
        "NoiseBlenderPlugin" to LocalizedEffectText("ノイズブレンダー", "ホワイト/ピンクノイズ等のフロアノイズを精密付加"),
        "SimpleJitterPlugin" to LocalizedEffectText("クロックジッター模擬", "DACクロックジッターによるサイドバンド変調を再現"),
        "SWRadioSimulatorPlugin" to LocalizedEffectText("短波ラジオシミュレーター", "SSB/AM短波放送のフェージングと混信を再現"),
        "TapeArtifactsPlugin" to LocalizedEffectText("オープンリールテープ質感", "磁気テープのヘッドバンプと非線形飽和を付加"),
        "TVAudioSimulatorPlugin" to LocalizedEffectText("アナログTV音声シミュレーター", "旧アナログテレビ放送の音声変調特性を再現"),
        "VinylArtifactsPlugin" to LocalizedEffectText("レコードスクラッチ質感", "アナログレコードの微細なチリノイズと摩耗を再現"),
        "VinylSimulatorPlugin" to LocalizedEffectText("アナログレコード物理模擬", "カートリッジ追跡歪み・共振・接触物理モデルを再現"),

        "AutoFilterPlugin" to LocalizedEffectText("オートフィルター", "入力エンベロープやLFOで連動するフィルター"),
        "AutoPanPlugin" to LocalizedEffectText("オートパン", "ステレオ定位を周期的に左右へ自動移動"),
        "ChorusPlugin" to LocalizedEffectText("コーラス", "複数ディレイ変調による厚みと広がりの付加"),
        "DopplerDistortionPlugin" to LocalizedEffectText("ドップラー歪み", "スピーカー振動板の変位によるFM変調歪みを再現"),
        "FrequencyShifterPlugin" to LocalizedEffectText("フリーケンシーシフター", "全周波数成分を一定Hzだけ線形シフト"),
        "PhaserPlugin" to LocalizedEffectText("フェイザー", "多段オールパスフィルターの掃引によるうねり効果"),
        "PitchShifterPlugin" to LocalizedEffectText("ピッチシフター", "テンポを変えずに音程（ピッチ）をシフト"),
        "PitchShifterHQPlugin" to LocalizedEffectText("高品質ピッチシフター", "高精度フェーズボコーダ方式のピッチシフト"),
        "RotarySpeakerPlugin" to LocalizedEffectText("ロータリースピーカー", "回転ホーンと低域ローターのドップラー・空間効果"),
        "TremoloPlugin" to LocalizedEffectText("トレモロ", "周期的な音量変調による揺らぎ効果"),
        "WowFlutterPlugin" to LocalizedEffectText("ワウ・フラッター", "回転機構の速度ムラによる微細な音程揺れを再現"),

        "AdaptivePredictionEffectPlugin" to LocalizedEffectText("適応予測レゾネーター", "信号の予測誤差を利用した共振・強調処理"),
        "HornResonatorPlugin" to LocalizedEffectText("ホーンレゾネーター", "ホーン開口部の音響インピーダンスと共鳴を模擬"),
        "HornResonatorPlusPlugin" to LocalizedEffectText("ホーンレゾネーター Plus", "多段ホーン共鳴モデルによる豊かな管共鳴"),
        "ModalResonatorPlugin" to LocalizedEffectText("モーダルレゾネーター", "最大5系統の並列共鳴フィルターで胴鳴りを付加"),

        "ClickRemoverPlugin" to LocalizedEffectText("クリックノイズ除去", "突発的なパルス・スクラッチノイズを検出・補間除去"),
        "ClipRestorerPlugin" to LocalizedEffectText("クリップ復元", "過大入力で波形頭打ち（クリップ）したピークを推定復元"),
        "HumRemoverPlugin" to LocalizedEffectText("ハムノイズ除去", "商用電源（50/60Hz）とその倍音ハムを精密除去"),
        "NoiseReductionPlugin" to LocalizedEffectText("ノイズリダクション", "スペクトル減算による定常背景ノイズ低減"),

        "DattorroPlateReverbPlugin" to LocalizedEffectText("Dattorro プレートリバーブ", "高密度で滑らかなクラシック・プレート残響"),
        "FDNReverbPlugin" to LocalizedEffectText("FDN リバーブ", "フィードバック遅延網による透明度・拡散感の高い残響"),
        "IRReverbPlugin" to LocalizedEffectText("IR コンボリューションリバーブ", "実測インパルス応答によるリアルな空間残響（要IR）"),
        "RSReverbPlugin" to LocalizedEffectText("RS ルームリバーブ", "初期反射と空間サイズを物理指定できるスタジオ残響"),

        "BandwidthExtenderPlugin" to LocalizedEffectText("帯域拡張（BWE）", "失われた超高域成分を倍音合成で自然に補完"),
        "BassExtenderPlugin" to LocalizedEffectText("ベースエクステンダー", "心理音響倍音により小型機器でも深い低音感を補強"),
        "DynamicSaturationPlugin" to LocalizedEffectText("ダイナミックサチュレーション", "入力の強弱に追従する倍音付加"),
        "ExciterPlugin" to LocalizedEffectText("ハーモニックエキサイター", "高域倍音を生成して音の輪郭と空気感を際立たせる"),
        "HardClippingPlugin" to LocalizedEffectText("ハードクリッピング", "指定しきい値でのシャープなピーク制限と歪み"),
        "HarmonicDistortionPlugin" to LocalizedEffectText("高調波歪み制御", "2次〜高次倍音のバランスを精密に付加"),
        "MultibandSaturationPlugin" to LocalizedEffectText("マルチバンドサチュレーション", "低・中・高域ごとに独立した倍音飽和を付加"),
        "SaturationPlugin" to LocalizedEffectText("サチュレーション", "滑らかなソフトクリッピングと倍音による音圧感向上"),
        "SubSynthPlugin" to LocalizedEffectText("サブシンセサイザー", "原音の1オクターブ下のサブベース成分を合成付加"),
        "TubeSimulatorPlugin" to LocalizedEffectText("真空管シミュレーター", "真空管2段増幅の非線形動作・B+電源変動を物理再現"),

        "CrossfeedFilterPlugin" to LocalizedEffectText("クロスフィード", "ヘッドホン試聴をスピーカーのような自然な前方音像へ補正"),
        "CrosstalkCancellationPlugin" to LocalizedEffectText("クロストークキャンセル", "スピーカー再生時の左右回り込みを打ち消し立体音場を拡大"),
        "MSMatrixPlugin" to LocalizedEffectText("M/S ステレオマトリクス", "Mid（中央）とSide（広がり）成分を分離して精密制御"),
        "MultibandBalancePlugin" to LocalizedEffectText("マルチバンドバランス", "帯域ごとのステレオ定位・左右バランスを補正"),
        "PhaseSelectEqPlugin" to LocalizedEffectText("フェーズセレクトEQ", "位相差に基づきセンター成分/サイド成分を選択的にEQ調整"),
        "SpatialMapperPlugin" to LocalizedEffectText("スペーシャルマッパー", "音像方向別の精密な空間リマッピングと定位再構成"),
        "StereoBlendPlugin" to LocalizedEffectText("ステレオブレンド", "ステレオ幅（モノラル〜ワイド）の連続制御"),

        "OscillatorPlugin" to LocalizedEffectText("テストオシレーター", "正弦波・矩形波・スイープ・ノイズ等の基準信号発生"),
        "SFZNotePlayerPlugin" to LocalizedEffectText("SFZ ノートプレイヤー", "SFZサンプル音源再生（要外部アセット）"),
        "SoundFontPlayerPlugin" to LocalizedEffectText("SoundFont プレイヤー", "SF2音源再生エンジン（要外部アセット）"),
        "SpeakerDistortionCorrectionPlugin" to LocalizedEffectText("スピーカー歪み補正", "スピーカー固有の高調波歪みを逆特性で低減"),
        "NetworkReceivePlugin" to LocalizedEffectText("ネットワーク受信", "ローカルネットワーク経由のオーディオ受信ノード"),
        "NetworkSendPlugin" to LocalizedEffectText("ネットワーク送信", "ローカルネットワーク経由のオーディオ送信ノード")
    )

    fun displayName(typeName: String, isJapanese: Boolean): String {
        val cleanEn = typeName.removeSuffix("Plugin")
        if (!isJapanese) return cleanEn
        return entries[typeName]?.jaName ?: cleanEn
    }

    fun description(spec: EffeTunePluginSpec, isJapanese: Boolean): String {
        if (!isJapanese) return "${spec.category} (${spec.typeName.removeSuffix("Plugin")})"
        return entries[spec.typeName]?.jaDescription ?: "${categoryLabels[spec.category] ?: spec.category} エフェクト"
    }

    fun hasGrMeter(typeName: String): Boolean = entries[typeName]?.hasGrMeter == true

    fun fieldDisplayLabel(field: EffeTuneFieldSpec): String {
        return field.publicName.ifBlank { field.name }
    }
}
