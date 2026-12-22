package com.aviary.app.ui.components

import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier

@Composable
actual fun ImageViewer(bytes: ByteArray, modifier: Modifier) {
    IosHostView("image", bytes, null, "", {}, modifier)
}

@Composable
actual fun AudioPlayerView(bytes: ByteArray, mime: String?, modifier: Modifier) {
    IosHostView("audio", bytes, mime, "", {}, modifier)
}

@Composable
actual fun VideoPlayerView(bytes: ByteArray, mime: String?, modifier: Modifier) {
    IosHostView("video", bytes, mime, "", {}, modifier)
}

@Composable
actual fun PdfViewer(bytes: ByteArray, modifier: Modifier) {
    IosHostView("pdf", bytes, "application/pdf", "", {}, modifier)
}
