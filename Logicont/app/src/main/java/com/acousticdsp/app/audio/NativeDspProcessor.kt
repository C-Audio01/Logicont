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
    private val activeOrder = ArrayList<FxNode64>(32)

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
            if (effective) nextActive.add(node)
        }
        fxRuntimes.keys.retainAll(liveIds)
        activeOrder.clear()
        activeOrder.addAll(nextActive)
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

        if (snap.fxEnabled && activeOrder.isNotEmpty()) {
            if (fxScratchL.size < frames) {
                fxScratchL = DoubleArray(frames)
                fxScratchR = DoubleArray(frames)
            }
            for (i in 0 until frames) {
                fxScratchL[i] = bufL[i].toDouble()
                fxScratchR[i] = bufR[i].toDouble()
            }
            for (i in 0 until activeOrder.size) {
                activeOrder[i].process(fxScratchL, fxScratchR, frames)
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
    val halfFft = fftSize shr 1; val zpRe = FloatArray(fftSize); val zpIm = FloatArray(fftSize)
    for (k in 0..halfFft) {
        var mag = preLin
        if (coeffs.isNotEmpty()) {
            val w = (2.0 * PI * k) / fftSize; val cw = cos(w); val c2 = cos(2.0 * w); var mSq = 1.0
            for (c in coeffs) {
                val num = c.b0 * c.b0 + c.b1 * c.b1 + c.b2 * c.b2 + 2 * (c.b0 * c.b1 + c.b1 * c.b2) * cw + 2 * c.b0 * c.b2 * c2
                val den = c.a0 * c.a0 + c.a1 * c.a1 + c.a2 * c.a2 + 2 * (c.a0 * c.a1 + c.a1 * c.a2) * cw + 2 * c.a0 * c.a2 * c2
                if (den > 1e-24) mSq *= max(0.0, num / den)
            }
            mag *= sqrt(mSq)
        }
        val fm = mag.toFloat()
        zpRe[k] = fm; if (k > 0 && k < halfFft) zpRe[fftSize - k] = fm
    }
    plan.ifft(zpRe, zpIm)
    val ir = FloatArray(taps); val mask = fftSize - 1
    for (n in 0 until taps) ir[n] = zpRe[(n - halfTaps + fftSize) and mask] * win[n]
    for (n in 0..halfTaps) { val s = 0.5f * (ir[n] + ir[taps - 1 - n]); ir[n] = s; ir[taps - 1 - n] = s }
    val fRe = FloatArray(fftSize); val fIm = FloatArray(fftSize)
    System.arraycopy(ir, 0, fRe, 0, taps); plan.fft(fRe, fIm)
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
    fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int)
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
private fun compCurve(lvl: Double, thr: Double, ratio: Double, knee: Double): Double {
    if (ratio <= 1.001) return 0.0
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

private fun createFxNode(id: String, type: String, sr: Int): FxNode64 = when (type) {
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
    private var ll = 1.0; private var lr = 0.0; private var rl = 0.0; private var rr = 1.0; private var tr = 1.0
    override fun updateParams(params: Map<String, Double>) {
        ll = (params["ll"] ?: 100.0).coerceIn(-200.0, 200.0) * 0.01; lr = (params["lr"] ?: 0.0).coerceIn(-200.0, 200.0) * 0.01
        rl = (params["rl"] ?: 0.0).coerceIn(-200.0, 200.0) * 0.01; rr = (params["rr"] ?: 100.0).coerceIn(-200.0, 200.0) * 0.01
        tr = 10.0.pow((params["trim"] ?: 0.0).coerceIn(-12.0, 12.0) / 20.0)
    }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        for (i in 0 until frames) { val l = bufL[i]; val r = bufR[i]; bufL[i] = (ll * l + lr * r) * tr; bufR[i] = (rl * l + rr * r) * tr }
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
    private val mask = nextPow2(sr + 64) - 1; private val bL = DoubleArray(mask + 1); private val bR = DoubleArray(mask + 1)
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
            bL[wp] = bufL[i] + fL * sFb + fR * cFb; bR[wp] = bufR[i] + fR * sFb + fL * cFb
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
    private val preMask = nextPow2(ceilSmp(0.16 * sr) + 8) - 1; private val preL = DoubleArray(preMask + 1); private val preR = DoubleArray(preMask + 1); private var preIdx = 0
    private val apLen = intArrayOf(max(16, (0.0047 * sr).roundToInt()), max(16, (0.0069 * sr).roundToInt()), max(16, (0.0103 * sr).roundToInt()), max(16, (0.0149 * sr).roundToInt()))
    private val apL = Array(4) { DoubleArray(apLen[it]) }; private val apR = Array(4) { DoubleArray(apLen[it]) }; private val apIdx = IntArray(4)
    private val fdnMask = nextPow2(ceilSmp(0.16 * sr) + 16) - 1; private val fdnBuf = Array(8) { DoubleArray(fdnMask + 1) }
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
            val dryL = bufL[i]; val dryR = bufR[i]; preL[preIdx] = dryL; preR[preIdx] = dryR
            val pp = preIdx - preC; val p0 = kotlin.math.floor(pp).toInt(); val pf = pp - p0
            var dL = preL[p0 and preMask] * (1 - pf) + preL[(p0 + 1) and preMask] * pf
            var dR = preR[p0 and preMask] * (1 - pf) + preR[(p0 + 1) and preMask] * pf
            preIdx = (preIdx + 1) and preMask
            for (s in 0 until 4) {
                val ix = apIdx[s]; val vL = apL[s][ix]; val vR = apR[s][ix]; val wL = dL + gDf * vL; val wR = dR + gDf * vR
                apL[s][ix] = wL; apR[s][ix] = wR; dL = vL - gDf * wL; dR = vR - gDf * wR
                apIdx[s] = if (ix + 1 >= apLen[s]) 0 else ix + 1
            }
            val sc = 0.45 + szC * 1.15
            for (ch in 0 until 8) {
                lfoP[ch] += lfoI[ch]; if (lfoP[ch] > 2 * PI) lfoP[ch] -= 2 * PI
                val bSec = (baseMs[ch] / 1000) * sc; val dSmp = (bSec * sr + sin(lfoP[ch]) * modD).coerceIn(4.0, (fdnMask - 4).toDouble())
                val rp = fdnW[ch] - dSmp; val i0 = kotlin.math.floor(rp).toInt(); val fr = rp - i0; val b = fdnBuf[ch]
                val raw = b[i0 and fdnMask] * (1 - fr) + b[(i0 + 1) and fdnMask] * fr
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
                val w = fdnW[ch]; fdnBuf[ch][w] = fb[ch] + inj; fdnW[ch] = (w + 1) and fdnMask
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
    private val preMask = nextPow2((0.16 * sr).toInt() + 8) - 1; private val preBuf = DoubleArray(preMask + 1); private var preIdx = 0; private var bwSt = 0.0
    private val inLen = intArrayOf(sc(142), sc(107), sc(379), sc(277)); private val inBuf = Array(4) { DoubleArray(inLen[it]) }; private val inIdx = IntArray(4)
    private val modPad = (24 * scale).toInt() + 4
    private val ap1Len = intArrayOf(nextPow2(sc(672) + modPad), nextPow2(sc(908) + modPad))
    private val ap1Buf = Array(2) { DoubleArray(ap1Len[it]) }; private val ap1Idx = IntArray(2)
    private val d1Len = intArrayOf(sc(4453) + 4, sc(4217) + 4); private val d1Buf = Array(2) { DoubleArray(d1Len[it]) }; private val d1Idx = IntArray(2)
    private val ap2Len = intArrayOf(sc(1800) + 4, sc(2656) + 4); private val ap2Buf = Array(2) { DoubleArray(ap2Len[it]) }; private val ap2Idx = IntArray(2)
    private val d2Len = intArrayOf(sc(3720) + 4, sc(3163) + 4); private val d2Buf = Array(2) { DoubleArray(d2Len[it]) }; private val d2Idx = IntArray(2)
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
    private fun tap(b: DoubleArray, wi: Int, len: Int, off: Int): Double { var ix = wi - off; while (ix < 0) ix += len; return b[ix % len] }
    override fun process(bufL: DoubleArray, bufR: DoubleArray, frames: Int) {
        val ism = 1 - sm; val ic = doubleArrayOf(0.75, 0.75, 0.625, 0.625); val dd2 = (dec + 0.15).coerceIn(0.25, 0.5)
        val b0 = (672 * scale).roundToInt(); val b1 = (908 * scale).roundToInt(); val m0 = ap1Len[0] - 1; val m1 = ap1Len[1] - 1
        for (i in 0 until frames) {
            preC = sm * preC + ism * preT; mixC = sm * mixC + ism * mixT
            val dryL = bufL[i]; val dryR = bufR[i]; preBuf[preIdx] = 0.5 * (dryL + dryR)
            val pp = preIdx - preC; val p0 = kotlin.math.floor(pp).toInt(); val pf = pp - p0
            var x = preBuf[p0 and preMask] * (1 - pf) + preBuf[(p0 + 1) and preMask] * pf; preIdx = (preIdx + 1) and preMask
            bwSt += bwA * (x - bwSt); x = bwSt
            for (s in 0 until 4) { val ix = inIdx[s]; val v = inBuf[s][ix]; val w = x - ic[s] * v; inBuf[s][ix] = w; x = v + ic[s] * w; inIdx[s] = if (ix + 1 >= inLen[s]) 0 else ix + 1 }
            lfo0 += lInc0; lfo1 += lInc1; if (lfo0 > 2 * PI) lfo0 -= 2 * PI; if (lfo1 > 2 * PI) lfo1 -= 2 * PI
            fun stepTank(ch: Int, inp: Double, base: Int, mask: Int, lfo: Double, curDmp: Double, setDmp: (Double) -> Unit): Double {
                val ds = (base + sin(lfo) * modD).coerceIn(4.0, (ap1Len[ch] - 4).toDouble())
                val rp = ap1Idx[ch] - ds; val r0 = kotlin.math.floor(rp).toInt(); val rf = rp - r0
                val v = ap1Buf[ch][r0 and mask] * (1 - rf) + ap1Buf[ch][(r0 + 1) and mask] * rf
                val w = inp + 0.7 * v; ap1Buf[ch][ap1Idx[ch]] = w; ap1Idx[ch] = (ap1Idx[ch] + 1) and mask
                val d1i = d1Idx[ch]; val d1v = d1Buf[ch][d1i]; d1Buf[ch][d1i] = v - 0.7 * w; d1Idx[ch] = if (d1i + 1 >= d1Len[ch]) 0 else d1i + 1
                val nd = curDmp + dmpA * (d1v - curDmp); setDmp(nd)
                val a2i = ap2Idx[ch]; val a2v = ap2Buf[ch][a2i]; val a2w = nd * dec - dd2 * a2v; ap2Buf[ch][a2i] = a2w; ap2Idx[ch] = if (a2i + 1 >= ap2Len[ch]) 0 else a2i + 1
                val d2i = d2Idx[ch]; val out = d2Buf[ch][d2i]; d2Buf[ch][d2i] = a2v + dd2 * a2w; d2Idx[ch] = if (d2i + 1 >= d2Len[ch]) 0 else d2i + 1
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
        val wear = (params["wear"] ?: 25.0).coerceIn(0.0, 100.0); useWear = wear > 0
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
