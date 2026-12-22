package com.aviary.app.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.aviary.app.ui.theme.LocalAviaryColors
import com.aviary.app.ui.theme.LocalAviaryTypography

// The iOS host will move to a WKWebView with the same narrow input bridge; for now show the markup
// read-only so the sheet is still usable without pretending to execute it.
@Composable
actual fun HtmlArtifactView(
    html: String,
    dark: Boolean,
    accentHue: Int?,
    onInput: (String) -> Unit,
    modifier: Modifier,
) {
    val scroll = rememberScrollState()
    Box(modifier.background(LocalAviaryColors.current.surface0).padding(12.dp)) {
        Text(
            html,
            style = LocalAviaryTypography.current.monoSmall,
            color = LocalAviaryColors.current.textMuted,
            modifier = Modifier.fillMaxSize().verticalScroll(scroll),
        )
    }
}
