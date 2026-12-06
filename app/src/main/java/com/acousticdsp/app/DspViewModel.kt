package com.acousticdsp.app

import android.app.Application
import android.content.Context
import android.content.Intent
import android.media.MediaCodec
import android.media.MediaExtractor
import android.media.MediaFormat
import android.net.Uri
import androidx.core.content.ContextCompat
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.acousticdsp.app.data.EqualizerApoParser
import com.acousticdsp.app.data.StockPresets
import com.acousticdsp.app.dsp.BiquadResponseMath
import com.acousticdsp.app.dsp.GeneratedEffeTuneCatalog
import com.acousticdsp.app.dsp.NativeDspBridge
import com.acousticdsp.app.model.*
import com.acousticdsp.app.service.DspForegroundService
import com.acousticdsp.app.service.DspStateStore
import com.acousticdsp.app.shizuku.ShizukuAudioController
import com.acousticdsp.app.shizuku.ShizukuStatus
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.*
import kotlinx.coroutines.launch
import java.nio.ByteOrder

class DspViewModel(application: Application) : AndroidViewModel(application) {
    private val prefs = application.getSharedPreferences("acoustic_dsp_native_v1", Context.MODE_PRIVATE)
    val shizukuController = ShizukuAudioController(application)
    val shizukuStatus: StateFlow<ShizukuStatus> = shizukuController.status

    private val _activeTab = MutableStateFlow(TabId.EQ)
    val activeTab: StateFlow<TabId> = _activeTab

    private val _abSlot = MutableStateFlow(AbSlot.A)
    val abSlot: StateFlow<AbSlot> = _abSlot

    private val _dspEnabled = MutableStateFlow(true)
    val dspEnabled: StateFlow<Boolean> = _dspEnabled

    private val _eqPresets = MutableStateFlow(StockPresets.stockEqPresets)
    val eqPresets: StateFlow<List<EqPreset>> = _eqPresets

    private val _fxPresets = MutableStateFlow(StockPresets.stockFxPresets)
    val fxPresets: StateFlow<List<FxPreset>> = _fxPresets

    private val _slotA = MutableStateFlow(makeInitialSlotA())
    private val _slotB = MutableStateFlow(makeInitialSlotB())
    val currentSlot: StateFlow<PipelineSlotState> = combine(_abSlot, _slotA, _slotB) { slot, a, b ->
        if (slot == AbSlot.A) a else b
    }.stateIn(viewModelScope, SharingStarted.Eagerly, _slotA.value)

    private val _settings = MutableStateFlow(AppSettings())
    val settings: StateFlow<AppSettings> = _settings

    private val _monitorSource = MutableStateFlow(MonitorSourceType.OFF)
    val monitorSource: StateFlow<MonitorSourceType> = _monitorSource

    private val _monitorFileName = MutableStateFlow<String?>(null)
    val monitorFileName: StateFlow<String?> = _monitorFileName

    private val _browserKind = MutableStateFlow<String?>(null)
    val browserKind: StateFlow<String?> = _browserKind

    private val _feedback = MutableStateFlow<Pair<String, Boolean>?>(null)
    val feedback: StateFlow<Pair<String, Boolean>?> = _feedback

    private val _spectrumBins = MutableStateFlow(FloatArray(64))
    val spectrumBins: StateFlow<FloatArray> = _spectrumBins

    private val _grDb = MutableStateFlow(0f)
    val grDb: StateFlow<Float> = _grDb

    private val _envRouteLabel = MutableStateFlow("Android Audio 48kHz")
    val envRouteLabel: StateFlow<String> = _envRouteLabel

    private val _dspDiagnostics = MutableStateFlow("")
    val dspDiagnostics: StateFlow<String> = _dspDiagnostics

    init {
        loadCustomPresetsFromPrefs()
        shizukuController.register()
        NativeDspBridge.nativeStart(_settings.value.sampleRateHz)
        syncDspEngine()
        refreshRouteLabel()

        viewModelScope.launch {
            var prevBound = false
            shizukuStatus.collect { st ->
                if (st.serviceBound && !prevBound) {
                    when (_settings.value.shizukuMode) {
                        ShizukuAudioMode.SHIZUKU_LOOPBACK -> activateShizukuLoopback(showErrorFeedback = false)
                        ShizukuAudioMode.DYNAMICS_GLOBAL -> syncShizukuGlobalEq()
                        ShizukuAudioMode.PLAYBACK_CAPTURE -> disableGlobalEqOnly()
                    }
                }
                prevBound = st.serviceBound
            }
        }

        viewModelScope.launch {
            while (true) {
                if (_monitorSource.value != MonitorSourceType.OFF) {
                    _spectrumBins.value = NativeDspBridge.nativeGetSpectrumBins()
                    _grDb.value = NativeDspBridge.nativeGetGrDb()
                } else {
                    _grDb.value = 0f
                }
                delay(50)
            }
        }
    }

    override fun onCleared() {
        shizukuController.unregister()
        NativeDspBridge.nativeStop()
        super.onCleared()
    }

    private fun makeInitialSlotA(): PipelineSlotState {
        val eq = StockPresets.stockEqPresets[1]
        val fx = StockPresets.stockFxPresets.first()
        return PipelineSlotState(
            preGainDb = eq.preGainDb,
            bandsL = eq.bandsL,
            bandsR = eq.bandsR ?: eq.bandsL,
            selectedBandIndex = 1,
            activeEqPresetId = eq.id,
            activeEqPresetName = eq.name,
            modules = fx.modules,
            activeFxPresetId = fx.id,
            activeFxPresetName = fx.name
        )
    }

    private fun makeInitialSlotB(): PipelineSlotState {
        val eq = StockPresets.stockEqPresets[0]
        val fx = StockPresets.stockFxPresets.last()
        return PipelineSlotState(
            preGainDb = eq.preGainDb,
            bandsL = eq.bandsL,
            bandsR = eq.bandsR ?: eq.bandsL,
            selectedBandIndex = 0,
            activeEqPresetId = eq.id,
            activeEqPresetName = eq.name,
            modules = fx.modules,
            activeFxPresetId = fx.id,
            activeFxPresetName = fx.name
        )
    }

    private fun updateCurrentSlot(block: (PipelineSlotState) -> PipelineSlotState) {
        if (_abSlot.value == AbSlot.A) _slotA.update(block) else _slotB.update(block)
        syncDspEngine()
    }

    fun refreshRouteLabel() {
        val label = shizukuController.detectOutputRouteLabel()
        val sr = NativeDspBridge.nativeGetSampleRate().takeIf { it > 0 } ?: _settings.value.sampleRateHz
        val khz = if (sr % 1000 == 0) "${sr / 1000}kHz" else "${sr / 1000f}kHz"
        _envRouteLabel.value = "$label $khz"
    }

    private fun refreshDspDiagnostics(slot: PipelineSlotState) {
        val kernels = NativeDspBridge.nativeGetKernelCount()
        val activeFx = NativeDspBridge.nativeGetActiveFxHandleCount()
        val sr = NativeDspBridge.nativeGetSampleRate().takeIf { it > 0 } ?: _settings.value.sampleRateHz
        _dspDiagnostics.value = "C++カーネル: ${kernels}種 / 有効FX: $activeFx/${slot.modules.size} (${sr}Hz)"
    }

    fun showFeedback(msg: String, isError: Boolean = false) {
        _feedback.value = msg to isError
        viewModelScope.launch {
            delay(3000)
            if (_feedback.value?.first == msg) _feedback.value = null
        }
    }

    fun setTab(tab: TabId) { _activeTab.value = tab }

    fun toggleAbSlot() {
        _abSlot.value = if (_abSlot.value == AbSlot.A) AbSlot.B else AbSlot.A
        syncDspEngine()
    }

    fun toggleDspEnabled() {
        val next = !_dspEnabled.value
        _dspEnabled.value = next
        DspStateStore.dspEnabled = next
        NativeDspBridge.nativeSetDspEnabled(next)
        syncShizukuGlobalEq()
    }

    fun selectBand(index: Int) = updateCurrentSlot { it.copy(selectedBandIndex = index) }

    fun updateBand(index: Int, freqHz: Float? = null, gainDb: Float? = null, q: Float? = null) {
        updateCurrentSlot { prev ->
            if (prev.eqLocked) return@updateCurrentSlot prev
            fun patchBand(b: EqBand) = b.copy(
                freqHz = freqHz ?: b.freqHz,
                gainDb = gainDb ?: b.gainDb,
                q = q ?: b.q
            )
            when (prev.chMode) {
                ChannelMode.LR -> {
                    val ref = if (prev.lastEditedChannel == "R") prev.bandsR else prev.bandsL
                    val patched = patchBand(ref[index])
                    prev.copy(
                        bandsL = prev.bandsL.mapIndexed { i, b -> if (i == index) patched else b },
                        bandsR = prev.bandsR.mapIndexed { i, b -> if (i == index) patched else b },
                        eqModified = true
                    )
                }
                ChannelMode.L -> prev.copy(
                    bandsL = prev.bandsL.mapIndexed { i, b -> if (i == index) patchBand(b) else b },
                    lastEditedChannel = "L",
                    eqModified = true
                )
                ChannelMode.R -> prev.copy(
                    bandsR = prev.bandsR.mapIndexed { i, b -> if (i == index) patchBand(b) else b },
                    lastEditedChannel = "R",
                    eqModified = true
                )
            }
        }
    }

    fun changePreGain(nextDb: Float) = updateCurrentSlot {
        if (it.preGainLocked) it else it.copy(preGainDb = nextDb, eqModified = true)
    }

    fun togglePreGainLock() = updateCurrentSlot { it.copy(preGainLocked = !it.preGainLocked) }
    fun toggleEqLock() = updateCurrentSlot { it.copy(eqLocked = !it.eqLocked) }
    fun changeChannelMode(mode: ChannelMode) = updateCurrentSlot {
        it.copy(
            chMode = mode,
            lastEditedChannel = when (mode) {
                ChannelMode.L -> "L"
                ChannelMode.R -> "R"
                ChannelMode.LR -> it.lastEditedChannel
            }
        )
    }

    fun openBrowser(kind: String?) { _browserKind.value = kind }

    fun applyEqPreset(id: String) {
        val p = _eqPresets.value.find { it.id == id } ?: return
        val now = System.currentTimeMillis()
        _eqPresets.update { list -> list.map { if (it.id == id) it.copy(lastUsedEpochMs = now) else it } }
        updateCurrentSlot { prev ->
            when (p.targetChannel) {
                PresetTargetChannel.L -> prev.copy(
                    preGainDb = if (prev.preGainLocked) prev.preGainDb else p.preGainDb,
                    chMode = ChannelMode.L,
                    lastEditedChannel = "L",
                    bandsL = p.bandsL,
                    selectedBandIndex = prev.selectedBandIndex.coerceAtMost((p.bandsL.size - 1).coerceAtLeast(0)),
                    activeEqPresetId = p.id,
                    activeEqPresetName = p.name,
                    eqModified = false
                )
                PresetTargetChannel.R -> {
                    val rBands = p.bandsR ?: p.bandsL
                    prev.copy(
                        preGainDb = if (prev.preGainLocked) prev.preGainDb else p.preGainDb,
                        chMode = ChannelMode.R,
                        lastEditedChannel = "R",
                        bandsR = rBands,
                        selectedBandIndex = prev.selectedBandIndex.coerceAtMost((rBands.size - 1).coerceAtLeast(0)),
                        activeEqPresetId = p.id,
                        activeEqPresetName = p.name,
                        eqModified = false
                    )
                }
                else -> {
                    val separateR = p.bandsR != null
                    prev.copy(
                        preGainDb = if (prev.preGainLocked) prev.preGainDb else p.preGainDb,
                        chMode = if (separateR) ChannelMode.L else ChannelMode.LR,
                        lastEditedChannel = "L",
                        bandsL = p.bandsL,
                        bandsR = p.bandsR ?: p.bandsL,
                        selectedBandIndex = prev.selectedBandIndex.coerceAtMost((p.bandsL.size - 1).coerceAtLeast(0)),
                        activeEqPresetId = p.id,
                        activeEqPresetName = p.name,
                        eqModified = false
                    )
                }
            }
        }
        _browserKind.value = null
    }

    fun updateActiveEqPreset() {
        val slot = currentSlot.value
        val id = slot.activeEqPresetId ?: return
        val target = _eqPresets.value.find { it.id == id } ?: return
        val separate = slot.bandsL != slot.bandsR
        val nextCh = when {
            target.targetChannel == PresetTargetChannel.L && slot.chMode == ChannelMode.L -> PresetTargetChannel.L
            target.targetChannel == PresetTargetChannel.R && slot.chMode == ChannelMode.R -> PresetTargetChannel.R
            separate -> PresetTargetChannel.L_SLASH_R
            else -> PresetTargetChannel.LR
        }
        _eqPresets.update { list ->
            list.map {
                if (it.id == id) it.copy(
                    preGainDb = slot.preGainDb,
                    targetChannel = nextCh,
                    bandsL = if (nextCh == PresetTargetChannel.R) slot.bandsR else slot.bandsL,
                    bandsR = if (nextCh == PresetTargetChannel.LR || nextCh == PresetTargetChannel.L) null else slot.bandsR,
                    lastUsedEpochMs = System.currentTimeMillis()
                ) else it
            }
        }
        updateCurrentSlot { it.copy(eqModified = false) }
        saveCustomPresetsToPrefs()
        showFeedback("EQプリセット「${target.name}」を更新しました")
    }

    fun addFxModule(typeName: String) {
        updateCurrentSlot { prev ->
            if (prev.modules.any { it.type == typeName }) return@updateCurrentSlot prev
            prev.copy(
                modules = prev.modules + StockPresets.createDefaultFxModule(typeName),
                fxModified = true
            )
        }
    }

    fun toggleAllFxExpand() = updateCurrentSlot { prev ->
        val anyExp = prev.modules.any { it.expanded }
        prev.copy(modules = prev.modules.map { it.copy(expanded = !anyExp) })
    }

    fun toggleFxExpand(id: String) = updateCurrentSlot { prev ->
        prev.copy(modules = prev.modules.map { if (it.id == id) it.copy(expanded = !it.expanded) else it })
    }

    fun toggleFxLock(id: String) = updateCurrentSlot { prev ->
        prev.copy(modules = prev.modules.map { if (it.id == id) it.copy(locked = !it.locked) else it })
    }

    fun toggleFxEnabled(id: String) = updateCurrentSlot { prev ->
        prev.copy(
            modules = prev.modules.map { if (it.id == id) it.copy(enabled = !it.enabled) else it },
            fxModified = true
        )
    }

    fun deleteFxModule(id: String) = updateCurrentSlot { prev ->
        prev.copy(modules = prev.modules.filterNot { it.id == id }, fxModified = true)
    }

    fun moveFxModule(from: Int, to: Int) = updateCurrentSlot { prev ->
        if (from !in prev.modules.indices || to !in prev.modules.indices || from == to) return@updateCurrentSlot prev
        val next = prev.modules.toMutableList()
        val item = next.removeAt(from)
        next.add(to, item)
        prev.copy(modules = next, fxModified = true)
    }

    fun updateFxParam(moduleId: String, fieldName: String, index: Int, value: Float) {
        updateCurrentSlot { prev ->
            prev.copy(
                modules = prev.modules.map { m ->
                    if (m.id == moduleId && !m.locked) {
                        val list = (m.params[fieldName] ?: listOf(value)).toMutableList()
                        while (list.size <= index) list.add(0f)
                        list[index] = value
                        m.copy(params = m.params + (fieldName to list))
                    } else m
                },
                fxModified = true
            )
        }
    }

    fun applyFxPreset(id: String) {
        val p = _fxPresets.value.find { it.id == id } ?: return
        val now = System.currentTimeMillis()
        _fxPresets.update { list -> list.map { if (it.id == id) it.copy(lastUsedEpochMs = now) else it } }
        updateCurrentSlot { prev ->
            prev.copy(
                modules = p.modules.map { it.copy(id = "fx_${System.nanoTime()}") },
                activeFxPresetId = p.id,
                activeFxPresetName = p.name,
                fxModified = false
            )
        }
        _browserKind.value = null
    }

    fun updateActiveFxPreset() {
        val slot = currentSlot.value
        val id = slot.activeFxPresetId ?: return
        val target = _fxPresets.value.find { it.id == id } ?: return
        _fxPresets.update { list ->
            list.map { if (it.id == id) it.copy(modules = slot.modules, lastUsedEpochMs = System.currentTimeMillis()) else it }
        }
        updateCurrentSlot { it.copy(fxModified = false) }
        saveCustomPresetsToPrefs()
        showFeedback("FXプリセット「${target.name}」を更新しました")
    }

    fun saveNewCustomPreset(name: String) {
        val slot = currentSlot.value
        val now = System.currentTimeMillis()
        if (_browserKind.value == "eq") {
            val singleL = slot.chMode == ChannelMode.L
            val singleR = slot.chMode == ChannelMode.R
            val preset = EqPreset(
                id = "eq_custom_$now",
                name = name,
                category = "Custom",
                isFavorite = false,
                lastUsedEpochMs = now,
                preGainDb = slot.preGainDb,
                targetChannel = when {
                    singleL -> PresetTargetChannel.L
                    singleR -> PresetTargetChannel.R
                    else -> PresetTargetChannel.LR
                },
                bandsL = if (singleR) slot.bandsR else slot.bandsL,
                bandsR = if (singleR) slot.bandsR else null
            )
            _eqPresets.update { listOf(preset) + it }
            updateCurrentSlot { it.copy(activeEqPresetId = preset.id, activeEqPresetName = preset.name, eqModified = false) }
            showFeedback("EQプリセット「$name」を保存しました")
        } else if (_browserKind.value == "fx") {
            val preset = FxPreset(
                id = "fx_custom_$now",
                name = name,
                category = "Custom",
                isFavorite = false,
                lastUsedEpochMs = now,
                modules = slot.modules
            )
            _fxPresets.update { listOf(preset) + it }
            updateCurrentSlot { it.copy(activeFxPresetId = preset.id, activeFxPresetName = preset.name, fxModified = false) }
            showFeedback("FXプリセット「$name」を保存しました")
        }
        saveCustomPresetsToPrefs()
    }

    fun toggleFavoritePreset(id: String) {
        if (_browserKind.value == "eq") {
            _eqPresets.update { list -> list.map { if (it.id == id) it.copy(isFavorite = !it.isFavorite) else it } }
        } else {
            _fxPresets.update { list -> list.map { if (it.id == id) it.copy(isFavorite = !it.isFavorite) else it } }
        }
        saveCustomPresetsToPrefs()
    }

    fun deletePreset(id: String) {
        if (_browserKind.value == "eq") {
            _eqPresets.update { it.filterNot { p -> p.id == id } }
        } else {
            _fxPresets.update { it.filterNot { p -> p.id == id } }
        }
        saveCustomPresetsToPrefs()
        showFeedback("プリセットを削除しました")
    }

    fun importTxt(text: String, fileName: String) {
        val parsed = EqualizerApoParser.parseTxt(text, fileName)
        if (parsed.eqPresets.isEmpty() && parsed.fxPresets.isEmpty()) {
            showFeedback("有効なテキストプリセットが見つかりません", isError = true)
            return
        }
        if (parsed.eqPresets.isNotEmpty()) _eqPresets.update { parsed.eqPresets + it }
        if (parsed.fxPresets.isNotEmpty()) _fxPresets.update { parsed.fxPresets + it }
        saveCustomPresetsToPrefs()
        showFeedback("EQ ${parsed.eqPresets.size}件 / FX ${parsed.fxPresets.size}件をインポートしました")
    }

    fun selectShizukuMode(mode: ShizukuAudioMode) {
        _settings.update { it.copy(shizukuMode = mode) }
        when (mode) {
            ShizukuAudioMode.SHIZUKU_LOOPBACK -> {
                disableGlobalEqOnly()
                stopForegroundCapture()
                activateShizukuLoopback(showErrorFeedback = true)
            }
            ShizukuAudioMode.DYNAMICS_GLOBAL -> {
                shizukuController.stopLoopbackCapture()
                stopForegroundCapture()
                syncShizukuGlobalEq()
                showFeedback("標準グローバルEQモードへ切り替えました")
            }
            ShizukuAudioMode.PLAYBACK_CAPTURE -> {
                shizukuController.stopLoopbackCapture()
                disableGlobalEqOnly()
            }
        }
    }

    fun activateShizukuLoopback(showErrorFeedback: Boolean) {
        if (!shizukuStatus.value.serviceBound) {
            if (showErrorFeedback) showFeedback("先に「Shizuku サービス連携」を完了してください", isError = true)
            return
        }
        disableGlobalEqOnly()
        val sr = NativeDspBridge.nativeGetSampleRate().takeIf { it > 0 } ?: 48000
        val pfd = shizukuController.startLoopbackCapture(sr)
        if (pfd != null) {
            selectMonitorSource(MonitorSourceType.OFF)
            DspForegroundService.pendingLoopbackPfd.getAndSet(pfd)?.let { old -> runCatching { old.close() } }
            val app = getApplication<Application>()
            val svcIntent = Intent(app, DspForegroundService::class.java).apply {
                action = DspForegroundService.ACTION_START_PIPE_CAPTURE
            }
            ContextCompat.startForegroundService(app, svcIntent)
            if (showErrorFeedback) showFeedback("Shizuku排他ループバックを開始しました (${sr}Hz)")
        } else if (showErrorFeedback) {
            showFeedback(
                "端末制限により排他ループバック不可 (${shizukuStatus.value.diagnostics})。標準EQまたは画面収録方式をご利用ください",
                isError = true
            )
        }
    }

    fun onMediaProjectionGranted(resultCode: Int, data: Intent) {
        _settings.update { it.copy(shizukuMode = ShizukuAudioMode.PLAYBACK_CAPTURE) }
        shizukuController.stopLoopbackCapture()
        disableGlobalEqOnly()
        selectMonitorSource(MonitorSourceType.OFF)
        val app = getApplication<Application>()
        val svcIntent = Intent(app, DspForegroundService::class.java).apply {
            putExtra(DspForegroundService.EXTRA_RESULT_CODE, resultCode)
            putExtra(DspForegroundService.EXTRA_RESULT_DATA, data)
        }
        ContextCompat.startForegroundService(app, svcIntent)
        showFeedback("内部音声キャプチャを開始しました (自己UID除外・ループ防止済)")
    }

    private fun stopForegroundCapture() {
        val app = getApplication<Application>()
        app.startService(Intent(app, DspForegroundService::class.java).apply {
            action = DspForegroundService.ACTION_STOP_CAPTURE
        })
    }

    fun updateSettings(transform: (AppSettings) -> AppSettings) {
        val prevSr = _settings.value.sampleRateHz
        _settings.update(transform)
        if (_settings.value.sampleRateHz != prevSr) {
            NativeDspBridge.nativeRestart(_settings.value.sampleRateHz)
            syncDspEngine()
            refreshRouteLabel()
            if (_settings.value.shizukuMode == ShizukuAudioMode.SHIZUKU_LOOPBACK && shizukuStatus.value.serviceBound) {
                activateShizukuLoopback(showErrorFeedback = false)
            }
        }
        syncShizukuGlobalEq()
    }

    fun restartAudioEngine() {
        NativeDspBridge.nativeRestart(_settings.value.sampleRateHz)
        syncDspEngine()
        refreshRouteLabel()
        if (_settings.value.shizukuMode == ShizukuAudioMode.SHIZUKU_LOOPBACK && shizukuStatus.value.serviceBound) {
            activateShizukuLoopback(showErrorFeedback = false)
        }
        showFeedback("オーディオエンジンを再起動しました")
    }

    fun selectMonitorSource(source: MonitorSourceType) {
        _monitorSource.value = source
        NativeDspBridge.nativeSetMonitorSource(source.ordinalVal)
    }

    fun loadAudioFileToMonitor(uri: Uri, displayName: String) {
        viewModelScope.launch(Dispatchers.IO) {
            val pcm = decodeUriToStereoFloat(uri)
            if (pcm != null && pcm.isNotEmpty()) {
                NativeDspBridge.nativeSetPcmLoop(pcm)
                _monitorFileName.value = displayName
                _monitorSource.value = MonitorSourceType.CUSTOM_FILE
                NativeDspBridge.nativeSetMonitorSource(MonitorSourceType.CUSTOM_FILE.ordinalVal)
                showFeedback("「$displayName」を読み込みました")
            } else {
                showFeedback("音声ファイルのデコードに失敗しました", isError = true)
            }
        }
    }

    private fun decodeUriToStereoFloat(uri: Uri): FloatArray? = runCatching {
        val extractor = MediaExtractor()
        extractor.setDataSource(getApplication(), uri, null)
        var trackIdx = -1
        var format: MediaFormat? = null
        for (i in 0 until extractor.trackCount) {
            val f = extractor.getTrackFormat(i)
            if (f.getString(MediaFormat.KEY_MIME)?.startsWith("audio/") == true) {
                trackIdx = i; format = f; break
            }
        }
        if (trackIdx < 0 || format == null) return null
        extractor.selectTrack(trackIdx)
        val mime = format.getString(MediaFormat.KEY_MIME)!!
        val codec = MediaCodec.createDecoderByType(mime)
        codec.configure(format, null, null, 0)
        codec.start()

        val outList = ArrayList<Float>(48000 * 10)
        val info = MediaCodec.BufferInfo()
        val maxSamples = 48000 * 30 * 2
        var inputDone = false
        var outputDone = false
        var channels = format.getInteger(MediaFormat.KEY_CHANNEL_COUNT)

        while (!outputDone && outList.size < maxSamples) {
            if (!inputDone) {
                val inIdx = codec.dequeueInputBuffer(5000)
                if (inIdx >= 0) {
                    val buf = codec.getInputBuffer(inIdx)!!
                    val size = extractor.readSampleData(buf, 0)
                    if (size < 0) {
                        codec.queueInputBuffer(inIdx, 0, 0, 0, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
                        inputDone = true
                    } else {
                        codec.queueInputBuffer(inIdx, 0, size, extractor.sampleTime, 0)
                        extractor.advance()
                    }
                }
            }
            val outIdx = codec.dequeueOutputBuffer(info, 5000)
            if (outIdx == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                channels = codec.outputFormat.getInteger(MediaFormat.KEY_CHANNEL_COUNT)
            } else if (outIdx >= 0) {
                val buf = codec.getOutputBuffer(outIdx)!!
                buf.order(ByteOrder.LITTLE_ENDIAN)
                val shortBuf = buf.asShortBuffer()
                val count = info.size / 2
                var i = 0
                while (i < count && outList.size < maxSamples) {
                    val l = shortBuf.get(i) / 32768f
                    val r = if (channels >= 2 && i + 1 < count) shortBuf.get(i + 1) / 32768f else l
                    outList.add(l)
                    outList.add(r)
                    i += channels.coerceAtLeast(1)
                }
                codec.releaseOutputBuffer(outIdx, false)
                if ((info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0) outputDone = true
            }
        }
        codec.stop(); codec.release(); extractor.release()
        outList.toFloatArray()
    }.getOrNull()

    private fun syncDspEngine() {
        val slot = currentSlot.value
        val packedL = BiquadResponseMath.packFifteenBandPeqBlocks(slot.bandsL)
        val packedR = BiquadResponseMath.packFifteenBandPeqBlocks(slot.bandsR)
        NativeDspBridge.nativeUpdateEq(
            slot.preGainDb,
            packedL, packedL.size / 76,
            packedR, packedR.size / 76
        )

        val typeNames = Array(slot.modules.size) { slot.modules[it].type }
        val enabled = BooleanArray(slot.modules.size) { slot.modules[it].enabled }
        val hashes = LongArray(slot.modules.size)
        val paramArrays = Array(slot.modules.size) { idx ->
            val mod = slot.modules[idx]
            val spec = GeneratedEffeTuneCatalog.plugins.find { it.typeName == mod.type }
            hashes[idx] = spec?.paramsHash ?: 0L
            if (spec == null) {
                FloatArray(0)
            } else {
                val packed = FloatArray(spec.floatCount)
                var offset = 0
                for (fld in spec.fields) {
                    val vals = mod.params[fld.name] ?: fld.defaults
                    for (j in 0 until fld.count) {
                        if (offset < packed.size) {
                            packed[offset++] = (vals.getOrNull(j) ?: fld.defaults.getOrElse(j) { 0f })
                                .coerceIn(fld.min, fld.max)
                        }
                    }
                }
                packed
            }
        }
        NativeDspBridge.nativeUpdateFxChain(typeNames, enabled, hashes, paramArrays)
        refreshDspDiagnostics(slot)
        syncShizukuGlobalEq()
    }

    private fun disableGlobalEqOnly() {
        shizukuController.applyGlobalEq(false, 0f, floatArrayOf(), floatArrayOf(), floatArrayOf())
    }

    private fun syncShizukuGlobalEq() {
        if (_settings.value.shizukuMode != ShizukuAudioMode.DYNAMICS_GLOBAL) {
            disableGlobalEqOnly()
            return
        }
        val slot = currentSlot.value
        val activeBands = if (slot.chMode == ChannelMode.R) slot.bandsR else slot.bandsL
        shizukuController.applyGlobalEq(
            enabled = _dspEnabled.value,
            preGainDb = slot.preGainDb,
            freqs = activeBands.map { it.freqHz }.toFloatArray(),
            gains = activeBands.map { it.gainDb }.toFloatArray(),
            qs = activeBands.map { it.q }.toFloatArray()
        )
    }

    private fun saveCustomPresetsToPrefs() {
        val bundle = EqualizerApoParser.serializeBundle(_eqPresets.value, _fxPresets.value)
        prefs.edit().putString("saved_bundle_txt_v2", bundle).apply()
    }

    private fun loadCustomPresetsFromPrefs() {
        val saved = prefs.getString("saved_bundle_txt_v2", null) ?: return
        runCatching {
            val parsed = EqualizerApoParser.parseTxt(saved, "Saved")
            if (parsed.eqPresets.isNotEmpty()) _eqPresets.value = parsed.eqPresets
            if (parsed.fxPresets.isNotEmpty()) _fxPresets.value = parsed.fxPresets
        }
    }
}
