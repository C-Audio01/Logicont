package com.acousticdsp.app

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.view.View
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.TextView
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContract
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.webkit.WebViewAssetLoader
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import com.acousticdsp.app.audio.AudioRouteMonitor
import com.acousticdsp.app.audio.DspStateStore
import com.acousticdsp.app.bridge.BridgeScript
import com.acousticdsp.app.bridge.StagedExportFile
import com.acousticdsp.app.bridge.WebAppBridge
import com.acousticdsp.app.service.AudioCaptureDspService
import com.acousticdsp.app.shizuku.ShizukuPermissionHelper
import rikka.shizuku.Shizuku
import java.io.ByteArrayInputStream
import java.nio.charset.StandardCharsets
import java.util.ArrayDeque

class MainActivity : AppCompatActivity() {

    companion object {
        const val EXTRA_REQUEST_START_CAPTURE = "extra_request_start_capture"
        private const val ASSET_HOST = "appassets.androidplatform.net"
        private const val START_URL = "https://$ASSET_HOST/assets/web/index.html"
    }

    private data class CreateDocRequest(val filename: String, val mimeType: String)

    private class CreateDocumentWithMimeContract : ActivityResultContract<CreateDocRequest, Uri?>() {
        override fun createIntent(context: Context, input: CreateDocRequest): Intent {
            return Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
                addCategory(Intent.CATEGORY_OPENABLE)
                type = input.mimeType
                putExtra(Intent.EXTRA_TITLE, input.filename)
            }
        }

        override fun parseResult(resultCode: Int, intent: Intent?): Uri? {
            return if (resultCode == Activity.RESULT_OK) intent?.data else null
        }
    }

    private lateinit var tvCaptureStatus: TextView
    private lateinit var tvShizukuStatus: TextView
    private lateinit var btnShizukuAction: Button
    private lateinit var btnToggleCapture: Button
    private lateinit var webView: WebView

    private lateinit var routeMonitor: AudioRouteMonitor
    private lateinit var webAppBridge: WebAppBridge
    private lateinit var shizukuHelper: ShizukuPermissionHelper

    private var pendingCaptureAfterShizuku = false
    private var shizukuStatusMessage = "Shizuku未確認"

    private var fileChooserCallback: ValueCallback<Array<Uri>>? = null
    private val exportQueue = ArrayDeque<StagedExportFile>()
    private var activeExportTarget: StagedExportFile? = null

    private val notificationPermission = registerForActivityResult(ActivityResultContracts.RequestPermission()) {
        if (Build.VERSION.SDK_INT >= 33) beginRoute()
    }

    private val openDocSingleLauncher =
        registerForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
            val cb = fileChooserCallback
            fileChooserCallback = null
            cb?.onReceiveValue(if (uri != null) arrayOf(uri) else null)
        }

    private val openDocMultipleLauncher =
        registerForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { uris ->
            val cb = fileChooserCallback
            fileChooserCallback = null
            cb?.onReceiveValue(if (!uris.isNullOrEmpty()) uris.toTypedArray() else null)
        }

    private val createDocLauncher =
        registerForActivityResult(CreateDocumentWithMimeContract()) { uri ->
            val current = activeExportTarget
            activeExportTarget = null
            if (uri != null && current != null) {
                try {
                    contentResolver.openOutputStream(uri)?.use { out ->
                        current.tempFile.inputStream().use { inp -> inp.copyTo(out) }
                    }
                    Toast.makeText(this, "保存しました: ${current.filename}", Toast.LENGTH_SHORT).show()
                } catch (t: Throwable) {
                    Toast.makeText(this, "保存失敗: ${t.message}", Toast.LENGTH_SHORT).show()
                }
            }
            current?.tempFile?.delete()
            processNextExportInQueue()
        }

    private var failureShown = false
    private var reportDialog: android.app.AlertDialog? = null

    private val serviceStatusListener: (AudioCaptureDspService.ServiceStatus) -> Unit = { status ->
        updateNativeStatusUi(status)
        if (status.errorMessage == null) failureShown = false
        else if (!failureShown && !isFinishing && !isDestroyed &&
            lifecycle.currentState.isAtLeast(androidx.lifecycle.Lifecycle.State.RESUMED)) {
            failureShown = true
            diagnostics()
        }
        dispatchWebDeviceChange()
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)

        DspStateStore.init(this)
        setupEdgeToEdgeInsets()

        tvCaptureStatus = findViewById(R.id.tvCaptureStatus)
        tvShizukuStatus = findViewById(R.id.tvShizukuStatus)
        btnShizukuAction = findViewById(R.id.btnShizukuAction)
        btnToggleCapture = findViewById(R.id.btnToggleCapture)
        webView = findViewById(R.id.webView)

        routeMonitor = AudioRouteMonitor(this) { dispatchWebDeviceChange() }
        routeMonitor.start()

        shizukuHelper = ShizukuPermissionHelper(
            onReady = {
                val start = pendingCaptureAfterShizuku
                showLink("Shizuku 許可済み")
                if (start) startCaptureFlow()
            },
            onBinderDead = { showLink("Shizuku 切断") },
            onPermissionDenied = { denied ->
                showLink(if (denied) "ShizukuでLogicontを許可してください" else "Shizuku 未許可")
            },
            onUnsupportedPreV11 = { showLink("Shizukuを更新してください") },
            onServiceNotRunning = { showLink(if (ShizukuPermissionHelper.isShizukuAppInstalled(this))
                "Shizuku 未起動" else "Shizuku 未インストール") }
        )
        shizukuHelper.register()

        webAppBridge = WebAppBridge(
            context = this,
            routeMonitor = routeMonitor,
            onExportReady = { staged ->
                exportQueue.addLast(staged)
                if (activeExportTarget == null) {
                    processNextExportInQueue()
                }
            },
            evaluateJs = { js ->
                if (::webView.isInitialized && !isFinishing && !isDestroyed) {
                    webView.post {
                        try {
                            webView.evaluateJavascript(js, null)
                        } catch (_: Throwable) {}
                    }
                }
            }
        )

        setupWebView()
        setupControlButtons()
        setupBackHandler()

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            AudioCaptureDspService.addStatusListener(serviceStatusListener)
        }
        updateNativeStatusUi()

        if (intent?.getBooleanExtra(EXTRA_REQUEST_START_CAPTURE, false) == true) {
            startCaptureFlow()
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        if (intent.getBooleanExtra(EXTRA_REQUEST_START_CAPTURE, false)) {
            startCaptureFlow()
        }
    }

    override fun onDestroy() {
        shizukuHelper.unregister()
        routeMonitor.stop()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            AudioCaptureDspService.removeStatusListener(serviceStatusListener)
        }
        fileChooserCallback?.onReceiveValue(null)
        fileChooserCallback = null
        activeExportTarget?.tempFile?.delete()
        activeExportTarget = null
        while (exportQueue.isNotEmpty()) {
            exportQueue.pollFirst()?.tempFile?.delete()
        }
        webAppBridge.cleanup()
        webView.destroy()
        super.onDestroy()
    }

    private fun setupEdgeToEdgeInsets() {
        val root = findViewById<View>(R.id.rootContainer)
        WindowInsetsControllerCompat(window, window.decorView).isAppearanceLightStatusBars = false
        WindowInsetsControllerCompat(window, window.decorView).isAppearanceLightNavigationBars = false
        ViewCompat.setOnApplyWindowInsetsListener(root) { v, insets ->
            val bars = insets.getInsets(
                WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.ime()
            )
            v.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            WindowInsetsCompat.CONSUMED
        }
    }

    private fun setupBackHandler() {
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (webView.canGoBack()) {
                    webView.goBack()
                } else {
                    isEnabled = false
                    onBackPressedDispatcher.onBackPressed()
                }
            }
        })
    }

    private fun showLink(message: String) {
        pendingCaptureAfterShizuku = false
        shizukuStatusMessage = message
        updateNativeStatusUi()
        dispatchWebDeviceChange()
    }

    private fun diagnostics() {
        val report = listOf(
            "Logicont " + BuildConfig.VERSION_NAME,
            Build.MANUFACTURER + " " + Build.MODEL + " / Android " + Build.VERSION.RELEASE + " (API " + Build.VERSION.SDK_INT + ")",
            shizukuStatusMessage,
            tvCaptureStatus.text.toString(),
            if (Build.VERSION.SDK_INT >= 33) AudioCaptureDspService.lastErrorMessage
                ?: AudioCaptureDspService.stage else "音声処理にはAndroid 13以上が必要です"
        ).distinct().joinToString("\n")
        if (reportDialog?.isShowing == true) return
        reportDialog = android.app.AlertDialog.Builder(this).setTitle("音声接続の診断").setMessage(report)
            .setPositiveButton("閉じる", null).setNeutralButton("コピー") { _, _ ->
                getSystemService(android.content.ClipboardManager::class.java)
                    .setPrimaryClip(android.content.ClipData.newPlainText("Logicont", report))
            }.show()
    }

    private fun setupControlButtons() {
        tvCaptureStatus.setOnClickListener { diagnostics() }
        tvShizukuStatus.setOnClickListener { diagnostics() }
        btnShizukuAction.setOnClickListener {
            when {
                btnShizukuAction.text == "診断" -> diagnostics()
                !Shizuku.pingBinder() -> {
                    val launch = packageManager.getLaunchIntentForPackage(ShizukuPermissionHelper.SHIZUKU_PACKAGE_NAME)
                    if (launch != null) startActivity(launch) else diagnostics()
                }
                ShizukuPermissionHelper.isReadyAndGranted() -> diagnostics()
                else -> shizukuHelper.checkAndRequestPermission()
            }
        }
        btnToggleCapture.setOnClickListener {
            if (Build.VERSION.SDK_INT >= 33 && AudioCaptureDspService.routeSelected)
                AudioCaptureDspService.stopCapture(this)
            else startCaptureFlow()
        }
    }

    private fun startCaptureFlow() {
        when {
            Build.VERSION.SDK_INT < 33 -> diagnostics()
            AudioCaptureDspService.routeSelected -> return
            !Shizuku.pingBinder() -> Toast.makeText(this, "先にShizukuでサービスを開始してください", Toast.LENGTH_LONG).show()
            !ShizukuPermissionHelper.isReadyAndGranted() -> {
                pendingCaptureAfterShizuku = true
                shizukuHelper.checkAndRequestPermission()
            }
            checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED ->
                notificationPermission.launch(Manifest.permission.POST_NOTIFICATIONS)
            else -> beginRoute()
        }
    }

    private fun beginRoute() {
        if (isFinishing || isDestroyed || AudioCaptureDspService.routeSelected) return
        try {
            ContextCompat.startForegroundService(this, Intent(this, AudioCaptureDspService::class.java)
                .setAction(AudioCaptureDspService.ACTION_ROUTE))
        } catch (e: Exception) {
            showLink("起動失敗 " + e.message)
            diagnostics()
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun setupWebView() {
        val assetLoader = WebViewAssetLoader.Builder()
            .setDomain(ASSET_HOST)
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(this))
            .build()

        val hasDocStartScript =
            WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)

        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            mediaPlaybackRequiresUserGesture = false
            allowFileAccess = false
            allowContentAccess = false
            cacheMode = WebSettings.LOAD_DEFAULT
            useWideViewPort = true
            loadWithOverviewMode = true
            textZoom = 100
        }

        webView.addJavascriptInterface(webAppBridge, "_AcousticDspNative")

        if (hasDocStartScript) {
            WebViewCompat.addDocumentStartJavaScript(
                webView,
                BridgeScript.DOCUMENT_START_JS,
                setOf("https://$ASSET_HOST")
            )
        }

        webView.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(
                view: WebView,
                request: WebResourceRequest
            ): WebResourceResponse? {
                val uri = request.url
                if (uri.scheme == "https" && uri.host == ASSET_HOST) {
                    val response = assetLoader.shouldInterceptRequest(uri)
                    if (!hasDocStartScript && response != null && uri.path == "/assets/web/index.html") {
                        return injectShimIntoHtmlResponse(response)
                    }
                    return response
                }
                return super.shouldInterceptRequest(view, request)
            }
        }

        webView.webChromeClient = object : WebChromeClient() {
            override fun onShowFileChooser(
                view: WebView?,
                filePathCallback: ValueCallback<Array<Uri>>,
                fileChooserParams: FileChooserParams?
            ): Boolean {
                fileChooserCallback?.onReceiveValue(null)
                fileChooserCallback = filePathCallback

                val accepts = fileChooserParams?.acceptTypes.orEmpty().filter { it.isNotBlank() }
                val mimeTypes = if (
                    accepts.any { it.contains("audio/") || it.equals(".wav", ignoreCase = true) } &&
                    accepts.none { it.contains(".effetune_preset") || it.contains(".txt") }
                ) {
                    arrayOf("audio/*", "*/*")
                } else {
                    arrayOf("*/*")
                }

                val isMultiple = fileChooserParams?.mode == FileChooserParams.MODE_OPEN_MULTIPLE
                return try {
                    if (isMultiple) {
                        openDocMultipleLauncher.launch(mimeTypes)
                    } else {
                        openDocSingleLauncher.launch(mimeTypes)
                    }
                    true
                } catch (_: Throwable) {
                    fileChooserCallback = null
                    false
                }
            }
        }

        webView.loadUrl(START_URL)
    }

    private fun injectShimIntoHtmlResponse(original: WebResourceResponse): WebResourceResponse {
        return try {
            val html = original.data.bufferedReader(StandardCharsets.UTF_8).use { it.readText() }
            val scriptTag = "<script>${BridgeScript.DOCUMENT_START_JS}</script>"
            val patched = if (html.contains("<head>", ignoreCase = true)) {
                html.replaceFirst(Regex("<head>", RegexOption.IGNORE_CASE), "<head>$scriptTag")
            } else {
                scriptTag + html
            }
            WebResourceResponse(
                "text/html",
                "utf-8",
                ByteArrayInputStream(patched.toByteArray(StandardCharsets.UTF_8))
            )
        } catch (_: Throwable) {
            original
        }
    }

    private fun processNextExportInQueue() {
        val next = exportQueue.pollFirst() ?: return
        activeExportTarget = next
        createDocLauncher.launch(CreateDocRequest(next.filename, next.mimeType))
    }

    private fun updateNativeStatusUi(status: AudioCaptureDspService.ServiceStatus? = null) {
        val running = Build.VERSION.SDK_INT >= 33 && AudioCaptureDspService.isRunning

        val active = Build.VERSION.SDK_INT >= 33 && AudioCaptureDspService.routeSelected
        val error = if (Build.VERSION.SDK_INT >= 33) AudioCaptureDspService.lastErrorMessage else null
        tvCaptureStatus.text = when {
            Build.VERSION.SDK_INT < 33 -> "DSPはAndroid 13以降"
            active && !running -> AudioCaptureDspService.stage
            running -> {
                val format = if (status?.isFloatPcm == true) "32f" else "16bit"
                if (AudioCaptureDspService.routeSignal) "入力あり $format" else "入力待ち $format"
            }
            error != null -> "接続失敗・詳細を表示"
            else -> "DSP 待機中"
        }
        btnToggleCapture.text = when {
            running -> "DSP停止"
            active -> "接続中止"
            else -> "DSP開始"
        }
        btnToggleCapture.setBackgroundColor(ContextCompat.getColor(this, if (active) R.color.dsp_amber_dim else R.color.dsp_cyan_dim))
        btnToggleCapture.setTextColor(ContextCompat.getColor(this, if (active) R.color.dsp_amber else R.color.dsp_text_primary))
        tvShizukuStatus.text = shizukuStatusMessage
        btnShizukuAction.text = when {
            active || error != null || shizukuStatusMessage == "Shizuku 許可済み" -> "診断"
            Shizuku.pingBinder() -> "Shizuku許可"
            else -> "Shizuku起動"
        }
    }

    private fun dispatchWebDeviceChange() {
        if (!::webView.isInitialized) return
        webView.post {
            webView.evaluateJavascript(
                "try{if(window.navigator&&window.navigator.mediaDevices){window.navigator.mediaDevices.dispatchEvent(new Event('devicechange'));}}catch(e){}",
                null
            )
        }
    }
}
