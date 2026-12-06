package com.acousticdsp.app.shizuku

import android.content.ComponentName
import android.content.Context
import android.content.ServiceConnection
import android.content.pm.PackageManager
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.os.IBinder
import android.os.ParcelFileDescriptor
import android.os.Process
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import rikka.shizuku.Shizuku

data class ShizukuStatus(
    val binderAlive: Boolean = false,
    val permissionGranted: Boolean = false,
    val serviceBound: Boolean = false,
    val diagnostics: String = ""
) {
    val isConnected: Boolean get() = binderAlive && permissionGranted
}

class ShizukuAudioController(private val context: Context) {
    private val _status = MutableStateFlow(ShizukuStatus())
    val status: StateFlow<ShizukuStatus> = _status

    private var userService: IAudioControlService? = null
    private val serviceArgs by lazy {
        Shizuku.UserServiceArgs(ComponentName(context, AudioControlUserService::class.java))
            .daemon(false)
            .processNameSuffix("audio_service")
            .debuggable(false)
            .version(2)
    }

    private val connection = object : ServiceConnection {
        override fun onServiceConnected(name: ComponentName?, binder: IBinder?) {
            userService = IAudioControlService.Stub.asInterface(binder)
            refreshDiagnostics()
        }

        override fun onServiceDisconnected(name: ComponentName?) {
            userService = null
            _status.value = _status.value.copy(serviceBound = false)
        }
    }

    private val binderReceived = Shizuku.OnBinderReceivedListener { refresh() }
    private val binderDead = Shizuku.OnBinderDeadListener {
        userService = null
        _status.value = ShizukuStatus()
    }
    private val permListener = Shizuku.OnRequestPermissionResultListener { _, grantResult ->
        val granted = grantResult == PackageManager.PERMISSION_GRANTED
        _status.value = _status.value.copy(permissionGranted = granted)
        if (granted) bindUserService()
    }

    fun register() {
        Shizuku.addBinderReceivedListenerSticky(binderReceived)
        Shizuku.addBinderDeadListener(binderDead)
        Shizuku.addRequestPermissionResultListener(permListener)
        refresh()
    }

    fun unregister() {
        stopLoopbackCapture()
        Shizuku.removeBinderReceivedListener(binderReceived)
        Shizuku.removeBinderDeadListener(binderDead)
        Shizuku.removeRequestPermissionResultListener(permListener)
        runCatching { Shizuku.unbindUserService(serviceArgs, connection, true) }
    }

    fun refresh() {
        val alive = runCatching { Shizuku.pingBinder() }.getOrDefault(false)
        val granted = if (alive) {
            runCatching { Shizuku.checkSelfPermission() == PackageManager.PERMISSION_GRANTED }.getOrDefault(false)
        } else false
        _status.value = _status.value.copy(binderAlive = alive, permissionGranted = granted)
        if (alive && granted && userService == null) {
            bindUserService()
        }
    }

    fun refreshDiagnostics() {
        val svc = userService
        _status.value = _status.value.copy(
            serviceBound = svc != null,
            diagnostics = runCatching { svc?.serviceDiagnostics ?: "" }.getOrDefault("")
        )
    }

    fun requestPermission() {
        if (!runCatching { Shizuku.pingBinder() }.getOrDefault(false)) return
        if (Shizuku.checkSelfPermission() != PackageManager.PERMISSION_GRANTED) {
            Shizuku.requestPermission(1001)
        } else {
            bindUserService()
        }
    }

    private fun bindUserService() {
        runCatching { Shizuku.bindUserService(serviceArgs, connection) }
    }

    fun applyGlobalEq(enabled: Boolean, preGainDb: Float, freqs: FloatArray, gains: FloatArray, qs: FloatArray): Boolean {
        val svc = userService ?: return false
        val ok = runCatching { svc.attachGlobalEq(enabled, preGainDb, freqs, gains, qs) }.getOrDefault(false)
        refreshDiagnostics()
        return ok
    }

    fun startLoopbackCapture(sampleRateHz: Int): ParcelFileDescriptor? {
        val svc = userService ?: return null
        val pfd = runCatching { svc.startLoopbackCapture(Process.myUid(), sampleRateHz) }.getOrNull()
        refreshDiagnostics()
        return pfd
    }

    fun stopLoopbackCapture() {
        val svc = userService ?: return
        runCatching { svc.stopLoopbackCapture() }
        refreshDiagnostics()
    }

    fun detectOutputRouteLabel(): String {
        val am = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
        val devices = am.getDevices(AudioManager.GET_DEVICES_OUTPUTS)
        val preferred = devices.firstOrNull {
            it.type == AudioDeviceInfo.TYPE_USB_DEVICE ||
            it.type == AudioDeviceInfo.TYPE_USB_HEADSET ||
            it.type == AudioDeviceInfo.TYPE_BLUETOOTH_A2DP ||
            it.type == AudioDeviceInfo.TYPE_WIRED_HEADPHONES ||
            it.type == AudioDeviceInfo.TYPE_WIRED_HEADSET
        } ?: devices.firstOrNull()
        return preferred?.productName?.toString()?.takeIf { it.isNotBlank() } ?: "Android Audio"
    }
}
