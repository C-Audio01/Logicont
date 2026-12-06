package com.acousticdsp.app.data

import com.acousticdsp.app.dsp.GeneratedEffeTuneCatalog
import com.acousticdsp.app.model.*

object StockPresets {
    private val BAND_FREQS = listOf(32f, 64f, 125f, 250f, 500f, 1000f, 2000f, 4000f, 8000f, 16000f)
    private const val BASE_TIME = 1765000000000L

    fun createBands(gains: List<Float>, qs: List<Float>? = null, freqs: List<Float>? = null): List<EqBand> {
        return BAND_FREQS.mapIndexed { idx, defFreq ->
            EqBand(
                id = "b${idx + 1}",
                freqHz = freqs?.getOrNull(idx) ?: defFreq,
                gainDb = gains.getOrNull(idx) ?: 0f,
                q = qs?.getOrNull(idx) ?: 1.41f
            )
        }
    }

    val defaultBands: List<EqBand> = createBands(List(10) { 0f })

    val stockEqPresets: List<EqPreset> = listOf(
        EqPreset(
            id = "eq_stock_flat",
            name = "Flat Reference (0 dB)",
            category = "Stock",
            isFavorite = true,
            lastUsedEpochMs = BASE_TIME + 240000L,
            preGainDb = 0f,
            bandsL = createBands(List(10) { 0f })
        ),
        EqPreset(
            id = "eq_stock_harman_iem",
            name = "Harman IE 2019 Target",
            category = "Stock",
            isFavorite = true,
            lastUsedEpochMs = BASE_TIME + 230000L,
            preGainDb = -4.2f,
            bandsL = createBands(
                listOf(3.5f, 4.0f, 2.0f, -1.2f, -0.5f, 0.8f, 2.6f, 3.2f, 1.4f, -0.8f),
                listOf(1.1f, 1.2f, 1.4f, 1.6f, 1.4f, 1.5f, 1.8f, 2.0f, 1.6f, 1.1f)
            )
        ),
        EqPreset(
            id = "eq_stock_xm5",
            name = "Sony WH-1000XM5 Oratory",
            category = "Stock",
            isFavorite = true,
            lastUsedEpochMs = BASE_TIME + 220000L,
            preGainDb = -5.4f,
            bandsL = createBands(
                listOf(-2.8f, -4.5f, -5.2f, -2.4f, 1.4f, 2.1f, 3.8f, 4.4f, 1.8f, 0.5f),
                listOf(1.0f, 1.3f, 1.5f, 1.4f, 1.6f, 1.4f, 1.9f, 2.1f, 1.5f, 1.2f)
            )
        ),
        EqPreset(
            id = "eq_stock_hd600",
            name = "Sennheiser HD600 Sub-Bass Fix",
            category = "Stock",
            isFavorite = false,
            lastUsedEpochMs = BASE_TIME + 210000L,
            preGainDb = -5.0f,
            bandsL = createBands(
                listOf(5.0f, 3.6f, 1.2f, -0.8f, 0.0f, 0.4f, -0.6f, -1.5f, 1.2f, 2.0f),
                listOf(0.9f, 1.1f, 1.3f, 1.5f, 1.4f, 1.4f, 1.8f, 2.2f, 1.5f, 1.0f)
            )
        ),
        EqPreset(
            id = "eq_stock_asym_room",
            name = "L/R Asymmetric Desk Calibration",
            category = "Stock",
            isFavorite = false,
            lastUsedEpochMs = BASE_TIME + 30000L,
            preGainDb = -2.5f,
            targetChannel = PresetTargetChannel.L_SLASH_R,
            bandsL = createBands(listOf(1.0f, -1.8f, -2.4f, 0.4f, 0.8f, 0.0f, 0.6f, 1.0f, 0.4f, 0.0f)),
            bandsR = createBands(listOf(1.5f, 0.6f, -0.8f, -1.6f, 0.4f, 0.6f, 1.2f, 0.8f, 0.4f, 0.0f))
        )
    )

    fun createDefaultFxModule(typeName: String, expanded: Boolean = true): FxModuleState {
        val spec = GeneratedEffeTuneCatalog.plugins.find { it.typeName == typeName }
        val params = mutableMapOf<String, List<Float>>()
        spec?.fields?.forEach { f ->
            params[f.name] = f.defaults.toList()
        }
        return FxModuleState(
            id = "fx_${System.nanoTime()}",
            type = typeName,
            enabled = true,
            locked = false,
            expanded = expanded,
            params = params
        )
    }

    val stockFxPresets: List<FxPreset> by lazy {
        listOf(
            FxPreset(
                id = "fx_stock_effetune_tube_stage",
                name = "EffeTune 真空管 & クロスフィード",
                category = "Stock",
                isFavorite = true,
                lastUsedEpochMs = BASE_TIME + 160000L,
                modules = listOfNotNull(
                    GeneratedEffeTuneCatalog.plugins.find { it.typeName == "TubeSimulatorPlugin" }
                        ?.let { createDefaultFxModule(it.typeName, expanded = true) },
                    GeneratedEffeTuneCatalog.plugins.find { it.typeName == "CrossfeedFilterPlugin" }
                        ?.let { createDefaultFxModule(it.typeName, expanded = false) },
                    GeneratedEffeTuneCatalog.plugins.find { it.typeName == "BrickwallLimiterPlugin" }
                        ?.let { createDefaultFxModule(it.typeName, expanded = false) }
                )
            ),
            FxPreset(
                id = "fx_stock_effetune_master",
                name = "EffeTune マスタリングバス",
                category = "Stock",
                isFavorite = true,
                lastUsedEpochMs = BASE_TIME + 150000L,
                modules = listOfNotNull(
                    GeneratedEffeTuneCatalog.plugins.find { it.typeName == "DCOffsetPlugin" }
                        ?.let { createDefaultFxModule(it.typeName, expanded = false) },
                    GeneratedEffeTuneCatalog.plugins.find { it.typeName == "MultibandCompressorPlugin" }
                        ?.let { createDefaultFxModule(it.typeName, expanded = true) },
                    GeneratedEffeTuneCatalog.plugins.find { it.typeName == "BrickwallLimiterPlugin" }
                        ?.let { createDefaultFxModule(it.typeName, expanded = false) }
                )
            ),
            FxPreset(
                id = "fx_stock_effetune_bypass",
                name = "Direct Wire (Empty Chain)",
                category = "Stock",
                isFavorite = false,
                lastUsedEpochMs = BASE_TIME + 70000L,
                modules = emptyList()
            )
        )
    }
}
