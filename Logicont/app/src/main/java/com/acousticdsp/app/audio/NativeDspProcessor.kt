package com.acousticdsp.app.audio

import java.util.concurrent.Executors
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.ln
import kotlin.math.log10
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.roundToInt
import kotlin.math.sin
import kotlin.math.sqrt
import kotlin.math.tan
import kotlin.math.tanh

class NativeDspProcessor(sampleRateHz: Int) {

    private val sr: Int = max(8000, sampleRateHz)
    private val kernelExecutor = Executors.newSingleThreadExecutor()

    @Volatile
    private var disposed = false
    private var lastSubmittedVersion = -1L
    private var snapshot = DspSnapshot()

    private var currentEqTapCount = 4097
    private var firStereo = designLinearFirKernel(0.0, emptyList(), sr, 4097).let { LinearPhaseFirStereo64(it, it) }
    private val minL = MinimumPhaseChannel64(sr)
    private val minR = MinimumPhaseChannel64(sr)

    private class PendingFirPair(val tapCount: Int, val kL: FirKernel64, val kR: FirKernel64)

    @Volatile
    private var pendingFir: PendingFirPair? = null

    private val fxRuntimes = LinkedHashMap<String, FxNode64>()
    // Publish complete chains to the analyzer. Never mutate a published list.
    @Volatile private var activeOrder: List<FxNode64> = emptyList()

    fun collectGrSnapshot(): Map<String, Double> {
        val nodes = activeOrder
        if (nodes.isEmpty()) return emptyMap()
        val out = HashMap<String, Double>(4)
        for (i in 0 until nodes.size) {
            val n = nodes[i]
            val gr = n.currentGrDb()
            if (abs(gr) > 0.05) out[n.id] = gr
        }
        return out
    }

    fun collectTubeTelemetrySnapshot(): Map<String, DoubleArray> {
        val nodes = activeOrder
        if (nodes.isEmpty()) return emptyMap()
        val out = HashMap<String, DoubleArray>(2)
        for (i in 0 until nodes.size) {
            val n = nodes[i]
            val t = n.currentTubeTelemetry()
            if (t != null) out[n.id] = t
        }
        return out
    }

    private var wetMix = 1.0
    private val mixCoeff = exp(-1.0 / (0.015 * sr))
    private var dryL = FloatArray(4096)
    private var dryR = FloatArray(4096)
    private var fxScratchL = DoubleArray(4096)
    private var fxScratchR = DoubleArray(4096)
    private var lastEqSig = ""

    fun syncSnapshotIfNeeded(target: DspSnapshot, version: Long) {
        if (version == lastSubmittedVersion) return
        lastSubmittedVersion = version
        snapshot = target
        minL.update(target.preGainDbL, target.bandsL)
        minR.update(target.preGainDbR, target.bandsR)

        val eqSig = buildString {
            append(target.eqTapCount).append('|').append(target.preGainDbL).append('|').append(target.preGainDbR).append('|')
            target.bandsL.forEach { append(it.type).append(it.enabled).append(it.freqHz).append(it.gainDb).append(it.q).append(',') }
            append('|')
            target.bandsR.forEach { append(it.type).append(it.enabled).append(it.freqHz).append(it.gainDb).append(it.q).append(',') }
        }
        if (target.eqPhaseMode == EqPhaseMode.LINEAR && eqSig != lastEqSig) {
            lastEqSig = eqSig
            val preL = target.preGainDbL; val preR = target.preGainDbR; val bL = target.bandsL; val bR = target.bandsR; val taps = target.eqTapCount
            kernelExecutor.execute {
                if (disposed) return@execute
                val kL = designLinearFirKernel(preL, bL, sr, taps)
                val kR = if (preL == preR && (bR === bL || bR == bL)) kL else designLinearFirKernel(preR, bR, sr, taps)
                pendingFir = PendingFirPair(taps, kL, kR)
            }
        }
        syncFxChain(target.modules)
    }

    private fun syncFxChain(modules: List<FxModuleConfig>) {
        val liveIds = HashSet<String>(modules.size)
        val nextActive = ArrayList<FxNode64>(modules.size)
        var sectionEnabled = true
        for (mod in modules) {
            if (mod.type == "Section") {
                sectionEnabled = mod.enabled
                continue
            }
            liveIds.add(mod.id)
            var node = fxRuntimes[mod.id]
            if (node != null && node.type != mod.type) {
                fxRuntimes.remove(mod.id)
                node = null
            }
            if (node == null) {
                node = createFxNode(mod.id, mod.type, sr)
                fxRuntimes[mod.id] = node
            }
            val effective = mod.enabled && sectionEnabled
            node.updateParams(mod.params)
            node.updateStringParams(mod.stringParams)
            if (effective) nextActive.add(node)
        }
        fxRuntimes.keys.retainAll(liveIds)
        activeOrder = nextActive
    }

    fun processStereo(bufL: FloatArray, bufR: FloatArray, frames: Int) {
        if (frames <= 0) return
        pendingFir?.let { pair ->
            pendingFir = null
            if (pair.tapCount != currentEqTapCount) {
                currentEqTapCount = pair.tapCount
                firStereo = LinearPhaseFirStereo64(pair.kL, pair.kR)
            } else {
                firStereo.setKernels(pair.kL, pair.kR)
            }
        }

        if (dryL.size < frames) {
            dryL = FloatArray(frames)
            dryR = FloatArray(frames)
        }
        System.arraycopy(bufL, 0, dryL, 0, frames)
        System.arraycopy(bufR, 0, dryR, 0, frames)

        val snap = snapshot
        val anyOn = snap.eqEnabled || snap.fxEnabled
        val targetWet = if (anyOn) 1.0 else 0.0
        if (!anyOn && wetMix < 1e-4) {
            wetMix = 0.0
            return
        }

        if (snap.eqEnabled) {
            firStereo.process(bufL, bufR, frames)
        }

        val nodes = activeOrder
        if (snap.fxEnabled && nodes.isNotEmpty()) {
            if (fxScratchL.size < frames) {
                fxScratchL = DoubleArray(frames)
                fxScratchR = DoubleArray(frames)
            }
            for (i in 0 until frames) {
                fxScratchL[i] = bufL[i].toDouble()
                fxScratchR[i] = bufR[i].toDouble()
            }
            for (i in 0 until nodes.size) {
                nodes[i].process(fxScratchL, fxScratchR, frames)
            }
            for (i in 0 until frames) {
                bufL[i] = fxScratchL[i].toFloat()
                bufR[i] = fxScratchR[i].toFloat()
            }
        }

        val mc = mixCoeff
        val invMc = 1.0 - mc
        for (i in 0 until frames) {
            wetMix = mc * wetMix + invMc * targetWet
            val dm = 1.0 - wetMix
            var yL = dryL[i].toDouble() * dm + bufL[i].toDouble() * wetMix
            var yR = dryR[i].toDouble() * dm + bufR[i].toDouble() * wetMix
            if (!yL.isFinite()) yL = 0.0
            if (!yR.isFinite()) yR = 0.0
            bufL[i] = yL.coerceIn(-1.0, 1.0).toFloat()
            bufR[i] = yR.coerceIn(-1.0, 1.0).toFloat()
        }
    }

    fun release() {
        disposed = true
        kernelExecutor.shutdownNow()
    }
}

// ============================================================================
// 64-bit Dual-Mode EQ (Minimum-Phase IIR + Linear-Phase Overlap-Save FIR)
// ============================================================================

private class BqSec64 {
    var b0 = 1.0; var b1 = 0.0; var b2 = 0.0; var a1 = 0.0; var a2 = 0.0; var z1 = 0.0; var z2 = 0.0
}

private data class BqCoeff64(val b0: Double, val b1: Double, val b2: Double, val a0: Double, val a1: Double, val a2: Double)

private fun computeEqCoeffs(band: EqBandConfig, sr: Int): BqCoeff64? {
    if (!band.enabled) return null
    if (band.type.usesGain() && abs(band.gainDb) < 0.001) return null
    val fc = band.freqHz.coerceIn(10.0, sr * 0.495)
    val q = band.q.coerceIn(0.05, 40.0)
    val w0 = (2.0 * PI * fc) / sr
    val sw = sin(w0); val cw = cos(w0); val al = sw / (2.0 * q)
    return when (band.type) {
        EqFilterType.PK -> {
            val a = 10.0.pow(band.gainDb.coerceIn(-24.0, 24.0) / 40.0)
            BqCoeff64(1.0 + al * a, -2.0 * cw, 1.0 - al * a, 1.0 + al / a, -2.0 * cw, 1.0 - al / a)
        }
        EqFilterType.LS -> {
            val a = 10.0.pow(band.gainDb.coerceIn(-24.0, 24.0) / 40.0); val ts = 2.0 * sqrt(a) * al
            BqCoeff64(a * ((a + 1) - (a - 1) * cw + ts), 2 * a * ((a - 1) - (a + 1) * cw), a * ((a + 1) - (a - 1) * cw - ts), (a + 1) + (a - 1) * cw + ts, -2 * ((a - 1) + (a + 1) * cw), (a + 1) + (a - 1) * cw - ts)
        }
        EqFilterType.HS -> {
            val a = 10.0.pow(band.gainDb.coerceIn(-24.0, 24.0) / 40.0); val ts = 2.0 * sqrt(a) * al
            BqCoeff64(a * ((a + 1) + (a - 1) * cw + ts), -2 * a * ((a - 1) + (a + 1) * cw), a * ((a + 1) + (a - 1) * cw - ts), (a + 1) - (a - 1) * cw + ts, 2 * ((a - 1) - (a + 1) * cw), (a + 1) - (a - 1) * cw - ts)
        }
        EqFilterType.LP -> BqCoeff64((1 - cw) * 0.5, 1 - cw, (1 - cw) * 0.5, 1 + al, -2 * cw, 1 - al)
        EqFilterType.HP -> BqCoeff64((1 + cw) * 0.5, -(1 + cw), (1 + cw) * 0.5, 1 + al, -2 * cw, 1 - al)
        EqFilterType.BP -> BqCoeff64(al, 0.0, -al, 1 + al, -2 * cw, 1 - al)
        EqFilterType.NO -> BqCoeff64(1.0, -2 * cw, 1.0, 1 + al, -2 * cw, 1 - al)
        EqFilterType.AP -> BqCoeff64(1 - al, -2 * cw, 1 + al, 1 + al, -2 * cw, 1 - al)
    }
}

private class MinimumPhaseChannel64(private val sr: Int) {
    private var preLin = 1.0
    private var secs: Array<BqSec64> = emptyArray()
    fun update(preGainDb: Double, bands: List<EqBandConfig>) {
        preLin = 10.0.pow(preGainDb.coerceIn(-24.0, 12.0) / 20.0)
        val prev = secs
        val list = ArrayList<BqSec64>(bands.size)
        var idx = 0
        for (b in bands) {
            val c = computeEqCoeffs(b, sr) ?: continue
            val invA0 = 1.0 / c.a0
            list.add(BqSec64().apply {
                b0 = c.b0 * invA0; b1 = c.b1 * invA0; b2 = c.b2 * invA0
                a1 = c.a1 * invA0; a2 = c.a2 * invA0
                if (idx < prev.size) { z1 = prev[idx].z1; z2 = prev[idx].z2 }
            })
            idx++
        }
        secs = list.toTypedArray()
    }
    fun process(buf: FloatArray, frames: Int) {
        val sArr = secs; val pre = preLin; val n = sArr.size
        for (i in 0 until frames) {
            var x = buf[i].toDouble() * pre
            for (s in 0 until n) {
                val st = sArr[s]; val y = st.b0 * x + st.z1
                st.z1 = st.b1 * x - st.a1 * y + st.z2; st.z2 = st.b2 * x - st.a2 * y; x = y
            }
            buf[i] = x.toFloat()
        }
    }
}

private class FftPlan32(val n: Int) {
    val bitRev = IntArray(n); val cosT = FloatArray(n shr 1); val sinT = FloatArray(n shr 1)
    init {
        var bits = 0; while ((1 shl bits) < n) bits++
        for (i in 0 until n) {
            var x = i; var r = 0
            for (b in 0 until bits) { r = (r shl 1) or (x and 1); x = x shr 1 }
            bitRev[i] = r
        }
        for (k in 0 until (n shr 1)) {
            val a = (-2.0 * PI * k) / n
            cosT[k] = cos(a).toFloat()
            sinT[k] = sin(a).toFloat()
        }
    }
    fun fft(re: FloatArray, im: FloatArray) {
        for (i in 0 until n) {
            val j = bitRev[i]
            if (i < j) {
                val tr = re[i]; re[i] = re[j]; re[j] = tr
                val ti = im[i]; im[i] = im[j]; im[j] = ti
            }
        }
        var len = 2
        while (len <= n) {
            val half = len shr 1; val step = n / len; var i = 0
            while (i < n) {
                var j = 0; var tw = 0
                while (j < half) {
                    val u = i + j; val v = u + half
                    val wr = cosT[tw]; val wi = sinT[tw]
                    val tr = re[v] * wr - im[v] * wi
                    val ti = re[v] * wi + im[v] * wr
                    re[v] = re[u] - tr; im[v] = im[u] - ti
                    re[u] += tr; im[u] += ti
                    j++; tw += step
                }
                i += len
            }
            len = len shl 1
        }
    }
    fun ifft(re: FloatArray, im: FloatArray) {
        for (i in 0 until n) im[i] = -im[i]
        fft(re, im)
        val inv = 1.0f / n.toFloat()
        for (i in 0 until n) { re[i] *= inv; im[i] = -im[i] * inv }
    }
}

object IrBufferStore {
    class StereoIrData(val version: Long, val sampleRateHz: Int, val left: FloatArray, val right: FloatArray)
    private val map = java.util.concurrent.ConcurrentHashMap<String, StereoIrData>()
    private val seq = java.util.concurrent.atomic.AtomicLong(1L)
    const val MAX_SAMPLES = 48000 * 3

    fun put(moduleId: String, sampleRateHz: Int, left: FloatArray, right: FloatArray) {
        val len = minOf(left.size, right.size, MAX_SAMPLES)
        if (len <= 0) { map.remove(moduleId); return }
        val lCopy = left.copyOf(len)
        val rCopy = right.copyOf(len)
        map[moduleId] = StereoIrData(seq.incrementAndGet(), sampleRateHz.coerceAtLeast(8000), lCopy, rCopy)
    }

    fun get(moduleId: String): StereoIrData? = map[moduleId]
    fun clear(moduleId: String) { map.remove(moduleId) }
}

private class StereoDelay(capacity: Int) {
    private val l = DoubleArray(capacity + 1)
    private val r = DoubleArray(capacity + 1)
    private var wp = 0
    var left = 0.0
    var right = 0.0
    fun clear() { l.fill(0.0); r.fill(0.0); wp = 0 }
    fun push(x: Double, y: Double, delay: Int) {
        l[wp] = x; r[wp] = y
        val pos = (wp + l.size - delay) % l.size
        left = l[pos]; right = r[pos]
        wp = (wp + 1) % l.size
    }
}

private class PartitionedStereoConvolver(private val blockSize: Int, private val immediate: Boolean, private val sharedScale: Float? = null) {
    private val fftSize = blockSize * 2
    private val directL = FloatArray(blockSize)
    private val directR = FloatArray(blockSize)
    private val headL = FloatArray(blockSize)
    private val headR = FloatArray(blockSize)
    private val fftPlan by lazy { FftPlans.getPlan32(fftSize) }
    private var irVersion = -1L
    private var numParts = 0
    private var irReL: Array<FloatArray> = emptyArray()
    private var irImL: Array<FloatArray> = emptyArray()
    private var irReR: Array<FloatArray> = emptyArray()
    private var irImR: Array<FloatArray> = emptyArray()
    private var histReL: Array<FloatArray> = emptyArray()
    private var histImL: Array<FloatArray> = emptyArray()
    private var histReR: Array<FloatArray> = emptyArray()
    private var histImR: Array<FloatArray> = emptyArray()
    private var histPos = 0

    private val inBufL = FloatArray(blockSize)
    private val inBufR = FloatArray(blockSize)
    private val outBufL = FloatArray(blockSize)
    private val outBufR = FloatArray(blockSize)
    private val ovlL = FloatArray(blockSize)
    private val ovlR = FloatArray(blockSize)
    private var ioPos = 0

    private val tmpReL = FloatArray(fftSize)
    private val tmpImL = FloatArray(fftSize)
    private val tmpReR = FloatArray(fftSize)
    private val tmpImR = FloatArray(fftSize)
    private val accReL = FloatArray(fftSize)
    private val accImL = FloatArray(fftSize)
    private val accReR = FloatArray(fftSize)
    private val accImR = FloatArray(fftSize)

    private fun prepare(ir: IrBufferStore.StereoIrData) {
        val offset = if (immediate) blockSize else 0
        val len = max(0, ir.left.size - offset)
        val parts = ((len + blockSize - 1) / blockSize).coerceAtLeast(1)
        numParts = parts
        irReL = Array(parts) { FloatArray(fftSize) }
        irImL = Array(parts) { FloatArray(fftSize) }
        irReR = Array(parts) { FloatArray(fftSize) }
        irImR = Array(parts) { FloatArray(fftSize) }
        histReL = Array(parts) { FloatArray(fftSize) }
        histImL = Array(parts) { FloatArray(fftSize) }
        histReR = Array(parts) { FloatArray(fftSize) }
        histImR = Array(parts) { FloatArray(fftSize) }
        var energy = 0.0
        for (i in ir.left.indices) energy += ir.left[i] * ir.left[i] + ir.right[i] * ir.right[i]
        val scale = sharedScale ?: if (energy > 1e-6) (1.0 / sqrt(energy * 0.5)).coerceIn(0.05, 4.0).toFloat() else 1f
        if (immediate) {
            directL.fill(0f); directR.fill(0f)
            for (i in headL.indices) {
                headL[i] = (ir.left.getOrNull(i) ?: 0f) * scale
                headR[i] = (ir.right.getOrNull(i) ?: 0f) * scale
            }
        }
        for (p in 0 until parts) {
            val baseOff = offset + p * blockSize
            val copyLen = minOf(blockSize, ir.left.size - baseOff)
            for (i in 0 until copyLen) {
                irReL[p][i] = ir.left[baseOff + i] * scale
                irReR[p][i] = ir.right[baseOff + i] * scale
            }
            fftPlan.fft(irReL[p], irImL[p])
            fftPlan.fft(irReR[p], irImR[p])
        }
        histPos = 0
        ioPos = 0
        outBufL.fill(0f); outBufR.fill(0f)
        ovlL.fill(0f); ovlR.fill(0f)
        irVersion = ir.version
    }

    private fun processBlock() {
        val np = numParts
        if (np <= 0) return
        tmpReL.fill(0f); tmpImL.fill(0f)
        tmpReR.fill(0f); tmpImR.fill(0f)
        for (i in 0 until blockSize) {
            tmpReL[i] = inBufL[i]
            tmpReR[i] = inBufR[i]
        }
        fftPlan.fft(tmpReL, tmpImL)
        fftPlan.fft(tmpReR, tmpImR)
        System.arraycopy(tmpReL, 0, histReL[histPos], 0, fftSize)
        System.arraycopy(tmpImL, 0, histImL[histPos], 0, fftSize)
        System.arraycopy(tmpReR, 0, histReR[histPos], 0, fftSize)
        System.arraycopy(tmpImR, 0, histImR[histPos], 0, fftSize)

        accReL.fill(0f); accImL.fill(0f)
        accReR.fill(0f); accImR.fill(0f)
        for (p in 0 until np) {
            var hp = histPos - p
            if (hp < 0) hp += np
            val xrl = histReL[hp]; val xil = histImL[hp]
            val hrl = irReL[p]; val hil = irImL[p]
            val xrr = histReR[hp]; val xir = histImR[hp]
            val hrr = irReR[p]; val hir = irImR[p]
            for (k in 0 until fftSize) {
                accReL[k] += xrl[k] * hrl[k] - xil[k] * hil[k]
                accImL[k] += xrl[k] * hil[k] + xil[k] * hrl[k]
                accReR[k] += xrr[k] * hrr[k] - xir[k] * hir[k]
                accImR[k] += xrr[k] * hir[k] + xir[k] * hrr[k]
            }
        }
        fftPlan.ifft(accReL, accImL)
        fftPlan.ifft(accReR, accImR)
        for (i in 0 until blockSize) {
            outBufL[i] = accReL[i] + ovlL[i]
            outBufR[i] = accReR[i] + ovlR[i]
            ovlL[i] = accReL[i + blockSize]
            ovlR[i] = accReR[i + blockSize]
        }
        histPos++
        if (histPos >= np) histPos = 0
    }

    fun process(ir: IrBufferStore.StereoIrData, bufL: DoubleArray, bufR: DoubleArray, frames: Int, dryMix: Float, wetMix: Float) {
        if (ir.version != irVersion) prepare(ir)
        val dm = dryMix.toDouble(); val wm = wetMix.toDouble()
        for (i in 0 until frames) {
            val dL = bufL[i]; val dR = bufR[i]
            inBufL[ioPos] = dL.toFloat()
            inBufR[ioPos] = dR.toFloat()
            var wL = outBufL[ioPos].toDouble()
            var wR = outBufR[ioPos].toDouble()
            if (immediate) {
                directL[ioPos] = dL.toFloat(); directR[ioPos] = dR.toFloat()
                for (j in headL.indices) {
                    val pos = (ioPos - j) and (blockSize - 1)
                    wL += directL[pos] * headL[j]
                    wR += directR[pos] * headR[j]
                }
            }
            bufL[i] = dL * dm + wL * wm
            bufR[i] = dR * dm + wR * wm
            ioPos++
            if (ioPos >= blockSize) {
                processBlock()
                ioPos = 0
            }
        }
    }
}

private object FftPlans {
    private val plans32 = HashMap<Int, FftPlan32>()
    private val wins = HashMap<Int, FloatArray>()
    @Synchronized fun getPlan32(n: Int) = plans32.getOrPut(n) { FftPlan32(n) }
    @Synchronized fun getKaiserWin(taps: Int) = wins.getOrPut(taps) {
        val w = FloatArray(taps); val d = (taps - 1).toDouble(); val i0 = bessel(6.0)
        for (n in 0 until taps) { val r = (2.0 * n) / d - 1.0; w[n] = (bessel(6.0 * sqrt(max(0.0, 1.0 - r * r))) / i0).toFloat() }
        val m = (taps - 1) shr 1; w[m] = 1.0f
        for (n in 0 until m) { val s = 0.5f * (w[n] + w[taps - 1 - n]); w[n] = s; w[taps - 1 - n] = s }
        w
    }
    private fun bessel(x: Double): Double {
        var s = 1.0; var t = 1.0; val h = 0.5 * x
        for (k in 1..28) { t *= (h / k) * (h / k); s += t; if (t < 1e-16 * s) break }
        return s
    }
}

private class FirKernel64(val fftSize: Int, val blockSize: Int, val specRe: FloatArray, val specIm: FloatArray)

private fun designLinearFirKernel(preGainDb: Double, bands: List<EqBandConfig>, sr: Int, tapCount: Int): FirKernel64 {
    val fftSize: Int; val taps: Int; val halfTaps: Int; val blockSize: Int
    when (tapCount) {
        2049 -> { fftSize = 4096; taps = 2049; halfTaps = 1024; blockSize = 1024 }
        8193 -> { fftSize = 16384; taps = 8193; halfTaps = 4096; blockSize = 2048 }
        16385 -> { fftSize = 32768; taps = 16385; halfTaps = 8192; blockSize = 4096 }
        else -> { fftSize = 8192; taps = 4097; halfTaps = 2048; blockSize = 1024 }
    }
    val plan = FftPlans.getPlan32(fftSize); val win = FftPlans.getKaiserWin(taps)
    val preLin = 10.0.pow(preGainDb.coerceIn(-24.0, 12.0) / 20.0)
    val coeffs = bands.mapNotNull { computeEqCoeffs(it, sr) }
    val halfFft = fftSize shr 1
    val targetMag = FloatArray(halfFft + 1)
    for (k in 0..halfFft) {
        var mag = preLin
        if (coeffs.isNotEmpty()) {
            // Evaluate z * H(z) on the unit circle without subtracting nearly equal powers.
            val w = 2.0 * PI * k / fftSize
            val cw = cos(w)
            val sw = sin(w)
            var mSq = 1.0
            for (c in coeffs) {
                val br = (c.b0 + c.b2) * cw + c.b1
                val bi = (c.b0 - c.b2) * sw
                val ar = (c.a0 + c.a2) * cw + c.a1
                val ai = (c.a0 - c.a2) * sw
                val den = ar * ar + ai * ai
                if (den > 0.0) mSq *= (br * br + bi * bi) / den
            }
            mag *= sqrt(mSq)
        }
        targetMag[k] = mag.toFloat()
    }
    val driveMag = targetMag.copyOf()
    val zpRe = FloatArray(fftSize); val zpIm = FloatArray(fftSize)
    val ir = FloatArray(taps); val mask = fftSize - 1
    val fRe = FloatArray(fftSize); val fIm = FloatArray(fftSize)
    val refineIters = if (coeffs.isEmpty()) 0 else 6
    for (iter in 0..refineIters) {
        for (k in 0..halfFft) {
            val fm = driveMag[k]
            zpRe[k] = fm
            zpIm[k] = 0.0f
            if (k > 0 && k < halfFft) {
                zpRe[fftSize - k] = fm
                zpIm[fftSize - k] = 0.0f
            }
        }
        plan.ifft(zpRe, zpIm)
        for (n in 0 until taps) ir[n] = zpRe[(n - halfTaps + fftSize) and mask] * win[n]
        for (n in 0..halfTaps) { val s = 0.5f * (ir[n] + ir[taps - 1 - n]); ir[n] = s; ir[taps - 1 - n] = s }
        fRe.fill(0.0f); fIm.fill(0.0f)
        System.arraycopy(ir, 0, fRe, 0, taps); plan.fft(fRe, fIm)
        if (iter < refineIters) {
            for (k in 0..halfFft) {
                val re = fRe[k]; val im = fIm[k]
                val actual = sqrt(re * re + im * im)
                val ratio = (targetMag[k] / max(actual, 1e-6f)).coerceIn(0.25f, 4.0f)
                driveMag[k] = driveMag[k] * ratio.toDouble().pow(0.85).toFloat()
            }
        }
    }
    return FirKernel64(fftSize, blockSize, fRe, fIm)
}

/**
 * 32-bit Float real-time linear-phase stereo FIR convolver.
 * Packs real L (real) and R (imag) into a SINGLE complex FFT/IFFT using
 * Hermitian symmetry — cutting both CPU math and memory footprint vs 64-bit.
 */
private class LinearPhaseFirStereo64(initialL: FirKernel64, initialR: FirKernel64) {
    private val fftSize = initialL.fftSize; private val blockSize = initialL.blockSize; private val keep = fftSize - blockSize
    private val plan = FftPlans.getPlan32(fftSize)
    private val inHistL = FloatArray(fftSize); private val inHistR = FloatArray(fftSize)
    private val inStgL = FloatArray(blockSize); private val inStgR = FloatArray(blockSize)
    private val outBlkL = FloatArray(blockSize); private val outBlkR = FloatArray(blockSize)
    private val wRe = FloatArray(fftSize); private val wIm = FloatArray(fftSize)
    private val cRe = FloatArray(fftSize); private val cIm = FloatArray(fftSize)
    private val pRe = FloatArray(fftSize); private val pIm = FloatArray(fftSize)
    private var currL = initialL; private var currR = initialR
    private var renderedL = initialL; private var renderedR = initialR
    private var pos = 0

    fun setKernels(kL: FirKernel64, kR: FirKernel64) {
        currL = kL; currR = kR
    }

    private fun convolvePacked(
        hLR: FloatArray, hLI: FloatArray,
        hRR: FloatArray, hRI: FloatArray,
        outRe: FloatArray, outIm: FloatArray
    ) {
        val n = fftSize
        for (k in 0 until n) {
            val m = if (k == 0) 0 else n - k
            val zr = wRe[k]; val zi = wIm[k]
            val mr = wRe[m]; val mi = wIm[m]
            // Unpack L and R spectra from Z = FFT(L + iR)
            val lRe = 0.5f * (zr + mr); val lIm = 0.5f * (zi - mi)
            val rRe = 0.5f * (zi + mi); val rIm = 0.5f * (mr - zr)
            // Multiply by L and R FIR kernels
            val ylRe = lRe * hLR[k] - lIm * hLI[k]
            val ylIm = lRe * hLI[k] + lIm * hLR[k]
            val yrRe = rRe * hRR[k] - rIm * hRI[k]
            val yrIm = rRe * hRI[k] + rIm * hRR[k]
            // Pack Y = Y_L + i * Y_R
            outRe[k] = ylRe - yrIm
            outIm[k] = ylIm + yrRe
        }
        plan.ifft(outRe, outIm)
    }

    private fun runBlock() {
        System.arraycopy(inHistL, blockSize, inHistL, 0, keep); System.arraycopy(inStgL, 0, inHistL, keep, blockSize)
        System.arraycopy(inHistR, blockSize, inHistR, 0, keep); System.arraycopy(inStgR, 0, inHistR, keep, blockSize)
        System.arraycopy(inHistL, 0, wRe, 0, fftSize)
        System.arraycopy(inHistR, 0, wIm, 0, fftSize)
        plan.fft(wRe, wIm)

        val curL = currL; val curR = currR
        convolvePacked(curL.specRe, curL.specIm, curR.specRe, curR.specIm, cRe, cIm)

        val prevL = renderedL; val prevR = renderedR
        if (curL !== prevL || curR !== prevR) {
            convolvePacked(prevL.specRe, prevL.specIm, prevR.specRe, prevR.specIm, pRe, pIm)
            val den = (blockSize - 1).toDouble()
            for (i in 0 until blockSize) {
                val a = (0.5 * (1.0 - cos((PI * i) / den))).toFloat()
                val b = 1.0f - a
                val idx = keep + i
                outBlkL[i] = pRe[idx] * b + cRe[idx] * a
                outBlkR[i] = pIm[idx] * b + cIm[idx] * a
            }
            renderedL = curL; renderedR = curR
        } else {
            System.arraycopy(cRe, keep, outBlkL, 0, blockSize)
            System.arraycopy(cIm, keep, outBlkR, 0, blockSize)
        }
    }

    fun process(bufL: FloatArray, bufR: FloatArray, frames: Int) {
        for (i in 0 until frames) {
            val yL = outBlkL[pos]; val yR = outBlkR[pos]
            inStgL[pos] = bufL[i]; inStgR[pos] = bufR[i]
            bufL[i] = yL; bufR[i] = yR
            if (++pos >= blockSize) { runBlock(); pos = 0 }
        }
    }
}

// ============================================================================
// FX Helpers & Nodes (全エフェクト対応)
// ============================================================================

private interface FxNode64 {
    val id: String; val type: String
    fun updateParams(params: Map<String, Double>)
    fun updateStringParams(params: Map<String, String>) {}
    fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int)
    fun currentGrDb(): Double = 0.0
    fun currentTubeTelemetry(): DoubleArray? = null
}

private class StereoBiquad {
    var b0 = 1.0; var b1 = 0.0; var b2 = 0.0; var a1 = 0.0; var a2 = 0.0
    var x1L = 0.0; var x2L = 0.0; var y1L = 0.0; var y2L = 0.0
    var x1R = 0.0; var x2R = 0.0; var y1R = 0.0; var y2R = 0.0
    fun unity() { b0 = 1.0; b1 = 0.0; b2 = 0.0; a1 = 0.0; a2 = 0.0 }
    fun lp(fc: Double, q: Double, sr: Int) { val f = fc.coerceIn(15.0, sr * 0.46); val w = 2 * PI * f / sr; val cw = cos(w); val al = sin(w) / (2 * max(0.1, q)); val a0 = 1 + al; val o = 1 - cw; b0 = 0.5 * o / a0; b1 = o / a0; b2 = b0; a1 = -2 * cw / a0; a2 = (1 - al) / a0 }
    fun hp(fc: Double, q: Double, sr: Int) { val f = fc.coerceIn(1.0, sr * 0.45); val w = 2 * PI * f / sr; val cw = cos(w); val al = sin(w) / (2 * max(0.1, q)); val a0 = 1 + al; val o = 1 + cw; b0 = 0.5 * o / a0; b1 = -o / a0; b2 = b0; a1 = -2 * cw / a0; a2 = (1 - al) / a0 }
    fun bp(fc: Double, q: Double, sr: Int) { val f = fc.coerceIn(15.0, sr * 0.46); val w = 2 * PI * f / sr; val cw = cos(w); val al = sin(w) / (2 * max(0.2, q)); val a0 = 1 + al; b0 = al / a0; b1 = 0.0; b2 = -al / a0; a1 = -2 * cw / a0; a2 = (1 - al) / a0 }
    fun notch(fc: Double, q: Double, sr: Int) { val f = fc.coerceIn(15.0, sr * 0.47); val w = 2 * PI * f / sr; val cw = cos(w); val al = sin(w) / (2 * max(0.5, q)); val a0 = 1 + al; b0 = 1 / a0; b1 = -2 * cw / a0; b2 = b0; a1 = b1; a2 = (1 - al) / a0 }
    fun ap2(fc: Double, q: Double, sr: Int) { val f = fc.coerceIn(15.0, sr * 0.46); val w = 2 * PI * f / sr; val cw = cos(w); val al = sin(w) / (2 * max(0.1, q)); val a0 = 1 + al; b0 = (1 - al) / a0; b1 = -2 * cw / a0; b2 = 1.0; a1 = b1; a2 = b0 }
    fun pk(fc: Double, q: Double, gDb: Double, sr: Int) { if (abs(gDb) < 1e-4) { unity(); return }; val f = fc.coerceIn(15.0, sr * 0.46); val w = 2 * PI * f / sr; val cw = cos(w); val al = sin(w) / (2 * max(0.1, q)); val a = 10.0.pow(gDb / 40); val a0 = 1 + al / a; b0 = (1 + al * a) / a0; b1 = -2 * cw / a0; b2 = (1 - al * a) / a0; a1 = b1; a2 = (1 - al / a) / a0 }
    fun ls(fc: Double, q: Double, gDb: Double, sr: Int) { if (abs(gDb) < 1e-4) { unity(); return }; val f = fc.coerceIn(15.0, sr * 0.46); val w = 2 * PI * f / sr; val cw = cos(w); val al = sin(w) / (2 * max(0.1, q)); val a = 10.0.pow(gDb / 40); val ts = 2 * sqrt(a) * al; val a0 = (a + 1) + (a - 1) * cw + ts; b0 = a * ((a + 1) - (a - 1) * cw + ts) / a0; b1 = 2 * a * ((a - 1) - (a + 1) * cw) / a0; b2 = a * ((a + 1) - (a - 1) * cw - ts) / a0; a1 = -2 * ((a - 1) + (a + 1) * cw) / a0; a2 = ((a + 1) + (a - 1) * cw - ts) / a0 }
    fun hs(fc: Double, q: Double, gDb: Double, sr: Int) { if (abs(gDb) < 1e-4) { unity(); return }; val f = fc.coerceIn(15.0, sr * 0.46); val w = 2 * PI * f / sr; val cw = cos(w); val al = sin(w) / (2 * max(0.1, q)); val a = 10.0.pow(gDb / 40); val ts = 2 * sqrt(a) * al; val a0 = (a + 1) - (a - 1) * cw + ts; b0 = a * ((a + 1) + (a - 1) * cw + ts) / a0; b1 = -2 * a * ((a - 1) + (a + 1) * cw) / a0; b2 = a * ((a + 1) + (a - 1) * cw - ts) / a0; a1 = 2 * ((a - 1) - (a + 1) * cw) / a0; a2 = ((a + 1) - (a - 1) * cw - ts) / a0 }
    fun stepL(x: Double): Double { val y = b0 * x + b1 * x1L + b2 * x2L - a1 * y1L - a2 * y2L; x2L = x1L; x1L = x; y2L = y1L; y1L = y; return y }
    fun stepR(x: Double): Double { val y = b0 * x + b1 * x1R + b2 * x2R - a1 * y1R - a2 * y2R; x2R = x1R; x1R = x; y2R = y1R; y1R = y; return y }
}

private fun nextPow2(n: Int): Int { var p = 1; while (p < n) p = p shl 1; return p }
private fun readCubic(buf: DoubleArray, mask: Int, wPos: Int, delay: Double): Double {
    val d = max(0.0, delay); val di = d.toInt(); val fr = d - di
    if (fr < 1e-6) return buf[(wPos - di) and mask]
    val xm1 = buf[(wPos - di + 1) and mask]; val x0 = buf[(wPos - di) and mask]
    val x1 = buf[(wPos - di - 1) and mask]; val x2 = buf[(wPos - di - 2) and mask]
    val c1 = 0.5 * (x1 - xm1); val c2 = xm1 - 2.5 * x0 + 2 * x1 - 0.5 * x2; val c3 = 0.5 * (x2 - xm1) + 1.5 * (x0 - x1)
    return ((c3 * fr + c2) * fr + c1) * fr + x0
}
private fun readCubic(buf: FloatArray, mask: Int, wPos: Int, delay: Double): Double {
    val d = max(0.0, delay); val di = d.toInt(); val fr = d - di
    if (fr < 1e-6) return buf[(wPos - di) and mask].toDouble()
    val xm1 = buf[(wPos - di + 1) and mask].toDouble(); val x0 = buf[(wPos - di) and mask].toDouble()
    val x1 = buf[(wPos - di - 1) and mask].toDouble(); val x2 = buf[(wPos - di - 2) and mask].toDouble()
    val c1 = 0.5 * (x1 - xm1); val c2 = xm1 - 2.5 * x0 + 2 * x1 - 0.5 * x2; val c3 = 0.5 * (x2 - xm1) + 1.5 * (x0 - x1)
    return ((c3 * fr + c2) * fr + c1) * fr + x0
}
private fun cubicPeak(a:Double,b:Double,c:Double,d:Double,t:Double):Double =
    b + 0.5*t*(c-a+t*(2*a-5*b+4*c-d+t*(3*(b-c)+d-a)))

private fun compCurve(lvl: Double, thr: Double, ratio: Double, knee: Double): Double {
    if (ratio == 1.0 || ratio <= 0.0) return 0.0
    val sl = 1.0 - 1.0 / ratio; val ov = lvl - thr
    if (knee <= 0.1) return if (ov > 0) -ov * sl else 0.0
    val hk = knee * 0.5
    return when { ov <= -hk -> 0.0; ov >= hk -> -ov * sl; else -> -(sl * (ov + hk) * (ov + hk)) / (2 * knee) }
}
private class FastRng(seed: Int) {
    private var s = if (seed != 0) seed else 1
    fun n01(): Double { s = s xor (s shl 13); s = s xor (s ushr 17); s = s xor (s shl 5); return ((s ushr 1) / 2147483648.0) }
    fun bi(): Double = n01() * 2.0 - 1.0
}

private class PassthroughNode64(override val id: String, override val type: String) : FxNode64 {
    override fun updateParams(params: Map<String, Double>) {}
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {}
}

private fun resolveOfficialEffeTuneType(rawType: String): String = when (rawType) {
    "AMRadioSimulator" -> "AM/FM/Shortwave Radio"
    "AutoFilter" -> "Auto Filter"
    "AutoLeveler" -> "Auto Leveler"
    "AutoPan" -> "Auto Pan"
    "BassExtender" -> "Bass Extender"
    "BitCrusher" -> "Bit & Rate Reducer"
    "BrickwallLimiter" -> "Master Limiter"
    "CassetteArtifacts" -> "Cassette Artifacts"
    "Chorus" -> "Analog BBD Chorus"
    "Compressor" -> "Compressor"
    "CrossfeedFilter" -> "Crossfeed Matrix"
    "CrosstalkCancellation" -> "Crosstalk Cancellation"
    "DCOffset" -> "DC Offset"
    "DattorroPlateReverb" -> "Dattorro Plate Reverb"
    "Delay" -> "Precision Stereo Delay"
    "DigitalErrorEmulator" -> "Digital Error Emulator"
    "Exciter" -> "Harmonic Exciter"
    "Expander" -> "Expander"
    "FMRadioSimulator" -> "AM/FM/Shortwave Radio"
    "FifteenBandGEQ" -> "15Band GEQ"
    "FrequencyShifter" -> "Frequency Shifter"
    "Gate" -> "Noise Gate"
    "GroupDelayEQ" -> "Group Delay EQ"
    "HardClipping" -> "Hard Clipping"
    "HarmonicDistortion" -> "Harmonic Distortion"
    "HiPassFilter" -> "Subsonic HPF / LPF"
    "HumGenerator" -> "Hum Generator"
    "HumRemover" -> "Hum Remover"
    "IRReverb" -> "IR Reverb"
    "LoPassFilter" -> "Subsonic HPF / LPF"
    "LoudnessEqualizer" -> "Loudness Equalizer"
    "MSMatrix" -> "M/S Stereo Widener"
    "Matrix" -> "Matrix"
    "MultibandCompressor" -> "Multiband Comp"
    "MultibandSaturation" -> "Multiband Saturation"
    "NoiseBlender" -> "Noise Blender"
    "Oscillator" -> "Oscillator"
    "Phaser" -> "Phaser"
    "PitchShifter" -> "Pitch Shifter"
    "PitchShifterHQ" -> "Pitch Shifter"
    "PolarityInversion" -> "Polarity & Channel Utility"
    "RSReverb" -> "Studio Room Reverb"
    "SWRadioSimulator" -> "AM/FM/Shortwave Radio"
    "Saturation" -> "Tape Saturation"
    "SimpleJitter" -> "Simple Jitter"
    "StereoBalance" -> "Channel Trim & Balance"
    "StereoBlend" -> "Stereo Blend"
    "TapeArtifacts" -> "Tape Saturation"
    "TiltEQ" -> "Tilt Tone Control"
    "TimeAlignment" -> "Time Alignment"
    "TransientShaper" -> "Transient Shaper"
    "Tremolo" -> "Tremolo"
    "TubeSimulator" -> "Tube Simulator"
    "VinylArtifacts" -> "Vinyl Texture"
    "VinylSimulator" -> "Vinyl Texture"
    "Volume" -> "Channel Trim & Balance"
    else -> rawType
}

// === Official Frieve EffeTune: basics & delay nodes (exact parameter keys) ===
private class EtVolumeNode(override val id: String, override val type: String) : FxNode64 {
    @Volatile private var gain = 1.0
    override fun updateParams(params: Map<String, Double>) {
        val db = (params["volume"] ?: 0.0).coerceIn(-60.0, 24.0)
        gain = 10.0.pow(db / 20.0)
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        val g = gain
        for (i in 0 until frames) { bufL[i] *= g; bufR[i] *= g }
    }
}

private class EtStereoBalanceNode(override val id: String, override val type: String) : FxNode64 {
    @Volatile private var gL = 1.0
    @Volatile private var gR = 1.0
    override fun updateParams(params: Map<String, Double>) {
        val bal = (params["balance"] ?: 0.0).coerceIn(-1.0, 1.0)
        gL = if (bal > 0.0) 1.0 - bal else 1.0
        gR = if (bal < 0.0) 1.0 + bal else 1.0
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        val l = gL; val r = gR
        for (i in 0 until frames) { bufL[i] *= l; bufR[i] *= r }
    }
}

private class EtMuteNode(override val id: String, override val type: String) : FxNode64 {
    override fun updateParams(params: Map<String, Double>) {}
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        for (i in 0 until frames) { bufL[i] = 0.0; bufR[i] = 0.0 }
    }
}

private class EtPolarityInversionNode(override val id: String, override val type: String) : FxNode64 {
    override fun updateParams(params: Map<String, Double>) {}
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        for (i in 0 until frames) { bufL[i] = -bufL[i]; bufR[i] = -bufR[i] }
    }
}

private class EtDcOffsetNode(override val id: String, override val type: String) : FxNode64 {
    @Volatile private var off = 0.0
    override fun updateParams(params: Map<String, Double>) {
        off = (params["offset"] ?: 0.0).coerceIn(-1.0, 1.0)
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        val o = off
        for (i in 0 until frames) { bufL[i] += o; bufR[i] += o }
    }
}

private class EtTimeAlignmentNode(override val id: String, override val type: String, private val sr: Int) : FxNode64 {
    private val maxSamp = (sr * 0.52).toInt().coerceAtLeast(1024)
    private val ringL = FloatArray(maxSamp)
    private val ringR = FloatArray(maxSamp)
    private var wp = 0
    @Volatile private var delaySamp = 0.0
    override fun updateParams(params: Map<String, Double>) {
        val ms = (params["delay"] ?: 0.0).coerceIn(0.0, 500.0)
        delaySamp = (ms * 0.001 * sr).coerceIn(0.0, (maxSamp - 2).toDouble())
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        val d = delaySamp
        val i0 = d.toInt()
        val frac = (d - i0).toFloat()
        for (i in 0 until frames) {
            ringL[wp] = bufL[i].toFloat()
            ringR[wp] = bufR[i].toFloat()
            var r0 = wp - i0; if (r0 < 0) r0 += maxSamp
            var r1 = r0 - 1; if (r1 < 0) r1 += maxSamp
            bufL[i] = (ringL[r0] + (ringL[r1] - ringL[r0]) * frac).toDouble()
            bufR[i] = (ringR[r0] + (ringR[r1] - ringR[r0]) * frac).toDouble()
            wp++; if (wp >= maxSamp) wp = 0
        }
    }
}

private class EtDelayNode(override val id: String, override val type: String, private val sr: Int) : FxNode64 {
    private val maxPre = (sr * 0.12).toInt().coerceAtLeast(256)
    private val maxMain = (sr * 5.05).toInt().coerceAtLeast(4096)
    private val preL = FloatArray(maxPre)
    private val preR = FloatArray(maxPre)
    private val delL = FloatArray(maxMain)
    private val delR = FloatArray(maxMain)
    private var preWp = 0
    private var mainWp = 0
    private var lpL = 0f; private var lpR = 0f
    private var hpL = 0f; private var hpR = 0f
    @Volatile private var preSamp = 0
    @Volatile private var mainSamp = (sr * 0.15).toInt().coerceIn(1, maxMain - 2)
    @Volatile private var fb = 0.5f
    @Volatile private var ping = 0f
    @Volatile private var mix = 0.16f
    @Volatile private var lpCoeff = 0.5f
    @Volatile private var hpCoeff = 0.01f
    override fun updateParams(params: Map<String, Double>) {
        val preMs = (params["preDelay"] ?: 0.0).coerceIn(0.0, 100.0)
        val sizeMs = (params["delaySize"] ?: 150.0).coerceIn(1.0, 5000.0)
        val damping = (params["damping"] ?: 50.0).coerceIn(0.0, 100.0) / 100.0
        val highDamp = (params["highDamp"] ?: 5000.0).coerceIn(20.0, sr * 0.45)
        val lowDamp = (params["lowDamp"] ?: 100.0).coerceIn(20.0, sr * 0.45)
        mix = ((params["mix"] ?: 16.0).coerceIn(0.0, 100.0) / 100.0).toFloat()
        fb = ((params["feedback"] ?: 50.0).coerceIn(0.0, 99.0) / 100.0).toFloat()
        ping = ((params["pingPong"] ?: 0.0).coerceIn(0.0, 100.0) / 100.0).toFloat()
        preSamp = (preMs * 0.001 * sr).toInt().coerceIn(0, maxPre - 2)
        mainSamp = (sizeMs * 0.001 * sr).toInt().coerceIn(1, maxMain - 2)
        val effLp = (highDamp * (1.0 - damping * 0.45) + 400.0).coerceIn(20.0, sr * 0.45)
        lpCoeff = (1.0 - exp(-2.0 * PI * effLp / sr)).toFloat()
        hpCoeff = (1.0 - exp(-2.0 * PI * lowDamp / sr)).toFloat()
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        val pS = preSamp; val mS = mainSamp; val f = fb; val pg = ping; val m = mix; val dry = 1f - m
        val lpc = lpCoeff; val hpc = hpCoeff
        for (i in 0 until frames) {
            val inL = bufL[i].toFloat(); val inR = bufR[i].toFloat()
            preL[preWp] = inL; preR[preWp] = inR
            var pr = preWp - pS; if (pr < 0) pr += maxPre
            val xL = preL[pr]; val xR = preR[pr]
            preWp++; if (preWp >= maxPre) preWp = 0

            var mr = mainWp - mS; if (mr < 0) mr += maxMain
            val rL = delL[mr]; val rR = delR[mr]
            lpL += lpc * (rL - lpL); lpR += lpc * (rR - lpR)
            hpL += hpc * (lpL - hpL); hpR += hpc * (lpR - hpR)
            val wL = lpL - hpL; val wR = lpR - hpR

            delL[mainWp] = xL + f * (wL * (1f - pg) + wR * pg)
            delR[mainWp] = xR + f * (wR * (1f - pg) + wL * pg)
            mainWp++; if (mainWp >= maxMain) mainWp = 0

            bufL[i] = (inL * dry + wL * m).toDouble()
            bufR[i] = (inR * dry + wR * m).toDouble()
        }
    }
}

// === Official Frieve EffeTune: eq core filters & tone controls ===
private class EtBiquadStereo {
    var b0 = 1.0; var b1 = 0.0; var b2 = 0.0; var a1 = 0.0; var a2 = 0.0
    private var z1L = 0.0; private var z2L = 0.0
    private var z1R = 0.0; private var z2R = 0.0
    var active = true

    fun setNormalized(nb0: Double, nb1: Double, nb2: Double, na0: Double, na1: Double, na2: Double) {
        val inv = 1.0 / na0
        b0 = nb0 * inv; b1 = nb1 * inv; b2 = nb2 * inv; a1 = na1 * inv; a2 = na2 * inv
    }
    fun setLowPass(sr: Int, freq: Double, q: Double) {
        val f = freq.coerceIn(10.0, sr * 0.495)
        val w = 2.0 * PI * f / sr; val cs = cos(w); val sn = sin(w); val al = sn / (2.0 * q)
        setNormalized((1 - cs) * 0.5, 1 - cs, (1 - cs) * 0.5, 1 + al, -2 * cs, 1 - al)
        active = true
    }
    fun setHighPass(sr: Int, freq: Double, q: Double) {
        val f = freq.coerceIn(10.0, sr * 0.495)
        val w = 2.0 * PI * f / sr; val cs = cos(w); val sn = sin(w); val al = sn / (2.0 * q)
        setNormalized((1 + cs) * 0.5, -(1 + cs), (1 + cs) * 0.5, 1 + al, -2 * cs, 1 - al)
        active = true
    }
    fun setPeaking(sr: Int, freq: Double, q: Double, gainDb: Double) {
        if (kotlin.math.abs(gainDb) < 0.001) { active = false; return }
        val f = freq.coerceIn(10.0, sr * 0.495)
        val a = 10.0.pow(gainDb / 40.0)
        val w = 2.0 * PI * f / sr; val cs = cos(w); val sn = sin(w); val al = sn / (2.0 * q)
        setNormalized(1 + al * a, -2 * cs, 1 - al * a, 1 + al / a, -2 * cs, 1 - al / a)
        active = true
    }
    fun setLowShelf(sr: Int, freq: Double, q: Double, gainDb: Double) {
        if (kotlin.math.abs(gainDb) < 0.001) { active = false; return }
        val f = freq.coerceIn(10.0, sr * 0.495)
        val a = 10.0.pow(gainDb / 40.0); val sqA = kotlin.math.sqrt(a)
        val w = 2.0 * PI * f / sr; val cs = cos(w); val sn = sin(w); val al = sn / (2.0 * q)
        val t = 2.0 * sqA * al
        setNormalized(a * ((a + 1) - (a - 1) * cs + t), 2 * a * ((a - 1) - (a + 1) * cs), a * ((a + 1) - (a - 1) * cs - t),
            (a + 1) + (a - 1) * cs + t, -2 * ((a - 1) + (a + 1) * cs), (a + 1) + (a - 1) * cs - t)
        active = true
    }
    fun setHighShelf(sr: Int, freq: Double, q: Double, gainDb: Double) {
        if (kotlin.math.abs(gainDb) < 0.001) { active = false; return }
        val f = freq.coerceIn(10.0, sr * 0.495)
        val a = 10.0.pow(gainDb / 40.0); val sqA = kotlin.math.sqrt(a)
        val w = 2.0 * PI * f / sr; val cs = cos(w); val sn = sin(w); val al = sn / (2.0 * q)
        val t = 2.0 * sqA * al
        setNormalized(a * ((a + 1) + (a - 1) * cs + t), -2 * a * ((a - 1) + (a + 1) * cs), a * ((a + 1) + (a - 1) * cs - t),
            (a + 1) - (a - 1) * cs + t, 2 * ((a - 1) - (a + 1) * cs), (a + 1) - (a - 1) * cs - t)
        active = true
    }
    fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        if (!active) return
        val cb0 = b0; val cb1 = b1; val cb2 = b2; val ca1 = a1; val ca2 = a2
        var s1L = z1L; var s2L = z2L; var s1R = z1R; var s2R = z2R
        for (i in 0 until frames) {
            val xL = bufL[i]; val yL = cb0 * xL + s1L
            s1L = cb1 * xL - ca1 * yL + s2L; s2L = cb2 * xL - ca2 * yL
            bufL[i] = yL
            val xR = bufR[i]; val yR = cb0 * xR + s1R
            s1R = cb1 * xR - ca1 * yR + s2R; s2R = cb2 * xR - ca2 * yR
            bufR[i] = yR
        }
        z1L = s1L; z2L = s2L; z1R = s1R; z2R = s2R
    }
}

// Legacy slope buttons stored a positive index, defaults stored negative dB/oct.
private fun slopeMagnitude(v: Double) = if (v in 1.0..8.0) 12.0 * v else abs(v)
private fun oversampleFactor(p: Map<String, Double>, limit: Int): Int {
    val index = p["oversampling"]?.roundToInt() ?: return 1
    return if (index in 0..(if (limit == 16) 4 else 3)) 1 shl index else index.coerceIn(1, limit)
}
private fun codecBitrate(type: String, value: Double): Double {
    val choices = if (type == "MP3CodecSimulator")
        intArrayOf(32,48,64,80,96,112,128,160,192,224,256,320) else intArrayOf(16,24,32,40)
    return choices.getOrNull(value.roundToInt())?.toDouble() ?: value
}

private class EtSlopeFilterNode(override val id: String, override val type: String, private val sr: Int, private val isHp: Boolean) : FxNode64 {
    private val stages = Array(8) { EtBiquadStereo() }
    @Volatile private var activeCount = 2
    override fun updateParams(params: Map<String, Double>) {
        val freq = (params["frequency"] ?: 1000.0).coerceIn(10.0, sr * 0.495)
        val slope = slopeMagnitude(params["slope"] ?: -24.0)
        val n = (slope / 12.0).toInt().coerceIn(0, 8)
        for (i in 0 until n) {
            if (isHp) stages[i].setHighPass(sr, freq, 0.7071) else stages[i].setLowPass(sr, freq, 0.7071)
        }
        for (i in n until 8) stages[i].active = false
        activeCount = n
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        val n = activeCount
        for (i in 0 until n) stages[i].process(bufL, bufR, frames)
    }
}

private class EtBandPassNode(override val id: String, override val type: String, private val sr: Int) : FxNode64 {
    private val hp = Array(4) { EtBiquadStereo() }
    private val lp = Array(4) { EtBiquadStereo() }
    @Volatile private var nHp = 2
    @Volatile private var nLp = 2
    override fun updateParams(params: Map<String, Double>) {
        val hf = (params["highPassFrequency"] ?: 1000.0).coerceIn(10.0, sr * 0.495)
        val lf = (params["lowPassFrequency"] ?: 1000.0).coerceIn(10.0, sr * 0.495)
        val hc = (slopeMagnitude(params["highPassSlope"] ?: -24.0) / 12.0).toInt().coerceIn(0, 4)
        val lc = (slopeMagnitude(params["lowPassSlope"] ?: -24.0) / 12.0).toInt().coerceIn(0, 4)
        for (i in 0 until hc) hp[i].setHighPass(sr, hf, 0.7071)
        for (i in hc until 4) hp[i].active = false
        for (i in 0 until lc) lp[i].setLowPass(sr, lf, 0.7071)
        for (i in lc until 4) lp[i].active = false
        nHp = hc; nLp = lc
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        for (i in 0 until nHp) hp[i].process(bufL, bufR, frames)
        for (i in 0 until nLp) lp[i].process(bufL, bufR, frames)
    }
}

private class EtTiltEqNode(override val id: String, override val type: String, private val sr: Int) : FxNode64 {
    private val ls = EtBiquadStereo()
    private val hs = EtBiquadStereo()
    override fun updateParams(params: Map<String, Double>) {
        val pivot = (params["pivotFrequency"] ?: 1002.0).coerceIn(20.0, sr * 0.45)
        val slope = (params["slope"] ?: 0.0).coerceIn(-12.0, 12.0)
        ls.setLowShelf(sr, pivot, 0.7071, -slope * 1.5)
        hs.setHighShelf(sr, pivot, 0.7071, slope * 1.5)
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        ls.process(bufL, bufR, frames)
        hs.process(bufL, bufR, frames)
    }
}

private class EtToneControlNode(override val id: String, override val type: String, private val sr: Int) : FxNode64 {
    private val bass = EtBiquadStereo()
    private val mid = EtBiquadStereo()
    private val treble = EtBiquadStereo()
    override fun updateParams(params: Map<String, Double>) {
        bass.setLowShelf(sr, 120.0, 0.7071, (params["bass"] ?: 0.0).coerceIn(-24.0, 24.0))
        mid.setPeaking(sr, 1000.0, 0.9, (params["mid"] ?: 0.0).coerceIn(-24.0, 24.0))
        treble.setHighShelf(sr, 8000.0, 0.7071, (params["treble"] ?: 0.0).coerceIn(-24.0, 24.0))
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        bass.process(bufL, bufR, frames)
        mid.process(bufL, bufR, frames)
        treble.process(bufL, bufR, frames)
    }
}

private class EtFifteenBandGeqNode(override val id: String, override val type: String, private val sr: Int) : FxNode64 {
    private val freqs = doubleArrayOf(25.0, 40.0, 63.0, 100.0, 160.0, 250.0, 400.0, 630.0, 1000.0, 1600.0, 2500.0, 4000.0, 6300.0, 10000.0, 16000.0)
    private val bands = Array(15) { EtBiquadStereo() }
    override fun updateParams(params: Map<String, Double>) {
        for (i in 0 until 15) {
            val g = (params["bandGain[$i]"] ?: 0.0).coerceIn(-12.0, 12.0)
            bands[i].setPeaking(sr, freqs[i], 2.1, g)
        }
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        for (i in 0 until 15) bands[i].process(bufL, bufR, frames)
    }
}

// === Official Frieve EffeTune: dynamics core nodes (exact parameter keys) ===
private class EtCompressorNode(override val id: String, override val type: String, private val sr: Int) : FxNode64 {
    @Volatile private var thr = -24.0
    @Volatile private var ratio = 2.0
    @Volatile private var knee = 3.0
    @Volatile private var atkC = 0.01
    @Volatile private var relC = 0.001
    @Volatile private var makeup = 1.0
    private var env = 0.0
    override fun updateParams(params: Map<String, Double>) {
        thr = (params["threshold"] ?: -24.0).coerceIn(-60.0, 0.0)
        ratio = (params["ratio"] ?: 2.0).coerceIn(0.5, 20.0)
        knee = (params["knee"] ?: 3.0).coerceIn(0.0, 12.0)
        val atkMs = (params["attack"] ?: 10.0).coerceIn(0.1, 100.0)
        val relMs = (params["release"] ?: 100.0).coerceIn(10.0, 1000.0)
        atkC = 1.0 - exp(-1.0 / (sr * atkMs * 0.001))
        relC = 1.0 - exp(-1.0 / (sr * relMs * 0.001))
        makeup = 10.0.pow((params["gain"] ?: 0.0).coerceIn(-12.0, 12.0) / 20.0)
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        val t = thr; val r = ratio; val k = knee; val a = atkC; val rl = relC; val mk = makeup
        var e = env
        var maxGr = 0.0
        for (i in 0 until frames) {
            val pk = max(abs(bufL[i]), abs(bufR[i]))
            e += (if (pk > e) a else rl) * (pk - e)
            val lvlDb = 20.0 * log10(max(e, 1e-9))
            val grDb = compCurve(lvlDb, t, r, k)
            if (abs(grDb) > abs(maxGr)) maxGr = grDb
            val g = 10.0.pow(grDb / 20.0) * mk
            bufL[i] *= g; bufR[i] *= g
        }
        env = e
        lastGrDb = maxGr
    }
    @Volatile private var lastGrDb = 0.0
    override fun currentGrDb(): Double = lastGrDb
}

private class EtExpanderGateNode(
    override val id: String,
    override val type: String,
    private val sr: Int,
    private val isGate: Boolean
) : FxNode64 {
    @Volatile private var thr = if (isGate) -40.0 else -24.0
    @Volatile private var ratio = if (isGate) 10.0 else 2.0
    @Volatile private var knee = if (isGate) 1.0 else 3.0
    @Volatile private var atkC = 0.05
    @Volatile private var relC = 0.001
    @Volatile private var makeup = 1.0
    private var env = 0.0
    override fun updateParams(params: Map<String, Double>) {
        thr = (params["threshold"] ?: if (isGate) -40.0 else -24.0).coerceIn(if (isGate) -96.0 else -60.0, 0.0)
        ratio = (params["ratio"] ?: if (isGate) 10.0 else 2.0).coerceIn(if (isGate) 1.0 else 0.05, if (isGate) 100.0 else 20.0)
        knee = (params["knee"] ?: if (isGate) 1.0 else 3.0).coerceIn(0.0, if (isGate) 6.0 else 12.0)
        val atkMs = (params["attack"] ?: if (isGate) 1.0 else 10.0).coerceIn(if (isGate) 0.01 else 0.1, if (isGate) 50.0 else 100.0)
        val relMs = (params["release"] ?: if (isGate) 200.0 else 100.0).coerceIn(10.0, if (isGate) 2000.0 else 1000.0)
        atkC = 1.0 - exp(-1.0 / (sr * atkMs * 0.001))
        relC = 1.0 - exp(-1.0 / (sr * relMs * 0.001))
        makeup = 10.0.pow((params["gain"] ?: 0.0).coerceIn(-12.0, 12.0) / 20.0)
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        val t = thr; val r = ratio; val k = knee; val a = atkC; val rl = relC; val mk = makeup
        var e = env
        var maxGr = 0.0
        for (i in 0 until frames) {
            val pk = max(abs(bufL[i]), abs(bufR[i]))
            e += (if (pk > e) a else rl) * (pk - e)
            val lvlDb = 20.0 * log10(max(e, 1e-9))
            val under = t - lvlDb
            val grDb = if (under <= -k * 0.5) 0.0 else {
                val effUnder = if (k > 0.05 && under < k * 0.5) {
                    val x = under + k * 0.5; (x * x) / (2.0 * k)
                } else under
                -effUnder * (r - 1.0)
            }
            if (abs(grDb) > abs(maxGr)) maxGr = grDb.coerceAtLeast(-96.0)
            val g = 10.0.pow(grDb.coerceAtLeast(-96.0) / 20.0) * mk
            bufL[i] *= g; bufR[i] *= g
        }
        env = e
        lastGrDb = maxGr
    }
    @Volatile private var lastGrDb = 0.0
    override fun currentGrDb(): Double = lastGrDb
}

private class EtBrickwallLimiterNode(override val id: String, override val type: String, private val sr: Int) : FxNode64 {
    private val maxLook = (sr * 0.012).toInt().coerceAtLeast(16)
    private val ringL = FloatArray(maxLook)
    private val ringR = FloatArray(maxLook)
    private var wp = 0
    @Volatile private var lookSamp = (sr * 0.003).toInt().coerceIn(0, maxLook - 1)
    @Volatile private var inGain = 1.0
    @Volatile private var ceilLin = 10.0.pow(-1.0 / 20.0)
    @Volatile private var relC = 0.001
    @Volatile private var osFactor = 1
    private var prevL = 0.0; private var prevR = 0.0
    private var envGain = 1.0
    override fun updateParams(params: Map<String, Double>) {
        val thrDb = (params["threshold"] ?: 0.0).coerceIn(-24.0, 0.0)
        val marginDb = (params["margin"] ?: -1.0).coerceIn(-3.0, 0.0)
        val inDb = (params["inputGain"] ?: 0.0).coerceIn(-18.0, 18.0)
        val relMs = (params["release"] ?: 100.0).coerceIn(10.0, 500.0)
        val lookMs = (params["lookahead"] ?: 3.0).coerceIn(0.0, 10.0)
        inGain = 10.0.pow(inDb / 20.0)
        ceilLin = 10.0.pow((thrDb + marginDb) / 20.0)
        relC = 1.0 - exp(-1.0 / (sr * relMs * 0.001))
        lookSamp = (sr * lookMs * 0.001).toInt().coerceIn(0, maxLook - 1)
        osFactor = oversampleFactor(params, 8)
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        val ig = inGain; val ceil = ceilLin; val rc = relC; val ls = lookSamp; val os = osFactor
        var eg = envGain
        for (i in 0 until frames) {
            val xL = bufL[i] * ig; val xR = bufR[i] * ig
            ringL[wp] = xL.toFloat(); ringR[wp] = xR.toFloat()
            var pk = max(abs(xL), abs(xR))
            if (os > 1) {
                val inv = 1.0 / os
                for (s in 1 until os) {
                    val f = s * inv
                    // Cubic interpolation across the preceding interval, with one sample of context.
                    val a = (wp + maxLook - 3) % maxLook
                    val b = (wp + maxLook - 2) % maxLook
                    val tp = max(abs(cubicPeak(ringL[a].toDouble(),ringL[b].toDouble(),prevL,xL,f)),
                                 abs(cubicPeak(ringR[a].toDouble(),ringR[b].toDouble(),prevR,xR,f)))
                    if (tp > pk) pk = tp
                }
            }
            prevL = xL; prevR = xR
            val targetG = if (pk > ceil) ceil / pk else 1.0
            eg = if (targetG < eg) targetG else eg + rc * (targetG - eg)
            var rp = wp - ls; if (rp < 0) rp += maxLook
            bufL[i] = (ringL[rp] * eg).coerceIn(-ceil, ceil)
            bufR[i] = (ringR[rp] * eg).coerceIn(-ceil, ceil)
            wp++; if (wp >= maxLook) wp = 0
        }
        envGain = eg
    }
}

private class EtTransientShaperNode(override val id: String, override val type: String, private val sr: Int) : FxNode64 {
    @Volatile private var fa = 0.02; @Volatile private var fr = 0.002
    @Volatile private var sa = 0.002; @Volatile private var srC = 0.0002
    @Volatile private var tGainDb = 6.0; @Volatile private var sGainDb = 0.0
    @Volatile private var gSm = 0.005
    private var fastEnv = 0.0; private var slowEnv = 0.0; private var gainSm = 1.0
    override fun updateParams(params: Map<String, Double>) {
        fa = 1.0 - exp(-1.0 / (sr * (params["fastAttack"] ?: 1.0).coerceIn(0.1, 10.0) * 0.001))
        fr = 1.0 - exp(-1.0 / (sr * (params["fastRelease"] ?: 20.0).coerceIn(1.0, 200.0) * 0.001))
        sa = 1.0 - exp(-1.0 / (sr * (params["slowAttack"] ?: 20.0).coerceIn(1.0, 100.0) * 0.001))
        srC = 1.0 - exp(-1.0 / (sr * (params["slowRelease"] ?: 300.0).coerceIn(50.0, 1000.0) * 0.001))
        tGainDb = (params["transientGain"] ?: 6.0).coerceIn(-24.0, 24.0)
        sGainDb = (params["sustainGain"] ?: 0.0).coerceIn(-24.0, 24.0)
        gSm = 1.0 - exp(-1.0 / (sr * (params["gainSmoothing"] ?: 5.0).coerceIn(0.1, 20.0) * 0.001))
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        var fe = fastEnv; var se = slowEnv; var gs = gainSm
        for (i in 0 until frames) {
            val pk = max(abs(bufL[i]), abs(bufR[i]))
            fe += (if (pk > fe) fa else fr) * (pk - fe)
            se += (if (pk > se) sa else srC) * (pk - se)
            val diffDb = (20.0 * log10(max(fe, 1e-6)) - 20.0 * log10(max(se, 1e-6))).coerceIn(-24.0, 24.0)
            val amt = if (diffDb >= 0.0) (diffDb / 18.0).coerceIn(0.0, 1.0) * tGainDb else (-diffDb / 18.0).coerceIn(0.0, 1.0) * sGainDb
            val targetG = 10.0.pow(amt / 20.0)
            gs += gSm * (targetG - gs)
            bufL[i] *= gs; bufR[i] *= gs
        }
        fastEnv = fe; slowEnv = se; gainSm = gs
    }
}

// === Official Frieve EffeTune: saturation core nodes (exact parameter keys) ===
private class EtSaturationNode(override val id: String, override val type: String) : FxNode64 {
    @Volatile private var drive = 1.5
    @Volatile private var bias = 0.1
    @Volatile private var mix = 1.0
    @Volatile private var gain = 10.0.pow(-2.0 / 20.0)
    @Volatile private var osFactor = 1
    private var prevL = 0.0; private var prevR = 0.0
    override fun updateParams(params: Map<String, Double>) {
        drive = (params["drive"] ?: 1.5).coerceIn(0.0, 10.0)
        bias = (params["bias"] ?: 0.1).coerceIn(-0.3, 0.3)
        mix = ((params["mix"] ?: 100.0).coerceIn(0.0, 100.0)) / 100.0
        gain = 10.0.pow((params["gain"] ?: -2.0).coerceIn(-18.0, 18.0) / 20.0)
        osFactor = oversampleFactor(params, 8)
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        val k = 1.0 + drive; val b = bias; val off = tanh(b * k)
        val norm = max(0.2, tanh(k)); val m = mix; val dry = 1.0 - m; val g = gain; val os = osFactor
        for (i in 0 until frames) {
            val xL = bufL[i]; val wL = evalOs(prevL, xL, os) { (tanh((it + b) * k) - off) / norm }
            val xR = bufR[i]; val wR = evalOs(prevR, xR, os) { (tanh((it + b) * k) - off) / norm }
            prevL = xL; prevR = xR
            bufL[i] = (xL * dry + wL * m) * g
            bufR[i] = (xR * dry + wR * m) * g
        }
    }
}

private class EtHardClippingNode(override val id: String, override val type: String) : FxNode64 {
    @Volatile private var thr = 10.0.pow(-18.0 / 20.0)
    @Volatile private var mode = 0
    @Volatile private var osFactor = 1
    private var prevL = 0.0; private var prevR = 0.0
    override fun updateParams(params: Map<String, Double>) {
        thr = 10.0.pow((params["threshold"] ?: -18.0).coerceIn(-60.0, 0.0) / 20.0)
        mode = (params["mode"] ?: 0.0).roundToInt().coerceIn(0, 2)
        osFactor = oversampleFactor(params, 16)
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        val t = thr; val m = mode; val os = osFactor
        for (i in 0 until frames) {
            val xL = bufL[i]; val xR = bufR[i]
            bufL[i] = evalOs(prevL, xL, os) { when (m) { 1 -> min(it, t); 2 -> max(it, -t); else -> it.coerceIn(-t, t) } }
            bufR[i] = evalOs(prevR, xR, os) { when (m) { 1 -> min(it, t); 2 -> max(it, -t); else -> it.coerceIn(-t, t) } }
            prevL = xL; prevR = xR
        }
    }
}

private class EtHarmonicDistortionNode(override val id: String, override val type: String) : FxNode64 {
    @Volatile private var h2 = 0.02; @Volatile private var h3 = 0.03
    @Volatile private var h4 = 0.005; @Volatile private var h5 = 0.003
    @Volatile private var sens = 0.5
    @Volatile private var osFactor = 1
    private var prevL = 0.0; private var prevR = 0.0
    override fun updateParams(params: Map<String, Double>) {
        h2 = (params["secondHarmonic"] ?: 2.0).coerceIn(-30.0, 30.0) / 100.0
        h3 = (params["thirdHarmonic"] ?: 3.0).coerceIn(-30.0, 30.0) / 100.0
        h4 = (params["fourthHarmonic"] ?: 0.5).coerceIn(-30.0, 30.0) / 100.0
        h5 = (params["fifthHarmonic"] ?: 0.3).coerceIn(-30.0, 30.0) / 100.0
        sens = (params["sensitivity"] ?: 0.5).coerceIn(0.1, 2.0)
        osFactor = oversampleFactor(params, 8)
    }
    private fun poly(x: Double): Double {
        val sx = (x * sens).coerceIn(-1.0, 1.0)
        val sx2 = sx * sx; val sx3 = sx2 * sx; val sx4 = sx2 * sx2; val sx5 = sx4 * sx
        val t2 = 2.0 * sx2 - 1.0
        val t3 = 4.0 * sx3 - 3.0 * sx
        val t4 = 8.0 * sx4 - 8.0 * sx2 + 1.0
        val t5 = 16.0 * sx5 - 20.0 * sx3 + 5.0 * sx
        return (x + h2 * t2 + h3 * t3 + h4 * t4 + h5 * t5).coerceIn(-1.0, 1.0)
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        val os = osFactor
        for (i in 0 until frames) {
            val xL = bufL[i]; val xR = bufR[i]
            bufL[i] = evalOs(prevL, xL, os) { poly(it) }
            bufR[i] = evalOs(prevR, xR, os) { poly(it) }
            prevL = xL; prevR = xR
        }
    }
}

private class EtExciterNode(override val id: String, override val type: String, private val sr: Int) : FxNode64 {
    private val hp1 = EtBiquadStereo()
    private val hp2 = EtBiquadStereo()
    @Volatile private var drive = 3.0
    @Volatile private var bias = 0.1
    @Volatile private var mix = 0.25
    @Volatile private var osFactor = 1
    private var prevL = 0.0; private var prevR = 0.0
    override fun updateParams(params: Map<String, Double>) {
        val f = (params["highPassFrequency"] ?: 3000.0).coerceIn(500.0, 10000.0)
        val slope = (params["highPassSlope"] ?: 6.0).roundToInt().let { if (it in 1..2) it * 6 else it }
        hp1.active = slope > 0
        if (hp1.active) hp1.setHighPass(sr, f, 0.7071)
        hp2.active = slope >= 12
        if (hp2.active) hp2.setHighPass(sr, f, 0.7071)
        drive = (params["drive"] ?: 3.0).coerceIn(0.0, 10.0)
        bias = (params["bias"] ?: 0.1).coerceIn(-0.3, 0.3)
        mix = (params["mix"] ?: 25.0).coerceIn(0.0, 100.0) / 100.0
        osFactor = oversampleFactor(params, 8)
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        val tmpL = bufL.copyOf(frames)
        val tmpR = bufR.copyOf(frames)
        hp1.process(tmpL, tmpR, frames)
        hp2.process(tmpL, tmpR, frames)
        val k = 1.0 + drive; val b = bias; val off = tanh(b * k); val m = mix; val os = osFactor
        for (i in 0 until frames) {
            val xL = tmpL[i]; val xR = tmpR[i]
            bufL[i] += evalOs(prevL, xL, os) { tanh((it + b) * k) - off } * m
            bufR[i] += evalOs(prevR, xR, os) { tanh((it + b) * k) - off } * m
            prevL = xL; prevR = xR
        }
    }
}

private class EtTubeSimulatorNode(override val id: String, override val type: String) : FxNode64 {
    @Volatile private var inputGain = 10.0.pow(-44.0059 / 20.0)
    @Volatile private var tube = 0
    @Volatile private var biasPct = 0.0
    @Volatile private var plateV = 250.0
    @Volatile private var sourceZ = 10.0
    @Volatile private var supplyZ = 10.0
    @Volatile private var inputRefV = 2.828
    @Volatile private var nfb = 3.0
    @Volatile private var outputStage = 1
    @Volatile private var powerTube = 0
    @Volatile private var powerBPlus = 329.696
    @Volatile private var cathodeR = 270.0
    @Volatile private var screenTap = 0
    @Volatile private var primaryZ = 8.0
    @Volatile private var speakerLoad = 15.0
    @Volatile private var actualSpeakerLoad = 15.0
    @Volatile private var autoGainRed = true
    @Volatile private var seTube = 0
    @Volatile private var seBPlus = 400.0
    @Volatile private var seCathodeR = 1000.0
    @Volatile private var sePrimaryZ = 3.5
    @Volatile private var trim = 10.0.pow(-7.372 / 20.0)
    @Volatile private var mix = 1.0
    private var sagEnv = 0.0
    @Volatile private var lastSwingL = 0.0
    @Volatile private var lastSwingR = 0.0
    @Volatile private var lastSag = 0.0
    private val telemetryOut = DoubleArray(3)
    override fun currentTubeTelemetry(): DoubleArray {
        telemetryOut[0] = lastSwingL
        telemetryOut[1] = lastSwingR
        telemetryOut[2] = lastSag
        return telemetryOut
    }

    override fun updateParams(params: Map<String, Double>) {
        val inVolDb = (params["inputVolume"] ?: -44.0059).coerceIn(-96.0, 0.0)
        inputGain = 10.0.pow(inVolDb / 20.0)
        tube = (params["tube"] ?: 0.0).roundToInt().coerceIn(0, 3)
        biasPct = (params["bias"] ?: 0.0).coerceIn(-50.0, 50.0) / 100.0
        plateV = (params["plateVoltage"] ?: 250.0).coerceIn(150.0, 300.0)
        sourceZ = (params["sourceImpedance"] ?: 10.0).coerceIn(0.6, 100.0)
        supplyZ = (params["supplyImpedance"] ?: 10.0).coerceIn(0.1, 47.0)
        inputRefV = (params["inputReference"] ?: 2.828).coerceIn(0.1, 300.0)
        nfb = (params["negativeFeedback"] ?: 3.0).coerceIn(0.0, 30.0)
        outputStage = (params["outputStage"] ?: 1.0).roundToInt().coerceIn(0, 2)
        powerTube = (params["powerTube"] ?: 0.0).roundToInt().coerceIn(0, 3)
        powerBPlus = (params["powerBPlus"] ?: 329.696).coerceIn(300.0, 470.0)
        cathodeR = (params["cathodeResistor"] ?: 270.0).coerceIn(270.0, 500.0)
        screenTap = (params["screenTap"] ?: 0.0).roundToInt().coerceIn(0, 2)
        primaryZ = when ((params["primaryImpedance"] ?: 2.0).roundToInt().coerceIn(0, 2)) { 0 -> 6.0; 1 -> 6.6; else -> 8.0 }
        speakerLoad = when ((params["speakerLoad"] ?: 2.0).roundToInt().coerceIn(0, 3)) { 0 -> 4.0; 1 -> 8.0; 2 -> 15.0; else -> 16.0 }
        actualSpeakerLoad = (params["actualSpeakerLoad"] ?: 15.0).coerceIn(2.0, 32.0)
        autoGainRed = (params["autoGainReduction"] ?: 1.0) >= 0.5
        seTube = (params["seTube"] ?: 0.0).roundToInt().coerceIn(0, 1)
        seBPlus = (params["seBPlus"] ?: 400.0).coerceIn(250.0, 450.0)
        seCathodeR = (params["seCathodeResistor"] ?: 1000.0).coerceIn(700.0, 1300.0)
        sePrimaryZ = when ((params["sePrimaryImpedance"] ?: 1.0).roundToInt().coerceIn(0, 2)) { 0 -> 2.5; 1 -> 3.5; else -> 5.0 }
        val trimDb = ((params["outputTrim"] ?: -7.372) + (params["safetyTrim"] ?: 0.0)).coerceIn(-96.0, 48.0)
        trim = 10.0.pow(trimDb / 20.0)
        mix = (params["mix"] ?: 100.0).coerceIn(0.0, 100.0) / 100.0
    }

    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        if (mix <= 0.0001) return
        val m = mix; val dry = 1.0 - m; val tr = trim
        // Preamp drive scaling from tube type, plate voltage, source/supply impedance & reference voltage
        val preDriveBase = when (tube) { 0 -> 3.2; 1 -> 2.1; 2 -> 1.4; else -> 0.0 }
        val srcAtten = 100.0 / (100.0 + sourceZ * 0.4)
        val inScale = (inputGain * (inputRefV / 2.828) * srcAtten * 16.0).coerceIn(0.02, 16.0)
        val kPre = if (tube == 3) 0.0 else (preDriveBase * (250.0 / plateV)) / (1.0 + nfb * 0.08)
        val bpPre = biasPct * 0.3
        val offPre = if (tube == 3) 0.0 else tanh(bpPre * kPre)
        val sagAmt = (supplyZ / 47.0).coerceIn(0.0, 1.0) * 0.35

        // Output stage parameters (0=Line, 1=Power push-pull, 2=SingleEnded)
        val loadMismatch = (actualSpeakerLoad / max(1.0, speakerLoad)).coerceIn(0.25, 4.0)
        val kOut = when (outputStage) {
            0 -> 0.0
            1 -> {
                val pGain = when (powerTube) { 0 -> 1.35; 1 -> 1.15; 2 -> 1.05; else -> 0.95 }
                val tapLinearity = when (screenTap) { 0 -> 1.0; 1 -> 0.88; else -> 0.78 }
                (pGain * tapLinearity * (330.0 / powerBPlus) * (270.0 / cathodeR).pow(0.25) * (primaryZ / 8.0) * loadMismatch.pow(0.25)) / (1.0 + nfb * 0.06)
            }
            else -> {
                val sGain = if (seTube == 0) 1.25 else 1.45
                (sGain * (400.0 / seBPlus) * (1000.0 / seCathodeR).pow(0.25) * (sePrimaryZ / 3.5) * loadMismatch.pow(0.25)) / (1.0 + nfb * 0.04)
            }
        }
        val asymOut = if (outputStage == 2) 0.22 else 0.04
        val agrComp = if (autoGainRed) 1.0 / (1.0 + 0.15 * kPre + 0.12 * kOut) else 1.0

        for (i in 0 until frames) {
            val xL = bufL[i]; val xR = bufR[i]
            val pk = max(abs(xL), abs(xR)) * inScale
            sagEnv = sagEnv * 0.9992 + pk * 0.0008
            val sagScale = 1.0 / (1.0 + sagEnv * sagAmt)

            var wL = xL; var wR = xR
            if (tube != 3) {
                val sL = wL * inScale * sagScale; val sR = wR * inScale * sagScale
                wL = (tanh((sL + 0.14 * sL * sL + bpPre) * kPre) - offPre) / max(0.25, kPre * 0.5)
                wR = (tanh((sR + 0.14 * sR * sR + bpPre) * kPre) - offPre) / max(0.25, kPre * 0.5)
            }
            if (outputStage != 0) {
                wL = tanh((wL + asymOut * wL * wL) * kOut) / max(0.25, kOut * 0.7)
                wR = tanh((wR + asymOut * wR * wR) * kOut) / max(0.25, kOut * 0.7)
            }
            val oL = wL * tr * agrComp; val oR = wR * tr * agrComp
            bufL[i] = xL * dry + oL * m
            bufR[i] = xR * dry + oR * m
        }
        if (frames > 0) {
            val endL = bufL[frames - 1] * inScale
            val endR = bufR[frames - 1] * inScale
            lastSwingL = endL.coerceIn(-1.0, 1.0)
            lastSwingR = endR.coerceIn(-1.0, 1.0)
            lastSag = sagEnv.coerceIn(0.0, 1.0)
        }
    }
}

// === Official Frieve EffeTune: spatial core nodes (exact parameter keys) ===
private class EtStereoBlendNode(override val id: String, override val type: String) : FxNode64 {
    @Volatile private var stereo = 0.6
    override fun updateParams(params: Map<String, Double>) {
        stereo = (params["stereo"] ?: 60.0).coerceIn(-200.0, 200.0) / 100.0
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        val s = stereo
        for (i in 0 until frames) {
            val mid = 0.5 * (bufL[i] + bufR[i])
            val side = 0.5 * (bufL[i] - bufR[i]) * s
            bufL[i] = mid + side
            bufR[i] = mid - side
        }
    }
}

private class EtMsMatrixNode(override val id: String, override val type: String) : FxNode64 {
    @Volatile private var mode = 0
    @Volatile private var swap = false
    @Volatile private var midG = 1.0
    @Volatile private var sideG = 1.0
    override fun updateParams(params: Map<String, Double>) {
        mode = (params["mode"] ?: 0.0).roundToInt().coerceIn(0, 1)
        swap = (params["swap"] ?: 0.0).roundToInt() == 1
        midG = 10.0.pow((params["midGain"] ?: 0.0).coerceIn(-18.0, 18.0) / 20.0)
        sideG = 10.0.pow((params["sideGain"] ?: 0.0).coerceIn(-18.0, 18.0) / 20.0)
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        val m = mode; val sw = swap; val mg = midG; val sg = sideG
        for (i in 0 until frames) {
            val l = bufL[i]; val r = bufR[i]
            if (m == 0) {
                val mid = 0.5 * (l + r) * mg
                val side = 0.5 * (l - r) * sg
                bufL[i] = if (sw) side else mid
                bufR[i] = if (sw) mid else side
            } else {
                val a = (if (sw) r else l) * mg
                val b = (if (sw) l else r) * sg
                bufL[i] = a + b
                bufR[i] = a - b
            }
        }
    }
}

private class EtCrossfeedFilterNode(override val id: String, override val type: String, private val sr: Int) : FxNode64 {
    private val maxSamp = (sr * 0.002).toInt().coerceAtLeast(16)
    private val ringL = FloatArray(maxSamp)
    private val ringR = FloatArray(maxSamp)
    private var wp = 0
    private var lpL = 0f; private var lpR = 0f
    @Volatile private var feed = 0.5f
    @Volatile private var delSamp = (sr * 0.0003).toInt().coerceIn(0, maxSamp - 1)
    @Volatile private var lpC = 0.1f
    override fun updateParams(params: Map<String, Double>) {
        feed = 10.0.pow((params["level"] ?: -6.0).coerceIn(-60.0, 0.0) / 20.0).toFloat()
        delSamp = (sr * (params["delay"] ?: 0.3).coerceIn(0.0, 1.0) * 0.001).toInt().coerceIn(0, maxSamp - 1)
        val fc = (params["lowPassFrequency"] ?: 700.0).coerceIn(100.0, sr * 0.45)
        lpC = (1.0 - exp(-2.0 * PI * fc / sr)).toFloat()
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        val f = feed; val ds = delSamp; val lc = lpC; val norm = 1f / (1f + f * 0.35f)
        for (i in 0 until frames) {
            val xL = bufL[i].toFloat(); val xR = bufR[i].toFloat()
            ringL[wp] = xL; ringR[wp] = xR
            var rp = wp - ds; if (rp < 0) rp += maxSamp
            lpL += lc * (ringL[rp] - lpL)
            lpR += lc * (ringR[rp] - lpR)
            bufL[i] = ((xL + lpR * f) * norm).toDouble()
            bufR[i] = ((xR + lpL * f) * norm).toDouble()
            wp++; if (wp >= maxSamp) wp = 0
        }
    }
}

object CtcIrStore {
    class CtcMatrixData(
        val version: Long,
        val sampleRateHz: Int,
        val ll: FloatArray,
        val lr: FloatArray,
        val rl: FloatArray,
        val rr: FloatArray
    )
    private val map = java.util.concurrent.ConcurrentHashMap<String, CtcMatrixData>()
    private val seq = java.util.concurrent.atomic.AtomicLong(1L)
    const val MAX_TAPS = 4096

    fun put(moduleId: String, sampleRateHz: Int, ll: FloatArray, lr: FloatArray, rl: FloatArray, rr: FloatArray) {
        val len = minOf(ll.size, lr.size, rl.size, rr.size, MAX_TAPS)
        if (len <= 0) { map.remove(moduleId); return }
        map[moduleId] = CtcMatrixData(
            seq.incrementAndGet(),
            sampleRateHz.coerceAtLeast(8000),
            ll.copyOf(len),
            lr.copyOf(len),
            rl.copyOf(len),
            rr.copyOf(len)
        )
    }

    fun get(moduleId: String): CtcMatrixData? = map[moduleId]
    fun clear(moduleId: String) { map.remove(moduleId) }
}

private class EtCrosstalkCancellationNode(override val id: String, override val type: String, private val sr: Int) : FxNode64 {
    private val delSamp = (sr * 0.00022).toInt().coerceAtLeast(1)
    private val ringL = FloatArray(delSamp + 4)
    private val ringR = FloatArray(delSamp + 4)
    private var wp = 0

    // 2x2 matrix FIR state when external measured/designed IRs (ll/lr/rl/rr) are loaded in CtcIrStore
    private var ctcVersion = -1L
    private var firLen = 0
    private var firRingL = FloatArray(0)
    private var firRingR = FloatArray(0)
    private var firWp = 0

    @Volatile private var strength = 0.7
    @Volatile private var outGain = 1.0
    private val ctcDelay by lazy { StereoDelay(65536 + 1024) }
    @Volatile private var latSamples = 128
    @Volatile private var filtDelay = 2048

    override fun updateParams(params: Map<String, Double>) {
        val lm = (params["latencyMode"] ?: 1.0).roundToInt().coerceIn(0, 4)
        latSamples = when (lm) { 0 -> 0; 1 -> 128; 2 -> 256; 3 -> 512; else -> 1024 }
        filtDelay = (params["filterDelaySamples"] ?: 2048.0).roundToInt().coerceIn(0, 65536)
        strength = (params["strength"] ?: 70.0).coerceIn(0.0, 100.0) / 100.0
        outGain = 10.0.pow((params["outputGain"] ?: 0.0).coerceIn(-24.0, 24.0) / 20.0)
    }

    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        val g = outGain.toFloat()
        val mat = CtcIrStore.get(id)
        if (mat != null) {
            if (mat.version != ctcVersion) {
                firLen = mat.ll.size
                firRingL = FloatArray(firLen)
                firRingR = FloatArray(firLen)
                firWp = 0
                ctcDelay.clear()
                ctcVersion = mat.version
            }
            val n = firLen
            val dry = (1.0 - strength).toFloat()
            val wet = strength.toFloat()
            val ll = mat.ll; val lr = mat.lr; val rl = mat.rl; val rr = mat.rr
            for (i in 0 until frames) {
                val xL = bufL[i].toFloat()
                val xR = bufR[i].toFloat()
                firRingL[firWp] = xL
                firRingR[firWp] = xR
                var yL = 0f
                var yR = 0f
                var idx = firWp
                for (t in 0 until n) {
                    val sL = firRingL[idx]
                    val sR = firRingR[idx]
                    yL += ll[t] * sL + lr[t] * sR
                    yR += rl[t] * sL + rr[t] * sR
                    idx--
                    if (idx < 0) idx = n - 1
                }
                ctcDelay.push(yL.toDouble(), yR.toDouble(), latSamples + filtDelay)
                bufL[i] = (xL * dry + ctcDelay.left * wet) * g
                bufR[i] = (xR * dry + ctcDelay.right * wet) * g
                firWp++
                if (firWp >= n) firWp = 0
            }
            return
        }

        // Fallback ITD single-tap cancellation when no 2x2 IR matrix is loaded
        val kv = 0.45f; val len = ringL.size
        for (i in 0 until frames) {
            val xL = bufL[i].toFloat(); val xR = bufR[i].toFloat()
            ringL[wp] = xL; ringR[wp] = xR
            var rp = wp - delSamp; if (rp < 0) rp += len
            ctcDelay.push((xL - kv * ringR[rp]).toDouble(), (xR - kv * ringL[rp]).toDouble(), latSamples + filtDelay)
            bufL[i] = ((1 - strength) * xL + strength * ctcDelay.left) * g
            bufR[i] = ((1 - strength) * xR + strength * ctcDelay.right) * g
            wp++; if (wp >= len) wp = 0
        }
    }
}

// === Official Frieve EffeTune: modulation core nodes (exact parameter keys) ===
private class EtTremoloNode(override val id: String, override val type: String, private val sr: Int) : FxNode64 {
    private var phase = 0.0
    private var rng = FastRng(3311)
    private var rndL = 0.0; private var rndR = 0.0
    @Volatile private var rate = 10.0
    @Volatile private var depthDb = 2.0
    @Volatile private var rndAmt = 0.06
    @Volatile private var rndCut = 200.0
    @Volatile private var rndSlope = -6.0
    @Volatile private var chPhase = 0.0
    @Volatile private var chSync = 1.0
    override fun updateParams(params: Map<String, Double>) {
        rate = (params["rate"] ?: 10.0).coerceIn(0.1, 50.0)
        depthDb = (params["depth"] ?: 2.0).coerceIn(0.0, 12.0)
        rndAmt = (params["randomness"] ?: 6.0).coerceIn(0.0, 100.0) / 100.0
        rndCut = (params["randomnessCutoff"] ?: 200.0).coerceIn(1.0, 1000.0)
        rndSlope = (params["randomnessSlope"] ?: -6.0).coerceIn(-24.0, 0.0)
        chPhase = ((params["channelPhase"] ?: 0.0).coerceIn(-180.0, 180.0)) * PI / 180.0
        chSync = (params["channelSync"] ?: 100.0).coerceIn(0.0, 100.0) / 100.0
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        val inc = 2.0 * PI * rate / sr
        val cp = chPhase; val d = depthDb; val ra = rndAmt; val sy = chSync
        val rAlpha = (1.0 - exp(-2.0 * PI * rndCut / sr)) * (0.25 + 0.75 * (1.0 + rndSlope / 24.0).coerceIn(0.0, 1.0))
        var ph = phase
        for (i in 0 until frames) {
            val nL = rng.bi(); val nR = nL * sy + rng.bi() * (1.0 - sy)
            rndL += rAlpha * (nL - rndL); rndR += rAlpha * (nR - rndR)
            val lfoL = (0.5 * (1.0 - sin(ph)) + rndL * ra * 0.5).coerceIn(0.0, 1.0)
            val lfoR = (0.5 * (1.0 - sin(ph + cp)) + rndR * ra * 0.5).coerceIn(0.0, 1.0)
            val gL = 10.0.pow(-d * lfoL / 20.0)
            val gR = 10.0.pow(-d * lfoR / 20.0)
            bufL[i] *= gL; bufR[i] *= gR
            ph += inc; if (ph >= 2.0 * PI) ph -= 2.0 * PI
        }
        phase = ph
    }
}

private class EtAutoPanNode(override val id: String, override val type: String, private val sr: Int) : FxNode64 {
    private var phase = 0.0
    @Volatile private var rate = 0.35
    @Volatile private var depth = 0.45
    @Volatile private var center = 0.0
    @Volatile private var width = 0.7
    @Volatile private var tri = false
    override fun updateParams(params: Map<String, Double>) {
        rate = (params["rate"] ?: 0.35).coerceIn(0.05, 20.0)
        depth = (params["depth"] ?: 45.0).coerceIn(0.0, 100.0) / 100.0
        center = (params["center"] ?: 0.0).coerceIn(-100.0, 100.0) / 100.0
        width = (params["width"] ?: 70.0).coerceIn(0.0, 100.0) / 100.0
        tri = (params["waveform"] ?: 0.0).roundToInt() == 1
        val phDeg = (params["phase"] ?: 0.0).coerceIn(0.0, 360.0)
        if (phDeg == 0.0 && phase > 1e6) phase = 0.0
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        val inc = 2.0 * PI * rate / sr
        var ph = phase
        val amp = depth * width
        for (i in 0 until frames) {
            val w = if (tri) {
                val u = ph / (2.0 * PI)
                if (u < 0.5) u * 4.0 - 1.0 else 3.0 - u * 4.0
            } else sin(ph)
            val pan = (center + w * amp).coerceIn(-1.0, 1.0)
            val ang = (pan + 1.0) * 0.25 * PI
            bufL[i] *= cos(ang) * 1.41421356
            bufR[i] *= sin(ang) * 1.41421356
            ph += inc; if (ph >= 2.0 * PI) ph -= 2.0 * PI
        }
        phase = ph
    }
}

private class EtChorusNode(override val id: String, override val type: String, private val sr: Int) : FxNode64 {
    private val maxSamp = (sr * 0.06).toInt().coerceAtLeast(128)
    private val ringL = FloatArray(maxSamp)
    private val ringR = FloatArray(maxSamp)
    private var wp = 0
    private var phase = 0.0
    @Volatile private var rate = 0.8
    @Volatile private var delayMs = 12.0
    @Volatile private var depthMs = 3.0
    @Volatile private var spread = 0.6
    @Volatile private var mode = 0
    @Volatile private var voices = 3
    @Volatile private var fb = 0.0
    @Volatile private var mix = 0.45
    override fun updateParams(params: Map<String, Double>) {
        mode = (params["mode"] ?: 0.0).roundToInt().coerceIn(0, 4)
        voices = (params["voices"] ?: 3.0).roundToInt().coerceIn(1, 6)
        rate = (params["rate"] ?: 0.8).coerceIn(0.05, 10.0)
        delayMs = (params["delay"] ?: 12.0).coerceIn(0.5, 30.0)
        depthMs = (params["depth"] ?: 3.0).coerceIn(0.0, 20.0)
        spread = (params["stereoSpread"] ?: 60.0).coerceIn(0.0, 100.0) / 100.0
        fb = (params["feedback"] ?: 0.0).coerceIn(-75.0, 75.0) / 100.0
        mix = (params["mix"] ?: 45.0).coerceIn(0.0, 100.0) / 100.0
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        val inc = 2.0 * PI * rate / sr
        val modeDelayScale = when (mode) { 3 -> 0.25; 4 -> 0.4; else -> 1.0 }
        val baseS = delayMs * modeDelayScale * 0.001 * sr
        val depS = depthMs * 0.0005 * sr
        val phOff = if (mode == 1 || mode == 2) max(spread * PI, PI * 0.5) else spread * PI
        val nVoices = if (mode == 2) max(3, voices) else voices
        val invV = 1.0 / nVoices
        val m = if (mode == 4) 1.0 else mix
        val dry = if (mode == 4) 0.0 else 1.0 - m * 0.5
        val f = fb.toFloat()
        var ph = phase
        for (i in 0 until frames) {
            var wL = 0.0; var wR = 0.0
            for (v in 0 until nVoices) {
                val vPh = ph + (2.0 * PI * v / nVoices)
                val dL = (baseS + sin(vPh) * depS).coerceIn(1.0, (maxSamp - 2).toDouble())
                val dR = (baseS + sin(vPh + phOff) * depS).coerceIn(1.0, (maxSamp - 2).toDouble())
                val iL = dL.toInt(); val fL = (dL - iL).toFloat()
                val iR = dR.toInt(); val fR = (dR - iR).toFloat()
                var rL0 = wp - iL; if (rL0 < 0) rL0 += maxSamp
                var rL1 = rL0 - 1; if (rL1 < 0) rL1 += maxSamp
                var rR0 = wp - iR; if (rR0 < 0) rR0 += maxSamp
                var rR1 = rR0 - 1; if (rR1 < 0) rR1 += maxSamp
                wL += ringL[rL0] + (ringL[rL1] - ringL[rL0]) * fL
                wR += ringR[rR0] + (ringR[rR1] - ringR[rR0]) * fR
            }
            wL *= invV; wR *= invV
            val xL = bufL[i]; val xR = bufR[i]
            ringL[wp] = (xL.toFloat() + wL.toFloat() * f).coerceIn(-2f, 2f)
            ringR[wp] = (xR.toFloat() + wR.toFloat() * f).coerceIn(-2f, 2f)
            bufL[i] = xL * dry + wL * m
            bufR[i] = xR * dry + wR * m
            wp++; if (wp >= maxSamp) wp = 0
            ph += inc; if (ph >= 2.0 * PI) ph -= 2.0 * PI
        }
        phase = ph
    }
}

private class EtPhaserNode(override val id: String, override val type: String, private val sr: Int) : FxNode64 {
    private val zL = DoubleArray(12)
    private val zR = DoubleArray(12)
    private var prevL = 0.0; private var prevR = 0.0
    private var phase = 0.0
    @Volatile private var rate = 0.5
    @Volatile private var center = 1000.0
    @Volatile private var octRange = 3.0
    @Volatile private var stages = 6
    @Volatile private var fb = 0.2
    @Volatile private var mode = 0
    @Volatile private var dirSign = 1.0
    @Volatile private var stPh = PI * 0.5
    @Volatile private var mix = 0.5
    override fun updateParams(params: Map<String, Double>) {
        mode = (params["mode"] ?: 0.0).roundToInt().coerceIn(0, 1)
        dirSign = if ((params["direction"] ?: 0.0).roundToInt() == 1) -1.0 else 1.0
        rate = (params["rate"] ?: 0.5).coerceIn(0.05, 10.0)
        center = (params["centerFrequency"] ?: 1000.0).coerceIn(80.0, 8000.0)
        octRange = (params["range"] ?: 3.0).coerceIn(0.0, 6.0)
        stages = (params["stages"] ?: 6.0).roundToInt().let { if (it in 0..5) 2 * (it + 1) else it.coerceIn(2, 12) }
        fb = (params["feedback"] ?: 20.0).coerceIn(-90.0, 90.0) / 100.0
        stPh = (params["stereoPhase"] ?: 90.0).coerceIn(0.0, 180.0) * PI / 180.0
        mix = (params["mix"] ?: 50.0).coerceIn(0.0, 100.0) / 100.0
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        val inc = 2.0 * PI * rate / sr
        val nSt = stages; val f = fb; val m = mix; val dry = 1.0 - m * 0.5; val ds = dirSign; val barber = mode == 1
        var ph = phase
        for (i in 0 until frames) {
            val modL = if (barber) ((ph / (2.0 * PI)) * 2.0 - 1.0) * ds else sin(ph) * ds
            val modR = if (barber) ((((ph + stPh) % (2.0 * PI)) / (2.0 * PI)) * 2.0 - 1.0) * ds else sin(ph + stPh) * ds
            val fL = (center * 2.0.pow(modL * octRange * 0.5)).coerceIn(40.0, sr * 0.42)
            val fR = (center * 2.0.pow(modR * octRange * 0.5)).coerceIn(40.0, sr * 0.42)
            val tL = tan(PI * fL / sr); val aL = (tL - 1.0) / (tL + 1.0)
            val tR = tan(PI * fR / sr); val aR = (tR - 1.0) / (tR + 1.0)
            val inL = bufL[i]; val inR = bufR[i]
            var yL = inL + prevL * f; var yR = inR + prevR * f
            for (s in 0 until nSt) {
                val nL = -aL * yL + zL[s]; zL[s] = yL + aL * nL; yL = nL
                val nR = -aR * yR + zR[s]; zR[s] = yR + aR * nR; yR = nR
            }
            prevL = yL; prevR = yR
            bufL[i] = inL * dry + yL * m
            bufR[i] = inR * dry + yR * m
            ph += inc; if (ph >= 2.0 * PI) ph -= 2.0 * PI
        }
        phase = ph
    }
}

private class EtAutoFilterNode(override val id: String, override val type: String, private val sr: Int) : FxNode64 {
    private val bqL = StereoBiquad()
    private val bqR = StereoBiquad()
    private var phase = 0.0
    private var env = 0.0
    @Volatile private var envMode = false
    @Volatile private var ft = 0
    @Volatile private var minF = 200.0
    @Volatile private var maxF = 4000.0
    @Volatile private var res = 1.5
    @Volatile private var mix = 0.8
    @Volatile private var rate = 0.5
    @Volatile private var tri = false
    @Volatile private var stPh = 0.0
    @Volatile private var sensGain = 1.0
    @Volatile private var dirDown = false
    @Volatile private var atkC = 0.01
    @Volatile private var relC = 0.001
    override fun updateParams(params: Map<String, Double>) {
        envMode = (params["mode"] ?: 0.0).roundToInt() == 1
        ft = (params["filterType"] ?: 0.0).roundToInt().coerceIn(0, 2)
        minF = (params["minimumFrequency"] ?: 200.0).coerceIn(20.0, sr * 0.44)
        maxF = (params["maximumFrequency"] ?: 4000.0).coerceIn(minF, sr * 0.45)
        res = (params["resonance"] ?: 1.5).coerceIn(0.5, 20.0)
        mix = (params["mix"] ?: 80.0).coerceIn(0.0, 100.0) / 100.0
        rate = (params["rate"] ?: 0.5).coerceIn(0.05, 20.0)
        tri = (params["waveform"] ?: 0.0).roundToInt() == 1
        stPh = (params["stereoPhase"] ?: 0.0).coerceIn(0.0, 180.0) * PI / 180.0
        sensGain = 10.0.pow(((params["sensitivity"] ?: 24.0).coerceIn(0.0, 60.0) - 24.0) / 20.0)
        dirDown = (params["direction"] ?: 0.0).roundToInt() == 1
        atkC = 1.0 - exp(-1.0 / (sr * (params["attack"] ?: 20.0).coerceIn(1.0, 500.0) * 0.001))
        relC = 1.0 - exp(-1.0 / (sr * (params["release"] ?: 250.0).coerceIn(10.0, 2000.0) * 0.001))
    }
    private fun lfoVal(ph: Double): Double {
        val w = if (tri) {
            val u = (ph % (2.0 * PI)) / (2.0 * PI)
            if (u < 0.5) u * 4.0 - 1.0 else 3.0 - u * 4.0
        } else sin(ph)
        return 0.5 * (w + 1.0)
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        val inc = 2.0 * PI * rate / sr
        var pkMax = 0.0
        for (i in 0 until frames) { val p = max(abs(bufL[i]), abs(bufR[i])); if (p > pkMax) pkMax = p }
        env += (if (pkMax > env) atkC else relC) * (pkMax - env)
        var modL = if (envMode) (env * sensGain).coerceIn(0.0, 1.0) else lfoVal(phase)
        var modR = if (envMode) (env * sensGain).coerceIn(0.0, 1.0) else lfoVal(phase + stPh)
        if (dirDown) { modL = 1.0 - modL; modR = 1.0 - modR }
        phase = (phase + inc * frames) % (2.0 * PI)
        val fcL = minF * (maxF / minF).pow(modL)
        val fcR = minF * (maxF / minF).pow(modR)
        when (ft) {
            1 -> { bqL.bp(fcL, res, sr); bqR.bp(fcR, res, sr) }
            2 -> { bqL.hp(fcL, res, sr); bqR.hp(fcR, res, sr) }
            else -> { bqL.lp(fcL, res, sr); bqR.lp(fcR, res, sr) }
        }
        val m = mix; val dry = 1.0 - m
        for (i in 0 until frames) {
            val xL = bufL[i]; val xR = bufR[i]
            bufL[i] = xL * dry + bqL.stepL(xL) * m
            bufR[i] = xR * dry + bqR.stepR(xR) * m
        }
    }
}

// === Official Frieve EffeTune: reverb (all 4 official effects, 32-bit FloatArray lines) ===
private class EtReverbNode(
    override val id: String,
    override val type: String,
    private val sr: Int
) : FxNode64 {
    private val maxPre = (sr * 0.52).toInt().coerceAtLeast(256)
    private val preL = FloatArray(maxPre)
    private val preR = FloatArray(maxPre)
    private var preWp = 0

    private val baseMs = doubleArrayOf(29.7, 37.1, 41.1, 43.7, 53.3, 59.9, 67.3, 73.1)
    private val lengths = IntArray(8) { max(64, (sr * baseMs[it] * 0.001).toInt()) }
    private val lines = Array(8) { FloatArray(lengths[it] * 2) }
    private val wp = IntArray(8)
    private val lp = FloatArray(8)
    private val effLen = IntArray(8) { lengths[it] }
    private val lfoPh = DoubleArray(8) { it * PI / 4.0 }

    private var irConvolver: PartitionedStereoConvolver? = null
    private var reduced: IrBufferStore.StereoIrData? = null
    private var crossIr: IrBufferStore.StereoIrData? = null
    private var crossConvolver: PartitionedStereoConvolver? = null
    private var crossL = DoubleArray(1024)
    private var crossR = DoubleArray(1024)
    private var lastExtra = -1L
    private var lastLatency = -1
    private var lastStride = 0
    private var lastMode = -1
    private var phase = 0
    private var sampleL = 0.0
    private var sampleR = 0.0
    private var workL = DoubleArray(1024)
    private var workR = DoubleArray(1024)
    private val wetDelay by lazy { StereoDelay(maxPre) }

    private fun renderIr(ir: IrBufferStore.StereoIrData, l: DoubleArray, r: DoubleArray, frames: Int) {
        val stride = when (convRate.toInt()) { 2 -> 2; 3 -> 4; else -> 1 }
        val extra = if (chMode == 0 || chMode == 3 || chMode == 4) IrBufferStore.get("$id:extra") else null
        val extraVersion = extra?.version ?: -1L
        if (extraVersion != lastExtra || ir.version != reduced?.version || lastLatency != irLatency || lastStride != stride || lastMode != chMode) {
            fun reduce(x: FloatArray): FloatArray {
                if (stride == 1) return x
                val y = FloatArray((x.size + stride - 1) / stride)
                for (i in x.indices) y[i / stride] += x[i]
                return y
            }
            val block = if (irLatency == 0) 128 else irLatency / stride
            lastExtra = extraVersion
            crossIr = null
            crossConvolver = null
            var gain: Float? = null
            val direct = IrBufferStore.StereoIrData(ir.version, sr / stride, reduce(ir.left), reduce(extra?.right ?: ir.right))
            reduced = direct
            if (extra != null) {
                // True stereo is input-major. Matrix files are output-major.
                val x = reduce(if (chMode == 4) ir.right else extra.left)
                val y = reduce(if (chMode == 4) extra.left else ir.right)
                crossIr = IrBufferStore.StereoIrData(extra.version, sr / stride, x, y)
                var power = 0.0
                for (a in arrayOf(direct.left, direct.right, x, y)) for (v in a) power += v * v
                gain = if (power > 1e-6) (1 / sqrt(power * 0.5)).coerceIn(0.05,4.0).toFloat() else 1f
                crossConvolver = PartitionedStereoConvolver(block, irLatency == 0, gain)
            }
            irConvolver = PartitionedStereoConvolver(block, irLatency == 0, gain)
            lastLatency = irLatency; lastStride = stride; lastMode = chMode
            phase = 0; sampleL = 0.0; sampleR = 0.0
            wetDelay.clear(); heldL = 0.0; heldR = 0.0
        }
        if (frames > workL.size) { workL = DoubleArray(frames); workR = DoubleArray(frames) }
        // Decimate using a box average, keeping the phase across arbitrary callback sizes.
        var count = 0
        val start = phase
        for (i in 0 until frames) {
            sampleL += l[i]; sampleR += r[i]
            if (++phase == stride) {
                val mono = (sampleL + sampleR) * 0.5
                workL[count] = (if (chMode == 1) mono else sampleL) / stride
                workR[count++] = (if (chMode == 1) mono else sampleR) / stride
                sampleL = 0.0; sampleR = 0.0; phase = 0
            }
        }
        crossIr?.let { cross ->
            if (count > crossL.size) { crossL = DoubleArray(count); crossR = DoubleArray(count) }
            for (i in 0 until count) { crossL[i] = workR[i]; crossR[i] = workL[i] }
            crossConvolver!!.process(cross, crossL, crossR, count, 0f, wetMix)
        }
        irConvolver!!.process(reduced!!, workL, workR, count, 0f, wetMix)
        var cursor = 0
        for (i in 0 until frames) {
            if ((start + i + 1) % stride == 0) {
                heldL = workL[cursor]; heldR = workR[cursor]
                if (crossIr != null) { heldL += crossL[cursor]; heldR += crossR[cursor] }
                cursor++
            }
            wetDelay.push(heldL, heldR, preSamp)
            l[i] = l[i] * dryMix + wetDelay.left
            r[i] = r[i] * dryMix + wetDelay.right
        }
    }
    private var heldL = 0.0
    private var heldR = 0.0

    private var hpL = 0f; private var hpR = 0f
    private var inBwL = 0f; private var inBwR = 0f
    @Volatile private var preSamp = (sr * 0.01).toInt().coerceIn(0, maxPre - 2)
    @Volatile private var decayGain = 0.78f
    @Volatile private var dampC = 0.35f
    @Volatile private var bwC = 1.0f
    @Volatile private var hpC = 0.02f
    @Volatile private var diffAmt = 0.7f
    @Volatile private var modDepthSamp = 0.0
    @Volatile private var modRateHz = 0.5
    @Volatile private var dryMix = 1.0f
    @Volatile private var wetMix = 0.3f
    @Volatile private var width = 1.0f
    @Volatile private var activeLines = 8
    @Volatile private var chMode = 0
    @Volatile private var irLatency = 0
    @Volatile private var convRate = 1.0

    override fun updateParams(params: Map<String, Double>) {
        val preMs = (params["preDelay"] ?: if (type == "IRReverb") 0.0 else 10.0).coerceIn(0.0, 500.0)
        preSamp = (sr * preMs * 0.001).toInt().coerceIn(0, maxPre - 2)
        bwC = 1.0f; modDepthSamp = 0.0; modRateHz = 0.5; diffAmt = 0.7f; chMode = 0
        when (type) {
            "FDNReverb" -> {
                val rt = (params["reverbTime"] ?: 1.2).coerceIn(0.2, 10.0)
                val hf = (params["highFrequencyDamp"] ?: 6.0).coerceIn(0.0, 12.0) / 12.0
                val lowCut = (params["lowCut"] ?: 100.0).coerceIn(20.0, 500.0)
                val baseD = (params["baseDelay"] ?: 40.0).coerceIn(10.0, 100.0)
                val spread = (params["delaySpread"] ?: 25.0).coerceIn(0.0, 100.0) / 100.0
                modDepthSamp = (params["modulationDepth"] ?: 1.0).coerceIn(0.0, 10.0) * sr * 0.00025
                modRateHz = (params["modulationRate"] ?: 0.5).coerceIn(0.05, 5.0)
                diffAmt = ((params["diffusion"] ?: 75.0).coerceIn(0.0, 100.0) / 100.0).toFloat()
                activeLines = (params["density"] ?: 8.0).roundToInt().coerceIn(4, 8)
                for (k in 0..7) {
                    val mult = 1.0 + ((k - 3.5) / 3.5) * spread * 0.45
                    effLen[k] = (sr * baseD * mult * 0.001).toInt().coerceIn(32, lines[k].size - 8)
                }
                decayGain = 10.0.pow(-3.0 * (baseD * 0.001) / rt).coerceIn(0.2, 0.985).toFloat()
                dampC = (0.15 + hf * 0.75).toFloat()
                hpC = (1.0 - exp(-2.0 * PI * lowCut / sr)).toFloat()
                dryMix = ((params["dryMix"] ?: 100.0).coerceIn(0.0, 100.0) / 100.0).toFloat()
                wetMix = ((params["wetMix"] ?: 30.0).coerceIn(0.0, 100.0) / 100.0).toFloat()
                width = ((params["stereoWidth"] ?: 100.0).coerceIn(0.0, 200.0) / 100.0).toFloat()
            }
            "DattorroPlateReverb" -> {
                val dec = (params["decay"] ?: 0.5).coerceIn(0.0, 1.0)
                val damp = (params["damping"] ?: 0.0005).coerceIn(0.0, 1.0)
                val bw = (params["bandwidth"] ?: 0.9995).coerceIn(0.0, 1.0)
                val id1 = (params["inputDiffusion1"] ?: 0.75).coerceIn(0.0, 1.0)
                val id2 = (params["inputDiffusion2"] ?: 0.625).coerceIn(0.0, 1.0)
                val dd1 = (params["decayDiffusion1"] ?: 0.7).coerceIn(0.0, 1.0)
                modDepthSamp = (params["modulationDepth"] ?: 1.0).coerceIn(0.0, 16.0)
                modRateHz = (params["modulationRate"] ?: 1.0).coerceIn(0.0, 10.0)
                bwC = bw.toFloat()
                diffAmt = ((id1 + id2 + dd1) / 3.0).toFloat()
                for (k in 0..7) effLen[k] = lengths[k].coerceIn(32, lines[k].size - 8)
                decayGain = (0.45 + dec * 0.52).toFloat()
                dampC = (0.1 + damp * 0.85).toFloat()
                hpC = (1.0 - exp(-2.0 * PI * 80.0 / sr)).toFloat()
                dryMix = ((params["dryMix"] ?: 100.0).coerceIn(0.0, 100.0) / 100.0).toFloat()
                wetMix = ((params["wetMix"] ?: 30.0).coerceIn(0.0, 100.0) / 100.0).toFloat()
                width = 1.0f
                activeLines = 8
            }
            "RSReverb" -> {
                val rt = (params["reverbTime"] ?: 2.4).coerceIn(0.1, 10.0)
                val lowD = (params["lowDamp"] ?: 200.0).coerceIn(20.0, 500.0)
                val highD = (params["highDamp"] ?: 2000.0).coerceIn(1000.0, 20000.0)
                val damp = (params["damping"] ?: 80.0).coerceIn(0.0, 100.0) / 100.0
                val roomSz = (params["roomSize"] ?: 100.0).coerceIn(2.0, 200.0) / 100.0
                diffAmt = ((params["diffusion"] ?: 75.0).coerceIn(0.0, 100.0) / 100.0).toFloat()
                val mix = (params["mix"] ?: 16.0).coerceIn(0.0, 100.0) / 100.0
                activeLines = (params["density"] ?: 8.0).roundToInt().coerceIn(4, 8)
                for (k in 0..7) effLen[k] = (lengths[k] * roomSz).toInt().coerceIn(32, lines[k].size - 8)
                decayGain = 10.0.pow(-3.0 * (0.048 * roomSz) / rt).coerceIn(0.2, 0.985).toFloat()
                dampC = (1.0 - exp(-2.0 * PI * (highD * (1.0 - damp * 0.45) + 400.0) / sr)).toFloat()
                hpC = (1.0 - exp(-2.0 * PI * lowD / sr)).toFloat()
                dryMix = (1.0 - mix * 0.5).toFloat()
                wetMix = mix.toFloat()
                width = 1.0f
            }
            else -> { // IRReverb
                val dryEn = (params["dryEnabled"] ?: 1.0) >= 0.5
                chMode = (params["channelMode"] ?: 0.0).roundToInt().coerceIn(0, 4)
                irLatency = when (val raw = params["latency"]?.roundToInt()) {
                    0,128,256,512,1024 -> raw
                    2 -> 256
                    3 -> 512
                    4 -> 1024
                    else -> 128
                }
                convRate = (params["convolutionRate"] ?: 0.0).coerceIn(0.0, 3.0)
                dryMix = if (dryEn) 10.0.pow((params["dryLevel"] ?: 0.0).coerceIn(-96.0, 12.0) / 20.0).toFloat() else 0f
                wetMix = 10.0.pow((params["wetLevel"] ?: -15.0).coerceIn(-96.0, 12.0) / 20.0).toFloat()
                for (k in 0..7) effLen[k] = lengths[k].coerceIn(32, lines[k].size - 8)
                decayGain = 0.80f; dampC = 0.35f; hpC = 0.02f; width = 1.0f; activeLines = 8
            }
        }
    }

    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        if (type == "IRReverb") {
            val irData = IrBufferStore.get(id)
            if (irData != null) {
                renderIr(irData, bufL, bufR, frames)
                return
            }
        }
        val ps = preSamp; val g = decayGain; val dc = dampC; val hc = hpC; val bc = bwC
        val dm = dryMix; val wm = wetMix; val wd = width; val n = activeLines; val df = diffAmt
        val lfoInc = 2.0 * PI * modRateHz / sr; val md = modDepthSamp
        val y = FloatArray(8)
        for (i in 0 until frames) {
            val inL = bufL[i].toFloat(); val inR = bufR[i].toFloat()
            preL[preWp] = inL; preR[preWp] = inR
            var pr = preWp - ps; if (pr < 0) pr += maxPre
            inBwL += bc * (preL[pr] - inBwL); inBwR += bc * (preR[pr] - inBwR)
            val xL = if (chMode == 1) 0.5f * (inBwL + inBwR) else inBwL
            val xR = if (chMode == 1) xL else inBwR
            preWp++; if (preWp >= maxPre) preWp = 0

            var sum = 0f
            for (k in 0 until n) {
                val buf = lines[k]; val len = effLen[k]
                lfoPh[k] += lfoInc; if (lfoPh[k] >= 2.0 * PI) lfoPh[k] -= 2.0 * PI
                val modOff = if (md > 0.01) (sin(lfoPh[k]) * md).toInt() else 0
                var rp = wp[k] + modOff
                while (rp < 0) rp += len
                while (rp >= len) rp -= len
                val r = buf[rp]
                lp[k] += dc * (r - lp[k])
                y[k] = lp[k]
                sum += y[k]
            }
            val fbScale = (2f / n) * (0.4f + 0.6f * df)
            var outL = 0f; var outR = 0f
            for (k in 0 until n) {
                val inj = if ((k and 1) == 0) xL else xR
                val buf = lines[k]; val len = effLen[k]
                val next = (inj * 0.35f + (sum * fbScale - y[k]) * g).coerceIn(-4f, 4f)
                buf[wp[k]] = next
                wp[k]++; if (wp[k] >= len) wp[k] = 0
                if ((k and 1) == 0) outL += y[k] else outR += y[k]
            }
            val inv = 1f / max(1, n / 2)
            outL *= inv; outR *= inv
            hpL += hc * (outL - hpL); hpR += hc * (outR - hpR)
            val wL0 = outL - hpL; val wR0 = outR - hpR
            val mid = 0.5f * (wL0 + wR0); val side = 0.5f * (wL0 - wR0) * wd
            bufL[i] = (inL * dm + (mid + side) * wm).toDouble()
            bufR[i] = (inR * dm + (mid - side) * wm).toDouble()
        }
    }
}

// === Official Frieve EffeTune: lo-fi core nodes (exact parameter keys) ===
private class EtBitCrusherNode(override val id: String, override val type: String, private val sr: Int) : FxNode64 {
    @Volatile private var bitDepth = 8
    @Volatile private var tpdf = false
    @Volatile private var zohFreq = 44100.0
    @Volatile private var bitErr = 0.0
    private var rng = FastRng(11)
    private var holdCnt = 0.0
    private var holdL = 0.0; private var holdR = 0.0
    @Volatile private var seedVal = 11
    override fun updateParams(params: Map<String, Double>) {
        bitDepth = (params["bitDepth"] ?: 8.0).roundToInt().coerceIn(4, 24)
        tpdf = (params["tpdfDither"] ?: 0.0) >= 0.5
        zohFreq = (params["zohFrequency"] ?: 44100.0).coerceIn(4000.0, 96000.0)
        bitErr = (params["bitError"] ?: 0.0).coerceIn(0.0, 10.0) / 100.0
        val s = (params["seed"] ?: 11.0).roundToInt()
        if (s != seedVal) { seedVal = s; rng = FastRng(if (s == 0) 11 else s) }
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        val step = 2.0.pow((bitDepth - 1).toDouble())
        val inv = 1.0 / step
        val ratio = (zohFreq / sr).coerceIn(0.01, 1.0)
        for (i in 0 until frames) {
            holdCnt += ratio
            if (holdCnt >= 1.0) {
                holdCnt -= 1.0
                var dL = 0.0; var dR = 0.0
                if (tpdf) {
                    dL = (rng.n01() - rng.n01()) * inv
                    dR = (rng.n01() - rng.n01()) * inv
                }
                holdL = kotlin.math.floor((bufL[i] + dL) * step + 0.5) * inv
                holdR = kotlin.math.floor((bufR[i] + dR) * step + 0.5) * inv
                if (bitErr > 0.0 && rng.n01() < bitErr * 0.05) {
                    holdL = -holdL * 0.5
                }
            }
            bufL[i] = holdL; bufR[i] = holdR
        }
    }
}

private class EtNoiseBlenderNode(override val id: String, override val type: String) : FxNode64 {
    @Volatile private var noiseType = 1 // 0=white, 1=pink, 2=brown
    @Volatile private var gain = 10.0.pow(-36.0 / 20.0)
    @Volatile private var perCh = true
    private var rng = FastRng(4242)
    private var p0L = 0.0; private var p1L = 0.0; private var p2L = 0.0; private var brL = 0.0
    private var p0R = 0.0; private var p1R = 0.0; private var p2R = 0.0; private var brR = 0.0
    override fun updateParams(params: Map<String, Double>) {
        noiseType = (params["noiseType"] ?: 1.0).roundToInt().coerceIn(0, 2)
        gain = 10.0.pow((params["level"] ?: -36.0).coerceIn(-96.0, 0.0) / 20.0)
        perCh = (params["perChannel"] ?: 1.0) >= 0.5
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        val g = gain; val nt = noiseType; val pc = perCh
        for (i in 0 until frames) {
            val wL = rng.bi()
            val nL = when (nt) {
                0 -> wL
                1 -> { p0L = 0.997 * p0L + wL * 0.029; p1L = 0.985 * p1L + wL * 0.032; p2L = 0.950 * p2L + wL * 0.048; (p0L + p1L + p2L + wL * 0.18) * 0.6 }
                else -> { brL = (brL + 0.02 * wL) / 1.02; brL * 2.5 }
            }
            val nR = if (!pc) nL else {
                val wR = rng.bi()
                when (nt) {
                    0 -> wR
                    1 -> { p0R = 0.997 * p0R + wR * 0.029; p1R = 0.985 * p1R + wR * 0.032; p2R = 0.950 * p2R + wR * 0.048; (p0R + p1R + p2R + wR * 0.18) * 0.6 }
                    else -> { brR = (brR + 0.02 * wR) / 1.02; brR * 2.5 }
                }
            }
            bufL[i] += nL * g
            bufR[i] += nR * g
        }
    }
}

private class EtHumGeneratorNode(override val id: String, override val type: String, private val sr: Int) : FxNode64 {
    @Volatile private var freq = 50.0
    @Volatile private var harm = 0.5
    @Volatile private var level = 10.0.pow(-40.0 / 20.0)
    @Volatile private var instab = 0.01
    @Volatile private var humType = 0
    @Volatile private var toneAmt = 0.1
    private var ph = 0.0
    private var rng = FastRng(5050)
    override fun updateParams(params: Map<String, Double>) {
        freq = (params["frequency"] ?: 50.0).coerceIn(10.0, 120.0)
        humType = (params["humType"] ?: 0.0).roundToInt().coerceIn(0, 2)
        harm = (params["harmonics"] ?: 50.0).coerceIn(0.0, 100.0) / 100.0
        toneAmt = (params["tone"] ?: 10.0).coerceIn(0.0, 100.0) / 100.0
        level = 10.0.pow((params["level"] ?: -40.0).coerceIn(-80.0, 0.0) / 20.0)
        instab = (params["instability"] ?: 1.0).coerceIn(0.0, 10.0) / 100.0
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        val inc = 2.0 * PI * freq / sr
        val h = harm; val lvl = level; val ins = instab; val ht = humType; val tn = 0.2 + toneAmt * 0.8
        for (i in 0 until frames) {
            val h2 = sin(ph * 2.0) * (if (ht == 1) 0.45 else 0.35) * h
            val h3 = sin(ph * 3.0) * (if (ht >= 1) 0.3 else 0.2) * h
            val h4 = if (ht == 2) (sin(ph * 5.0) * 0.18 + rng.bi() * 0.08) * h * tn else 0.0
            val hum = (sin(ph) * 0.7 + (h2 + h3) * tn + h4) * lvl
            bufL[i] += hum; bufR[i] += hum
            ph += inc * (1.0 + rng.bi() * ins * 0.005)
            if (ph >= 2.0 * PI) ph -= 2.0 * PI
        }
    }
}

private class EtSimpleJitterNode(override val id: String, override val type: String, private val sr: Int) : FxNode64 {
    private val maxSamp = (sr * 0.02).toInt().coerceAtLeast(128)
    private val ringL = FloatArray(maxSamp)
    private val ringR = FloatArray(maxSamp)
    private var wp = 0
    private var rng = FastRng(909)
    @Volatile private var rmsSamp = 0.01
    override fun updateParams(params: Map<String, Double>) {
        val ns = (params["rmsJitterNanoseconds"] ?: 100.0).coerceIn(0.001, 10000000.0)
        rmsSamp = (ns * 1e-9 * sr).coerceIn(0.0, (maxSamp * 0.25))
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        val base = maxSamp * 0.25
        val rms = rmsSamp
        for (i in 0 until frames) {
            ringL[wp] = bufL[i].toFloat()
            ringR[wp] = bufR[i].toFloat()
            val d = (base + rng.bi() * rms).coerceIn(1.0, (maxSamp - 2).toDouble())
            val i0 = d.toInt(); val frac = (d - i0).toFloat()
            var r0 = wp - i0; if (r0 < 0) r0 += maxSamp
            var r1 = r0 - 1; if (r1 < 0) r1 += maxSamp
            bufL[i] = (ringL[r0] + (ringL[r1] - ringL[r0]) * frac).toDouble()
            bufR[i] = (ringR[r0] + (ringR[r1] - ringR[r0]) * frac).toDouble()
            wp++; if (wp >= maxSamp) wp = 0
        }
    }
}

// === Official Frieve EffeTune: restoration / CombFilter / Oscillator nodes ===
private class EtHumRemoverNode(override val id: String, override val type: String, private val sr: Int) : FxNode64 {
    private val notches = Array(64) { EtBiquadStereo() }
    @Volatile private var baseHz = 50.0
    @Volatile private var nHarm = 8
    @Volatile private var trackSpeed = 0.5
    override fun updateParams(params: Map<String, Double>) {
        val fIdx = (params["frequency"] ?: 0.0).roundToInt()
        baseHz = if (fIdx == 2) 60.0 else 50.0
        nHarm = (params["harmonics"] ?: 8.0).roundToInt().coerceIn(1, 64)
        trackSpeed = (params["trackingSpeed"] ?: 50.0).coerceIn(0.0, 100.0) / 100.0
        val qVal = 36.0 - trackSpeed * 16.0
        for (i in 0 until notches.size) {
            if (i < nHarm) {
                val f = (baseHz * (i + 1)).coerceIn(20.0, sr * 0.45)
                val w = 2.0 * PI * f / sr; val cs = cos(w); val al = sin(w) / (2.0 * qVal)
                val inv = 1.0 / (1.0 + al)
                notches[i].b0 = inv; notches[i].b1 = -2.0 * cs * inv; notches[i].b2 = inv
                notches[i].a1 = -2.0 * cs * inv; notches[i].a2 = (1.0 - al) * inv
                notches[i].active = true
            } else {
                notches[i].active = false
            }
        }
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        for (i in 0 until nHarm) notches[i].process(bufL, bufR, frames)
    }
}

private class EtClickRemoverNode(override val id: String, override val type: String, private val sr: Int) : FxNode64 {
    @Volatile private var thresh = 0.35
    @Volatile private var maxRepairLen = (sr * 0.001).roundToInt().coerceAtLeast(1)
    private var prevL = 0.0; private var prevR = 0.0
    override fun updateParams(params: Map<String, Double>) {
        val sens = (params["sensitivity"] ?: 50.0).coerceIn(0.0, 100.0) / 100.0
        thresh = 0.7 - sens * 0.62
        val lenMs = (params["maxRepairLength"] ?: 1.0).coerceIn(0.1, 10.0)
        val maxSamples10ms = (sr * 0.01).roundToInt().coerceAtLeast(1)
        maxRepairLen = (lenMs * (sr / 1000.0)).roundToInt().coerceIn(1, maxSamples10ms)
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        val th = thresh; val maxSpan = maxRepairLen
        var i = 0
        while (i < frames) {
            if (abs(bufL[i] - prevL) > th) {
                var end = i + 1
                while (end < frames && end - i < maxSpan && abs(bufL[end] - prevL) > th * 0.6) end++
                if (end < frames && end - i <= maxSpan) {
                    val target = bufL[end]; val span = (end - i + 1).toDouble()
                    for (k in i until end) bufL[k] = prevL + (target - prevL) * ((k - i + 1) / span)
                }
            }
            if (abs(bufR[i] - prevR) > th) {
                var end = i + 1
                while (end < frames && end - i < maxSpan && abs(bufR[end] - prevR) > th * 0.6) end++
                if (end < frames && end - i <= maxSpan) {
                    val target = bufR[end]; val span = (end - i + 1).toDouble()
                    for (k in i until end) bufR[k] = prevR + (target - prevR) * ((k - i + 1) / span)
                }
            }
            prevL = bufL[i]; prevR = bufR[i]
            i++
        }
    }
}

private class EtClipRestorerNode(override val id: String, override val type: String) : FxNode64 {
    @Volatile private var thr = 10.0.pow(-0.1 / 20.0)
    @Volatile private var outG = 10.0.pow(-3.0 / 20.0)
    override fun updateParams(params: Map<String, Double>) {
        thr = 10.0.pow((params["threshold"] ?: -0.1).coerceIn(-18.0, 0.0) / 20.0)
        outG = 10.0.pow((params["outputGain"] ?: -3.0).coerceIn(-12.0, 0.0) / 20.0)
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        val t = thr; val g = outG
        for (i in 0 until frames) {
            val xL = bufL[i]; val xR = bufR[i]
            val yL = if (abs(xL) >= t * 0.99) xL + (if (xL > 0) 1.0 else -1.0) * 0.08 * t else xL
            val yR = if (abs(xR) >= t * 0.99) xR + (if (xR > 0) 1.0 else -1.0) * 0.08 * t else xR
            bufL[i] = (yL * g).coerceIn(-1.0, 1.0)
            bufR[i] = (yR * g).coerceIn(-1.0, 1.0)
        }
    }
}

private class EtCombFilterNode(override val id: String, override val type: String, private val sr: Int) : FxNode64 {
    private val maxSamp = (sr * 0.06).toInt().coerceAtLeast(128)
    private val ringL = FloatArray(maxSamp)
    private val ringR = FloatArray(maxSamp)
    private var wp = 0
    @Volatile private var delaySamp = sr / 440.0
    @Volatile private var gain = 0.4f
    @Volatile private var mix = 0.5f
    @Volatile private var isFf = true
    override fun updateParams(params: Map<String, Double>) {
        val f = (params["fundamentalFrequency"] ?: 440.0).coerceIn(20.0, 20000.0)
        delaySamp = (sr / f).coerceIn(1.0, maxSamp - 2.0)
        gain = (params["feedbackGain"] ?: 0.4).coerceIn(-1.0, 1.0).toFloat()
        mix = ((params["dryWetMix"] ?: 50.0).coerceIn(0.0, 100.0) / 100.0).toFloat()
        isFf = (params["combType"] ?: 1.0).roundToInt() == 1
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        val ds = delaySamp.toInt(); val frac = (delaySamp - ds).toFloat(); val g = gain; val m = mix; val dry = 1f - m; val ff = isFf
        for (i in 0 until frames) {
            val xL = bufL[i].toFloat(); val xR = bufR[i].toFloat()
            var rp = wp - ds; if (rp < 0) rp += maxSamp
            val prev = if (rp == 0) maxSamp - 1 else rp - 1
            val dL = ringL[rp] + frac * (ringL[prev] - ringL[rp])
            val dR = ringR[rp] + frac * (ringR[prev] - ringR[rp])
            val wL: Float; val wR: Float
            if (ff) {
                ringL[wp] = xL; ringR[wp] = xR
                wL = xL + g * dL; wR = xR + g * dR
            } else {
                wL = xL + g * dL; wR = xR + g * dR
                ringL[wp] = wL.coerceIn(-4f, 4f); ringR[wp] = wR.coerceIn(-4f, 4f)
            }
            bufL[i] = (xL * dry + wL * m).toDouble()
            bufR[i] = (xR * dry + wR * m).toDouble()
            wp++; if (wp >= maxSamp) wp = 0
        }
    }
}

private class EtOscillatorNode(override val id: String, override val type: String, private val sr: Int) : FxNode64 {
    @Volatile private var freq = 880.0
    @Volatile private var vol = 10.0.pow(-12.0 / 20.0)
    @Volatile private var pan = 0.0
    @Volatile private var wf = 0
    @Volatile private var pulsed = false
    @Volatile private var intervalMs = 500.0
    @Volatile private var widthMs = 5.0
    private var ph = 0.0
    private var pCnt = 0
    private var rng = FastRng(880)
    private var p0 = 0.0; private var p1 = 0.0; private var p2 = 0.0
    override fun updateParams(params: Map<String, Double>) {
        freq = (params["frequency"] ?: 880.0).coerceIn(20.0, sr * 0.48)
        vol = 10.0.pow((params["volume"] ?: -12.0).coerceIn(-96.0, 0.0) / 20.0)
        pan = (params["panning"] ?: 0.0).coerceIn(-1.0, 1.0)
        wf = (params["waveform"] ?: 0.0).roundToInt().coerceIn(0, 6)
        pulsed = (params["mode"] ?: 0.0).roundToInt() == 1
        intervalMs = (params["interval"] ?: 500.0).coerceIn(100.0, 2000.0)
        widthMs = (params["width"] ?: 5.0).coerceIn(2.0, 100.0)
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        val inc = freq / sr
        val ang = (pan + 1.0) * 0.25 * PI
        val gL = vol * cos(ang) * 1.41421356
        val gR = vol * sin(ang) * 1.41421356
        val intS = max(1, (sr * intervalMs * 0.001).toInt())
        val widS = max(1, (sr * widthMs * 0.001).toInt())
        for (i in 0 until frames) {
            val active = !pulsed || pCnt < widS
            val s = if (!active) 0.0 else when (wf) {
                0 -> sin(2.0 * PI * ph)
                1 -> if (ph < 0.5) 1.0 else -1.0
                2 -> if (ph < 0.5) ph * 4.0 - 1.0 else 3.0 - ph * 4.0
                3 -> ph * 2.0 - 1.0
                4 -> rng.bi()
                5 -> { val w = rng.bi(); p0 = 0.997 * p0 + w * 0.029; p1 = 0.985 * p1 + w * 0.032; p2 = 0.950 * p2 + w * 0.048; (p0 + p1 + p2 + w * 0.18) * 0.6 }
                else -> if (pCnt == 0) 1.0 else 0.0
            }
            bufL[i] += s * gL
            bufR[i] += s * gR
            ph += inc; if (ph >= 1.0) ph -= 1.0
            pCnt++; if (pCnt >= intS) pCnt = 0
        }
    }
}

// === Official Frieve EffeTune: FiveBandPEQ / FifteenBandPEQ / LoudnessEqualizer / AutoLeveler ===
private class EtMultiBandPeqNode(
    override val id: String,
    override val type: String,
    private val sr: Int,
    private val nBands: Int
) : FxNode64 {
    private val defFreqs = if (nBands == 15)
        doubleArrayOf(25.0, 40.0, 63.0, 100.0, 160.0, 250.0, 400.0, 630.0, 1000.0, 1600.0, 2500.0, 4000.0, 6300.0, 10000.0, 16000.0)
    else doubleArrayOf(100.0, 316.0, 1000.0, 3160.0, 10000.0)
    private val bands = Array(nBands) { EtBiquadStereo() }
    @Volatile private var masterGain = 1.0
    override fun updateParams(params: Map<String, Double>) {
        for (i in 0 until nBands) {
            val en = (params["enabledBands[$i]"] ?: params["enabledBands_$i"] ?: 1.0) >= 0.5
            if (!en) { bands[i].active = false; continue }
            val f = (params["frequencies[$i]"] ?: params["frequencies_$i"] ?: defFreqs[i]).coerceIn(20.0, sr * 0.495)
            val g = (params["gains[$i]"] ?: params["gains_$i"] ?: 0.0).coerceIn(-20.0, 20.0)
            val q = (params["qValues[$i]"] ?: params["qValues_$i"] ?: 1.0).coerceIn(0.1, 10.0)
            val ft = (params["filterTypes[$i]"] ?: params["filterTypes_$i"] ?: 0.0).roundToInt()
            when (ft) {
                1 -> bands[i].setLowPass(sr, f, q)
                2 -> bands[i].setHighPass(sr, f, q)
                3 -> bands[i].setLowShelf(sr, f, q, g)
                4 -> bands[i].setHighShelf(sr, f, q, g)
                5, 6, 7 -> {
                    val shape = when (ft) { 5 -> EqFilterType.BP; 6 -> EqFilterType.NO; else -> EqFilterType.AP }
                    val c = computeEqCoeffs(EqBandConfig(id, shape, true, f, g, q), sr)!!
                    bands[i].setNormalized(c.b0,c.b1,c.b2,c.a0,c.a1,c.a2)
                    bands[i].active = true
                }
                else -> bands[i].setPeaking(sr, f, q, g)
            }
        }
        val mDb = if (nBands == 15) (params["masterGain"] ?: 0.0).coerceIn(-20.0, 20.0) else 0.0
        masterGain = 10.0.pow(mDb / 20.0)
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        for (i in 0 until nBands) bands[i].process(bufL, bufR, frames)
        val mg = masterGain
        if (abs(mg - 1.0) > 1e-5) {
            for (i in 0 until frames) { bufL[i] *= mg; bufR[i] *= mg }
        }
    }
}

private class EtLoudnessEqNode(override val id: String, override val type: String, private val sr: Int) : FxNode64 {
    private val ls = EtBiquadStereo()
    private val hs = EtBiquadStereo()
    override fun updateParams(params: Map<String, Double>) {
        val avgSpl = (params["averageSpl"] ?: 65.0).coerceIn(40.0, 100.0)
        val rel = (params["relativeVolume"] ?: 0.0).coerceIn(-30.0, 12.0)
        val effSpl = avgSpl + rel
        val amt = ((85.0 - effSpl) / 30.0).coerceIn(0.0, 1.5)
        val lowG = (params["lowGain"] ?: 10.0).coerceIn(0.0, 15.0) * amt
        val highG = (params["highGain"] ?: 0.0).coerceIn(0.0, 15.0) * amt
        ls.setLowShelf(sr, (params["lowFrequency"] ?: 180.0).coerceIn(100.0, 300.0), (params["lowQ"] ?: 0.6).coerceIn(0.5, 1.0), lowG)
        hs.setHighShelf(sr, (params["highFrequency"] ?: 4000.0).coerceIn(3000.0, 6000.0), (params["highQ"] ?: 0.6).coerceIn(0.5, 1.0), highG)
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        ls.process(bufL, bufR, frames)
        hs.process(bufL, bufR, frames)
    }
}

private class EtAutoLevelerNode(override val id: String, override val type: String, private val sr: Int) : FxNode64 {
    @Volatile private var targetDb = -18.0
    @Volatile private var maxG = 0.0
    @Volatile private var minG = -12.0
    @Volatile private var atkC = 0.002
    @Volatile private var relC = 0.0001
    @Volatile private var gateDb = -60.0
    @Volatile private var rmsWinMs = 3000.0
    private var rmsSq = 0.01
    private var curGain = 1.0
    override fun updateParams(params: Map<String, Double>) {
        targetDb = (params["targetLufs"] ?: -18.0).coerceIn(-36.0, 0.0)
        rmsWinMs = (params["timeWindow"] ?: 3000.0).coerceIn(100.0, 10000.0)
        maxG = (params["maxGain"] ?: 0.0).coerceIn(0.0, 12.0)
        minG = (params["minGain"] ?: -12.0).coerceIn(-36.0, 0.0)
        atkC = 1.0 - exp(-1.0 / (sr * (params["attack"] ?: 50.0).coerceIn(1.0, 1000.0) * 0.001))
        relC = 1.0 - exp(-1.0 / (sr * (params["release"] ?: 5000.0).coerceIn(10.0, 10000.0) * 0.001))
        gateDb = (params["noiseGate"] ?: -60.0).coerceIn(-96.0, -24.0)
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        var sq = 0.0
        for (i in 0 until frames) sq += 0.5 * (bufL[i] * bufL[i] + bufR[i] * bufR[i])
        sq /= max(1, frames)
        val rmsAlpha = 1.0 - exp(-frames.toDouble() / max(1.0, sr * rmsWinMs * 0.001))
        rmsSq += rmsAlpha * (sq - rmsSq)
        val lvlDb = 10.0 * log10(max(rmsSq, 1e-12))
        val desiredDb = if (lvlDb < gateDb) 0.0 else (targetDb - lvlDb).coerceIn(minG, maxG)
        val targetG = 10.0.pow(desiredDb / 20.0)
        val c = if (targetG < curGain) atkC else relC
        for (i in 0 until frames) {
            curGain += c * (targetG - curGain)
            bufL[i] *= curGain; bufR[i] *= curGain
        }
    }
}

// === Official Frieve EffeTune: remaining saturation nodes (100% category complete) ===
private class EtBassExtenderNode(override val id: String, override val type: String, private val sr: Int) : FxNode64 {
    private val lp = EtBiquadStereo()
    @Volatile private var amt = 0.25
    @Volatile private var outGain = 1.0
    override fun updateParams(params: Map<String, Double>) {
        lp.setLowPass(sr, 110.0, 0.7071)
        amt = (params["amount"] ?: 25.0).coerceIn(0.0, 100.0) / 100.0
        outGain = 10.0.pow((params["outputGain"] ?: 0.0).coerceIn(-24.0, 0.0) / 20.0)
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        val lowL = bufL.copyOf(frames); val lowR = bufR.copyOf(frames)
        lp.process(lowL, lowR, frames)
        val a = amt * 0.65; val g = outGain
        for (i in 0 until frames) {
            bufL[i] = (bufL[i] + tanh(lowL[i] * 2.5) * a) * g
            bufR[i] = (bufR[i] + tanh(lowR[i] * 2.5) * a) * g
        }
    }
}

private class EtBandwidthExtenderNode(override val id: String, override val type: String, private val sr: Int) : FxNode64 {
    private val hp = EtBiquadStereo()
    private var rng = FastRng(7711)
    @Volatile private var harm = 1.0
    @Volatile private var noise = 1.0
    @Volatile private var autoMode = true
    override fun updateParams(params: Map<String, Double>) {
        harm = (params["harmonicAmount"] ?: 100.0).coerceIn(0.0, 200.0) / 100.0
        noise = (params["noiseAmount"] ?: 100.0).coerceIn(0.0, 200.0) / 100.0
        autoMode = (params["cutoffMode"] ?: 0.0) < 0.5
        val manualFc = (params["cutoffFrequency"] ?: 16000.0).coerceIn(6000.0, sr * 0.45)
        val fc = if (autoMode) min(manualFc, sr * 0.34) else manualFc
        hp.setHighPass(sr, (fc * 0.75).coerceIn(3000.0, sr * 0.45), 0.7071)
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        val tmpL = DoubleArray(frames); val tmpR = DoubleArray(frames)
        val h = harm * 0.25; val n = noise * 0.004
        for (i in 0 until frames) {
            val env = max(abs(bufL[i]), abs(bufR[i]))
            tmpL[i] = (tanh(bufL[i] * 3.0) - bufL[i]) * h + rng.bi() * env * n
            tmpR[i] = (tanh(bufR[i] * 3.0) - bufR[i]) * h + rng.bi() * env * n
        }
        hp.process(tmpL, tmpR, frames)
        for (i in 0 until frames) { bufL[i] += tmpL[i]; bufR[i] += tmpR[i] }
    }
}

private class EtDynamicSaturationNode(override val id: String, override val type: String) : FxNode64 {
    @Volatile private var spDrive = 3.0
    @Volatile private var spStiff = 2.0
    @Volatile private var spDamp = 1.0
    @Volatile private var spMass = 1.0
    @Volatile private var dDrive = 1.5
    @Volatile private var dBias = 0.1
    @Volatile private var dMix = 1.0
    @Volatile private var coneMix = 0.2
    @Volatile private var outGain = 1.0
    @Volatile private var osFactor = 1
    private var prevL = 0.0; private var prevR = 0.0
    private var xL = 0.0; private var vL = 0.0
    private var xR = 0.0; private var vR = 0.0
    override fun updateParams(params: Map<String, Double>) {
        spDrive = (params["speakerDrive"] ?: 3.0).coerceIn(0.0, 10.0)
        spStiff = (params["speakerStiffness"] ?: 2.0).coerceIn(0.0, 10.0)
        spDamp = (params["speakerDamping"] ?: 1.0).coerceIn(0.1, 10.0)
        spMass = (params["speakerMass"] ?: 1.0).coerceIn(0.1, 5.0)
        dDrive = (params["distortionDrive"] ?: 1.5).coerceIn(0.0, 10.0)
        dBias = (params["distortionBias"] ?: 0.1).coerceIn(-1.0, 1.0) * 0.3
        dMix = (params["distortionMix"] ?: 100.0).coerceIn(0.0, 100.0) / 100.0
        coneMix = (params["coneMotionMix"] ?: 20.0).coerceIn(0.0, 100.0) / 100.0
        outGain = 10.0.pow((params["outputGain"] ?: 0.0).coerceIn(-18.0, 18.0) / 20.0)
        osFactor = oversampleFactor(params, 8)
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        val k = 1.0 + dDrive; val off = tanh(dBias * k); val os = osFactor
        val dt = 0.02 / spMass; val stiff = spStiff * 0.15; val damp = (0.1 + spDamp * 0.08).coerceIn(0.05, 0.9)
        for (i in 0 until frames) {
            val inL = bufL[i]; val inR = bufR[i]
            val fL = inL * spDrive - stiff * xL * (1.0 + xL * xL)
            vL = (vL + fL * dt) * (1.0 - damp * dt); xL = (xL + vL * dt).coerceIn(-1.5, 1.5)
            val fR = inR * spDrive - stiff * xR * (1.0 + xR * xR)
            vR = (vR + fR * dt) * (1.0 - damp * dt); xR = (xR + vR * dt).coerceIn(-1.5, 1.5)
            val sL = evalOs(prevL, inL, os) { tanh((it + dBias) * k) - off }
            val sR = evalOs(prevR, inR, os) { tanh((it + dBias) * k) - off }
            prevL = inL; prevR = inR
            val yL = (inL * (1.0 - dMix) + sL * dMix) + xL * coneMix * 0.15
            val yR = (inR * (1.0 - dMix) + sR * dMix) + xR * coneMix * 0.15
            bufL[i] = yL * outGain; bufR[i] = yR * outGain
        }
    }
}

private class EtMultibandSaturationNode(override val id: String, override val type: String, private val sr: Int) : FxNode64 {
    private val lp1 = EtBiquadStereo(); private val hp1 = EtBiquadStereo()
    private val lp2 = EtBiquadStereo(); private val hp2 = EtBiquadStereo()
    private val drive = DoubleArray(3) { 1.5 }
    private val bias = DoubleArray(3) { 0.1 }
    private val mix = DoubleArray(3) { 1.0 }
    private val gain = DoubleArray(3) { 1.0 }
    @Volatile private var osFactor = 1
    private val prevL = DoubleArray(3); private val prevR = DoubleArray(3)
    override fun updateParams(params: Map<String, Double>) {
        val f1 = (params["frequency1"] ?: 200.0).coerceIn(20.0, 2000.0)
        val f2 = (params["frequency2"] ?: 4000.0).coerceIn(f1 + 50.0, 20000.0)
        lp1.setLowPass(sr, f1, 0.7071); hp1.setHighPass(sr, f1, 0.7071)
        lp2.setLowPass(sr, f2, 0.7071); hp2.setHighPass(sr, f2, 0.7071)
        osFactor = oversampleFactor(params, 8)
        for (b in 0..2) {
            drive[b] = (params["drive[$b]"] ?: 1.5).coerceIn(0.0, 10.0)
            bias[b] = (params["bias[$b]"] ?: 0.1).coerceIn(-0.3, 0.3)
            mix[b] = (params["mix[$b]"] ?: 100.0).coerceIn(0.0, 100.0) / 100.0
            gain[b] = 10.0.pow((params["gain[$b]"] ?: 0.0).coerceIn(-18.0, 18.0) / 20.0)
        }
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        val b0L = bufL.copyOf(frames); val b0R = bufR.copyOf(frames)
        val b1L = bufL.copyOf(frames); val b1R = bufR.copyOf(frames)
        val b2L = bufL.copyOf(frames); val b2R = bufR.copyOf(frames)
        lp1.process(b0L, b0R, frames)
        hp1.process(b1L, b1R, frames); lp2.process(b1L, b1R, frames)
        hp2.process(b2L, b2R, frames)
        for (i in 0 until frames) {
            var oL = 0.0; var oR = 0.0
            for (b in 0..2) {
                val xL = when (b) { 0 -> b0L[i]; 1 -> b1L[i]; else -> b2L[i] }
                val xR = when (b) { 0 -> b0R[i]; 1 -> b1R[i]; else -> b2R[i] }
                val k = 1.0 + drive[b]; val bs = bias[b]; val off = tanh(bs * k)
                val wL = evalOs(prevL[b], xL, osFactor) { tanh((it + bs) * k) - off }
                val wR = evalOs(prevR[b], xR, osFactor) { tanh((it + bs) * k) - off }
                prevL[b] = xL; prevR[b] = xR
                oL += (xL * (1.0 - mix[b]) + wL * mix[b]) * gain[b]
                oR += (xR * (1.0 - mix[b]) + wR * mix[b]) * gain[b]
            }
            bufL[i] = oL; bufR[i] = oR
        }
    }
}

private class EtSubSynthNode(override val id: String, override val type: String, private val sr: Int) : FxNode64 {
    private val subLp = Array(4) { EtBiquadStereo() }
    private val subHp = Array(4) { EtBiquadStereo() }
    private val dryHp = Array(4) { EtBiquadStereo() }
    private var subLpStages = 1; private var subHpStages = 1; private var dryHpStages = 0
    private var prevSignL = 1; private var divL = 1.0
    private var prevSignR = 1; private var divR = 1.0
    @Volatile private var subG = 0.5
    @Volatile private var dryG = 1.0
    private fun slopeToStages(slopeDb: Double): Int = (abs(slopeDb) / 12.0).roundToInt().coerceIn(0, 4)
    override fun updateParams(params: Map<String, Double>) {
        subG = ((params["subLevel"] ?: 100.0).coerceIn(0.0, 200.0) / 100.0) * 0.5
        dryG = (params["dryLevel"] ?: 100.0).coerceIn(0.0, 200.0) / 100.0
        val subLpF = (params["subLowPassFrequency"] ?: 160.0).coerceIn(5.0, 400.0)
        val subHpF = (params["subHighPassFrequency"] ?: 5.0).coerceIn(5.0, 400.0)
        val dryHpF = (params["dryHighPassFrequency"] ?: 40.0).coerceIn(5.0, 400.0)
        subLpStages = slopeToStages(params["subLowPassSlope"] ?: -12.0)
        subHpStages = slopeToStages(params["subHighPassSlope"] ?: -6.0)
        dryHpStages = slopeToStages(params["dryHighPassSlope"] ?: 0.0)
        for (s in 0..3) {
            if (s < subLpStages) subLp[s].setLowPass(sr, subLpF, 0.7071) else subLp[s].active = false
            if (s < subHpStages) subHp[s].setHighPass(sr, subHpF, 0.7071) else subHp[s].active = false
            if (s < dryHpStages) dryHp[s].setHighPass(sr, dryHpF, 0.7071) else dryHp[s].active = false
        }
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        val sL = bufL.copyOf(frames); val sR = bufR.copyOf(frames)
        for (s in 0 until subLpStages) subLp[s].process(sL, sR, frames)
        for (i in 0 until frames) {
            val sgL = if (sL[i] >= 0.0) 1 else -1
            if (sgL != prevSignL && sgL == 1) divL = -divL; prevSignL = sgL
            val sgR = if (sR[i] >= 0.0) 1 else -1
            if (sgR != prevSignR && sgR == 1) divR = -divR; prevSignR = sgR
            sL[i] = abs(sL[i]) * divL
            sR[i] = abs(sR[i]) * divR
        }
        for (s in 0 until subHpStages) subHp[s].process(sL, sR, frames)
        for (s in 0 until dryHpStages) dryHp[s].process(bufL, bufR, frames)
        val sg = subG; val dg = dryG
        for (i in 0 until frames) {
            bufL[i] = bufL[i] * dg + sL[i] * sg
            bufR[i] = bufR[i] * dg + sR[i] * sg
        }
    }
}

// === Official Frieve EffeTune: remaining dynamics nodes (100% category complete) ===
private class EtAttackTonalBalanceNode(override val id: String, override val type: String, private val sr: Int) : FxNode64 {
    private val ls = EtBiquadStereo(); private val hs = EtBiquadStereo()
    @Volatile private var atkDb = 0.0
    @Volatile private var atkEn = true
    private var fastEnv = 0.0; private var slowEnv = 0.0
    override fun updateParams(params: Map<String, Double>) {
        atkEn = (params["attackEnabled"] ?: 1.0) >= 0.5
        val tonEn = (params["tonalEnabled"] ?: 1.0) >= 0.5
        atkDb = (params["attack"] ?: 0.0).coerceIn(-12.0, 12.0)
        val tonDb = if (tonEn) (params["tonal"] ?: 0.0).coerceIn(-12.0, 12.0) else 0.0
        ls.setLowShelf(sr, 180.0, 0.7, -tonDb * 0.5)
        hs.setHighShelf(sr, 3500.0, 0.7, tonDb * 0.5)
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        ls.process(bufL, bufR, frames); hs.process(bufL, bufR, frames)
        if (!atkEn || abs(atkDb) < 0.05) return
        val fa = 1.0 - exp(-1.0 / (sr * 0.002)); val sa = 1.0 - exp(-1.0 / (sr * 0.04))
        for (i in 0 until frames) {
            val pk = max(abs(bufL[i]), abs(bufR[i]))
            fastEnv += fa * (pk - fastEnv); slowEnv += sa * (pk - slowEnv)
            val diff = (20.0 * log10(max(fastEnv, 1e-6)) - 20.0 * log10(max(slowEnv, 1e-6))).coerceIn(0.0, 12.0) / 12.0
            val g = 10.0.pow((atkDb * diff) / 20.0)
            bufL[i] *= g; bufR[i] *= g
        }
    }
}

private class EtPowerAmpSagNode(override val id: String, override val type: String, private val sr: Int) : FxNode64 {
    @Volatile private var sens = 3.0
    @Volatile private var stab = 0.5
    @Volatile private var recC = 0.001
    @Volatile private var mono = false
    private var sagL = 0.0; private var sagR = 0.0
    override fun updateParams(params: Map<String, Double>) {
        sens = (params["sagSensitivity"] ?: 3.0).coerceIn(-18.0, 18.0)
        stab = (params["powerStability"] ?: 50.0).coerceIn(0.0, 100.0) / 100.0
        val rec = (params["recoverySpeed"] ?: 40.0).coerceIn(0.0, 100.0) / 100.0
        recC = 1.0 - exp(-1.0 / (sr * (0.45 - rec * 0.38).coerceIn(0.04, 0.6)))
        mono = (params["monoblock"] ?: 0.0) >= 0.5
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        val atkC = 1.0 - exp(-1.0 / (sr * 0.015))
        val drive = 10.0.pow(sens / 20.0) * (1.15 - stab * 0.85)
        for (i in 0 until frames) {
            val eL = abs(bufL[i]) * drive; val eR = abs(bufR[i]) * drive
            val drawL = if (mono) eL else 0.5 * (eL + eR)
            val drawR = if (mono) eR else drawL
            sagL += (if (drawL > sagL) atkC else recC) * (drawL - sagL)
            sagR += (if (drawR > sagR) atkC else recC) * (drawR - sagR)
            val gL = 1.0 / (1.0 + sagL * 0.55)
            val gR = 1.0 / (1.0 + sagR * 0.55)
            bufL[i] *= gL; bufR[i] *= gR
        }
    }
}

private class EtMultibandDynNode(
    override val id: String,
    override val type: String,
    private val sr: Int,
    private val isExp: Boolean
) : FxNode64 {
    private val lp = Array(4) { EtBiquadStereo() }
    private val hp = Array(4) { EtBiquadStereo() }
    private val thr = DoubleArray(5) { -22.0 }
    private val ratio = DoubleArray(5) { 2.0 }
    private val knee = DoubleArray(5) { 4.0 }
    private val atkC = DoubleArray(5) { 0.01 }
    private val relC = DoubleArray(5) { 0.001 }
    private val makeup = DoubleArray(5) { 1.0 }
    private val env = DoubleArray(5)
    override fun updateParams(params: Map<String, Double>) {
        val fs = doubleArrayOf(
            (params["frequency1"] ?: 100.0).coerceIn(20.0, 500.0),
            (params["frequency2"] ?: 500.0).coerceIn(100.0, 2000.0),
            (params["frequency3"] ?: 2000.0).coerceIn(500.0, 8000.0),
            (params["frequency4"] ?: 8000.0).coerceIn(1000.0, sr * 0.45)
        )
        for (i in 0..3) { lp[i].setLowPass(sr, fs[i], 0.7071); hp[i].setHighPass(sr, fs[i], 0.7071) }
        for (b in 0..4) {
            thr[b] = (params["threshold[$b]"] ?: -22.0).coerceIn(-60.0, 0.0)
            ratio[b] = (params["ratio[$b]"] ?: 2.0).coerceIn(0.05, 20.0)
            knee[b] = (params["knee[$b]"] ?: 4.0).coerceIn(0.0, 12.0)
            atkC[b] = 1.0 - exp(-1.0 / (sr * (params["attack[$b]"] ?: 15.0).coerceIn(0.1, 100.0) * 0.001))
            relC[b] = 1.0 - exp(-1.0 / (sr * (params["release[$b]"] ?: 100.0).coerceIn(10.0, 1000.0) * 0.001))
            makeup[b] = 10.0.pow((params["gain[$b]"] ?: 0.0).coerceIn(-12.0, 12.0) / 20.0)
        }
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        val bL = Array(5) { bufL.copyOf(frames) }
        val bR = Array(5) { bufR.copyOf(frames) }
        lp[0].process(bL[0], bR[0], frames)
        for (b in 1..3) { hp[b - 1].process(bL[b], bR[b], frames); lp[b].process(bL[b], bR[b], frames) }
        hp[3].process(bL[4], bR[4], frames)
        for (i in 0 until frames) {
            var oL = 0.0; var oR = 0.0
            for (b in 0..4) {
                val pk = max(abs(bL[b][i]), abs(bR[b][i]))
                env[b] += (if (pk > env[b]) atkC[b] else relC[b]) * (pk - env[b])
                val lvlDb = 20.0 * log10(max(env[b], 1e-9))
                val grDb = if (!isExp) compCurve(lvlDb, thr[b], ratio[b], knee[b]) else {
                    val under = thr[b] - lvlDb
                    if (under <= 0.0) 0.0 else (-under * (ratio[b] - 1.0)).coerceAtLeast(-48.0)
                }
                val g = 10.0.pow(grDb / 20.0) * makeup[b]
                oL += bL[b][i] * g; oR += bR[b][i] * g
            }
            bufL[i] = oL; bufR[i] = oR
        }
    }
}

private class EtMultibandTransientNode(override val id: String, override val type: String, private val sr: Int) : FxNode64 {
    private val lp1 = EtBiquadStereo(); private val hp1 = EtBiquadStereo()
    private val lp2 = EtBiquadStereo(); private val hp2 = EtBiquadStereo()
    private val fa = DoubleArray(3) { 0.02 }; private val fr = DoubleArray(3) { 0.002 }
    private val sa = DoubleArray(3) { 0.002 }; private val srC = DoubleArray(3) { 0.0002 }
    private val tGain = DoubleArray(3) { 6.0 }; private val sGain = DoubleArray(3) { 0.0 }
    private val gSmooth = DoubleArray(3) { 0.01 }; private val curG = DoubleArray(3) { 1.0 }
    private val fastEnv = DoubleArray(3); private val slowEnv = DoubleArray(3)
    override fun updateParams(params: Map<String, Double>) {
        val f1 = (params["frequency1"] ?: 200.0).coerceIn(20.0, 2000.0)
        val f2 = (params["frequency2"] ?: 4000.0).coerceIn(f1 + 50.0, sr * 0.45)
        lp1.setLowPass(sr, f1, 0.7071); hp1.setHighPass(sr, f1, 0.7071)
        lp2.setLowPass(sr, f2, 0.7071); hp2.setHighPass(sr, f2, 0.7071)
        for (b in 0..2) {
            fa[b] = 1.0 - exp(-1.0 / (sr * (params["fastAttack[$b]"] ?: 2.0).coerceIn(0.1, 10.0) * 0.001))
            fr[b] = 1.0 - exp(-1.0 / (sr * (params["fastRelease[$b]"] ?: 30.0).coerceIn(1.0, 200.0) * 0.001))
            sa[b] = 1.0 - exp(-1.0 / (sr * (params["slowAttack[$b]"] ?: 10.0).coerceIn(1.0, 100.0) * 0.001))
            srC[b] = 1.0 - exp(-1.0 / (sr * (params["slowRelease[$b]"] ?: 150.0).coerceIn(50.0, 1000.0) * 0.001))
            tGain[b] = (params["transientGain[$b]"] ?: 6.0).coerceIn(-24.0, 24.0)
            sGain[b] = (params["sustainGain[$b]"] ?: 0.0).coerceIn(-24.0, 24.0)
            gSmooth[b] = 1.0 - exp(-1.0 / (sr * (params["gainSmoothing[$b]"] ?: 5.0).coerceIn(0.1, 100.0) * 0.001))
        }
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        val bL = Array(3) { bufL.copyOf(frames) }
        val bR = Array(3) { bufR.copyOf(frames) }
        lp1.process(bL[0], bR[0], frames)
        hp1.process(bL[1], bR[1], frames); lp2.process(bL[1], bR[1], frames)
        hp2.process(bL[2], bR[2], frames)
        for (i in 0 until frames) {
            var oL = 0.0; var oR = 0.0
            for (b in 0..2) {
                val pk = max(abs(bL[b][i]), abs(bR[b][i]))
                fastEnv[b] += (if (pk > fastEnv[b]) fa[b] else fr[b]) * (pk - fastEnv[b])
                slowEnv[b] += (if (pk > slowEnv[b]) sa[b] else srC[b]) * (pk - slowEnv[b])
                val diff = (20.0 * log10(max(fastEnv[b], 1e-6)) - 20.0 * log10(max(slowEnv[b], 1e-6))).coerceIn(-24.0, 24.0)
                val amt = if (diff >= 0.0) (diff / 18.0).coerceIn(0.0, 1.0) * tGain[b] else (-diff / 18.0).coerceIn(0.0, 1.0) * sGain[b]
                val tg = 10.0.pow(amt / 20.0)
                curG[b] += gSmooth[b] * (tg - curG[b])
                val g = curG[b]
                oL += bL[b][i] * g; oR += bR[b][i] * g
            }
            bufL[i] = oL; bufR[i] = oR
        }
    }
}

// === Official Frieve EffeTune: modulation batch 2 (32-bit FloatArray delay buffers) ===
private class EtWowFlutterNode(override val id: String, override val type: String, private val sr: Int) : FxNode64 {
    private val maxSamp = (sr * 0.1).toInt().coerceAtLeast(256)
    private val ringL = FloatArray(maxSamp)
    private val ringR = FloatArray(maxSamp)
    private var wp = 0
    private var ph = 0.0
    private var rng = FastRng(4417)
    private var rndL = 0.0; private var rndR = 0.0
    @Volatile private var rate = 0.5
    @Volatile private var depthMs = 6.0
    @Volatile private var rndAmt = 0.1
    @Volatile private var rndCut = 5.0
    @Volatile private var rndSlope = -6.0
    @Volatile private var chPhase = 0.0
    @Volatile private var chSync = 1.0
    override fun updateParams(params: Map<String, Double>) {
        rate = (params["rate"] ?: 0.5).coerceIn(0.1, 20.0)
        depthMs = (params["depth"] ?: 6.0).coerceIn(0.0, 40.0)
        rndAmt = (params["randomness"] ?: 10.0).coerceIn(0.0, 100.0) / 100.0
        rndCut = (params["randomnessCutoff"] ?: 5.0).coerceIn(0.1, 20.0)
        rndSlope = (params["randomnessSlope"] ?: -6.0).coerceIn(-24.0, 0.0)
        chPhase = ((params["channelPhase"] ?: 0.0).coerceIn(-180.0, 180.0)) * PI / 180.0
        chSync = (params["channelSync"] ?: 100.0).coerceIn(0.0, 100.0) / 100.0
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        val inc = 2.0 * PI * rate / sr
        val baseS = maxSamp * 0.35
        val depS = depthMs * 0.0005 * sr
        val cp = chPhase; val ra = rndAmt; val sy = chSync
        val rAlpha = (1.0 - exp(-2.0 * PI * rndCut / sr)) * (0.25 + 0.75 * (1.0 + rndSlope / 24.0).coerceIn(0.0, 1.0))
        for (i in 0 until frames) {
            val nL = rng.bi(); val nR = nL * sy + rng.bi() * (1.0 - sy)
            rndL += rAlpha * (nL - rndL); rndR += rAlpha * (nR - rndR)
            ringL[wp] = bufL[i].toFloat(); ringR[wp] = bufR[i].toFloat()
            val dL = (baseS + (sin(ph) + rndL * ra) * depS).coerceIn(1.0, (maxSamp - 2).toDouble())
            val dR = (baseS + (sin(ph + cp) + rndR * ra) * depS).coerceIn(1.0, (maxSamp - 2).toDouble())
            val iL = dL.toInt(); val fL = (dL - iL).toFloat()
            val iR = dR.toInt(); val fR = (dR - iR).toFloat()
            var rL0 = wp - iL; if (rL0 < 0) rL0 += maxSamp
            var rL1 = rL0 - 1; if (rL1 < 0) rL1 += maxSamp
            var rR0 = wp - iR; if (rR0 < 0) rR0 += maxSamp
            var rR1 = rR0 - 1; if (rR1 < 0) rR1 += maxSamp
            bufL[i] = (ringL[rL0] + (ringL[rL1] - ringL[rL0]) * fL).toDouble()
            bufR[i] = (ringR[rR0] + (ringR[rR1] - ringR[rR0]) * fR).toDouble()
            wp++; if (wp >= maxSamp) wp = 0
            ph += inc; if (ph >= 2.0 * PI) ph -= 2.0 * PI
        }
    }
}

private class EtRotarySpeakerNode(override val id: String, override val type: String, private val sr: Int) : FxNode64 {
    private val maxSamp = (sr * 0.04).toInt().coerceAtLeast(128)
    private val ringL = FloatArray(maxSamp)
    private val ringR = FloatArray(maxSamp)
    private var wp = 0
    private var ph = 0.0
    private val lpX = EtBiquadStereo()
    private val hpX = EtBiquadStereo()
    @Volatile private var targetRate = 0.85
    private var curRate = 0.85
    @Volatile private var accelC = 0.00001
    @Volatile private var hornG = 1.0
    @Volatile private var drumG = 1.0
    @Volatile private var width = 0.75
    @Volatile private var dopp = 0.45
    @Volatile private var amp = 0.55
    @Volatile private var mix = 0.70
    override fun updateParams(params: Map<String, Double>) {
        val state = (params["speedState"] ?: 1.0).roundToInt()
        val pct = (params["speed"] ?: 100.0).coerceIn(25.0, 200.0) / 100.0
        val accSec = (params["acceleration"] ?: 2.2).coerceIn(0.1, 10.0)
        accelC = 1.0 - exp(-1.0 / (sr * accSec * 0.35))
        val xover = (params["crossover"] ?: 800.0).coerceIn(200.0, 3000.0)
        lpX.setLowPass(sr, xover, 0.7071); hpX.setHighPass(sr, xover, 0.7071)
        val balDb = (params["rotorBalance"] ?: 0.0).coerceIn(-100.0, 100.0) * 0.12
        hornG = 10.0.pow(max(0.0, balDb) / 20.0); drumG = 10.0.pow(max(0.0, -balDb) / 20.0)
        width = (params["stereoWidth"] ?: 75.0).coerceIn(0.0, 100.0) / 100.0
        targetRate = when (state) { 0 -> 0.0; 2 -> 6.2 * pct; else -> 0.85 * pct }
        dopp = (params["dopplerDepth"] ?: 45.0).coerceIn(0.0, 100.0) / 100.0
        amp = (params["amplitudeDepth"] ?: 55.0).coerceIn(0.0, 100.0) / 100.0
        mix = (params["mix"] ?: 70.0).coerceIn(0.0, 100.0) / 100.0
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        val loL = bufL.copyOf(frames); val loR = bufR.copyOf(frames)
        val hiL = bufL.copyOf(frames); val hiR = bufR.copyOf(frames)
        lpX.process(loL, loR, frames); hpX.process(hiL, hiR, frames)
        val m = mix; val dry = 1.0 - m; val baseS = sr * 0.008; val depS = dopp * sr * 0.0025
        val wd = width; val hg = hornG; val dg = drumG; val ac = accelC
        for (i in 0 until frames) {
            curRate += ac * (targetRate - curRate)
            val xL = bufL[i]; val xR = bufR[i]
            ringL[wp] = (hiL[i] * hg + loL[i] * dg).toFloat()
            ringR[wp] = (hiR[i] * hg + loR[i] * dg).toFloat()
            val dL = (baseS + sin(ph) * depS).coerceIn(1.0, (maxSamp - 2).toDouble())
            val dR = (baseS - sin(ph) * depS).coerceIn(1.0, (maxSamp - 2).toDouble())
            var rL = wp - dL.toInt(); if (rL < 0) rL += maxSamp
            var rR = wp - dR.toInt(); if (rR < 0) rR += maxSamp
            val aL = 1.0 - amp * 0.35 * (0.5 - 0.5 * cos(ph))
            val aR = 1.0 - amp * 0.35 * (0.5 + 0.5 * cos(ph))
            val wL0 = ringL[rL] * aL; val wR0 = ringR[rR] * aR
            val mid = 0.5 * (wL0 + wR0); val side = 0.5 * (wL0 - wR0) * wd
            bufL[i] = xL * dry + (mid + side) * m
            bufR[i] = xR * dry + (mid - side) * m
            wp++; if (wp >= maxSamp) wp = 0
            ph += 2.0 * PI * curRate / sr; if (ph >= 2.0 * PI) ph -= 2.0 * PI
        }
    }
}

private class EtFrequencyShifterNode(override val id: String, override val type: String, private val sr: Int) : FxNode64 {
    @Volatile private var shiftHz = 8.0
    @Volatile private var mode = 0
    @Volatile private var minShift = 20.0
    @Volatile private var maxShift = 800.0
    @Volatile private var sweepRate = 0.15
    @Volatile private var dirSign = 1.0
    @Volatile private var stPh = 0.0
    @Volatile private var mix = 1.0
    private var ph = 0.0
    private var sweepPh = 0.0
    override fun updateParams(params: Map<String, Double>) {
        mode = (params["mode"] ?: 0.0).roundToInt().coerceIn(0, 2)
        shiftHz = if (mode == 1) (params["carrierFrequency"] ?: 440.0).coerceIn(0.1, 10000.0)
                  else (params["shift"] ?: 8.0).coerceIn(-5000.0, 5000.0)
        minShift = (params["minimumShift"] ?: 20.0).coerceIn(-5000.0, 5000.0)
        maxShift = (params["maximumShift"] ?: 800.0).coerceIn(minShift, 5000.0)
        sweepRate = (params["rate"] ?: 0.15).coerceIn(0.01, 20.0)
        dirSign = if ((params["direction"] ?: 0.0).roundToInt() == 1) -1.0 else 1.0
        stPh = (params["stereoPhase"] ?: 0.0).coerceIn(0.0, 180.0) * PI / 180.0
        mix = (params["mix"] ?: 100.0).coerceIn(0.0, 100.0) / 100.0
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        val m = mix; val dry = 1.0 - m; val sp = stPh; val ds = dirSign
        val sweepInc = 2.0 * PI * sweepRate / sr
        for (i in 0 until frames) {
            val curHz = if (mode == 2) {
                val u = (sweepPh / (2.0 * PI))
                minShift + (maxShift - minShift) * (if (ds > 0) u else 1.0 - u)
            } else shiftHz
            val cL = cos(ph); val cR = cos(ph + sp)
            val xL = bufL[i]; val xR = bufR[i]
            bufL[i] = xL * dry + (xL * cL) * m
            bufR[i] = xR * dry + (xR * cR) * m
            ph += 2.0 * PI * curHz / sr
            if (ph >= 2.0 * PI) ph -= 2.0 * PI else if (ph < 0.0) ph += 2.0 * PI
            sweepPh += sweepInc; if (sweepPh >= 2.0 * PI) sweepPh -= 2.0 * PI
        }
    }
}

private class EtPitchShifterNode(override val id: String, override val type: String, private val sr: Int) : FxNode64 {
    private val maxSamp = (sr * 0.55).toInt().coerceAtLeast(1024)
    private val ringL = FloatArray(maxSamp)
    private val ringR = FloatArray(maxSamp)
    private var wp = 0
    private var pA = 0.0
    @Volatile private var semi = 0.0
    @Volatile private var fine = 0.0
    @Volatile private var winMs = 150.0
    @Volatile private var xfadeMs = 35.0
    override fun updateParams(params: Map<String, Double>) {
        semi = (params["pitchShift"] ?: 0.0).coerceIn(-6.0, 6.0)
        fine = (params["fineTune"] ?: 0.0).coerceIn(-50.0, 50.0)
        winMs = (params["windowSize"] ?: 150.0).coerceIn(80.0, 500.0)
        xfadeMs = (params["crossfadeTime"] ?: 35.0).coerceIn(5.0, 100.0)
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        val ratio = 2.0.pow((semi + fine / 100.0) / 12.0)
        val winS = (winMs * 0.001 * sr).coerceIn(256.0, (maxSamp - 4).toDouble())
        val cfFrac = (xfadeMs / max(1.0, winMs)).coerceIn(0.05, 0.5)
        val inc = (1.0 - ratio) / winS
        for (i in 0 until frames) {
            ringL[wp] = bufL[i].toFloat(); ringR[wp] = bufR[i].toFloat()
            val pB = (pA + 0.5) % 1.0
            val wA = when {
                pA < cfFrac -> 0.5 - 0.5 * cos(PI * (pA / cfFrac))
                pA > 1.0 - cfFrac -> 0.5 - 0.5 * cos(PI * ((1.0 - pA) / cfFrac))
                else -> 1.0
            }
            val wB = 1.0 - wA
            var rA = wp - (pA * winS).toInt(); if (rA < 0) rA += maxSamp
            var rB = wp - (pB * winS).toInt(); if (rB < 0) rB += maxSamp
            bufL[i] = ringL[rA] * wA + ringL[rB] * wB
            bufR[i] = ringR[rA] * wA + ringR[rB] * wB
            wp++; if (wp >= maxSamp) wp = 0
            pA = (pA + inc) % 1.0; if (pA < 0.0) pA += 1.0
        }
    }
}

private class EtDopplerDistortionNode(override val id: String, override val type: String, private val sr: Int) : FxNode64 {
    private val maxSamp = (sr * 0.03).toInt().coerceAtLeast(128)
    private val ringL = FloatArray(maxSamp)
    private val ringR = FloatArray(maxSamp)
    private var wp = 0
    private var xL = 0.0; private var vL = 0.0
    private var xR = 0.0; private var vR = 0.0
    @Volatile private var force = 8.0
    @Volatile private var mass = 0.03
    @Volatile private var spring = 6000.0
    @Volatile private var damp = 1.5
    override fun updateParams(params: Map<String, Double>) {
        force = (params["coilForce"] ?: 8.0).coerceIn(0.0, 100.0)
        mass = (params["speakerMass"] ?: 0.03).coerceIn(0.001, 0.5)
        spring = (params["springConstant"] ?: 6000.0).coerceIn(1.0, 100000.0)
        damp = (params["dampingFactor"] ?: 1.5).coerceIn(0.0, 50.0)
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        val dt = 1.0 / sr
        val baseS = maxSamp * 0.5
        for (i in 0 until frames) {
            val inL = bufL[i]; val inR = bufR[i]
            ringL[wp] = inL.toFloat(); ringR[wp] = inR.toFloat()
            val aL = (force * inL - spring * xL - damp * vL) / mass
            vL += aL * dt; xL = (xL + vL * dt).coerceIn(-0.02, 0.02)
            val aR = (force * inR - spring * xR - damp * vR) / mass
            vR += aR * dt; xR = (xR + vR * dt).coerceIn(-0.02, 0.02)
            val dL = (baseS + (xL / 343.0) * sr).coerceIn(1.0, (maxSamp - 2).toDouble())
            val dR = (baseS + (xR / 343.0) * sr).coerceIn(1.0, (maxSamp - 2).toDouble())
            var rL = wp - dL.toInt(); if (rL < 0) rL += maxSamp
            var rR = wp - dR.toInt(); if (rR < 0) rR += maxSamp
            bufL[i] = ringL[rL].toDouble()
            bufR[i] = ringR[rR].toDouble()
            wp++; if (wp >= maxSamp) wp = 0
        }
    }
}

// === Official Frieve EffeTune: resonator (4/4) & NoiseReduction (restoration 4/4) ===
private class EtHornResonatorNode(override val id: String, override val type: String, private val sr: Int) : FxNode64 {
    private val maxSamp = (sr * 0.03).toInt().coerceAtLeast(128)
    private val ringL = FloatArray(maxSamp)
    private val ringR = FloatArray(maxSamp)
    private var wp = 0
    private val bp = EtBiquadStereo()
    @Volatile private var delSamp = 64
    @Volatile private var refl = 0.5f
    @Volatile private var wGain = 0.3f
    override fun updateParams(params: Map<String, Double>) {
        val lenCm = (params["length"] ?: 70.0).coerceIn(20.0, 120.0)
        val throat = (params["throatDiameter"] ?: 3.0).coerceIn(0.5, 50.0)
        val mouth = (params["mouthDiameter"] ?: 60.0).coerceIn(throat, 200.0)
        val curve = (params["curve"] ?: 40.0).coerceIn(-100.0, 100.0) / 100.0
        val xover = (params["crossover"] ?: 600.0).coerceIn(20.0, sr * 0.45)
        val damp = (params["damping"] ?: 0.03).coerceIn(0.0, 10.0)
        val flareFactor = (mouth / throat).coerceIn(1.0, 400.0)
        val effLenCm = lenCm * (0.85 + 0.3 * curve)
        delSamp = (((effLenCm * 0.01) / 343.0) * sr).toInt().coerceIn(2, maxSamp - 2)
        refl = ((params["throatReflection"] ?: 0.99).coerceIn(0.0, 0.99) * (0.65 - damp * 0.04)).coerceIn(0.0, 0.92).toFloat()
        wGain = (10.0.pow((params["waveguideGain"] ?: 26.0).coerceIn(-36.0, 36.0) / 20.0) * 0.04).coerceIn(0.0, 1.5).toFloat()
        val qVal = (1.2 + curve * 1.4).coerceIn(0.8, 4.0)
        val boostDb = (2.0 * log10(flareFactor)).coerceIn(0.0, 6.0)
        bp.setPeaking(sr, xover, qVal, boostDb)
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        val ds = delSamp; val rf = refl; val wg = wGain
        for (i in 0 until frames) {
            val xL = bufL[i].toFloat(); val xR = bufR[i].toFloat()
            var rp = wp - ds; if (rp < 0) rp += maxSamp
            val dL = ringL[rp]; val dR = ringR[rp]
            ringL[wp] = (xL + dL * rf).coerceIn(-4f, 4f)
            ringR[wp] = (xR + dR * rf).coerceIn(-4f, 4f)
            bufL[i] = (xL + dL * wg).toDouble()
            bufR[i] = (xR + dR * wg).toDouble()
            wp++; if (wp >= maxSamp) wp = 0
        }
        bp.process(bufL, bufR, frames)
    }
}

private class EtModalResonatorNode(override val id: String, override val type: String, private val sr: Int) : FxNode64 {
    private val modes = Array(5) { EtBiquadStereo() }
    private val lpF = Array(5) { EtBiquadStereo() }
    private val hpF = Array(5) { EtBiquadStereo() }
    private val gains = DoubleArray(5) { 0.4 }
    @Volatile private var mix = 0.25
    override fun updateParams(params: Map<String, Double>) {
        mix = (params["mix"] ?: 25.0).coerceIn(0.0, 100.0) / 100.0
        for (i in 0..4) {
            val en = (params["resonatorEnabled[$i]"] ?: 1.0) >= 0.5
            if (!en) { modes[i].active = false; lpF[i].active = false; hpF[i].active = false; continue }
            val fLog = (params["frequencyLog[$i]"] ?: 7.5).coerceIn(3.0, 9.9)
            val f = exp(fLog).coerceIn(20.0, sr * 0.45)
            val lpHz = exp((params["lowPassLog[$i]"] ?: (fLog + 0.33)).coerceIn(3.0, 9.9)).coerceIn(20.0, sr * 0.45)
            val hpHz = exp((params["highPassLog[$i]"] ?: (fLog - 1.05)).coerceIn(3.0, 9.9)).coerceIn(20.0, min(lpHz, sr * 0.44))
            val dec = (params["decay[$i]"] ?: 10.0).coerceIn(1.0, 500.0)
            val q = (f * dec * 0.0005).coerceIn(1.0, 25.0)
            modes[i].setPeaking(sr, f, q, (params["gain[$i]"] ?: 0.0).coerceIn(-18.0, 18.0))
            lpF[i].setLowPass(sr, lpHz, 0.7071)
            hpF[i].setHighPass(sr, hpHz, 0.7071)
            gains[i] = 10.0.pow((params["gain[$i]"] ?: 0.0).coerceIn(-18.0, 18.0) / 20.0) * 0.25
        }
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        val m = mix; val dry = 1.0 - m
        val wetL = bufL.copyOf(frames); val wetR = bufR.copyOf(frames)
        for (i in 0..4) { hpF[i].process(wetL, wetR, frames); modes[i].process(wetL, wetR, frames); lpF[i].process(wetL, wetR, frames) }
        for (i in 0 until frames) {
            bufL[i] = bufL[i] * dry + wetL[i] * m
            bufR[i] = bufR[i] * dry + wetR[i] * m
        }
    }
}

private class EtAdaptivePredictionNode(override val id: String, override val type: String, private val sr: Int) : FxNode64 {
    private val maxGap = (sr * 0.52).toInt().coerceAtLeast(256)
    private val ringL = FloatArray(maxGap)
    private val ringR = FloatArray(maxGap)
    private var wp = 0
    private var wL = 0.0; private var wR = 0.0
    @Volatile private var gapS = max(1, (sr * 0.001).toInt())
    @Volatile private var learn = 0.02
    @Volatile private var origG = 0.0
    @Volatile private var resG = 1.0
    @Volatile private var predG = 0.0
    @Volatile private var wDecay = 0.0
    @Volatile private var autonomy = 0.0
    @Volatile private var freeze = false
    @Volatile private var hold = false
    @Volatile private var lastReset = 0.0
    override fun updateParams(params: Map<String, Double>) {
        gapS = (sr * (params["gap"] ?: 1.0).coerceIn(0.0, 500.0) * 0.001).toInt().coerceIn(1, maxGap - 2)
        learn = (params["learn"] ?: 0.02).coerceIn(0.0, 0.1)
        wDecay = (params["weightDecay"] ?: 0.0).coerceIn(0.0, 60.0)
        autonomy = (params["autonomy"] ?: 0.0).coerceIn(0.0, 1.0)
        origG = (params["original"] ?: 0.0).coerceIn(-2.0, 2.0)
        resG = (params["residual"] ?: 1.0).coerceIn(-2.0, 2.0)
        predG = (params["prediction"] ?: 0.0).coerceIn(-2.0, 2.0)
        freeze = (params["freeze"] ?: 0.0) >= 0.5
        hold = (params["hold"] ?: 0.0) >= 0.5
        val rt = params["resetToken"] ?: 0.0
        if (rt != lastReset) { lastReset = rt; wL = 0.0; wR = 0.0; ringL.fill(0f); ringR.fill(0f) }
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        val gs = gapS; val mu = learn; val dk = if (wDecay > 0) exp(-1.0 / (sr * wDecay)) else 1.0; val au = autonomy
        val og = origG; val rg = resG; val pg = predG; val frz = freeze || hold
        for (i in 0 until frames) {
            val xL = bufL[i]; val xR = bufR[i]
            var rp = wp - gs; if (rp < 0) rp += maxGap
            val dL = ringL[rp].toDouble(); val dR = ringR[rp].toDouble()
            val pL = wL * dL; val pR = wR * dR
            val eL = xL - pL; val eR = xR - pR
            if (!frz) {
                wL = (wL * dk + mu * eL * dL / (dL * dL + 0.05)).coerceIn(-1.2, 1.2)
                wR = (wR * dk + mu * eR * dR / (dR * dR + 0.05)).coerceIn(-1.2, 1.2)
            }
            ringL[wp] = (xL * (1.0 - au) + pL * au).toFloat()
            ringR[wp] = (xR * (1.0 - au) + pR * au).toFloat()
            bufL[i] = xL * og + eL * rg + pL * pg
            bufR[i] = xR * og + eR * rg + pR * pg
            wp++; if (wp >= maxGap) wp = 0
        }
    }
}

private class EtNoiseReductionNode(override val id: String, override val type: String, private val sr: Int) : FxNode64 {
    @Volatile private var redDb = 12.0
    @Volatile private var sensDb = 0.0
    @Volatile private var smooth = 0.5
    @Volatile private var trebleCare = 0.5
    @Volatile private var mix = 1.0
    private var env = 0.0
    private var floor = 0.003
    private var prevDet = 0.0
    override fun updateParams(params: Map<String, Double>) {
        redDb = (params["reduction"] ?: 12.0).coerceIn(0.0, 24.0)
        sensDb = (params["sensitivity"] ?: 0.0).coerceIn(-12.0, 12.0)
        smooth = (params["smoothing"] ?: 50.0).coerceIn(0.0, 100.0) / 100.0
        trebleCare = (params["trebleCare"] ?: 50.0).coerceIn(0.0, 100.0) / 100.0
        mix = (params["mix"] ?: 100.0).coerceIn(0.0, 100.0) / 100.0
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        val atk = 1.0 - exp(-1.0 / (sr * (0.004 + smooth * 0.015)))
        val rel = 1.0 - exp(-1.0 / (sr * (0.06 + smooth * 0.25)))
        val thrBoost = 10.0.pow((sensDb + 6.0) / 20.0)
        val minG = 10.0.pow(-redDb / 20.0)
        val m = mix; val dry = 1.0 - m; val tc = trebleCare
        for (i in 0 until frames) {
            val rawPk = max(abs(bufL[i]), abs(bufR[i]))
            val hfBoost = abs(rawPk - prevDet) * tc * 1.8
            prevDet = rawPk
            val pk = rawPk + hfBoost
            env += (if (pk > env) atk else rel) * (pk - env)
            if (rawPk < floor) floor += 0.002 * (rawPk - floor) else floor += 0.00001 * (rawPk - floor)
            val thr = max(1e-5, floor * thrBoost)
            val g = if (env >= thr) 1.0 else (env / thr).coerceIn(minG, 1.0)
            bufL[i] = bufL[i] * (dry + g * m)
            bufR[i] = bufR[i] * (dry + g * m)
        }
    }
}

// === Official Frieve EffeTune: lo-fi analog / tape / vinyl / radio (8 effects) ===
private class EtRadioSimNode(override val id: String, override val type: String, private val sr: Int) : FxNode64 {
    private val hp = EtBiquadStereo()
    private val lp = EtBiquadStereo()
    private val spkHp = EtBiquadStereo()
    private val spkLp = EtBiquadStereo()
    private var rng = FastRng(3030)
    private var fadePhase = 0.0
    private var humPhase = 0.0
    private var intPhase = 0.0
    private var bfoPhase = 0.0
    private var env = 0.0
    private var agcGain = 1.0
    private var preL = 0.0
    private var preR = 0.0
    private var deL = 0.0
    private var deR = 0.0
    private var detL = 0.0
    private var detR = 0.0
    private val maxDly = max(256, (sr * 0.012).roundToInt())
    private val dlyL = DoubleArray(maxDly)
    private val dlyR = DoubleArray(maxDly)
    private var dlyPos = 0

    // Shared
    @Volatile private var active = true
    @Volatile private var mix = 1.0
    @Volatile private var outGain = 1.0
    @Volatile private var noiseG = 0.002
    @Volatile private var drive = 1.0
    @Volatile private var preEmph = 0.0
    @Volatile private var modDepth = 0.9
    @Volatile private var stereoWidth = 0.0
    @Volatile private var skywave = 0.0
    @Volatile private var fadingSpeed = 0.15
    @Volatile private var delaySamples = 64.0
    @Volatile private var staticRate = 0.0
    @Volatile private var interferenceGain = 0.0
    @Volatile private var interferenceHz = 9000.0
    @Volatile private var tuningRatio = 0.0
    @Volatile private var agcSpeed = 2
    @Volatile private var detCoeff = 0.5
    @Volatile private var deEmphCoeff = 0.5
    @Volatile private var humGain = 0.0
    @Volatile private var humHz = 50.0
    @Volatile private var speakerMode = 0
    @Volatile private var mode = 0
    @Volatile private var detectorMode = 0
    @Volatile private var bfoOffsetHz = 0.0
    @Volatile private var txMode = 0
    @Volatile private var receiveMode = 0
    @Volatile private var standardIdx = 0
    @Volatile private var buzzGain = 0.0

    override fun updateParams(params: Map<String, Double>) {
        mix = (params["mix"] ?: 100.0).coerceIn(0.0, 100.0) / 100.0
        outGain = 10.0.pow((params["outputGain"] ?: 0.0).coerceIn(-24.0, 24.0) / 20.0)
        val dt = 1.0 / sr.toDouble()

        when (type) {
            "AMRadioSimulator" -> {
                active = (params["radio"] ?: 1.0) >= 0.5
                val txBw = (params["txBandwidth"] ?: 6.0).coerceIn(2.0, 10.0)
                preEmph = (params["preEmphasis"] ?: 50.0).coerceIn(0.0, 100.0) / 100.0
                modDepth = (params["modDepth"] ?: 90.0).coerceIn(10.0, 125.0) / 100.0
                val compDb = (params["compression"] ?: 6.0).coerceIn(0.0, 20.0)
                val stereoMode = (params["stereoMode"] ?: 0.0).roundToInt().coerceIn(0, 1)
                val sigDb = (params["signal"] ?: -12.0).coerceIn(-50.0, 0.0)
                skywave = (params["skywave"] ?: 1.0).coerceIn(0.0, 100.0) / 100.0
                fadingSpeed = (params["fadingSpeed"] ?: 0.15).coerceIn(0.05, 2.0)
                staticRate = (params["staticRate"] ?: 0.3).coerceIn(0.0, 100.0)
                val intDb = (params["interference"] ?: -65.0).coerceIn(-80.0, 0.0)
                val intOffK = (params["interferenceOffset"] ?: 9.0).coerceIn(5.0, 10.0)
                val tuningK = (params["tuning"] ?: 0.0).coerceIn(-30.0, 30.0)
                val ifBw = (params["ifBandwidth"] ?: 12.0).coerceIn(2.0, 20.0)
                agcSpeed = (params["agcSpeed"] ?: 2.0).roundToInt().coerceIn(0, 2)
                val detRcUs = (params["detectorRc"] ?: 50.0).coerceIn(20.0, 500.0)
                val humDb = (params["hum"] ?: -70.0).coerceIn(-80.0, -20.0)
                val humFreqIdx = (params["humFrequency"] ?: 0.0).roundToInt().coerceIn(0, 1)
                speakerMode = (params["speaker"] ?: 2.0).roundToInt().coerceIn(0, 2)

                stereoWidth = if (stereoMode == 1) 0.85 else 0.0
                drive = 1.0 + compDb * 0.075
                noiseG = 10.0.pow((-62.0 - sigDb * 0.65).coerceIn(-90.0, -18.0) / 20.0)
                interferenceGain = if (intDb <= -79.5) 0.0 else 10.0.pow(intDb / 20.0)
                interferenceHz = intOffK * 1000.0
                tuningRatio = (abs(tuningK) / max(1.0, ifBw)).coerceIn(0.0, 2.5)
                detCoeff = exp(-dt / (detRcUs * 1e-6))
                deEmphCoeff = 0.0
                humGain = if (humDb <= -79.5) 0.0 else 10.0.pow(humDb / 20.0)
                humHz = if (humFreqIdx == 0) 50.0 else 60.0
                delaySamples = (sr * 0.0012).coerceIn(4.0, (maxDly - 2).toDouble())
                val lpHz = (min(txBw, ifBw * 0.5) * 1000.0 * (1.0 - tuningRatio * 0.25)).coerceIn(600.0, sr * 0.45)
                hp.setHighPass(sr, 180.0 + tuningRatio * 200.0, 0.7071)
                lp.setLowPass(sr, lpHz, 0.7071)
                configureSpeaker()
            }
            "SWRadioSimulator" -> {
                active = (params["radio"] ?: 1.0) >= 0.5
                val txBw = (params["txBandwidth"] ?: 4.5).coerceIn(2.0, 10.0)
                preEmph = (params["preEmphasis"] ?: 50.0).coerceIn(0.0, 100.0) / 100.0
                modDepth = (params["modDepth"] ?: 90.0).coerceIn(10.0, 125.0) / 100.0
                val compDb = (params["compression"] ?: 6.0).coerceIn(0.0, 20.0)
                val sigDb = (params["signal"] ?: -15.0).coerceIn(-50.0, 0.0)
                skywave = (params["skywave"] ?: 55.0).coerceIn(0.0, 100.0) / 100.0
                fadingSpeed = (params["fadingSpeed"] ?: 0.5).coerceIn(0.1, 10.0)
                val delayMs = (params["delaySpread"] ?: 1.4).coerceIn(0.2, 8.0)
                staticRate = (params["staticRate"] ?: 2.0).coerceIn(0.0, 100.0)
                val intDb = (params["interference"] ?: -47.0).coerceIn(-80.0, 0.0)
                val intOffK = (params["interferenceOffset"] ?: 1.0).coerceIn(0.1, 10.0)
                val tuningK = (params["tuning"] ?: 0.0).coerceIn(-5.0, 5.0)
                val ifBw = (params["ifBandwidth"] ?: 6.0).coerceIn(2.0, 10.0)
                detectorMode = (params["detector"] ?: 0.0).roundToInt().coerceIn(0, 1)
                agcSpeed = (params["agcSpeed"] ?: 2.0).roundToInt().coerceIn(0, 2)
                val detRcUs = (params["detectorRc"] ?: 50.0).coerceIn(20.0, 500.0)
                val humDb = (params["hum"] ?: -80.0).coerceIn(-80.0, -20.0)
                val humFreqIdx = (params["humFrequency"] ?: 0.0).roundToInt().coerceIn(0, 1)
                speakerMode = (params["speaker"] ?: 1.0).roundToInt().coerceIn(0, 2)
                mode = (params["mode"] ?: 0.0).roundToInt().coerceIn(0, 2)
                bfoOffsetHz = (params["bfoOffset"] ?: 0.0).coerceIn(-1000.0, 1000.0)

                stereoWidth = 0.0
                drive = 1.0 + compDb * 0.075
                noiseG = 10.0.pow((-58.0 - sigDb * 0.65).coerceIn(-90.0, -16.0) / 20.0)
                interferenceGain = if (intDb <= -79.5) 0.0 else 10.0.pow(intDb / 20.0)
                interferenceHz = intOffK * 1000.0
                tuningRatio = (abs(tuningK) / max(0.5, ifBw * 0.5)).coerceIn(0.0, 2.5)
                detCoeff = if (detectorMode == 1) 0.0 else exp(-dt / (detRcUs * 1e-6))
                deEmphCoeff = 0.0
                humGain = if (humDb <= -79.5) 0.0 else 10.0.pow(humDb / 20.0)
                humHz = if (humFreqIdx == 0) 50.0 else 60.0
                delaySamples = (sr * delayMs * 0.001).coerceIn(4.0, (maxDly - 2).toDouble())
                val bwScale = if (mode == 0) 1.0 else 0.65
                val lpHz = (min(txBw, ifBw * 0.6) * 1000.0 * bwScale).coerceIn(500.0, sr * 0.45)
                hp.setHighPass(sr, if (mode == 0) 240.0 else 320.0, 0.7071)
                lp.setLowPass(sr, lpHz, 0.7071)
                configureSpeaker()
            }
            "FMRadioSimulator" -> {
                active = (params["radio"] ?: 1.0) >= 0.5
                val emphIdx = (params["emphasis"] ?: 0.0).roundToInt().coerceIn(0, 1)
                val procDb = (params["processing"] ?: 0.0).coerceIn(0.0, 18.0)
                val sigDbuv = (params["signal"] ?: 35.0).coerceIn(0.0, 70.0)
                val tuningK = (params["tuning"] ?: 0.0).coerceIn(-200.0, 200.0)
                val ifBw = (params["ifBandwidth"] ?: 230.0).coerceIn(80.0, 240.0)
                skywave = (params["multipath"] ?: 0.0).coerceIn(0.0, 100.0) / 100.0
                val pathUs = (params["pathDelay"] ?: 5.0).coerceIn(0.5, 50.0)
                fadingSpeed = (params["fading"] ?: 0.0).coerceIn(0.0, 20.0)
                val stIdx = (params["stereo"] ?: 0.0).roundToInt().coerceIn(0, 2)

                preEmph = 0.35
                val tau = if (emphIdx == 0) 50e-6 else 75e-6
                deEmphCoeff = exp(-dt / tau)
                detCoeff = 0.0
                drive = 1.0 + procDb * 0.085
                tuningRatio = (abs(tuningK) / max(10.0, ifBw * 0.5)).coerceIn(0.0, 2.5)
                noiseG = 10.0.pow((-86.0 + (70.0 - sigDbuv) * 0.65 + tuningRatio * 10.0).coerceIn(-96.0, -18.0) / 20.0)
                stereoWidth = when (stIdx) {
                    2 -> 0.0
                    1 -> 1.0
                    else -> ((sigDbuv - 18.0) / 28.0).coerceIn(0.0, 1.0)
                }
                delaySamples = (sr * pathUs * 1e-6).coerceIn(1.0, (maxDly - 2).toDouble())
                staticRate = 0.0
                interferenceGain = 0.0
                humGain = 0.0
                buzzGain = 0.0
                speakerMode = 0
                val lpHz = (ifBw * 65.0 * (1.0 - tuningRatio * 0.18)).coerceIn(3000.0, 15500.0).coerceAtMost(sr * 0.45)
                hp.setHighPass(sr, 30.0, 0.7071)
                lp.setLowPass(sr, lpHz, 0.7071)
            }
            else -> { // TVAudioSimulator
                active = (params["broadcast"] ?: 1.0) >= 0.5
                standardIdx = (params["standard"] ?: 0.0).roundToInt().coerceIn(0, 7)
                txMode = (params["txMode"] ?: 0.0).roundToInt().coerceIn(0, 2)
                val procDb = (params["processing"] ?: 0.0).coerceIn(0.0, 18.0)
                val sigDbuv = (params["signal"] ?: 35.0).coerceIn(0.0, 70.0)
                val tuningK = (params["tuning"] ?: 0.0).coerceIn(-200.0, 200.0)
                val ifBw = (params["ifBandwidth"] ?: 230.0).coerceIn(80.0, 240.0)
                skywave = (params["multipath"] ?: 0.0).coerceIn(0.0, 100.0) / 100.0
                val pathUs = (params["pathDelay"] ?: 5.0).coerceIn(0.5, 50.0)
                fadingSpeed = (params["fading"] ?: 0.0).coerceIn(0.0, 20.0)
                receiveMode = (params["receiveMode"] ?: 0.0).roundToInt().coerceIn(0, 3)
                val buzzDb = (params["buzz"] ?: -80.0).coerceIn(-80.0, -20.0)

                val tau = when (standardIdx) {
                    1, 2 -> 75e-6
                    6, 7 -> 50e-6
                    else -> 50e-6
                }
                deEmphCoeff = exp(-dt / tau)
                detCoeff = 0.0
                preEmph = 0.25
                drive = 1.0 + procDb * 0.08
                tuningRatio = (abs(tuningK) / max(10.0, ifBw * 0.5)).coerceIn(0.0, 2.5)
                val nicamBonus = if (standardIdx == 4 || standardIdx == 5) -8.0 else 0.0
                noiseG = 10.0.pow((-84.0 + nicamBonus + (70.0 - sigDbuv) * 0.62 + tuningRatio * 10.0).coerceIn(-96.0, -18.0) / 20.0)
                val allowStereo = (standardIdx != 6) && (txMode == 0)
                stereoWidth = when {
                    !allowStereo || receiveMode == 2 || receiveMode == 3 -> 0.0
                    receiveMode == 1 -> 1.0
                    else -> ((sigDbuv - 16.0) / 26.0).coerceIn(0.0, 1.0)
                }
                buzzGain = if (buzzDb <= -79.5) 0.0 else 10.0.pow(buzzDb / 20.0)
                humHz = if (standardIdx <= 2) 59.94 else 50.0
                delaySamples = (sr * pathUs * 1e-6).coerceIn(1.0, (maxDly - 2).toDouble())
                staticRate = 0.0
                interferenceGain = 0.0
                humGain = 0.0
                speakerMode = 0
                val stdLp = when (standardIdx) { 6 -> 11000.0; 7 -> 9500.0; 4, 5 -> 15000.0; else -> 14000.0 }
                val lpHz = min(stdLp, ifBw * 65.0).coerceIn(2500.0, sr * 0.45)
                hp.setHighPass(sr, 45.0, 0.7071)
                lp.setLowPass(sr, lpHz, 0.7071)
            }
        }
    }

    private fun configureSpeaker() {
        when (speakerMode) {
            1 -> { spkHp.setHighPass(sr, 380.0, 0.85); spkLp.setLowPass(sr, 3200.0, 0.9) }
            2 -> { spkHp.setHighPass(sr, 180.0, 0.75); spkLp.setLowPass(sr, 4800.0, 0.8) }
        }
    }

    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        val m = mix; val dry = 1.0 - m; val og = outGain
        if (!active || m <= 0.0001) {
            for (i in 0 until frames) { bufL[i] *= og; bufR[i] *= og }
            return
        }
        val wL = bufL.copyOf(frames); val wR = bufR.copyOf(frames)
        hp.process(wL, wR, frames); lp.process(wL, wR, frames)

        val srD = sr.toDouble()
        val fadeInc = 2.0 * PI * fadingSpeed / srD
        val humInc = 2.0 * PI * humHz / srD
        val intInc = 2.0 * PI * interferenceHz / srD
        val bfoInc = 2.0 * PI * bfoOffsetHz / srD
        val staticProb = (staticRate / srD).coerceIn(0.0, 0.05)
        val agcCoeff = when (agcSpeed) { 0 -> exp(-1.0 / (srD * 0.35)); 1 -> exp(-1.0 / (srD * 0.12)); else -> exp(-1.0 / (srD * 0.04)) }
        val agcEn = (type == "AMRadioSimulator" || type == "SWRadioSimulator")
        val sw = skywave; val dS = delaySamples; val dI = dS.toInt().coerceIn(1, maxDly - 2)
        val ng = noiseG; val dr = drive; val md = modDepth; val stW = stereoWidth
        val dC = detCoeff; val deC = deEmphCoeff; val ig = interferenceGain; val hg = humGain; val bg = buzzGain
        val pEm = preEmph

        for (i in 0 until frames) {
            var l = wL[i]
            var r = wR[i]

            // Pre-emphasis (light high-frequency boost before limiter/modulation)
            if (pEm > 0.001) {
                val dl = l - preL; val dR = r - preR
                preL = l; preR = r
                l += dl * pEm * 0.45
                r += dR * pEm * 0.45
            }

            // Channel / multipath / fading
            dlyL[dlyPos] = l; dlyR[dlyPos] = r
            val rIdx = (dlyPos - dI + maxDly) % maxDly
            dlyPos = (dlyPos + 1) % maxDly
            fadePhase += fadeInc; if (fadePhase > 2.0 * PI) fadePhase -= 2.0 * PI
            val fadeGain = 1.0 - sw * 0.35 * (0.5 + 0.5 * sin(fadePhase))
            if (sw > 0.001) {
                l = (l + dlyL[rIdx] * sw * 0.42) * fadeGain
                r = (r + dlyR[rIdx] * sw * 0.42) * fadeGain
            }

            // Compression / overmodulation
            l = tanh(l * dr * md) / max(0.25, md)
            r = tanh(r * dr * md) / max(0.25, md)

            // Detuning loss & BFO shift (SW USB/LSB)
            val detuneGain = 1.0 / (1.0 + tuningRatio * tuningRatio * 1.4)
            l *= detuneGain; r *= detuneGain
            if (type == "SWRadioSimulator" && mode != 0 && abs(bfoOffsetHz) > 0.5) {
                bfoPhase += bfoInc; if (bfoPhase > 2.0 * PI) bfoPhase -= 2.0 * PI
                val s = cos(bfoPhase)
                l *= s; r *= s
            }

            // Detector RC smoothing / FM-TV de-emphasis
            if (dC > 0.001) {
                detL = detL * dC + l * (1.0 - dC)
                detR = detR * dC + r * (1.0 - dC)
                l = detL; r = detR
            }
            if (deC > 0.001) {
                deL = deL * deC + l * (1.0 - deC)
                deR = deR * deC + r * (1.0 - deC)
                l = deL; r = deR
            }

            // AGC for AM/SW
            if (agcEn) {
                val pk = max(abs(l), abs(r))
                env = max(pk, env * agcCoeff + pk * (1.0 - agcCoeff))
                val target = (0.35 / max(0.05, env)).coerceIn(0.35, 3.0)
                agcGain = agcGain * agcCoeff + target * (1.0 - agcCoeff)
                l *= agcGain; r *= agcGain
            }

            // TV dual/sub/main handling & stereo width
            if (type == "TVAudioSimulator") {
                if (receiveMode == 3) { l = r }
                else if (receiveMode == 2 || txMode == 1) { val mo = 0.5 * (l + r); l = mo; r = mo }
                else {
                    val mid = 0.5 * (l + r); val side = 0.5 * (l - r) * stW
                    l = mid + side; r = mid - side
                }
            } else {
                val mid = 0.5 * (l + r); val side = 0.5 * (l - r) * stW
                l = mid + side; r = mid - side
            }

            // Noise, static bursts, interference whistle, hum/buzz
            var add = rng.bi() * ng
            if (staticProb > 0.0 && (rng.bi() + 1.0) * 0.5 < staticProb) {
                add += rng.bi() * min(0.6, ng * 14.0 + 0.08)
            }
            if (ig > 0.0) {
                intPhase += intInc; if (intPhase > 2.0 * PI) intPhase -= 2.0 * PI
                add += sin(intPhase) * ig
            }
            if (hg > 0.0 || bg > 0.0) {
                humPhase += humInc; if (humPhase > 2.0 * PI) humPhase -= 2.0 * PI
                if (hg > 0.0) add += (sin(humPhase) + 0.35 * sin(2.0 * humPhase)) * hg
                if (bg > 0.0) add += (sin(humPhase) + 0.5 * sin(3.0 * humPhase) + 0.25 * sin(5.0 * humPhase)) * bg
            }
            wL[i] = l + add
            wR[i] = r + add
        }

        if (speakerMode > 0) {
            spkHp.process(wL, wR, frames)
            spkLp.process(wL, wR, frames)
        }

        for (i in 0 until frames) {
            bufL[i] = (bufL[i] * dry + wL[i] * m) * og
            bufR[i] = (bufR[i] * dry + wR[i] * m) * og
        }
    }
}

private class EtAnalogMediaNode(override val id: String, override val type: String, private val sr: Int) : FxNode64 {
    private val lp = EtBiquadStereo()
    private val bassMonoLp = EtBiquadStereo()
    private var rng = FastRng(8844)
    private var lfoPh = 0.0
    private var rumbleSt = 0.0
    @Volatile private var mix = 1.0
    @Volatile private var outGain = 1.0
    @Volatile private var hissG = 0.001
    @Volatile private var popProb = 0.0
    @Volatile private var popLvl = 0.15
    @Volatile private var crackleProb = 0.0
    @Volatile private var crackleLvl = 0.05
    @Volatile private var rumbleG = 0.0
    @Volatile private var crosstalk = 0.0
    @Volatile private var sideMix = 1.0
    @Volatile private var bassMonoEn = false
    @Volatile private var satDrive = 1.4
    @Volatile private var biasOff = 0.0
    @Volatile private var wowAmt = 0.0
    @Volatile private var dropoutProb = 0.0
    @Volatile private var azimScale = 1.0
    override fun updateParams(params: Map<String, Double>) {
        mix = (params["mix"] ?: 100.0).coerceIn(0.0, 100.0) / 100.0
        val outDb = (params["output"] ?: params["outputGain"] ?: 0.0).coerceIn(-24.0, 24.0)
        outGain = 10.0.pow(outDb / 20.0)
        val deckG = (params["deckGrade"] ?: 1.0).coerceIn(0.0, 4.0)
        val tapeT = (params["tapeType"] ?: params["tape"] ?: 0.0).coerceIn(0.0, 4.0)
        val nr = (params["noiseReduction"] ?: 0.0).coerceIn(0.0, 4.0)
        val speed = (params["speed"] ?: 1.0).coerceIn(0.0, 4.0)
        val dolbyErr = (params["dolbyLevelError"] ?: 0.0).coerceIn(-12.0, 12.0)
        val wear = (params["wear"] ?: 0.0).coerceIn(0.0, 200.0) / 100.0
        val react = (params["react"] ?: 0.0).coerceIn(0.0, 100.0) / 100.0
        val reactM = (params["reactMode"] ?: 0.0).roundToInt()
        val noiseProf = (params["noiseProfile"] ?: 0.0).roundToInt()
        val radius = ((params["radius"] ?: 146.0) - 60.0).coerceIn(0.0, 86.0) / 86.0
        val rough = (params["roughness"] ?: 0.0).coerceIn(0.0, 100.0) / 100.0
        val staticR = (params["staticRate"] ?: 0.0).coerceIn(0.0, 10000.0) / 10000.0
        val scratchR = (params["scratchRate"] ?: 0.0).coerceIn(0.0, 100.0) / 100.0
        val stylus = (params["stylusShape"] ?: 0.0).roundToInt()
        val sideRad = (params["sideRadius"] ?: 5.0).coerceIn(0.0, 25.0) / 10.0
        val scanRad = (params["scanRadius"] ?: 5.0).coerceIn(0.0, 25.0) / 10.0
        val trackF = (params["trackingForce"] ?: 2.0).coerceIn(0.5, 5.0)
        val tipM = (params["tipMass"] ?: 0.5).coerceIn(0.1, 2.0)
        val comp = (params["compliance"] ?: 15.0).coerceIn(1.0, 40.0)
        val damp = (params["damping"] ?: 0.5).coerceIn(0.0, 2.0)
        val qual = (params["quality"] ?: 1.0).coerceIn(0.0, 3.0)
        val mode = (params["mode"] ?: 0.0).roundToInt()
        val azim = (params["azimuth"] ?: 0.0).coerceIn(-10.0, 10.0)
        azimScale = (1.0 - abs(azim) * 0.04).coerceIn(0.5, 1.0)
        val cutoff = when (type) {
            "VinylSimulator" -> (params["highFrequencyCutoff"] ?: 16000.0).coerceIn(2000.0, sr * 0.45) * (0.75 + 0.1 * qual) * (0.9 + 0.02 * stylus) / (0.85 + 0.1 * tipM)
            "CassetteArtifacts" -> (10000.0 + deckG * 900.0 + tapeT * 700.0 + dolbyErr * 120.0 + if (mode == 1) 800.0 else 0.0) * azimScale
            "TapeArtifacts" -> 12500.0 + speed * 1200.0 + tapeT * 500.0
            else -> 16000.0 * (1.0 - wear * 0.35)
        }.coerceIn(2000.0, sr * 0.45)
        lp.setLowPass(sr, cutoff, (0.65 + damp * 0.15).coerceIn(0.5, 1.4))
        val bassMonoHz = (params["bassMonoBelow"] ?: 0.0).coerceIn(0.0, 1000.0)
        bassMonoEn = bassMonoHz >= 20.0
        if (bassMonoEn) bassMonoLp.setLowPass(sr, bassMonoHz, 0.7071) else bassMonoLp.active = false
        sideMix = (params["sideMix"] ?: 100.0).coerceIn(0.0, 200.0) / 100.0
        crosstalk = if (type == "VinylArtifacts") (params["crosstalk"] ?: 0.0).coerceIn(0.0,100.0) / 100.0 else (params["crosstalk"] ?: 0.0).coerceIn(-60.0, 0.0).let { if (it <= -59.0) 0.0 else 10.0.pow(it / 20.0) }
        val hissMax = if (type == "VinylArtifacts") 0.0 else -12.0
        val hissDb = (params["hiss"] ?: params["hissLevel"] ?: -60.0).coerceIn(-96.0, hissMax) - nr * 3.0 + (if (noiseProf == 1) 1.5 else 0.0)
        hissG = 10.0.pow(hissDb.coerceIn(-96.0, hissMax) / 20.0) * (1.0 + rough * 0.5 + staticR * 0.3 + react * 0.1 * (1 + reactM))
        val recDb = if (type == "VinylSimulator") (params["cutLevel"] ?: 0.0).coerceIn(-20.0,20.0) else (params["recordLevel"] ?: 0.0).coerceIn(-12.0,18.0)
        biasOff = (params["bias"] ?: 0.0).coerceIn(-10.0, 10.0) * 0.015
        satDrive = (1.2 + (if (type == "VinylSimulator") (6.0 + recDb * 0.3) else (recDb + 6.0).coerceIn(0.0, 24.0)) * 0.05 + (sideRad + scanRad) * 0.04 + (2.0 / max(0.5, trackF)) * 0.05 + (comp * 0.002)).coerceIn(1.0, 4.0)
        wowAmt = (params["wowFlutter"] ?: 0.0).coerceIn(0.0, 100.0) / 100.0
        dropoutProb = ((params["dropouts"] ?: 0.0).coerceIn(0.0, 100.0) / 100.0) * 0.0005
        val popsPm = if (type == "VinylSimulator") 60.0 * ((params["dustRate"] ?: 2.0).coerceIn(0.0,10000.0) + (params["scratchRate"] ?: 0.0).coerceIn(0.0,1000.0)) else (params["popsPerMinute"] ?: 2.0).coerceIn(0.0, 200.0) + scratchR * 12.0
        popProb = popsPm / (60.0 * sr)
        popLvl = 10.0.pow((params["popLevel"] ?: -18.0).coerceIn(-80.0, 0.0) / 20.0) * 0.5
        crackleProb = ((params["cracklesPerMinute"] ?: 0.0).coerceIn(0.0, 2000.0)) / (60.0 * sr)
        crackleLvl = 10.0.pow((params["crackleLevel"] ?: -30.0).coerceIn(-80.0, 0.0) / 20.0) * 0.3
        val rumDb = (params["rumbleLevel"] ?: -96.0).coerceIn(-96.0, 0.0)
        rumbleG = if (rumDb <= -95.0) 0.0 else 10.0.pow(rumDb / 20.0) * (1.2 - 0.2 * radius)
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        val wL = bufL.copyOf(frames); val wR = bufR.copyOf(frames)
        val dr = satDrive; val bo = biasOff; val norm = max(0.2, tanh(dr))
        for (i in 0 until frames) {
            wL[i] = (tanh((wL[i] + bo) * dr) - tanh(bo * dr)) / norm
            wR[i] = (tanh((wR[i] + bo) * dr) - tanh(bo * dr)) / norm
        }
        lp.process(wL, wR, frames)
        val m = mix; val dry = 1.0 - m; val og = outGain; val hg = hissG
        val pp = popProb; val pl = popLvl; val cp = crackleProb; val cl = crackleLvl
        val rg = rumbleG; val xt = crosstalk; val sm = sideMix; val wa = wowAmt; val dp = dropoutProb
        val lfoInc = 2.0 * PI * 0.9 / sr
        for (i in 0 until frames) {
            lfoPh += lfoInc; if (lfoPh >= 2.0 * PI) lfoPh -= 2.0 * PI
            val modG = 1.0 - wa * 0.08 * (0.5 + 0.5 * sin(lfoPh))
            val dropG = if (dp > 0.0 && rng.n01() < dp) 0.35 else 1.0
            rumbleSt += 0.01 * (rng.bi() - rumbleSt)
            val pop = if (pp > 0.0 && rng.n01() < pp) rng.bi() * pl else 0.0
            val crackle = if (cp > 0.0 && rng.n01() < cp) rng.bi() * cl else 0.0
            val n = rng.bi() * hg + rumbleSt * rg + pop + crackle
            val xL = (wL[i] * (1.0 - xt) + wR[i] * xt) * modG * dropG
            val xR = (wR[i] * (1.0 - xt) + wL[i] * xt) * modG * dropG
            val mid = 0.5 * (xL + xR); val side = 0.5 * (xL - xR) * sm
            bufL[i] = (bufL[i] * dry + (mid + side + n) * m) * og
            bufR[i] = (bufR[i] * dry + (mid - side + n) * m) * og
        }
    }
}

private class EtCodecSimNode(override val id: String, override val type: String, private val sr: Int) : FxNode64 {
    private val lp = EtBiquadStereo()
    private val hp = EtBiquadStereo()
    private val imdHp = EtBiquadStereo()
    private var rng = FastRng(6061)
    @Volatile private var mix = 1.0
    @Volatile private var outGain = 1.0
    @Volatile private var step = 2048.0
    @Volatile private var errProb = 0.0
    @Volatile private var errMode = 0
    @Volatile private var stereoWidth = 1.0
    @Volatile private var imdAmt = 0.0
    @Volatile private var evenBias = 0.0
    @Volatile private var ultraLvl = 0.0
    @Volatile private var sigCouple = 0.0
    @Volatile private var crossSb = 0.0
    @Volatile private var noiseCol = 0.0
    @Volatile private var noiseTex = 0.5
    @Volatile private var scratchTone = 0.0
    @Volatile private var analogNl = 0.0
    private var prevN = 0.0
    override fun updateParams(params: Map<String, Double>) {
        mix = (params["mix"] ?: params["wetMix"] ?: params["dryWet"] ?: 100.0).coerceIn(0.0, 100.0) / 100.0
        outGain = 10.0.pow((params["outputGain"] ?: params["outputTrim"] ?: 0.0).coerceIn(-24.0, 24.0) / 20.0)
        stereoWidth = 1.0; errMode = 0; imdAmt = 0.0; evenBias = 0.0; ultraLvl = 0.0
        sigCouple = 0.0; crossSb = 0.0; analogNl = 0.0; scratchTone = 0.0
        imdHp.active = false
        val fc = when (type) {
            "GSMFullRateSimulator" -> {
                val tc = (params["transcodes"] ?: 1.0).coerceIn(1.0, 8.0)
                (3600.0 - (tc - 1.0) * 140.0).coerceIn(2200.0, 3800.0)
            }
            "G726ADPCMSimulator" -> {
                val br = codecBitrate(type, params["bitrate"] ?: 32.0).coerceIn(16.0, 40.0)
                2400.0 + br * 30.0
            }
            "BluetoothSBCSimulator" -> {
                val bp = (params["bitpool"] ?: 35.0).coerceIn(2.0, 64.0)
                val cm = (params["channelMode"] ?: 0.0).roundToInt()
                val blks = (params["blocks"] ?: 16.0).let { if (it in 0.0..3.0) (it+1) * 4 else it.coerceIn(4.0,16.0) }
                stereoWidth = when (cm) { 3 -> 0.0; 1 -> 0.72; else -> 1.0 }
                10000.0 + bp * 95.0 + blks * 40.0
            }
            "MP3CodecSimulator" -> {
                val br = codecBitrate(type, params["bitrate"] ?: 128.0).coerceIn(32.0, 320.0)
                val cr = when(val rate = params["codecRate"]) { 0.0 -> 22050.0; 1.0, null -> 44100.0; else -> rate.coerceIn(16000.0, 48000.0) }
                val sm = (params["stereoMode"] ?: 0.0).roundToInt()
                val res = (params["bitReservoir"] ?: 1.0)
                stereoWidth = when (sm) { 2 -> 0.0; 1 -> 0.8; else -> 1.0 }
                min(cr * 0.44, 7000.0 + br * 42.0 + if (res >= 0.5) 800.0 else 0.0)
            }
            "MDSimulator" -> {
                val md = (params["mode"] ?: 0.0).roundToInt()
                when (md) { 1 -> 12500.0; 2 -> 10500.0; else -> 15500.0 }
            }
            "DigitalErrorEmulator" -> {
                errMode = (params["mode"] ?: 0.0).roundToInt()
                val refSr = (params["referenceSampleRate"] ?: 48.0).let { if (it <= 192) it * 1000 else it }.coerceIn(8000.0,192000.0)
                min(sr * 0.45, refSr * 0.46)
            }
            else -> { // DSD64IMDSimulator
                imdAmt = 0.032 * 10.0.pow(((params["amount"] ?: 24.0).coerceIn(-40.0, 50.0) - 24.0) / 20.0)
                ultraLvl = 10.0.pow(((params["ultrasonicLevel"] ?: -30.0).coerceIn(-96.0, 0.0)) / 20.0) * 0.05
                noiseCol = (params["noiseColor"] ?: 0.0).coerceIn(-100.0, 100.0) / 100.0
                analogNl = (params["analogNonlinearity"] ?: 0.0).coerceIn(0.0, 100.0) / 100.0
                evenBias = (params["evenBias"] ?: 0.0).coerceIn(0.0, 100.0) * 0.0025
                sigCouple = (params["signalCoupling"] ?: 0.0).coerceIn(0.0, 200.0) / 100.0
                scratchTone = (params["scratchTone"] ?: 0.0).coerceIn(0.0, 100.0) / 100.0
                noiseTex = (params["noiseTexture"] ?: 50.0).coerceIn(0.0, 100.0) / 100.0
                crossSb = (params["crossSideband"] ?: 0.0).coerceIn(0.0, 100.0) / 100.0
                val hpfHz = 1000.0 * (params["imdPathHpf"] ?: 0.0).coerceIn(0.0, 8.0)
                if (hpfHz > 0) imdHp.setHighPass(sr, hpfHz, 0.7071)
                16500.0
            }
        }.coerceIn(1000.0, sr * 0.45)
        val hpHz = when (type) { "GSMFullRateSimulator", "G726ADPCMSimulator" -> 260.0; else -> 25.0 }
        hp.setHighPass(sr, hpHz, 0.7071)
        lp.setLowPass(sr, fc, 0.7071)
        val bits = when (type) {
            "GSMFullRateSimulator" -> max(6, 10 - ((params["transcodes"] ?: 1.0).roundToInt() - 1) / 2)
            "G726ADPCMSimulator" -> (8 + (codecBitrate(type, params["bitrate"] ?: 32.0) - 16.0) / 6.0).roundToInt().coerceIn(8, 13)
            "DigitalErrorEmulator" -> 16
            "MP3CodecSimulator" -> (9 + (codecBitrate(type, params["bitrate"] ?: 128.0) / 48.0)).roundToInt().coerceIn(9, 15)
            else -> 12
        }
        step = 2.0.pow((bits - 1).toDouble())
        val ciDb = params["carrierToInterference"]
        val ciErr = if (ciDb != null) 10.0.pow((-ciDb.coerceIn(0.0, 40.0)) / 20.0) * 0.02 else 0.0
        errProb = (params["bitErrorRate"] ?: params["radioBitErrorRate"] ?: ((params["packetLoss"] ?: 0.0) * 0.001) + ciErr).coerceIn(0.0, 0.05)
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        val wL = bufL.copyOf(frames); val wR = bufR.copyOf(frames)
        hp.process(wL, wR, frames); lp.process(wL, wR, frames)
        val m = mix; val dry = 1.0 - m; val og = outGain; val st = step; val inv = 1.0 / st
        val ep = errProb; val imd = imdAmt; val sw = stereoWidth; val eb = evenBias
        val ul = ultraLvl; val nl = analogNl; val sc = sigCouple; val cs = crossSb
        for (i in 0 until frames) {
            val mid = 0.5 * (wL[i] + wR[i]); val side = 0.5 * (wL[i] - wR[i]) * sw
            var yL = kotlin.math.floor((mid + side) * st + 0.5) * inv
            var yR = kotlin.math.floor((mid - side) * st + 0.5) * inv
            val baseL = yL; val baseR = yR
            if (imd > 0.0 || nl > 0.0) {
                val n = rng.bi()
                val hfN = (n - prevN) * (0.5 + 0.5 * noiseCol) * (0.5 + 0.5 * noiseTex)
                prevN = n
                val driveL = yL + eb + hfN * ul * (1.0 + abs(yL) * sc)
                val driveR = yR + eb + hfN * ul * (1.0 + abs(yR) * sc)
                val nlGain = imd + nl * 0.06
                yL += nlGain * (driveL * driveL - 0.5 * driveL * driveL * driveL) + cs * yR * scratchTone * 0.02
                yR += nlGain * (driveR * driveR - 0.5 * driveR * driveR * driveR) + cs * yL * scratchTone * 0.02
            }
            if (ep > 0.0 && rng.n01() < ep) {
                if (errMode == 1) { yL = -yL; yR = -yR } else { yL *= 0.25; yR *= 0.25 }
            }
            if (imdHp.active) {
                wL[i] = yL - baseL; wR[i] = yR - baseR
                yL = baseL; yR = baseR
            }
            bufL[i] = (bufL[i] * dry + yL * m) * og
            bufR[i] = (bufR[i] * dry + yR * m) * og
        }
        if (imdHp.active) {
            imdHp.process(wL, wR, frames)
            for (i in 0 until frames) {
                bufL[i] += wL[i] * m * og
                bufR[i] += wR[i] * m * og
            }
        }
    }
}

// === Official Frieve EffeTune: remaining eq (19/19 complete) ===
private class EtEqGainPassNode(override val id: String, override val type: String) : FxNode64 {
    @Volatile private var gain = 1.0
    override fun updateParams(params: Map<String, Double>) {
        val db = if (type == "RoomEQ") (params["outputGain"] ?: 0.0).coerceIn(-24.0, 24.0) else 0.0
        gain = 10.0.pow(db / 20.0)
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        val g = gain
        if (abs(g - 1.0) < 1e-5) return
        for (i in 0 until frames) { bufL[i] *= g; bufR[i] *= g }
    }
}

private class EtFiveBandDynEqNode(override val id: String, override val type: String, private val sr: Int) : FxNode64 {
    private val defFreqs = doubleArrayOf(100.0, 300.0, 1000.0, 3000.0, 10000.0)
    private val bands = Array(5) { EtBiquadStereo() }
    private val scFilters = Array(5) { StereoBiquad() }
    private val filterTypes = IntArray(5)
    private val freqs = defFreqs.copyOf()
    private val qs = DoubleArray(5) { 1.0 }
    private val maxGains = DoubleArray(5) { 6.0 }
    private val thrs = doubleArrayOf(-18.0, -21.0, -24.0, -27.0, -30.0)
    private val ratios = DoubleArray(5) { 2.0 }
    private val knees = DoubleArray(5) { 3.0 }
    private val atkC = DoubleArray(5) { 0.05 }
    private val relC = DoubleArray(5) { 0.005 }
    private val enabled = BooleanArray(5) { it == 2 }
    private val envs = DoubleArray(5)
    override fun updateParams(params: Map<String, Double>) {
        for (i in 0..4) {
            enabled[i] = (params["enabledBands[$i]"] ?: if (i == 2) 1.0 else 0.0) >= 0.5
            filterTypes[i] = (params["filterType[$i]"] ?: 0.0).roundToInt().coerceIn(0, 2)
            freqs[i] = (params["frequency[$i]"] ?: defFreqs[i]).coerceIn(20.0, sr * 0.45)
            qs[i] = (params["q[$i]"] ?: 1.0).coerceIn(0.1, 10.0)
            maxGains[i] = (params["maxGain[$i]"] ?: 6.0).coerceIn(-24.0, 24.0)
            thrs[i] = (params["threshold[$i]"] ?: (-18.0 - 3.0 * i)).coerceIn(-60.0, 0.0)
            ratios[i] = (params["ratio[$i]"] ?: 2.0).coerceIn(0.1, 100.0)
            knees[i] = (params["knee[$i]"] ?: 3.0).coerceIn(0.0, 24.0)
            atkC[i] = 1.0 - exp(-1.0 / (sr * (params["attack[$i]"] ?: 10.0).coerceIn(0.1, 500.0) * 0.001))
            relC[i] = 1.0 - exp(-1.0 / (sr * (params["release[$i]"] ?: 100.0).coerceIn(1.0, 2000.0) * 0.001))
            val scF = (params["sidechainFrequency[$i]"] ?: freqs[i]).coerceIn(20.0, sr * 0.45)
            val scQ = (params["sidechainQ[$i]"] ?: 1.0).coerceIn(0.1, 10.0)
            scFilters[i].bp(scF, scQ, sr)
        }
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        for (i in 0..4) {
            if (!enabled[i] || abs(maxGains[i]) < 0.01) { bands[i].active = false; continue }
            var pkMax = 0.0
            val sc = scFilters[i]
            for (n in 0 until frames) {
                val p = max(abs(sc.stepL(bufL[n])), abs(sc.stepR(bufR[n])))
                if (p > pkMax) pkMax = p
            }
            val lvlDb = 20.0 * log10(max(pkMax, 1e-9))
            val knee = knees[i]; val over = lvlDb - thrs[i]
            val effOver = when {
                knee <= 0.1 -> max(0.0, over)
                over <= -knee * 0.5 -> 0.0
                over >= knee * 0.5 -> over
                else -> ((over + knee * 0.5) * (over + knee * 0.5)) / (2.0 * knee)
            }
            val targetAmt = (effOver / 18.0).coerceIn(0.0, 1.0) * (if (ratios[i] < 1.0) ratios[i] - 1.0 else 1.0 - 1.0 / ratios[i])
            val c = if (targetAmt > envs[i]) atkC[i] else relC[i]
            envs[i] += (1.0 - (1.0 - c).pow(frames.toDouble())) * (targetAmt - envs[i])
            val gDb = maxGains[i] * envs[i]
            when (filterTypes[i]) {
                1 -> bands[i].setLowShelf(sr, freqs[i], qs[i], gDb)
                2 -> bands[i].setHighShelf(sr, freqs[i], qs[i], gDb)
                else -> bands[i].setPeaking(sr, freqs[i], qs[i], gDb)
            }
            bands[i].process(bufL, bufR, frames)
        }
    }
}

private class EtTonalBalanceEqNode(override val id: String, override val type: String, private val sr: Int) : FxNode64 {
    // Official EffeTune 8-band live measurement & adaptive correction loop grounded in target_tables.h (All/Classical/Electronic/Pop/Rock + Tilt)
    private val bandFreqs = doubleArrayOf(63.0, 125.0, 250.0, 500.0, 1000.0, 2000.0, 4000.0, 8000.0)
    private val officialTargetsRelDb = arrayOf(
            doubleArrayOf(7.916, 9.044, 8.906, 7.332, 4.064, -0.121, -6.303, -12.762),
            doubleArrayOf(4.55, 7.049, 11.642, 12.196, 7.362, -0.263, -12.177, -23.6),
            doubleArrayOf(12.842, 11.842, 8.902, 6.305, 3.234, -0.084, -3.427, -5.799),
            doubleArrayOf(7.927, 8.83, 8.347, 6.739, 3.727, -0.096, -5.378, -10.939),
            doubleArrayOf(6.347, 8.455, 6.733, 4.088, 1.934, -0.04, -4.23, -10.709)
    )
    private val detectors = Array(8) { StereoBiquad() }
    private val corrEq = Array(8) { EtBiquadStereo() }
    private val adj = Array(5) { EtBiquadStereo() }
    private val bandPower = DoubleArray(8) { 1e-8 }
    private val appliedGainDb = DoubleArray(8) { 0.0 }
    private var samplesSinceUpdate = 0
    private val updateInterval = (sr * 0.025).toInt().coerceAtLeast(256)

    @Volatile private var amount = 1.0
    @Volatile private var rangeDb = 6.0
    @Volatile private var smooth = 0.5
    @Volatile private var avgSec = 30.0
    @Volatile private var lowHz = 20.0
    @Volatile private var highHz = 16000.0
    @Volatile private var targetIdx = 0
    @Volatile private var avgSpl = 83.0
    @Volatile private var paused = false
    @Volatile private var tiltCorner = 250.0
    @Volatile private var tiltSlope = -6.0

    init {
        for (i in 0 until 8) {
            detectors[i].bp(bandFreqs[i], 1.414, sr)
        }
    }

    override fun updateParams(params: Map<String, Double>) {
        targetIdx = (params["target"] ?: 0.0).roundToInt().coerceIn(0, 5)
        amount = (params["amount"] ?: 100.0).coerceIn(0.0, 100.0) / 100.0
        rangeDb = (params["range"] ?: 6.0).coerceIn(0.0, 12.0)
        smooth = (params["smoothing"] ?: 0.5).coerceIn(0.1667, 2.0)
        avgSec = (params["averagingTime"] ?: 30.0).coerceIn(0.1, 100.0)
        lowHz = (params["low"] ?: 20.0).coerceIn(20.0, 200.0)
        highHz = (params["high"] ?: 16000.0).coerceIn(2000.0, 20000.0)
        avgSpl = (params["averageSpl"] ?: 83.0).coerceIn(60.0, 96.0)
        paused = (params["measurementPaused"] ?: 0.0) >= 0.5
        tiltCorner = (params["tiltCorner"] ?: 250.0).coerceIn(20.0, 1000.0)
        tiltSlope = (params["tiltSlope"] ?: -6.0).coerceIn(-18.0, 0.0)
        val defs = doubleArrayOf(100.0, 316.0, 1000.0, 3160.0, 10000.0)
        for (i in 0..4) {
            val en = (params["adjustEnabled[$i]"] ?: 1.0) >= 0.5
            if (!en) { adj[i].active = false; continue }
            val f = (params["adjustFrequency[$i]"] ?: defs[i]).coerceIn(20.0, sr * 0.45)
            val q = (params["adjustQ[$i]"] ?: 0.7).coerceIn(0.1, 10.0)
            val g = (params["adjustGain[$i]"] ?: 0.0).coerceIn(-20.0, 20.0)
            when ((params["adjustType[$i]"] ?: 0.0).roundToInt().coerceIn(0, 2)) {
                1 -> adj[i].setLowShelf(sr, f, q, g)
                2 -> adj[i].setHighShelf(sr, f, q, g)
                else -> adj[i].setPeaking(sr, f, q, g)
            }
        }
    }

    // ISO 226:2003 octave-band contours relative to 1 kHz. Preserve the 83 dB target.
    private val af = doubleArrayOf(.409,.349,.301,.267,.250,.243,.242,.254)
    private val lu = doubleArrayOf(-13.0,-6.2,-2.0,0.0,0.0,-1.0,1.2,-11.2)
    private val tf = doubleArrayOf(37.5,22.1,11.4,4.4,2.4,-1.3,-5.4,12.6)
    private val splCorrection = DoubleArray(8)
    private var calibratedSpl = 83.0
    private fun contour(b: Int, level: Double): Double {
        val a = 0.00447 * (10.0.pow(0.025 * level) - 1.15) +
            (0.4 * 10.0.pow((tf[b] + lu[b]) / 10 - 9)).pow(af[b])
        return 10 / af[b] * log10(a) - lu[b] + 94
    }

    private fun refreshCorrectionFilters() {
        if (calibratedSpl != avgSpl) {
            calibratedSpl = avgSpl
            val reference = contour(4, avgSpl) - contour(4, 83.0)
            for (b in 0..7) splCorrection[b] = contour(b, avgSpl) - contour(b, 83.0) - reference
        }
        val refPow = max(1e-10, bandPower[4]) // 1 kHz reference band
        val isActiveSig = refPow > 1e-8
        val tIdx = targetIdx
        val corrQ = (1.414 / smooth.coerceIn(0.25, 2.0)).coerceIn(0.5, 4.0)
        val coeff = (updateInterval.toDouble() / (sr * avgSec.coerceIn(0.1, 100.0))).coerceIn(0.02, 0.35)
        for (b in 0 until 8) {
            val f = bandFreqs[b]
            val targetGain = if (!isActiveSig || amount <= 0.001 || rangeDb <= 0.001 || f < lowHz || f > highHz) {
                0.0
            } else {
                val measRelDb = 10.0 * log10(max(1e-10, bandPower[b]) / refPow)
                val targetRelDb = if (tIdx == 5) {
                    if (f <= tiltCorner) 0.0 else tiltSlope * (ln(f / tiltCorner) / ln(2.0))
                } else {
                    officialTargetsRelDb[tIdx][b]
                }
                ((targetRelDb + splCorrection[b] - measRelDb) * amount).coerceIn(-rangeDb, rangeDb)
            }
            val nextG = appliedGainDb[b] + (targetGain - appliedGainDb[b]) * coeff
            appliedGainDb[b] = nextG
            if (abs(nextG) > 0.05) {
                corrEq[b].setPeaking(sr, f, corrQ, nextG)
            } else {
                corrEq[b].active = false
            }
        }
    }

    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        // 1. Live measurement (skipped when measurementPaused is active)
        if (!paused) {
            val tau = avgSec.coerceIn(0.1, 100.0)
            val a = (1.0 - exp(-1.0 / (sr * tau))).coerceIn(1e-6, 0.01)
            val oneMinusA = 1.0 - a
            for (i in 0 until frames) {
                val mono = 0.5 * (bufL[i] + bufR[i])
                for (b in 0 until 8) {
                    val y = detectors[b].stepL(mono)
                    bandPower[b] = bandPower[b] * oneMinusA + (y * y) * a
                }
            }
            samplesSinceUpdate += frames
            if (samplesSinceUpdate >= updateInterval) {
                samplesSinceUpdate = 0
                refreshCorrectionFilters()
            }
        }
        // 2. Apply adaptive correction EQ + 5 user target-adjust bands
        for (b in 0 until 8) corrEq[b].process(bufL, bufR, frames)
        for (i in 0..4) adj[i].process(bufL, bufR, frames)
    }
}

private class EtEarphoneCableSimNode(override val id: String, override val type: String, private val sr: Int) : FxNode64 {
    private val res = Array(5) { EtBiquadStereo() }
    private val indShelf = EtBiquadStereo()
    override fun updateParams(params: Map<String, Double>) {
        val rSrc = ((params["outputImpedance"] ?: 0.5) + (params["cableResistance"] ?: 0.3)).coerceIn(0.01, 200.0)
        val rBase = (params["baseImpedance"] ?: 16.0).coerceIn(4.0, 600.0)
        val lCableH = (params["cableInductance"] ?: 0.5).coerceIn(0.0, 50.0) * 1e-6
        val lVcH = (params["voiceCoilInductance"] ?: 0.2).coerceIn(0.0, 20.0) * 1e-3
        val wHf = 2.0 * PI * 12000.0
        val zLoadHf = sqrt(rBase * rBase + (wHf * lVcH) * (wHf * lVcH))
        val zSrcHf = sqrt(rSrc * rSrc + (wHf * lCableH) * (wHf * lCableH))
        val hfDb = (20.0 * log10((zLoadHf / (zLoadHf + zSrcHf)) / (rBase / (rBase + rSrc)))).coerceIn(-12.0, 12.0)
        if (abs(hfDb) > 0.05) indShelf.setHighShelf(sr, 6000.0, 0.7071, hfDb) else indShelf.active = false
        for (i in 0..4) {
            val en = (params["resonanceEnabled[$i]"] ?: 0.0) >= 0.5
            if (!en) { res[i].active = false; continue }
            val f = (params["resonanceFrequency[$i]"] ?: 1000.0).coerceIn(20.0, sr * 0.45)
            val q = (params["resonanceQ[$i]"] ?: 2.0).coerceIn(0.2, 20.0)
            val rPeak = (params["resonanceImpedance[$i]"] ?: rBase).coerceIn(rBase, 1000.0)
            val db = (20.0 * log10((rPeak / (rPeak + rSrc)) / (rBase / (rBase + rSrc)))).coerceIn(-12.0, 12.0)
            res[i].setPeaking(sr, f, q, db)
        }
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        indShelf.process(bufL, bufR, frames)
        for (i in 0..4) res[i].process(bufL, bufR, frames)
    }
}

// === Official Frieve EffeTune: MultibandBalance & remaining stereo nodes ===
private class EtMultibandBalanceNode(override val id: String, override val type: String, private val sr: Int) : FxNode64 {
    private val lp = Array(4) { EtBiquadStereo() }
    private val hp = Array(4) { EtBiquadStereo() }
    private val gL = DoubleArray(5) { 1.0 }
    private val gR = DoubleArray(5) { 1.0 }
    override fun updateParams(params: Map<String, Double>) {
        val fs = doubleArrayOf(
            (params["frequency1"] ?: 100.0).coerceIn(20.0, 500.0),
            (params["frequency2"] ?: 500.0).coerceIn(100.0, 2000.0),
            (params["frequency3"] ?: 2000.0).coerceIn(500.0, 8000.0),
            (params["frequency4"] ?: 8000.0).coerceIn(1000.0, sr * 0.45)
        )
        for (i in 0..3) { lp[i].setLowPass(sr, fs[i], 0.7071); hp[i].setHighPass(sr, fs[i], 0.7071) }
        for (b in 0..4) {
            val bal = ((params["balance[$b]"] ?: 0.0) / 100.0).coerceIn(-1.0, 1.0)
            gL[b] = if (bal > 0.0) 1.0 - bal else 1.0
            gR[b] = if (bal < 0.0) 1.0 + bal else 1.0
        }
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        val bL = Array(5) { bufL.copyOf(frames) }
        val bR = Array(5) { bufR.copyOf(frames) }
        lp[0].process(bL[0], bR[0], frames)
        for (b in 1..3) { hp[b - 1].process(bL[b], bR[b], frames); lp[b].process(bL[b], bR[b], frames) }
        hp[3].process(bL[4], bR[4], frames)
        for (i in 0 until frames) {
            var oL = 0.0; var oR = 0.0
            for (b in 0..4) { oL += bL[b][i] * gL[b]; oR += bR[b][i] * gR[b] }
            bufL[i] = oL; bufR[i] = oR
        }
    }
}


private class EtPhaseSelectEqNode(
    override val id: String,
    override val type: String,
    private val sr: Int
) : FxNode64 {
    private val count = 5
    private val enabled = BooleanArray(count) { it == 0 }
    private val solo = BooleanArray(count)
    private val coreFreqLo = DoubleArray(count) { 100.0 }
    private val coreFreqHi = DoubleArray(count) { 10000.0 }
    private val outPhaseLo = DoubleArray(count) { 0.0 }
    private val corePhaseLo = DoubleArray(count) { 0.0 }
    private val corePhaseHi = DoubleArray(count) { 30.0 }
    private val outPhaseHi = DoubleArray(count) { 45.0 }
    private val outBalLo = DoubleArray(count) { -100.0 }
    private val coreBalLo = DoubleArray(count) { -100.0 }
    private val coreBalHi = DoubleArray(count) { 100.0 }
    private val outBalHi = DoubleArray(count) { 100.0 }
    private val gainLin = DoubleArray(count) { 1.0 }

    private val hpFilters = Array(count) { StereoBiquad() }
    private val lpFilters = Array(count) { StereoBiquad() }
    private val pL = DoubleArray(count)
    private val pR = DoubleArray(count)
    private val pLR = DoubleArray(count)
    private val envAlpha = exp(-1.0 / max(1.0, sr * 0.015))
    private val envOneMinus = 1.0 - envAlpha

    private val cOutLo = DoubleArray(count) { 1.0 }
    private val cCoreLo = DoubleArray(count) { 1.0 }
    private val cCoreHi = DoubleArray(count) { cos(30.0 * PI / 180.0) }
    private val cOutHi = DoubleArray(count) { cos(45.0 * PI / 180.0) }

    init {
        for (i in 0 until count) {
            hpFilters[i].hp(coreFreqLo[i], 0.7071, sr)
            lpFilters[i].lp(coreFreqHi[i], 0.7071, sr)
        }
    }

    override fun updateParams(params: Map<String, Double>) {
        for (i in 0 until count) {
            enabled[i] = (params["regionEnabled[$i]"] ?: if (i == 0) 1.0 else 0.0) > 0.5
            solo[i] = (params["regionSolo[$i]"] ?: 0.0) > 0.5
            val outFLo = (params["outerFrequencyLow[$i]"] ?: 80.0).coerceIn(20.0, sr * 0.45)
            val fLo = (params["coreFrequencyLow[$i]"] ?: 100.0).coerceIn(outFLo, sr * 0.45)
            val fHi = (params["coreFrequencyHigh[$i]"] ?: 10000.0).coerceIn(fLo, sr * 0.46)
            val outFHi = (params["outerFrequencyHigh[$i]"] ?: 12000.0).coerceIn(fHi, sr * 0.46)
            coreFreqLo[i] = 0.5 * (outFLo + fLo)
            coreFreqHi[i] = 0.5 * (fHi + outFHi)
            hpFilters[i].hp(coreFreqLo[i], 0.7071, sr)
            lpFilters[i].lp(coreFreqHi[i], 0.7071, sr)

            val opL = (params["outerPhaseLow[$i]"] ?: 0.0).coerceIn(0.0, 180.0)
            val cpL = (params["corePhaseLow[$i]"] ?: 0.0).coerceIn(opL, 180.0)
            val cpH = (params["corePhaseHigh[$i]"] ?: 30.0).coerceIn(cpL, 180.0)
            val opH = (params["outerPhaseHigh[$i]"] ?: 45.0).coerceIn(cpH, 180.0)
            outPhaseLo[i] = opL
            corePhaseLo[i] = cpL
            corePhaseHi[i] = cpH
            outPhaseHi[i] = opH
            cOutLo[i] = cos(opL * PI / 180.0)
            cCoreLo[i] = cos(cpL * PI / 180.0)
            cCoreHi[i] = cos(cpH * PI / 180.0)
            cOutHi[i] = cos(opH * PI / 180.0)

            val obL = (params["outerBalanceLow[$i]"] ?: -100.0).coerceIn(-100.0, 100.0)
            val cbL = (params["coreBalanceLow[$i]"] ?: -100.0).coerceIn(obL, 100.0)
            val cbH = (params["coreBalanceHigh[$i]"] ?: 100.0).coerceIn(cbL, 100.0)
            val obH = (params["outerBalanceHigh[$i]"] ?: 100.0).coerceIn(cbH, 100.0)
            outBalLo[i] = obL
            coreBalLo[i] = cbL
            coreBalHi[i] = cbH
            outBalHi[i] = obH

            gainLin[i] = ((params["gain[$i]"] ?: 100.0).coerceIn(0.0, 200.0)) / 100.0
        }
    }

    private fun phaseWeight(corr: Double, idx: Int): Double {
        val lo = when {
            corr <= cCoreLo[idx] -> 1.0
            corr >= cOutLo[idx] -> 0.0
            else -> {
                val span = max(1e-6, cOutLo[idx] - cCoreLo[idx])
                ((cOutLo[idx] - corr) / span).coerceIn(0.0, 1.0)
            }
        }
        val hi = when {
            corr >= cCoreHi[idx] -> 1.0
            corr <= cOutHi[idx] -> 0.0
            else -> {
                val span = max(1e-6, cCoreHi[idx] - cOutHi[idx])
                ((corr - cOutHi[idx]) / span).coerceIn(0.0, 1.0)
            }
        }
        return lo * hi
    }

    private fun balanceWeight(bal: Double, idx: Int): Double {
        val lo = when {
            bal >= coreBalLo[idx] -> 1.0
            bal <= outBalLo[idx] -> 0.0
            else -> ((bal - outBalLo[idx]) / max(1e-6, coreBalLo[idx] - outBalLo[idx])).coerceIn(0.0, 1.0)
        }
        val hi = when {
            bal <= coreBalHi[idx] -> 1.0
            bal >= outBalHi[idx] -> 0.0
            else -> ((outBalHi[idx] - bal) / max(1e-6, outBalHi[idx] - coreBalHi[idx])).coerceIn(0.0, 1.0)
        }
        return lo * hi
    }

    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        var anySolo = false
        var anyChange = false
        for (r in 0 until count) {
            if (!enabled[r]) continue
            if (solo[r]) anySolo = true
            if (abs(gainLin[r] - 1.0) > 1e-4) anyChange = true
        }
        if (!anySolo && !anyChange) return

        for (i in 0 until frames) {
            val dryL = bufL[i]
            val dryR = bufR[i]
            var accL = if (anySolo) 0.0 else dryL
            var accR = if (anySolo) 0.0 else dryR

            for (r in 0 until count) {
                if (!enabled[r]) continue
                if (anySolo && !solo[r]) continue
                val g = gainLin[r]
                if (!anySolo && abs(g - 1.0) <= 1e-4) continue

                val bL = lpFilters[r].stepL(hpFilters[r].stepL(dryL))
                val bR = lpFilters[r].stepR(hpFilters[r].stepR(dryR))
                val npL = envAlpha * pL[r] + envOneMinus * (bL * bL)
                val npR = envAlpha * pR[r] + envOneMinus * (bR * bR)
                val npLR = envAlpha * pLR[r] + envOneMinus * (bL * bR)
                pL[r] = npL
                pR[r] = npR
                pLR[r] = npLR

                val rmsL = sqrt(max(0.0, npL))
                val rmsR = sqrt(max(0.0, npR))
                val corr = (npLR / (rmsL * rmsR + 1e-12)).coerceIn(-1.0, 1.0)
                val bal = ((rmsR - rmsL) / (rmsR + rmsL + 1e-12)) * 100.0
                val w = phaseWeight(corr, r) * balanceWeight(bal, r)

                if (anySolo) {
                    accL += bL * w * g
                    accR += bR * w * g
                } else {
                    val delta = (g - 1.0) * w
                    accL += bL * delta
                    accR += bR * delta
                }
            }
            bufL[i] = accL
            bufR[i] = accR
        }
    }
}


private inline fun evalOs(prev: Double, cur: Double, os: Int, fn: (Double) -> Double): Double {
    if (os <= 1) return fn(cur)
    var acc = 0.0
    val inv = 1.0 / os
    for (s in 1..os) {
        val x = prev + (cur - prev) * (s * inv)
        acc += fn(x)
    }
    return acc * inv
}

private fun createFxNode(id: String, type: String, sr: Int): FxNode64 = when (type) {
    "Volume" -> EtVolumeNode(id, type)
    "StereoBalance" -> EtStereoBalanceNode(id, type)
    "Mute" -> EtMuteNode(id, type)
    "PolarityInversion" -> EtPolarityInversionNode(id, type)
    "DCOffset" -> EtDcOffsetNode(id, type)
    "TimeAlignment" -> EtTimeAlignmentNode(id, type, sr)
    "Delay" -> EtDelayNode(id, type, sr)
    "HiPassFilter" -> EtSlopeFilterNode(id, type, sr, true)
    "LoPassFilter" -> EtSlopeFilterNode(id, type, sr, false)
    "BandPassFilter" -> EtBandPassNode(id, type, sr)
    "TiltEQ" -> EtTiltEqNode(id, type, sr)
    "ToneControl" -> EtToneControlNode(id, type, sr)
    "FifteenBandGEQ" -> EtFifteenBandGeqNode(id, type, sr)
    "Compressor" -> EtCompressorNode(id, type, sr)
    "Expander" -> EtExpanderGateNode(id, type, sr, false)
    "Gate" -> EtExpanderGateNode(id, type, sr, true)
    "BrickwallLimiter" -> EtBrickwallLimiterNode(id, type, sr)
    "TransientShaper" -> EtTransientShaperNode(id, type, sr)
    "Saturation" -> EtSaturationNode(id, type)
    "HardClipping" -> EtHardClippingNode(id, type)
    "HarmonicDistortion" -> EtHarmonicDistortionNode(id, type)
    "Exciter" -> EtExciterNode(id, type, sr)
    "TubeSimulator" -> EtTubeSimulatorNode(id, type)
    "StereoBlend" -> EtStereoBlendNode(id, type)
    "MSMatrix" -> EtMsMatrixNode(id, type)
    "CrossfeedFilter" -> EtCrossfeedFilterNode(id, type, sr)
    "CrosstalkCancellation" -> EtCrosstalkCancellationNode(id, type, sr)
    "Tremolo" -> EtTremoloNode(id, type, sr)
    "AutoPan" -> EtAutoPanNode(id, type, sr)
    "Chorus" -> EtChorusNode(id, type, sr)
    "Phaser" -> EtPhaserNode(id, type, sr)
    "AutoFilter" -> EtAutoFilterNode(id, type, sr)
    "FDNReverb", "DattorroPlateReverb", "RSReverb", "IRReverb" -> EtReverbNode(id, type, sr)
    "BitCrusher" -> EtBitCrusherNode(id, type, sr)
    "NoiseBlender" -> EtNoiseBlenderNode(id, type)
    "HumGenerator" -> EtHumGeneratorNode(id, type, sr)
    "SimpleJitter" -> EtSimpleJitterNode(id, type, sr)
    "HumRemover" -> EtHumRemoverNode(id, type, sr)
    "ClickRemover" -> EtClickRemoverNode(id, type, sr)
    "ClipRestorer" -> EtClipRestorerNode(id, type)
    "CombFilter" -> EtCombFilterNode(id, type, sr)
    "Oscillator" -> EtOscillatorNode(id, type, sr)
    "FiveBandPEQ" -> EtMultiBandPeqNode(id, type, sr, 5)
    "FifteenBandPEQ" -> EtMultiBandPeqNode(id, type, sr, 15)
    "LoudnessEqualizer" -> EtLoudnessEqNode(id, type, sr)
    "NarrowRange" -> EtBandPassNode(id, type, sr)
    "AutoLeveler" -> EtAutoLevelerNode(id, type, sr)
    "BassExtender" -> EtBassExtenderNode(id, type, sr)
    "BandwidthExtender" -> EtBandwidthExtenderNode(id, type, sr)
    "DynamicSaturation" -> EtDynamicSaturationNode(id, type)
    "MultibandSaturation" -> EtMultibandSaturationNode(id, type, sr)
    "SubSynth" -> EtSubSynthNode(id, type, sr)
    "AttackTonalBalance" -> EtAttackTonalBalanceNode(id, type, sr)
    "PowerAmpSag" -> EtPowerAmpSagNode(id, type, sr)
    "MultibandCompressor" -> EtMultibandDynNode(id, type, sr, false)
    "MultibandExpander" -> EtMultibandDynNode(id, type, sr, true)
    "MultibandTransient" -> EtMultibandTransientNode(id, type, sr)
    "WowFlutter" -> EtWowFlutterNode(id, type, sr)
    "RotarySpeaker" -> EtRotarySpeakerNode(id, type, sr)
    "FrequencyShifter" -> EtFrequencyShifterNode(id, type, sr)
    "PitchShifter" -> EtPitchShifterNode(id, type, sr)
    "DopplerDistortion" -> EtDopplerDistortionNode(id, type, sr)
    "HornResonator", "HornResonatorPlus" -> EtHornResonatorNode(id, type, sr)
    "ModalResonator" -> EtModalResonatorNode(id, type, sr)
    "AdaptivePredictionEffect" -> EtAdaptivePredictionNode(id, type, sr)
    "NoiseReduction" -> EtNoiseReductionNode(id, type, sr)
    "AMRadioSimulator", "FMRadioSimulator", "SWRadioSimulator", "TVAudioSimulator" -> EtRadioSimNode(id, type, sr)
    "CassetteArtifacts", "TapeArtifacts", "VinylArtifacts", "VinylSimulator" -> EtAnalogMediaNode(id, type, sr)
    "DigitalErrorEmulator", "BluetoothSBCSimulator", "MP3CodecSimulator", "MDSimulator", "G726ADPCMSimulator", "GSMFullRateSimulator", "DSD64IMDSimulator" -> EtCodecSimNode(id, type, sr)
    "RoomEQ", "HeadphoneEQ", "FiveBandFIRPEQ", "GroupDelayEQ", "GroupDelayPEQ" -> EtEqGainPassNode(id, type)
    "FiveBandDynamicEQ" -> EtFiveBandDynEqNode(id, type, sr)
    "TonalBalanceEQ" -> EtTonalBalanceEqNode(id, type, sr)
    "EarphoneCableSim" -> EtEarphoneCableSimNode(id, type, sr)
    "MultibandBalance" -> EtMultibandBalanceNode(id, type, sr)
    "PitchShifterHQ" -> EtPitchShifterNode(id, type, sr)
    "Matrix" -> MatrixNode(id, type)
    "PhaseSelectEQ" -> EtPhaseSelectEqNode(id, type, sr)
    "JustIntonation", "ModeSwap", "Swing" -> PassthroughNode64(id, type)
    "AnalogMeter", "ChromaSpiral", "LevelMeter", "NoteSpectrogram", "Oscilloscope",
    "PitchMeter", "RhythmAnalyzer", "Spectrogram", "SpectrumAnalyzer", "StereoMeter" -> PassthroughNode64(id, type)
    else -> createLegacyMappedFxNode(id, type, sr)
}

private fun createLegacyMappedFxNode(id: String, type: String, sr: Int): FxNode64 = when (resolveOfficialEffeTuneType(type)) {
    "Subsonic HPF / LPF" -> SubsonicNode(id, type, sr)
    "Tilt Tone Control" -> TiltNode(id, type, sr)
    "15Band GEQ" -> Geq15Node(id, type, sr)
    "Loudness Equalizer" -> LoudnessEqNode(id, type, sr)
    "DC Offset" -> DcOffsetNode(id, type, sr)
    "Matrix" -> MatrixNode(id, type)
    "Channel Trim & Balance" -> TrimBalanceNode(id, type)
    "Polarity & Channel Utility" -> PolarityNode(id, type)
    "M/S Stereo Widener" -> MsWidenerNode(id, type, sr)
    "Stereo Blend" -> StereoBlendNode(id, type, sr)
    "Crossfeed Matrix" -> CrossfeedNode(id, type, sr)
    "Crosstalk Cancellation" -> XtcNode(id, type, sr)
    "Time Alignment" -> TimeAlignNode(id, type, sr)
    "Group Delay EQ" -> GroupDelayNode(id, type, sr)
    "Precision Stereo Delay" -> StereoDelayNode(id, type, sr)
    "Tube Simulator" -> TubeSimNode(id, type, sr)
    "Tape Saturation" -> TapeSatNode(id, type, sr)
    "Harmonic Exciter" -> ExciterNode(id, type, sr)
    "Harmonic Distortion" -> HarmonicDistNode(id, type, sr)
    "Hard Clipping" -> HardClipNode(id, type, sr)
    "Bass Extender" -> BassExtNode(id, type, sr)
    "Multiband Saturation" -> MbSatNode(id, type, sr)
    "Multiband Comp" -> MbComp5Node(id, type, sr)
    "Master Limiter" -> LimiterNode(id, type, sr)
    "Compressor" -> CompNode(id, type, sr)
    "Expander" -> ExpanderNode(id, type, sr)
    "Noise Gate" -> GateNode(id, type, sr)
    "Auto Leveler" -> LevelerNode(id, type, sr)
    "Transient Shaper" -> TransientNode(id, type, sr)
    "De-Harshness Dynamic" -> DeHarshNode(id, type, sr)
    "Hum Remover" -> HumRemoverNode(id, type, sr)
    "FDN Reverb", "Studio Room Reverb", "Concert Hall", "IR Reverb" -> FdnReverbNode(id, type, sr)
    "Dattorro Plate Reverb" -> DattorroNode(id, type, sr)
    "Analog BBD Chorus" -> ChorusNode(id, type, sr)
    "Flanger" -> FlangerNode(id, type, sr)
    "Phaser" -> PhaserNode(id, type, sr)
    "Tremolo" -> TremoloNode(id, type, sr)
    "Auto Pan" -> AutoPanNode(id, type, sr)
    "Auto Filter" -> AutoFilterNode(id, type, sr)
    "Pitch Shifter" -> PitchShiftNode(id, type, sr)
    "Frequency Shifter" -> FreqShiftNode(id, type, sr)
    "Comb Resonator" -> CombNode(id, type, sr)
    "Bit & Rate Reducer" -> BitReducerNode(id, type)
    "Dither & Noise Shaper" -> DitherNode(id, type)
    "Vinyl Texture" -> VinylNode(id, type, sr)
    "Cassette Artifacts" -> CassetteNode(id, type, sr)
    "Noise Blender" -> NoiseBlenderNode(id, type, sr)
    "Hum Generator" -> HumGenNode(id, type, sr)
    "Simple Jitter" -> JitterNode(id, type, sr)
    "Digital Error Emulator" -> DigitalErrorNode(id, type, sr)
    "AM/FM/Shortwave Radio" -> RadioNode(id, type, sr)
    "Oscillator" -> OscillatorNode(id, type, sr)
    else -> PassthroughNode64(id, type)
}

private class SubsonicNode(override val id: String, override val type: String, private val sr: Int) : FxNode64 {
    private val hp = StereoBiquad(); private val lp = StereoBiquad()
    override fun updateParams(params: Map<String, Double>) {
        hp.hp((params["hpf"] ?: 24.0).coerceIn(15.0, sr * 0.45), 0.7071, sr)
        val lf = params["lpf"] ?: 20000.0
        if (lf < sr * 0.46) lp.lp(lf.coerceIn(500.0, sr * 0.46), 0.7071, sr) else lp.unity()
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        for (i in 0 until frames) { bufL[i] = lp.stepL(hp.stepL(bufL[i])); bufR[i] = lp.stepR(hp.stepR(bufR[i])) }
    }
}

private class TiltNode(override val id: String, override val type: String, private val sr: Int) : FxNode64 {
    private val lo = StereoBiquad(); private val hi = StereoBiquad()
    override fun updateParams(params: Map<String, Double>) {
        val pv = (params["pivot"] ?: 1000.0).coerceIn(200.0, 4000.0); val tl = (params["tilt"] ?: 0.0).coerceIn(-10.0, 10.0)
        lo.ls(pv, 0.7071, -tl, sr); hi.hs(pv, 0.7071, tl, sr)
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        for (i in 0 until frames) { bufL[i] = hi.stepL(lo.stepL(bufL[i])); bufR[i] = hi.stepR(lo.stepR(bufR[i])) }
    }
}

private class Geq15Node(override val id: String, override val type: String, private val sr: Int) : FxNode64 {
    private val freqs = doubleArrayOf(25.0, 40.0, 63.0, 100.0, 160.0, 250.0, 400.0, 630.0, 1000.0, 1600.0, 2500.0, 4000.0, 6300.0, 10000.0, 16000.0)
    private val bqs = Array(15) { StereoBiquad() }; private val act = BooleanArray(15); private var pg = 1.0
    override fun updateParams(params: Map<String, Double>) {
        pg = 10.0.pow((params["preGain"] ?: 0.0).coerceIn(-12.0, 12.0) / 20.0)
        for (i in 0 until 15) { val g = (params["g$i"] ?: 0.0).coerceIn(-12.0, 12.0); act[i] = abs(g) >= 0.01; bqs[i].pk(freqs[i], 2.145, g, sr) }
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        for (i in 0 until frames) {
            var l = bufL[i] * pg; var r = bufR[i] * pg
            for (b in 0 until 15) if (act[b]) { l = bqs[b].stepL(l); r = bqs[b].stepR(r) }
            bufL[i] = l; bufR[i] = r
        }
    }
}

private class LoudnessEqNode(override val id: String, override val type: String, private val sr: Int) : FxNode64 {
    private val sL = StereoBiquad(); private val lL = StereoBiquad(); private val mP = StereoBiquad(); private val hS = StereoBiquad()
    override fun updateParams(params: Map<String, Double>) {
        val att = (-(params["levelDb"] ?: -15.0)).coerceIn(-10.0, 40.0) * ((params["amount"] ?: 100.0).coerceIn(0.0, 100.0) * 0.01)
        val bw = (params["bassWeight"] ?: 100.0).coerceIn(0.0, 150.0) * 0.01
        val tw = (params["trebleWeight"] ?: 100.0).coerceIn(0.0, 150.0) * 0.01
        sL.ls(55.0, 0.65, att * 0.32 * bw, sr); lL.ls(180.0, 0.70, att * 0.14 * bw, sr)
        mP.pk(2800.0, 0.90, -att * 0.06, sr); hS.hs(9500.0, 0.70, att * 0.15 * tw, sr)
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        for (i in 0 until frames) {
            bufL[i] = hS.stepL(mP.stepL(lL.stepL(sL.stepL(bufL[i]))))
            bufR[i] = hS.stepR(mP.stepR(lL.stepR(sL.stepR(bufR[i]))))
        }
    }
}

private class DcOffsetNode(override val id: String, override val type: String, private val sr: Int) : FxNode64 {
    private val hp = StereoBiquad(); private var rem = true; private var oL = 0.0; private var oR = 0.0
    override fun updateParams(params: Map<String, Double>) {
        rem = (params["removeDc"] ?: 1.0) >= 0.5; hp.hp((params["hpfHz"] ?: 10.0).coerceIn(2.0, 40.0), 0.7071, sr)
        oL = (params["offsetL"] ?: 0.0).coerceIn(-50.0, 50.0) * 0.01; oR = (params["offsetR"] ?: 0.0).coerceIn(-50.0, 50.0) * 0.01
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        for (i in 0 until frames) { bufL[i] = (if (rem) hp.stepL(bufL[i]) else bufL[i]) + oL; bufR[i] = (if (rem) hp.stepR(bufR[i]) else bufR[i]) + oR }
    }
}

private class MatrixNode(override val id: String, override val type: String) : FxNode64 {
    // Official EffeTune basics/matrix.js routing string parser & mixer (default diagonal stereo "0011")
    private var lastMx: String = "0011"
    private var routeInputs = IntArray(4)
    private var routeOutputs = IntArray(4)
    private var routePhase = DoubleArray(4)
    private var routeCount = 2

    init {
        parseRouting("0011")
    }

    private fun hexToInt(ch: Char): Int = when (ch) {
        in '0'..'9' -> ch - '0'
        in 'a'..'f' -> 10 + (ch - 'a')
        in 'A'..'F' -> 10 + (ch - 'A')
        else -> -1
    }

    private fun parseRouting(matrixParam: String) {
        val cap = if (matrixParam.isNotEmpty()) matrixParam.length else 1
        if (routeInputs.size < cap) {
            routeInputs = IntArray(cap)
            routeOutputs = IntArray(cap)
            routePhase = DoubleArray(cap)
        }
        var count = 0
        var i = 0
        while (i < matrixParam.length) {
            var phaseMul = 1.0
            if (matrixParam[i] == 'p') {
                phaseMul = -1.0
                i++
            }
            if (i + 1 >= matrixParam.length) break
            val inCh = hexToInt(matrixParam[i])
            val outCh = hexToInt(matrixParam[i + 1])
            if (inCh in 0..1 && outCh in 0..1) {
                routeInputs[count] = inCh
                routeOutputs[count] = outCh
                routePhase[count] = phaseMul
                count++
            }
            i += 2
        }
        routeCount = count
        lastMx = matrixParam
    }

    override fun updateParams(params: Map<String, Double>) {
        // Official Matrix uses string parameter `mx` (aliased as `matrixRoutes`).
    }

    override fun updateStringParams(params: Map<String, String>) {
        val mx = params["mx"] ?: params["matrixRoutes"] ?: "0011"
        if (mx != lastMx) {
            parseRouting(mx)
        }
    }

    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        val rCount = routeCount
        val rIn = routeInputs
        val rOut = routeOutputs
        val rPh = routePhase
        for (i in 0 until frames) {
            val inL = bufL[i]
            val inR = bufR[i]
            var outL = 0.0
            var outR = 0.0
            for (r in 0 until rCount) {
                val src = if (rIn[r] == 0) inL else inR
                val scaled = src * rPh[r]
                if (rOut[r] == 0) outL += scaled else outR += scaled
            }
            bufL[i] = outL
            bufR[i] = outR
        }
    }
}

private class TrimBalanceNode(override val id: String, override val type: String) : FxNode64 {
    private var gL = 1.0; private var gR = 1.0
    override fun updateParams(params: Map<String, Double>) {
        val t = 10.0.pow((params["trim"] ?: 0.0).coerceIn(-12.0, 12.0) / 20.0); val b = ((params["balance"] ?: 0.0) / 100.0).coerceIn(-1.0, 1.0)
        val iL = if ((params["invertL"] ?: 0.0) >= 0.5) -1.0 else 1.0; val iR = if ((params["invertR"] ?: 0.0) >= 0.5) -1.0 else 1.0
        gL = t * (if (b > 0) 1 - b else 1.0) * iL; gR = t * (if (b < 0) 1 + b else 1.0) * iR
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) { for (i in 0 until frames) { bufL[i] *= gL; bufR[i] *= gR } }
}

private class PolarityNode(override val id: String, override val type: String) : FxNode64 {
    private var rt = 0; private var gL = 1.0; private var gR = 1.0
    override fun updateParams(params: Map<String, Double>) {
        rt = (params["route"] ?: 0.0).roundToInt().coerceIn(0, 4)
        gL = if ((params["muteL"] ?: 0.0) >= 0.5) 0.0 else if ((params["invertL"] ?: 0.0) >= 0.5) -1.0 else 1.0
        gR = if ((params["muteR"] ?: 0.0) >= 0.5) 0.0 else if ((params["invertR"] ?: 0.0) >= 0.5) -1.0 else 1.0
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        for (i in 0 until frames) {
            var l = bufL[i]; var r = bufR[i]
            when (rt) { 1 -> { val t = l; l = r; r = t }; 2, 3 -> { val m = 0.5 * (l + r); l = m; r = m }; 4 -> { val s = 0.5 * (l - r); l = s; r = -s } }
            bufL[i] = l * gL; bufR[i] = r * gR
        }
    }
}

private class MsWidenerNode(override val id: String, override val type: String, private val sr: Int) : FxNode64 {
    private val h1 = StereoBiquad(); private val h2 = StereoBiquad(); private var mg = 1.0; private var w = 1.18; private var bm = true
    override fun updateParams(params: Map<String, Double>) {
        w = (params["width"] ?: 118.0).coerceIn(0.0, 200.0) * 0.01; mg = 10.0.pow((params["center"] ?: 0.0).coerceIn(-6.0, 6.0) / 20.0)
        val hz = (params["bassMono"] ?: 90.0).coerceIn(20.0, 300.0); bm = hz > 22.0; if (bm) { h1.hp(hz, 0.7071, sr); h2.hp(hz, 0.7071, sr) }
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        for (i in 0 until frames) {
            val m = 0.5 * (bufL[i] + bufR[i]) * mg; var s = 0.5 * (bufL[i] - bufR[i])
            if (bm) s = h2.stepL(h1.stepL(s)); s *= w; bufL[i] = m + s; bufR[i] = m - s
        }
    }
}

private class StereoBlendNode(override val id: String, override val type: String, private val sr: Int) : FxNode64 {
    private val hp = StereoBiquad(); private var w = 1.0; private var mG = 1.0; private var sG = 1.0; private var pL = 1.0; private var pR = 1.0; private var bm = false
    override fun updateParams(params: Map<String, Double>) {
        w = (params["blend"] ?: 100.0).coerceIn(0.0, 200.0) * 0.01
        val ms = (params["msBalance"] ?: 0.0).coerceIn(-100.0, 100.0) * 0.01
        mG = if (ms > 0) 1 - 0.5 * ms else 1.0; sG = if (ms < 0) 1 + 0.5 * ms else 1.0
        val ang = ((params["pan"] ?: 0.0).coerceIn(-100.0, 100.0) * 0.01 + 1.0) * 0.25 * PI
        pL = cos(ang) * 1.4142135623730951; pR = sin(ang) * 1.4142135623730951
        val b = params["bassMono"] ?: 20.0; bm = b > 24.0; if (bm) hp.hp(b.coerceIn(25.0, 250.0), 0.7071, sr)
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        for (i in 0 until frames) {
            val m = 0.5 * (bufL[i] + bufR[i]) * mG; var s = 0.5 * (bufL[i] - bufR[i]); if (bm) s = hp.stepL(s); s *= w * sG
            bufL[i] = (m + s) * pL; bufR[i] = (m - s) * pR
        }
    }
}

private class CrossfeedNode(override val id: String, override val type: String, private val sr: Int) : FxNode64 {
    private val mask = 255; private val dL = DoubleArray(256); private val dR = DoubleArray(256); private val lp = StereoBiquad()
    private var wp = 0; private var ds = 14.0; private var cf = 0.15; private var dir = 0.85
    override fun updateParams(params: Map<String, Double>) {
        cf = ((params["feed"] ?: 35.0).coerceIn(0.0, 100.0) / 100.0) * 0.45; dir = 1.0 / (1.0 + cf)
        lp.lp((params["cutoff"] ?: 720.0).coerceIn(300.0, sr * 0.45), 0.7071, sr)
        ds = ((params["delay"] ?: 0.3).coerceIn(0.1, 0.8) / 1000.0) * sr
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        for (i in 0 until frames) {
            val xL = bufL[i]; val xR = bufR[i]; dL[wp] = xL; dR[wp] = xR
            val cL = lp.stepL(readCubic(dL, mask, wp, ds)) * cf * dir; val cR = lp.stepR(readCubic(dR, mask, wp, ds)) * cf * dir
            wp = (wp + 1) and mask; bufL[i] = xL * dir + cR; bufR[i] = xR * dir + cL
        }
    }
}

private class XtcNode(override val id: String, override val type: String, private val sr: Int) : FxNode64 {
    private val mask = 255; private val fbL = DoubleArray(256); private val fbR = DoubleArray(256); private val hp = StereoBiquad(); private val lp = StereoBiquad()
    private var wp = 0; private var ds = 6.0; private var al = 0.56; private var nrm = 0.87; private var wet = 1.0
    override fun updateParams(params: Map<String, Double>) {
        val hr = ((params["spanDeg"] ?: 30.0).coerceIn(10.0, 60.0) * 0.5 * PI) / 180.0
        ds = ((0.0875 / 343.0) * (hr + sin(hr)) * sr).coerceIn(1.0, 200.0)
        al = 10.0.pow((params["attenDb"] ?: -4.5).coerceIn(-15.0, -1.5) / 20.0).coerceIn(0.0, 0.84)
        nrm = 1.0 / sqrt(1 + al * al); wet = (params["mix"] ?: 100.0).coerceIn(0.0, 100.0) * 0.01
        hp.hp((params["lowCut"] ?: 150.0).coerceIn(60.0, 500.0), 0.7071, sr); lp.lp((params["highCut"] ?: 6000.0).coerceIn(2000.0, 14000.0), 0.7071, sr)
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        val dry = 1 - wet
        for (i in 0 until frames) {
            val xL = bufL[i]; val xR = bufR[i]; val p = (wp - 1) and mask
            val fR = lp.stepL(hp.stepL(readCubic(fbR, mask, p, max(0.0, ds - 1)))); val fL = lp.stepR(hp.stepR(readCubic(fbL, mask, p, max(0.0, ds - 1))))
            val yL = xL - al * fR; val yR = xR - al * fL; fbL[wp] = yL.coerceIn(-8.0, 8.0); fbR[wp] = yR.coerceIn(-8.0, 8.0)
            wp = (wp + 1) and mask; bufL[i] = dry * xL + wet * yL * nrm; bufR[i] = dry * xR + wet * yR * nrm
        }
    }
}

private class TimeAlignNode(override val id: String, override val type: String, private val sr: Int) : FxNode64 {
    private val mask = nextPow2((0.06 * sr).toInt() + 512) - 1; private val bL = DoubleArray(mask + 1); private val bR = DoubleArray(mask + 1)
    private var wp = 0; private var tL = 0.0; private var tR = 0.0; private var cL = 0.0; private var cR = 0.0; private var sL = 1.0; private var sR = 1.0
    override fun updateParams(params: Map<String, Double>) {
        val rL = (params["delayL"] ?: 0.0).coerceIn(0.0, 50.0) * 0.001 * sr + (params["samplesL"] ?: 0.0).coerceIn(-200.0, 200.0)
        val rR = (params["delayR"] ?: 0.0).coerceIn(0.0, 50.0) * 0.001 * sr + (params["samplesR"] ?: 0.0).coerceIn(-200.0, 200.0)
        val sh = min(0.0, min(rL, rR)); tL = (rL - sh).coerceIn(0.0, (mask - 4).toDouble()); tR = (rR - sh).coerceIn(0.0, (mask - 4).toDouble())
        sL = if ((params["invertL"] ?: 0.0) >= 0.5) -1.0 else 1.0; sR = if ((params["invertR"] ?: 0.0) >= 0.5) -1.0 else 1.0
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        for (i in 0 until frames) {
            bL[wp] = bufL[i]; bR[wp] = bufR[i]; cL += (tL - cL) * 0.02; cR += (tR - cR) * 0.02
            bufL[i] = readCubic(bL, mask, wp, cL) * sL; bufR[i] = readCubic(bR, mask, wp, cR) * sR; wp = (wp + 1) and mask
        }
    }
}

private class GroupDelayNode(override val id: String, override val type: String, private val sr: Int) : FxNode64 {
    private val aps = Array(12) { StereoBiquad() }; private val stg = intArrayOf(1, 0, 0)
    override fun updateParams(params: Map<String, Double>) {
        val cfgs = arrayOf(Triple(params["f1"] ?: 120.0, params["q1"] ?: 1.5, (params["s1"] ?: 1.0).roundToInt().coerceIn(0, 4)),
            Triple(params["f2"] ?: 800.0, params["q2"] ?: 1.2, (params["s2"] ?: 0.0).roundToInt().coerceIn(0, 4)),
            Triple(params["f3"] ?: 3500.0, params["q3"] ?: 1.0, (params["s3"] ?: 0.0).roundToInt().coerceIn(0, 4)))
        for (s in 0 until 3) { stg[s] = cfgs[s].third; for (k in 0 until 4) aps[s * 4 + k].ap2(cfgs[s].first, cfgs[s].second, sr) }
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        for (i in 0 until frames) {
            var l = bufL[i]; var r = bufR[i]
            for (k in 0 until stg[0]) { l = aps[k].stepL(l); r = aps[k].stepR(r) }
            for (k in 0 until stg[1]) { l = aps[4 + k].stepL(l); r = aps[4 + k].stepR(r) }
            for (k in 0 until stg[2]) { l = aps[8 + k].stepL(l); r = aps[8 + k].stepR(r) }
            bufL[i] = l; bufR[i] = r
        }
    }
}

private class StereoDelayNode(override val id: String, override val type: String, private val sr: Int) : FxNode64 {
    private val mask = nextPow2(sr + 64) - 1; private val bL = FloatArray(mask + 1); private val bR = FloatArray(mask + 1)
    private val damp = StereoBiquad().apply { lp(9000.0, 0.7071, sr) }
    private var wp = 0; private var dL = 0.0; private var dR = 0.0; private var sFb = 0.16; private var cFb = 0.05; private var mix = 0.15
    override fun updateParams(params: Map<String, Double>) {
        dL = ((params["timeL"] ?: 140.0).coerceIn(1.0, 900.0) / 1000) * sr; dR = ((params["timeR"] ?: 210.0).coerceIn(1.0, 900.0) / 1000) * sr
        val fb = (params["feedback"] ?: 22.0).coerceIn(0.0, 85.0) * 0.01; val cf = (params["crossFeed"] ?: 25.0).coerceIn(0.0, 100.0) * 0.01
        sFb = fb * (1 - cf); cFb = fb * cf; mix = (params["mix"] ?: 15.0).coerceIn(0.0, 80.0) * 0.01
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        val dry = 1 - mix * 0.5
        for (i in 0 until frames) {
            val tL = readCubic(bL, mask, (wp - 1) and mask, max(0.0, dL - 1)); val tR = readCubic(bR, mask, (wp - 1) and mask, max(0.0, dR - 1))
            val fL = damp.stepL(tL); val fR = damp.stepR(tR)
            bL[wp] = (bufL[i] + fL * sFb + fR * cFb).toFloat(); bR[wp] = (bufR[i] + fR * sFb + fL * cFb).toFloat()
            wp = (wp + 1) and mask; bufL[i] = bufL[i] * dry + tL * mix; bufR[i] = bufR[i] * dry + tR * mix
        }
    }
}

private class TubeSimNode(override val id: String, override val type: String, private val sr: Int) : FxNode64 {
    private val tone = StereoBiquad(); private var dxL = 0.0; private var dyL = 0.0; private var dxR = 0.0; private var dyR = 0.0
    private var pL = 0.0; private var pR = 0.0; private var sagEnv = 0.0
    private var cir = 0; private var k = 3.0; private var bias = 0.12; private var sag = 0.2; private var wet = 0.65
    private val sAtk = exp(-1.0 / (0.015 * sr)); private val sRel = exp(-1.0 / (0.14 * sr)); private val dcR = 1.0 - (2 * PI * 10) / sr
    override fun updateParams(params: Map<String, Double>) {
        cir = (params["circuit"] ?: 0.0).roundToInt().coerceIn(0, 2); k = 0.5 + (params["drive"] ?: 24.0).coerceIn(0.0, 100.0) * 0.12
        bias = (params["bias"] ?: 12.0).coerceIn(-50.0, 50.0) * 0.01; sag = (params["sag"] ?: 20.0).coerceIn(0.0, 100.0) * 0.01
        wet = (params["mix"] ?: 65.0).coerceIn(0.0, 100.0) * 0.01; tone.hs(3200.0, 0.7071, (params["tone"] ?: 0.8).coerceIn(-6.0, 6.0), sr)
    }
    private fun shp(x: Double, b: Double): Double = when (cir) {
        1 -> 0.8 * (tanh(k * 1.25 * (x + b * 0.12)) / (tanh(k * 1.25).takeIf { it != 0.0 } ?: 1.0)) + 0.2 * tanh(k * 0.6 * x * x * x)
        2 -> tanh(k * 0.85 * (x + b * 0.3 + 0.12 * x * x)) / (tanh(k * 0.85).takeIf { it != 0.0 } ?: 1.0)
        else -> tanh(k * ((if (x >= 0) x * (1 + 0.28 * min(1.0, k * 0.1)) else x * (1 - 0.14 * min(1.0, k * 0.1))) + b * 0.25)) / (tanh(k).takeIf { it != 0.0 } ?: 1.0)
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        val dry = 1 - wet
        for (i in 0 until frames) {
            val xL = bufL[i]; val xR = bufR[i]; val pk = max(abs(xL), abs(xR)); val sc = if (pk > sagEnv) sAtk else sRel
            sagEnv = sc * sagEnv + (1 - sc) * pk; val db = bias - sag * sagEnv * 0.35; val dg = 1.0 / (1.0 + sag * sagEnv * 0.35)
            val mL = 0.5 * (pL + xL); val mR = 0.5 * (pR + xR); pL = xL; pR = xR
            val sL = 0.5 * (shp(mL * dg, db) + shp(xL * dg, db)); val sR = 0.5 * (shp(mR * dg, db) + shp(xR * dg, db))
            val dL = sL - dxL + dcR * dyL; dxL = sL; dyL = dL; val dR = sR - dxR + dcR * dyR; dxR = sR; dyR = dR
            bufL[i] = dry * xL + wet * tone.stepL(dL); bufR[i] = dry * xR + wet * tone.stepR(dR)
        }
    }
}

private class TapeSatNode(override val id: String, override val type: String, private val sr: Int) : FxNode64 {
    private val bmp = StereoBiquad(); private val lp = StereoBiquad(); private var drv = 1.8; private var wet = 0.5
    override fun updateParams(params: Map<String, Double>) {
        val sat = (params["saturation"] ?: 28.0).coerceIn(0.0, 100.0); drv = 0.6 + sat / 100.0 * 4.5
        wet = if (sat > 0) (0.45 + sat / 180.0).coerceIn(0.0, 1.0) else 0.0
        bmp.ls(85.0, 0.7071, (params["headBump"] ?: 1.4).coerceIn(0.0, 6.0), sr); lp.lp((params["hfRoll"] ?: 15800.0).coerceIn(3000.0, sr * 0.45), 0.7071, sr)
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        val nrm = tanh(drv).takeIf { it != 0.0 } ?: 1.0; val dry = 1 - wet
        for (i in 0 until frames) {
            bufL[i] = dry * bufL[i] + wet * lp.stepL(bmp.stepL(tanh(bufL[i] * drv) / nrm))
            bufR[i] = dry * bufR[i] + wet * lp.stepR(bmp.stepR(tanh(bufR[i] * drv) / nrm))
        }
    }
}

private class ExciterNode(override val id: String, override val type: String, private val sr: Int) : FxNode64 {
    private val pre = StereoBiquad(); private val post = StereoBiquad(); private var drv = 3.0; private var mix = 0.22
    override fun updateParams(params: Map<String, Double>) {
        val f = (params["freq"] ?: 4800.0).coerceIn(1500.0, sr * 0.45); pre.hp(f, 0.7071, sr); post.hp(f, 0.7071, sr)
        drv = 1 + (params["harmonics"] ?: 26.0).coerceIn(0.0, 100.0) / 100.0 * 9.0; mix = (params["mix"] ?: 30.0).coerceIn(0.0, 100.0) / 100.0 * 0.75
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        for (i in 0 until frames) {
            val hL = pre.stepL(bufL[i]); val hR = pre.stepR(bufR[i])
            bufL[i] += post.stepL(tanh(drv * (hL + 0.14 * hL * hL)) * 0.75) * mix
            bufR[i] += post.stepR(tanh(drv * (hR + 0.14 * hR * hR)) * 0.75) * mix
        }
    }
}

private class HarmonicDistNode(override val id: String, override val type: String, private val sr: Int) : FxNode64 {
    private var pL = 0.0; private var pR = 0.0; private var dxL = 0.0; private var dyL = 0.0; private var dxR = 0.0; private var dyR = 0.0
    private var drv = 1.4; private var inv = 1.0; private var h2 = 0.25; private var h3 = 0.15; private var h4 = 0.0; private var h5 = 0.0; private var wet = 0.5
    private val dcR = 1.0 - (2 * PI * 10) / sr
    override fun updateParams(params: Map<String, Double>) {
        drv = 10.0.pow((params["drive"] ?: 3.0).coerceIn(0.0, 18.0) / 20.0); inv = 1.0 / max(1.0, sqrt(drv))
        h2 = (params["h2"] ?: 25.0).coerceIn(0.0, 100.0) * 0.01; h3 = (params["h3"] ?: 15.0).coerceIn(0.0, 100.0) * 0.01
        h4 = (params["h4"] ?: 0.0).coerceIn(0.0, 100.0) * 0.01; h5 = (params["h5"] ?: 0.0).coerceIn(0.0, 100.0) * 0.01
        wet = (params["mix"] ?: 50.0).coerceIn(0.0, 100.0) * 0.01
    }
    private fun ch(x: Double): Double { val xc = x.coerceIn(-1.5, 1.5); val x2 = xc * xc; val x3 = x2 * xc; val x4 = x2 * x2; return tanh(xc + 0.25 * (h2 * 2 * x2 + h3 * (4 * x3 - 3 * xc) + h4 * (8 * x4 - 8 * x2) + h5 * (16 * x4 * xc - 20 * x3 + 5 * xc))) }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        val dry = 1 - wet
        for (i in 0 until frames) {
            val xL = bufL[i]; val xR = bufR[i]; val mL = 0.5 * (pL + xL); val mR = 0.5 * (pR + xR); pL = xL; pR = xR
            val sL = 0.5 * (ch(mL * drv) + ch(xL * drv)) * inv; val sR = 0.5 * (ch(mR * drv) + ch(xR * drv)) * inv
            val dL = sL - dxL + dcR * dyL; dxL = sL; dyL = dL; val dR = sR - dxR + dcR * dyR; dxR = sR; dyR = dR
            bufL[i] = dry * xL + wet * dL; bufR[i] = dry * xR + wet * dR
        }
    }
}

private class HardClipNode(override val id: String, override val type: String, private val sr: Int) : FxNode64 {
    private var pL = 0.0; private var pR = 0.0; private var dxL = 0.0; private var dyL = 0.0; private var dxR = 0.0; private var dyR = 0.0
    private var th = 0.707; private var drv = 1.4; private var kn = 0.0; private var asy = 0.0; private var outG = 1.0; private var wet = 1.0
    private val dcR = 1.0 - (2 * PI * 10) / sr
    override fun updateParams(params: Map<String, Double>) {
        th = 10.0.pow((params["threshold"] ?: -3.0).coerceIn(-24.0, 0.0) / 20.0); drv = 10.0.pow((params["drive"] ?: 3.0).coerceIn(0.0, 24.0) / 20.0)
        kn = (params["knee"] ?: 0.0).coerceIn(0.0, 100.0) * 0.01; asy = (params["asymmetry"] ?: 0.0).coerceIn(-50.0, 50.0) * 0.01
        outG = 10.0.pow((params["output"] ?: 0.0).coerceIn(-12.0, 6.0) / 20.0); wet = (params["mix"] ?: 100.0).coerceIn(0.0, 100.0) * 0.01
    }
    private fun cl(x: Double): Double {
        val pT = th * (1 + asy * 0.4); val nT = th * (1 - asy * 0.4)
        if (kn <= 0.01) return if (x > pT) pT else if (x < -nT) -nT else x
        val lim = if (x >= 0) pT else nT; val ax = abs(x); val ks = lim * (1 - kn * 0.65); if (ax <= ks) return x
        val sp = max(1e-6, lim - ks); val sh = ks + sp * tanh((ax - ks) / sp); return if (x >= 0) sh else -sh
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        val dry = 1 - wet
        for (i in 0 until frames) {
            val xL = bufL[i]; val xR = bufR[i]; var aL = 0.0; var aR = 0.0
            for (k in 1..4) { val t = k * 0.25; aL += cl((pL + (xL - pL) * t) * drv); aR += cl((pR + (xR - pR) * t) * drv) }
            pL = xL; pR = xR; var yL = aL * 0.25 * outG; var yR = aR * 0.25 * outG
            if (abs(asy) > 1e-4) {
                val dL = yL - dxL + dcR * dyL; dxL = yL; dyL = dL; yL = dL
                val dR = yR - dxR + dcR * dyR; dxR = yR; dyR = dR; yR = dR
            }
            bufL[i] = dry * xL + wet * yL; bufR[i] = dry * xR + wet * yR
        }
    }
}

private class BassExtNode(override val id: String, override val type: String, private val sr: Int) : FxNode64 {
    private val lp1 = StereoBiquad(); private val lp2 = StereoBiquad(); private val bpH = StereoBiquad(); private val bpL = StereoBiquad(); private val tHp = StereoBiquad()
    private var dxL = 0.0; private var dyL = 0.0; private var dxR = 0.0; private var dyR = 0.0; private var inten = 0.45; private var subD = 0.0; private var useT = true
    private val dcR = 1.0 - (2 * PI * 18) / sr
    override fun updateParams(params: Map<String, Double>) {
        val fc = (params["cutoff"] ?: 90.0).coerceIn(40.0, 180.0); lp1.lp(fc, 0.7071, sr); lp2.lp(fc, 0.7071, sr)
        bpH.hp(fc * 1.05, 0.7071, sr); bpL.lp((fc * 3.4).coerceIn(150.0, 900.0), 0.7071, sr)
        inten = (params["intensity"] ?: 45.0).coerceIn(0.0, 100.0) * 0.01; subD = 10.0.pow((params["subGain"] ?: 0.0).coerceIn(-12.0, 12.0) / 20.0) - 1.0
        val th = params["tightHpf"] ?: 28.0; useT = th > 22.0; if (useT) tHp.hp(th.coerceIn(22.0, 80.0), 0.7071, sr)
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        for (i in 0 until frames) {
            val bL = if (useT) tHp.stepL(bufL[i]) else bufL[i]; val bR = if (useT) tHp.stepR(bufR[i]) else bufR[i]
            val sL = lp2.stepL(lp1.stepL(bL)); val sR = lp2.stepR(lp1.stepR(bR))
            val rL = abs(sL) * 1.15 + 0.35 * tanh(sL * 3); val rR = abs(sR) * 1.15 + 0.35 * tanh(sR * 3)
            val dL = rL - dxL + dcR * dyL; dxL = rL; dyL = dL; val dR = rR - dxR + dcR * dyR; dxR = rR; dyR = dR
            bufL[i] = bL + sL * subD + bpL.stepL(bpH.stepL(dL)) * inten * 1.4
            bufR[i] = bR + sR * subD + bpL.stepR(bpH.stepR(dR)) * inten * 1.4
        }
    }
}

private class MbSatNode(override val id: String, override val type: String, private val sr: Int) : FxNode64 {
    private val lp1a = StereoBiquad(); private val lp1b = StereoBiquad(); private val hp1a = StereoBiquad(); private val hp1b = StereoBiquad()
    private val lp2a = StereoBiquad(); private val lp2b = StereoBiquad(); private val hp2a = StereoBiquad(); private val hp2b = StereoBiquad(); private val apL = StereoBiquad()
    private var kL = 2.0; private var kM = 1.6; private var kH = 1.2; private var gL = 1.0; private var gM = 1.0; private var gH = 1.0; private var wet = 1.0
    override fun updateParams(params: Map<String, Double>) {
        val f1 = (params["xoverLow"] ?: 200.0).coerceIn(80.0, 600.0); val f2 = (params["xoverHigh"] ?: 3200.0).coerceIn(max(f1 * 2, 1000.0), 10000.0)
        lp1a.lp(f1, 0.7071, sr); lp1b.lp(f1, 0.7071, sr); hp1a.hp(f1, 0.7071, sr); hp1b.hp(f1, 0.7071, sr)
        lp2a.lp(f2, 0.7071, sr); lp2b.lp(f2, 0.7071, sr); hp2a.hp(f2, 0.7071, sr); hp2b.hp(f2, 0.7071, sr); apL.ap2(f2, 0.7071, sr)
        kL = (params["driveLow"] ?: 25.0).coerceIn(0.0, 100.0) * 0.08; kM = (params["driveMid"] ?: 20.0).coerceIn(0.0, 100.0) * 0.08; kH = (params["driveHigh"] ?: 15.0).coerceIn(0.0, 100.0) * 0.08
        gL = 10.0.pow((params["gainLow"] ?: 0.0).coerceIn(-12.0, 12.0) / 20.0); gM = 10.0.pow((params["gainMid"] ?: 0.0).coerceIn(-12.0, 12.0) / 20.0)
        gH = 10.0.pow((params["gainHigh"] ?: 0.0).coerceIn(-12.0, 12.0) / 20.0); wet = (params["mix"] ?: 100.0).coerceIn(0.0, 100.0) * 0.01
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        val nL = if (kL > 1e-4) 1 / tanh(kL) else 1.0; val nM = if (kM > 1e-4) 1 / tanh(kM) else 1.0; val nH = if (kH > 1e-4) 1 / tanh(kH) else 1.0; val dry = 1 - wet
        for (i in 0 until frames) {
            val xL = bufL[i]; val xR = bufR[i]
            val lL = apL.stepL(lp1b.stepL(lp1a.stepL(xL))); val h1L = hp1b.stepL(hp1a.stepL(xL)); val mL = lp2b.stepL(lp2a.stepL(h1L)); val hL = hp2b.stepL(hp2a.stepL(h1L))
            val lR = apL.stepR(lp1b.stepR(lp1a.stepR(xR))); val h1R = hp1b.stepR(hp1a.stepR(xR)); val mR = lp2b.stepR(lp2a.stepR(h1R)); val hR = hp2b.stepR(hp2a.stepR(h1R))
            val yL = (if (kL > 1e-4) tanh(lL * kL) * nL else lL) * gL + (if (kM > 1e-4) tanh(mL * kM) * nM else mL) * gM + (if (kH > 1e-4) tanh(hL * kH) * nH else hL) * gH
            val yR = (if (kL > 1e-4) tanh(lR * kL) * nL else lR) * gL + (if (kM > 1e-4) tanh(mR * kM) * nM else mR) * gM + (if (kH > 1e-4) tanh(hR * kH) * nH else hR) * gH
            bufL[i] = dry * xL + wet * yL; bufR[i] = dry * xR + wet * yR
        }
    }
}

private class MbComp5Node(override val id: String, override val type: String, private val sr: Int) : FxNode64 {
    private val f2L1 = StereoBiquad(); private val f2L2 = StereoBiquad(); private val f2H1 = StereoBiquad(); private val f2H2 = StereoBiquad()
    private val f1L1 = StereoBiquad(); private val f1L2 = StereoBiquad(); private val f1H1 = StereoBiquad(); private val f1H2 = StereoBiquad()
    private val b1A3 = StereoBiquad(); private val b1A4 = StereoBiquad(); private val b2A3 = StereoBiquad(); private val b2A4 = StereoBiquad()
    private val f3L1 = StereoBiquad(); private val f3L2 = StereoBiquad(); private val f3H1 = StereoBiquad(); private val f3H2 = StereoBiquad()
    private val b3A1 = StereoBiquad(); private val b3A4 = StereoBiquad(); private val f4L1 = StereoBiquad(); private val f4L2 = StereoBiquad()
    private val f4H1 = StereoBiquad(); private val f4H2 = StereoBiquad(); private val b4A1 = StereoBiquad(); private val b5A1 = StereoBiquad()
    private val thr = DoubleArray(5) { -18.0 }; private val rat = DoubleArray(5) { 2.5 }; private val kn = DoubleArray(5) { 6.0 }
    private val atk = DoubleArray(5) { exp(-1.0 / (0.015 * sr)) }; private val rel = DoubleArray(5) { exp(-1.0 / (0.14 * sr)) }
    private val gn = DoubleArray(5) { 1.0 }; private val act = BooleanArray(5) { true }; private val env = DoubleArray(5) { -90.0 }
    private val bL = DoubleArray(5); private val bR = DoubleArray(5); private var outG = 1.0; private var xo = doubleArrayOf(120.0, 500.0, 2200.0, 8000.0)
    init { updXo() }
    private fun updXo() {
        val nyq = sr * 0.44; val f1 = xo[0].coerceIn(35.0, min(400.0, nyq * 0.2)); val f2 = max(f1 * 1.4, xo[1]).coerceIn(120.0, min(2000.0, nyq * 0.4))
        val f3 = max(f2 * 1.4, xo[2]).coerceIn(500.0, min(7000.0, nyq * 0.7)); val f4 = max(f3 * 1.35, xo[3]).coerceIn(2000.0, nyq)
        f2L1.lp(f2, 0.7071, sr); f2L2.lp(f2, 0.7071, sr); f2H1.hp(f2, 0.7071, sr); f2H2.hp(f2, 0.7071, sr)
        f1L1.lp(f1, 0.7071, sr); f1L2.lp(f1, 0.7071, sr); f1H1.hp(f1, 0.7071, sr); f1H2.hp(f1, 0.7071, sr)
        b1A3.ap2(f3, 0.7071, sr); b1A4.ap2(f4, 0.7071, sr); b2A3.ap2(f3, 0.7071, sr); b2A4.ap2(f4, 0.7071, sr)
        f3L1.lp(f3, 0.7071, sr); f3L2.lp(f3, 0.7071, sr); f3H1.hp(f3, 0.7071, sr); f3H2.hp(f3, 0.7071, sr)
        b3A1.ap2(f1, 0.7071, sr); b3A4.ap2(f4, 0.7071, sr); f4L1.lp(f4, 0.7071, sr); f4L2.lp(f4, 0.7071, sr)
        f4H1.hp(f4, 0.7071, sr); f4H2.hp(f4, 0.7071, sr); b4A1.ap2(f1, 0.7071, sr); b5A1.ap2(f1, 0.7071, sr)
    }
    override fun updateParams(params: Map<String, Double>) {
        val pb = params.containsKey("b1_thresh") || params.containsKey("b3_thresh")
        val lT = params["threshold"] ?: -18.0; val lR = params["ratio"] ?: 2.5; val lA = params["attack"] ?: 15.0; val lM = params["makeup"] ?: 0.0
        val nx = doubleArrayOf(params["xover1"] ?: 120.0, params["xover2"] ?: 500.0, params["xover3"] ?: 2200.0, params["xover4"] ?: 8000.0)
        if ((0..3).any { abs(nx[it] - xo[it]) > 0.5 }) { xo = nx; updXo() }
        outG = 10.0.pow((if (pb) params["outputGain"] ?: 0.0 else lM).coerceIn(-12.0, 12.0) / 20.0)
        val off = doubleArrayOf(-1.5, -0.5, 0.0, 0.5, 1.5)
        for (i in 0 until 5) {
            val b = i + 1; thr[i] = (params["b${b}_thresh"] ?: if (pb) -18.0 else lT + off[i]).coerceIn(-60.0, 0.0)
            rat[i] = (params["b${b}_ratio"] ?: if (pb) 2.5 else lR).coerceIn(1.0, 20.0)
            atk[i] = exp(-1.0 / (((params["b${b}_atk"] ?: if (pb) (if (b <= 2) 20.0 else 10.0) else lA) / 1000.0).coerceIn(0.0005, 0.25) * sr))
            rel[i] = exp(-1.0 / (((params["b${b}_rel"] ?: if (b <= 2) 180.0 else 120.0) / 1000.0).coerceIn(0.01, 1.2) * sr))
            kn[i] = (params["b${b}_knee"] ?: 6.0).coerceIn(0.0, 24.0)
            gn[i] = 10.0.pow((params["b${b}_gain"] ?: if (pb) 1.0 else 0.0).coerceIn(-12.0, 18.0) / 20.0)
            act[i] = (params["b${b}_active"] ?: 1.0) >= 0.5
        }
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        for (i in 0 until frames) {
            val xl = bufL[i]; val xr = bufR[i]
            val loL = f2L2.stepL(f2L1.stepL(xl)); val loR = f2L2.stepR(f2L1.stepR(xr))
            val hiL = f2H2.stepL(f2H1.stepL(xl)); val hiR = f2H2.stepR(f2H1.stepR(xr))
            bL[0] = b1A4.stepL(b1A3.stepL(f1L2.stepL(f1L1.stepL(loL)))); bR[0] = b1A4.stepR(b1A3.stepR(f1L2.stepR(f1L1.stepR(loR))))
            bL[1] = b2A4.stepL(b2A3.stepL(f1H2.stepL(f1H1.stepL(loL)))); bR[1] = b2A4.stepR(b2A3.stepR(f1H2.stepR(f1H1.stepR(loR))))
            bL[2] = b3A4.stepL(b3A1.stepL(f3L2.stepL(f3L1.stepL(hiL)))); bR[2] = b3A4.stepR(b3A1.stepR(f3L2.stepR(f3L1.stepR(hiR))))
            val tL = f3H2.stepL(f3H1.stepL(hiL)); val tR = f3H2.stepR(f3H1.stepR(hiR))
            bL[3] = b4A1.stepL(f4L2.stepL(f4L1.stepL(tL))); bR[3] = b4A1.stepR(f4L2.stepR(f4L1.stepR(tR)))
            bL[4] = b5A1.stepL(f4H2.stepL(f4H1.stepL(tL))); bR[4] = b5A1.stepR(f4H2.stepR(f4H1.stepR(tR)))
            var sL = 0.0; var sR = 0.0
            for (b in 0 until 5) {
                if (!act[b]) { sL += bL[b]; sR += bR[b]; continue }
                val det = max(abs(bL[b]), abs(bR[b])); val dDb = if (det > 1e-6) 20 * log10(det) else -120.0
                val c = if (dDb > env[b]) atk[b] else rel[b]; env[b] = c * env[b] + (1 - c) * dDb
                val g = 10.0.pow(compCurve(env[b], thr[b], rat[b], kn[b]) / 20.0) * gn[b]
                sL += bL[b] * g; sR += bR[b] * g
            }
            bufL[i] = sL * outG; bufR[i] = sR * outG
        }
    }
}

private class LimiterNode(override val id: String, override val type: String, private val sr: Int) : FxNode64 {
    private val mask = nextPow2((0.012 * sr).toInt() + 16) - 1; private val dL = DoubleArray(mask + 1); private val dR = DoubleArray(mask + 1); private val pw = DoubleArray(mask + 1)
    private var pos = 0; private var look = max(16, (0.005 * sr).roundToInt()); private var ceil = 10.0.pow(-0.3 / 20.0); private var drv = 1.0
    private var atk = exp(-1.0 / (0.0012 * sr)); private var rel = exp(-1.0 / (0.08 * sr)); private var env = 1.0; private var pL = 0.0; private var pR = 0.0
    override fun updateParams(params: Map<String, Double>) {
        ceil = 10.0.pow((params["ceiling"] ?: -0.3).coerceIn(-12.0, 0.0) / 20.0); drv = 10.0.pow((params["drive"] ?: 1.5).coerceIn(0.0, 12.0) / 20.0)
        rel = exp(-1.0 / (((params["release"] ?: 80.0) / 1000.0).coerceIn(0.01, 0.5) * sr))
        look = (((params["lookahead"] ?: 5.0) / 1000.0) * sr).roundToInt().coerceIn(16, mask - 8); atk = exp(-1.0 / max(4.0, look * 0.22))
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        for (i in 0 until frames) {
            val xl = bufL[i] * drv; val xr = bufR[i] * drv; var pk = max(abs(xl), abs(xr))
            for (q in 1..3) { val t = q * 0.25; pk = max(pk, max(abs(pL * (1 - t) + xl * t), abs(pR * (1 - t) + xr * t))) }
            pL = xl; pR = xr; dL[pos] = xl; dR[pos] = xr; pw[pos] = pk
            var wMax = 0.0; for (k in 0 until look) wMax = max(wMax, pw[(pos - k) and mask])
            val rp = (pos - look) and mask; val tgt = if (wMax > ceil) ceil / wMax else 1.0
            val c = if (tgt < env) atk else rel; env = c * env + (1 - c) * tgt; val g = min(env, tgt)
            bufL[i] = (dL[rp] * g).coerceIn(-ceil, ceil); bufR[i] = (dR[rp] * g).coerceIn(-ceil, ceil); pos = (pos + 1) and mask
        }
    }
}

private class CompNode(override val id: String, override val type: String, private val sr: Int) : FxNode64 {
    private val sc = StereoBiquad(); private var thr = -18.0; private var rat = 3.0; private var kn = 6.0
    private var atk = exp(-1.0 / (0.01 * sr)); private var rel = exp(-1.0 / (0.12 * sr)); private var mk = 1.0; private var mix = 1.0; private var uSc = false; private var env = -100.0
    override fun updateParams(params: Map<String, Double>) {
        thr = (params["threshold"] ?: -18.0).coerceIn(-60.0, 0.0); rat = (params["ratio"] ?: 3.0).coerceIn(1.0, 20.0); kn = (params["knee"] ?: 6.0).coerceIn(0.0, 24.0)
        atk = exp(-1.0 / (((params["attack"] ?: 10.0) / 1000.0).coerceIn(0.0005, 0.25) * sr)); rel = exp(-1.0 / (((params["release"] ?: 120.0) / 1000.0).coerceIn(0.01, 1.5) * sr))
        mk = 10.0.pow((params["makeup"] ?: 2.0).coerceIn(-12.0, 24.0) / 20.0); mix = (params["mix"] ?: 100.0).coerceIn(0.0, 100.0) * 0.01
        val sh = (params["scHpf"] ?: 20.0).coerceIn(20.0, 400.0); uSc = sh > 21.0; if (uSc) sc.hp(sh, 0.7071, sr)
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        val dry = 1 - mix
        for (i in 0 until frames) {
            val xl = bufL[i]; val xr = bufR[i]; val det = max(abs(if (uSc) sc.stepL(xl) else xl), abs(if (uSc) sc.stepR(xr) else xr))
            val dDb = if (det > 1e-6) 20 * log10(det) else -120.0; val c = if (dDb > env) atk else rel; env = c * env + (1 - c) * dDb
            val s = dry + 10.0.pow(compCurve(env, thr, rat, kn) / 20.0) * mk * mix; bufL[i] = xl * s; bufR[i] = xr * s
        }
    }
}

private class ExpanderNode(override val id: String, override val type: String, private val sr: Int) : FxNode64 {
    private var thr = -36.0; private var rat = 2.0; private var kn = 6.0; private var rng = 24.0
    private var atk = exp(-1.0 / (0.005 * sr)); private var rel = exp(-1.0 / (0.12 * sr)); private var env = -100.0
    override fun updateParams(params: Map<String, Double>) {
        thr = (params["threshold"] ?: -36.0).coerceIn(-70.0, -5.0); rat = (params["ratio"] ?: 2.0).coerceIn(1.0, 10.0)
        kn = (params["knee"] ?: 6.0).coerceIn(0.0, 24.0); rng = (params["range"] ?: 24.0).coerceIn(0.0, 60.0)
        atk = exp(-1.0 / (((params["attack"] ?: 5.0) / 1000.0).coerceIn(0.0005, 0.15) * sr)); rel = exp(-1.0 / (((params["release"] ?: 120.0) / 1000.0).coerceIn(0.01, 1.5) * sr))
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        val sl = rat - 1; val hk = kn * 0.5
        for (i in 0 until frames) {
            val det = max(abs(bufL[i]), abs(bufR[i])); val dDb = if (det > 1e-6) 20 * log10(det) else -120.0
            val c = if (dDb > env) atk else rel; env = c * env + (1 - c) * dDb; val u = thr - env
            val att = (when { kn <= 0.1 -> if (u > 0) u * sl else 0.0; u >= hk -> u * sl; u > -hk -> (sl * (u + hk) * (u + hk)) / (2 * kn); else -> 0.0 }).coerceIn(0.0, rng)
            val g = 10.0.pow(-att / 20.0); bufL[i] *= g; bufR[i] *= g
        }
    }
}

private class GateNode(override val id: String, override val type: String, private val sr: Int) : FxNode64 {
    private var op = -42.0; private var cl = -48.0; private var hold = (0.05 * sr).roundToInt(); private var rng = 0.01
    private var atk = exp(-1.0 / (0.002 * sr)); private var rel = exp(-1.0 / (0.12 * sr))
    private val df = exp(-1.0 / (0.001 * sr)); private val ds = exp(-1.0 / (0.02 * sr)); private var env = -100.0; private var isO = false; private var hc = 0; private var gg = 1.0
    override fun updateParams(params: Map<String, Double>) {
        op = (params["threshold"] ?: -42.0).coerceIn(-80.0, 0.0); cl = op - (params["hysteresis"] ?: 6.0).coerceIn(0.0, 18.0)
        hold = (((params["hold"] ?: 50.0).coerceIn(0.0, 500.0) / 1000.0) * sr).roundToInt()
        atk = exp(-1.0 / (((params["attack"] ?: 2.0) / 1000.0).coerceIn(0.0002, 0.1) * sr)); rel = exp(-1.0 / (((params["release"] ?: 120.0) / 1000.0).coerceIn(0.005, 1.5) * sr))
        rng = 10.0.pow(-(params["range"] ?: 40.0).coerceIn(0.0, 80.0) / 20.0)
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        for (i in 0 until frames) {
            val det = max(abs(bufL[i]), abs(bufR[i])); val dDb = if (det > 1e-6) 20 * log10(det) else -120.0
            val dc = if (dDb > env) df else ds; env = dc * env + (1 - dc) * dDb
            if (env >= op) { isO = true; hc = hold } else if (isO) { if (env < cl) { if (hc > 0) hc-- else isO = false } else hc = hold }
            val tgt = if (isO) 1.0 else rng; val gc = if (tgt > gg) atk else rel; gg = gc * gg + (1 - gc) * tgt; bufL[i] *= gg; bufR[i] *= gg
        }
    }
}

private class LevelerNode(override val id: String, override val type: String, private val sr: Int) : FxNode64 {
    private val s1 = StereoBiquad().apply { hs(1681.974, 0.70717, 4.0, sr) }; private val s2 = StereoBiquad().apply { hp(38.135, 0.5003, sr) }
    private var tgt = -16.0; private var maxB = 9.0; private var maxC = 12.0; private var gate = -48.0
    private var rc = exp(-1.0 / (0.4 * sr)); private var gc = exp(-1.0 / (1.0 * sr)); private var mSq = 1e-6; private var curG = 0.0
    override fun updateParams(params: Map<String, Double>) {
        tgt = (params["target"] ?: -16.0).coerceIn(-30.0, -6.0); val tau = (params["speed"] ?: 1.2).coerceIn(0.2, 5.0)
        rc = exp(-1.0 / (max(0.15, tau * 0.4) * sr)); gc = exp(-1.0 / (tau * sr))
        maxB = (params["maxBoost"] ?: 9.0).coerceIn(0.0, 18.0); maxC = (params["maxCut"] ?: 12.0).coerceIn(0.0, 18.0); gate = (params["gateThresh"] ?: -48.0).coerceIn(-65.0, -20.0)
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        val irc = 1 - rc; val igc = 1 - gc
        for (i in 0 until frames) {
            val kL = s2.stepL(s1.stepL(bufL[i])); val kR = s2.stepR(s1.stepR(bufR[i])); mSq = rc * mSq + irc * (kL * kL + kR * kR)
            val lufs = if (mSq > 1e-10) -0.691 + 10 * log10(mSq) else -90.0
            if (lufs > gate) curG = gc * curG + igc * (tgt - lufs).coerceIn(-maxC, maxB)
            val g = 10.0.pow(curG / 20.0); bufL[i] *= g; bufR[i] *= g
        }
    }
}

private class TransientNode(override val id: String, override val type: String, private val sr: Int) : FxNode64 {
    private val fA = exp(-1.0 / (0.001 * sr)); private val fR = exp(-1.0 / (0.025 * sr))
    private val sA = exp(-1.0 / (0.025 * sr)); private val sR = exp(-1.0 / (0.3 * sr)); private val sm = exp(-1.0 / (0.005 * sr))
    private var fE = 0.0; private var sE = 0.0; private var smDb = 0.0; private var aPct = 18.0; private var sPct = -10.0; private var mix = 1.0
    override fun updateParams(params: Map<String, Double>) {
        aPct = (params["attack"] ?: 18.0).coerceIn(-100.0, 100.0); sPct = (params["sustain"] ?: -10.0).coerceIn(-100.0, 100.0); mix = (params["mix"] ?: 100.0).coerceIn(0.0, 100.0) * 0.01
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        val dry = 1 - mix
        for (i in 0 until frames) {
            val pk = max(abs(bufL[i]), abs(bufR[i]))
            fE = (if (pk > fE) fA else fR).let { it * fE + (1 - it) * pk }; sE = (if (pk > sE) sA else sR).let { it * sE + (1 - it) * pk }
            val diff = 20 * log10((fE + 1e-7) / (sE + 1e-7))
            val tgt = if (diff > 0) (aPct / 100) * min(18.0, diff * 1.5) else (sPct / 100) * min(18.0, -diff * 1.2)
            smDb = sm * smDb + (1 - sm) * tgt; val sc = dry + 10.0.pow(smDb.coerceIn(-18.0, 18.0) / 20.0) * mix; bufL[i] *= sc; bufR[i] *= sc
        }
    }
}

private class DeHarshNode(override val id: String, override val type: String, private val sr: Int) : FxNode64 {
    private val sc = StereoBiquad(); private val eq = StereoBiquad()
    private val eA = exp(-1.0 / (0.002 * sr)); private val eR = exp(-1.0 / (0.06 * sr)); private val gA = exp(-1.0 / (0.004 * sr)); private val gR = exp(-1.0 / (0.08 * sr))
    private var fc = 3600.0; private var amt = 3.5; private var env = 0.0; private var cut = 0.0; private var ctr = 0
    override fun updateParams(params: Map<String, Double>) { fc = (params["center"] ?: 3600.0).coerceIn(1200.0, sr * 0.46); amt = (params["amount"] ?: 3.5).coerceIn(0.0, 18.0); sc.bp(fc, 2.0, sr) }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        for (i in 0 until frames) {
            val lvl = max(abs(sc.stepL(bufL[i])), abs(sc.stepR(bufR[i])))
            env = (if (lvl > env) eA else eR).let { it * env + (1 - it) * lvl }
            val tgt = -min(amt, max(0.0, 20 * log10(max(1e-7, env)) + 30) * 0.85)
            cut = (if (tgt < cut) gA else gR).let { it * cut + (1 - it) * tgt }
            if ((ctr++ and 15) == 0) eq.pk(fc, 2.0, cut, sr)
            bufL[i] = eq.stepL(bufL[i]); bufR[i] = eq.stepR(bufR[i])
        }
    }
}

private class HumRemoverNode(override val id: String, override val type: String, private val sr: Int) : FxNode64 {
    private val ns = Array(10) { StereoBiquad() }; private var cnt = 6; private var dep = 1.0
    override fun updateParams(params: Map<String, Double>) {
        val base = (if ((params["mains"] ?: 1.0) >= 0.5) 60.0 else 50.0) + (params["fine"] ?: 0.0).coerceIn(-2.0, 2.0)
        cnt = (params["harmonics"] ?: 6.0).roundToInt().coerceIn(1, 10); val q = (params["q"] ?: 35.0).coerceIn(10.0, 80.0); dep = (params["depth"] ?: 100.0).coerceIn(0.0, 100.0) * 0.01
        for (h in 0 until cnt) ns[h].notch(base * (h + 1), q, sr)
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        val dry = 1 - dep
        for (i in 0 until frames) {
            var l = bufL[i]; var r = bufR[i]; for (h in 0 until cnt) { l = ns[h].stepL(l); r = ns[h].stepR(r) }
            bufL[i] = dry * bufL[i] + dep * l; bufR[i] = dry * bufR[i] + dep * r
        }
    }
}

private class FdnReverbNode(override val id: String, override val type: String, private val sr: Int) : FxNode64 {
    private val baseMs = doubleArrayOf(29.3, 33.7, 39.1, 45.7, 52.3, 59.9, 66.1, 73.3)
    private val modHz = doubleArrayOf(0.31, 0.37, 0.43, 0.47, 0.53, 0.59, 0.67, 0.71)
    private val preMask = nextPow2(ceilSmp(0.16 * sr) + 8) - 1; private val preL = FloatArray(preMask + 1); private val preR = FloatArray(preMask + 1); private var preIdx = 0
    private val apLen = intArrayOf(max(16, (0.0047 * sr).roundToInt()), max(16, (0.0069 * sr).roundToInt()), max(16, (0.0103 * sr).roundToInt()), max(16, (0.0149 * sr).roundToInt()))
    private val apL = Array(4) { FloatArray(apLen[it]) }; private val apR = Array(4) { FloatArray(apLen[it]) }; private val apIdx = IntArray(4)
    private val fdnMask = nextPow2(ceilSmp(0.16 * sr) + 16) - 1; private val fdnBuf = Array(8) { FloatArray(fdnMask + 1) }
    private val fdnW = IntArray(8); private val dampSt = DoubleArray(8); private val hpIn = DoubleArray(8); private val hpOut = DoubleArray(8)
    private val lfoP = DoubleArray(8) { it * PI / 4 }; private val lfoI = DoubleArray(8) { 2 * PI * modHz[it] / sr }
    private val y = DoubleArray(8); private val fb = DoubleArray(8); private val sm = exp(-1.0 / (0.025 * sr))
    private var preT = 0.0; private var preC = 0.0; private var szT = 0.5; private var szC = 0.5; private var dec = 1.6
    private var dAl = 0.5; private var hAl = 0.995; private var gDf = 0.5; private var modD = 0.0; private var wid = 1.0; private var mixT = 0.2; private var mixC = 0.2
    private fun ceilSmp(d: Double) = d.toInt() + 1
    override fun updateParams(params: Map<String, Double>) {
        val preMs: Double; val sz: Double; val dc: Double; val dmp: Double; val lc: Double; val df: Double; val md: Double; val wd: Double; val mx: Double
        when (type) {
            "Concert Hall" -> { preMs = params["preDelay"] ?: 22.0; sz = 82.0; dc = params["decay"] ?: 2.4; dmp = 6600.0; lc = 95.0; df = 78.0; md = 35.0; wd = 112.0; mx = params["mix"] ?: 18.0 }
            "Studio Room Reverb" -> { sz = params["size"] ?: 38.0; preMs = (sz / 100) * 18; dc = params["decay"] ?: 1.1; dmp = params["damp"] ?: 8400.0; lc = 120.0; df = 62.0; md = 18.0; wd = 100.0; mx = params["mix"] ?: 14.0 }
            "IR Reverb" -> { preMs = params["preDelay"] ?: 0.0; sz = 52.0; dc = 1.4; dmp = params["highCut"] ?: 16000.0; lc = params["lowCut"] ?: 60.0; df = 72.0; md = 12.0; wd = 100.0; mx = params["mix"] ?: 24.0 }
            else -> { preMs = params["preDelay"] ?: 14.0; sz = params["size"] ?: 55.0; dc = params["decay"] ?: 1.8; dmp = params["damp"] ?: 7600.0; lc = params["lowCut"] ?: 110.0; df = params["diffusion"] ?: 68.0; md = params["mod"] ?: 28.0; wd = params["width"] ?: 100.0; mx = params["mix"] ?: 20.0 }
        }
        preT = ((preMs / 1000) * sr).coerceIn(0.0, (preMask - 4).toDouble()); szT = (sz / 100).coerceIn(0.1, 1.0); dec = dc.coerceIn(0.15, 12.0)
        dAl = 1 - exp(-2 * PI * dmp.coerceIn(800.0, sr * 0.45) / sr); hAl = exp(-2 * PI * lc.coerceIn(20.0, 600.0) / sr)
        gDf = (df / 100 * 0.72).coerceIn(0.0, 0.75); modD = (md / 100 * 0.0007 * sr).coerceIn(0.0, 64.0)
        wid = (wd / 100).coerceIn(0.0, 1.5); mixT = (mx / 100).coerceIn(0.0, 1.0)
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        val ism = 1 - sm; val isq8 = 0.3535533905932738
        for (i in 0 until frames) {
            preC = sm * preC + ism * preT; szC = sm * szC + ism * szT; mixC = sm * mixC + ism * mixT
            val dryL = bufL[i]; val dryR = bufR[i]; preL[preIdx] = dryL.toFloat(); preR[preIdx] = dryR.toFloat()
            val pp = preIdx - preC; val p0 = kotlin.math.floor(pp).toInt(); val pf = pp - p0
            var dL = preL[p0 and preMask].toDouble() * (1 - pf) + preL[(p0 + 1) and preMask].toDouble() * pf
            var dR = preR[p0 and preMask].toDouble() * (1 - pf) + preR[(p0 + 1) and preMask].toDouble() * pf
            preIdx = (preIdx + 1) and preMask
            for (s in 0 until 4) {
                val ix = apIdx[s]; val vL = apL[s][ix].toDouble(); val vR = apR[s][ix].toDouble(); val wL = dL + gDf * vL; val wR = dR + gDf * vR
                apL[s][ix] = wL.toFloat(); apR[s][ix] = wR.toFloat(); dL = vL - gDf * wL; dR = vR - gDf * wR
                apIdx[s] = if (ix + 1 >= apLen[s]) 0 else ix + 1
            }
            val sc = 0.45 + szC * 1.15
            for (ch in 0 until 8) {
                lfoP[ch] += lfoI[ch]; if (lfoP[ch] > 2 * PI) lfoP[ch] -= 2 * PI
                val bSec = (baseMs[ch] / 1000) * sc; val dSmp = (bSec * sr + sin(lfoP[ch]) * modD).coerceIn(4.0, (fdnMask - 4).toDouble())
                val rp = fdnW[ch] - dSmp; val i0 = kotlin.math.floor(rp).toInt(); val fr = rp - i0; val b = fdnBuf[ch]
                val raw = b[i0 and fdnMask].toDouble() * (1 - fr) + b[(i0 + 1) and fdnMask].toDouble() * fr
                val rtG = min(0.996, 10.0.pow(-3 * bSec / dec))
                val dmp = dampSt[ch] + dAl * (raw - dampSt[ch]); dampSt[ch] = dmp
                val hp = hAl * (hpOut[ch] + dmp - hpIn[ch]); hpIn[ch] = dmp; hpOut[ch] = hp; y[ch] = hp * rtG
            }
            val a0 = y[0] + y[1]; val a1 = y[0] - y[1]; val a2 = y[2] + y[3]; val a3 = y[2] - y[3]
            val a4 = y[4] + y[5]; val a5 = y[4] - y[5]; val a6 = y[6] + y[7]; val a7 = y[6] - y[7]
            val b0 = a0 + a2; val b1 = a1 + a3; val b2 = a0 - a2; val b3 = a1 - a3
            val b4 = a4 + a6; val b5 = a5 + a7; val b6 = a4 - a6; val b7 = a5 - a7
            fb[0] = (b0 + b4) * isq8; fb[1] = (b1 + b5) * isq8; fb[2] = (b2 + b6) * isq8; fb[3] = (b3 + b7) * isq8
            fb[4] = (b0 - b4) * isq8; fb[5] = (b1 - b5) * isq8; fb[6] = (b2 - b6) * isq8; fb[7] = (b3 - b7) * isq8
            val iL = dL * 0.5; val iR = dR * 0.5
            for (ch in 0 until 8) {
                val inj = when (ch) { 0, 4 -> iL; 2, 6 -> -iL; 1, 7 -> iR; else -> -iR }
                val w = fdnW[ch]; fdnBuf[ch][w] = (fb[ch] + inj).toFloat(); fdnW[ch] = (w + 1) and fdnMask
            }
            val wL = (y[0] - y[1] + y[2] - y[3] + y[4] - y[5] + y[6] - y[7]) * isq8
            val wR = (y[0] + y[1] - y[2] - y[3] + y[4] + y[5] - y[6] - y[7]) * isq8
            val mid = 0.5 * (wL + wR); val side = 0.5 * (wL - wR) * wid; val ds = 1 - mixC * 0.45
            bufL[i] = dryL * ds + (mid + side) * mixC; bufR[i] = dryR * ds + (mid - side) * mixC
        }
    }
}

private class DattorroNode(override val id: String, override val type: String, private val sr: Int) : FxNode64 {
    private val scale = sr / 29761.0; private val sm = exp(-1.0 / (0.025 * sr))
    private fun sc(n: Int) = max(8, (n * scale).roundToInt())
    private val preMask = nextPow2((0.16 * sr).toInt() + 8) - 1; private val preBuf = FloatArray(preMask + 1); private var preIdx = 0; private var bwSt = 0.0
    private val inLen = intArrayOf(sc(142), sc(107), sc(379), sc(277)); private val inBuf = Array(4) { FloatArray(inLen[it]) }; private val inIdx = IntArray(4)
    private val modPad = (24 * scale).toInt() + 4
    private val ap1Len = intArrayOf(nextPow2(sc(672) + modPad), nextPow2(sc(908) + modPad))
    private val ap1Buf = Array(2) { FloatArray(ap1Len[it]) }; private val ap1Idx = IntArray(2)
    private val d1Len = intArrayOf(sc(4453) + 4, sc(4217) + 4); private val d1Buf = Array(2) { FloatArray(d1Len[it]) }; private val d1Idx = IntArray(2)
    private val ap2Len = intArrayOf(sc(1800) + 4, sc(2656) + 4); private val ap2Buf = Array(2) { FloatArray(ap2Len[it]) }; private val ap2Idx = IntArray(2)
    private val d2Len = intArrayOf(sc(3720) + 4, sc(3163) + 4); private val d2Buf = Array(2) { FloatArray(d2Len[it]) }; private val d2Idx = IntArray(2)
    private val tL = intArrayOf(sc(266), sc(2974), sc(1913), sc(1996), sc(1990), sc(187), sc(1066))
    private val tR = intArrayOf(sc(353), sc(3627), sc(1228), sc(2673), sc(2111), sc(335), sc(121))
    private var dmp0 = 0.0; private var dmp1 = 0.0; private var tnk0 = 0.0; private var tnk1 = 0.0; private var lfo0 = 0.0; private var lfo1 = 1.57
    private val lInc0 = 2 * PI * 1.0 / sr; private val lInc1 = 2 * PI * 1.07 / sr
    private var preT = 0.0; private var preC = 0.0; private var bwA = 0.7; private var dec = 0.72; private var dmpA = 0.45; private var modD = 8 * scale; private var mixT = 0.22; private var mixC = 0.22
    override fun updateParams(params: Map<String, Double>) {
        preT = (((params["preDelay"] ?: 18.0) / 1000) * sr).coerceIn(0.0, (preMask - 4).toDouble())
        bwA = 1 - exp(-2 * PI * (params["bandwidth"] ?: 9600.0).coerceIn(1000.0, sr * 0.45) / sr)
        dec = (params["decay"] ?: 0.72).coerceIn(0.05, 0.96)
        dmpA = 1 - exp(-2 * PI * (params["damping"] ?: 6200.0).coerceIn(800.0, sr * 0.45) / sr)
        modD = ((params["modDepth"] ?: 42.0).coerceIn(0.0, 100.0) / 100 * 16 * scale).coerceIn(0.0, 20 * scale)
        mixT = ((params["mix"] ?: 22.0).coerceIn(0.0, 100.0) / 100)
    }
    private fun tap(b: FloatArray, wi: Int, len: Int, off: Int): Double { var ix = wi - off; while (ix < 0) ix += len; return b[ix % len].toDouble() }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        val ism = 1 - sm; val ic = doubleArrayOf(0.75, 0.75, 0.625, 0.625); val dd2 = (dec + 0.15).coerceIn(0.25, 0.5)
        val b0 = (672 * scale).roundToInt(); val b1 = (908 * scale).roundToInt(); val m0 = ap1Len[0] - 1; val m1 = ap1Len[1] - 1
        for (i in 0 until frames) {
            preC = sm * preC + ism * preT; mixC = sm * mixC + ism * mixT
            val dryL = bufL[i]; val dryR = bufR[i]; preBuf[preIdx] = (0.5 * (dryL + dryR)).toFloat()
            val pp = preIdx - preC; val p0 = kotlin.math.floor(pp).toInt(); val pf = pp - p0
            var x = preBuf[p0 and preMask].toDouble() * (1 - pf) + preBuf[(p0 + 1) and preMask].toDouble() * pf; preIdx = (preIdx + 1) and preMask
            bwSt += bwA * (x - bwSt); x = bwSt
            for (s in 0 until 4) { val ix = inIdx[s]; val v = inBuf[s][ix].toDouble(); val w = x - ic[s] * v; inBuf[s][ix] = w.toFloat(); x = v + ic[s] * w; inIdx[s] = if (ix + 1 >= inLen[s]) 0 else ix + 1 }
            lfo0 += lInc0; lfo1 += lInc1; if (lfo0 > 2 * PI) lfo0 -= 2 * PI; if (lfo1 > 2 * PI) lfo1 -= 2 * PI
            fun stepTank(ch: Int, inp: Double, base: Int, mask: Int, lfo: Double, curDmp: Double, setDmp: (Double) -> Unit): Double {
                val ds = (base + sin(lfo) * modD).coerceIn(4.0, (ap1Len[ch] - 4).toDouble())
                val rp = ap1Idx[ch] - ds; val r0 = kotlin.math.floor(rp).toInt(); val rf = rp - r0
                val v = ap1Buf[ch][r0 and mask].toDouble() * (1 - rf) + ap1Buf[ch][(r0 + 1) and mask].toDouble() * rf
                val w = inp + 0.7 * v; ap1Buf[ch][ap1Idx[ch]] = w.toFloat(); ap1Idx[ch] = (ap1Idx[ch] + 1) and mask
                val d1i = d1Idx[ch]; val d1v = d1Buf[ch][d1i].toDouble(); d1Buf[ch][d1i] = (v - 0.7 * w).toFloat(); d1Idx[ch] = if (d1i + 1 >= d1Len[ch]) 0 else d1i + 1
                val nd = curDmp + dmpA * (d1v - curDmp); setDmp(nd)
                val a2i = ap2Idx[ch]; val a2v = ap2Buf[ch][a2i].toDouble(); val a2w = nd * dec - dd2 * a2v; ap2Buf[ch][a2i] = a2w.toFloat(); ap2Idx[ch] = if (a2i + 1 >= ap2Len[ch]) 0 else a2i + 1
                val d2i = d2Idx[ch]; val out = d2Buf[ch][d2i].toDouble(); d2Buf[ch][d2i] = (a2v + dd2 * a2w).toFloat(); d2Idx[ch] = if (d2i + 1 >= d2Len[ch]) 0 else d2i + 1
                return out
            }
            val n0 = stepTank(0, x + dec * tnk1, b0, m0, lfo0, dmp0) { dmp0 = it }
            val n1 = stepTank(1, x + dec * tnk0, b1, m1, lfo1, dmp1) { dmp1 = it }
            tnk0 = n0; tnk1 = n1
            val wL = 0.6 * (tap(d1Buf[1], d1Idx[1], d1Len[1], tL[0]) + tap(d1Buf[1], d1Idx[1], d1Len[1], tL[1]) - tap(ap2Buf[1], ap2Idx[1], ap2Len[1], tL[2]) + tap(d2Buf[1], d2Idx[1], d2Len[1], tL[3]) - tap(d1Buf[0], d1Idx[0], d1Len[0], tL[4]) - tap(ap2Buf[0], ap2Idx[0], ap2Len[0], tL[5]) - tap(d2Buf[0], d2Idx[0], d2Len[0], tL[6]))
            val wR = 0.6 * (tap(d1Buf[0], d1Idx[0], d1Len[0], tR[0]) + tap(d1Buf[0], d1Idx[0], d1Len[0], tR[1]) - tap(ap2Buf[0], ap2Idx[0], ap2Len[0], tR[2]) + tap(d2Buf[0], d2Idx[0], d2Len[0], tR[3]) - tap(d1Buf[1], d1Idx[1], d1Len[1], tR[4]) - tap(ap2Buf[1], ap2Idx[1], ap2Len[1], tR[5]) - tap(d2Buf[1], d2Idx[1], d2Len[1], tR[6]))
            val ds = 1 - mixC * 0.45; bufL[i] = dryL * ds + wL * mixC; bufR[i] = dryR * ds + wR * mixC
        }
    }
}

private class ChorusNode(override val id: String, override val type: String, private val sr: Int) : FxNode64 {
    private val mask = nextPow2((0.08 * sr).toInt() + 16) - 1; private val bL = DoubleArray(mask + 1); private val bR = DoubleArray(mask + 1)
    private val lp = StereoBiquad().apply { lp(10500.0, 0.7071, sr) }; private var wp = 0; private var phL = 0.0; private var phR = 0.25
    private var pInc = 0.8 / sr; private var dep = 0.0011 * sr; private var mix = 0.28
    override fun updateParams(params: Map<String, Double>) { pInc = (params["rate"] ?: 0.8).coerceIn(0.1, 5.0) / sr; dep = ((params["depth"] ?: 32.0).coerceIn(0.0, 100.0) / 100 * 3.5 / 1000) * sr; mix = (params["mix"] ?: 28.0).coerceIn(0.0, 100.0) * 0.01 }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        val dry = 1 - mix * 0.5; val baseL = 0.014 * sr; val baseR = 0.017 * sr
        for (i in 0 until frames) {
            bL[wp] = bufL[i]; bR[wp] = bufR[i]; phL = (phL + pInc).let { if (it >= 1) it - 1 else it }; phR = (phR + pInc * 1.07).let { if (it >= 1) it - 1 else it }
            val yL = lp.stepL(readCubic(bL, mask, wp, baseL + sin(2 * PI * phL) * dep)); val yR = lp.stepR(readCubic(bR, mask, wp, baseR - sin(2 * PI * phR) * dep))
            wp = (wp + 1) and mask; bufL[i] = bufL[i] * dry + yL * mix; bufR[i] = bufR[i] * dry + yR * mix
        }
    }
}

private class FlangerNode(override val id: String, override val type: String, private val sr: Int) : FxNode64 {
    private val mask = nextPow2((0.03 * sr).toInt() + 64) - 1; private val bL = DoubleArray(mask + 1); private val bR = DoubleArray(mask + 1)
    private var wp = 0; private var ph = 0.0; private var fbL = 0.0; private var fbR = 0.0
    private var base = 72.0; private var dep = 48.0; private var inc = 0.35 / sr; private var fb = 0.45; private var st = 0.25; private var wet = 0.5
    override fun updateParams(params: Map<String, Double>) {
        base = (params["baseDelay"] ?: 1.8).coerceIn(0.2, 10.0) * 0.001 * sr; dep = (params["depth"] ?: 1.4).coerceIn(0.0, 8.0) * 0.001 * sr
        inc = (params["rate"] ?: 0.35).coerceIn(0.02, 10.0) / sr; fb = (params["feedback"] ?: 45.0).coerceIn(-95.0, 95.0) * 0.01
        st = (params["stereoPhase"] ?: 90.0).coerceIn(0.0, 180.0) / 360.0; wet = (params["mix"] ?: 50.0).coerceIn(0.0, 100.0) * 0.01
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        val dry = 1 - wet; val maxD = (mask - 4).toDouble()
        for (i in 0 until frames) {
            val lL = 0.5 * (1 + sin(2 * PI * ph)); val lR = 0.5 * (1 + sin(2 * PI * (ph + st))); ph = (ph + inc).let { if (it >= 1) it - 1 else it }
            bL[wp] = tanh(bufL[i] + fbL * fb); bR[wp] = tanh(bufR[i] + fbR * fb)
            val tL = readCubic(bL, mask, wp, (base + lL * dep).coerceIn(1.0, maxD)); val tR = readCubic(bR, mask, wp, (base + lR * dep).coerceIn(1.0, maxD))
            fbL = tL; fbR = tR; wp = (wp + 1) and mask; bufL[i] = dry * bufL[i] + wet * tL; bufR[i] = dry * bufR[i] + wet * tR
        }
    }
}

private class PhaserNode(override val id: String, override val type: String, private val sr: Int) : FxNode64 {
    private val apL = DoubleArray(12); private val apR = DoubleArray(12); private val xL = DoubleArray(12); private val xR = DoubleArray(12)
    private var fbL = 0.0; private var fbR = 0.0; private var ph = 0.0; private var stg = 6; private var minL = ln(220.0); private var maxL = ln(2800.0)
    private var inc = 0.45 / sr; private var fb = 0.45; private var st = 0.25; private var wet = 0.5
    override fun updateParams(params: Map<String, Double>) {
        stg = (((params["stages"] ?: 6.0) / 2).roundToInt() * 2).coerceIn(2, 12); inc = (params["rate"] ?: 0.45).coerceIn(0.02, 10.0) / sr
        val f0 = (params["minFreq"] ?: 220.0).coerceIn(40.0, sr * 0.3); val f1 = (params["maxFreq"] ?: 2800.0).coerceIn(max(f0 * 1.2, 100.0), sr * 0.42)
        minL = ln(f0); maxL = ln(f1); fb = (params["feedback"] ?: 45.0).coerceIn(-90.0, 90.0) * 0.01
        st = (params["stereoPhase"] ?: 90.0).coerceIn(0.0, 180.0) / 360.0; wet = (params["mix"] ?: 50.0).coerceIn(0.0, 100.0) * 0.01
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        val dry = 1 - wet; val span = maxL - minL
        for (i in 0 until frames) {
            val lL = 0.5 * (1 + sin(2 * PI * ph)); val lR = 0.5 * (1 + sin(2 * PI * (ph + st))); ph = (ph + inc).let { if (it >= 1) it - 1 else it }
            val tL = tan(PI * exp(minL + lL * span) / sr); val tR = tan(PI * exp(minL + lR * span) / sr)
            val cL = (1 - tL) / (1 + tL); val cR = (1 - tR) / (1 + tR); var sL = bufL[i] + fbL * fb; var sR = bufR[i] + fbR * fb
            for (k in 0 until stg) {
                val yL = -cL * sL + xL[k] + cL * apL[k]; xL[k] = sL; apL[k] = yL; sL = yL
                val yR = -cR * sR + xR[k] + cR * apR[k]; xR[k] = sR; apR[k] = yR; sR = yR
            }
            fbL = tanh(sL); fbR = tanh(sR); bufL[i] = dry * bufL[i] + wet * sL; bufR[i] = dry * bufR[i] + wet * sR
        }
    }
}

private fun evalLfo(ph: Double, shape: Int, sym: Double = 0.5): Double {
    val p = ph - kotlin.math.floor(ph); val s = sym.coerceIn(0.1, 0.9)
    val w = if (p < s) (p / s) * 0.5 else 0.5 + ((p - s) / (1 - s)) * 0.5
    return when (shape) { 1 -> if (w < 0.5) w * 4 - 1 else 3 - w * 4; 2 -> tanh(sin(2 * PI * w) * 4.5); else -> sin(2 * PI * w) }
}

private class TremoloNode(override val id: String, override val type: String, private val sr: Int) : FxNode64 {
    private var ph = 0.0; private var inc = 4.5 / sr; private var dep = 0.55; private var shp = 0; private var st = 0.0; private var sym = 0.5
    override fun updateParams(params: Map<String, Double>) {
        inc = (params["rate"] ?: 4.5).coerceIn(0.1, 20.0) / sr; dep = (params["depth"] ?: 55.0).coerceIn(0.0, 100.0) * 0.01
        shp = (params["shape"] ?: 0.0).roundToInt().coerceIn(0, 2); st = (params["stereoPhase"] ?: 0.0).coerceIn(0.0, 180.0) / 360.0
        sym = (params["symmetry"] ?: 50.0).coerceIn(10.0, 90.0) * 0.01
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        for (i in 0 until frames) {
            val mL = 0.5 * (1 - evalLfo(ph, shp, sym)); val mR = 0.5 * (1 - evalLfo(ph + st, shp, sym))
            ph = (ph + inc).let { if (it >= 1) it - 1 else it }; bufL[i] *= (1 - dep * mL); bufR[i] *= (1 - dep * mR)
        }
    }
}

private class AutoPanNode(override val id: String, override val type: String, private val sr: Int) : FxNode64 {
    private var ph = 0.0; private var inc = 1.2 / sr; private var dep = 0.7; private var shp = 0; private var wid = 1.0
    override fun updateParams(params: Map<String, Double>) {
        inc = (params["rate"] ?: 1.2).coerceIn(0.05, 12.0) / sr; dep = (params["depth"] ?: 70.0).coerceIn(0.0, 100.0) * 0.01
        shp = (params["shape"] ?: 0.0).roundToInt().coerceIn(0, 2); wid = (params["width"] ?: 100.0).coerceIn(0.0, 100.0) * 0.01
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        for (i in 0 until frames) {
            val lfo = evalLfo(ph, shp) * dep * wid; ph = (ph + inc).let { if (it >= 1) it - 1 else it }
            val ang = (lfo + 1) * 0.25 * PI; bufL[i] *= cos(ang) * 1.4142135623730951; bufR[i] *= sin(ang) * 1.4142135623730951
        }
    }
}

private class AutoFilterNode(override val id: String, override val type: String, private val sr: Int) : FxNode64 {
    private var ic1L = 0.0; private var ic2L = 0.0; private var ic1R = 0.0; private var ic2R = 0.0; private var env = 0.0; private var ph = 0.0
    private var mode = 0; private var baseFc = 900.0; private var kDamp = 0.45; private var envAmt = 0.6; private var lInc = 0.8 / sr; private var lDep = 0.25
    private var atk = exp(-1.0 / (0.01 * sr)); private var rel = exp(-1.0 / (0.18 * sr)); private var wet = 1.0
    override fun updateParams(params: Map<String, Double>) {
        mode = (params["mode"] ?: 0.0).roundToInt().coerceIn(0, 2); baseFc = (params["cutoff"] ?: 900.0).coerceIn(60.0, sr * 0.4)
        kDamp = 1.0 / (params["resonance"] ?: 2.2).coerceIn(0.5, 12.0); envAmt = (params["envAmount"] ?: 60.0).coerceIn(-100.0, 100.0) * 0.01
        lInc = (params["lfoRate"] ?: 0.8).coerceIn(0.05, 12.0) / sr; lDep = (params["lfoDepth"] ?: 25.0).coerceIn(0.0, 100.0) * 0.01
        atk = exp(-1.0 / ((params["attack"] ?: 10.0).coerceIn(1.0, 100.0) * 0.001 * sr)); rel = exp(-1.0 / ((params["release"] ?: 180.0).coerceIn(20.0, 800.0) * 0.001 * sr))
        wet = (params["mix"] ?: 100.0).coerceIn(0.0, 100.0) * 0.01
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        val dry = 1 - wet; val maxF = sr * 0.43
        for (i in 0 until frames) {
            val xL = bufL[i]; val xR = bufR[i]; val det = max(abs(xL), abs(xR))
            env = (if (det > env) atk else rel).let { it * env + (1 - it) * det }
            val lfo = sin(2 * PI * ph); ph = (ph + lInc).let { if (it >= 1) it - 1 else it }
            val g = tan(PI * (baseFc * 2.0.pow(env * envAmt * 5 + lfo * lDep * 2.5)).coerceIn(40.0, maxF) / sr)
            val a1 = 1 / (1 + g * (g + kDamp)); val a2 = g * a1; val a3 = g * a2
            val v3L = xL - ic2L; val v1L = a1 * ic1L + a2 * v3L; val v2L = ic2L + a2 * ic1L + a3 * v3L; ic1L = 2 * v1L - ic1L; ic2L = 2 * v2L - ic2L
            val v3R = xR - ic2R; val v1R = a1 * ic1R + a2 * v3R; val v2R = ic2R + a2 * ic1R + a3 * v3R; ic1R = 2 * v1R - ic1R; ic2R = 2 * v2R - ic2R
            val yL = when (mode) { 0 -> v2L; 1 -> v1L; else -> xL - kDamp * v1L - v2L }
            val yR = when (mode) { 0 -> v2R; 1 -> v1R; else -> xR - kDamp * v1R - v2R }
            bufL[i] = dry * xL + wet * yL; bufR[i] = dry * xR + wet * yR
        }
    }
}

private class PitchShiftNode(override val id: String, override val type: String, private val sr: Int) : FxNode64 {
    private val mask = nextPow2((0.15 * sr).toInt() + 128) - 1; private val bL = DoubleArray(mask + 1); private val bR = DoubleArray(mask + 1)
    private var wp = 0; private var ph = 0.0; private var fbL = 0.0; private var fbR = 0.0
    private var ratio = 1.0; private var winS = 1440; private var fb = 0.0; private var wet = 1.0
    override fun updateParams(params: Map<String, Double>) {
        ratio = 2.0.pow(((params["semitones"] ?: 0.0).coerceIn(-12.0, 12.0) + (params["cents"] ?: 0.0).coerceIn(-100.0, 100.0) * 0.01) / 12.0)
        winS = ((params["windowMs"] ?: 32.0).coerceIn(15.0, 80.0) * 0.001 * sr).roundToInt().coerceIn(256, mask - 16)
        fb = (params["feedback"] ?: 0.0).coerceIn(0.0, 60.0) * 0.01; wet = (params["mix"] ?: 100.0).coerceIn(0.0, 100.0) * 0.01
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        val dry = 1 - wet; val inc = (1 - ratio) / winS
        for (i in 0 until frames) {
            bL[wp] = tanh(bufL[i] + fbL * fb); bR[wp] = tanh(bufR[i] + fbR * fb)
            val p1 = ph; val p2 = if (p1 + 0.5 >= 1) p1 - 0.5 else p1 + 0.5
            val s1 = sin(PI * p1); val w1 = s1 * s1; val w2 = 1 - w1; val d1 = p1 * winS + 2; val d2 = p2 * winS + 2
            val yL = readCubic(bL, mask, wp, d1) * w1 + readCubic(bL, mask, wp, d2) * w2
            val yR = readCubic(bR, mask, wp, d1) * w1 + readCubic(bR, mask, wp, d2) * w2
            fbL = yL; fbR = yR; wp = (wp + 1) and mask
            ph += inc; if (ph >= 1) ph -= 1 else if (ph < 0) ph += 1
            bufL[i] = dry * bufL[i] + wet * yL; bufR[i] = dry * bufR[i] + wet * yR
        }
    }
}

private class FreqShiftNode(override val id: String, override val type: String, private val sr: Int) : FxNode64 {
    private val hA = doubleArrayOf(0.6923878 * 0.6923878, 0.9360654322959 * 0.9360654322959, 0.988229522686 * 0.988229522686, 0.9987488452737 * 0.9987488452737)
    private val hB = doubleArrayOf(0.4021921162426 * 0.4021921162426, 0.856171088242 * 0.856171088242, 0.9722909545651 * 0.9722909545651, 0.9952884791278 * 0.9952884791278)
    private val ax1L = DoubleArray(4); private val ax2L = DoubleArray(4); private val ay1L = DoubleArray(4); private val ay2L = DoubleArray(4)
    private val bx1L = DoubleArray(4); private val bx2L = DoubleArray(4); private val by1L = DoubleArray(4); private val by2L = DoubleArray(4)
    private val ax1R = DoubleArray(4); private val ax2R = DoubleArray(4); private val ay1R = DoubleArray(4); private val ay2R = DoubleArray(4)
    private val bx1R = DoubleArray(4); private val bx2R = DoubleArray(4); private val by1R = DoubleArray(4); private val by2R = DoubleArray(4)
    private var pAL = 0.0; private var pAR = 0.0; private var ph = 0.0; private var inc = 0.0; private var sb = 0; private var wet = 1.0
    override fun updateParams(params: Map<String, Double>) {
        inc = 2 * PI * ((params["shiftHz"] ?: 10.0).coerceIn(-500.0, 500.0) + (params["fineHz"] ?: 0.0).coerceIn(-10.0, 10.0)) / sr
        sb = (params["sideband"] ?: 0.0).roundToInt().coerceIn(0, 2); wet = (params["mix"] ?: 100.0).coerceIn(0.0, 100.0) * 0.01
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        val dry = 1 - wet
        for (i in 0 until frames) {
            var sAL = bufL[i]; var sBL = bufL[i]; var sAR = bufR[i]; var sBR = bufR[i]
            for (k in 0 until 4) {
                val a = hA[k]; val b = hB[k]
                val yAL = a * (ay2L[k] - sAL) + ax2L[k]; ax2L[k] = ax1L[k]; ax1L[k] = sAL; ay2L[k] = ay1L[k]; ay1L[k] = yAL; sAL = yAL
                val yAR = a * (ay2R[k] - sAR) + ax2R[k]; ax2R[k] = ax1R[k]; ax1R[k] = sAR; ay2R[k] = ay1R[k]; ay1R[k] = yAR; sAR = yAR
                val yBL = b * (by2L[k] - sBL) + bx2L[k]; bx2L[k] = bx1L[k]; bx1L[k] = sBL; by2L[k] = by1L[k]; by1L[k] = yBL; sBL = yBL
                val yBR = b * (by2R[k] - sBR) + bx2R[k]; bx2R[k] = bx1R[k]; bx1R[k] = sBR; by2R[k] = by1R[k]; by1R[k] = yBR; sBR = yBR
            }
            val qL = pAL; pAL = sAL; val qR = pAR; pAR = sAR; val c = cos(ph); val s = sin(ph)
            ph += inc; if (ph >= 2 * PI) ph -= 2 * PI else if (ph < -2 * PI) ph += 2 * PI
            val yL = if (sb == 1) sBL * c + qL * s else sBL * c - qL * s
            val yR = if (sb == 0) sBR * c - qR * s else sBR * c + qR * s
            bufL[i] = dry * bufL[i] + wet * yL; bufR[i] = dry * bufR[i] + wet * yR
        }
    }
}

private class CombNode(override val id: String, override val type: String, private val sr: Int) : FxNode64 {
    private val mask = nextPow2(sr / 25 + 64) - 1; private val bL = DoubleArray(mask + 1); private val bR = DoubleArray(mask + 1)
    private var wp = 0; private var lpL = 0.0; private var lpR = 0.0; private var ds = 218.0; private var fb = 0.62; private var dmp = 0.35; private var wet = 0.35
    override fun updateParams(params: Map<String, Double>) {
        ds = (sr / (params["freqHz"] ?: 220.0).coerceIn(30.0, 2400.0)).coerceIn(4.0, (mask - 4).toDouble())
        fb = (params["resonance"] ?: 62.0).coerceIn(-96.0, 96.0) * 0.01
        dmp = exp(-2 * PI * (params["damping"] ?: 5400.0).coerceIn(400.0, sr * 0.46) / sr).coerceIn(0.01, 0.96)
        wet = (params["mix"] ?: 35.0).coerceIn(0.0, 100.0) * 0.01
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        val dry = 1 - wet; val dk = 1 - dmp
        for (i in 0 until frames) {
            val p = (wp - 1) and mask
            lpL = dk * readCubic(bL, mask, p, max(0.0, ds - 1)) + dmp * lpL; lpR = dk * readCubic(bR, mask, p, max(0.0, ds - 1)) + dmp * lpR
            val yL = tanh(bufL[i] + lpL * fb); val yR = tanh(bufR[i] + lpR * fb); bL[wp] = yL; bR[wp] = yR; wp = (wp + 1) and mask
            bufL[i] = dry * bufL[i] + wet * yL; bufR[i] = dry * bufR[i] + wet * yR
        }
    }
}

private class BitReducerNode(override val id: String, override val type: String) : FxNode64 {
    private val rng = FastRng(0x13579bdf); private var bits = 12; private var div = 2; private var mix = 0.4
    private var hp = 0; private var hL = 0.0; private var hR = 0.0
    override fun updateParams(params: Map<String, Double>) {
        bits = (params["bits"] ?: 12.0).roundToInt().coerceIn(4, 24); div = (params["downsample"] ?: 2.0).roundToInt().coerceIn(1, 16)
        mix = (params["mix"] ?: 40.0).coerceIn(0.0, 100.0) * 0.01
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        val lv = 2.0.pow(bits - 1); val inv = 1.0 / lv; val dit = bits < 24; val dry = 1 - mix
        for (i in 0 until frames) {
            if (div <= 1 || hp == 0) {
                val dL = if (dit) rng.bi() * 0.5 * inv else 0.0; val dR = if (dit) rng.bi() * 0.5 * inv else 0.0
                hL = (kotlin.math.round((bufL[i] + dL) * lv) * inv).coerceIn(-1.0, 1.0)
                hR = (kotlin.math.round((bufR[i] + dR) * lv) * inv).coerceIn(-1.0, 1.0)
            }
            if (div > 1 && ++hp >= div) hp = 0
            bufL[i] = bufL[i] * dry + hL * mix; bufR[i] = bufR[i] * dry + hR * mix
        }
    }
}

private class DitherNode(override val id: String, override val type: String) : FxNode64 {
    private val rng = FastRng(0x27182818); private var e1L = 0.0; private var e2L = 0.0; private var e3L = 0.0
    private var e1R = 0.0; private var e2R = 0.0; private var e3R = 0.0; private var sc = 32768.0; private var inv = 1.0 / 32768.0
    private var shp = 2; private var amt = 1.0
    override fun updateParams(params: Map<String, Double>) {
        sc = 2.0.pow((params["bitDepth"] ?: 16.0).roundToInt().coerceIn(4, 24) - 1); inv = 1.0 / sc
        shp = (params["shaping"] ?: 2.0).roundToInt().coerceIn(0, 2); amt = (params["ditherAmt"] ?: 100.0).coerceIn(0.0, 100.0) * 0.01
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        for (i in 0 until frames) {
            val sL = bufL[i] - when (shp) { 1 -> 0.85 * e1L; 2 -> 1.623 * e1L - 0.982 * e2L + 0.109 * e3L; else -> 0.0 }
            val qL = kotlin.math.round((sL + (rng.n01() - rng.n01()) * amt * inv).coerceIn(-1.0, 1.0 - inv) * sc) * inv
            e3L = e2L; e2L = e1L; e1L = qL - sL; bufL[i] = qL

            val sR = bufR[i] - when (shp) { 1 -> 0.85 * e1R; 2 -> 1.623 * e1R - 0.982 * e2R + 0.109 * e3R; else -> 0.0 }
            val qR = kotlin.math.round((sR + (rng.n01() - rng.n01()) * amt * inv).coerceIn(-1.0, 1.0 - inv) * sc) * inv
            e3R = e2R; e2R = e1R; e1R = qR - sR; bufR[i] = qR
        }
    }
}

private class VinylNode(override val id: String, override val type: String, private val sr: Int) : FxNode64 {
    private val hp = StereoBiquad(); private val lp = StereoBiquad(); private val rL = DoubleArray(2048); private val rR = DoubleArray(2048)
    private val rng = FastRng(0x2468ace1); private var wp = 0; private var pw = 0.0; private var pf = 0.0; private var lL = 0.0; private var lR = 0.0
    private var flt = 18.0; private var nLin = 0.002; private var useWear = false
    override fun updateParams(params: Map<String, Double>) {
        val wear = (params["wear"] ?: 25.0).coerceIn(0.0, 200.0); useWear = wear > 0
        if (useWear) { hp.hp(35 + wear * 1.4, 0.7071, sr); lp.lp((17500 - wear * 115).coerceIn(3200.0, sr * 0.45), 0.7071, sr) }
        flt = (params["flutter"] ?: 18.0).coerceIn(0.0, 100.0)
        val nDb = params["noise"] ?: -54.0; nLin = if (nDb > -71.5) 10.0.pow(nDb.coerceIn(-72.0, -24.0) / 20.0) else 0.0
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        val base = 0.004 * sr; val wInc = 2 * PI * 1.15 / sr; val fInc = 2 * PI * 6.8 / sr; val dep = flt / 100 * 0.0022 * sr
        for (i in 0 until frames) {
            var xL = if (useWear) lp.stepL(hp.stepL(bufL[i])) else bufL[i]; var xR = if (useWear) lp.stepR(hp.stepR(bufR[i])) else bufR[i]
            rL[wp] = xL; rR[wp] = xR
            if (flt > 0.01) {
                pw = (pw + wInc).let { if (it >= 2 * PI) it - 2 * PI else it }; pf = (pf + fInc).let { if (it >= 2 * PI) it - 2 * PI else it }
                val mod = 0.72 * sin(pw) + 0.28 * sin(pf); val ds = (base + mod * dep).coerceIn(1.0, 2044.0)
                val rp = wp - ds; val i0 = kotlin.math.floor(rp).toInt(); val fr = rp - i0
                xL = rL[i0 and 2047] * (1 - fr) + rL[(i0 + 1) and 2047] * fr; xR = rR[i0 and 2047] * (1 - fr) + rR[(i0 + 1) and 2047] * fr
            }
            if (nLin > 1e-6) {
                lL = lL * 0.9 + rng.bi() * 0.1; lR = lR * 0.9 + rng.bi() * 0.1
                val crL = if (abs(rng.bi()) > 0.9992) rng.bi() * 0.55 else 0.0; val crR = if (abs(rng.bi()) > 0.9992) rng.bi() * 0.55 else 0.0
                xL += (lL * 0.4 + crL) * nLin; xR += (lR * 0.4 + crR) * nLin
            }
            wp = (wp + 1) and 2047; bufL[i] = xL; bufR[i] = xR
        }
    }
}

private class CassetteNode(override val id: String, override val type: String, private val sr: Int) : FxNode64 {
    private val mask = nextPow2((0.04 * sr).toInt() + 64) - 1; private val bL = DoubleArray(mask + 1); private val bR = DoubleArray(mask + 1)
    private val lpf = StereoBiquad(); private val hpf = StereoBiquad().apply { hp(42.0, 0.7071, sr) }; private val hHpf = StereoBiquad().apply { hp(1400.0, 0.7071, sr) }
    private val rng = FastRng(0x5a7e1123); private var wp = 0; private var pw = 0.0; private var pf = 0.0
    private var dgL = 1.0; private var dgR = 1.0; private var dtL = 1.0; private var dtR = 1.0; private var dc = 0
    private var wf = 0.35; private var hiss = 0.002; private var drp = 0.18; private var azi = 0.4; private var satK = 2.0; private var wet = 1.0
    override fun updateParams(params: Map<String, Double>) {
        wf = (params["wowFlutter"] ?: 35.0).coerceIn(0.0, 100.0) * 0.01
        val hd = params["hiss"] ?: -54.0; hiss = if (hd <= -83.5) 0.0 else 10.0.pow(hd.coerceIn(-84.0, -18.0) / 20.0)
        drp = (params["dropouts"] ?: 18.0).coerceIn(0.0, 100.0) * 0.01; azi = (params["azimuth"] ?: 12.0).coerceIn(-100.0, 100.0) * 1e-6 * sr
        lpf.lp((params["bandwidth"] ?: 11500.0).coerceIn(3500.0, 18000.0), 0.7071, sr)
        satK = 0.8 + (params["saturation"] ?: 32.0).coerceIn(0.0, 100.0) * 0.04; wet = (params["mix"] ?: 100.0).coerceIn(0.0, 100.0) * 0.01
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        val base = 0.006 * sr; val wD = wf * 0.0028 * sr; val fD = wf * 0.00045 * sr; val sN = tanh(satK).takeIf { it != 0.0 } ?: 1.0; val dry = 1 - wet
        val wI = 2 * PI * 0.65 / sr; val fI = 2 * PI * 6.2 / sr
        for (i in 0 until frames) {
            bL[wp] = bufL[i]; bR[wp] = bufR[i]; val mod = sin(pw) * wD + sin(pf) * fD
            pw = (pw + wI).let { if (it >= 2 * PI) it - 2 * PI else it }; pf = (pf + fI).let { if (it >= 2 * PI) it - 2 * PI else it }
            var sL = readCubic(bL, mask, wp, (base + mod).coerceIn(2.0, (mask - 4).toDouble()))
            var sR = readCubic(bR, mask, wp, (base + mod + azi).coerceIn(2.0, (mask - 4).toDouble())); wp = (wp + 1) and mask
            if (++dc >= 64) {
                dc = 0
                dtL = if (drp > 0.01 && rng.n01() < drp * 0.035) 1 - drp * (0.25 + 0.65 * rng.n01()) else 1.0
                dtR = if (drp > 0.01 && rng.n01() < drp * 0.035) 1 - drp * (0.25 + 0.65 * rng.n01()) else 1.0
            }
            dgL += (dtL - dgL) * 0.008; dgR += (dtR - dgR) * 0.008
            sL = lpf.stepL(hpf.stepL(tanh((sL * dgL + hHpf.stepL(rng.bi()) * hiss) * satK) / sN))
            sR = lpf.stepR(hpf.stepR(tanh((sR * dgR + hHpf.stepR(rng.bi()) * hiss) * satK) / sN))
            bufL[i] = dry * bufL[i] + wet * sL; bufR[i] = dry * bufR[i] + wet * sR
        }
    }
}

private class NoiseBlenderNode(override val id: String, override val type: String, private val sr: Int) : FxNode64 {
    private val rng = FastRng(0x9b1e3411.toInt()); private val hp = StereoBiquad(); private val lp = StereoBiquad()
    private val pL = DoubleArray(7); private val pR = DoubleArray(7); private var brL = 0.0; private var brR = 0.0; private var blL = 0.0; private var blR = 0.0
    private var col = 1; private var lvl = 0.008; private var wid = 0.85; private var dryG = 1.0; private var uHp = false; private var uLp = false
    override fun updateParams(params: Map<String, Double>) {
        col = (params["color"] ?: 1.0).roundToInt().coerceIn(0, 3); val lv = params["level"] ?: -42.0
        lvl = if (lv <= -79.5) 0.0 else 10.0.pow(lv.coerceIn(-80.0, -6.0) / 20.0)
        wid = (params["stereoWidth"] ?: 85.0).coerceIn(0.0, 100.0) * 0.01; dryG = (params["dryLevel"] ?: 100.0).coerceIn(0.0, 100.0) * 0.01
        val lc = params["lowCut"] ?: 40.0; val hc = params["highCut"] ?: 14000.0; uHp = lc > 24.0; uLp = hc < sr * 0.44
        if (uHp) hp.hp(lc.coerceIn(25.0, 2000.0), 0.7071, sr); if (uLp) lp.lp(hc.coerceIn(500.0, sr * 0.45), 0.7071, sr)
    }
    private fun gen(p: DoubleArray, isL: Boolean): Double {
        val w = rng.bi()
        return when (col) {
            0 -> w * 0.58
            1 -> { p[0] = 0.99886 * p[0] + w * 0.0555179; p[1] = 0.99332 * p[1] + w * 0.0750759; p[2] = 0.969 * p[2] + w * 0.153852; p[3] = 0.8665 * p[3] + w * 0.3104856; p[4] = 0.55 * p[4] + w * 0.5329522; p[5] = -0.7616 * p[5] - w * 0.016898; val o = (p.sum() + w * 0.5362) * 0.16; p[6] = w * 0.115926; o }
            2 -> if (isL) { brL = (brL * 0.99 + w * 0.14).coerceIn(-1.5, 1.5); brL * 0.85 } else { brR = (brR * 0.99 + w * 0.14).coerceIn(-1.5, 1.5); brR * 0.85 }
            else -> if (isL) { val d = (w - blL) * 0.45; blL = w; d } else { val d = (w - blR) * 0.45; blR = w; d }
        }
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        for (i in 0 until frames) {
            var nL = gen(pL, true); var nR = gen(pR, false); val m = 0.5 * (nL + nR); val s = 0.5 * (nL - nR) * wid; nL = m + s; nR = m - s
            if (uHp) { nL = hp.stepL(nL); nR = hp.stepR(nR) }; if (uLp) { nL = lp.stepL(nL); nR = lp.stepR(nR) }
            bufL[i] = bufL[i] * dryG + nL * lvl; bufR[i] = bufR[i] * dryG + nR * lvl
        }
    }
}

private class HumGenNode(override val id: String, override val type: String, private val sr: Int) : FxNode64 {
    private var ph = 0.0; private var f = 60.0; private var lvl = 0.004; private var bz = 0.35; private var spr = 0.2; private var dry = 1.0
    override fun updateParams(params: Map<String, Double>) {
        f = if ((params["mains"] ?: 1.0) >= 0.5) 60.0 else 50.0; val lv = params["level"] ?: -48.0
        lvl = if (lv <= -79.5) 0.0 else 10.0.pow(lv.coerceIn(-80.0, -12.0) / 20.0)
        bz = (params["buzz"] ?: 35.0).coerceIn(0.0, 100.0) * 0.01; spr = (params["stereoSpread"] ?: 20.0).coerceIn(0.0, 100.0) * 0.01; dry = (params["dryLevel"] ?: 100.0).coerceIn(0.0, 100.0) * 0.01
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        val inc = 2 * PI * f / sr; val pOff = spr * 0.85; val k = lvl / (1 + bz * 0.9)
        for (i in 0 until frames) {
            val pL = ph; val pR = ph + pOff; ph = (ph + inc).let { if (it >= 2 * PI) it - 2 * PI else it }
            val hL = (sin(pL) + bz * (0.55 * sin(2 * pL) + 0.35 * sin(3 * pL) + 0.2 * sin(4 * pL) + 0.14 * sin(5 * pL) + 0.09 * sin(6 * pL))) * k
            val hR = (sin(pR) + bz * (0.55 * sin(2 * pR) + 0.35 * sin(3 * pR) + 0.2 * sin(4 * pR) + 0.14 * sin(5 * pR) + 0.09 * sin(6 * pR))) * k
            bufL[i] = bufL[i] * dry + hL; bufR[i] = bufR[i] * dry + hR
        }
    }
}

private class JitterNode(override val id: String, override val type: String, private val sr: Int) : FxNode64 {
    private val bL = DoubleArray(512); private val bR = DoubleArray(512); private val rng = FastRng(0x31415926)
    private var wp = 0; private var ph = 0.0; private var rs = 0.0; private var amt = 0.5; private var inc = 2 * PI * 180 / sr; private var rMix = 0.4; private var wet = 1.0
    override fun updateParams(params: Map<String, Double>) {
        amt = (params["amountUs"] ?: 60.0).coerceIn(0.0, 500.0) * 1e-6 * sr; inc = 2 * PI * (params["rateHz"] ?: 180.0).coerceIn(1.0, 2000.0) / sr
        rMix = (params["randomPct"] ?: 40.0).coerceIn(0.0, 100.0) * 0.01; wet = (params["mix"] ?: 100.0).coerceIn(0.0, 100.0) * 0.01
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        val dry = 1 - wet
        for (i in 0 until frames) {
            bL[wp] = bufL[i]; bR[wp] = bufR[i]; val sj = sin(ph); ph = (ph + inc).let { if (it >= 2 * PI) it - 2 * PI else it }
            rs = rs * 0.85 + rng.bi() * 0.15; val d = (128 + ((1 - rMix) * sj + rMix * rs * 1.8) * amt).coerceIn(2.0, 507.0)
            val yL = readCubic(bL, 511, wp, d); val yR = readCubic(bR, 511, wp, d); wp = (wp + 1) and 511
            bufL[i] = dry * bufL[i] + wet * yL; bufR[i] = dry * bufR[i] + wet * yR
        }
    }
}

private class DigitalErrorNode(override val id: String, override val type: String, private val sr: Int) : FxNode64 {
    private val rng = FastRng(-0x21524111); private var prob = 0.0; private var bSmp = 64; private var mode = 0; private var wet = 1.0
    private var rem = 0; private var hL = 0.0; private var hR = 0.0; private var fMask = 0x0400
    override fun updateParams(params: Map<String, Double>) {
        val r = (params["errorRate"] ?: 18.0).coerceIn(0.0, 100.0) * 0.01; prob = (r * r * 30) / sr
        bSmp = max(1, ((params["burstMs"] ?: 4.0).coerceIn(0.2, 40.0) * 0.001 * sr).roundToInt())
        mode = (params["mode"] ?: 0.0).roundToInt().coerceIn(0, 2); wet = (params["mix"] ?: 100.0).coerceIn(0.0, 100.0) * 0.01
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        val dry = 1 - wet
        for (i in 0 until frames) {
            val xL = bufL[i]; val xR = bufR[i]
            if (rem <= 0 && prob > 0 && rng.n01() < prob) { rem = max(1, (bSmp * (0.4 + 0.9 * rng.n01())).roundToInt()); hL = xL; hR = xR; fMask = 1 shl (8 + (rng.n01() * 7).toInt()) }
            var yL = xL; var yR = xR
            if (rem > 0) {
                rem--
                when (mode) {
                    0 -> { yL = hL; yR = hR }
                    1 -> { yL = 0.0; yR = 0.0 }
                    else -> { yL = (((xL.coerceIn(-1.0, 1.0) * 32767).roundToInt() xor fMask).toShort()).toDouble() / 32768.0; yR = (((xR.coerceIn(-1.0, 1.0) * 32767).roundToInt() xor fMask).toShort()).toDouble() / 32768.0 }
                }
            }
            bufL[i] = dry * xL + wet * yL; bufR[i] = dry * xR + wet * yR
        }
    }
}

private class RadioNode(override val id: String, override val type: String, private val sr: Int) : FxNode64 {
    private val hp1 = StereoBiquad(); private val lp1 = StereoBiquad(); private val lp2 = StereoBiquad(); private val rng = FastRng(0x600dface)
    private var fPh = 0.0; private var dPh = 0.0; private var agc = 0.25; private var band = 0; private var dInc = 0.0; private var stL = 0.008; private var fad = 0.3; private var wet = 1.0
    override fun updateParams(params: Map<String, Double>) {
        band = (params["band"] ?: 0.0).roundToInt().coerceIn(0, 2); dInc = 2 * PI * ((params["tuningDrift"] ?: 22.0).coerceIn(0.0, 100.0) * 0.12) / sr
        val sn = (params["staticNoise"] ?: 25.0).coerceIn(0.0, 100.0) * 0.01; stL = if (sn <= 0.001) 0.0 else 0.14 * sn * sn
        fad = (params["fading"] ?: 30.0).coerceIn(0.0, 100.0) * 0.01; wet = (params["mix"] ?: 100.0).coerceIn(0.0, 100.0) * 0.01
        val hpF = when (band) { 1 -> 55.0; 2 -> 320.0; else -> 240.0 }
        val maxBw = when (band) { 1 -> 15000.0; 2 -> 2800.0; else -> 4500.0 }
        val lpF = (params["bandwidth"] ?: 4200.0).coerceIn(1200.0, maxBw)
        hp1.hp(hpF, 0.75, sr); lp1.lp(lpF, 0.75, sr); lp2.lp(lpF, 0.75, sr)
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        val fInc = 2 * PI * (if (band == 2) 0.35 else 0.18) / sr; val dry = 1 - wet
        for (i in 0 until frames) {
            val xL = bufL[i]; val xR = bufR[i]; val mo = 0.5 * (xL + xR)
            var vL = if (band == 1) xL else mo; var vR = if (band == 1) xR else mo
            val fd = 1 - fad * 0.45 * (0.5 + 0.5 * sin(fPh)); fPh = (fPh + fInc).let { if (it >= 2 * PI) it - 2 * PI else it }
            if (abs(dInc) > 1e-7 && band != 1) { val het = cos(dPh); dPh = (dPh + dInc).let { if (it >= 2 * PI) it - 2 * PI else it }; vL *= (0.65 + 0.35 * het); vR = vL }
            val crk = if (rng.n01() < 0.0008) rng.bi() * 6 else 0.0
            val nL = (rng.bi() + crk) * stL; val nR = if (band == 1) (rng.bi() + crk) * stL else nL
            vL = lp2.stepL(lp1.stepL(hp1.stepL(vL * fd + nL))); vR = lp2.stepR(lp1.stepR(hp1.stepR(vR * fd + nR)))
            agc = agc * 0.9992 + max(abs(vL), abs(vR)) * 0.0008; val g = (0.28 / max(0.08, agc)).coerceIn(0.5, 2.2)
            bufL[i] = dry * xL + wet * tanh(vL * g * 1.15); bufR[i] = dry * xR + wet * tanh(vR * g * 1.15)
        }
    }
}

private class OscillatorNode(override val id: String, override val type: String, private val sr: Int) : FxNode64 {
    private var ph = 0.0; private var wf = 0; private var dt = 440.0 / sr; private var lvl = 0.12; private var pOff = 0.0; private var wet = 0.5
    override fun updateParams(params: Map<String, Double>) {
        wf = (params["waveform"] ?: 0.0).roundToInt().coerceIn(0, 3); dt = (params["freqHz"] ?: 440.0).coerceIn(20.0, sr * 0.45) / sr
        lvl = 10.0.pow((params["levelDb"] ?: -18.0).coerceIn(-60.0, 0.0) / 20.0); pOff = (params["phaseOffset"] ?: 0.0).coerceIn(0.0, 180.0) / 360.0
        wet = (params["mix"] ?: 50.0).coerceIn(0.0, 100.0) * 0.01
    }
    private fun blep(t: Double): Double = when { t < dt -> (t / dt).let { it + it - it * it - 1 }; t > 1 - dt -> ((t - 1) / dt).let { it * it + it + it + 1 }; else -> 0.0 }
    private fun wave(t: Double): Double = when (wf) {
        0 -> sin(2 * PI * t); 1 -> if (t < 0.5) t * 4 - 1 else 3 - t * 4; 2 -> 2 * t - 1 - blep(t)
        else -> (if (t < 0.5) 1.0 else -1.0) + blep(t) - blep(if (t + 0.5 >= 1) t - 0.5 else t + 0.5)
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        val dry = 1 - wet
        for (i in 0 until frames) {
            val tL = ph; val tR = (ph + pOff).let { if (it >= 1) it - 1 else it }; ph = (ph + dt).let { if (it >= 1) it - 1 else it }
            bufL[i] = dry * bufL[i] + wet * wave(tL) * lvl; bufR[i] = dry * bufR[i] + wet * wave(tR) * lvl
        }
    }
}
