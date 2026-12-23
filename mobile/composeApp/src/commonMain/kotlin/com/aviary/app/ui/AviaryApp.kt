package com.aviary.app.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.layout.height
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.aviary.app.data.PlatformServices
import com.aviary.app.ui.screens.AviaryLogo
import com.aviary.app.ui.screens.ConnectScreen
import com.aviary.app.ui.screens.MainScreen
import com.aviary.app.ui.theme.AviaryTheme
import com.aviary.app.ui.theme.LocalAviaryColors
import com.aviary.app.ui.theme.LocalAviaryTypography
import com.aviary.app.ui.theme.PlatformSystemBars

@Composable
fun AviaryApp(services: PlatformServices) {
    val state = remember { AppState(services) }
    val prefs = state.preferences
    AviaryTheme(scheme = prefs.scheme, accentHue = prefs.accentHue, typeScale = prefs.typeScale) {
        PlatformSystemBars(LocalAviaryColors.current.dark)
        Surface(modifier = Modifier.fillMaxSize(), color = LocalAviaryColors.current.surface0) {
            Box(modifier = Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.safeDrawing)) {
                when (state.phase) {
                    EntryPhase.LOADING -> LoadingScreen()
                    EntryPhase.CONNECT, EntryPhase.AUTHORIZING -> ConnectScreen(state)
                    EntryPhase.MAIN -> MainScreen(state)
                }
            }
        }
    }
    DisposableEffect(Unit) {
        onDispose { state.close() }
    }
}

@Composable
private fun LoadingScreen() {
    val colors = LocalAviaryColors.current
    val typography = LocalAviaryTypography.current
    Box(
        modifier = Modifier.fillMaxSize().background(colors.surface0),
        contentAlignment = Alignment.Center,
    ) {
        Column(horizontalAlignment = Alignment.CenterHorizontally) {
            AviaryLogo()
            Spacer(Modifier.height(12.dp))
            Text("opening…", style = typography.secondary, color = colors.textMuted)
        }
    }
}
