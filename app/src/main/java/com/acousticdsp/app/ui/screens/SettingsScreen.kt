package com.acousticdsp.app.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.acousticdsp.app.dsp.GeneratedEffeTuneCatalog
import com.acousticdsp.app.model.AppSettings
import com.acousticdsp.app.model.MonitorSourceType
import com.acousticdsp.app.model.ShizukuAudioMode
import com.acousticdsp.app.shizuku.ShizukuStatus
import com.acousticdsp.app.ui.theme.DspColors

@Composable
fun SettingsScreen(
    settings: AppSettings,
    shizukuStatus: ShizukuStatus,
    envRouteLabel: String,
    dspDiagnostics: String,
    monitorSource: MonitorSourceType,
    monitorFileName: String?,
    onRequestShizuku: () -> Unit,
    onSelectShizukuMode: (ShizukuAudioMode) -> Unit,
    onUpdateSettings: ((AppSettings) -> AppSettings) -> Unit,
    onExportAll: () -> Unit,
    onImportTxt: () -> Unit,
    onRestartEngine: () -> Unit,
    onSelectMonitorSource: (MonitorSourceType) -> Unit,
    onPickAudioFile: () -> Unit
) {
    Column(
        modifier = Modifier.fillMaxSize().verticalScroll(rememberScrollState()),
        verticalArrangement = Arrangement.spacedBy(10.dp)
    ) {
        Column(
            modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(6.dp)).background(DspColors.Surface1).padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp)
        ) {
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Text("Shizuku サービス連携 & 音声経路", color = DspColors.TextPrimary, fontSize = 13.sp, fontWeight = FontWeight.Medium)
                    Text("検出環境: $envRouteLabel", color = DspColors.TextSecondary, fontSize = 12.sp)
                    if (dspDiagnostics.isNotBlank()) {
                        Text(dspDiagnostics, color = DspColors.Cyan, fontSize = 11.sp, fontFamily = FontFamily.Monospace)
                    }
                    if (shizukuStatus.diagnostics.isNotBlank()) {
                        Text("Shizuku: ${shizukuStatus.diagnostics}", color = DspColors.TextTertiary, fontSize = 11.sp, fontFamily = FontFamily.Monospace)
                    }
                }
                Box(
                    modifier = Modifier
                        .height(32.dp)
                        .clip(RoundedCornerShape(4.dp))
                        .background(if (shizukuStatus.isConnected) DspColors.CyanDim else DspColors.AmberDim)
                        .border(1.dp, if (shizukuStatus.isConnected) DspColors.Cyan else DspColors.Amber, RoundedCornerShape(4.dp))
                        .clickable { onRequestShizuku() }
                        .padding(horizontal = 12.dp),
                    contentAlignment = Alignment.Center
                ) {
                    Text(
                        if (shizukuStatus.isConnected) "連携済" else if (shizukuStatus.binderAlive) "権限許可" else "未連携",
                        color = if (shizukuStatus.isConnected) DspColors.Cyan else DspColors.Amber,
                        fontSize = 12.sp,
                        fontFamily = FontFamily.Monospace
                    )
                }
            }

            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                ShizukuAudioMode.entries.forEach { mode ->
                    val active = settings.shizukuMode == mode
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(4.dp))
                            .background(if (active) DspColors.CyanDim else DspColors.Well)
                            .then(if (active) Modifier.border(1.dp, DspColors.Cyan, RoundedCornerShape(4.dp)) else Modifier)
                            .clickable { onSelectShizukuMode(mode) }
                            .padding(horizontal = 10.dp, vertical = 9.dp)
                    ) {
                        Text(mode.label, color = if (active) DspColors.TextPrimary else DspColors.TextSecondary, fontSize = 12.sp)
                    }
                }
            }
            if (settings.shizukuMode == ShizukuAudioMode.PLAYBACK_CAPTURE) {
                Text(
                    "※画面収録方式は元アプリの生音が同時に鳴る場合があります（自己UIDのループ再録音は除外済）。",
                    color = DspColors.Amber,
                    fontSize = 11.sp
                )
            }
        }

        SettingSegmentRow(
            title = "内部サンプルレート",
            subtitle = "ループバック/システム連携時は 48 kHz 推奨",
            options = listOf(48000 to "48 kHz", 96000 to "96 kHz"),
            selected = settings.sampleRateHz,
            onSelect = { sr -> onUpdateSettings { it.copy(sampleRateHz = sr) } }
        )

        SettingSegmentRow(
            title = "EQ長押し判定時間",
            subtitle = "数値入力ダイアログを開く長押し時間",
            options = listOf(250 to "250 ms", 400 to "400 ms", 600 to "600 ms"),
            selected = settings.longPressMs,
            onSelect = { ms -> onUpdateSettings { it.copy(longPressMs = ms) } }
        )

        Column(
            modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(6.dp)).background(DspColors.Surface1).padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp)
        ) {
            Column {
                Text("全EQ・FX一括バックアップ (.txt)", color = DspColors.TextPrimary, fontSize = 13.sp, fontWeight = FontWeight.Medium)
                Text("Equalizer APO互換テキスト形式で書き出し・読み込み", color = DspColors.TextSecondary, fontSize = 12.sp)
            }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                ActionBtn("Export All", Icons.Filled.Download, true, onExportAll)
                ActionBtn("Import", Icons.Filled.Upload, false, onImportTxt)
            }
        }

        Column(
            modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(6.dp)).background(DspColors.Surface1).padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp)
        ) {
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                Column {
                    Text("試聴モニター音源 (Oboe + EffeTune C++)", color = DspColors.TextPrimary, fontSize = 13.sp, fontWeight = FontWeight.Medium)
                    Text("リアルタイムC++20 DSP処理とFFT表示の試聴", color = DspColors.TextSecondary, fontSize = 12.sp)
                }
                if (monitorSource != MonitorSourceType.OFF) {
                    Box(
                        modifier = Modifier
                            .height(30.dp)
                            .clip(RoundedCornerShape(4.dp))
                            .background(DspColors.AmberDim)
                            .border(1.dp, DspColors.Amber, RoundedCornerShape(4.dp))
                            .clickable { onSelectMonitorSource(MonitorSourceType.OFF) }
                            .padding(horizontal = 10.dp),
                        contentAlignment = Alignment.Center
                    ) { Text("停止", color = DspColors.Amber, fontSize = 12.sp) }
                }
            }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                ActionBtn("ピンクノイズ", Icons.Filled.VolumeUp, monitorSource == MonitorSourceType.PINK_NOISE) {
                    onSelectMonitorSource(if (monitorSource == MonitorSourceType.PINK_NOISE) MonitorSourceType.OFF else MonitorSourceType.PINK_NOISE)
                }
                ActionBtn("シンセコード", Icons.Filled.MusicNote, monitorSource == MonitorSourceType.WARM_CHORD) {
                    onSelectMonitorSource(if (monitorSource == MonitorSourceType.WARM_CHORD) MonitorSourceType.OFF else MonitorSourceType.WARM_CHORD)
                }
                ActionBtn(monitorFileName ?: "音声読込", Icons.Filled.Upload, monitorSource == MonitorSourceType.CUSTOM_FILE, onPickAudioFile)
            }
        }

        Row(
            modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(6.dp)).background(DspColors.Surface1).padding(14.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Column(Modifier.weight(1f)) {
                Text("オーディオエンジン再起動", color = DspColors.TextPrimary, fontSize = 13.sp, fontWeight = FontWeight.Medium)
                Text("EffeTune C++20 コアと Oboe ストリームを再初期化", color = DspColors.TextSecondary, fontSize = 12.sp)
            }
            ActionBtn("リセット", Icons.Filled.Refresh, false, onRestartEngine)
        }

        Column(
            modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(6.dp)).background(DspColors.Surface1).padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(4.dp)
        ) {
            Text("オープンソースライセンス表記", color = DspColors.TextPrimary, fontSize = 13.sp, fontWeight = FontWeight.Medium)
            Text(
                "DSP Processing Core: Frieve EffeTune (${GeneratedEffeTuneCatalog.plugins.size} plugins) — Copyright (c) Frieve-A / Yoshiyuki Kobayashi (MIT License). PFFFT v1.1.0 (BSD-like). Google Oboe (Apache-2.0). Shizuku API & HiddenApiBypass (Apache-2.0).",
                color = DspColors.TextTertiary,
                fontSize = 11.sp
            )
        }
    }
}

@Composable
private fun <T> SettingSegmentRow(
    title: String,
    subtitle: String,
    options: List<Pair<T, String>>,
    selected: T,
    onSelect: (T) -> Unit
) {
    Row(
        modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(6.dp)).background(DspColors.Surface1).padding(14.dp),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically
    ) {
        Column(Modifier.weight(1f).padding(end = 8.dp)) {
            Text(title, color = DspColors.TextPrimary, fontSize = 13.sp, fontWeight = FontWeight.Medium)
            Text(subtitle, color = DspColors.TextSecondary, fontSize = 12.sp)
        }
        Row(modifier = Modifier.clip(RoundedCornerShape(4.dp)).background(DspColors.Well).padding(2.dp), horizontalArrangement = Arrangement.spacedBy(2.dp)) {
            options.forEach { (value, label) ->
                val active = value == selected
                Box(
                    modifier = Modifier
                        .height(32.dp)
                        .clip(RoundedCornerShape(4.dp))
                        .background(if (active) DspColors.Surface2 else DspColors.Well)
                        .clickable { onSelect(value) }
                        .padding(horizontal = 10.dp),
                    contentAlignment = Alignment.Center
                ) {
                    Text(label, color = if (active) DspColors.Cyan else DspColors.TextSecondary, fontSize = 12.sp, fontFamily = FontFamily.Monospace)
                }
            }
        }
    }
}

@Composable
private fun ActionBtn(
    label: String,
    icon: ImageVector,
    highlighted: Boolean,
    onClick: () -> Unit
) {
    Row(
        modifier = Modifier
            .height(34.dp)
            .clip(RoundedCornerShape(4.dp))
            .background(if (highlighted) DspColors.CyanDim else DspColors.Surface2)
            .then(if (highlighted) Modifier.border(1.dp, DspColors.Cyan, RoundedCornerShape(4.dp)) else Modifier)
            .clickable { onClick() }
            .padding(horizontal = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp)
    ) {
        Icon(icon, contentDescription = null, tint = DspColors.TextPrimary, modifier = Modifier.size(14.dp))
        Text(label, color = DspColors.TextPrimary, fontSize = 12.sp, maxLines = 1)
    }
}
