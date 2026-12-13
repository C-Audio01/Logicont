package com.acousticdsp.app.service

import android.app.Activity
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioPlaybackCaptureConfiguration
import android.media.AudioRecord
import android.media.AudioTrack
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.Process
import androidx.annotation.RequiresApi
import androidx.core.app.NotificationCompat
import androidx.core.content.IntentCompat
import com.acousticdsp.app.MainActivity
import com.acousticdsp.app.R
import com.acousticdsp.app.audio.AudioSessionMuter
import com.acousticdsp.app.audio.DspStateStore
import com.acousticdsp.app.audio.NativeDspProcessor
import java.util.concurrent.CopyOnWriteArraySet
import kotlin.concurrent.thread
import kotlin.math.max

@RequiresApi(Build.VERSION_CODES.Q)
class AudioCaptureDspService : Service() {

    data class ServiceStatus(
        val isRunning: Boolean,
        val sampleRateHz: Int,
        val isFloatPcm: Boolean,
        val mutedSessionCount: Int,
        val errorMessage: String?
    )

    companion object {
        private const val ACTION_START = "com.acousticdsp.app.action.START_CAPTURE"
        private const val ACTION_TOGGLE_BYPASS = "com.acousticdsp.app.action.TOGGLE_BYPASS"
        private const val ACTION_STOP_SELF = "com.acousticdsp.app.action.STOP_CAPTURE"
        private const val EXTRA_RESULT_CODE = "extra_result_code"
        private const val EXTRA_PROJECTION_DATA = "extra_projection_data"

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

        @Volatile
        private var currentMutedCount = 0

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

        fun createStartIntent(context: Context, resultCode: Int, data: Intent): Intent {
            return Intent(context, AudioCaptureDspService::class.java).apply {
                action = ACTION_START
                putExtra(EXTRA_RESULT_CODE, resultCode)
                putExtra(EXTRA_PROJECTION_DATA, data)
            }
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
                mutedSessionCount = currentMutedCount,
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

    private var mediaProjection: MediaProjection? = null
    private var audioRecord: AudioRecord? = null
    private var audioTrack: AudioTrack? = null
    private var sessionMuter: AudioSessionMuter? = null
    private var dspProcessor: NativeDspProcessor? = null
    private var audioThread: Thread? = null

    @Volatile
    private var captureLoopActive = false

    private val projectionCallback = object : MediaProjection.Callback() {
        override fun onStop() {
            lastErrorMessage = "MediaProjection がシステムにより停止されました"
            cleanupAudioPipeline()
            stopSelf()
        }
    }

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
            ACTION_START -> {
                val notification = buildNotification()
                startForegroundWithType(notification)

                val resultCode = intent.getIntExtra(EXTRA_RESULT_CODE, Activity.RESULT_CANCELED)
                val projData = IntentCompat.getParcelableExtra(intent, EXTRA_PROJECTION_DATA, Intent::class.java)
                if (resultCode != Activity.RESULT_OK || projData == null) {
                    lastErrorMessage = "MediaProjection 承認データが不正です"
                    cleanupAudioPipeline()
                    stopSelf()
                    return START_NOT_STICKY
                }

                startCapturePipeline(resultCode, projData)
                return START_STICKY
            }
            else -> {
                stopSelf()
                return START_NOT_STICKY
            }
        }
    }

    private fun startForegroundWithType(notification: Notification) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(
                NOTIFICATION_ID,
                notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION
            )
        } else {
            startForeground(NOTIFICATION_ID, notification)
        }
    }

    private fun startCapturePipeline(resultCode: Int, projData: Intent) {
        cleanupAudioPipeline()

        val mgr = getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
        val projection = try {
            mgr.getMediaProjection(resultCode, projData)
        } catch (t: Throwable) {
            lastErrorMessage = "MediaProjection 取得失敗: ${t.message}"
            notifyListeners()
            stopSelf()
            return
        }

        if (projection == null) {
            lastErrorMessage = "MediaProjection が null です"
            notifyListeners()
            stopSelf()
            return
        }

        mediaProjection = projection
        // Android 14+ 必須: AudioPlaybackCapture 構築前に必ず Callback を登録
        projection.registerCallback(projectionCallback, mainHandler)

        val captureConfig = AudioPlaybackCaptureConfiguration.Builder(projection)
            .addMatchingUsage(AudioAttributes.USAGE_MEDIA)
            .addMatchingUsage(AudioAttributes.USAGE_GAME)
            .addMatchingUsage(AudioAttributes.USAGE_UNKNOWN)
            .excludeUid(Process.myUid())
            .build()

        val (record, track, usedRate, isFloat) = createAlignedAudioStreams(captureConfig)
        if (record == null || track == null) {
            lastErrorMessage = "AudioRecord / AudioTrack の初期化に失敗しました"
            cleanupAudioPipeline()
            stopSelf()
            return
        }

        audioRecord = record
        audioTrack = track
        activeSampleRateHz = usedRate
        currentIsFloat = isFloat
        lastErrorMessage = null

        val muter = AudioSessionMuter(this)
        sessionMuter = muter
        muter.start(track.audioSessionId)

        val processor = NativeDspProcessor(usedRate)
        dspProcessor = processor
        processor.syncSnapshotIfNeeded(DspStateStore.currentSnapshot, DspStateStore.version.get())

        captureLoopActive = true
        isRunning = true
        refreshNotification()
        notifyListeners()

        audioThread = thread(start = true, name = "AcousticDspAudioLoop") {
            Process.setThreadPriority(Process.THREAD_PRIORITY_URGENT_AUDIO)
            runAudioLoop(record, track, processor, muter, isFloat)
        }
    }

    private data class AudioStreamTuple(
        val record: AudioRecord?,
        val track: AudioTrack?,
        val sampleRate: Int,
        val isFloat: Boolean
    )

    private fun createAlignedAudioStreams(config: AudioPlaybackCaptureConfiguration): AudioStreamTuple {
        val am = getSystemService(Context.AUDIO_SERVICE) as AudioManager
        val propRate = am.getProperty(AudioManager.PROPERTY_OUTPUT_SAMPLE_RATE)?.toIntOrNull()
        val nativeTrackRate = AudioTrack.getNativeOutputSampleRate(AudioManager.STREAM_MUSIC)
        val deviceRates = linkedSetOf<Int>()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            try {
                val outputs = am.getDevices(AudioManager.GET_DEVICES_OUTPUTS)
                // Prefer external wired/USB/Bluetooth outputs when connected
                val sorted = outputs.sortedByDescending { dev ->
                    when (dev.type) {
                        android.media.AudioDeviceInfo.TYPE_USB_DEVICE,
                        android.media.AudioDeviceInfo.TYPE_USB_HEADSET,
                        android.media.AudioDeviceInfo.TYPE_WIRED_HEADPHONES,
                        android.media.AudioDeviceInfo.TYPE_WIRED_HEADSET -> 3
                        android.media.AudioDeviceInfo.TYPE_BLUETOOTH_A2DP,
                        android.media.AudioDeviceInfo.TYPE_BLE_HEADSET -> 2
                        else -> 1
                    }
                }
                for (dev in sorted) {
                    val srs = dev.sampleRates
                    if (srs != null && srs.isNotEmpty()) {
                        for (r in srs.sortedDescending()) {
                            if (r in 8000..384000) deviceRates.add(r)
                        }
                    }
                }
            } catch (_: Throwable) {}
        }

        val hwRate = propRate?.takeIf { it in 8000..384000 }
            ?: nativeTrackRate.takeIf { it in 8000..384000 }
            ?: deviceRates.firstOrNull()
            ?: 48000
        val prefRate = DspStateStore.currentSettings.sampleRateHz

        val candidateRates = linkedSetOf(48000, 44100)
        val candidateEncodings = intArrayOf(AudioFormat.ENCODING_PCM_16BIT, AudioFormat.ENCODING_PCM_FLOAT)

        for (sr in candidateRates) {
            for (enc in candidateEncodings) {
                val recMinBuf = AudioRecord.getMinBufferSize(sr, AudioFormat.CHANNEL_IN_STEREO, enc)
                val trkMinBuf = AudioTrack.getMinBufferSize(sr, AudioFormat.CHANNEL_OUT_STEREO, enc)
                if (recMinBuf <= 0 || trkMinBuf <= 0) continue

                val bytesPerFrame = if (enc == AudioFormat.ENCODING_PCM_FLOAT) 8 else 4
                val bufferMs = DspStateStore.currentSettings.audioBufferMs.coerceIn(100, 400)
                val targetFrames = max(2048, ((sr.toLong() * bufferMs) / 1000L).toInt())
                val bufBytes = max(max(recMinBuf, trkMinBuf) * 2, targetFrames * bytesPerFrame)

                var rec: AudioRecord? = null
                var trk: AudioTrack? = null
                try {
                    rec = AudioRecord.Builder()
                        .setAudioFormat(
                            AudioFormat.Builder()
                                .setEncoding(enc)
                                .setSampleRate(sr)
                                .setChannelMask(AudioFormat.CHANNEL_IN_STEREO)
                                .build()
                        )
                        .setAudioPlaybackCaptureConfig(config)
                        .setBufferSizeInBytes(bufBytes)
                        .build()

                    if (rec.state != AudioRecord.STATE_INITIALIZED) {
                        rec.release()
                        continue
                    }

                    val outAttrs = AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_MEDIA)
                        .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
                        .setAllowedCapturePolicy(AudioAttributes.ALLOW_CAPTURE_BY_NONE)
                        .build()

                    trk = AudioTrack.Builder()
                        .setAudioAttributes(outAttrs)
                        .setAudioFormat(
                            AudioFormat.Builder()
                                .setEncoding(enc)
                                .setSampleRate(sr)
                                .setChannelMask(AudioFormat.CHANNEL_OUT_STEREO)
                                .build()
                        )
                        .setTransferMode(AudioTrack.MODE_STREAM)
                        .setBufferSizeInBytes(bufBytes)
                        .build()

                    if (trk.state != AudioTrack.STATE_INITIALIZED) {
                        rec.release()
                        trk.release()
                        continue
                    }

                    return AudioStreamTuple(
                        record = rec,
                        track = trk,
                        sampleRate = sr,
                        isFloat = (enc == AudioFormat.ENCODING_PCM_FLOAT)
                    )
                } catch (_: Throwable) {
                    try { rec?.release() } catch (_: Throwable) {}
                    try { trk?.release() } catch (_: Throwable) {}
                }
            }
        }
        return AudioStreamTuple(null, null, 48000, false)
    }

    private fun runAudioLoop(
        record: AudioRecord,
        track: AudioTrack,
        processor: NativeDspProcessor,
        muter: AudioSessionMuter,
        isFloat: Boolean
    ) {
        val bufferMs = DspStateStore.currentSettings.audioBufferMs.coerceIn(100, 400)
        val framesPerRead = when {
            bufferMs >= 400 -> 4096
            bufferMs >= 200 -> 2048
            else -> 1024
        }
        val floatBuf = if (isFloat) FloatArray(framesPerRead * 2) else null
        val shortBuf = if (!isFloat) ShortArray(framesPerRead * 2) else null
        val bufL = DoubleArray(framesPerRead)
        val bufR = DoubleArray(framesPerRead)
        val preL = DoubleArray(framesPerRead)
        val preR = DoubleArray(framesPerRead)
        val usedRate = activeSampleRateHz ?: 48000

        var lastMeterTick = 0L
        var lastAnalyzerTick = 0L

        try {
            record.startRecording()
            track.play()

            while (captureLoopActive) {
                val readSamples = if (isFloat) {
                    record.read(floatBuf!!, 0, floatBuf.size, AudioRecord.READ_BLOCKING)
                } else {
                    record.read(shortBuf!!, 0, shortBuf.size, AudioRecord.READ_BLOCKING)
                }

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
                        bufL[i] = fb[i * 2].toDouble()
                        bufR[i] = fb[i * 2 + 1].toDouble()
                    }
                    System.arraycopy(bufL, 0, preL, 0, frames)
                    System.arraycopy(bufR, 0, preR, 0, frames)
                    processor.processStereo(bufL, bufR, frames)
                    for (i in 0 until frames) {
                        fb[i * 2] = bufL[i].toFloat()
                        fb[i * 2 + 1] = bufR[i].toFloat()
                    }
                    track.write(fb, 0, frames * 2, AudioTrack.WRITE_BLOCKING)
                } else {
                    val sb = shortBuf!!
                    val invShort = 1.0 / 32768.0
                    for (i in 0 until frames) {
                        bufL[i] = sb[i * 2] * invShort
                        bufR[i] = sb[i * 2 + 1] * invShort
                    }
                    System.arraycopy(bufL, 0, preL, 0, frames)
                    System.arraycopy(bufR, 0, preR, 0, frames)
                    processor.processStereo(bufL, bufR, frames)
                    for (i in 0 until frames) {
                        sb[i * 2] = (bufL[i] * 32767.0).toInt().coerceIn(-32768, 32767).toShort()
                        sb[i * 2 + 1] = (bufR[i] * 32767.0).toInt().coerceIn(-32768, 32767).toShort()
                    }
                    track.write(sb, 0, frames * 2, AudioTrack.WRITE_BLOCKING)
                }

                val now = System.currentTimeMillis()
                if (now - lastAnalyzerTick >= 55L && frames >= 128 && (now - lastAnalyzerPollMs) <= 1500L) {
                    lastAnalyzerTick = now
                    submitAnalyzerSnapshot(preL, preR, bufL, bufR, frames, usedRate)
                }
                if (now - lastMeterTick >= 1000L) {
                    lastMeterTick = now
                    val cnt = muter.getMutedSessionCount()
                    if (cnt != currentMutedCount) {
                        currentMutedCount = cnt
                        notifyListeners()
                    }
                }
            }
        } catch (t: Throwable) {
            if (captureLoopActive) {
                lastErrorMessage = "音声ループエラー: ${t.message}"
            }
        } finally {
            try { record.stop() } catch (_: Throwable) {}
            try { track.stop() } catch (_: Throwable) {}
        }
    }

    private fun cleanupAudioPipeline() {
        captureLoopActive = false
        isRunning = false
        activeSampleRateHz = null
        currentMutedCount = 0
        latestAnalyzerJson = ""
        lastAnalyzerPollMs = 0L
        analyzerWorkerBusy.set(false)

        val th = audioThread
        audioThread = null
        if (th != null && th != Thread.currentThread()) {
            try { th.join(600L) } catch (_: Throwable) {}
        }

        sessionMuter?.stopAndRelease()
        sessionMuter = null

        try { audioRecord?.release() } catch (_: Throwable) {}
        audioRecord = null

        try { audioTrack?.release() } catch (_: Throwable) {}
        audioTrack = null

        dspProcessor?.release()
        dspProcessor = null

        try {
            mediaProjection?.unregisterCallback(projectionCallback)
            mediaProjection?.stop()
        } catch (_: Throwable) {}
        mediaProjection = null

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

        val title = if (dspOn) "Logicont 稼働中 (${srKhz} kHz)" else "Logicont BYPASS中"
        val text = if (dspOn) "他アプリの内部音声を64bit DSP処理中" else "DSPバイパス中（タップでコンソールを開く）"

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
    private val snapPreL = FloatArray(256)
    private val snapPreR = FloatArray(256)
    private val snapPostL = FloatArray(256)
    private val snapPostR = FloatArray(256)
    private val analyzerSb = StringBuilder(4096)
    private val analyzerFftSize = 256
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
        preL: DoubleArray,
        preR: DoubleArray,
        postL: DoubleArray,
        postR: DoubleArray,
        frames: Int,
        sampleRate: Int
    ) {
        if (!analyzerWorkerBusy.compareAndSet(false, true)) return
        val len = kotlin.math.min(analyzerFftSize, frames)
        val step = (frames.toDouble() / len).coerceAtLeast(1.0)
        for (i in 0 until len) {
            val idx = (i * step).toInt().coerceIn(0, frames - 1)
            snapPreL[i] = preL[idx].toFloat()
            snapPreR[i] = preR[idx].toFloat()
            snapPostL[i] = postL[idx].toFloat()
            snapPostR[i] = postR[idx].toFloat()
        }
        analyzerExecutor.execute {
            try {
                if (captureLoopActive) {
                    latestAnalyzerJson = buildAnalyzerJson(snapPreL, snapPreR, snapPostL, snapPostR, len, sampleRate)
                }
            } finally {
                analyzerWorkerBusy.set(false)
            }
        }
    }

    private fun runAnalyzerFft256(re: FloatArray, im: FloatArray) {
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

        // Pack post (real) and pre (imag) into a SINGLE 256-pt complex FFT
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
        runAnalyzerFft256(fftRe, fftIm)

        val bands = 64
        val half = n shr 1
        val minLog = kotlin.math.ln(20.0)
        val maxLog = kotlin.math.ln(kotlin.math.min(20000.0, sampleRate * 0.45))
        val norm = 1.0 / (n * 0.25)
        val postDb = DoubleArray(bands)
        val preDb = DoubleArray(bands)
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
            postDb[b] = (20.0 * kotlin.math.log10(kotlin.math.max(1e-5, magPost))).coerceIn(-100.0, 6.0)
            preDb[b] = (20.0 * kotlin.math.log10(kotlin.math.max(1e-5, magPre))).coerceIn(-100.0, 6.0)
        }
        sb.append("],\"post\":[")
        for (b in 0 until bands) {
            if (b > 0) sb.append(',')
            appendFixed(sb, postDb[b], 10, 1)
        }
        sb.append("],\"pre\":[")
        for (b in 0 until bands) {
            if (b > 0) sb.append(',')
            appendFixed(sb, preDb[b], 10, 1)
        }
        sb.append("]}")
        return sb.toString()
    }
}
