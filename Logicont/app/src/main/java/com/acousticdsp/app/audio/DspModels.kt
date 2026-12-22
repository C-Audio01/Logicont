package com.acousticdsp.app.audio

import org.json.JSONArray
import org.json.JSONObject

enum class EqFilterType {
    PK, LS, HS, LP, HP, BP, NO, AP;

    companion object {
        fun parse(raw: String?): EqFilterType {
            return when (raw?.trim()?.uppercase()) {
                "LS", "LSC", "LOWSHELF" -> LS
                "HS", "HSC", "HIGHSHELF" -> HS
                "LP", "LPQ", "LOWPASS" -> LP
                "HP", "HPQ", "HIGHPASS" -> HP
                "BP", "BANDPASS" -> BP
                "NO", "NOTCH" -> NO
                "AP", "ALLPASS" -> AP
                else -> PK
            }
        }
    }

    fun usesGain(): Boolean = this == PK || this == LS || this == HS
}

enum class EqPhaseMode {
    LINEAR, MINIMUM;

    companion object {
        fun parse(raw: String?): EqPhaseMode {
            return if (raw.equals("minimum", ignoreCase = true)) MINIMUM else LINEAR
        }
    }
}

data class EqBandConfig(
    val id: String,
    val type: EqFilterType,
    val enabled: Boolean,
    val freqHz: Double,
    val gainDb: Double,
    val q: Double
)

data class FxModuleConfig(
    val id: String,
    val type: String,
    val enabled: Boolean,
    val sectionLabel: String?,
    val params: Map<String, Double>,
    val stringParams: Map<String, String> = emptyMap()
)

data class DspSnapshot(
    val dspEnabled: Boolean = true,
    val eqEnabled: Boolean = true,
    val fxEnabled: Boolean = true,
    val preGainDb: Double = 0.0,
    val preGainDbL: Double = preGainDb,
    val preGainDbR: Double = preGainDb,
    val chMode: String = "L+R",
    val eqPhaseMode: EqPhaseMode = EqPhaseMode.LINEAR,
    val eqTapCount: Int = 4097,
    val bandsL: List<EqBandConfig> = emptyList(),
    val bandsR: List<EqBandConfig> = emptyList(),
    val modules: List<FxModuleConfig> = emptyList()
)

data class HostSettings(
    val sampleRateHz: Int = 48000,
    val longPressMs: Int = 400,
    val persistentNotification: Boolean = true,
    val audioBufferMs: Int = 150
)

object DspJsonParser {

    fun parseSnapshot(jsonStr: String): DspSnapshot? {
        return try {
            val obj = JSONObject(jsonStr)
            val dspEnabled = obj.optBoolean("dspEnabled", true)
            val eqEnabled = obj.optBoolean("eqEnabled", dspEnabled)
            val fxEnabled = obj.optBoolean("fxEnabled", dspEnabled)
            val preGainDb = obj.optDouble("preGainDb", 0.0).coerceIn(-24.0, 12.0)
            val preGainDbL = obj.optDouble("preGainDbL", preGainDb).coerceIn(-24.0, 12.0)
            val preGainDbR = obj.optDouble("preGainDbR", preGainDb).coerceIn(-24.0, 12.0)
            val chMode = obj.optString("chMode", "L+R")
            val eqPhaseMode = EqPhaseMode.LINEAR
            val rawTaps = obj.optInt("eqTapCount", 4097)
            val eqTapCount = when (rawTaps) {
                2049, 4097, 8193, 16385 -> rawTaps
                else -> 4097
            }

            val bandsL = parseBands(obj.optJSONArray("bandsL"))
            val bandsR = parseBands(obj.optJSONArray("bandsR")).ifEmpty { bandsL }
            val modules = parseModules(obj.optJSONArray("modules"))

            DspSnapshot(
                dspEnabled = dspEnabled,
                eqEnabled = eqEnabled,
                fxEnabled = fxEnabled,
                preGainDb = preGainDb,
                preGainDbL = preGainDbL,
                preGainDbR = preGainDbR,
                chMode = chMode,
                eqPhaseMode = eqPhaseMode,
                eqTapCount = eqTapCount,
                bandsL = bandsL,
                bandsR = bandsR,
                modules = modules
            )
        } catch (_: Throwable) {
            null
        }
    }

    fun parseSettings(jsonStr: String): HostSettings? {
        return try {
            val obj = JSONObject(jsonStr)
            val sr = 48000
            val lp = obj.optInt("longPressMs", 400)
            val notif = obj.optBoolean("persistentNotification", true)
            val bufMs = obj.optInt("audioBufferMs", 150).coerceIn(100, 400)
            HostSettings(
                sampleRateHz = sr,
                longPressMs = lp,
                persistentNotification = notif,
                audioBufferMs = bufMs
            )
        } catch (_: Throwable) {
            null
        }
    }

    private fun parseBands(arr: JSONArray?): List<EqBandConfig> {
        if (arr == null) return emptyList()
        val list = ArrayList<EqBandConfig>(arr.length())
        for (i in 0 until arr.length()) {
            val item = arr.optJSONObject(i) ?: continue
            val freq = item.optDouble("freqHz", Double.NaN)
            val gain = item.optDouble("gainDb", 0.0)
            val q = item.optDouble("q", 1.41)
            if (!freq.isFinite()) continue
            list.add(
                EqBandConfig(
                    id = item.optString("id", "b${i + 1}"),
                    type = EqFilterType.parse(item.optString("type", "PK")),
                    enabled = item.optBoolean("enabled", true),
                    freqHz = freq.coerceIn(10.0, 20000.0),
                    gainDb = if (gain.isFinite()) gain.coerceIn(-24.0, 24.0) else 0.0,
                    q = if (q.isFinite()) q.coerceIn(0.05, 40.0) else 1.41
                )
            )
        }
        return list
    }

    private fun parseModules(arr: JSONArray?): List<FxModuleConfig> {
        if (arr == null) return emptyList()
        val list = ArrayList<FxModuleConfig>(arr.length())
        for (i in 0 until arr.length()) {
            val item = arr.optJSONObject(i) ?: continue
            val type = item.optString("type", "")
            if (type.isBlank()) continue
            val paramsObj = item.optJSONObject("params")
            val paramsMap = HashMap<String, Double>()
            val stringParamsMap = HashMap<String, String>()
            if (paramsObj != null) {
                val keys = paramsObj.keys()
                while (keys.hasNext()) {
                    val k = keys.next()
                    val raw = paramsObj.opt(k)
                    if (raw is String) {
                        stringParamsMap[k] = raw
                    } else {
                        val v = paramsObj.optDouble(k, Double.NaN)
                        if (v.isFinite()) {
                            paramsMap[k] = v
                        }
                    }
                }
            }
            val strObj = item.optJSONObject("stringParams")
            if (strObj != null) {
                val sKeys = strObj.keys()
                while (sKeys.hasNext()) {
                    val k = sKeys.next()
                    val sv = strObj.opt(k)
                    if (sv is String) {
                        stringParamsMap[k] = sv
                    }
                }
            }
            list.add(
                FxModuleConfig(
                    id = item.optString("id", "fx_$i"),
                    type = type,
                    enabled = item.optBoolean("enabled", true),
                    sectionLabel = if (item.has("sectionLabel")) item.optString("sectionLabel") else null,
                    params = paramsMap,
                    stringParams = stringParamsMap
                )
            )
        }
        return list
    }
}
