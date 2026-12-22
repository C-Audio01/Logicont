package com.acousticdsp.app.shizuku

import android.content.Context
import android.content.pm.PackageManager
import rikka.shizuku.Shizuku

class ShizukuPermissionHelper(
    private val onReady: () -> Unit,
    private val onBinderDead: () -> Unit,
    private val onPermissionDenied: (permanentlyDenied: Boolean) -> Unit,
    private val onUnsupportedPreV11: () -> Unit,
    private val onServiceNotRunning: () -> Unit
) {
    companion object {
        private const val REQUEST_CODE_SHIZUKU = 1001
        const val SHIZUKU_PACKAGE_NAME = "moe.shizuku.privileged.api"

        fun isShizukuAppInstalled(context: Context): Boolean {
            return try {
                context.packageManager.getPackageInfo(SHIZUKU_PACKAGE_NAME, 0)
                true
            } catch (_: Throwable) {
                false
            }
        }

        fun isReadyAndGranted(): Boolean {
            return try {
                Shizuku.pingBinder() &&
                    !Shizuku.isPreV11() &&
                    Shizuku.checkSelfPermission() == PackageManager.PERMISSION_GRANTED
            } catch (_: Throwable) {
                false
            }
        }
    }

    private val binderReceivedListener = Shizuku.OnBinderReceivedListener {
        checkStatus(requestIfNeeded = false)
    }

    private val binderDeadListener = Shizuku.OnBinderDeadListener {
        onBinderDead()
    }

    private val permissionResultListener =
        Shizuku.OnRequestPermissionResultListener { requestCode, grantResult ->
            if (requestCode == REQUEST_CODE_SHIZUKU) {
                if (grantResult == PackageManager.PERMISSION_GRANTED) {
                    onReady()
                } else {
                    val permanentlyDenied = try {
                        Shizuku.pingBinder() && Shizuku.shouldShowRequestPermissionRationale()
                    } catch (_: Throwable) {
                        false
                    }
                    onPermissionDenied(permanentlyDenied)
                }
            }
        }

    fun register() {
        Shizuku.addBinderReceivedListenerSticky(binderReceivedListener)
        Shizuku.addBinderDeadListener(binderDeadListener)
        Shizuku.addRequestPermissionResultListener(permissionResultListener)

        if (!Shizuku.pingBinder()) {
            onServiceNotRunning()
        }
    }

    fun unregister() {
        Shizuku.removeBinderReceivedListener(binderReceivedListener)
        Shizuku.removeBinderDeadListener(binderDeadListener)
        Shizuku.removeRequestPermissionResultListener(permissionResultListener)
    }

    fun checkAndRequestPermission() {
        checkStatus(requestIfNeeded = true)
    }

    fun checkStatus(requestIfNeeded: Boolean) {
        if (!Shizuku.pingBinder()) {
            onServiceNotRunning()
            return
        }
        if (Shizuku.isPreV11()) {
            onUnsupportedPreV11()
            return
        }
        when {
            Shizuku.checkSelfPermission() == PackageManager.PERMISSION_GRANTED -> {
                onReady()
            }
            Shizuku.shouldShowRequestPermissionRationale() -> {
                onPermissionDenied(true)
            }
            requestIfNeeded -> {
                Shizuku.requestPermission(REQUEST_CODE_SHIZUKU)
            }
            else -> {
                onPermissionDenied(false)
            }
        }
    }
}
