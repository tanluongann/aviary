package com.aviary.app.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.aviary.app.domain.StatusTone
import com.aviary.app.domain.avatarHue
import com.aviary.app.domain.initialsOf
import com.aviary.app.model.Agent
import com.aviary.app.model.ChatTheme
import com.aviary.app.ui.theme.AviaryColors
import com.aviary.app.ui.theme.LocalAviaryColors
import com.aviary.app.ui.theme.LocalAviaryTypography
import com.aviary.app.ui.theme.avatarBackground
import com.aviary.app.ui.theme.avatarForeground

fun toneColor(colors: AviaryColors, tone: StatusTone): Color = when (tone) {
    StatusTone.FOCUSING -> colors.textMuted
    StatusTone.RUNNING -> colors.textThinking
    StatusTone.WORKING -> colors.textWorking
    StatusTone.ATTENTION -> colors.warn
    StatusTone.OFFLINE -> colors.danger
    StatusTone.IDLE, StatusTone.DONE -> colors.textFaint
}

@Composable
fun Avatar(
    name: String,
    id: String,
    hue: Int? = null,
    initials: String? = null,
    modifier: Modifier = Modifier,
    size: Dp = 32.dp,
) {
    val colors = LocalAviaryColors.current
    val typography = LocalAviaryTypography.current
    val resolvedHue = hue ?: avatarHue(id)
    Box(
        modifier = modifier
            .size(size)
            .clip(CircleShape)
            .background(avatarBackground(resolvedHue, colors.dark)),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            text = (initials?.takeIf { it.isNotBlank() } ?: initialsOf(name)).take(2),
            color = avatarForeground(resolvedHue, colors.dark),
            style = typography.label.copy(
                fontSize = (size.value * 0.34f).sp,
                fontWeight = FontWeight.SemiBold,
            ),
            maxLines = 1,
        )
    }
}

@Composable
fun AgentAvatar(agent: Agent, size: Dp = 32.dp, modifier: Modifier = Modifier) {
    val theme = agent.theme
    Avatar(
        name = agent.name.ifBlank { agent.id },
        id = agent.id,
        hue = theme?.avatar?.hue ?: theme?.hue,
        initials = theme?.avatar?.initials,
        size = size,
        modifier = modifier,
    )
}

@Composable
fun AviaryIconButton(
    kind: AviaryIconKind,
    label: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    tint: Color? = null,
    size: Dp = 40.dp,
    iconSize: Dp = 18.dp,
    background: Color? = null,
) {
    val colors = LocalAviaryColors.current
    Box(
        modifier = modifier
            .size(size)
            .clip(RoundedCornerShape(8.dp))
            .background(background ?: Color.Transparent)
            .clickable(enabled = enabled, onClickLabel = label, onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        AviaryIcon(
            kind = kind,
            size = iconSize,
            tint = (tint ?: colors.textMuted).let { if (enabled) it else it.copy(alpha = 0.4f) },
        )
    }
}

@Composable
fun AviaryButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    kind: AviaryIconKind? = null,
    primary: Boolean = true,
    danger: Boolean = false,
    enabled: Boolean = true,
) {
    val colors = LocalAviaryColors.current
    val typography = LocalAviaryTypography.current
    val content = @Composable {
        if (kind != null) {
            AviaryIcon(kind, size = 15.dp, tint = contentColorFor(colors, primary, danger, enabled))
            Spacer(Modifier.width(6.dp))
        }
        Text(text, style = typography.label, color = contentColorFor(colors, primary, danger, enabled))
    }
    if (primary) {
        Button(
            onClick = onClick,
            enabled = enabled,
            modifier = modifier,
            shape = RoundedCornerShape(8.dp),
            contentPadding = androidx.compose.foundation.layout.PaddingValues(horizontal = 14.dp, vertical = 0.dp),
            colors = ButtonDefaults.buttonColors(
                containerColor = if (danger) colors.danger else colors.accent,
                contentColor = if (danger) colors.accentInk else colors.accentInk,
                disabledContainerColor = colors.surface2,
                disabledContentColor = colors.textFaint,
            ),
            content = { content() },
        )
    } else {
        OutlinedButton(
            onClick = onClick,
            enabled = enabled,
            modifier = modifier,
            shape = RoundedCornerShape(8.dp),
            contentPadding = androidx.compose.foundation.layout.PaddingValues(horizontal = 14.dp, vertical = 0.dp),
            colors = ButtonDefaults.outlinedButtonColors(contentColor = if (danger) colors.danger else colors.text),
            content = { content() },
        )
    }
}

private fun contentColorFor(colors: AviaryColors, primary: Boolean, danger: Boolean, enabled: Boolean): Color {
    if (!enabled) return colors.textFaint
    return when {
        primary -> colors.accentInk
        danger -> colors.danger
        else -> colors.text
    }
}

@Composable
fun SectionHeader(title: String, icon: AviaryIconKind? = null) {
    val colors = LocalAviaryColors.current
    val typography = LocalAviaryTypography.current
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        if (icon != null) AviaryIcon(icon, size = 14.dp, tint = colors.textFaint)
        Text(title, style = typography.label, color = colors.textMuted)
    }
}

@Composable
fun StatusText(label: String, tone: StatusTone) {
    val colors = LocalAviaryColors.current
    val typography = LocalAviaryTypography.current
    if (label.isBlank()) return
    Text(label, style = typography.meta, color = toneColor(colors, tone), maxLines = 1, overflow = TextOverflow.Ellipsis)
}

@Composable
fun Tag(text: String, color: Color, background: Color? = null) {
    val typography = LocalAviaryTypography.current
    Text(
        text = text,
        style = typography.meta.copy(fontWeight = FontWeight.Medium),
        color = color,
        modifier = Modifier
            .clip(RoundedCornerShape(6.dp))
            .background(background ?: color.copy(alpha = 0.12f))
            .padding(horizontal = 6.dp, vertical = 1.dp),
        maxLines = 1,
    )
}

@Composable
fun UnreadPill(count: Int, fresh: Boolean) {
    val colors = LocalAviaryColors.current
    val typography = LocalAviaryTypography.current
    if (!fresh) return
    val label = if (count > 99) "99+" else if (count > 0) count.toString() else ""
    Box(
        modifier = Modifier
            .then(if (label.isEmpty()) Modifier.size(7.dp) else Modifier.clip(RoundedCornerShape(99.dp)).background(colors.newDot.copy(alpha = 0.18f)).padding(horizontal = 5.dp, vertical = 1.dp)),
        contentAlignment = Alignment.Center,
    ) {
        if (label.isEmpty()) {
            Box(Modifier.size(7.dp).clip(CircleShape).background(colors.newDot))
        } else {
            Text(label, style = typography.meta.copy(fontWeight = FontWeight.SemiBold), color = colors.newDot)
        }
    }
}

@Composable
fun DividerLine(modifier: Modifier = Modifier) {
    val colors = LocalAviaryColors.current
    Box(modifier.fillMaxWidth().height(1.dp).background(colors.border))
}

@Composable
fun EmptyState(title: String, body: String? = null) {
    val colors = LocalAviaryColors.current
    val typography = LocalAviaryTypography.current
    Column(
        modifier = Modifier.fillMaxWidth().padding(24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Text(title, style = typography.heading, color = colors.text)
        if (!body.isNullOrBlank()) Text(body, style = typography.secondary, color = colors.textFaint)
    }
}

fun chatThemeOf(theme: ChatTheme?): Int? = theme?.avatar?.hue ?: theme?.hue

fun platformLabel(platform: String): String = when (platform) {
    "android" -> "Android"
    "ios" -> "iOS"
    "other" -> "Unknown device"
    else -> platform.replaceFirstChar { it.uppercase() }
}

fun shortTime(iso: String?): String {
    if (iso.isNullOrBlank() || iso.length < 16) return ""
    return iso.substring(11, 16)
}
