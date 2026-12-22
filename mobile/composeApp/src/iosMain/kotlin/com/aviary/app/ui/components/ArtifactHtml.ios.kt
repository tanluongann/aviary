package com.aviary.app.ui.components

import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier

@Composable
actual fun HtmlArtifactView(
    html: String,
    dark: Boolean,
    accentHue: Int?,
    onInput: (String) -> Unit,
    modifier: Modifier,
) {
    IosHostView(
        kind = "html",
        bytes = ByteArray(0),
        mime = "text/html",
        html = artifactHtmlDocument(html, dark, accentHue),
        onInput = onInput,
        modifier = modifier,
    )
}
