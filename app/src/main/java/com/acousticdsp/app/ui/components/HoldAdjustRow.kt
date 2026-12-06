package com.acousticdsp.app.ui.components

import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.acousticdsp.app.ui.theme.DspColors
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.util.Locale

@Composable
fun HoldAdjustRow(
    label: String,
    displayValue: String,
    rawValue: Float,
    min: Float,
    max: Float,
    unitLabel: String,
    longPressMs: Int,
    locked: Boolean = false,
    decimals: Int = 1,
    modifier: Modifier = Modifier,
    onChange: (Float) -> Unit
) {
    var holding by remember { mutableStateOf(false) }
    var holdHint by remember { mutableStateOf(false) }
    var dialogOpen by remember { mutableStateOf(false) }
    var draftText by remember { mutableStateOf("") }
    val scope = rememberCoroutineScope()

    val progress by animateFloatAsState(
        targetValue = if (holding) 1f else 0f,
        animationSpec = tween(durationMillis = if (holding) longPressMs else 80, easing = LinearEasing),
        label = "holdProgress"
    )

    Box(
        modifier = modifier
            .clip(RoundedCornerShape(4.dp))
            .background(if (holding) DspColors.CyanDim else DspColors.Surface1)
            .alpha(if (locked) 0.72f else 1f)
            .pointerInput(locked, longPressMs, rawValue) {
                detectTapGestures(
                    onPress = {
                        if (locked) {
                            holdHint = true
                            scope.launch { delay(900); holdHint = false }
                            return@detectTapGestures
                        }
                        holding = true
                        val job = scope.launch {
                            delay(longPressMs.toLong())
                            holding = false
                            draftText = if (decimals == 0) rawValue.toInt().toString() else String.format(Locale.US, "%.${decimals}f", rawValue)
                            dialogOpen = true
                        }
                        val released = tryAwaitRelease()
                        if (released && job.isActive) {
                            job.cancel()
                            holding = false
                            holdHint = true
                            scope.launch { delay(900); holdHint = false }
                        } else {
                            job.cancel()
                            holding = false
                        }
                    }
                )
            }
    ) {
        Column(
            modifier = Modifier.fillMaxSize().padding(horizontal = 12.dp, vertical = 8.dp),
            verticalArrangement = Arrangement.Center
        ) {
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                Text(label, color = DspColors.TextSecondary, fontSize = 12.sp)
                if (locked) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(3.dp)) {
                        Icon(Icons.Filled.Lock, contentDescription = null, tint = DspColors.Amber, modifier = Modifier.size(11.dp))
                        Text("LOCKED", color = DspColors.Amber, fontSize = 11.sp, fontFamily = FontFamily.Monospace)
                    }
                } else {
                    Text(
                        when {
                            holding -> "入力を開く..."
                            holdHint -> "長押しで入力"
                            else -> "長押し入力"
                        },
                        color = if (holding || holdHint) DspColors.Cyan else DspColors.TextTertiary,
                        fontSize = 11.sp,
                        fontFamily = FontFamily.Monospace
                    )
                }
            }
            Spacer(Modifier.height(2.dp))
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.Bottom) {
                Text(displayValue, color = DspColors.TextPrimary, fontSize = 15.sp, fontWeight = FontWeight.Medium, fontFamily = FontFamily.Monospace)
                Text(unitLabel, color = DspColors.TextTertiary, fontSize = 11.sp, fontFamily = FontFamily.Monospace)
            }
        }
        Box(
            modifier = Modifier
                .align(Alignment.BottomStart)
                .fillMaxWidth(progress)
                .height(2.dp)
                .background(DspColors.Cyan)
        )
    }

    if (dialogOpen) {
        NumericInputDialog(
            title = "$label 数値入力",
            rangeHint = "$min – $max $unitLabel",
            initialText = draftText,
            onDismiss = { dialogOpen = false },
            onApply = { parsed ->
                onChange(parsed.coerceIn(min, max))
                dialogOpen = false
            }
        )
    }
}

@Composable
fun NumericInputDialog(
    title: String,
    rangeHint: String,
    initialText: String,
    onDismiss: () -> Unit,
    onApply: (Float) -> Unit
) {
    var text by remember { mutableStateOf(initialText) }
    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = DspColors.Surface1,
        title = {
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                Text(title, color = DspColors.TextPrimary, fontSize = 14.sp, fontWeight = FontWeight.Medium)
                Text(rangeHint, color = DspColors.TextTertiary, fontSize = 11.sp, fontFamily = FontFamily.Monospace)
            }
        },
        text = {
            OutlinedTextField(
                value = text,
                onValueChange = { text = it },
                singleLine = true,
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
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
        },
        confirmButton = {
            Box(
                modifier = Modifier
                    .clip(RoundedCornerShape(4.dp))
                    .background(DspColors.CyanDim)
                    .border(1.dp, DspColors.Cyan, RoundedCornerShape(4.dp))
                    .pointerInput(text) {
                        detectTapGestures { text.toFloatOrNull()?.let(onApply) ?: onDismiss() }
                    }
                    .padding(horizontal = 16.dp, vertical = 8.dp)
            ) {
                Text("適用", color = DspColors.TextPrimary, fontSize = 12.sp, fontWeight = FontWeight.Medium)
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) {
                Text("キャンセル", color = DspColors.TextSecondary, fontSize = 12.sp)
            }
        }
    )
}
