package com.acousticdsp.app.ui.components

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.clipRect
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.acousticdsp.app.dsp.BiquadResponseMath
import com.acousticdsp.app.model.ChannelMode
import com.acousticdsp.app.model.EqBand
import com.acousticdsp.app.ui.theme.DspColors
import java.util.Locale
import kotlin.math.abs
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.pow

@Composable
fun EqGraphCanvas(
    bands: List<EqBand>,
    oppositeBands: List<EqBand>?,
    chMode: ChannelMode,
    preGainDb: Float,
    selectedBandIndex: Int,
    sampleRateHz: Int,
    spectrumBins: FloatArray,
    isMonitoring: Boolean,
    onSelectBand: (Int) -> Unit
) {
    val logFreqs = remember { BiquadResponseMath.generateLogFrequencies(140) }
    val gridFreqs = remember { listOf(20f, 50f, 100f, 200f, 500f, 1000f, 2000f, 5000f, 10000f, 20000f) }

    val maxAbs = max(12f, max(abs(preGainDb), bands.maxOfOrNull { abs(preGainDb + it.gainDb) } ?: 0f))
    val dbRange = if (maxAbs > 12.1f) 20f else 12f
    val minDb = -dbRange
    val maxDb = dbRange
    val gridDbs = if (dbRange == 20f) listOf(-20f, -10f, 0f, 10f, 20f) else listOf(-12f, -6f, 0f, 6f, 12f)

    Box(
        modifier = Modifier
            .fillMaxWidth()
            .height(206.dp)
            .clip(RoundedCornerShape(6.dp))
            .background(DspColors.Well)
    ) {
        Canvas(
            modifier = Modifier
                .fillMaxSize()
                .pointerInput(bands, preGainDb, dbRange) {
                    detectTapGestures { offset ->
                        val padL = 28.dp.toPx()
                        val padR = 12.dp.toPx()
                        val padT = 16.dp.toPx()
                        val padB = 20.dp.toPx()
                        val w = (size.width - padL - padR).coerceAtLeast(1f)
                        val h = (size.height - padT - padB).coerceAtLeast(1f)

                        var bestIdx = -1
                        var bestDist = 48.dp.toPx()
                        bands.forEachIndexed { idx, band ->
                            val nx = padL + BiquadResponseMath.freqToNorm(band.freqHz) * w
                            val ny = padT + ((maxDb - (preGainDb + band.gainDb).coerceIn(minDb, maxDb)) / (maxDb - minDb)) * h
                            val d = hypot(offset.x - nx, offset.y - ny)
                            if (d < bestDist) { bestDist = d; bestIdx = idx }
                        }
                        if (bestIdx >= 0) {
                            onSelectBand(bestIdx)
                        } else if (offset.x in padL..(padL + w) && offset.y in padT..(padT + h)) {
                            var nearestIdx = 0
                            var nearestDx = Float.MAX_VALUE
                            bands.forEachIndexed { idx, band ->
                                val dx = abs(offset.x - (padL + BiquadResponseMath.freqToNorm(band.freqHz) * w))
                                if (dx < nearestDx) { nearestDx = dx; nearestIdx = idx }
                            }
                            onSelectBand(nearestIdx)
                        }
                    }
                }
        ) {
            val padL = 28.dp.toPx()
            val padR = 12.dp.toPx()
            val padT = 16.dp.toPx()
            val padB = 20.dp.toPx()
            val w = (size.width - padL - padR).coerceAtLeast(40f)
            val h = (size.height - padT - padB).coerceAtLeast(40f)

            fun xOf(f: Float) = padL + BiquadResponseMath.freqToNorm(f) * w
            fun yOf(db: Float) = padT + ((maxDb - db.coerceIn(minDb, maxDb)) / (maxDb - minDb)) * h

            if (isMonitoring && spectrumBins.isNotEmpty()) {
                val fftPath = Path().apply {
                    moveTo(padL, padT + h)
                    for (i in spectrumBins.indices) {
                        val f = (20.0 * 1000.0.pow(i.toDouble() / (spectrumBins.size - 1))).toFloat()
                        val x = xOf(f)
                        val y = padT + h - spectrumBins[i].coerceIn(0f, 1f) * h * 0.85f
                        lineTo(x, y)
                    }
                    lineTo(padL + w, padT + h)
                    close()
                }
                drawPath(fftPath, DspColors.Cyan.copy(alpha = 0.06f))
            }

            gridDbs.forEach { db ->
                val y = yOf(db)
                drawLine(
                    color = if (db == 0f) DspColors.ZeroDb else DspColors.Grid,
                    start = Offset(padL, y),
                    end = Offset(padL + w, y),
                    strokeWidth = 1.dp.toPx()
                )
            }
            gridFreqs.forEach { f ->
                val x = xOf(f)
                drawLine(DspColors.Grid, Offset(x, padT), Offset(x, padT + h), strokeWidth = 1.dp.toPx())
            }

            clipRect(padL, padT, padL + w, padT + h) {
                val preY = yOf(preGainDb)
                drawLine(
                    color = DspColors.Amber.copy(alpha = 0.35f),
                    start = Offset(padL, preY),
                    end = Offset(padL + w, preY),
                    strokeWidth = 1.dp.toPx(),
                    pathEffect = PathEffect.dashPathEffect(floatArrayOf(8f, 8f))
                )

                bands.getOrNull(selectedBandIndex)?.let { sel ->
                    if (abs(sel.gainDb) >= 0.05f) {
                        val bellPath = Path()
                        logFreqs.forEachIndexed { idx, f ->
                            val y = yOf(preGainDb + BiquadResponseMath.biquadPeakingMagnitudeDb(f, sel, sampleRateHz))
                            val x = xOf(f)
                            if (idx == 0) bellPath.moveTo(x, y) else bellPath.lineTo(x, y)
                        }
                        drawPath(bellPath, DspColors.Cyan.copy(alpha = 0.25f), style = Stroke(1.dp.toPx()))
                    }
                }

                if (oppositeBands != null) {
                    val oppPath = Path()
                    logFreqs.forEachIndexed { idx, f ->
                        val y = yOf(BiquadResponseMath.computeTotalResponseDb(f, preGainDb, oppositeBands, sampleRateHz))
                        val x = xOf(f)
                        if (idx == 0) oppPath.moveTo(x, y) else oppPath.lineTo(x, y)
                    }
                    drawPath(
                        oppPath,
                        DspColors.TextTertiary,
                        style = Stroke(1.2.dp.toPx(), pathEffect = PathEffect.dashPathEffect(floatArrayOf(6f, 6f)))
                    )
                }

                val zeroY = yOf(0f)
                val fillPath = Path().apply { moveTo(xOf(logFreqs.first()), zeroY) }
                val linePath = Path()
                logFreqs.forEachIndexed { idx, f ->
                    val x = xOf(f)
                    val y = yOf(BiquadResponseMath.computeTotalResponseDb(f, preGainDb, bands, sampleRateHz))
                    fillPath.lineTo(x, y)
                    if (idx == 0) linePath.moveTo(x, y) else linePath.lineTo(x, y)
                }
                fillPath.lineTo(xOf(logFreqs.last()), zeroY)
                fillPath.close()

                drawPath(fillPath, DspColors.Cyan.copy(alpha = 0.07f))
                drawPath(linePath, DspColors.Cyan, style = Stroke(1.6.dp.toPx()))
            }

            bands.forEachIndexed { idx, band ->
                val nx = xOf(band.freqHz)
                val ny = yOf(preGainDb + band.gainDb)
                val selected = idx == selectedBandIndex
                if (selected) {
                    drawCircle(DspColors.Cyan.copy(alpha = 0.20f), radius = 9.5.dp.toPx(), center = Offset(nx, ny))
                    drawCircle(DspColors.Cyan, radius = 9.5.dp.toPx(), center = Offset(nx, ny), style = Stroke(1.2.dp.toPx()))
                }
                drawCircle(
                    color = if (selected) DspColors.TextPrimary else DspColors.Cyan,
                    radius = if (selected) 4.5.dp.toPx() else 3.5.dp.toPx(),
                    center = Offset(nx, ny)
                )
            }
        }

        bands.getOrNull(selectedBandIndex)?.let { b ->
            Row(
                modifier = Modifier.align(Alignment.TopStart).padding(start = 32.dp, top = 4.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                Text("B${selectedBandIndex + 1}", color = DspColors.Cyan, fontSize = 11.sp, fontFamily = FontFamily.Monospace)
                Text(BiquadResponseMath.formatFreq(b.freqHz), color = DspColors.TextSecondary, fontSize = 11.sp, fontFamily = FontFamily.Monospace)
                Text(BiquadResponseMath.formatDb(b.gainDb), color = DspColors.TextSecondary, fontSize = 11.sp, fontFamily = FontFamily.Monospace)
                Text("Q ${String.format(Locale.US, "%.2f", b.q)}", color = DspColors.TextSecondary, fontSize = 11.sp, fontFamily = FontFamily.Monospace)
            }
        }
        if (oppositeBands != null) {
            Text(
                "${chMode.label} / ${if (chMode == ChannelMode.L) "R 破線" else "L 破線"}",
                color = DspColors.TextTertiary,
                fontSize = 11.sp,
                fontFamily = FontFamily.Monospace,
                modifier = Modifier.align(Alignment.TopEnd).padding(end = 10.dp, top = 4.dp)
            )
        }

        Row(
            modifier = Modifier.fillMaxWidth().align(Alignment.BottomCenter).padding(start = 28.dp, end = 12.dp, bottom = 3.dp),
            horizontalArrangement = Arrangement.SpaceBetween
        ) {
            listOf("20", "100", "500", "1k", "5k", "20k").forEach {
                Text(it, color = DspColors.TextTertiary, fontSize = 10.sp, fontFamily = FontFamily.Monospace)
            }
        }
    }
}
