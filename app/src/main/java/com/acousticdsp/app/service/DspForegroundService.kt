package com.acousticdsp.app.service

import android.app.*
import android.content.Intent
import android.content.pm.ServiceInfo
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioPlaybackCaptureConfiguration
import android.media.AudioRecord
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.IBinder
import android.os.ParcelFileDescriptor
import android.os.Process
import androidx.core.app.NotificationCompat
import com.acousticdsp.app.MainActivity
import com.acousticdsp.app.dsp.NativeDspBridge
import java.util.concurrent.atomic.AtomicReference
import kotlin.concurrent.thread

class DspForegroundService : Service() {
    companion object {
        const val CHANNEL_ID = "acoustic_dsp_service"
        const val ACTION_START_PIPE_CAPTURE = "com.acousticdsp.app.START_PIPE_CAPTURE"
        const val ACTION_STOP_CAPTURE = "com.acousticdsp.app.STOP_CAPTURE"
        const val EXTRA_RESULT_CODE = "result_code"
        const val EXTRA_RESULT_DATA = "result_data"

        val pendingLoopbackPfd = AtomicReference<ParcelFileDescriptor?>(null)
    }

    private var projection: MediaProjection? = null
    private var audioRecord: AudioRecord? = null
    private var pipePfd: ParcelFileDescriptor? = null
    @Volatile private var capturing = false

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        createChannel()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP_CAPTURE) {
            stopCapture()
            startPlaybackForeground("AcousticDSP 常駐中")
            return START_STICKY
        }

        if (intent?.action == ACTION_START_PIPE_CAPTURE) {
            val pfd = pendingLoopbackPfd.getAndSet(null)
            startPlaybackForeground("AcousticDSP 排他ループバック稼働中")
            if (pfd != null) {
                startPipeCapture(pfd)
            }
            return START_STICKY
        }

        val resultCode = intent?.getIntExtra(EXTRA_RESULT_CODE, Activity.RESULT_CANCELED) ?: Activity.RESULT_CANCELED
        @Suppress("DEPRECATION")
        val resultData: Intent? = intent?.getParcelableExtra(EXTRA_RESULT_DATA)

        if (resultCode == Activity.RESULT_OK && resultData != null) {
            val notif = buildNotification("AcousticDSP 内部音声キャプチャ中")
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(
                    1,
                    notif,
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK or
                        ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION
                )
            } else {
                startForeground(1, notif)
            }
            startProjectionCapture(resultCode, resultData)
        } else {
            startPlaybackForeground("AcousticDSP 常駐中")
        }
        return START_STICKY
    }

    private fun startPlaybackForeground(text: String) {
        val notif = buildNotification(text)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(1, notif, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK)
        } else {
            startForeground(1, notif)
        }
    }

    private fun startPipeCapture(pfd: ParcelFileDescriptor) {
        stopCapture()
        pipePfd = pfd
        capturing = true
        NativeDspBridge.nativeClearCaptureBuffer()

        thread(name = "AcousticDspPipeReader") {
            val input = ParcelFileDescriptor.AutoCloseInputStream(pfd)
            val byteBuf = ByteArray(1024 * 4)
            val floatBuf = FloatArray(1024 * 2)
            var carryBytes = 0
            try {
                while (capturing) {
                    val read = input.read(byteBuf, carryBytes, byteBuf.size - carryBytes)
                    if (read <= 0) break
                    val total = carryBytes + read
                    val aligned = total - (total % 4)
                    val frames = aligned / 4
                    if (frames > 0) {
                        var bIdx = 0
                        var fIdx = 0
                        for (i in 0 until frames) {
                            val lLo = byteBuf[bIdx].toInt() and 0xFF
                            val lHi = byteBuf[bIdx + 1].toInt()
                            val rLo = byteBuf[bIdx + 2].toInt() and 0xFF
                            val rHi = byteBuf[bIdx + 3].toInt()
                            floatBuf[fIdx++] = ((lHi shl 8) or lLo).toShort() / 32768f
                            floatBuf[fIdx++] = ((rHi shl 8) or rLo).toShort() / 32768f
                            bIdx += 4
                        }
                        NativeDspBridge.nativePushCaptureFrames(floatBuf, frames)
                    }
                    carryBytes = total - aligned
                    if (carryBytes > 0) {
                        System.arraycopy(byteBuf, aligned, byteBuf, 0, carryBytes)
                    }
                }
            } catch (_: Throwable) {
            } finally {
                runCatching { input.close() }
                NativeDspBridge.nativeClearCaptureBuffer()
            }
        }
    }

    private fun startProjectionCapture(resultCode: Int, data: Intent) {
        stopCapture()
        val mpm = getSystemService(MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
        projection = mpm.getMediaProjection(resultCode, data) ?: return
        val cfg = AudioPlaybackCaptureConfiguration.Builder(projection!!)
            .addMatchingUsage(AudioAttributes.USAGE_MEDIA)
            .addMatchingUsage(AudioAttributes.USAGE_GAME)
            .excludeUid(Process.myUid())
            .build()
        val sr = NativeDspBridge.nativeGetSampleRate().takeIf { it > 0 } ?: 48000
        val format = AudioFormat.Builder()
            .setEncoding(AudioFormat.ENCODING_PCM_FLOAT)
            .setSampleRate(sr)
            .setChannelMask(AudioFormat.CHANNEL_IN_STEREO)
            .build()
        val minBuf = AudioRecord.getMinBufferSize(sr, AudioFormat.CHANNEL_IN_STEREO, AudioFormat.ENCODING_PCM_FLOAT)
        val rec = AudioRecord.Builder()
            .setAudioFormat(format)
            .setBufferSizeInBytes(minBuf.coerceAtLeast(4096) * 2)
            .setAudioPlaybackCaptureConfig(cfg)
            .build()
        audioRecord = rec
        capturing = true
        NativeDspBridge.nativeClearCaptureBuffer()
        rec.startRecording()

        thread(name = "AcousticDspCapture") {
            val buf = FloatArray(512 * 2)
            try {
                while (capturing) {
                    val read = rec.read(buf, 0, buf.size, AudioRecord.READ_BLOCKING)
                    if (read > 0) {
                        NativeDspBridge.nativePushCaptureFrames(buf, read / 2)
                    } else if (read < 0) {
                        break
                    }
                }
            } finally {
                NativeDspBridge.nativeClearCaptureBuffer()
            }
        }
    }

    private fun stopCapture() {
        capturing = false
        runCatching { pipePfd?.close() }
        pipePfd = null
        runCatching { audioRecord?.stop(); audioRecord?.release() }
        runCatching { projection?.stop() }
        audioRecord = null
        projection = null
        NativeDspBridge.nativeClearCaptureBuffer()
    }

    override fun onDestroy() {
        stopCapture()
        super.onDestroy()
    }

    private fun createChannel() {
        val nm = getSystemService(NotificationManager::class.java)
        val ch = NotificationChannel(CHANNEL_ID, "AcousticDSP Service", NotificationManager.IMPORTANCE_LOW)
        nm.createNotificationChannel(ch)
    }

    private fun buildNotification(content: String): Notification {
        val pi = PendingIntent.getActivity(
            this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE
        )
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.ic_media_play)
            .setContentTitle("AcousticDSP")
            .setContentText(content)
            .setContentIntent(pi)
            .setOngoing(true)
            .build()
    }
}
