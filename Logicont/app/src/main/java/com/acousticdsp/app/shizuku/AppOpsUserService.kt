package com.acousticdsp.app.shizuku

import android.content.Context
import androidx.annotation.Keep
import kotlin.system.exitProcess

@Keep
class AppOpsUserService : IAppOpsUserService.Stub {

    @Keep
    constructor()

    @Keep
    constructor(@Suppress("UNUSED_PARAMETER") context: Context)

    override fun destroy() {
        exitProcess(0)
    }

    override fun grantProjectMedia(packageName: String, userId: Int): Int {
        return try {
            val cmd = if (userId >= 0) {
                arrayOf(
                    "cmd", "appops", "set",
                    "--user", userId.toString(),
                    packageName, "PROJECT_MEDIA", "allow"
                )
            } else {
                arrayOf("cmd", "appops", "set", packageName, "PROJECT_MEDIA", "allow")
            }
            val process = Runtime.getRuntime().exec(cmd)
            process.inputStream.bufferedReader().use { it.readText() }
            process.errorStream.bufferedReader().use { it.readText() }
            process.waitFor()
        } catch (_: Throwable) {
            -1
        }
    }

    override fun isProjectMediaAllowed(packageName: String, userId: Int): Boolean {
        return try {
            val cmd = if (userId >= 0) {
                arrayOf(
                    "cmd", "appops", "get",
                    "--user", userId.toString(),
                    packageName, "PROJECT_MEDIA"
                )
            } else {
                arrayOf("cmd", "appops", "get", packageName, "PROJECT_MEDIA")
            }
            val process = Runtime.getRuntime().exec(cmd)
            val stdout = process.inputStream.bufferedReader().use { it.readText() }
            process.errorStream.bufferedReader().use { it.readText() }
            process.waitFor()
            stdout.contains("allow")
        } catch (_: Throwable) {
            false
        }
    }

    override fun grantDumpPermission(packageName: String, userId: Int): Int {
        return try {
            val cmd = if (userId >= 0) {
                arrayOf(
                    "pm", "grant",
                    "--user", userId.toString(),
                    packageName, "android.permission.DUMP"
                )
            } else {
                arrayOf("pm", "grant", packageName, "android.permission.DUMP")
            }
            val process = Runtime.getRuntime().exec(cmd)
            process.inputStream.bufferedReader().use { it.readText() }
            process.errorStream.bufferedReader().use { it.readText() }
            process.waitFor()
        } catch (_: Throwable) {
            -1
        }
    }

    override fun dumpAudioPlayback(): String {
        return try {
            val process = Runtime.getRuntime().exec(arrayOf("dumpsys", "audio"))
            val stdout = process.inputStream.bufferedReader().use { reader ->
                val sb = StringBuilder()
                var line = reader.readLine()
                while (line != null) {
                    if (line.contains("AudioPlaybackConfiguration") ||
                        line.contains("sessionId:") ||
                        line.contains("PlaybackActivityMonitor")
                    ) {
                        sb.append(line).append('\n')
                    }
                    line = reader.readLine()
                }
                sb.toString()
            }
            process.errorStream.bufferedReader().use { it.readText() }
            process.waitFor()
            stdout
        } catch (_: Throwable) {
            ""
        }
    }
}
