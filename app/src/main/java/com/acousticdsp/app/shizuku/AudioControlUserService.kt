package com.acousticdsp.app.shizuku

import android.annotation.SuppressLint
import android.media.audiofx.DynamicsProcessing
import android.os.Build
import android.os.IBinder
import kotlin.system.exitProcess

class AudioControlUserService : IAudioControlService.Stub() {
    private var globalDynamics: DynamicsProcessing? = null

    override fun destroy() {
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
            val bandCount = freqs.size.coerceAtMost(32)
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
            dp.setInputGainAllChannelsTo(preGainDb.coerceIn(-24f, 12f))
            val eq = DynamicsProcessing.Eq(true, true, bandCount)
            for (i in 0 until bandCount) {
                val fc = freqs[i].coerceIn(20f, 20000f)
                val g = gains.getOrElse(i) { 0f }.coerceIn(-20f, 20f)
                eq.setBand(i, DynamicsProcessing.EqBand(true, fc, g))
            }
            dp.setPreEqAllChannelsTo(eq)
            dp.enabled = true
            true
        }.getOrElse {
            releaseGlobalEq()
            false
        }
    }

    override fun getServiceDiagnostics(): String {
        return "SDK=${Build.VERSION.SDK_INT}, GlobalEq=${globalDynamics != null}"
    }
}
