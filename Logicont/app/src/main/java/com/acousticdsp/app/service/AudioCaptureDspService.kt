package com.acousticdsp.app.service

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.media.AudioTrack
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.Process
import androidx.annotation.RequiresApi
import androidx.core.app.NotificationCompat
import com.acousticdsp.app.MainActivity
import com.acousticdsp.app.R
import com.acousticdsp.app.audio.DspStateStore
import com.acousticdsp.app.audio.NativeDspProcessor
import java.util.concurrent.CopyOnWriteArraySet
import kotlin.concurrent.thread

@RequiresApi(Build.VERSION_CODES.Q)
class AudioCaptureDspService : Service() {

    data class ServiceStatus(
        val isRunning: Boolean,
        val sampleRateHz: Int,
        val isFloatPcm: Boolean,
        val errorMessage: String?
    )

    companion object {
        const val ACTION_ROUTE = "com.acousticdsp.app.action.ROUTE"
        @Volatile var routeSelected = false
            private set
        @Volatile var routeSignal = false
            private set
        private const val ACTION_TOGGLE_BYPASS = "com.acousticdsp.app.action.TOGGLE_BYPASS"
        private const val ACTION_STOP_SELF = "com.acousticdsp.app.action.STOP_CAPTURE"

        private const val CHANNEL_ID_NORMAL = "acoustic_dsp_capture"
        private const val CHANNEL_ID_MINIMAL = "acoustic_dsp_capture_min"
        private const val NOTIFICATION_ID = 4101

        @Volatile
        var isRunning: Boolean = false
            private set

        @Volatile
        var activeSampleRateHz: Int? = null
            private set

        @Volatile
        var lastErrorMessage: String? = null
            private set

        private val mainHandler = Handler(Looper.getMainLooper())
        private val statusListeners = CopyOnWriteArraySet<(ServiceStatus) -> Unit>()

        @Volatile var stage = "未開始"
            private set

        @Volatile
        private var currentIsFloat = false

        @Volatile
        var latestAnalyzerJson: String = ""
            private set

        @Volatile
        private var lastAnalyzerPollMs: Long = 0L

        fun markAnalyzerPolled() {
            lastAnalyzerPollMs = System.currentTimeMillis()
        }

        fun stopCapture(context: Context) {
            context.stopService(Intent(context, AudioCaptureDspService::class.java))
        }

        fun addStatusListener(listener: (ServiceStatus) -> Unit) {
            statusListeners.add(listener)
            listener(snapshotStatus())
        }

        fun removeStatusListener(listener: (ServiceStatus) -> Unit) {
            statusListeners.remove(listener)
        }

        fun snapshotStatus(): ServiceStatus {
            return ServiceStatus(
                isRunning = isRunning,
                sampleRateHz = activeSampleRateHz ?: DspStateStore.currentSettings.sampleRateHz,
                isFloatPcm = currentIsFloat,
                errorMessage = lastErrorMessage
            )
        }

        private fun notifyListeners() {
            val snap = snapshotStatus()
            mainHandler.post {
                for (l in statusListeners) l(snap)
            }
        }
    }

    private var route: RouteConnection? = null
    private var audioTrack: AudioTrack? = null
    private var dspProcessor: NativeDspProcessor? = null
    private var audioThread: Thread? = null

    @Volatile
    private var captureLoopActive = false

    private val stateListener: (com.acousticdsp.app.audio.DspSnapshot, com.acousticdsp.app.audio.HostSettings) -> Unit =
        { _, _ ->
            if (isRunning) {
                refreshNotification()
            }
        }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        DspStateStore.init(this)
        DspStateStore.addListener(stateListener)
        ensureNotificationChannels()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_STOP_SELF -> {
                cleanupAudioPipeline()
                stopSelf()
                return START_NOT_STICKY
            }
            ACTION_TOGGLE_BYPASS -> {
                DspStateStore.toggleMasterDspBypass()
                refreshNotification()
                return START_STICKY
            }
            ACTION_ROUTE -> {
                if (isRunning || route != null) return START_NOT_STICKY
                try {
                    check(Build.VERSION.SDK_INT >= 33 &&
                        com.acousticdsp.app.shizuku.ShizukuPermissionHelper.isReadyAndGranted())
                    stage = "1/4 サービス起動"
                    routeSelected = true
                    startForeground(NOTIFICATION_ID, buildNotification(), ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK)
                    val settings = DspStateStore.currentSettings
                    val rate = settings.sampleRateHz.takeIf { it in 8000..384000 } ?: 48000
                    lastErrorMessage = null
                    val source = RouteConnection(rate, settings.audioBufferMs.coerceIn(100, 400),
                        progress = { stage = it; notifyListeners() },
                        ready = { track, floating, pipe ->
                            audioTrack = track
                            try {
                                activeSampleRateHz = rate
                                currentIsFloat = floating
                                val processor = NativeDspProcessor(rate)
                                dspProcessor = processor
                                captureLoopActive = true
                                stage = "4/4 DSP稼働中"
                                isRunning = true
                                refreshNotification()
                                notifyListeners()
                                audioThread = thread(name = "Logicont exclusive DSP") {
                                    runAudioLoop(track, processor, floating, pipe)
                                }
                            } catch (e: Exception) { failRoute(e.toString()) }
                        },
                        failed = ::failRoute)
                    route = source
                    notifyListeners()
                    source.connect()
                } catch (e: Exception) { failRoute(e.toString()) }
                return START_NOT_STICKY
            }
            else -> {
                stopSelf()
                return START_NOT_STICKY
            }
        }
    }

    private fun failRoute(reason: String) {
        lastErrorMessage = "$stage\n$reason"
        android.widget.Toast.makeText(this, "DSPを開始できません。診断をご確認ください", android.widget.Toast.LENGTH_SHORT).show()
        cleanupAudioPipeline()
        stopSelf()
    }

    private fun runAudioLoop(
        track: AudioTrack,
        processor: NativeDspProcessor,
        isFloat: Boolean,
        stream: java.io.InputStream
    ) {
        val bufferMs = DspStateStore.currentSettings.audioBufferMs.coerceIn(100, 400)
        val framesPerRead = when {
            bufferMs >= 400 -> 4096
            bufferMs >= 200 -> 2048
            else -> 1024
        }
        val floatBuf = if (isFloat) FloatArray(framesPerRead * 2) else null
        val shortBuf = if (!isFloat) ShortArray(framesPerRead * 2) else null
        val bufL = FloatArray(framesPerRead)
        val bufR = FloatArray(framesPerRead)
        val preL = FloatArray(framesPerRead)
        val preR = FloatArray(framesPerRead)
        val usedRate = activeSampleRateHz ?: 48000

        var lastMeterTick = 0L
        var lastAnalyzerTick = 0L
        var lastSignalMs = 0L

        try {
            val pipe = PcmPipe(stream, framesPerRead, isFloat)
            Process.setThreadPriority(Process.THREAD_PRIORITY_AUDIO)
            track.play()

            while (captureLoopActive) {
                val readSamples = pipe.read(floatBuf, shortBuf)
                if (readSamples <= 0) {
                    if (readSamples < 0) break
                    continue
                }

                val frames = readSamples / 2
                if (frames <= 0) continue

                processor.syncSnapshotIfNeeded(DspStateStore.currentSnapshot, DspStateStore.version.get())

                if (isFloat) {
                    val fb = floatBuf!!
                    for (i in 0 until frames) {
                        bufL[i] = fb[i * 2]
                        bufR[i] = fb[i * 2 + 1]
                    }
                    System.arraycopy(bufL, 0, preL, 0, frames)
                    System.arraycopy(bufR, 0, preR, 0, frames)
                    processor.processStereo(bufL, bufR, frames)
                    for (i in 0 until frames) {
                        fb[i * 2] = bufL[i]
                        fb[i * 2 + 1] = bufR[i]
                    }
                    writeBlock(frames * 2) { offset, count ->
                        track.write(fb, offset, count, AudioTrack.WRITE_BLOCKING)
                    }
                } else {
                    val sb = shortBuf!!
                    val invShort = 1.0f / 32768.0f
                    for (i in 0 until frames) {
                        bufL[i] = sb[i * 2] * invShort
                        bufR[i] = sb[i * 2 + 1] * invShort
                    }
                    System.arraycopy(bufL, 0, preL, 0, frames)
                    System.arraycopy(bufR, 0, preR, 0, frames)
                    processor.processStereo(bufL, bufR, frames)
                    for (i in 0 until frames) {
                        sb[i * 2] = (bufL[i] * 32767.0f).toInt().coerceIn(-32768, 32767).toShort()
                        sb[i * 2 + 1] = (bufR[i] * 32767.0f).toInt().coerceIn(-32768, 32767).toShort()
                    }
                    writeBlock(frames * 2) { offset, count ->
                        track.write(sb, offset, count, AudioTrack.WRITE_BLOCKING)
                    }
                }

                val now = System.currentTimeMillis()
                if ((0 until frames).any { kotlin.math.abs(preL[it]) > 0.00001f || kotlin.math.abs(preR[it]) > 0.00001f }) {
                    lastSignalMs = now
                }
                if (now - lastAnalyzerTick >= 55L && frames >= 128 && (now - lastAnalyzerPollMs) <= 1500L) {
                    lastAnalyzerTick = now
                    submitAnalyzerSnapshot(preL, preR, bufL, bufR, frames, usedRate)
                }
                if (now - lastMeterTick >= 1000L) {
                    lastMeterTick = now
                    val signal = now - lastSignalMs < 1500L
                    if (signal != routeSignal) {
                        routeSignal = signal
                        notifyListeners()
                    }
                }
            }
        } catch (t: Throwable) {
            if (captureLoopActive) {
                val site = t.stackTrace.firstOrNull { it.className.startsWith("com.acousticdsp.app.") }
                lastErrorMessage = "音声ループエラー: ${t.message}" +
                    (site?.let { "\n${it.fileName}:${it.lineNumber} ${it.methodName}" } ?: "")
            }
        } finally {
            mainHandler.post {
                if (captureLoopActive && audioTrack === track) failRoute(lastErrorMessage ?: "入力が終了しました")
            }
            try { track.stop() } catch (_: Throwable) {}
        }
    }

    private inline fun writeBlock(size: Int, write: (Int, Int) -> Int) {
        var offset = 0
        while (offset < size && captureLoopActive) {
            val n = write(offset, size - offset)
            check(n > 0) { "AudioTrack write: $n" }
            offset += n
        }
    }

    private fun cleanupAudioPipeline() {
        captureLoopActive = false
        route?.close()
        route = null
        routeSelected = false
        if (lastErrorMessage == null) stage = "停止中"
        routeSignal = false
        isRunning = false
        activeSampleRateHz = null
        latestAnalyzerJson = ""
        lastAnalyzerPollMs = 0L

        val th = audioThread
        audioThread = null
        if (th != null && th != Thread.currentThread()) {
            try { th.join(600L) } catch (_: Throwable) {}
        }

        try { audioTrack?.release() } catch (_: Throwable) {}
        audioTrack = null

        dspProcessor?.release()
        dspProcessor = null

        notifyListeners()
    }

    override fun onDestroy() {
        DspStateStore.removeListener(stateListener)
        cleanupAudioPipeline()
        super.onDestroy()
    }

    private fun ensureNotificationChannels() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val nm = getSystemService(NotificationManager::class.java)
            nm.createNotificationChannel(
                NotificationChannel(
                    CHANNEL_ID_NORMAL,
                    "Logicont 常駐サービス",
                    NotificationManager.IMPORTANCE_LOW
                ).apply { setShowBadge(false) }
            )
            nm.createNotificationChannel(
                NotificationChannel(
                    CHANNEL_ID_MINIMAL,
                    "Logicont バックグラウンド保護",
                    NotificationManager.IMPORTANCE_MIN
                ).apply { setShowBadge(false) }
            )
        }
    }

    private fun refreshNotification() {
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        nm.notify(NOTIFICATION_ID, buildNotification())
    }

    private fun buildNotification(): Notification {
        val persistent = DspStateStore.currentSettings.persistentNotification
        val channelId = if (persistent) CHANNEL_ID_NORMAL else CHANNEL_ID_MINIMAL
        val dspOn = DspStateStore.currentSnapshot.dspEnabled
        val srKhz = ((activeSampleRateHz ?: DspStateStore.currentSettings.sampleRateHz.takeIf { it > 0 } ?: 48000) / 1000.0)

        val openAppIntent = PendingIntent.getActivity(
            this,
            0,
            Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val toggleBypassIntent = PendingIntent.getService(
            this,
            1,
            Intent(this, AudioCaptureDspService::class.java).apply { action = ACTION_TOGGLE_BYPASS },
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val stopIntent = PendingIntent.getService(
            this,
            2,
            Intent(this, AudioCaptureDspService::class.java).apply { action = ACTION_STOP_SELF },
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val title = if (!isRunning) "Logicont 接続準備中" else if (dspOn) "Logicont 稼働中 (${srKhz} kHz)" else "Logicont BYPASS中"
        val snap = DspStateStore.currentSnapshot
        val hasActiveFx = snap.fxEnabled && snap.modules.any { it.type != "Section" && it.enabled }
        val modeLabel = if (hasActiveFx) "EQ 32bit / FX 64bit" else "32bit"
        val text = if (!isRunning) "Shizuku" else if (dspOn) "他アプリの内部音声を${modeLabel} DSP処理中" else "DSPバイパス中（タップでコンソールを開く）"

        return NotificationCompat.Builder(this, channelId)
            .setSmallIcon(R.drawable.ic_dsp_tile)
            .setContentTitle(title)
            .setContentText(text)
            .setContentIntent(openAppIntent)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setPriority(if (persistent) NotificationCompat.PRIORITY_LOW else NotificationCompat.PRIORITY_MIN)
            .addAction(0, if (dspOn) "BYPASS" else "DSP ON", toggleBypassIntent)
            .addAction(0, "停止", stopIntent)
            .build()
    }

    private val analyzerWorkerBusy = java.util.concurrent.atomic.AtomicBoolean(false)
    private val analyzerExecutor = java.util.concurrent.Executors.newSingleThreadExecutor { r ->
        Thread({
            try { Process.setThreadPriority(Process.THREAD_PRIORITY_BACKGROUND) } catch (_: Throwable) {}
            r.run()
        }, "AcousticAnalyzer").apply { isDaemon = true }
    }
    private val analyzerFftSize = 1024
    private val snapPreL = FloatArray(analyzerFftSize)
    private val snapPreR = FloatArray(analyzerFftSize)
    private val snapPostL = FloatArray(analyzerFftSize)
    private val snapPostR = FloatArray(analyzerFftSize)
    private val analyzerSb = StringBuilder(12288)
    private val analyzerHann = FloatArray(analyzerFftSize) { k ->
        (0.5 * (1.0 - kotlin.math.cos(2.0 * Math.PI * k / (analyzerFftSize - 1)))).toFloat()
    }
    private val fftBitRev = IntArray(analyzerFftSize).also { rev ->
        var j = 0
        for (i in 1 until analyzerFftSize) {
            var bit = analyzerFftSize shr 1
            while ((j and bit) != 0) { j = j xor bit; bit = bit shr 1 }
            j = j xor bit
            rev[i] = j
        }
    }
    private val fftCos = FloatArray(analyzerFftSize / 2) { kotlin.math.cos(2.0 * Math.PI * it / analyzerFftSize).toFloat() }
    private val fftSin = FloatArray(analyzerFftSize / 2) { (-kotlin.math.sin(2.0 * Math.PI * it / analyzerFftSize)).toFloat() }
    private val fftRe = FloatArray(analyzerFftSize)
    private val fftIm = FloatArray(analyzerFftSize)

    private fun submitAnalyzerSnapshot(
        preL: FloatArray,
        preR: FloatArray,
        postL: FloatArray,
        postR: FloatArray,
        frames: Int,
        sampleRate: Int
    ) {
        if (!analyzerWorkerBusy.compareAndSet(false, true)) return
        val len = kotlin.math.min(analyzerFftSize, frames)
        val step = (frames.toDouble() / len).coerceAtLeast(1.0)
        for (i in 0 until len) {
            val idx = (i * step).toInt().coerceIn(0, frames - 1)
            snapPreL[i] = preL[idx]
            snapPreR[i] = preR[idx]
            snapPostL[i] = postL[idx]
            snapPostR[i] = postR[idx]
        }
        analyzerExecutor.execute {
            try {
                if (captureLoopActive) {
                    latestAnalyzerJson = buildAnalyzerJson(snapPreL, snapPreR, snapPostL, snapPostR, len, sampleRate)
                }
            } catch (e: Exception) {
                // A failed meter refresh must not terminate audio playback.
                e.printStackTrace()
            } finally {
                analyzerWorkerBusy.set(false)
            }
        }
    }

    private fun runAnalyzerFft(re: FloatArray, im: FloatArray) {
        val n = analyzerFftSize
        for (i in 0 until n) {
            val j = fftBitRev[i]
            if (i < j) {
                val tr = re[i]; re[i] = re[j]; re[j] = tr
                val ti = im[i]; im[i] = im[j]; im[j] = ti
            }
        }
        var len = 2
        while (len <= n) {
            val half = len shr 1
            val step = n / len
            var i = 0
            while (i < n) {
                var k = 0
                var j = 0
                while (j < half) {
                    val c = fftCos[k]; val s = fftSin[k]
                    val a = i + j; val b = a + half
                    val tRe = re[b] * c - im[b] * s
                    val tIm = re[b] * s + im[b] * c
                    re[b] = re[a] - tRe; im[b] = im[a] - tIm
                    re[a] += tRe; im[a] += tIm
                    k += step; j++
                }
                i += len
            }
            len = len shl 1
        }
    }

    private fun appendFixed(sb: StringBuilder, value: Double, scale: Int, decimals: Int) {
        val clamped = if (value.isFinite()) value else 0.0
        val scaled = kotlin.math.round(clamped * scale).toLong()
        if (scaled < 0L) sb.append('-')
        val absVal = if (scaled < 0L) -scaled else scaled
        sb.append(absVal / scale).append('.')
        var rem = absVal % scale
        var div = scale / 10
        for (d in 0 until decimals) {
            sb.append(rem / div)
            rem %= div
            div /= 10
        }
    }

    private fun buildAnalyzerJson(
        preL: FloatArray,
        preR: FloatArray,
        postL: FloatArray,
        postR: FloatArray,
        frames: Int,
        sampleRate: Int
    ): String {
        val n = analyzerFftSize
        val scopeLen = kotlin.math.min(n, frames)
        val sb = analyzerSb
        sb.setLength(0)
        sb.append("{\"sr\":").append(sampleRate).append(",\"l\":[")
        for (i in 0 until scopeLen) {
            if (i > 0) sb.append(',')
            appendFixed(sb, postL[i].toDouble().coerceIn(-2.0, 2.0), 10000, 4)
        }
        sb.append("],\"r\":[")
        for (i in 0 until scopeLen) {
            if (i > 0) sb.append(',')
            appendFixed(sb, postR[i].toDouble().coerceIn(-2.0, 2.0), 10000, 4)
        }

        // Pack post (real) and pre (imag) into a single complex FFT
        for (k in 0 until n) {
            if (k < scopeLen) {
                val w = analyzerHann[k]
                fftRe[k] = 0.5f * (postL[k] + postR[k]) * w
                fftIm[k] = 0.5f * (preL[k] + preR[k]) * w
            } else {
                fftRe[k] = 0.0f
                fftIm[k] = 0.0f
            }
        }
        runAnalyzerFft(fftRe, fftIm)

        val bands = 128
        val half = n shr 1
        val minLog = kotlin.math.ln(20.0)
        val maxLog = kotlin.math.ln(kotlin.math.min(20000.0, sampleRate * 0.45))
        val norm = 1.0 / (n * 0.25)
        val postDb = FloatArray(bands)
        val preDb = FloatArray(bands)
        for (b in 0 until bands) {
            val t = b.toDouble() / (bands - 1)
            val freq = kotlin.math.exp(minLog + t * (maxLog - minLog))
            val bin = ((freq * n) / sampleRate).toInt().coerceIn(0, half - 1)
            val mIdx = if (bin == 0) 0 else n - bin
            val zr = fftRe[bin].toDouble(); val zi = fftIm[bin].toDouble()
            val mr = fftRe[mIdx].toDouble(); val mi = fftIm[mIdx].toDouble()
            val pRe = 0.5 * (zr + mr); val pIm = 0.5 * (zi - mi)
            val dRe = 0.5 * (zi + mi); val dIm = 0.5 * (mr - zr)
            val magPost = kotlin.math.sqrt(pRe * pRe + pIm * pIm) * norm
            val magPre = kotlin.math.sqrt(dRe * dRe + dIm * dIm) * norm
            postDb[b] = (20.0 * kotlin.math.log10(kotlin.math.max(1e-5, magPost))).coerceIn(-100.0, 6.0).toFloat()
            preDb[b] = (20.0 * kotlin.math.log10(kotlin.math.max(1e-5, magPre))).coerceIn(-100.0, 6.0).toFloat()
        }
        sb.append("],\"post\":[")
        for (b in 0 until bands) {
            if (b > 0) sb.append(',')
            appendFixed(sb, postDb[b].toDouble(), 10, 1)
        }
        sb.append("],\"pre\":[")
        for (b in 0 until bands) {
            if (b > 0) sb.append(',')
            appendFixed(sb, preDb[b].toDouble(), 10, 1)
        }
        val grMap = dspProcessor?.collectGrSnapshot().orEmpty()
        sb.append("],\"gr\":{")
        var firstGr = true
        for ((k, v) in grMap) {
            if (!firstGr) sb.append(',')
            firstGr = false
            sb.append('"').append(k.replace("\\", "").replace("\"", "")).append("\":")
            appendFixed(sb, v, 10, 1)
        }
        sb.append("},\"tube\":{")
        val tubeMap = dspProcessor?.collectTubeTelemetrySnapshot().orEmpty()
        var firstTube = true
        for ((k, arr) in tubeMap) {
            if (!firstTube) sb.append(',')
            firstTube = false
            sb.append('"').append(k.replace("\\", "").replace("\"", "")).append("\":[")
            appendFixed(sb, arr[0], 10, 3)
            sb.append(',')
            appendFixed(sb, arr[1], 10, 3)
            sb.append(',')
            appendFixed(sb, arr[2], 10, 3)
            sb.append(']')
        }
        sb.append("}}")
        return sb.toString()
    }
}
