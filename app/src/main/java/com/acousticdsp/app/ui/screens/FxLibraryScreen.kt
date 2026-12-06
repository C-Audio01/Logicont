package com.acousticdsp.app.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.acousticdsp.app.dsp.EffeTuneLocalization
import com.acousticdsp.app.dsp.GeneratedEffeTuneCatalog
import com.acousticdsp.app.ui.theme.DspColors

@Composable
fun FxLibraryScreen(
    addedModuleTypes: List<String>,
    onAddModule: (String) -> Unit
) {
    var query by remember { mutableStateOf("") }
    var selectedCategory by remember { mutableStateOf("All") }
    val addedSet = remember(addedModuleTypes) { addedModuleTypes.toSet() }

    val categories = remember {
        listOf("All") + GeneratedEffeTuneCatalog.plugins.map { it.category }.distinct()
    }

    val filtered = remember(query, selectedCategory) {
        val q = query.trim().lowercase()
        GeneratedEffeTuneCatalog.plugins.filter { p ->
            if (selectedCategory != "All" && p.category != selectedCategory) return@filter false
            if (q.isEmpty()) return@filter true
            val jaName = EffeTuneLocalization.displayName(p.typeName, true).lowercase()
            val jaDesc = EffeTuneLocalization.description(p, true).lowercase()
            p.typeName.lowercase().contains(q) || jaName.contains(q) || jaDesc.contains(q) || p.category.lowercase().contains(q)
        }
    }

    Column(modifier = Modifier.fillMaxSize(), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        OutlinedTextField(
            value = query,
            onValueChange = { query = it },
            placeholder = { Text("EffeTune 全${GeneratedEffeTuneCatalog.plugins.size}種を検索...", color = DspColors.TextTertiary, fontSize = 13.sp) },
            leadingIcon = { Icon(Icons.Filled.Search, contentDescription = null, tint = DspColors.TextTertiary, modifier = Modifier.size(18.dp)) },
            singleLine = true,
            colors = OutlinedTextFieldDefaults.colors(
                focusedContainerColor = DspColors.Well,
                unfocusedContainerColor = DspColors.Well,
                focusedBorderColor = DspColors.Cyan,
                unfocusedBorderColor = DspColors.Hairline,
                focusedTextColor = DspColors.TextPrimary,
                unfocusedTextColor = DspColors.TextPrimary
            ),
            modifier = Modifier.fillMaxWidth()
        )

        Row(
            modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
            horizontalArrangement = Arrangement.spacedBy(6.dp)
        ) {
            categories.forEach { cat ->
                val active = selectedCategory == cat
                Box(
                    modifier = Modifier
                        .height(32.dp)
                        .clip(RoundedCornerShape(4.dp))
                        .background(if (active) DspColors.CyanDim else DspColors.Surface1)
                        .then(if (active) Modifier.border(1.dp, DspColors.Cyan, RoundedCornerShape(4.dp)) else Modifier)
                        .clickable { selectedCategory = cat }
                        .padding(horizontal = 10.dp),
                    contentAlignment = Alignment.Center
                ) {
                    Text(
                        EffeTuneLocalization.categoryLabels[cat] ?: cat,
                        color = if (active) DspColors.TextPrimary else DspColors.TextSecondary,
                        fontSize = 12.sp
                    )
                }
            }
        }

        LazyColumn(
            modifier = Modifier.fillMaxWidth().weight(1f),
            verticalArrangement = Arrangement.spacedBy(6.dp)
        ) {
            items(filtered, key = { it.typeName }) { plugin ->
                val isAdded = plugin.typeName in addedSet
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(4.dp))
                        .background(DspColors.Surface1)
                        .padding(horizontal = 12.dp, vertical = 10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp)
                ) {
                    Column(modifier = Modifier.weight(1f)) {
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                            Text(
                                EffeTuneLocalization.displayName(plugin.typeName, true),
                                color = DspColors.TextPrimary,
                                fontSize = 13.sp,
                                fontWeight = FontWeight.Medium,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                modifier = Modifier.weight(1f, fill = false)
                            )
                            Text("· ${plugin.category}", color = DspColors.TextTertiary, fontSize = 11.sp)
                        }
                        Text(
                            EffeTuneLocalization.description(plugin, true),
                            color = DspColors.TextSecondary,
                            fontSize = 12.sp,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis
                        )
                    }

                    Row(
                        modifier = Modifier
                            .height(32.dp)
                            .clip(RoundedCornerShape(4.dp))
                            .background(if (isAdded) DspColors.AmberDim else DspColors.CyanDim)
                            .border(1.dp, if (isAdded) DspColors.Amber else DspColors.Cyan, RoundedCornerShape(4.dp))
                            .clickable(enabled = !isAdded) { onAddModule(plugin.typeName) }
                            .padding(horizontal = 10.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(4.dp)
                    ) {
                        if (isAdded) Icon(Icons.Filled.Check, contentDescription = null, tint = DspColors.Amber, modifier = Modifier.size(14.dp))
                        Text(
                            if (isAdded) "追加済" else "+ 追加",
                            color = if (isAdded) DspColors.Amber else DspColors.TextPrimary,
                            fontSize = 12.sp,
                            fontWeight = FontWeight.Medium
                        )
                    }
                }
            }
        }
    }
}
