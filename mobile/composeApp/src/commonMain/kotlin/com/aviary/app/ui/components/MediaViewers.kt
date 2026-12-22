package com.aviary.app.ui.components

import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier

@Composable
expect fun ImageViewer(bytes: ByteArray, modifier: Modifier = Modifier)

@Composable
expect fun AudioPlayerView(bytes: ByteArray, mime: String?, modifier: Modifier = Modifier)

@Composable
expect fun VideoPlayerView(bytes: ByteArray, mime: String?, modifier: Modifier = Modifier)

@Composable
expect fun PdfViewer(bytes: ByteArray, modifier: Modifier = Modifier)
