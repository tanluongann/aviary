@file:OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)

package com.aviary.app.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.aviary.app.domain.addTags
import com.aviary.app.domain.cleanTag
import com.aviary.app.ui.theme.LocalAviaryColors
import com.aviary.app.ui.theme.LocalAviaryTypography
import com.aviary.app.ui.theme.aviaryColors

@Composable
fun AviaryDialog(
    title: String,
    onDismiss: () -> Unit,
    content: @Composable ColumnScope.() -> Unit,
) {
    val colors = LocalAviaryColors.current
    val typography = LocalAviaryTypography.current
    Dialog(
        onDismissRequest = onDismiss,
        properties = DialogProperties(usePlatformDefaultWidth = false),
    ) {
        Box(Modifier.fillMaxSize().padding(18.dp), contentAlignment = Alignment.Center) {
            Column(
                modifier = Modifier
                    .widthIn(max = 460.dp)
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(14.dp))
                    .background(colors.surface1)
                    .border(1.dp, colors.borderStrong, RoundedCornerShape(14.dp))
                    .padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(title, style = typography.heading, color = colors.text, modifier = Modifier.weight(1f))
                    AviaryIconButton(AviaryIconKind.CLOSE, "close dialog", onDismiss, size = 32.dp, iconSize = 15.dp)
                }
                content()
            }
        }
    }
}

@Composable
fun DialogField(
    value: String,
    onValueChange: (String) -> Unit,
    modifier: Modifier = Modifier,
    placeholder: String = "",
    singleLine: Boolean = true,
) {
    val colors = LocalAviaryColors.current
    val typography = LocalAviaryTypography.current
    Box(
        modifier = modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(8.dp))
            .background(colors.surface0)
            .border(1.dp, colors.borderStrong, RoundedCornerShape(8.dp))
            .padding(horizontal = 11.dp, vertical = 9.dp),
    ) {
        BasicTextField(
            value = value,
            onValueChange = onValueChange,
            singleLine = singleLine,
            textStyle = typography.body.copy(color = colors.text),
            cursorBrush = SolidColor(colors.accent),
            decorationBox = { inner ->
                if (value.isEmpty() && placeholder.isNotEmpty()) {
                    Text(placeholder, style = typography.body, color = colors.textFaint)
                }
                inner()
            },
        )
    }
}

@Composable
fun RenameDialog(
    title: String,
    initial: String,
    placeholder: String,
    confirmLabel: String = "save",
    hint: String? = null,
    onDismiss: () -> Unit,
    onSave: (String) -> Unit,
) {
    val typography = LocalAviaryTypography.current
    val colors = LocalAviaryColors.current
    var value by remember(initial) { mutableStateOf(initial) }
    AviaryDialog(title = title, onDismiss = onDismiss) {
        if (hint != null) {
            Text(hint, style = typography.meta, color = colors.textFaint)
        }
        DialogField(value = value, onValueChange = { value = it }, placeholder = placeholder)
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.align(Alignment.End)) {
            AviaryButton("cancel", onDismiss, primary = false)
            AviaryButton(confirmLabel, { onSave(value) })
        }
    }
}

@Composable
fun ConfirmDialog(
    title: String,
    body: String,
    confirmLabel: String,
    onDismiss: () -> Unit,
    onConfirm: () -> Unit,
) {
    val typography = LocalAviaryTypography.current
    val colors = LocalAviaryColors.current
    AviaryDialog(title = title, onDismiss = onDismiss) {
        Text(body, style = typography.secondary, color = colors.textMuted)
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.align(Alignment.End)) {
            AviaryButton("cancel", onDismiss, primary = false)
            AviaryButton(confirmLabel, onConfirm, danger = true)
        }
    }
}

@Composable
fun TagEditorDialog(
    title: String,
    initialTags: List<String>,
    onDismiss: () -> Unit,
    onSave: (List<String>) -> Unit,
) {
    val typography = LocalAviaryTypography.current
    val colors = LocalAviaryColors.current
    var tags by remember(initialTags) { mutableStateOf(initialTags) }
    var draft by remember { mutableStateOf("") }
    var error by remember { mutableStateOf<String?>(null) }

    fun add() {
        val result = addTags(tags, draft)
        if (result.error != null) {
            error = result.error
            return
        }
        tags = result.tags
        draft = ""
        error = null
    }

    AviaryDialog(title = title, onDismiss = onDismiss) {
        Text(
            "Labels shared with this item. Separate tags with commas or spaces.",
            style = typography.meta,
            color = colors.textFaint,
        )
        if (tags.isNotEmpty()) {
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                for (tag in tags) {
                    Row(
                        modifier = Modifier
                            .clip(RoundedCornerShape(6.dp))
                            .background(colors.surface2)
                            .padding(start = 8.dp, end = 2.dp, top = 3.dp, bottom = 3.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(2.dp),
                    ) {
                        Text(tag, style = typography.meta.copy(fontWeight = FontWeight.Medium), color = colors.text)
                        AviaryIconButton(
                            AviaryIconKind.CLOSE,
                            "remove tag $tag",
                            { tags = tags.filterNot { it.equals(tag, ignoreCase = true) } },
                            size = 22.dp,
                            iconSize = 10.dp,
                        )
                    }
                }
            }
        }
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            DialogField(
                value = draft,
                onValueChange = { draft = it; error = null },
                placeholder = "add a tag…",
                modifier = Modifier.weight(1f),
            )
            AviaryButton("add", { add() }, primary = false, enabled = cleanTag(draft).isNotEmpty())
        }
        if (error != null) Text(error!!, style = typography.meta, color = colors.danger)
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.align(Alignment.End)) {
            AviaryButton("cancel", onDismiss, primary = false)
            AviaryButton("save", { onSave(tags) })
        }
    }
}

private val CHAT_HUES = listOf(165, 190, 220, 250, 280, 315, 345, 20, 45, 75, 110, 140)

@Composable
fun HuePickerDialog(
    title: String,
    initialHue: Int?,
    onDismiss: () -> Unit,
    onSave: (Int?) -> Unit,
) {
    val colors = LocalAviaryColors.current
    val typography = LocalAviaryTypography.current
    AviaryDialog(title = title, onDismiss = onDismiss) {
        Text(
            "Tints the conversation's text and tool glyphs. Default leaves the app's neutral text colour.",
            style = typography.meta,
            color = colors.textFaint,
        )
        FlowRow(
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Box(
                modifier = Modifier
                    .clip(RoundedCornerShape(8.dp))
                    .background(if (initialHue == null) colors.fillSelected else colors.surface2)
                    .clickable { onSave(null) }
                    .padding(horizontal = 10.dp, vertical = 8.dp),
            ) {
                Text("default", style = typography.label, color = colors.text)
            }
            for (hue in CHAT_HUES) {
                val selected = initialHue?.mod(360) == hue
                val swatch = aviaryColors(colors.dark, hue).accent
                Box(
                    modifier = Modifier
                        .size(34.dp)
                        .clip(CircleShape)
                        .background(swatch)
                        .border(
                            if (selected) 2.dp else 1.dp,
                            if (selected) colors.text else colors.borderStrong,
                            CircleShape,
                        )
                        .clickable { onSave(hue) },
                    contentAlignment = Alignment.Center,
                ) {
                    if (selected) AviaryIcon(AviaryIconKind.CHECK, size = 14.dp, tint = aviaryColors(colors.dark, hue).accentInk)
                }
            }
        }
    }
}


@Composable
fun SearchField(
    value: String,
    onValueChange: (String) -> Unit,
    placeholder: String,
    modifier: Modifier = Modifier,
) {
    val colors = LocalAviaryColors.current
    val typography = LocalAviaryTypography.current
    Row(
        modifier = modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(8.dp))
            .background(colors.surface0)
            .border(1.dp, colors.border, RoundedCornerShape(8.dp))
            .padding(horizontal = 9.dp, vertical = 7.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(7.dp),
    ) {
        AviaryIcon(AviaryIconKind.SEARCH, size = 14.dp, tint = colors.textFaint)
        Box(Modifier.weight(1f)) {
            BasicTextField(
                value = value,
                onValueChange = onValueChange,
                singleLine = true,
                textStyle = typography.secondary.copy(color = colors.text),
                cursorBrush = SolidColor(colors.accent),
                decorationBox = { inner ->
                    if (value.isEmpty()) Text(placeholder, style = typography.secondary, color = colors.textFaint)
                    inner()
                },
            )
        }
        if (value.isNotEmpty()) {
            AviaryIconButton(AviaryIconKind.CLOSE, "clear search", { onValueChange("") }, size = 24.dp, iconSize = 12.dp)
        }
    }
}
