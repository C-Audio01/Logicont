package com.acousticdsp.app.data

import com.acousticdsp.app.dsp.BiquadResponseMath
import com.acousticdsp.app.model.*
import java.util.Locale

object EqualizerApoParser {
    private val filterRegex = Regex(
        """^Filter\s+\d*\s*:\s*(ON|OFF)\s+([A-Z]+)\s+Fc\s+([+-]?\d+(?:\.\d+)?)\s*Hz(?:\s+Gain\s+([+-]?\d+(?:\.\d+)?)\s*dB)?(?:\s+Q\s+([+-]?\d+(?:\.\d+)?))?""",
        RegexOption.IGNORE_CASE
    )
    private val preampRegex = Regex("""^Preamp\s*:\s*([+-]?\d+(?:\.\d+)?)\s*dB""", RegexOption.IGNORE_CASE)
    private val channelRegex = Regex("""^Channel\s*:\s*(.+)$""", RegexOption.IGNORE_CASE)

    private fun fmtClean(v: Float): String = String.format(Locale.US, "%.4f", v).trimEnd('0').trimEnd('.')

    private fun serializeFilters(bands: List<EqBand>): List<String> {
        return bands.mapIndexed { idx, b ->
            "Filter ${idx + 1}: ON PK Fc ${fmtClean(b.freqHz)} Hz Gain ${fmtClean(b.gainDb)} dB Q ${fmtClean(b.q)}"
        }
    }

    fun serializeEqPreset(preset: EqPreset, includeHeader: Boolean = true): String {
        val lines = mutableListOf<String>()
        if (includeHeader) {
            lines += "# Preset: ${preset.name}"
            lines += "# Category: ${preset.category}"
            if (preset.isFavorite) lines += "# Favorite: true"
        }
        val preampLine = "Preamp: ${fmtClean(preset.preGainDb)} dB"
        when {
            preset.targetChannel == PresetTargetChannel.L -> {
                lines += "Channel:L"
                lines += preampLine
                lines += serializeFilters(preset.bandsL)
            }
            preset.targetChannel == PresetTargetChannel.R -> {
                lines += "Channel:R"
                lines += preampLine
                lines += serializeFilters(preset.bandsR ?: preset.bandsL)
            }
            preset.bandsR != null -> {
                lines += "Channel:L"
                lines += preampLine
                lines += serializeFilters(preset.bandsL)
                lines += "Channel:R"
                lines += preampLine
                lines += serializeFilters(preset.bandsR)
            }
            else -> {
                lines += "Channel:L+R"
                lines += preampLine
                lines += serializeFilters(preset.bandsL)
            }
        }
        return lines.joinToString("\n") + "\n"
    }

    fun serializeFxPreset(preset: FxPreset, includeHeader: Boolean = true): String {
        val lines = mutableListOf<String>()
        if (includeHeader) {
            lines += "# FX Preset: ${preset.name}"
            lines += "# Category: ${preset.category}"
            if (preset.isFavorite) lines += "# Favorite: true"
        }
        if (preset.modules.isEmpty()) {
            lines += "FX: NONE"
        } else {
            preset.modules.forEach { mod ->
                val paramParts = mod.params.entries.map { (k, vals) ->
                    "$k=${vals.joinToString(",") { fmtClean(it) }}"
                }
                val parts = listOf(
                    mod.type,
                    "state=${if (mod.enabled) "ON" else "OFF"}",
                    "lock=${if (mod.locked) "LOCKED" else "UNLOCK"}",
                    "expanded=${if (mod.expanded) "1" else "0"}"
                ) + paramParts
                lines += "FX: ${parts.joinToString(" | ")}"
            }
        }
        return lines.joinToString("\n") + "\n"
    }

    fun serializeBundle(eqPresets: List<EqPreset>, fxPresets: List<FxPreset>): String {
        val sb = StringBuilder()
        sb.appendLine("# AcousticDSP Preset Bundle (Equalizer APO / EffeTune Text Format)")
        eqPresets.forEach {
            sb.appendLine("# === EQ PRESET ===")
            sb.appendLine(serializeEqPreset(it).trimEnd())
            sb.appendLine()
        }
        fxPresets.forEach {
            sb.appendLine("# === FX PRESET ===")
            sb.appendLine(serializeFxPreset(it).trimEnd())
            sb.appendLine()
        }
        return sb.toString()
    }

    data class ImportedBundle(val eqPresets: List<EqPreset>, val fxPresets: List<FxPreset>)

    fun parseTxt(text: String, filename: String): ImportedBundle {
        val baseName = filename.substringBeforeLast('.').trim().ifEmpty { "Imported Preset" }
        val lines = text.replace("\r\n", "\n").replace("\r", "\n").split("\n")
        val hasMarkers = lines.any { it.trim().matches(Regex("""^#\s*===\s*(EQ|FX)\s*PRESET\s*===""", RegexOption.IGNORE_CASE)) }

        val eqOut = mutableListOf<EqPreset>()
        val fxOut = mutableListOf<FxPreset>()

        if (hasMarkers) {
            var kind: String? = null
            val buf = mutableListOf<String>()
            fun flush() {
                if (kind == "eq" && buf.isNotEmpty()) parseSingleEq(buf, baseName)?.let { eqOut += it }
                if (kind == "fx" && buf.isNotEmpty()) parseSingleFx(buf, baseName)?.let { fxOut += it }
                buf.clear()
            }
            lines.forEach { line ->
                val tr = line.trim()
                when {
                    tr.matches(Regex("""^#\s*===\s*EQ\s*PRESET\s*===""", RegexOption.IGNORE_CASE)) -> { flush(); kind = "eq" }
                    tr.matches(Regex("""^#\s*===\s*FX\s*PRESET\s*===""", RegexOption.IGNORE_CASE)) -> { flush(); kind = "fx" }
                    else -> buf += line
                }
            }
            flush()
        } else {
            parseSingleEq(lines, baseName)?.let { eqOut += it }
            parseSingleFx(lines, baseName)?.let { fxOut += it }
        }
        return ImportedBundle(eqOut, fxOut)
    }

    private fun parseSingleEq(lines: List<String>, fallbackName: String): EqPreset? {
        var name = fallbackName
        var category = "Custom"
        var fav = false
        var preGain = 0f
        var activeCh = "L+R"
        var sawL = false
        var sawR = false
        var sawLR = false

        val common = mutableListOf<EqBand>()
        val left = mutableListOf<EqBand>()
        val right = mutableListOf<EqBand>()

        lines.forEach { raw ->
            val line = raw.trim()
            if (line.isEmpty()) return@forEach
            if (line.startsWith("#")) {
                Regex("""^#\s*Preset\s*:\s*(.+)$""", RegexOption.IGNORE_CASE).find(line)?.let {
                    name = it.groupValues[1].trim().ifEmpty { fallbackName }
                }
                Regex("""^#\s*Category\s*:\s*(Stock|Custom)$""", RegexOption.IGNORE_CASE).find(line)?.let {
                    category = if (it.groupValues[1].equals("Stock", true)) "Stock" else "Custom"
                }
                Regex("""^#\s*Favorite\s*:\s*(true|false)$""", RegexOption.IGNORE_CASE).find(line)?.let {
                    fav = it.groupValues[1].equals("true", true)
                }
                return@forEach
            }
            channelRegex.find(line)?.let {
                val v = it.groupValues[1].trim().uppercase().replace(" ", "")
                when (v) {
                    "L", "LEFT", "1" -> { activeCh = "L"; sawL = true }
                    "R", "RIGHT", "2" -> { activeCh = "R"; sawR = true }
                    else -> { activeCh = "L+R"; sawLR = true }
                }
                return@forEach
            }
            preampRegex.find(line)?.let {
                preGain = it.groupValues[1].toFloatOrNull()?.coerceIn(BiquadResponseMath.MIN_PREGAIN_DB, BiquadResponseMath.MAX_PREGAIN_DB) ?: 0f
                return@forEach
            }
            filterRegex.find(line)?.let { m ->
                val isOn = m.groupValues[1].equals("ON", true)
                val fc = m.groupValues[3].toFloatOrNull()?.coerceIn(BiquadResponseMath.MIN_FREQ_HZ, BiquadResponseMath.MAX_FREQ_HZ) ?: return@forEach
                val gain = if (isOn) (m.groupValues[4].toFloatOrNull() ?: 0f).coerceIn(BiquadResponseMath.MIN_GAIN_DB, BiquadResponseMath.MAX_GAIN_DB) else 0f
                val q = (m.groupValues[5].toFloatOrNull() ?: 1.41f).coerceIn(BiquadResponseMath.MIN_Q, BiquadResponseMath.MAX_Q)
                val target = when (activeCh) {
                    "L" -> left
                    "R" -> right
                    else -> common
                }
                target += EqBand("b${target.size + 1}", fc, gain, q)
            }
        }
        if (common.isEmpty() && left.isEmpty() && right.isEmpty()) return null

        val targetCh: PresetTargetChannel
        val finalL: List<EqBand>
        val finalR: List<EqBand>?
        when {
            sawL && sawR -> {
                targetCh = PresetTargetChannel.L_SLASH_R
                finalL = left
                finalR = right
            }
            sawL && !sawR && !sawLR -> {
                targetCh = PresetTargetChannel.L
                finalL = left
                finalR = null
            }
            sawR && !sawL && !sawLR -> {
                targetCh = PresetTargetChannel.R
                finalL = right
                finalR = right
            }
            else -> {
                targetCh = PresetTargetChannel.LR
                finalL = common.ifEmpty { left.ifEmpty { right } }
                finalR = null
            }
        }
        return EqPreset(
            id = "eq_import_${System.nanoTime()}",
            name = name,
            category = category,
            isFavorite = fav,
            lastUsedEpochMs = System.currentTimeMillis(),
            preGainDb = preGain,
            targetChannel = targetCh,
            bandsL = finalL,
            bandsR = finalR
        )
    }

    private fun parseSingleFx(lines: List<String>, fallbackName: String): FxPreset? {
        var name = fallbackName
        var category = "Custom"
        var fav = false
        var sawFx = false
        val modules = mutableListOf<FxModuleState>()

        lines.forEach { raw ->
            val line = raw.trim()
            if (line.isEmpty()) return@forEach
            if (line.startsWith("#")) {
                Regex("""^#\s*FX\s*Preset\s*:\s*(.+)$""", RegexOption.IGNORE_CASE).find(line)?.let {
                    name = it.groupValues[1].trim().ifEmpty { fallbackName }
                }
                Regex("""^#\s*Category\s*:\s*(Stock|Custom)$""", RegexOption.IGNORE_CASE).find(line)?.let {
                    category = if (it.groupValues[1].equals("Stock", true)) "Stock" else "Custom"
                }
                Regex("""^#\s*Favorite\s*:\s*(true|false)$""", RegexOption.IGNORE_CASE).find(line)?.let {
                    fav = it.groupValues[1].equals("true", true)
                }
                return@forEach
            }
            Regex("""^FX\s*:\s*(.+)$""", RegexOption.IGNORE_CASE).find(line)?.let { m ->
                sawFx = true
                val body = m.groupValues[1].trim()
                if (body.equals("NONE", true)) return@forEach
                val segs = body.split("|").map { it.trim() }.filter { it.isNotEmpty() }
                if (segs.isEmpty()) return@forEach
                val type = segs[0]
                var enabled = true
                var locked = false
                var expanded = false
                val params = mutableMapOf<String, List<Float>>()
                for (i in 1 until segs.size) {
                    val idx = segs[i].indexOf('=')
                    if (idx <= 0) continue
                    val k = segs[i].substring(0, idx).trim()
                    val v = segs[i].substring(idx + 1).trim()
                    when (k) {
                        "state" -> enabled = !v.equals("OFF", true)
                        "lock" -> locked = v.equals("LOCKED", true)
                        "expanded" -> expanded = v == "1" || v.equals("true", true)
                        else -> {
                            val list = v.split(",").mapNotNull { it.trim().toFloatOrNull() }
                            if (list.isNotEmpty()) params[k] = list
                        }
                    }
                }
                modules += FxModuleState("fx_${System.nanoTime()}", type, enabled, locked, expanded, params)
            }
        }
        if (!sawFx) return null
        return FxPreset("fx_import_${System.nanoTime()}", name, category, fav, System.currentTimeMillis(), modules)
    }
}
