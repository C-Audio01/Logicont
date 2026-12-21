package com.acousticdsp.app.bridge

import android.content.Context
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Base64
import android.webkit.JavascriptInterface
import com.acousticdsp.app.audio.AudioRouteMonitor
import com.acousticdsp.app.audio.DspStateStore
import com.acousticdsp.app.audio.IrBufferStore
import com.acousticdsp.app.audio.CtcIrStore
import com.acousticdsp.app.service.AudioCaptureDspService
import com.acousticdsp.app.shizuku.ShizukuPermissionHelper
import org.json.JSONObject
import java.io.BufferedOutputStream
import java.io.File
import java.io.FileOutputStream
import java.io.BufferedReader
import java.io.InputStreamReader
import java.net.HttpURLConnection
import java.net.URL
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
    private val onExportReady: (StagedExportFile) -> Unit,
    private val evaluateJs: (String) -> Unit = {}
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
        return ShizukuPermissionHelper.isReadyAndGranted()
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
    fun loadIrPcm(moduleId: String, sampleRateHz: Int, leftBase64: String, rightBase64: String): Boolean {
        return try {
            if (leftBase64.isEmpty()) {
                IrBufferStore.clear(moduleId)
                return true
            }
            val lBytes = Base64.decode(leftBase64, Base64.DEFAULT)
            val rBytes = if (rightBase64.isNotEmpty()) Base64.decode(rightBase64, Base64.DEFAULT) else lBytes
            val lBuf = java.nio.ByteBuffer.wrap(lBytes).order(java.nio.ByteOrder.LITTLE_ENDIAN).asFloatBuffer()
            val rBuf = java.nio.ByteBuffer.wrap(rBytes).order(java.nio.ByteOrder.LITTLE_ENDIAN).asFloatBuffer()
            val lArr = FloatArray(lBuf.remaining())
            val rArr = FloatArray(rBuf.remaining())
            lBuf.get(lArr)
            rBuf.get(rArr)
            IrBufferStore.put(moduleId, sampleRateHz, lArr, rArr)
            true
        } catch (_: Throwable) {
            false
        }
    }

    private fun decodeF32Base64(b64: String): FloatArray {
        if (b64.isEmpty()) return FloatArray(0)
        val bytes = Base64.decode(b64, Base64.DEFAULT)
        val buf = java.nio.ByteBuffer.wrap(bytes).order(java.nio.ByteOrder.LITTLE_ENDIAN).asFloatBuffer()
        val arr = FloatArray(buf.remaining())
        buf.get(arr)
        return arr
    }

    @JavascriptInterface
    fun loadCtcMatrixPcm(
        moduleId: String,
        sampleRateHz: Int,
        llBase64: String,
        lrBase64: String,
        rlBase64: String,
        rrBase64: String
    ): Boolean {
        return try {
            if (llBase64.isEmpty()) {
                CtcIrStore.clear(moduleId)
                return true
            }
            val ll = decodeF32Base64(llBase64)
            val lr = decodeF32Base64(lrBase64)
            val rl = decodeF32Base64(rlBase64)
            val rr = decodeF32Base64(rrBase64)
            CtcIrStore.put(moduleId, sampleRateHz, ll, lr, rl, rr)
            true
        } catch (_: Throwable) {
            false
        }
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

    @JavascriptInterface
    fun httpPostJsonAsync(reqId: String, urlString: String, headersJson: String, bodyJson: String) {
        Thread({
            val resJson = httpPostJsonInternal(urlString, headersJson, bodyJson)
            val safeId = JSONObject.quote(reqId)
            val safeRes = JSONObject.quote(resJson)
            evaluateJs("try{if(window.__logicontHttpCb){window.__logicontHttpCb($safeId,$safeRes);}}catch(e){}")
        }, "LogicontHttp").start()
    }

    private fun httpPostJsonInternal(urlString: String, headersJson: String, bodyJson: String): String {
        val result = JSONObject()
        val trimmedUrl = urlString.trim()
        if (!trimmedUrl.startsWith("https://") && !trimmedUrl.startsWith("http://")) {
            return result.apply {
                put("ok", false)
                put("status", 0)
                put("body", "")
                put("error", "Invalid URL scheme")
            }.toString()
        }

        var conn: HttpURLConnection? = null
        return try {
            val url = URL(trimmedUrl)
            conn = (url.openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                connectTimeout = 10000
                readTimeout = 30000
                doOutput = true
                doInput = true
                useCaches = false
                setRequestProperty("Content-Type", "application/json; charset=utf-8")
                setRequestProperty("Accept", "application/json")
            }

            if (headersJson.isNotBlank()) {
                val headersObj = JSONObject(headersJson)
                val keys = headersObj.keys()
                while (keys.hasNext()) {
                    val key = keys.next()
                    val value = headersObj.optString(key, "")
                    if (key.isNotBlank() && value.isNotBlank()) {
                        conn.setRequestProperty(key, value)
                    }
                }
            }

            val bodyBytes = bodyJson.toByteArray(StandardCharsets.UTF_8)
            conn.setFixedLengthStreamingMode(bodyBytes.size)
            conn.outputStream.use { os ->
                os.write(bodyBytes)
                os.flush()
            }

            val status = conn.responseCode
            val stream = if (status in 200..299) conn.inputStream else (conn.errorStream ?: conn.inputStream)
            val responseText = if (stream != null) {
                BufferedReader(InputStreamReader(stream, StandardCharsets.UTF_8)).use { br ->
                    br.readText()
                }
            } else {
                ""
            }

            result.apply {
                put("ok", status in 200..299)
                put("status", status)
                put("body", responseText)
                put("error", if (status in 200..299) "" else "HTTP $status")
            }.toString()
        } catch (e: Throwable) {
            result.apply {
                put("ok", false)
                put("status", 0)
                put("body", "")
                put("error", e.message ?: e.javaClass.simpleName)
            }.toString()
        } finally {
            try { conn?.disconnect() } catch (_: Throwable) {}
        }
    }


    @JavascriptInterface
    fun httpPostJson(urlString: String, headersJson: String, bodyJson: String): String {
        return httpPostJsonInternal(urlString, headersJson, bodyJson)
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
