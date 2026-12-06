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
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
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
import com.acousticdsp.app.dsp.*
import com.acousticdsp.app.model.FxModuleState
import com.acousticdsp.app.model.PipelineSlotState
import com.acousticdsp.app.ui.components.NumericInputDialog
import com.acousticdsp.app.ui.theme.DspColors
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.util.Locale

@Composable
fun FxPipelineScreen(
    slot: PipelineSlotState,
    fxPresetCount: Int,
    longPressMs: Int,
    grDb: Float,
    isMonitoring: Boolean,
    onOpenPresetBrowser: () -> Unit,
    onUpdatePreset: () -> Unit,
    onOpenLibrary: () -> Unit,
    onToggleAllExpand: () -> Unit,
    onToggleExpand: (String) -> Unit,
    onToggleLock: (String) -> Unit,
    onToggleEnabled: (String) -> Unit,
    onDeleteModule: (String) -> Unit,
    onMoveModule: (Int, Int) -> Unit,
    onUpdateParam: (String, String, Int, Float) -> Unit
) {
    val modules = slot.modules
    val anyExpanded = modules.any { it.expanded }
    var editingParam by remember { mutableStateOf<Triple<String, EffeTuneFieldSpec, Pair<Int, Float>>?>(null) }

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
                    slot.activeFxPresetName,
                    color = DspColors.TextPrimary,
                    fontSize = 13.sp,
                    fontWeight = FontWeight.Medium,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f, fill = false)
                )
                if (slot.fxModified) Text("Modified", color = DspColors.Amber, fontSize = 12.sp)
            }
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
                if (slot.fxModified && slot.activeFxPresetId != null) {
                    Box(
                        modifier = Modifier
                            .height(28.dp)
                            .clip(RoundedCornerShape(4.dp))
                            .background(DspColors.AmberDim)
                            .border(1.dp, DspColors.Amber, RoundedCornerShape(4.dp))
                            .clickable { onUpdatePreset() }
                            .padding(horizontal = 10.dp),
                        contentAlignment = Alignment.Center
                    ) { Text("更新", color = DspColors.Amber, fontSize = 12.sp, fontWeight = FontWeight.Medium) }
                }
                Box(
                    modifier = Modifier
                        .height(28.dp)
                        .clip(RoundedCornerShape(4.dp))
                        .background(DspColors.Surface2)
                        .clickable { onOpenPresetBrowser() }
                        .padding(horizontal = 10.dp),
                    contentAlignment = Alignment.Center
                ) { Text("FX一覧 ($fxPresetCount)", color = DspColors.Cyan, fontSize = 12.sp, fontWeight = FontWeight.Medium) }
            }
        }

        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
            Text("EFFECT PIPELINE (${modules.size})", color = DspColors.TextSecondary, fontSize = 12.sp, fontWeight = FontWeight.Medium)
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                if (modules.isNotEmpty()) {
                    Box(
                        modifier = Modifier
                            .height(32.dp)
                            .clip(RoundedCornerShape(4.dp))
                            .background(DspColors.Surface1)
                            .clickable { onToggleAllExpand() }
                            .padding(horizontal = 10.dp),
                        contentAlignment = Alignment.Center
                    ) { Text(if (anyExpanded) "全畳み" else "全展開", color = DspColors.TextSecondary, fontSize = 12.sp) }
                }
                Row(
                    modifier = Modifier
                        .height(32.dp)
                        .clip(RoundedCornerShape(4.dp))
                        .background(DspColors.CyanDim)
                        .border(1.dp, DspColors.Cyan, RoundedCornerShape(4.dp))
                        .clickable { onOpenLibrary() }
                        .padding(horizontal = 10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(4.dp)
                ) {
                    Icon(Icons.Filled.Add, contentDescription = null, tint = DspColors.TextPrimary, modifier = Modifier.size(14.dp))
                    Text("追加", color = DspColors.TextPrimary, fontSize = 12.sp)
                }
            }
        }

        if (modules.isEmpty()) {
            Box(
                modifier = Modifier.fillMaxWidth().weight(1f).clip(RoundedCornerShape(6.dp)).background(DspColors.Surface1),
                contentAlignment = Alignment.Center
            ) {
                Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    Text("エフェクトモジュールがパイプラインにありません", color = DspColors.TextSecondary, fontSize = 13.sp)
                    Box(
                        modifier = Modifier
                            .height(36.dp)
                            .clip(RoundedCornerShape(4.dp))
                            .background(DspColors.CyanDim)
                            .border(1.dp, DspColors.Cyan, RoundedCornerShape(4.dp))
                            .clickable { onOpenLibrary() }
                            .padding(horizontal = 16.dp),
                        contentAlignment = Alignment.Center
                    ) { Text("Select から追加", color = DspColors.TextPrimary, fontSize = 12.sp, fontWeight = FontWeight.Medium) }
                }
            }
        } else {
            LazyColumn(
                modifier = Modifier.fillMaxWidth().weight(1f),
                verticalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                itemsIndexed(modules, key = { _, m -> m.id }) { idx, mod ->
                    val spec = GeneratedEffeTuneCatalog.plugins.find { it.typeName == mod.type }
                    FxModuleCard(
                        mod = mod,
                        spec = spec,
                        canMoveUp = idx > 0,
                        canMoveDown = idx < modules.lastIndex,
                        longPressMs = longPressMs,
                        grDb = if (mod.enabled && isMonitoring && EffeTuneLocalization.hasGrMeter(mod.type)) grDb else 0f,
                        onMoveUp = { onMoveModule(idx, idx - 1) },
                        onMoveDown = { onMoveModule(idx, idx + 1) },
                        onToggleExpand = { onToggleExpand(mod.id) },
                        onToggleLock = { onToggleLock(mod.id) },
                        onToggleEnabled = { onToggleEnabled(mod.id) },
                        onDelete = { onDeleteModule(mod.id) },
                        onUpdateParam = { fldName, arrIdx, valFloat -> onUpdateParam(mod.id, fldName, arrIdx, valFloat) },
                        onOpenNumericInput = { fld, arrIdx, currentVal ->
                            editingParam = Triple(mod.id, fld, arrIdx to currentVal)
                        }
                    )
                }
            }
        }
    }

    editingParam?.let { (modId, fld, pair) ->
        val (arrIdx, currentVal) = pair
        NumericInputDialog(
            title = "${EffeTuneLocalization.fieldDisplayLabel(fld)} 数値入力",
            rangeHint = "${fld.min} – ${fld.max} ${fld.unit}",
            initialText = String.format(Locale.US, "%.2f", currentVal),
            onDismiss = { editingParam = null },
            onApply = { v ->
                onUpdateParam(modId, fld.name, arrIdx, v.coerceIn(fld.min, fld.max))
                editingParam = null
            }
        )
    }
}

@Composable
private fun FxModuleCard(
    mod: FxModuleState,
    spec: EffeTunePluginSpec?,
    canMoveUp: Boolean,
    canMoveDown: Boolean,
    longPressMs: Int,
    grDb: Float,
    onMoveUp: () -> Unit,
    onMoveDown: () -> Unit,
    onToggleExpand: () -> Unit,
    onToggleLock: () -> Unit,
    onToggleEnabled: () -> Unit,
    onDelete: () -> Unit,
    onUpdateParam: (String, Int, Float) -> Unit,
    onOpenNumericInput: (EffeTuneFieldSpec, Int, Float) -> Unit
) {
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(4.dp))
            .background(DspColors.Surface1)
    ) {
        Row(
            modifier = Modifier.fillMaxWidth().defaultMinSize(minHeight = 44.dp).padding(horizontal = 8.dp, vertical = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween
        ) {
            Row(modifier = Modifier.weight(1f), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(2.dp)) {
                IconButton(onClick = onMoveUp, enabled = canMoveUp, modifier = Modifier.size(26.dp)) {
                    Icon(Icons.Filled.KeyboardArrowUp, contentDescription = "上へ", tint = if (canMoveUp) DspColors.TextSecondary else DspColors.TextTertiary.copy(alpha = 0.3f), modifier = Modifier.size(16.dp))
                }
                IconButton(onClick = onMoveDown, enabled = canMoveDown, modifier = Modifier.size(26.dp)) {
                    Icon(Icons.Filled.KeyboardArrowDown, contentDescription = "下へ", tint = if (canMoveDown) DspColors.TextSecondary else DspColors.TextTertiary.copy(alpha = 0.3f), modifier = Modifier.size(16.dp))
                }
                Row(
                    modifier = Modifier.weight(1f).clickable { onToggleExpand() }.padding(horizontal = 4.dp, vertical = 4.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(4.dp)
                ) {
                    Text(
                        EffeTuneLocalization.displayName(mod.type, isJapanese = true),
                        color = if (mod.enabled) DspColors.TextPrimary else DspColors.TextTertiary,
                        fontSize = 13.sp,
                        fontWeight = FontWeight.Medium,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f, fill = false)
                    )
                    Icon(
                        if (mod.expanded) Icons.Filled.KeyboardArrowUp else Icons.Filled.KeyboardArrowDown,
                        contentDescription = null,
                        tint = DspColors.TextTertiary,
                        modifier = Modifier.size(14.dp)
                    )
                }
            }

            Row(horizontalArrangement = Arrangement.spacedBy(4.dp), verticalAlignment = Alignment.CenterVertically) {
                Box(
                    modifier = Modifier
                        .height(28.dp)
                        .clip(RoundedCornerShape(4.dp))
                        .background(if (mod.locked) DspColors.AmberDim else DspColors.Surface2)
                        .then(if (mod.locked) Modifier.border(1.dp, DspColors.Amber, RoundedCornerShape(4.dp)) else Modifier)
                        .clickable { onToggleLock() }
                        .padding(horizontal = 7.dp),
                    contentAlignment = Alignment.Center
                ) {
                    Icon(
                        if (mod.locked) Icons.Filled.Lock else Icons.Filled.LockOpen,
                        contentDescription = "LOCK",
                        tint = if (mod.locked) DspColors.Amber else DspColors.TextTertiary,
                        modifier = Modifier.size(13.dp)
                    )
                }
                Box(
                    modifier = Modifier
                        .height(28.dp)
                        .clip(RoundedCornerShape(4.dp))
                        .background(if (mod.enabled) DspColors.CyanDim else DspColors.Surface2)
                        .then(if (mod.enabled) Modifier.border(1.dp, DspColors.Cyan, RoundedCornerShape(4.dp)) else Modifier)
                        .clickable { onToggleEnabled() }
                        .padding(horizontal = 9.dp),
                    contentAlignment = Alignment.Center
                ) {
                    Text(if (mod.enabled) "ON" else "OFF", color = if (mod.enabled) DspColors.TextPrimary else DspColors.TextTertiary, fontSize = 11.sp, fontFamily = FontFamily.Monospace)
                }
                IconButton(onClick = onDelete, modifier = Modifier.size(28.dp)) {
                    Icon(Icons.Filled.Close, contentDescription = "削除", tint = DspColors.TextTertiary, modifier = Modifier.size(15.dp))
                }
            }
        }

        if (mod.expanded && spec != null) {
            HorizontalDivider(color = DspColors.Hairline, thickness = 1.dp)
            Column(modifier = Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                if (EffeTuneLocalization.hasGrMeter(mod.type)) {
                    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                            Text("GAIN REDUCTION", color = DspColors.TextTertiary, fontSize = 11.sp, fontFamily = FontFamily.Monospace)
                            Text("-${String.format(Locale.US, "%.1f", grDb)} dB", color = DspColors.Amber, fontSize = 11.sp, fontFamily = FontFamily.Monospace)
                        }
                        Box(Modifier.fillMaxWidth().height(6.dp).clip(RoundedCornerShape(2.dp)).background(DspColors.Well)) {
                            Box(
                                Modifier
                                    .align(Alignment.CenterEnd)
                                    .fillMaxWidth((grDb / 12f).coerceIn(0f, 1f))
                                    .fillMaxHeight()
                                    .background(DspColors.Amber)
                            )
                        }
                    }
                }

                if (spec.fields.isEmpty()) {
                    Text("調整パラメータなし（ON/OFF制御のみ）", color = DspColors.TextTertiary, fontSize = 12.sp)
                } else {
                    spec.fields.forEach { fld ->
                        val values = mod.params[fld.name] ?: fld.defaults
                        for (arrIdx in 0 until fld.count) {
                            val currentVal = values.getOrElse(arrIdx) { fld.defaults.getOrElse(arrIdx) { fld.min } }
                            val label = if (fld.count > 1) "${EffeTuneLocalization.fieldDisplayLabel(fld)} [${arrIdx + 1}]" else EffeTuneLocalization.fieldDisplayLabel(fld)
                            FxFieldControl(
                                label = label,
                                fld = fld,
                                value = currentVal,
                                locked = mod.locked,
                                longPressMs = longPressMs,
                                onChange = { onUpdateParam(fld.name, arrIdx, it) },
                                onOpenNumeric = { onOpenNumericInput(fld, arrIdx, currentVal) }
                            )
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun FxFieldControl(
    label: String,
    fld: EffeTuneFieldSpec,
    value: Float,
    locked: Boolean,
    longPressMs: Int,
    onChange: (Float) -> Unit,
    onOpenNumeric: () -> Unit
) {
    val scope = rememberCoroutineScope()
    var holding by remember { mutableStateOf(false) }

    when (fld.kind) {
        "bool" -> {
            val isOn = value >= 0.5f
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                Text(label, color = DspColors.TextSecondary, fontSize = 12.sp)
                Box(
                    modifier = Modifier
                        .height(28.dp)
                        .clip(RoundedCornerShape(4.dp))
                        .background(if (isOn) DspColors.CyanDim else DspColors.Surface2)
                        .then(if (isOn) Modifier.border(1.dp, DspColors.Cyan, RoundedCornerShape(4.dp)) else Modifier)
                        .clickable(enabled = !locked) { onChange(if (isOn) 0f else 1f) }
                        .padding(horizontal = 10.dp),
                    contentAlignment = Alignment.Center
                ) {
                    Text(if (isOn) "ON" else "OFF", color = if (isOn) DspColors.TextPrimary else DspColors.TextTertiary, fontSize = 11.sp, fontFamily = FontFamily.Monospace)
                }
            }
        }
        "enum" -> {
            val idx = value.toInt().coerceIn(0, (fld.enumValues.size - 1).coerceAtLeast(0))
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Text(label, color = DspColors.TextSecondary, fontSize = 12.sp)
                Row(horizontalArrangement = Arrangement.spacedBy(4.dp), modifier = Modifier.fillMaxWidth()) {
                    fld.enumValues.take(6).forEachIndexed { optIdx, optName ->
                        val active = optIdx == idx
                        Box(
                            modifier = Modifier
                                .height(28.dp)
                                .clip(RoundedCornerShape(4.dp))
                                .background(if (active) DspColors.CyanDim else DspColors.Well)
                                .then(if (active) Modifier.border(1.dp, DspColors.Cyan, RoundedCornerShape(4.dp)) else Modifier)
                                .clickable(enabled = !locked) { onChange(optIdx.toFloat()) }
                                .padding(horizontal = 8.dp),
                            contentAlignment = Alignment.Center
                        ) {
                            Text(optName, color = if (active) DspColors.TextPrimary else DspColors.TextSecondary, fontSize = 11.sp, fontFamily = FontFamily.Monospace)
                        }
                    }
                }
            }
        }
        else -> {
            Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                    Text(label, color = DspColors.TextSecondary, fontSize = 12.sp)
                    Box(
                        modifier = Modifier
                            .clip(RoundedCornerShape(4.dp))
                            .background(if (holding) DspColors.CyanDim else DspColors.Well)
                            .pointerInput(locked, longPressMs) {
                                detectTapGestures(
                                    onPress = {
                                        if (locked) return@detectTapGestures
                                        holding = true
                                        val job = scope.launch {
                                            delay(longPressMs.toLong())
                                            holding = false
                                            onOpenNumeric()
                                        }
                                        tryAwaitRelease()
                                        job.cancel()
                                        holding = false
                                    }
                                )
                            }
                            .padding(horizontal = 8.dp, vertical = 2.dp)
                    ) {
                        val fmt = if (fld.step >= 1f) "${value.toInt()}" else String.format(Locale.US, "%.2f", value)
                        Text("$fmt ${fld.unit}".trim(), color = if (locked) DspColors.TextTertiary else DspColors.TextPrimary, fontSize = 12.sp, fontFamily = FontFamily.Monospace)
                    }
                }
                Slider(
                    value = value.coerceIn(fld.min, fld.max),
                    onValueChange = { if (!locked) onChange(it) },
                    enabled = !locked,
                    valueRange = fld.min..fld.max.coerceAtLeast(fld.min + 0.001f),
                    colors = SliderDefaults.colors(
                        thumbColor = DspColors.TextPrimary,
                        activeTrackColor = DspColors.Cyan,
                        inactiveTrackColor = DspColors.Well
                    ),
                    modifier = Modifier.height(26.dp)
                )
            }
        }
    }
}
