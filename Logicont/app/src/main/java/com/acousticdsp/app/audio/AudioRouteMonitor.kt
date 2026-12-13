package com.acousticdsp.app.audio

import android.content.Context
import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.os.Build
import android.os.Handler
import android.os.Looper

class AudioRouteMonitor(
    context: Context,
    private val onRouteChanged: () -> Unit
) {
    data class RouteInfo(
        val label: String,
        val sampleRateHz: Int
    )

    private val audioManager =
        context.applicationContext.getSystemService(Context.AUDIO_SERVICE) as AudioManager
    private val mainHandler = Handler(Looper.getMainLooper())
    private var registered = false

    private val deviceCallback = object : AudioDeviceCallback() {
        override fun onAudioDevicesAdded(addedDevices: Array<out AudioDeviceInfo>?) {
            onRouteChanged()
        }

        override fun onAudioDevicesRemoved(removedDevices: Array<out AudioDeviceInfo>?) {
            onRouteChanged()
        }
    }

    fun start() {
        if (registered) return
        registered = true
        audioManager.registerAudioDeviceCallback(deviceCallback, mainHandler)
    }

    fun stop() {
        if (!registered) return
        registered = false
        audioManager.unregisterAudioDeviceCallback(deviceCallback)
    }

    fun getCurrentRouteInfo(activeServiceSampleRateHz: Int?): RouteInfo {
        val outputs = audioManager.getDevices(AudioManager.GET_DEVICES_OUTPUTS)
        val preferred = pickPreferredOutput(outputs)
        val label = formatDeviceLabel(preferred)
        val hwSr = audioManager.getProperty(AudioManager.PROPERTY_OUTPUT_SAMPLE_RATE)?.toIntOrNull()
        val devMaxSr = preferred?.sampleRates?.maxOrNull()
        val sr = activeServiceSampleRateHz ?: hwSr ?: devMaxSr ?: DspStateStore.currentSettings.sampleRateHz
        return RouteInfo(label = label, sampleRateHz = sr)
    }

    fun getHardwareOutputSampleRate(): Int {
        val hwSr = audioManager.getProperty(AudioManager.PROPERTY_OUTPUT_SAMPLE_RATE)?.toIntOrNull()
        if (hwSr != null && hwSr >= 44100) return hwSr
        return 48000
    }

    private fun pickPreferredOutput(outputs: Array<AudioDeviceInfo>): AudioDeviceInfo? {
        if (outputs.isEmpty()) return null
        fun priorityOf(d: AudioDeviceInfo): Int {
            val t = d.type
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && t == AudioDeviceInfo.TYPE_USB_HEADSET) return 100
            if (t == AudioDeviceInfo.TYPE_USB_DEVICE || t == AudioDeviceInfo.TYPE_USB_ACCESSORY) return 95
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
                (t == AudioDeviceInfo.TYPE_BLE_HEADSET || t == AudioDeviceInfo.TYPE_BLE_SPEAKER)
            ) return 90
            if (t == AudioDeviceInfo.TYPE_BLUETOOTH_A2DP) return 85
            if (t == AudioDeviceInfo.TYPE_WIRED_HEADPHONES || t == AudioDeviceInfo.TYPE_WIRED_HEADSET) return 80
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && t == AudioDeviceInfo.TYPE_HDMI_EARC) return 75
            if (t == AudioDeviceInfo.TYPE_HDMI || t == AudioDeviceInfo.TYPE_HDMI_ARC) return 70
            if (t == AudioDeviceInfo.TYPE_LINE_ANALOG || t == AudioDeviceInfo.TYPE_LINE_DIGITAL) return 65
            if (t == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER) return 20
            return 10
        }
        return outputs.maxByOrNull { priorityOf(it) }
    }

    private fun formatDeviceLabel(device: AudioDeviceInfo?): String {
        if (device == null) return "Android Audio"
        val product = device.productName?.toString()?.trim().orEmpty()
        val t = device.type
        val base = when {
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && t == AudioDeviceInfo.TYPE_USB_HEADSET -> "USB Audio"
            t == AudioDeviceInfo.TYPE_USB_DEVICE || t == AudioDeviceInfo.TYPE_USB_ACCESSORY -> "USB DAC"
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
                (t == AudioDeviceInfo.TYPE_BLE_HEADSET || t == AudioDeviceInfo.TYPE_BLE_SPEAKER) -> "LE Audio"
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
                t == AudioDeviceInfo.TYPE_BLE_BROADCAST -> "Auracast"
            t == AudioDeviceInfo.TYPE_BLUETOOTH_A2DP -> "Bluetooth"
            t == AudioDeviceInfo.TYPE_WIRED_HEADPHONES || t == AudioDeviceInfo.TYPE_WIRED_HEADSET -> "有線イヤホン"
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && t == AudioDeviceInfo.TYPE_HDMI_EARC -> "HDMI eARC"
            t == AudioDeviceInfo.TYPE_HDMI || t == AudioDeviceInfo.TYPE_HDMI_ARC -> "HDMI"
            t == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER -> "内蔵スピーカー"
            else -> "Android Audio"
        }
        return if (product.isNotEmpty() && !product.equals(Build.MODEL, ignoreCase = true) && t != AudioDeviceInfo.TYPE_BUILTIN_SPEAKER) {
            product
        } else {
            base
        }
    }
}
