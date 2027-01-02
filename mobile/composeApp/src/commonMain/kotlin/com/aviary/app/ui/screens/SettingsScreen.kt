package com.aviary.app.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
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
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.aviary.app.model.NativeDevice
import com.aviary.app.ui.AppState
import com.aviary.app.ui.components.AgentAvatar
import com.aviary.app.ui.components.AviaryButton
import com.aviary.app.ui.components.AviaryIcon
import com.aviary.app.ui.components.AviaryIconButton
import com.aviary.app.ui.components.AviaryIconKind
import com.aviary.app.ui.components.Avatar
import com.aviary.app.ui.components.DividerLine
import com.aviary.app.ui.components.EmptyState
import com.aviary.app.ui.components.SectionHeader
import com.aviary.app.ui.components.platformLabel
import com.aviary.app.ui.theme.LocalAviaryColors
import com.aviary.app.ui.theme.LocalAviaryTypography
import com.aviary.app.ui.theme.aviaryColors

private val ACCENTS = listOf<Pair<Int?, String>>(
    null to "sunset",
    250 to "blue",
    300 to "violet",
    20 to "rose",
    75 to "amber",
    190 to "cyan",
)

@Composable
fun SettingsScreen(state: AppState, onBack: (() -> Unit)?) {
    val colors = LocalAviaryColors.current
    val typography = LocalAviaryTypography.current
    val prefs = state.preferences
    val user = state.me?.user
    val scroll = rememberScrollState()
    var editingName by remember { mutableStateOf(false) }
    var nameDraft by remember(user?.name) { mutableStateOf(user?.name.orEmpty()) }

    LaunchedEffect(Unit) {
        if (state.devices.isEmpty()) state.loadDevices()
    }

    Column(Modifier.fillMaxSize().background(colors.surface0)) {
        Row(
            modifier = Modifier.fillMaxWidth().height(58.dp).background(colors.surface1).padding(horizontal = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            if (onBack != null) {
                AviaryIconButton(AviaryIconKind.BACK, "back", onBack, size = 42.dp)
            }
            Text("settings", style = typography.heading, color = colors.text, modifier = Modifier.padding(start = if (onBack == null) 14.dp else 0.dp))
        }
        Box(Modifier.fillMaxWidth().height(1.dp).background(colors.border))
        Box(Modifier.fillMaxSize().verticalScroll(scroll), contentAlignment = Alignment.TopCenter) {
            Column(
                modifier = Modifier.widthIn(max = 680.dp).fillMaxWidth().padding(horizontal = 18.dp, vertical = 18.dp),
                verticalArrangement = Arrangement.spacedBy(22.dp),
            ) {
                // Account
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    if (user != null) Avatar(user.name.ifBlank { user.id }, user.id, size = 48.dp)
                    Column(Modifier.weight(1f)) {
                        if (editingName) {
                            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                Box(
                                    modifier = Modifier
                                        .weight(1f)
                                        .clip(RoundedCornerShape(8.dp))
                                        .background(colors.surface1)
                                        .border(1.dp, colors.borderStrong, RoundedCornerShape(8.dp))
                                        .padding(horizontal = 10.dp, vertical = 8.dp),
                                ) {
                                    BasicTextField(
                                        value = nameDraft,
                                        onValueChange = { nameDraft = it },
                                        singleLine = true,
                                        textStyle = typography.body.copy(color = colors.text),
                                        cursorBrush = SolidColor(colors.accent),
                                    )
                                }
                                AviaryButton("save", {
                                    state.renameSelf(nameDraft)
                                    editingName = false
                                }, enabled = nameDraft.isNotBlank())
                            }
                        } else {
                            Text(user?.name ?: "signed in", style = typography.heading, color = colors.text, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            user?.email?.let { Text(it, style = typography.secondary, color = colors.textMuted, maxLines = 1, overflow = TextOverflow.Ellipsis) }
                            Text(
                                "${user?.role ?: "member"} · ${state.baseUrl}",
                                style = typography.meta,
                                color = colors.textFaint,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                    }
                    if (!editingName) {
                        AviaryIconButton(AviaryIconKind.EDIT, "edit display name", { editingName = true }, size = 36.dp, iconSize = 16.dp)
                    }
                }

                DividerLine()

                // Devices
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    SectionHeader("devices", AviaryIconKind.WINDOW)
                    Text(
                        "Native apps signed in through device approval. Revoking signs that device out immediately.",
                        style = typography.secondary,
                        color = colors.textMuted,
                    )
                    when {
                        state.devicesLoading && state.devices.isEmpty() -> Text("loading devices…", style = typography.secondary, color = colors.textFaint)
                        state.devices.isEmpty() -> Text("no native devices are signed in", style = typography.secondary, color = colors.textFaint)
                        else -> Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            for (device in state.devices) {
                                DeviceRow(state, device)
                            }
                        }
                    }
                }

                DividerLine()

                // Appearance
                Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    SectionHeader("appearance", AviaryIconKind.PALETTE)
                    ChoiceRow("theme") {
                        ChoiceChip("system", prefs.scheme == null) { state.setScheme(null) }
                        ChoiceChip("light", prefs.scheme == "light") { state.setScheme("light") }
                        ChoiceChip("dark", prefs.scheme == "dark") { state.setScheme("dark") }
                    }
                    ChoiceRow("text size") {
                        ChoiceChip("small", prefs.typeScale == "sm") { state.setTypeScale("sm") }
                        ChoiceChip("medium", (prefs.typeScale ?: "md") == "md") { state.setTypeScale("md") }
                        ChoiceChip("large", prefs.typeScale == "lg") { state.setTypeScale("lg") }
                    }
                    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        Text("accent", style = typography.secondary, color = colors.textMuted)
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                            for ((hue, label) in ACCENTS) {
                                val selected = prefs.accentHue == hue
                                val accent = aviaryColors(colors.dark, hue).accent
                                Box(
                                    modifier = Modifier
                                        .size(34.dp)
                                        .clip(CircleShape)
                                        .background(accent)
                                        .border(
                                            if (selected) 2.dp else 1.dp,
                                            if (selected) colors.text else colors.borderStrong,
                                            CircleShape,
                                        )
                                        .clickable { state.setAccentHue(hue) },
                                    contentAlignment = Alignment.Center,
                                ) {
                                    if (selected) AviaryIcon(AviaryIconKind.CHECK, size = 14.dp, tint = aviaryColors(colors.dark, hue).accentInk)
                                }
                            }
                        }
                        Text("the app's own colour (live, main, send)", style = typography.meta, color = colors.textFaint)
                    }
                }

                DividerLine()

                // Voice input
                Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    SectionHeader("voice", AviaryIconKind.MIC)
                    val preferred = prefs.voiceMode ?: "both"
                    val effective = when (preferred) {
                        "transcript" -> "transcript"
                        "voice" -> "voice"
                        else -> if (state.supportsVoiceBoth) "both" else "voice"
                    }
                    ChoiceRow("mic mode") {
                        ChoiceChip("transcript", effective == "transcript") { state.setVoiceMode("transcript") }
                        ChoiceChip("voice note", effective == "voice") { state.setVoiceMode("voice") }
                        if (state.supportsVoiceBoth) {
                            ChoiceChip("both", effective == "both") { state.setVoiceMode("both") }
                        }
                    }
                    Text(
                        if (state.supportsVoiceBoth) {
                            "transcript types what you say; voice note sends a recording; both sends the recording with its words."
                        } else {
                            "transcript types what you say; voice note sends a recording. Simultaneous audio and words is not available on this platform."
                        },
                        style = typography.meta,
                        color = colors.textFaint,
                    )
                }

                DividerLine()

                // Agents in the rail
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    SectionHeader("agents in the left panel", AviaryIconKind.SIDEBAR)
                    Text("Hidden agents stay reachable from their sessions when selected.", style = typography.secondary, color = colors.textMuted)
                    if (state.agents.isEmpty()) {
                        Text("no agents are configured", style = typography.secondary, color = colors.textFaint)
                    } else {
                        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                            for (agent in state.agents) {
                                val visible = agent.id !in state.hiddenAgents
                                Row(
                                    modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                                ) {
                                    AgentAvatar(agent, size = 30.dp)
                                    Text(agent.name.ifBlank { agent.id }, style = typography.body, color = colors.text, modifier = Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis)
                                    AviarySwitch(visible) { state.setAgentVisible(agent.id, it) }
                                }
                            }
                        }
                    }
                }

                DividerLine()

                // Downloads and admin (web-only)
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    SectionHeader("more", AviaryIconKind.EXTERNAL)
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        AviaryButton("download apps", { state.openDownloads() }, kind = AviaryIconKind.DOWNLOAD, primary = false)
                        if (user?.role == "admin") {
                            AviaryButton("admin console", { state.openAdmin() }, kind = AviaryIconKind.EXTERNAL, primary = false)
                        }
                    }
                    if (user?.role == "admin") {
                        Text("The administration console lives on the web and opens in your browser.", style = typography.meta, color = colors.textFaint)
                    }
                }

                DividerLine()

                AviaryButton("sign out & revoke this device", { state.signOut() }, kind = AviaryIconKind.SIGN_OUT, primary = false, modifier = Modifier.fillMaxWidth())

                DividerLine()

                // Privacy is deliberately quiet and last: just the label and the switch, no explanation.
                Row(
                    modifier = Modifier.fillMaxWidth().padding(bottom = 12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    Text("private mode", style = typography.body, color = colors.text)
                    AviarySwitch(prefs.privacyMode != "public") { state.setPrivacyMode(if (it) "private" else "public") }
                }
            }
        }
    }
}

@Composable
private fun DeviceRow(state: AppState, device: NativeDevice) {
    val colors = LocalAviaryColors.current
    val typography = LocalAviaryTypography.current
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(10.dp))
            .background(colors.surface1)
            .border(1.dp, colors.border, RoundedCornerShape(10.dp))
            .padding(horizontal = 12.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        AviaryIcon(AviaryIconKind.WINDOW, size = 16.dp, tint = colors.textMuted)
        Column(Modifier.weight(1f)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Text(device.name, style = typography.body, color = colors.text, maxLines = 1, overflow = TextOverflow.Ellipsis)
                if (device.current) {
                    Box(Modifier.clip(RoundedCornerShape(6.dp)).background(colors.fillSelected).padding(horizontal = 6.dp, vertical = 1.dp)) {
                        Text("this device", style = typography.meta, color = colors.textMuted)
                    }
                }
            }
            val added = device.createdAt.take(10)
            Text("${platformLabel(device.platform)} · added $added", style = typography.meta, color = colors.textFaint)
        }
        if (device.current) {
            AviaryButton("sign out", { state.signOut() }, primary = false)
        } else {
            AviaryButton("revoke", { state.revokeDevice(device) }, primary = false, danger = true)
        }
    }
}

@Composable
private fun ChoiceRow(label: String, content: @Composable () -> Unit) {
    val colors = LocalAviaryColors.current
    val typography = LocalAviaryTypography.current
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        Text(label, style = typography.secondary, color = colors.textMuted, modifier = Modifier.widthIn(min = 76.dp))
        Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) { content() }
    }
}

@Composable
private fun ChoiceChip(label: String, on: Boolean, onClick: () -> Unit) {
    val colors = LocalAviaryColors.current
    val typography = LocalAviaryTypography.current
    Box(
        modifier = Modifier
            .clip(RoundedCornerShape(8.dp))
            .background(if (on) colors.fillSelected else Color.Transparent)
            .clickable(onClick = onClick)
            .padding(horizontal = 10.dp, vertical = 6.dp),
        contentAlignment = Alignment.Center,
    ) {
        Text(label, style = typography.label, color = if (on) colors.text else colors.textMuted)
    }
}

@Composable
private fun AviarySwitch(checked: Boolean, onChange: (Boolean) -> Unit) {
    val colors = LocalAviaryColors.current
    Switch(
        checked = checked,
        onCheckedChange = onChange,
        colors = SwitchDefaults.colors(
            checkedThumbColor = colors.accentInk,
            checkedTrackColor = colors.accent,
            uncheckedThumbColor = colors.textMuted,
            uncheckedTrackColor = colors.surface2,
            uncheckedBorderColor = colors.borderStrong,
        ),
    )
}
