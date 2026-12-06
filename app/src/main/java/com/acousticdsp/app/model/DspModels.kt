package com.acousticdsp.app.model

enum class TabId { EQ, FX_VIEW, FX_PICK, SETTINGS }
enum class ChannelMode(val label: String) { LR("L+R"), L("L"), R("R") }
enum class AbSlot { A, B }
enum class PresetCategoryFilter(val label: String) { ALL("All"), FAVORITES("Favorites"), STOCK("Stock"), CUSTOM("Custom") }
enum class PresetSortMode(val label: String) { RECENT("最近使用順"), NAME("名前順"), FAVORITES("お気に入り優先") }
enum class PresetTargetChannel { LR, L, R, L_SLASH_R }
enum class MonitorSourceType(val ordinalVal: Int) { OFF(0), PINK_NOISE(1), WARM_CHORD(2), CUSTOM_FILE(3) }

enum class ShizukuAudioMode(val label: String) {
    SHIZUKU_LOOPBACK("Shizuku排他ループバック (全115種FX)"),
    DYNAMICS_GLOBAL("標準グローバルEQ (低遅延・EQのみ)"),
    PLAYBACK_CAPTURE("画面収録オーディオ補助 (115種FX)")
}

data class EqBand(
    val id: String,
    val freqHz: Float,
    val gainDb: Float,
    val q: Float
)

data class EqPreset(
    val id: String,
    val name: String,
    val category: String,
    val isFavorite: Boolean,
    val lastUsedEpochMs: Long,
    val preGainDb: Float,
    val targetChannel: PresetTargetChannel = PresetTargetChannel.LR,
    val bandsL: List<EqBand>,
    val bandsR: List<EqBand>? = null
)

data class FxModuleState(
    val id: String,
    val type: String,
    val enabled: Boolean = true,
    val locked: Boolean = false,
    val expanded: Boolean = true,
    val params: Map<String, List<Float>> = emptyMap()
)

data class FxPreset(
    val id: String,
    val name: String,
    val category: String,
    val isFavorite: Boolean,
    val lastUsedEpochMs: Long,
    val modules: List<FxModuleState>
)

data class PipelineSlotState(
    val preGainDb: Float,
    val preGainLocked: Boolean = false,
    val eqLocked: Boolean = false,
    val chMode: ChannelMode = ChannelMode.LR,
    val lastEditedChannel: String = "L",
    val bandsL: List<EqBand>,
    val bandsR: List<EqBand>,
    val selectedBandIndex: Int = 0,
    val activeEqPresetId: String? = null,
    val activeEqPresetName: String = "Flat Reference (0 dB)",
    val eqModified: Boolean = false,
    val modules: List<FxModuleState> = emptyList(),
    val activeFxPresetId: String? = null,
    val activeFxPresetName: String = "Direct Wire (Empty Chain)",
    val fxModified: Boolean = false
)

data class AppSettings(
    val sampleRateHz: Int = 48000,
    val longPressMs: Int = 400,
    val persistentNotification: Boolean = true,
    val shizukuMode: ShizukuAudioMode = ShizukuAudioMode.SHIZUKU_LOOPBACK
)
