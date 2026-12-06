package com.acousticdsp.app.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material.icons.filled.LockOpen
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.acousticdsp.app.dsp.BiquadResponseMath
import com.acousticdsp.app.model.ChannelMode
import com.acousticdsp.app.model.PipelineSlotState
import com.acousticdsp.app.ui.components.EqGraphCanvas
import com.acousticdsp.app.ui.components.HoldAdjustRow
import com.acousticdsp.app.ui.components.NumericInputDialog
import com.acousticdsp.app.ui.theme.DspColors
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.util.Locale
import kotlin.math.abs

@Composable
fun EqScreen(
    slot: PipelineSlotState,
    eqPresetCount: Int,
    sampleRateHz: Int,
    longPressMs: Int,
    spectrumBins: FloatArray,
    isMonitoring: Boolean,
    onOpenPresetBrowser: () -> Unit,
    onUpdatePreset: () -> Unit,
    onSelectBand: (Int) -> Unit,
    onUpdateBand: (Int, Float?, Float?, Float?) -> Unit,
    onChangePreGain: (Float) -> Unit,
    onTogglePreGainLock: () -> Unit,
    onToggleEqLock: () -> Unit,
    onChangeChannelMode: (ChannelMode) -> Unit
) {
    val lrDiffer = slot.bandsL != slot.bandsR
    val activeBands = when (slot.chMode) {
        ChannelMode.R -> slot.bandsR
        ChannelMode.L -> slot.bandsL
        ChannelMode.LR -> if (slot.lastEditedChannel == "R") slot.bandsR else slot.bandsL
    }
    val oppositeBands = when {
        slot.chMode == ChannelMode.L -> slot.bandsR
        slot.chMode == ChannelMode.R -> slot.bandsL
        lrDiffer -> if (slot.lastEditedChannel == "R") slot.bandsL else slot.bandsR
        else -> null
    }
    val safeIndex = slot.selectedBandIndex.coerceIn(0, (activeBands.size - 1).coerceAtLeast(0))
    val selectedBand = activeBands.getOrNull(safeIndex)

    var preHolding by remember { mutableStateOf(false) }
    var preDialogOpen by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()

    Column(modifier = Modifier.fillMaxSize(), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .height(40.dp)
                .clip(RoundedCornerShape(6.dp))
                .background(DspColors.Surface1)
                .padding(horizontal = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween
        ) {
            Row(modifier = Modifier.weight(1f), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(
                    slot.activeEqPresetName,
                    color = DspColors.TextPrimary,
                    fontSize = 13.sp,
                    fontWeight = FontWeight.Medium,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f, fill = false)
                )
                if (slot.eqModified) {
                    Text("Modified", color = DspColors.Amber, fontSize = 12.sp)
                }
            }
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
                if (slot.eqModified && slot.activeEqPresetId != null) {
                    Box(
                        modifier = Modifier
                            .height(28.dp)
                            .clip(RoundedCornerShape(4.dp))
                            .background(DspColors.AmberDim)
                            .border(1.dp, DspColors.Amber, RoundedCornerShape(4.dp))
                            .clickable { onUpdatePreset() }
                            .padding(horizontal = 10.dp),
                        contentAlignment = Alignment.Center
                    ) {
                        Text("更新", color = DspColors.Amber, fontSize = 12.sp, fontWeight = FontWeight.Medium)
                    }
                }
                Box(
                    modifier = Modifier
                        .height(28.dp)
                        .clip(RoundedCornerShape(4.dp))
                        .background(DspColors.Surface2)
                        .clickable { onOpenPresetBrowser() }
                        .padding(horizontal = 10.dp),
                    contentAlignment = Alignment.Center
                ) {
                    Text("一覧 ($eqPresetCount)", color = DspColors.Cyan, fontSize = 12.sp, fontWeight = FontWeight.Medium)
                }
            }
        }

        EqGraphCanvas(
            bands = activeBands,
            oppositeBands = oppositeBands,
            chMode = slot.chMode,
            preGainDb = slot.preGainDb,
            selectedBandIndex = safeIndex,
            sampleRateHz = sampleRateHz,
            spectrumBins = spectrumBins,
            isMonitoring = isMonitoring,
            onSelectBand = onSelectBand
        )

        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
                Box(
                    modifier = Modifier
                        .height(36.dp)
                        .clip(RoundedCornerShape(4.dp))
                        .background(if (preHolding) DspColors.CyanDim else DspColors.Well)
                        .pointerInput(slot.preGainLocked, longPressMs) {
                            detectTapGestures(
                                onPress = {
                                    if (slot.preGainLocked) return@detectTapGestures
                                    preHolding = true
                                    val job = scope.launch {
                                        delay(longPressMs.toLong())
                                        preHolding = false
                                        preDialogOpen = true
                                    }
                                    tryAwaitRelease()
                                    job.cancel()
                                    preHolding = false
                                }
                            )
                        }
                        .padding(horizontal = 10.dp),
                    contentAlignment = Alignment.Center
                ) {
                    Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
                        Text("PRE", color = DspColors.TextTertiary, fontSize = 11.sp)
                        Text(BiquadResponseMath.formatDb(slot.preGainDb), color = DspColors.TextPrimary, fontSize = 13.sp, fontFamily = FontFamily.Monospace)
                    }
                }

                LockChip("PRE", slot.preGainLocked, onTogglePreGainLock)
                LockChip("EQ", slot.eqLocked, onToggleEqLock)
            }

            Row(
                modifier = Modifier
                    .clip(RoundedCornerShape(4.dp))
                    .background(DspColors.Well)
                    .padding(2.dp),
                horizontalArrangement = Arrangement.spacedBy(2.dp)
            ) {
                ChannelMode.entries.forEach { mode ->
                    val active = slot.chMode == mode
                    Box(
                        modifier = Modifier
                            .height(32.dp)
                            .clip(RoundedCornerShape(4.dp))
                            .background(if (active) DspColors.Surface2 else DspColors.Well)
                            .clickable { onChangeChannelMode(mode) }
                            .padding(horizontal = 10.dp),
                        contentAlignment = Alignment.Center
                    ) {
                        Text(
                            mode.label,
                            color = if (active) DspColors.Cyan else DspColors.TextSecondary,
                            fontSize = 12.sp,
                            fontFamily = FontFamily.Monospace
                        )
                    }
                }
            }
        }

        Row(
            modifier = Modifier.fillMaxWidth().weight(1f),
            horizontalArrangement = Arrangement.spacedBy(10.dp)
        ) {
            LazyColumn(
                modifier = Modifier
                    .weight(0.88f)
                    .fillMaxHeight()
                    .clip(RoundedCornerShape(6.dp))
                    .background(DspColors.Surface1)
            ) {
                itemsIndexed(activeBands) { idx, band ->
                    val selected = idx == safeIndex
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(36.dp)
                            .background(if (selected) DspColors.CyanDim else DspColors.Surface1)
                            .clickable { onSelectBand(idx) }
                            .padding(horizontal = 10.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text(BiquadResponseMath.formatFreqCompact(band.freqHz), color = DspColors.TextPrimary, fontSize = 12.sp, fontFamily = FontFamily.Monospace)
                        Text(
                            BiquadResponseMath.formatDb(band.gainDb, false),
                            color = when {
                                abs(band.gainDb) < 0.05f -> DspColors.TextTertiary
                                band.gainDb > 0f -> DspColors.Cyan
                                else -> DspColors.TextSecondary
                            },
                            fontSize = 12.sp,
                            fontFamily = FontFamily.Monospace
                        )
                    }
                    HorizontalDivider(color = DspColors.Hairline.copy(alpha = 0.6f), thickness = 1.dp)
                }
            }

            Column(
                modifier = Modifier.weight(1.42f).fillMaxHeight(),
                verticalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                if (selectedBand != null) {
                    HoldAdjustRow(
                        label = "中心周波数",
                        displayValue = BiquadResponseMath.formatFreq(selectedBand.freqHz),
                        rawValue = selectedBand.freqHz,
                        min = BiquadResponseMath.MIN_FREQ_HZ,
                        max = BiquadResponseMath.MAX_FREQ_HZ,
                        unitLabel = "Hz",
                        longPressMs = longPressMs,
                        locked = slot.eqLocked,
                        decimals = 0,
                        modifier = Modifier.weight(1f).fillMaxWidth(),
                        onChange = { onUpdateBand(safeIndex, it, null, null) }
                    )
                    HoldAdjustRow(
                        label = "ゲイン",
                        displayValue = BiquadResponseMath.formatDb(selectedBand.gainDb),
                        rawValue = selectedBand.gainDb,
                        min = BiquadResponseMath.MIN_GAIN_DB,
                        max = BiquadResponseMath.MAX_GAIN_DB,
                        unitLabel = "dB",
                        longPressMs = longPressMs,
                        locked = slot.eqLocked,
                        decimals = 1,
                        modifier = Modifier.weight(1f).fillMaxWidth(),
                        onChange = { onUpdateBand(safeIndex, null, it, null) }
                    )
                    HoldAdjustRow(
                        label = "Q値",
                        displayValue = String.format(Locale.US, "%.2f", selectedBand.q),
                        rawValue = selectedBand.q,
                        min = BiquadResponseMath.MIN_Q,
                        max = BiquadResponseMath.MAX_Q,
                        unitLabel = "Q",
                        longPressMs = longPressMs,
                        locked = slot.eqLocked,
                        decimals = 2,
                        modifier = Modifier.weight(1f).fillMaxWidth(),
                        onChange = { onUpdateBand(safeIndex, null, null, it) }
                    )
                }
            }
        }
    }

    if (preDialogOpen) {
        NumericInputDialog(
            title = "PRE-GAIN 数値入力",
            rangeHint = "-24 – +12 dB",
            initialText = String.format(Locale.US, "%.1f", slot.preGainDb),
            onDismiss = { preDialogOpen = false },
            onApply = { v ->
                onChangePreGain(v.coerceIn(BiquadResponseMath.MIN_PREGAIN_DB, BiquadResponseMath.MAX_PREGAIN_DB))
                preDialogOpen = false
            }
        )
    }
}

@Composable
private fun LockChip(label: String, locked: Boolean, onClick: () -> Unit) {
    Row(
        modifier = Modifier
            .height(36.dp)
            .clip(RoundedCornerShape(4.dp))
            .background(if (locked) DspColors.AmberDim else DspColors.Surface2)
            .then(if (locked) Modifier.border(1.dp, DspColors.Amber, RoundedCornerShape(4.dp)) else Modifier)
            .clickable { onClick() }
            .padding(horizontal = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(4.dp)
    ) {
        Icon(
            if (locked) Icons.Filled.Lock else Icons.Filled.LockOpen,
            contentDescription = null,
            tint = if (locked) DspColors.Amber else DspColors.TextSecondary,
            modifier = Modifier.size(12.dp)
        )
        Text(
            if (locked) "$label LOCK" else label,
            color = if (locked) DspColors.Amber else DspColors.TextSecondary,
            fontSize = 11.sp,
            fontFamily = FontFamily.Monospace
        )
    }
}
