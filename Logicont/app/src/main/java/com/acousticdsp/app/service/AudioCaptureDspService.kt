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

        val candidateRates = linkedSetOf<Int>()
        if (prefRate > 0) {
            candidateRates.add(prefRate)
        }
        candidateRates.add(hwRate)
        if (nativeTrackRate in 8000..384000) candidateRates.add(nativeTrackRate)
        candidateRates.addAll(deviceRates)
        candidateRates.addAll(listOf(48000, 44100, 96000, 88200, 192000, 176400, 32000, 22050))
        val candidateEncodings = intArrayOf(AudioFormat.ENCODING_PCM_16BIT, AudioFormat.ENCODING_PCM_FLOAT)

        for (sr in candidateRates) {
            for (enc in candidateEncodings) {
                val recMinBuf = AudioRecord.getMinBufferSize(sr, AudioFormat.CHANNEL_IN_STEREO, enc)
                val trkMinBuf = AudioTrack.getMinBufferSize(sr, AudioFormat.CHANNEL_OUT_STEREO, enc)
                if (recMinBuf <= 0 || trkMinBuf <= 0) continue

                val bytesPerFrame = if (enc == AudioFormat.ENCODING_PCM_FLOAT) 8 else 4
                val targetFrames = max(2048, (sr * 0.10).toInt())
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
        val framesPerRead = 1024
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
                if (now - lastAnalyzerTick >= 55L && frames >= 128) {
                    lastAnalyzerTick = now
                    latestAnalyzerJson = buildAnalyzerJson(preL, preR, bufL, bufR, frames, usedRate)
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

    private fun buildAnalyzerJson(
        preL: DoubleArray,
        preR: DoubleArray,
        postL: DoubleArray,
        postR: DoubleArray,
        frames: Int,
        sampleRate: Int
    ): String {
        val scopeLen = kotlin.math.min(256, frames)
        val step = (frames.toDouble() / scopeLen).coerceAtLeast(1.0)
        val sb = StringBuilder(4096)
        sb.append("{\"sr\":").append(sampleRate).append(",\"l\":[")
        for (i in 0 until scopeLen) {
            if (i > 0) sb.append(',')
            val idx = (i * step).toInt().coerceIn(0, frames - 1)
            sb.append(String.format(java.util.Locale.US, "%.4f", postL[idx]))
        }
        sb.append("],\"r\":[")
        for (i in 0 until scopeLen) {
            if (i > 0) sb.append(',')
            val idx = (i * step).toInt().coerceIn(0, frames - 1)
            sb.append(String.format(java.util.Locale.US, "%.4f", postR[idx]))
        }
        // Lightweight 64-band log-frequency DFT magnitude (20Hz..20kHz) in dBFS
        val n = kotlin.math.min(256, frames)
        val bands = 64
        val postSpec = FloatArray(bands)
        val preSpec = FloatArray(bands)
        val minLog = kotlin.math.ln(20.0)
        val maxLog = kotlin.math.ln(kotlin.math.min(20000.0, sampleRate * 0.45))
        for (b in 0 until bands) {
            val t = b.toDouble() / (bands - 1)
            val freq = kotlin.math.exp(minLog + t * (maxLog - minLog))
            val w = 2.0 * Math.PI * freq / sampleRate
            var pRe = 0.0; var pIm = 0.0
            var dRe = 0.0; var dIm = 0.0
            for (k in 0 until n) {
                val win = 0.5 * (1.0 - kotlin.math.cos(2.0 * Math.PI * k / (n - 1)))
                val cs = kotlin.math.cos(w * k)
                val sn = kotlin.math.sin(w * k)
                val xPost = 0.5 * (postL[k] + postR[k]) * win
                val xPre = 0.5 * (preL[k] + preR[k]) * win
                pRe += xPost * cs; pIm -= xPost * sn
                dRe += xPre * cs; dIm -= xPre * sn
            }
            val magPost = kotlin.math.sqrt(pRe * pRe + pIm * pIm) / (n * 0.25)
            val magPre = kotlin.math.sqrt(dRe * dRe + dIm * dIm) / (n * 0.25)
            postSpec[b] = (20.0 * kotlin.math.log10(kotlin.math.max(1e-5, magPost))).toFloat().coerceIn(-100f, 6f)
            preSpec[b] = (20.0 * kotlin.math.log10(kotlin.math.max(1e-5, magPre))).toFloat().coerceIn(-100f, 6f)
        }
        sb.append("],\"post\":[")
        for (b in 0 until bands) {
            if (b > 0) sb.append(',')
            sb.append(String.format(java.util.Locale.US, "%.1f", postSpec[b]))
        }
        sb.append("],\"pre\":[")
        for (b in 0 until bands) {
            if (b > 0) sb.append(',')
            sb.append(String.format(java.util.Locale.US, "%.1f", preSpec[b]))
        }
        sb.append("]}")
        return sb.toString()
    }
}
