package com.aviary.app.ui.components

import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier

/**
 * Render an HTML artifact in the platform's sandboxed web view. The artifact gets a narrow input bridge
 * (`aviaryInput.postMessage` / `window.postMessage({type:"aviary-input"})`), never file or cookie access.
 */
@Composable
expect fun HtmlArtifactView(
    html: String,
    dark: Boolean,
    accentHue: Int?,
    onInput: (String) -> Unit,
    modifier: Modifier = Modifier,
)
