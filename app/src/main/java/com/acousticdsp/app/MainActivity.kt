package com.acousticdsp.app

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.media.projection.MediaProjectionManager
import android.net.Uri
import android.os.Bundle
import android.provider.OpenableColumns
import androidx.activity.ComponentActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.activity.viewModels
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.ContextCompat
import com.acousticdsp.app.data.EqualizerApoParser
import com.acousticdsp.app.model.AbSlot
import com.acousticdsp.app.model.MonitorSourceType
import com.acousticdsp.app.model.ShizukuAudioMode
import com.acousticdsp.app.model.TabId
import com.acousticdsp.app.service.DspForegroundService
import com.acousticdsp.app.ui.screens.*
import com.acousticdsp.app.ui.theme.DspColors

class MainActivity : ComponentActivity() {
    private val vm: DspViewModel by viewModels()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        vm.refreshRouteLabel()
        ContextCompat.startForegroundService(this, Intent(this, DspForegroundService::class.java))

        setContent {
            val activeTab by vm.activeTab.collectAsState()
            val abSlot by vm.abSlot.collectAsState()
            val dspEnabled by vm.dspEnabled.collectAsState()
            val slot by vm.currentSlot.collectAsState()
            val eqPresets by vm.eqPresets.collectAsState()
            val fxPresets by vm.fxPresets.collectAsState()
            val settings by vm.settings.collectAsState()
            val shizukuStatus by vm.shizukuStatus.collectAsState()
            val envRouteLabel by vm.envRouteLabel.collectAsState()
            val dspDiagnostics by vm.dspDiagnostics.collectAsState()
            val monitorSource by vm.monitorSource.collectAsState()
            val monitorFileName by vm.monitorFileName.collectAsState()
            val browserKind by vm.browserKind.collectAsState()
            val feedback by vm.feedback.collectAsState()
            val spectrumBins by vm.spectrumBins.collectAsState()
            val grDb by vm.grDb.collectAsState()

            val context = LocalContext.current
            var pendingExportText by remember { mutableStateOf<String?>(null) }

            val importTxtLauncher = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri: Uri? ->
                uri ?: return@rememberLauncherForActivityResult
                val text = context.contentResolver.openInputStream(uri)?.bufferedReader()?.use { it.readText() } ?: return@rememberLauncherForActivityResult
                val name = queryFileName(uri) ?: "Imported.txt"
                vm.importTxt(text, name)
            }

            val exportTxtLauncher = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("text/plain")) { uri: Uri? ->
                val data = pendingExportText ?: return@rememberLauncherForActivityResult
                pendingExportText = null
                uri ?: return@rememberLauncherForActivityResult
                context.contentResolver.openOutputStream(uri)?.bufferedWriter()?.use { it.write(data) }
                vm.showFeedback(".txtファイルを保存しました")
            }

            val audioPickerLauncher = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri: Uri? ->
                uri ?: return@rememberLauncherForActivityResult
                vm.loadAudioFileToMonitor(uri, queryFileName(uri) ?: "Audio")
            }

            val projectionLauncher = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) { res ->
                if (res.resultCode == Activity.RESULT_OK && res.data != null) {
                    vm.onMediaProjectionGranted(res.resultCode, res.data!!)
                }
            }

            val recordAudioPermLauncher = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
                if (granted) {
                    val mpm = context.getSystemService(MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
                    projectionLauncher.launch(mpm.createScreenCaptureIntent())
                } else {
                    vm.showFeedback("内部音声キャプチャには録音権限が必要です", isError = true)
                }
            }

            Column(
                modifier = Modifier
                    .fillMaxSize()
                    .background(DspColors.Bg)
                    .systemBarsPadding()
            ) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(48.dp)
                        .background(DspColors.Surface1)
                        .padding(horizontal = 14.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Row(modifier = Modifier.weight(1f), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Box(Modifier.size(6.dp).background(if (dspEnabled) DspColors.Cyan else DspColors.TextTertiary))
                        Text(envRouteLabel, color = DspColors.TextPrimary, fontSize = 12.sp, fontFamily = FontFamily.Monospace, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
                        Box(
                            modifier = Modifier
                                .height(26.dp)
                                .clip(RoundedCornerShape(4.dp))
                                .background(if (shizukuStatus.isConnected) DspColors.CyanDim else DspColors.AmberDim)
                                .border(1.dp, if (shizukuStatus.isConnected) DspColors.Cyan else DspColors.Amber, RoundedCornerShape(4.dp))
                                .padding(horizontal = 8.dp),
                            contentAlignment = Alignment.Center
                        ) {
                            Text(if (shizukuStatus.isConnected) "Shizuku 連携済" else "Shizuku 未連携", color = if (shizukuStatus.isConnected) DspColors.Cyan else DspColors.Amber, fontSize = 11.sp, fontFamily = FontFamily.Monospace)
                        }
                    }

                    Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
                        Box(
                            modifier = Modifier
                                .height(32.dp)
                                .clip(RoundedCornerShape(4.dp))
                                .background(DspColors.Surface2)
                                .clickable { vm.toggleAbSlot() }
                                .padding(horizontal = 10.dp),
                            contentAlignment = Alignment.Center
                        ) {
                            Row(horizontalArrangement = Arrangement.spacedBy(2.dp)) {
                                Text("A", color = if (abSlot == AbSlot.A) DspColors.Cyan else DspColors.TextTertiary, fontSize = 12.sp, fontFamily = FontFamily.Monospace, fontWeight = FontWeight.Bold)
                                Text("/", color = DspColors.TextTertiary, fontSize = 12.sp, fontFamily = FontFamily.Monospace)
                                Text("B", color = if (abSlot == AbSlot.B) DspColors.Cyan else DspColors.TextTertiary, fontSize = 12.sp, fontFamily = FontFamily.Monospace, fontWeight = FontWeight.Bold)
                            }
                        }

                        Box(
                            modifier = Modifier
                                .height(32.dp)
                                .clip(RoundedCornerShape(4.dp))
                                .background(if (dspEnabled) DspColors.CyanDim else DspColors.Surface2)
                                .border(1.dp, if (dspEnabled) DspColors.Cyan else DspColors.Hairline, RoundedCornerShape(4.dp))
                                .clickable { vm.toggleDspEnabled() }
                                .padding(horizontal = 10.dp),
                            contentAlignment = Alignment.Center
                        ) {
                            Text(if (dspEnabled) "DSP ON" else "BYPASS", color = if (dspEnabled) DspColors.TextPrimary else DspColors.TextTertiary, fontSize = 12.sp, fontFamily = FontFamily.Monospace, fontWeight = FontWeight.Medium)
                        }
                    }
                }
                HorizontalDivider(color = DspColors.Hairline)

                feedback?.let { (msg, isErr) ->
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .background(if (isErr) DspColors.AmberDim else DspColors.CyanDim)
                            .padding(horizontal = 14.dp, vertical = 8.dp)
                    ) {
                        Text(msg, color = if (isErr) DspColors.Amber else DspColors.TextPrimary, fontSize = 12.sp)
                    }
                    HorizontalDivider(color = if (isErr) DspColors.Amber else DspColors.Cyan)
                }

                Box(modifier = Modifier.fillMaxWidth().weight(1f).padding(12.dp)) {
                    when (activeTab) {
                        TabId.EQ -> EqScreen(
                            slot = slot,
                            eqPresetCount = eqPresets.size,
                            sampleRateHz = settings.sampleRateHz,
                            longPressMs = settings.longPressMs,
                            spectrumBins = spectrumBins,
                            isMonitoring = monitorSource != MonitorSourceType.OFF,
                            onOpenPresetBrowser = { vm.openBrowser("eq") },
                            onUpdatePreset = { vm.updateActiveEqPreset() },
                            onSelectBand = { vm.selectBand(it) },
                            onUpdateBand = { idx, f, g, q -> vm.updateBand(idx, f, g, q) },
                            onChangePreGain = { vm.changePreGain(it) },
                            onTogglePreGainLock = { vm.togglePreGainLock() },
                            onToggleEqLock = { vm.toggleEqLock() },
                            onChangeChannelMode = { vm.changeChannelMode(it) }
                        )
                        TabId.FX_VIEW -> FxPipelineScreen(
                            slot = slot,
                            fxPresetCount = fxPresets.size,
                            longPressMs = settings.longPressMs,
                            grDb = grDb,
                            isMonitoring = monitorSource != MonitorSourceType.OFF,
                            onOpenPresetBrowser = { vm.openBrowser("fx") },
                            onUpdatePreset = { vm.updateActiveFxPreset() },
                            onOpenLibrary = { vm.setTab(TabId.FX_PICK) },
                            onToggleAllExpand = { vm.toggleAllFxExpand() },
                            onToggleExpand = { vm.toggleFxExpand(it) },
                            onToggleLock = { vm.toggleFxLock(it) },
                            onToggleEnabled = { vm.toggleFxEnabled(it) },
                            onDeleteModule = { vm.deleteFxModule(it) },
                            onMoveModule = { from, to -> vm.moveFxModule(from, to) },
                            onUpdateParam = { mId, k, idx, v -> vm.updateFxParam(mId, k, idx, v) }
                        )
                        TabId.FX_PICK -> FxLibraryScreen(
                            addedModuleTypes = slot.modules.map { it.type },
                            onAddModule = { vm.addFxModule(it) }
                        )
                        TabId.SETTINGS -> SettingsScreen(
                            settings = settings,
                            shizukuStatus = shizukuStatus,
                            envRouteLabel = envRouteLabel,
                            dspDiagnostics = dspDiagnostics,
                            monitorSource = monitorSource,
                            monitorFileName = monitorFileName,
                            onRequestShizuku = { vm.shizukuController.requestPermission() },
                            onSelectShizukuMode = { mode ->
                                if (mode == ShizukuAudioMode.PLAYBACK_CAPTURE) {
                                    vm.selectShizukuMode(mode)
                                    val hasRecPerm = ContextCompat.checkSelfPermission(
                                        context,
                                        Manifest.permission.RECORD_AUDIO
                                    ) == PackageManager.PERMISSION_GRANTED
                                    if (hasRecPerm) {
                                        val mpm = context.getSystemService(MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
                                        projectionLauncher.launch(mpm.createScreenCaptureIntent())
                                    } else {
                                        recordAudioPermLauncher.launch(Manifest.permission.RECORD_AUDIO)
                                    }
                                } else {
                                    vm.selectShizukuMode(mode)
                                }
                            },
                            onUpdateSettings = { vm.updateSettings(it) },
                            onExportAll = {
                                pendingExportText = EqualizerApoParser.serializeBundle(eqPresets, fxPresets)
                                exportTxtLauncher.launch("acoustic_dsp_backup.txt")
                            },
                            onImportTxt = { importTxtLauncher.launch(arrayOf("text/plain", "*/*")) },
                            onRestartEngine = { vm.restartAudioEngine() },
                            onSelectMonitorSource = { vm.selectMonitorSource(it) },
                            onPickAudioFile = { audioPickerLauncher.launch(arrayOf("audio/*")) }
                        )
                    }
                }

                HorizontalDivider(color = DspColors.Hairline)
                Row(modifier = Modifier.fillMaxWidth().height(56.dp).background(DspColors.Surface1)) {
                    val tabs = listOf(
                        Triple(TabId.EQ, "EQ", Icons.Filled.Tune),
                        Triple(TabId.FX_VIEW, "FX", Icons.Filled.Layers),
                        Triple(TabId.FX_PICK, "Select", Icons.Filled.AddCircleOutline),
                        Triple(TabId.SETTINGS, "Option", Icons.Filled.Settings)
                    )
                    tabs.forEach { (tab, label, icon) ->
                        val active = activeTab == tab
                        Column(
                            modifier = Modifier
                                .weight(1f)
                                .fillMaxHeight()
                                .background(if (active) DspColors.Surface2 else DspColors.Surface1)
                                .clickable { vm.setTab(tab) },
                            horizontalAlignment = Alignment.CenterHorizontally,
                            verticalArrangement = Arrangement.Center
                        ) {
                            Icon(icon, contentDescription = label, tint = if (active) DspColors.Cyan else DspColors.TextSecondary, modifier = Modifier.size(18.dp))
                            Text(label, color = if (active) DspColors.Cyan else DspColors.TextSecondary, fontSize = 11.sp, fontWeight = FontWeight.Medium)
                        }
                    }
                }
            }

            browserKind?.let { kind ->
                PresetBrowserSheet(
                    kind = kind,
                    eqPresets = eqPresets,
                    fxPresets = fxPresets,
                    activeEqId = slot.activeEqPresetId,
                    activeFxId = slot.activeFxPresetId,
                    onSwitchKind = { vm.openBrowser(it) },
                    onClose = { vm.openBrowser(null) },
                    onApplyPreset = { id -> if (kind == "eq") vm.applyEqPreset(id) else vm.applyFxPreset(id) },
                    onToggleFavorite = { vm.toggleFavoritePreset(it) },
                    onExportSingle = { id ->
                        if (kind == "eq") {
                            eqPresets.find { it.id == id }?.let { p ->
                                pendingExportText = EqualizerApoParser.serializeEqPreset(p)
                                exportTxtLauncher.launch("${p.name}.txt")
                            }
                        } else {
                            fxPresets.find { it.id == id }?.let { p ->
                                pendingExportText = EqualizerApoParser.serializeFxPreset(p)
                                exportTxtLauncher.launch("${p.name}.txt")
                            }
                        }
                    },
                    onDeletePreset = { vm.deletePreset(it) },
                    onSaveCustom = { vm.saveNewCustomPreset(it) },
                    onExportKindAll = {
                        pendingExportText = if (kind == "eq") {
                            EqualizerApoParser.serializeBundle(eqPresets, emptyList())
                        } else {
                            EqualizerApoParser.serializeBundle(emptyList(), fxPresets)
                        }
                        exportTxtLauncher.launch("${kind}_presets.txt")
                    },
                    onImportTxt = { importTxtLauncher.launch(arrayOf("text/plain", "*/*")) }
                )
            }
        }
    }

    private fun queryFileName(uri: Uri): String? {
        return contentResolver.query(uri, null, null, null, null)?.use { c ->
            val idx = c.getColumnIndex(OpenableColumns.DISPLAY_NAME)
            if (idx >= 0 && c.moveToFirst()) c.getString(idx) else null
        }
    }
}
