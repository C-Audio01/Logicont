package com.acousticdsp.app

import android.app.Application
import android.os.Build
import com.acousticdsp.app.audio.DspStateStore
import java.io.File

class AcousticDspApplication : Application() {

    override fun onCreate() {
        super.onCreate()

        // Shizuku UserService の特権プロセス (:appops_service) で makeApplication() 経由で
        // onCreate() が呼ばれた場合、GUI/WebView/アプリ通常状態の初期化をスキップする必須ガード
        val processName = resolveCurrentProcessName()
        if (processName.endsWith(":appops_service")) {
            return
        }

        DspStateStore.init(this)
    }

    private fun resolveCurrentProcessName(): String {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            return getProcessName() ?: ""
        }
        return try {
            File("/proc/self/cmdline").readText().trim { it <= '\u0000' }
        } catch (_: Throwable) {
            ""
        }
    }
}
