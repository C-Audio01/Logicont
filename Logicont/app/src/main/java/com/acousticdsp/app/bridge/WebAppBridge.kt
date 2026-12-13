package com.acousticdsp.app.bridge

import android.content.Context
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Base64
import android.webkit.JavascriptInterface
import com.acousticdsp.app.audio.AudioRouteMonitor
import com.acousticdsp.app.audio.DspStateStore
import com.acousticdsp.app.service.AudioCaptureDspService
import com.acousticdsp.app.shizuku.ProjectMediaGranter
import com.acousticdsp.app.shizuku.ShizukuPermissionHelper
import org.json.JSONObject
import java.io.BufferedOutputStream
import java.io.File
import java.io.FileOutputStream
import java.nio.charset.StandardCharsets
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap

data class StagedExportFile(
    val tempFile: File,
    val filename: String,
    val mimeType: String
)

class WebAppBridge(
    private val context: Context,
    private val routeMonitor: AudioRouteMonitor,
    private val onExportReady: (StagedExportFile) -> Unit
) {
    private val mainHandler = Handler(Looper.getMainLooper())
    private val exportDir = File(context.cacheDir, "exports").apply { mkdirs() }

    private class PendingBinaryTransfer(
        val file: File,
        val filename: String,
        val mimeType: String,
        val stream: BufferedOutputStream
    )

    private val activeTransfers = ConcurrentHashMap<String, PendingBinaryTransfer>()

    @JavascriptInterface
    fun isShizukuConnected(): Boolean {
        return ShizukuPermissionHelper.isReadyAndGranted() ||
            ProjectMediaGranter.isProjectMediaAllowedLocally(context)
    }

    @JavascriptInterface
    fun getEnvironmentInfoJson(): String {
        val activeSr = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && AudioCaptureDspService.isRunning) {
            AudioCaptureDspService.activeSampleRateHz
        } else {
            null
        }
        val route = routeMonitor.getCurrentRouteInfo(activeSr)
        return JSONObject().apply {
            put("platform", "android_webview")
            put("routeLabel", route.label)
            put("sampleRateHz", route.sampleRateHz)
            put("hostConnected", isShizukuConnected())
        }.toString()
    }

    @JavascriptInterface
    fun getAnalyzerSnapshotJson(): String {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && AudioCaptureDspService.isRunning) {
            AudioCaptureDspService.markAnalyzerPolled()
            AudioCaptureDspService.latestAnalyzerJson
        } else {
            ""
        }
    }

    @JavascriptInterface
    fun onDspStateChanged(snapshotJson: String) {
        DspStateStore.updateSnapshotFromJson(snapshotJson)
    }

    @JavascriptInterface
    fun onSettingsChanged(settingsJson: String) {
        DspStateStore.updateSettingsFromJson(settingsJson)
    }

    @JavascriptInterface
    fun saveTextFile(filename: String, mimeType: String, text: String): Boolean {
        return try {
            val safeName = sanitizeFilename(filename)
            val tmp = File(exportDir, "${UUID.randomUUID()}_$safeName")
            tmp.writeText(text, StandardCharsets.UTF_8)
            val staged = StagedExportFile(tmp, safeName, mimeType.ifBlank { "text/plain" })
            mainHandler.post { onExportReady(staged) }
            true
        } catch (_: Throwable) {
            false
        }
    }

    @JavascriptInterface
    fun beginBinarySave(filename: String, mimeType: String): String {
        return try {
            val safeName = sanitizeFilename(filename)
            val tid = UUID.randomUUID().toString()
            val tmp = File(exportDir, "${tid}_$safeName")
            val bos = BufferedOutputStream(FileOutputStream(tmp), 65536)
            activeTransfers[tid] = PendingBinaryTransfer(
                file = tmp,
                filename = safeName,
                mimeType = mimeType.ifBlank { "application/octet-stream" },
                stream = bos
            )
            tid
        } catch (_: Throwable) {
            ""
        }
    }

    @JavascriptInterface
    fun appendBinaryChunk(transferId: String, base64Chunk: String): Boolean {
        val tx = activeTransfers[transferId] ?: return false
        return try {
            val bytes = Base64.decode(base64Chunk, Base64.DEFAULT)
            tx.stream.write(bytes)
            true
        } catch (_: Throwable) {
            activeTransfers.remove(transferId)
            try { tx.stream.close() } catch (_: Throwable) {}
            tx.file.delete()
            false
        }
    }

    @JavascriptInterface
    fun finishBinarySave(transferId: String): Boolean {
        val tx = activeTransfers.remove(transferId) ?: return false
        return try {
            tx.stream.flush()
            tx.stream.close()
            val staged = StagedExportFile(tx.file, tx.filename, tx.mimeType)
            mainHandler.post { onExportReady(staged) }
            true
        } catch (_: Throwable) {
            tx.file.delete()
            false
        }
    }

    fun cleanup() {
        activeTransfers.values.forEach { tx ->
            try { tx.stream.close() } catch (_: Throwable) {}
            tx.file.delete()
        }
        activeTransfers.clear()
    }

    private fun sanitizeFilename(raw: String): String {
        return raw.replace(Regex("[<>:\"/\\\\|?*]+"), "_").ifBlank { "export.dat" }
    }
}
