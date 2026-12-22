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
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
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
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.aviary.app.domain.nowMillis
import com.aviary.app.ui.AppState
import com.aviary.app.ui.EntryPhase
import com.aviary.app.ui.components.AviaryButton
import com.aviary.app.ui.components.AviaryIcon
import com.aviary.app.ui.components.AviaryIconKind
import com.aviary.app.ui.components.AviaryIconButton
import com.aviary.app.ui.components.DividerLine
import com.aviary.app.ui.theme.LocalAviaryColors
import com.aviary.app.ui.theme.LocalAviaryTypography

@Composable
fun AviaryLogo(modifier: Modifier = Modifier) {
    val colors = LocalAviaryColors.current
    val typography = LocalAviaryTypography.current
    Row(modifier = modifier, verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(7.dp)) {
        Box(
            modifier = Modifier.size(22.dp).clip(RoundedCornerShape(7.dp)).background(colors.accent),
            contentAlignment = Alignment.Center,
        ) {
            AviaryIcon(AviaryIconKind.FORWARD, size = 14.dp, tint = colors.accentInk)
        }
        Text("aviary", style = typography.heading.copy(fontWeight = FontWeight.SemiBold), color = colors.text)
    }
}

@Composable
fun ConnectScreen(state: AppState) {
    val colors = LocalAviaryColors.current
    val typography = LocalAviaryTypography.current
    val scroll = rememberScrollState()
    var url by remember { mutableStateOf(state.baseUrl) }

    Box(
        modifier = Modifier.fillMaxSize().background(colors.surface0).verticalScroll(scroll).padding(20.dp),
        contentAlignment = Alignment.Center,
    ) {
        Column(
            modifier = Modifier.widthIn(max = 420.dp).fillMaxWidth(),
            verticalArrangement = Arrangement.spacedBy(18.dp),
        ) {
            AviaryLogo()

            if (state.phase == EntryPhase.AUTHORIZING) {
                val code = state.authCode
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(16.dp))
                        .background(colors.surface1)
                        .border(1.dp, colors.border, RoundedCornerShape(16.dp))
                        .padding(22.dp),
                    verticalArrangement = Arrangement.spacedBy(14.dp),
                ) {
                    Text("Approve this device", style = typography.title, color = colors.text)
                    Text(
                        "A browser page should be open. Approve the request there, then come back — this screen will continue on its own.",
                        style = typography.secondary,
                        color = colors.textMuted,
                    )
                    if (code != null) {
                        Box(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(10.dp))
                                .background(colors.surface2)
                                .padding(vertical = 16.dp),
                            contentAlignment = Alignment.Center,
                        ) {
                            Text(
                                code.userCode,
                                style = typography.display.copy(fontFamily = typography.mono.fontFamily, letterSpacing = 1.5.sp),
                                color = colors.text,
                            )
                        }
                        Text(
                            if (state.authStatus == "pending") "waiting for approval…" else "sign-in did not complete",
                            style = typography.meta,
                            color = if (state.authStatus == "pending") colors.textThinking else colors.warn,
                        )
                    }
                    if (!state.authError.isNullOrBlank()) {
                        Text(state.authError!!, style = typography.secondary, color = colors.danger)
                    }
                    Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        AviaryButton("Open approval page", onClick = { state.reopenApprovalPage() }, kind = AviaryIconKind.EXTERNAL, modifier = Modifier.weight(1f))
                        AviaryButton("Cancel", onClick = { state.cancelDeviceSignIn() }, primary = false)
                    }
                    if (state.authError != null) {
                        AviaryButton("Start again", onClick = { state.cancelDeviceSignIn() }, primary = false, modifier = Modifier.fillMaxWidth())
                    }
                }
            } else {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(16.dp))
                        .background(colors.surface1)
                        .border(1.dp, colors.border, RoundedCornerShape(16.dp))
                        .padding(22.dp),
                    verticalArrangement = Arrangement.spacedBy(14.dp),
                ) {
                    Text("Connect to your bridge", style = typography.title, color = colors.text)
                    Text(
                        "Enter the address of your Aviary deployment. Sign-in happens in your browser: you approve this device there, and it receives its own revocable token.",
                        style = typography.secondary,
                        color = colors.textMuted,
                    )
                    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        Text("BRIDGE ADDRESS", style = typography.meta.copy(fontWeight = FontWeight.Medium), color = colors.textFaint)
                        Box(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(8.dp))
                                .background(colors.surface0)
                                .border(1.dp, colors.borderStrong, RoundedCornerShape(8.dp))
                                .padding(horizontal = 12.dp, vertical = 11.dp),
                        ) {
                            BasicTextField(
                                value = url,
                                onValueChange = { url = it },
                                singleLine = true,
                                textStyle = typography.body.copy(color = colors.text),
                                cursorBrush = SolidColor(colors.accent),
                                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri, imeAction = ImeAction.Go),
                                decorationBox = { inner ->
                                    if (url.isEmpty()) {
                                        Text("https://aviary.example.com", style = typography.body, color = colors.textFaint)
                                    }
                                    inner()
                                },
                            )
                        }
                    }
                    if (!state.connectError.isNullOrBlank()) {
                        Text(state.connectError!!, style = typography.secondary, color = colors.danger)
                    }
                    if (!state.authError.isNullOrBlank()) {
                        Text(state.authError!!, style = typography.secondary, color = colors.danger)
                    }
                    AviaryButton(
                        text = if (state.connectBusy) "connecting…" else "Continue",
                        onClick = { state.startDeviceSignIn(url) },
                        enabled = !state.connectBusy,
                        modifier = Modifier.fillMaxWidth(),
                    )
                    if (state.hasSavedSession) {
                        AviaryButton(
                            text = "Retry saved device",
                            onClick = { state.retryConnect() },
                            primary = false,
                            modifier = Modifier.fillMaxWidth(),
                        )
                    }
                }
            }

            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                AviaryIcon(AviaryIconKind.LOCK, size = 14.dp, tint = colors.textFaint)
                Text(
                    "The app stores its token in the platform's secure storage and sends it only to this bridge.",
                    style = typography.meta,
                    color = colors.textFaint,
                )
            }
        }
    }
}
