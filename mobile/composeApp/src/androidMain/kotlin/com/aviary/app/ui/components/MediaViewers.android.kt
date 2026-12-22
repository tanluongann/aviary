package com.aviary.app.ui.components

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Color as AndroidColor
import android.graphics.pdf.PdfRenderer
import android.media.MediaPlayer
import android.os.ParcelFileDescriptor
import android.view.ViewGroup
import android.widget.MediaController
import android.widget.VideoView
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import com.aviary.app.ui.theme.LocalAviaryColors
import com.aviary.app.ui.theme.LocalAviaryTypography
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import java.io.File

private fun tempMediaFile(context: android.content.Context, prefix: String, bytes: ByteArray): File {
    val dir = File(context.cacheDir, "media").apply { mkdirs() }
    return File.createTempFile(prefix, null, dir).apply { writeBytes(bytes) }
}

@Composable
actual fun ImageViewer(bytes: ByteArray, modifier: Modifier) {
    val colors = LocalAviaryColors.current
    val bitmap = remember(bytes) { runCatching { BitmapFactory.decodeByteArray(bytes, 0, bytes.size) }.getOrNull() }
    if (bitmap != null) {
        Image(
            bitmap = bitmap.asImageBitmap(),
            contentDescription = "image attachment",
            modifier = modifier,
            contentScale = ContentScale.Fit,
        )
    } else {
        Box(modifier, contentAlignment = Alignment.Center) {
            Text("could not decode this image", color = colors.danger, style = LocalAviaryTypography.current.secondary)
        }
    }
}

@Composable
actual fun AudioPlayerView(bytes: ByteArray, mime: String?, modifier: Modifier) {
    val context = LocalContext.current
    val colors = LocalAviaryColors.current
    val typography = LocalAviaryTypography.current
    val file = remember(bytes) { tempMediaFile(context, "audio", bytes) }
    val player = remember(file) { runCatching { MediaPlayer().apply { setDataSource(file.absolutePath); prepare() } }.getOrNull() }
    var playing by remember { mutableStateOf(false) }
    var position by remember { mutableStateOf(0) }

    LaunchedEffect(player) {
        player?.setOnCompletionListener {
            playing = false
            position = it.duration.coerceAtLeast(0)
        }
    }
    LaunchedEffect(playing, player) {
        while (playing && player != null) {
            position = runCatching { player.currentPosition }.getOrDefault(0)
            delay(250)
        }
    }
    DisposableEffect(player) {
        onDispose {
            runCatching { player?.release() }
            file.delete()
        }
    }
    if (player == null) {
        Box(modifier, contentAlignment = Alignment.Center) {
            Text("could not play this audio", color = colors.danger, style = typography.secondary)
        }
        return
    }
    val duration = remember(player) { runCatching { player.duration }.getOrDefault(0).coerceAtLeast(0) }
    Row(
        modifier = modifier,
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        AviaryIconButton(
            if (playing) AviaryIconKind.PAUSE else AviaryIconKind.PLAY,
            if (playing) "pause" else "play",
            {
                if (playing) {
                    runCatching { player.pause() }
                    playing = false
                } else {
                    if (duration > 0 && player.currentPosition >= duration - 300) player.seekTo(0)
                    runCatching { player.start() }
                    playing = true
                }
            },
            size = 46.dp,
            iconSize = 18.dp,
            tint = colors.accent,
            background = colors.surface2,
        )
        Column(Modifier.weight(1f)) {
            Text(
                "${position / 1000}s / ${duration / 1000}s",
                style = typography.secondary,
                color = colors.textMuted,
            )
            mime?.takeIf { it.isNotBlank() }?.let { Text(it, style = typography.meta, color = colors.textFaint) }
        }
    }
}

@Composable
actual fun VideoPlayerView(bytes: ByteArray, mime: String?, modifier: Modifier) {
    val context = LocalContext.current
    val colors = LocalAviaryColors.current
    val file = remember(bytes) { tempMediaFile(context, "video", bytes) }
    DisposableEffect(file) {
        onDispose { file.delete() }
    }
    AndroidView(
        modifier = modifier,
        factory = { ctx ->
            VideoView(ctx).apply {
                layoutParams = ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
                setBackgroundColor(AndroidColor.BLACK)
                val controller = MediaController(ctx)
                setMediaController(controller)
                controller.setAnchorView(this)
                setVideoPath(file.absolutePath)
                setOnPreparedListener { media ->
                    media.isLooping = false
                    start()
                }
                setOnErrorListener { _, _, _ ->
                    true
                }
            }
        },
        update = { view ->
            if (colors.dark) view.setBackgroundColor(AndroidColor.BLACK)
        },
    )
}

@Composable
actual fun PdfViewer(bytes: ByteArray, modifier: Modifier) {
    val context = LocalContext.current
    val colors = LocalAviaryColors.current
    val typography = LocalAviaryTypography.current
    val pages by produceState<List<androidx.compose.ui.graphics.ImageBitmap>?>(initialValue = null, bytes) {
        value = withContext(Dispatchers.IO) {
            val file = tempMediaFile(context, "pdf", bytes)
            try {
                val descriptor = ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY)
                val renderer = PdfRenderer(descriptor)
                try {
                    (0 until renderer.pageCount).map { index ->
                        val page = renderer.openPage(index)
                        try {
                            val width = 1200
                            val height = ((width.toFloat() * page.height.toFloat() / page.width.toFloat()).toInt()).coerceAtLeast(1)
                            val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
                            bitmap.eraseColor(AndroidColor.WHITE)
                            page.render(bitmap, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
                            bitmap.asImageBitmap()
                        } finally {
                            page.close()
                        }
                    }
                } finally {
                    renderer.close()
                    descriptor.close()
                }
            } finally {
                file.delete()
            }
        }
    }
    val rendered = pages
    if (rendered == null) {
        Box(modifier, contentAlignment = Alignment.Center) {
            Text("rendering PDF…", color = colors.textFaint, style = typography.secondary)
        }
    } else if (rendered.isEmpty()) {
        Box(modifier, contentAlignment = Alignment.Center) {
            Text("this PDF has no pages", color = colors.textFaint, style = typography.secondary)
        }
    } else {
        Column(
            modifier = modifier.verticalScroll(rememberScrollState()).padding(8.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            rendered.forEachIndexed { index, page ->
                Image(
                    bitmap = page,
                    contentDescription = "PDF page ${index + 1}",
                    modifier = Modifier.fillMaxWidth(),
                    contentScale = ContentScale.FillWidth,
                )
            }
        }
    }
}
