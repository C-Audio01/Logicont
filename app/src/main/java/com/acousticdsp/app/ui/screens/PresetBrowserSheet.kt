package com.acousticdsp.app.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.acousticdsp.app.model.*
import com.acousticdsp.app.ui.theme.DspColors

@Composable
fun PresetBrowserSheet(
    kind: String,
    eqPresets: List<EqPreset>,
    fxPresets: List<FxPreset>,
    activeEqId: String?,
    activeFxId: String?,
    onSwitchKind: (String) -> Unit,
    onClose: () -> Unit,
    onApplyPreset: (String) -> Unit,
    onToggleFavorite: (String) -> Unit,
    onExportSingle: (String) -> Unit,
    onDeletePreset: (String) -> Unit,
    onSaveCustom: (String) -> Unit,
    onExportKindAll: () -> Unit,
    onImportTxt: () -> Unit
) {
    var searchQuery by remember { mutableStateOf("") }
    var catFilter by remember { mutableStateOf(PresetCategoryFilter.ALL) }
    var sortMode by remember { mutableStateOf(PresetSortMode.RECENT) }
    var confirmDeleteId by remember { mutableStateOf<String?>(null) }
    var savingNew by remember { mutableStateOf(false) }
    var newName by remember { mutableStateOf("") }

    Dialog(onDismissRequest = onClose, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Column(
            modifier = Modifier
                .fillMaxWidth(0.95f)
                .fillMaxHeight(0.84f)
                .clip(RoundedCornerShape(8.dp))
                .background(DspColors.Surface1)
                .border(1.dp, DspColors.Hairline, RoundedCornerShape(8.dp))
        ) {
            Row(
                modifier = Modifier.fillMaxWidth().padding(12.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Row(
                    modifier = Modifier
                        .height(32.dp)
                        .clip(RoundedCornerShape(4.dp))
                        .background(DspColors.Surface2)
                        .clickable { onSwitchKind(if (kind == "eq") "fx" else "eq") }
                        .padding(horizontal = 10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp)
                ) {
                    Text(
                        if (kind == "eq") "EQプリセット (${eqPresets.size})" else "FXプリセット (${fxPresets.size})",
                        color = DspColors.TextPrimary,
                        fontSize = 13.sp,
                        fontWeight = FontWeight.Medium
                    )
                    Icon(Icons.Filled.SwapHoriz, contentDescription = "切替", tint = DspColors.Cyan, modifier = Modifier.size(16.dp))
                }

                Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    SmallHeaderBtn("Import", onImportTxt)
                    SmallHeaderBtn("Export", onExportKindAll)
                    SmallHeaderBtn("+ 保存", { savingNew = !savingNew }, highlighted = true)
                    SmallHeaderBtn("閉じる", onClose)
                }
            }

            if (savingNew) {
                Row(
                    modifier = Modifier.fillMaxWidth().background(DspColors.Bg).padding(10.dp),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    OutlinedTextField(
                        value = newName,
                        onValueChange = { newName = it },
                        placeholder = { Text("新しいCustom名...", color = DspColors.TextTertiary, fontSize = 12.sp) },
                        singleLine = true,
                        modifier = Modifier.weight(1f),
                        colors = OutlinedTextFieldDefaults.colors(
                            focusedContainerColor = DspColors.Well,
                            unfocusedContainerColor = DspColors.Well,
                            focusedTextColor = DspColors.TextPrimary,
                            unfocusedTextColor = DspColors.TextPrimary
                        )
                    )
                    SmallHeaderBtn("確定", {
                        if (newName.isNotBlank()) {
                            onSaveCustom(newName.trim())
                            newName = ""
                            savingNew = false
                        }
                    }, highlighted = true)
                }
            }

            HorizontalDivider(color = DspColors.Hairline)

            Column(modifier = Modifier.padding(10.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                    OutlinedTextField(
                        value = searchQuery,
                        onValueChange = { searchQuery = it },
                        placeholder = { Text("プリセット名で検索...", color = DspColors.TextTertiary, fontSize = 12.sp) },
                        singleLine = true,
                        modifier = Modifier.weight(1f),
                        colors = OutlinedTextFieldDefaults.colors(
                            focusedContainerColor = DspColors.Well,
                            unfocusedContainerColor = DspColors.Well,
                            focusedTextColor = DspColors.TextPrimary,
                            unfocusedTextColor = DspColors.TextPrimary
                        )
                    )
                    SmallHeaderBtn(sortMode.label, {
                        val next = PresetSortMode.entries[(sortMode.ordinal + 1) % PresetSortMode.entries.size]
                        sortMode = next
                    })
                }
                Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    PresetCategoryFilter.entries.forEach { tab ->
                        val active = catFilter == tab
                        Box(
                            modifier = Modifier
                                .height(28.dp)
                                .clip(RoundedCornerShape(4.dp))
                                .background(if (active) DspColors.CyanDim else DspColors.Surface2)
                                .then(if (active) Modifier.border(1.dp, DspColors.Cyan, RoundedCornerShape(4.dp)) else Modifier)
                                .clickable { catFilter = tab }
                                .padding(horizontal = 10.dp),
                            contentAlignment = Alignment.Center
                        ) { Text(tab.label, color = if (active) DspColors.TextPrimary else DspColors.TextSecondary, fontSize = 12.sp) }
                    }
                }
            }

            HorizontalDivider(color = DspColors.Hairline)

            val q = searchQuery.trim().lowercase()
            if (kind == "eq") {
                val filtered = eqPresets.filter { p ->
                    (catFilter != PresetCategoryFilter.FAVORITES || p.isFavorite) &&
                    (catFilter != PresetCategoryFilter.STOCK || p.category == "Stock") &&
                    (catFilter != PresetCategoryFilter.CUSTOM || p.category == "Custom") &&
                    (q.isEmpty() || p.name.lowercase().contains(q))
                }.sortedWith(
                    when (sortMode) {
                        PresetSortMode.NAME -> compareBy { it.name }
                        PresetSortMode.FAVORITES -> compareByDescending<EqPreset> { it.isFavorite }.thenByDescending { it.lastUsedEpochMs }
                        PresetSortMode.RECENT -> compareByDescending { it.lastUsedEpochMs }
                    }
                )
                LazyColumn(modifier = Modifier.weight(1f)) {
                    items(filtered, key = { it.id }) { p ->
                        PresetRowItem(
                            name = p.name,
                            meta = "Preamp ${p.preGainDb} dB · ${p.bandsL.size}F · ${p.category}",
                            isActive = p.id == activeEqId,
                            isFavorite = p.isFavorite,
                            confirmingDelete = confirmDeleteId == p.id,
                            onApply = { onApplyPreset(p.id) },
                            onToggleFav = { onToggleFavorite(p.id) },
                            onDownload = { onExportSingle(p.id) },
                            onAskDelete = { confirmDeleteId = p.id },
                            onConfirmDelete = { onDeletePreset(p.id); confirmDeleteId = null },
                            onCancelDelete = { confirmDeleteId = null }
                        )
                        HorizontalDivider(color = DspColors.Hairline)
                    }
                }
            } else {
                val filtered = fxPresets.filter { p ->
                    (catFilter != PresetCategoryFilter.FAVORITES || p.isFavorite) &&
                    (catFilter != PresetCategoryFilter.STOCK || p.category == "Stock") &&
                    (catFilter != PresetCategoryFilter.CUSTOM || p.category == "Custom") &&
                    (q.isEmpty() || p.name.lowercase().contains(q))
                }.sortedWith(
                    when (sortMode) {
                        PresetSortMode.NAME -> compareBy { it.name }
                        PresetSortMode.FAVORITES -> compareByDescending<FxPreset> { it.isFavorite }.thenByDescending { it.lastUsedEpochMs }
                        PresetSortMode.RECENT -> compareByDescending { it.lastUsedEpochMs }
                    }
                )
                LazyColumn(modifier = Modifier.weight(1f)) {
                    items(filtered, key = { it.id }) { p ->
                        PresetRowItem(
                            name = p.name,
                            meta = "${p.modules.size} modules · ${p.category}",
                            isActive = p.id == activeFxId,
                            isFavorite = p.isFavorite,
                            confirmingDelete = confirmDeleteId == p.id,
                            onApply = { onApplyPreset(p.id) },
                            onToggleFav = { onToggleFavorite(p.id) },
                            onDownload = { onExportSingle(p.id) },
                            onAskDelete = { confirmDeleteId = p.id },
                            onConfirmDelete = { onDeletePreset(p.id); confirmDeleteId = null },
                            onCancelDelete = { confirmDeleteId = null }
                        )
                        HorizontalDivider(color = DspColors.Hairline)
                    }
                }
            }
        }
    }
}

@Composable
private fun PresetRowItem(
    name: String,
    meta: String,
    isActive: Boolean,
    isFavorite: Boolean,
    confirmingDelete: Boolean,
    onApply: () -> Unit,
    onToggleFav: () -> Unit,
    onDownload: () -> Unit,
    onAskDelete: () -> Unit,
    onConfirmDelete: () -> Unit,
    onCancelDelete: () -> Unit
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .background(if (isActive) DspColors.CyanDim.copy(alpha = 0.6f) else DspColors.Surface1)
            .padding(horizontal = 12.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp)
    ) {
        Column(modifier = Modifier.weight(1f).clickable { onApply() }) {
            Text(name, color = if (isActive) DspColors.Cyan else DspColors.TextPrimary, fontSize = 13.sp, fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(meta, color = DspColors.TextTertiary, fontSize = 11.sp, fontFamily = FontFamily.Monospace)
        }
        IconButton(onClick = onDownload, modifier = Modifier.size(32.dp)) {
            Icon(Icons.Filled.Download, contentDescription = "書き出し", tint = DspColors.TextSecondary, modifier = Modifier.size(16.dp))
        }
        IconButton(onClick = onToggleFav, modifier = Modifier.size(32.dp)) {
            Icon(if (isFavorite) Icons.Filled.Star else Icons.Filled.StarBorder, contentDescription = "お気に入り", tint = if (isFavorite) DspColors.Amber else DspColors.TextTertiary, modifier = Modifier.size(17.dp))
        }
        if (confirmingDelete) {
            SmallHeaderBtn("確定", onConfirmDelete, amber = true)
            SmallHeaderBtn("中止", onCancelDelete)
        } else {
            IconButton(onClick = onAskDelete, modifier = Modifier.size(32.dp)) {
                Icon(Icons.Filled.Delete, contentDescription = "削除", tint = DspColors.TextSecondary, modifier = Modifier.size(16.dp))
            }
        }
    }
}

@Composable
private fun SmallHeaderBtn(text: String, onClick: () -> Unit, highlighted: Boolean = false, amber: Boolean = false) {
    Box(
        modifier = Modifier
            .height(30.dp)
            .clip(RoundedCornerShape(4.dp))
            .background(when { amber -> DspColors.AmberDim; highlighted -> DspColors.CyanDim; else -> DspColors.Surface2 })
            .then(when {
                amber -> Modifier.border(1.dp, DspColors.Amber, RoundedCornerShape(4.dp))
                highlighted -> Modifier.border(1.dp, DspColors.Cyan, RoundedCornerShape(4.dp))
                else -> Modifier
            })
            .clickable { onClick() }
            .padding(horizontal = 10.dp),
        contentAlignment = Alignment.Center
    ) {
        Text(text, color = if (amber) DspColors.Amber else DspColors.TextPrimary, fontSize = 11.sp, fontWeight = FontWeight.Medium)
    }
}
