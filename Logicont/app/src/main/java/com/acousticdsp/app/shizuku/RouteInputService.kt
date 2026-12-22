package com.acousticdsp.app.shizuku

import android.content.Context
import android.content.ContextWrapper
import android.content.AttributionSource
import android.media.*
import android.os.*
import androidx.annotation.Keep
import com.acousticdsp.app.BuildConfig
import java.nio.ByteBuffer
import kotlin.concurrent.thread
import kotlin.system.exitProcess

/** Only the audio source lives in the Shizuku process. No DSP state or files cross Binder. */
@Keep
class RouteInputService @JvmOverloads constructor(private val supplied: Context? = null) : IRouteInput.Stub() {
    // Shizuku can instantiate a UserService without an application Context.
    private val context: Context by lazy {
        val base = supplied ?: run {
            val type = Class.forName("android.app.ActivityThread")
            val current = type.getMethod("currentActivityThread").invoke(null)
                ?: type.getMethod("systemMain").invoke(null)
            type.getMethod("getSystemContext").invoke(current) as Context
        }
        val uid = Process.myUid()
        if (uid != 2000) return@lazy base
        val pkg = base.createPackageContext("com.android.shell", 0)
        check(pkg.applicationInfo.uid == uid) { "Shizuku実行元のUIDが一致しません" }
        // A package context inherited from the launcher may refer to a different process.
        // Attribute the request only to the verified service process itself.
        val identity = AttributionSource.Builder(uid).setPackageName(pkg.packageName)
        if (Build.VERSION.SDK_INT >= 34) identity.setPid(Process.myPid())
        if (Build.VERSION.SDK_INT >= 35) identity.setDeviceId(pkg.deviceId)
        val caller = identity.build()
        object : ContextWrapper(pkg) {
            override fun getAttributionSource() = caller
            override fun getOpPackageName() = pkg.packageName
            override fun getApplicationContext(): Context = this
        }
    }
    private val clientUid by lazy {
        context.packageManager.getApplicationInfo(BuildConfig.APPLICATION_ID, 0).uid
    }
    // Binder pool threads do not provide a Looper. Keep policy callbacks on a
    // dedicated thread, independent of the UI and of the blocking PCM reader.
    private val events by lazy { HandlerThread("Logicont policy").apply { start() } }
    private var active: Stream? = null

    override fun destroy() {
        // A blocked platform registration must not keep an orphaned policy alive.
        thread(isDaemon = true) { Thread.sleep(1500); exitProcess(1) }
        synchronized(this) { active?.release() }
        exitProcess(0)
    }

    private fun verifyCaller() {
        val caller = Binder.getCallingUid()
        val identity = Binder.clearCallingIdentity()
        try {
            val uid = try { clientUid } catch (e: Exception) {
                throw IllegalStateException("サービス初期化 " + (e.cause ?: e).toString().take(350))
            }
            check(caller == uid) { "Logicont UID mismatch" }
        }
        finally { Binder.restoreCallingIdentity(identity) }
    }

    @Synchronized override fun closeInput() {
        verifyCaller()
        active?.release()
    }

    @Synchronized override fun open(owner: IBinder, rate: Int, encoding: Int): ParcelFileDescriptor {
        verifyCaller()
        require(rate in 8000..384000 && encoding in listOf(AudioFormat.ENCODING_PCM_FLOAT, AudioFormat.ENCODING_PCM_16BIT))
        check(active == null)
        val identity = Binder.clearCallingIdentity()
        try {
            val stream = Stream(owner)
            active = stream
            return try {
                owner.linkToDeath(stream, 0)
                stream.start(rate, encoding)
            } catch (e: Throwable) {
                stream.release()
                val code = if (stream.phase.startsWith("入力")) audioErrorCode() else ""
                throw IllegalStateException(stream.phase + " " + (e.cause ?: e).toString().take(240) + code)
            }
        } finally {
            Binder.restoreCallingIdentity(identity)
        }
    }

    // AudioRecord.Builder hides the native status code. Read only the most recent
    // AudioRecord error of this process, returning a number and no log contents.
    private fun audioErrorCode(): String = runCatching {
        val cmd = ProcessBuilder("/system/bin/logcat", "-b", "main", "-d", "--pid=" + Process.myPid(),
            "-t", "4", "-v", "raw", "android.media.AudioRecord:E", "*:S").start()
        try {
            if (!cmd.waitFor(350, java.util.concurrent.TimeUnit.MILLISECONDS)) return@runCatching ""
            val text = cmd.inputStream.bufferedReader().use { it.readText() }
            val status = Regex("Error code (-?[0-9]+) when initializing native AudioRecord")
                .findAll(text).lastOrNull()?.groupValues?.get(1)
            if (status == null) "" else " (最終AudioRecordエラー $status)"
        } finally { cmd.destroy() }
    }.getOrDefault("")

    private inner class Stream(val owner: IBinder) : IBinder.DeathRecipient {
        var phase = "接続元確認"
        private var policy: Any? = null
        private var record: AudioRecord? = null
        private var output: ParcelFileDescriptor.AutoCloseOutputStream? = null
        @Volatile private var closed = false

        override fun binderDied() = synchronized(this@RouteInputService) { release() }

        fun release() {
            if (closed) return
            closed = true
            if (active === this) active = null
            runCatching { owner.unlinkToDeath(this, 0) }
            runCatching { output?.close() }
            runCatching { record?.stop() }
            runCatching { record?.release() }
            policy?.let { p ->
                // Do not leave a live process holding a failed route.
                try {
                    AudioManager::class.java.getMethod("unregisterAudioPolicy", p.javaClass)
                        .invoke(context.getSystemService(AudioManager::class.java), p)
                } catch (_: Throwable) { exitProcess(1) }
            }
        }

        fun start(rate: Int, encoding: Int): ParcelFileDescriptor {
            phase = "音声ルール作成"
            val rule = Class.forName("android.media.audiopolicy.AudioMixingRule")
            val mix = Class.forName("android.media.audiopolicy.AudioMix")
            val policyType = Class.forName("android.media.audiopolicy.AudioPolicy")
            val intType = Integer.TYPE
            fun builder(type: Class<*>) = Class.forName(type.name + "$" + "Builder")
            fun build(b: Any) = b.javaClass.getMethod("build").invoke(b)!!
            val rules = builder(rule).getConstructor().newInstance()
            val include = rules.javaClass.getMethod("addRule", AudioAttributes::class.java, intType)
            val usageRule = rule.getField("RULE_MATCH_ATTRIBUTE_USAGE").getInt(null)
            for (usage in listOf(AudioAttributes.USAGE_MEDIA, AudioAttributes.USAGE_GAME, AudioAttributes.USAGE_UNKNOWN)) {
                include.invoke(rules, AudioAttributes.Builder().setUsage(usage).build(), usageRule)
            }
            val exclude = rules.javaClass.getMethod("excludeMixRule", intType, Any::class.java)
            val uidRule = rule.getField("RULE_MATCH_UID").getInt(null)
            for (uid in setOf(clientUid, Process.myUid())) exclude.invoke(rules, uidRule, uid)
            val format = AudioFormat.Builder().setSampleRate(rate).setEncoding(encoding)
                .setChannelMask(AudioFormat.CHANNEL_OUT_STEREO).build()
            val mb = builder(mix).getConstructor(rule).newInstance(build(rules))
            mb.javaClass.getMethod("setFormat", AudioFormat::class.java).invoke(mb, format)
            mb.javaClass.getMethod("setRouteFlags", intType).invoke(mb, mix.getField("ROUTE_FLAG_LOOP_BACK").getInt(null))
            val route = build(mb)
            phase = "AudioPolicy作成"
            val pb = builder(policyType).getConstructor(Context::class.java).newInstance(context)
            pb.javaClass.getMethod("setLooper", Looper::class.java).invoke(pb, events.looper)
            pb.javaClass.getMethod("addMix", mix).invoke(pb, route)
            val p = build(pb)
            phase = "AudioPolicy登録"
            // Android's instance method delegates to this static entry point.
            // The UserService may have no Application-backed AudioManager.
            val registration = runCatching {
                AudioManager::class.java.getDeclaredMethod("registerAudioPolicyStatic", policyType)
                    .apply { isAccessible = true }
            }.getOrNull()
            val result = if (registration != null) registration.invoke(null, p)
                else AudioManager::class.java.getMethod("registerAudioPolicy", policyType)
                    .invoke(context.getSystemService(AudioManager::class.java), p)
            check(result == 0) { "AudioPolicy registration: $result" }
            policy = p
            phase = "音声入力の作成"
            fun begin(input: AudioRecord): AudioRecord {
                record = input
                check(input.state == AudioRecord.STATE_INITIALIZED && input.sampleRate == rate &&
                    input.channelCount == 2 && input.audioFormat == encoding) { "音声形式が一致しません" }
                phase = "入力開始"
                input.startRecording()
                check(input.recordingState == AudioRecord.RECORDSTATE_RECORDING)
                return input
            }
            fun contextInput(): AudioRecord {
                val address = mix.getMethod("getRegistration").invoke(route) as String
                check(address.isNotBlank())
                val attrs = AudioAttributes.Builder()
                attrs.javaClass.getMethod("setInternalCapturePreset", intType)
                    .invoke(attrs, MediaRecorder.AudioSource.REMOTE_SUBMIX)
                val tag = attrs.javaClass.getMethod("addTag", String::class.java)
                tag.invoke(attrs, "addr=$address")
                tag.invoke(attrs, AudioRecord::class.java.getField("SUBMIX_FIXED_VOLUME").get(null))
                val builder = AudioRecord.Builder().setContext(context)
                builder.javaClass.getMethod("setAudioAttributes", AudioAttributes::class.java)
                    .invoke(builder, attrs.build())
                val min = AudioRecord.getMinBufferSize(rate, AudioFormat.CHANNEL_IN_STEREO, encoding)
                check(min > 0)
                val frameBytes = if (encoding == AudioFormat.ENCODING_PCM_FLOAT) 8 else 4
                val buffer = maxOf(min * 2, (rate / 100) * 4 * frameBytes)
                phase = "入力作成 uid=${Process.myUid()} rate=$rate buffer=$buffer"
                return builder.setAudioFormat(AudioFormat.Builder().setSampleRate(rate)
                    .setEncoding(encoding).setChannelMask(AudioFormat.CHANNEL_IN_STEREO).build())
                    .setBufferSizeInBytes(buffer).build()
            }

            // Android 17 also exposes a policy-managed sink that accepts an explicit
            // context. Prefer it so the OS owns the mix tags and captor lifecycle.
            val withBuilder = if (Build.VERSION.SDK_INT >= 37) try {
                policyType.getMethod("createAudioRecordSink", mix, AudioRecord.Builder::class.java)
            } catch (_: NoSuchMethodException) { null } else null
            val input = try {
                if (withBuilder == null) begin(contextInput()) else {
                    phase = "Android 17 入力作成"
                    val min = AudioRecord.getMinBufferSize(rate, AudioFormat.CHANNEL_IN_STEREO, encoding)
                    check(min > 0)
                    val request = AudioRecord.Builder().setContext(context).setBufferSizeInBytes(min)
                    begin(withBuilder.invoke(p, route, request) as AudioRecord)
                }
            } catch (e: Exception) {
                val first = e.cause ?: e
                if (first is SecurityException) throw first
                runCatching { record?.stop() }
                record?.release()
                record = null
                val previous = "$phase ($first)"
                if (withBuilder == null) {
                    phase = "$previous / 既定入力"
                    begin(policyType.getMethod("createAudioRecordSink", mix).invoke(p, route) as AudioRecord)
                } else {
                    try { begin(contextInput()) } catch (second: Exception) {
                        phase = "$previous / $phase"
                        throw second
                    }
                }
            }
            val pipe = ParcelFileDescriptor.createPipe()
            val sink = ParcelFileDescriptor.AutoCloseOutputStream(pipe[1])
            output = sink
            try {
                thread(name = "Logicont source") {
                    try {
                        Process.setThreadPriority(Process.THREAD_PRIORITY_AUDIO)
                        val bytes = ByteArray((rate / 100) * if (encoding == AudioFormat.ENCODING_PCM_FLOAT) 8 else 4)
                        val block = ByteBuffer.allocateDirect(bytes.size)
                        while (!closed) {
                            val count = input.read(block, bytes.size, AudioRecord.READ_BLOCKING)
                            if (count <= 0) break
                            block.rewind()
                            block.get(bytes, 0, count)
                            sink.write(bytes, 0, count)
                        }
                    } catch (_: Exception) {
                        // Closing the pipe on either side interrupts streaming.
                    } finally { synchronized(this@RouteInputService) { release() } }
                }
                return pipe[0]
            } catch (e: Throwable) {
                pipe[0].close()
                throw e
            }
        }
    }
}
