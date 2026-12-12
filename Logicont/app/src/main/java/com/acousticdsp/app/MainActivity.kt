package com.acousticdsp.app

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.projection.MediaProjectionManager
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
import com.acousticdsp.app.shizuku.ProjectMediaGranter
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
    private lateinit var projectMediaGranter: ProjectMediaGranter

    private var pendingCaptureAfterAudioPerm = false
    private var pendingCaptureAfterShizuku = false
    private var shizukuStatusMessage = "Shizuku未確認"

    private var fileChooserCallback: ValueCallback<Array<Uri>>? = null
    private val exportQueue = ArrayDeque<StagedExportFile>()
    private var activeExportTarget: StagedExportFile? = null

    private val audioPermLauncher =
        registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { results ->
            val audioGranted = results[Manifest.permission.RECORD_AUDIO] == true ||
                ContextCompat.checkSelfPermission(
                    this,
                    Manifest.permission.RECORD_AUDIO
                ) == PackageManager.PERMISSION_GRANTED

            if (pendingCaptureAfterAudioPerm) {
                pendingCaptureAfterAudioPerm = false
                if (audioGranted) {
                    continueCaptureAfterPermissions()
                } else {
                    Toast.makeText(
                        this,
                        "録音権限 (RECORD_AUDIO) が許可されていないためキャプチャできません",
                        Toast.LENGTH_SHORT
                    ).show()
                }
            }
        }

    private val mediaProjectionLauncher =
        registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return@registerForActivityResult
            if (result.resultCode == Activity.RESULT_OK && result.data != null) {
                val intent = AudioCaptureDspService.createStartIntent(
                    this,
                    result.resultCode,
                    result.data!!
                )
                ContextCompat.startForegroundService(this, intent)
            } else {
                Toast.makeText(this, "音声キャプチャの許可がキャンセルされました", Toast.LENGTH_SHORT).show()
                updateNativeStatusUi()
            }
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

    private val serviceStatusListener: (AudioCaptureDspService.ServiceStatus) -> Unit = { status ->
        updateNativeStatusUi(status)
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

        projectMediaGranter = ProjectMediaGranter(this)
        shizukuHelper = ShizukuPermissionHelper(
            onReady = {
                shizukuStatusMessage = if (ProjectMediaGranter.isProjectMediaAllowedLocally(this)) {
                    "Shizuku 連携済 (PROJECT_MEDIA 許可済)"
                } else {
                    "Shizuku 権限OK (タップで PROJECT_MEDIA 付与)"
                }
                updateNativeStatusUi()
                dispatchWebDeviceChange()

                if (pendingCaptureAfterShizuku) {
                    pendingCaptureAfterShizuku = false
                    grantProjectMediaThenLaunchProjection()
                }
            },
            onBinderDead = {
                shizukuStatusMessage = if (ProjectMediaGranter.isProjectMediaAllowedLocally(this)) {
                    "Shizuku 停止中 (前回の PROJECT_MEDIA 許可を維持)"
                } else {
                    "Shizuku サービス切断 (標準承認で動作)"
                }
                updateNativeStatusUi()
                dispatchWebDeviceChange()
            },
            onPermissionDenied = { permanentlyDenied ->
                shizukuStatusMessage = if (permanentlyDenied) {
                    "Shizuku 権限恒久拒否 (Shizukuアプリ側で許可してください)"
                } else {
                    "Shizuku 未許可 (標準キャプチャ承認へフォールバック)"
                }
                updateNativeStatusUi()
                dispatchWebDeviceChange()

                if (pendingCaptureAfterShizuku) {
                    pendingCaptureAfterShizuku = false
                    launchMediaProjectionConsent()
                }
            },
            onUnsupportedPreV11 = {
                shizukuStatusMessage = "Shizuku v11未満は非対応 (標準承認を使用)"
                updateNativeStatusUi()
                if (pendingCaptureAfterShizuku) {
                    pendingCaptureAfterShizuku = false
                    launchMediaProjectionConsent()
                }
            },
            onServiceNotRunning = {
                shizukuStatusMessage = when {
                    ProjectMediaGranter.isProjectMediaAllowedLocally(this) ->
                        "Shizuku 未起動 (前回の PROJECT_MEDIA 許可済)"
                    ShizukuPermissionHelper.isShizukuAppInstalled(this) ->
                        "Shizuku 未起動 (起動しなくても標準承認で動作)"
                    else ->
                        "Shizuku 未インストール (標準の画面/音声承認で動作)"
                }
                updateNativeStatusUi()
                dispatchWebDeviceChange()
            }
        )
        shizukuHelper.register()

        webAppBridge = WebAppBridge(this, routeMonitor) { staged ->
            exportQueue.addLast(staged)
            if (activeExportTarget == null) {
                processNextExportInQueue()
            }
        }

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

    private fun setupControlButtons() {
        btnShizukuAction.setOnClickListener {
            if (!Shizuku.pingBinder()) {
                val launch = packageManager.getLaunchIntentForPackage(
                    ShizukuPermissionHelper.SHIZUKU_PACKAGE_NAME
                )
                if (launch != null) {
                    startActivity(launch)
                } else {
                    Toast.makeText(
                        this,
                        "Shizuku アプリが見つかりません。標準の許可ダイアログでそのまま利用できます。",
                        Toast.LENGTH_LONG
                    ).show()
                }
                return@setOnClickListener
            }

            if (ShizukuPermissionHelper.isReadyAndGranted()) {
                shizukuStatusMessage = "PROJECT_MEDIA を付与中..."
                updateNativeStatusUi()
                projectMediaGranter.grantProjectMedia { outcome ->
                    shizukuStatusMessage = if (outcome.projectMediaAllowed) {
                        "Shizuku 連携済 (PROJECT_MEDIA 付与成功)"
                    } else {
                        "OEM制限: PROJECT_MEDIA不可 (手動承認フォールバック)"
                    }
                    updateNativeStatusUi()
                    dispatchWebDeviceChange()
                }
            } else {
                shizukuHelper.checkAndRequestPermission()
            }
        }

        btnToggleCapture.setOnClickListener {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && AudioCaptureDspService.isRunning) {
                AudioCaptureDspService.stopCapture(this)
            } else {
                startCaptureFlow()
            }
        }
    }

    private fun startCaptureFlow() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
            Toast.makeText(
                this,
                "他アプリ音声のグローバルDSPには Android 10 (API 29) 以降が必要です",
                Toast.LENGTH_LONG
            ).show()
            return
        }

        val permsToRequest = ArrayList<String>()
        if (ContextCompat.checkSelfPermission(
                this,
                Manifest.permission.RECORD_AUDIO
            ) != PackageManager.PERMISSION_GRANTED
        ) {
            permsToRequest.add(Manifest.permission.RECORD_AUDIO)
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(
                this,
                Manifest.permission.POST_NOTIFICATIONS
            ) != PackageManager.PERMISSION_GRANTED
        ) {
            permsToRequest.add(Manifest.permission.POST_NOTIFICATIONS)
        }

        if (permsToRequest.contains(Manifest.permission.RECORD_AUDIO)) {
            pendingCaptureAfterAudioPerm = true
            audioPermLauncher.launch(permsToRequest.toTypedArray())
            return
        }

        if (permsToRequest.isNotEmpty()) {
            audioPermLauncher.launch(permsToRequest.toTypedArray())
        }
        continueCaptureAfterPermissions()
    }

    private fun continueCaptureAfterPermissions() {
        if (ProjectMediaGranter.isProjectMediaAllowedLocally(this)) {
            launchMediaProjectionConsent()
            return
        }

        if (!Shizuku.pingBinder() || Shizuku.isPreV11()) {
            // Shizuku 未起動時は即座に標準 MediaProjection 承認フローへフォールバック
            launchMediaProjectionConsent()
            return
        }

        if (ShizukuPermissionHelper.isReadyAndGranted()) {
            grantProjectMediaThenLaunchProjection()
            return
        }

        if (Shizuku.shouldShowRequestPermissionRationale()) {
            // Shizuku 拒否済みでもブロックせず手動承認へフォールバック
            launchMediaProjectionConsent()
            return
        }

        pendingCaptureAfterShizuku = true
        shizukuHelper.checkAndRequestPermission()
    }

    private fun grantProjectMediaThenLaunchProjection() {
        shizukuStatusMessage = "PROJECT_MEDIA 権限付与を確認中..."
        updateNativeStatusUi()
        projectMediaGranter.grantProjectMedia { outcome ->
            shizukuStatusMessage = if (outcome.projectMediaAllowed) {
                "Shizuku 連携済 (PROJECT_MEDIA 許可済)"
            } else {
                "PROJECT_MEDIA 未反映 (標準承認ダイアログへフォールバック)"
            }
            updateNativeStatusUi()
            dispatchWebDeviceChange()
            // 付与成否に関わらず必ず MediaProjection 取得へ進む（OEM制限時もブロックしない）
            launchMediaProjectionConsent()
        }
    }

    private fun launchMediaProjectionConsent() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return
        val mgr = getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
        mediaProjectionLauncher.launch(mgr.createScreenCaptureIntent())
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
        val running = status?.isRunning
            ?: (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && AudioCaptureDspService.isRunning)

        if (running) {
            val sr = status?.sampleRateHz ?: DspStateStore.currentSettings.sampleRateHz
            val fmt = if (status?.isFloatPcm == true) "32f" else "16bit"
            val muted = status?.mutedSessionCount ?: 0
            val srLabel = if (sr % 1000 == 0) "${sr / 1000}kHz" else String.format(java.util.Locale.US, "%.1fkHz", sr / 1000.0)
            val req = DspStateStore.currentSettings.sampleRateHz
            val fallbackTag = if (req > 0 && req != sr) {
                val reqLabel = if (req % 1000 == 0) "${req / 1000}kHz" else String.format(java.util.Locale.US, "%.1fkHz", req / 1000.0)
                " 指定${reqLabel}→"
            } else ""
            tvCaptureStatus.text = "グローバルDSP: 稼働中 (${fallbackTag}${srLabel} $fmt / ミュート済:${muted})"
            btnToggleCapture.text = "キャプチャ停止"
            btnToggleCapture.setBackgroundColor(ContextCompat.getColor(this, R.color.dsp_amber_dim))
            btnToggleCapture.setTextColor(ContextCompat.getColor(this, R.color.dsp_amber))
        } else {
            val err = status?.errorMessage ?: AudioCaptureDspService.lastErrorMessage
            tvCaptureStatus.text = if (!err.isNullOrBlank()) {
                "グローバルDSP: 停止 ($err)"
            } else {
                "グローバルDSP: 待機中 (他アプリ音声キャプチャ未開始)"
            }
            btnToggleCapture.text = "キャプチャ開始"
            btnToggleCapture.setBackgroundColor(ContextCompat.getColor(this, R.color.dsp_cyan_dim))
            btnToggleCapture.setTextColor(ContextCompat.getColor(this, R.color.dsp_text_primary))
        }

        tvShizukuStatus.text = shizukuStatusMessage

        val shizukuReady = ShizukuPermissionHelper.isReadyAndGranted()
        val pmAllowed = ProjectMediaGranter.isProjectMediaAllowedLocally(this)
        btnShizukuAction.text = when {
            pmAllowed -> "権限確認済"
            shizukuReady -> "PROJECT_MEDIA付与"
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
