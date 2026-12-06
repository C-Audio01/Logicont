package com.acousticdsp.app.shizuku

import android.annotation.SuppressLint
import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.audiofx.DynamicsProcessing
import android.os.Build
import android.os.IBinder
import android.os.ParcelFileDescriptor
import com.acousticdsp.app.dsp.BiquadResponseMath
import com.acousticdsp.app.model.EqBand
import org.lsposed.hiddenapibypass.HiddenApiBypass
import kotlin.concurrent.thread
import kotlin.math.pow
import kotlin.math.sqrt
import kotlin.system.exitProcess

class AudioControlUserService() : IAudioControlService.Stub() {
    private var serviceContext: Context? = null
    private var globalDynamics: DynamicsProcessing? = null
    private var activePolicy: Any? = null
    private var loopbackRecord: AudioRecord? = null
    private var loopbackWriteStream: ParcelFileDescriptor.AutoCloseOutputStream? = null
    @Volatile private var loopbackActive = false
    @Volatile private var lastNote = "Ready"

    constructor(context: Context) : this() {
        serviceContext = context
    }

    init {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            runCatching { HiddenApiBypass.addHiddenApiExemptions("L") }
        }
    }

    @SuppressLint("PrivateApi")
    private fun resolveContext(): Context? {
        serviceContext?.let { return it }
        return runCatching {
            val atClass = Class.forName("android.app.ActivityThread")
            val current = atClass.getMethod("currentActivityThread").invoke(null)
                ?: atClass.getMethod("systemMain").invoke(null)
            atClass.getMethod("getSystemContext").invoke(current) as? Context
        }.getOrNull()
    }

    override fun destroy() {
        stopLoopbackCapture()
        releaseGlobalEq()
        exitProcess(0)
    }

    private fun releaseGlobalEq() {
        runCatching {
            globalDynamics?.enabled = false
            globalDynamics?.release()
        }
        globalDynamics = null
    }

    override fun listActiveAudioSessions(): IntArray = intArrayOf(0)

    @SuppressLint("PrivateApi")
    override fun setPackageCaptureAllowed(packageName: String?, allowed: Boolean): Boolean {
        if (packageName.isNullOrBlank()) return false
        return runCatching {
            val smClass = Class.forName("android.os.ServiceManager")
            val getService = smClass.getMethod("getService", String::class.java)
            val binder = getService.invoke(null, "media.audio_policy") as? IBinder ?: return false
            val stubClass = Class.forName("android.media.IAudioPolicyService\$Stub")
            val service = stubClass.getMethod("asInterface", IBinder::class.java).invoke(null, binder) ?: return false
            val policyVal = if (allowed) 1 else 2
            val method = service.javaClass.methods.firstOrNull {
                it.name == "setAllowedCapturePolicy" && it.parameterTypes.size >= 2
            } ?: return false
            if (method.parameterTypes.size == 2) {
                method.invoke(service, packageName, policyVal)
            } else {
                method.invoke(service, 0, policyVal)
            }
            true
        }.getOrDefault(false)
    }

    override fun attachGlobalEq(
        enabled: Boolean,
        preGainDb: Float,
        freqs: FloatArray?,
        gains: FloatArray?,
        qs: FloatArray?
    ): Boolean {
        if (!enabled || freqs == null || gains == null || qs == null || freqs.isEmpty()) {
            releaseGlobalEq()
            return true
        }
        return runCatching {
            val bandCount = 32
            if (globalDynamics == null) {
                val cfg = DynamicsProcessing.Config.Builder(
                    DynamicsProcessing.VARIANT_FAVOR_FREQUENCY_RESOLUTION,
                    2,
                    true, bandCount,
                    false, 0,
                    false, 0,
                    false
                ).build()
                globalDynamics = DynamicsProcessing(0, 0, cfg)
            }
            val dp = globalDynamics ?: return false
            val bands = freqs.indices.map { i ->
                EqBand(
                    id = "b$i",
                    freqHz = freqs[i].coerceIn(20f, 20000f),
                    gainDb = gains.getOrElse(i) { 0f }.coerceIn(-20f, 20f),
                    q = qs.getOrElse(i) { 1.41f }.coerceIn(0.1f, 10f)
                )
            }
            dp.setInputGainAllChannelsTo(preGainDb.coerceIn(-24f, 12f))
            val eq = DynamicsProcessing.Eq(true, true, bandCount)
            val minF = 24.0
            val maxF = 20000.0
            var prevEdge = 20.0
            for (i in 0 until bandCount) {
                val upperEdge = minF * (maxF / minF).pow(i.toDouble() / (bandCount - 1))
                val center = sqrt(prevEdge * upperEdge).toFloat()
                val resp = BiquadResponseMath.computeTotalResponseDb(center, 0f, bands, 48000)
                    .coerceIn(-20f, 20f)
                eq.setBand(i, DynamicsProcessing.EqBand(true, upperEdge.toFloat(), resp))
                prevEdge = upperEdge
            }
            dp.setPreEqAllChannelsTo(eq)
            dp.enabled = true
            lastNote = "GlobalEq active (32-band)"
            true
        }.getOrElse {
            lastNote = "GlobalEq err: ${it.javaClass.simpleName}"
            releaseGlobalEq()
            false
        }
    }

    @SuppressLint("PrivateApi")
    override fun startLoopbackCapture(appUid: Int, sampleRateHz: Int): ParcelFileDescriptor? {
        stopLoopbackCapture()
        val ctx = resolveContext()
        if (ctx == null) {
            lastNote = "Loopback failed: Context null"
            return null
        }
        val am = ctx.getSystemService(Context.AUDIO_SERVICE) as? AudioManager
        if (am == null) {
            lastNote = "Loopback failed: AudioManager null"
            return null
        }

        return runCatching {
            val sr = if (sampleRateHz == 96000) 96000 else 48000
            val ruleBuilderClass = Class.forName("android.media.audiopolicy.AudioMixingRule\$Builder")
            val ruleClass = Class.forName("android.media.audiopolicy.AudioMixingRule")
            val mixBuilderClass = Class.forName("android.media.audiopolicy.AudioMix\$Builder")
            val mixClass = Class.forName("android.media.audiopolicy.AudioMix")
            val policyBuilderClass = Class.forName("android.media.audiopolicy.AudioPolicy\$Builder")
            val policyClass = Class.forName("android.media.audiopolicy.AudioPolicy")

            val ruleMatchUsage = 1 // RULE_MATCH_ATTRIBUTE_USAGE
            val ruleMatchUid = 4   // RULE_MATCH_UID
            val routeFlagLoopback = 2 // ROUTE_FLAG_LOOP_BACK (exclusive, no dry render)

            val ruleBuilder = ruleBuilderClass.getConstructor().newInstance()
            val addRule = ruleBuilderClass.getMethod("addRule", AudioAttributes::class.java, Int::class.javaPrimitiveType)
            for (usage in intArrayOf(AudioAttributes.USAGE_MEDIA, AudioAttributes.USAGE_GAME, AudioAttributes.USAGE_UNKNOWN)) {
                val attrs = AudioAttributes.Builder().setUsage(usage).build()
                addRule.invoke(ruleBuilder, attrs, ruleMatchUsage)
            }
            val excludeMixRule = ruleBuilderClass.getMethod("excludeMixRule", Int::class.javaPrimitiveType, Any::class.java)
            excludeMixRule.invoke(ruleBuilder, ruleMatchUid, Integer.valueOf(appUid))
            runCatching {
                val allowPriv = ruleBuilderClass.getMethod("allowPrivilegedPlaybackCapture", Boolean::class.javaPrimitiveType)
                allowPriv.invoke(ruleBuilder, true)
            }
            val mixingRule = ruleBuilderClass.getMethod("build").invoke(ruleBuilder)!!

            val audioFormat = AudioFormat.Builder()
                .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                .setSampleRate(sr)
                .setChannelMask(AudioFormat.CHANNEL_OUT_STEREO)
                .build()

            val mixBuilder = mixBuilderClass.getConstructor(ruleClass).newInstance(mixingRule)
            mixBuilderClass.getMethod("setFormat", AudioFormat::class.java).invoke(mixBuilder, audioFormat)
            mixBuilderClass.getMethod("setRouteFlags", Int::class.javaPrimitiveType).invoke(mixBuilder, routeFlagLoopback)
            val audioMix = mixBuilderClass.getMethod("build").invoke(mixBuilder)!!

            val policyBuilder = policyBuilderClass.getConstructor(Context::class.java).newInstance(ctx)
            policyBuilderClass.getMethod("addMix", mixClass).invoke(policyBuilder, audioMix)
            val policy = policyBuilderClass.getMethod("build").invoke(policyBuilder)!!

            val registerMethod = AudioManager::class.java.getMethod("registerAudioPolicy", policyClass)
            val res = registerMethod.invoke(am, policy) as Int
            if (res != 0) {
                lastNote = "registerAudioPolicy denied ($res)"
                return null
            }
            activePolicy = policy

            val createSink = policyClass.getMethod("createAudioRecordSink", mixClass)
            val rec = createSink.invoke(policy, audioMix) as? AudioRecord
            if (rec == null || rec.state != AudioRecord.STATE_INITIALIZED) {
                lastNote = "createAudioRecordSink failed"
                stopLoopbackCapture()
                return null
            }
            loopbackRecord = rec

            val pipe = ParcelFileDescriptor.createPipe()
            val outStream = ParcelFileDescriptor.AutoCloseOutputStream(pipe[1])
            loopbackWriteStream = outStream
            loopbackActive = true
            rec.startRecording()
            lastNote = "Exclusive Loopback OK (${sr}Hz, uid!= $appUid)"

            thread(name = "ShizukuLoopbackWriter") {
                val buf = ByteArray(1024 * 4) // 1024 stereo PCM16 frames
                try {
                    while (loopbackActive) {
                        val read = rec.read(buf, 0, buf.size, AudioRecord.READ_BLOCKING)
                        if (read > 0) {
                            outStream.write(buf, 0, read)
                        } else if (read < 0) {
                            break
                        }
                    }
                } catch (_: Throwable) {
                } finally {
                    runCatching { outStream.close() }
                }
            }
            pipe[0]
        }.getOrElse {
            lastNote = "Loopback err: ${it.cause?.message ?: it.message ?: it.javaClass.simpleName}"
            stopLoopbackCapture()
            null
        }
    }

    @SuppressLint("PrivateApi")
    override fun stopLoopbackCapture() {
        loopbackActive = false
        runCatching { loopbackRecord?.stop() }
        runCatching { loopbackRecord?.release() }
        loopbackRecord = null
        runCatching { loopbackWriteStream?.close() }
        loopbackWriteStream = null
        val pol = activePolicy
        activePolicy = null
        if (pol != null) {
            runCatching {
                val ctx = resolveContext()
                val am = ctx?.getSystemService(Context.AUDIO_SERVICE) as? AudioManager
                val policyClass = Class.forName("android.media.audiopolicy.AudioPolicy")
                am?.javaClass?.getMethod("unregisterAudioPolicy", policyClass)?.invoke(am, pol)
            }
        }
    }

    override fun getServiceDiagnostics(): String {
        return "SDK=${Build.VERSION.SDK_INT}, GlobalEq=${globalDynamics != null}, $lastNote"
    }
}
