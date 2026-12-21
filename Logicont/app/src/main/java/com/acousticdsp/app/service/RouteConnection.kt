package com.acousticdsp.app.service

import android.content.*
import android.media.*
import android.os.*
import com.acousticdsp.app.BuildConfig
import com.acousticdsp.app.shizuku.*
import rikka.shizuku.Shizuku
import kotlin.concurrent.thread

internal class RouteConnection(
    val rate: Int, private val bufferMs: Int,
    private val progress: (String) -> Unit,
    private val ready: (AudioTrack, Boolean, ParcelFileDescriptor.AutoCloseInputStream) -> Unit,
    private val failed: (String) -> Unit
) : ServiceConnection {
    companion object {
        // Keep bind/unbind ordered even when the user retries immediately.
        private val bindings = java.util.concurrent.Executors.newSingleThreadExecutor()
    }
    private val main = Handler(Looper.getMainLooper())
    private val lease = Binder()
    private val args = Shizuku.UserServiceArgs(ComponentName(BuildConfig.APPLICATION_ID, RouteInputService::class.java.name))
        .daemon(false).processNameSuffix("route_input").tag("LogicontRouteInput").version(BuildConfig.VERSION_CODE)
    @Volatile private var closed = false
    @Volatile private var remote: IRouteInput? = null
    private var stream: ParcelFileDescriptor.AutoCloseInputStream? = null
    private val dead = Shizuku.OnBinderDeadListener { fail("Shizuku切断") }
    private var step = "1/4 サービス起動"
    private val timeout = Runnable { if (!closed) failed("$step で12秒以内に応答がありません") }
    private fun step(label: String) {
        main.post {
            if (!closed) {
                step = label
                progress(label)
            }
        }
    }

    private val checkAccess = object : Runnable {
        override fun run() {
            if (closed) return
            thread(name = "Logicont access") {
                if (!ShizukuPermissionHelper.isReadyAndGranted() || remote?.asBinder()?.isBinderAlive != true) {
                    fail("Shizuku権限または接続が失われました")
                } else if (!closed) main.postDelayed(this, 3000)
            }
        }
    }

    private fun fail(message: String) {
        main.post { if (!closed) failed(message) }
    }

    fun connect() {
        Shizuku.addBinderDeadListener(dead)
        main.postDelayed(timeout, 12000)
        bindings.execute {
            if (!closed) try {
                Shizuku.bindUserService(args, this)
            } catch (e: Exception) { fail("起動失敗 $e") }
        }
    }

    override fun onServiceDisconnected(name: ComponentName) = fail("音声サービス切断")

    override fun onServiceConnected(name: ComponentName, binder: IBinder) {
        if (closed || remote != null) return
        val api = IRouteInput.Stub.asInterface(binder)
        remote = api
        thread(name = "Logicont route setup") {
            val errors = mutableListOf<String>()
            step("2/4 出力準備")
            for (enc in listOf(AudioFormat.ENCODING_PCM_FLOAT, AudioFormat.ENCODING_PCM_16BIT)) {
                if (closed) return@thread
                val floating = enc == AudioFormat.ENCODING_PCM_FLOAT
                val mask = AudioFormat.CHANNEL_OUT_STEREO
                val label = if (floating) "32f" else "16bit"
                var phase = "出力準備"
                step("2/4 出力準備 $label")
                var pending: AudioTrack? = null
                try {
                    val min = AudioTrack.getMinBufferSize(rate, mask, enc)
                    check(min > 0) { "AudioTrack buffer $min" }
                    val track = AudioTrack.Builder()
                        .setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA)
                            .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
                            .setAllowedCapturePolicy(AudioAttributes.ALLOW_CAPTURE_BY_NONE).build())
                        .setAudioFormat(AudioFormat.Builder().setChannelMask(mask).setEncoding(enc).setSampleRate(rate).build())
                        .setBufferSizeInBytes(maxOf(min * 2, (rate * bufferMs / 1000) * if (floating) 8 else 4))
                        .build()
                    pending = track
                    check(track.state == AudioTrack.STATE_INITIALIZED)
                    if (closed) { track.release(); return@thread }
                    phase = "経路登録"
                    step("3/4 経路登録 $label")
                    val pipe = ParcelFileDescriptor.AutoCloseInputStream(api.open(lease, rate, enc))
                    main.post {
                        main.removeCallbacks(timeout)
                        if (closed) {
                            pipe.close()
                            track.release()
                        } else {
                            stream = pipe
                            main.postDelayed(checkAccess, 3000)
                            ready(track, floating, pipe)
                        }
                    }
                    return@thread
                } catch (e: Exception) {
                    pending?.release()
                    errors += "$label / $phase\n" + e.toString().take(550)
                }
            }
            fail(errors.joinToString("\n").ifEmpty { "出力形式が非対応です" })
        }
    }

    fun close() {
        if (closed) return
        closed = true
        main.removeCallbacks(checkAccess)
        main.removeCallbacks(timeout)
        Shizuku.removeBinderDeadListener(dead)

        // Remove this binding before another start can reuse the same Shizuku tag.
        thread(name = "Logicont pipe close") { runCatching { stream?.close() } }
        bindings.execute {
            runCatching { Shizuku.unbindUserService(args, this, true) }
        }
    }
}
