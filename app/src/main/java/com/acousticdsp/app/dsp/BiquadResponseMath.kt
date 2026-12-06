package com.acousticdsp.app.dsp

import com.acousticdsp.app.model.EqBand
import kotlin.math.*

object BiquadResponseMath {
    const val MIN_FREQ_HZ = 20f
    const val MAX_FREQ_HZ = 20000f
    const val MIN_GAIN_DB = -20f
    const val MAX_GAIN_DB = 20f
    const val MIN_PREGAIN_DB = -24f
    const val MAX_PREGAIN_DB = 12f
    const val MIN_Q = 0.1f
    const val MAX_Q = 10f

    private val LOG_MIN = log10(MIN_FREQ_HZ.toDouble())
    private val LOG_MAX = log10(MAX_FREQ_HZ.toDouble())
    private val LOG_SPAN = LOG_MAX - LOG_MIN

    fun freqToNorm(freqHz: Float): Float {
        val f = freqHz.coerceIn(MIN_FREQ_HZ, MAX_FREQ_HZ).toDouble()
        return ((log10(f) - LOG_MIN) / LOG_SPAN).toFloat()
    }

    fun normToFreq(norm: Float): Float {
        val n = norm.coerceIn(0f, 1f).toDouble()
        return 10.0.pow(LOG_MIN + n * LOG_SPAN).toFloat()
    }

    fun generateLogFrequencies(count: Int = 140): FloatArray {
        return FloatArray(count) { i -> normToFreq(i.toFloat() / (count - 1).toFloat()) }
    }

    fun biquadPeakingMagnitudeDb(freqHz: Float, band: EqBand, sampleRateHz: Int): Float {
        if (abs(band.gainDb) < 0.001f) return 0f
        val nyquist = sampleRateHz * 0.495
        val fc = band.freqHz.toDouble().coerceIn(MIN_FREQ_HZ.toDouble(), nyquist)
        val f = freqHz.toDouble().coerceIn(MIN_FREQ_HZ.toDouble(), nyquist)
        val q = band.q.toDouble().coerceIn(MIN_Q.toDouble(), MAX_Q.toDouble())

        val a = 10.0.pow(band.gainDb / 40.0)
        val w0 = (2.0 * PI * fc) / sampleRateHz
        val alpha = sin(w0) / (2.0 * q)
        val cosW0 = cos(w0)

        val b0 = 1.0 + alpha * a
        val b1 = -2.0 * cosW0
        val b2 = 1.0 - alpha * a
        val a0 = 1.0 + alpha / a
        val a1 = -2.0 * cosW0
        val a2 = 1.0 - alpha / a

        val w = (2.0 * PI * f) / sampleRateHz
        val cosW = cos(w)
        val cos2W = cos(2.0 * w)

        val num = b0 * b0 + b1 * b1 + b2 * b2 + 2.0 * (b0 * b1 + b1 * b2) * cosW + 2.0 * (b0 * b2) * cos2W
        val den = a0 * a0 + a1 * a1 + a2 * a2 + 2.0 * (a0 * a1 + a1 * a2) * cosW + 2.0 * (a0 * a2) * cos2W

        if (den <= 1e-12 || num <= 1e-12) return 0f
        return (10.0 * log10(num / den)).toFloat()
    }

    fun computeTotalResponseDb(
        freqHz: Float,
        preGainDb: Float,
        bands: List<EqBand>,
        sampleRateHz: Int
    ): Float {
        var total = preGainDb
        for (band in bands) {
            total += biquadPeakingMagnitudeDb(freqHz, band, sampleRateHz)
        }
        return total
    }

    fun packFifteenBandPeqBlocks(bands: List<EqBand>): FloatArray {
        val blockCount = max(1, (bands.size + 14) / 15)
        val out = FloatArray(blockCount * 76)
        for (blk in 0 until blockCount) {
            val base = blk * 76
            for (i in 0 until 15) {
                val band = bands.getOrNull(blk * 15 + i)
                if (band != null) {
                    out[base + i] = band.freqHz.coerceIn(MIN_FREQ_HZ, MAX_FREQ_HZ)
                    out[base + 15 + i] = band.gainDb.coerceIn(MIN_GAIN_DB, MAX_GAIN_DB)
                    out[base + 30 + i] = band.q.coerceIn(MIN_Q, MAX_Q)
                    out[base + 45 + i] = 0f
                    out[base + 60 + i] = 1f
                } else {
                    out[base + i] = 1000f
                    out[base + 15 + i] = 0f
                    out[base + 30 + i] = 1f
                    out[base + 45 + i] = 0f
                    out[base + 60 + i] = 0f
                }
            }
            out[base + 75] = 0f
        }
        return out
    }

    fun formatFreq(freqHz: Float): String {
        return if (freqHz >= 1000f) {
            val khz = freqHz / 1000f
            if (khz >= 10f) String.format("%.1f kHz", khz) else String.format("%.2f kHz", khz)
        } else {
            "${freqHz.roundToInt()} Hz"
        }
    }

    fun formatFreqCompact(freqHz: Float): String {
        return if (freqHz >= 1000f) {
            val khz = freqHz / 1000f
            if (khz >= 10f) String.format("%.1fk", khz) else String.format("%.2fk", khz)
        } else {
            "${freqHz.roundToInt()}"
        }
    }

    fun formatDb(db: Float, withUnit: Boolean = true): String {
        val fixed = String.format("%.1f", db)
        val signed = when {
            db > 0.04f -> "+$fixed"
            fixed == "-0.0" -> "0.0"
            else -> fixed
        }
        return if (withUnit) "$signed dB" else signed
    }
}
