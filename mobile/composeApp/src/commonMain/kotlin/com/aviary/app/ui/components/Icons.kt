// Authored stroke icons, one weight, currentColor — never unicode glyphs (DESIGN.md).

package com.aviary.app.ui.components

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.size
import androidx.compose.material3.LocalContentColor
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import kotlin.math.min

enum class AviaryIconKind {
    BACK, FORWARD, CLOSE, PLUS, SEND, STOP, SETTINGS, LOCK, KEY, DOWNLOAD, EXTERNAL,
    CHECK, ALERT, REFRESH, FILE, NOTE, MORE, WINDOW, TRASH, PALETTE, SUN, MOON, SEARCH,
    MIC, PAPERCLIP, PIN, PEOPLE, SIGN_OUT, DOT, CODE, LIST, EDIT, SIDEBAR, PLAY, PAUSE, SHARE,
    CLOCK,
}

@Composable
fun AviaryIcon(
    kind: AviaryIconKind,
    modifier: Modifier = Modifier,
    size: Dp = 18.dp,
    tint: Color = LocalContentColor.current,
) {
    Canvas(modifier.size(size)) {
        val u = min(this.size.width, this.size.height) / 16f
        fun p(x: Float, y: Float) = Offset(x * u, y * u)
        val width = 1.5f * u
        val soft = width * 0.9f
        fun line(x1: Float, y1: Float, x2: Float, y2: Float, w: Float = width) =
            drawLine(tint, p(x1, y1), p(x2, y2), strokeWidth = w, cap = StrokeCap.Round)

        fun path(block: Path.() -> Unit) {
            val shape = Path().apply(block)
            drawPath(shape, tint, style = Stroke(width = width, cap = StrokeCap.Round, join = StrokeJoin.Round))
        }

        when (kind) {
            AviaryIconKind.BACK -> path {
                moveTo(10f * u, 3f * u); lineTo(5f * u, 8f * u); lineTo(10f * u, 13f * u)
            }
            AviaryIconKind.FORWARD -> path {
                moveTo(6f * u, 3f * u); lineTo(11f * u, 8f * u); lineTo(6f * u, 13f * u)
            }
            AviaryIconKind.CLOSE -> {
                line(4f, 4f, 12f, 12f); line(12f, 4f, 4f, 12f)
            }
            AviaryIconKind.PLUS -> {
                line(8f, 3.2f, 8f, 12.8f); line(3.2f, 8f, 12.8f, 8f)
            }
            AviaryIconKind.SEND -> {
                line(8f, 13f, 8f, 3.5f); line(4f, 7.5f, 8f, 3.5f); line(12f, 7.5f, 8f, 3.5f)
            }
            AviaryIconKind.STOP -> drawRoundRect(
                color = tint,
                topLeft = p(4f, 4f),
                size = Size(8f * u, 8f * u),
                cornerRadius = androidx.compose.ui.geometry.CornerRadius(1.8f * u, 1.8f * u),
            )
            AviaryIconKind.SETTINGS -> {
                line(2.5f, 5.4f, 7.2f, 5.4f); line(10.2f, 5.4f, 13.5f, 5.4f)
                drawCircle(tint, radius = 1.5f * u, center = p(8.7f, 5.4f), style = Stroke(width = width))
                line(2.5f, 10.6f, 5f, 10.6f); line(8f, 10.6f, 13.5f, 10.6f)
                drawCircle(tint, radius = 1.5f * u, center = p(6.5f, 10.6f), style = Stroke(width = width))
            }
            AviaryIconKind.LOCK -> {
                drawRoundRect(tint, p(3.5f, 7f), Size(9f * u, 6.5f * u), androidx.compose.ui.geometry.CornerRadius(1.5f * u, 1.5f * u), style = Stroke(width))
                path {
                    moveTo(5.5f * u, 7f * u); lineTo(5.5f * u, 5.2f * u)
                    cubicTo(5.5f * u, 2.6f * u, 10.5f * u, 2.6f * u, 10.5f * u, 5.2f * u)
                    lineTo(10.5f * u, 7f * u)
                }
                line(8f, 9.7f, 8f, 11f, soft)
            }
            AviaryIconKind.KEY -> {
                drawCircle(tint, radius = 2.4f * u, center = p(5.5f, 8f), style = Stroke(width = width))
                line(7.9f, 8f, 13.6f, 8f); line(11.4f, 8f, 11.4f, 10.2f); line(13.2f, 8f, 13.2f, 9.8f)
            }
            AviaryIconKind.DOWNLOAD -> {
                line(8f, 2.8f, 8f, 10.2f); line(4.8f, 7.2f, 8f, 10.4f); line(11.2f, 7.2f, 8f, 10.4f)
                line(3.2f, 13.2f, 12.8f, 13.2f)
            }
            AviaryIconKind.EXTERNAL -> {
                line(6f, 3f, 13f, 3f); line(13f, 3f, 13f, 10f)
                line(13f, 3f, 3.5f, 12.5f)
            }
            AviaryIconKind.CHECK -> path {
                moveTo(3.2f * u, 8.4f * u); lineTo(6.4f * u, 11.4f * u); lineTo(12.8f * u, 4.6f * u)
            }
            AviaryIconKind.ALERT -> {
                path {
                    moveTo(8f * u, 2.6f * u); lineTo(14f * u, 13f * u); lineTo(2f * u, 13f * u); close()
                }
                line(8f, 6.4f, 8f, 9.4f, soft); line(8f, 11.4f, 8f, 11.9f, width * 1.15f)
            }
            AviaryIconKind.REFRESH -> path {
                moveTo(12.8f * u, 6.2f * u)
                cubicTo(11.7f * u, 3.4f * u, 7.8f * u, 2.4f * u, 5.1f * u, 4.3f * u)
                cubicTo(2.4f * u, 6.2f * u, 2.6f * u, 10.1f * u, 5.2f * u, 11.8f * u)
                cubicTo(7.5f * u, 13.3f * u, 10.8f * u, 12.7f * u, 12.5f * u, 10.6f * u)
            }
            AviaryIconKind.FILE -> {
                path {
                    moveTo(4f * u, 2.6f * u); lineTo(9.4f * u, 2.6f * u); lineTo(12.2f * u, 5.4f * u)
                    lineTo(12.2f * u, 13.4f * u); lineTo(4f * u, 13.4f * u); close()
                }
                path { moveTo(9.2f * u, 2.8f * u); lineTo(9.2f * u, 5.6f * u); lineTo(12f * u, 5.6f * u) }
            }
            AviaryIconKind.NOTE -> {
                line(4f, 4.2f, 12f, 4.2f); line(4f, 7.4f, 12f, 7.4f); line(4f, 10.6f, 9f, 10.6f)
            }
            AviaryIconKind.MORE -> {
                listOf(4f, 8f, 12f).forEach { x -> drawCircle(tint, radius = 1.1f * u, center = p(x, 8f)) }
            }
            AviaryIconKind.WINDOW -> {
                drawRoundRect(tint, p(2.6f, 3.2f), Size(10.8f * u, 9.6f * u), androidx.compose.ui.geometry.CornerRadius(1.6f * u, 1.6f * u), style = Stroke(width = width))
                line(2.8f, 6.2f, 13.2f, 6.2f, soft)
            }
            AviaryIconKind.TRASH -> {
                line(3.2f, 4.6f, 12.8f, 4.6f); line(6.2f, 4.4f, 6.4f, 2.9f); line(9.8f, 4.4f, 9.6f, 2.9f)
                line(6.5f, 4.6f, 6.4f, 13f); line(4.8f, 4.6f, 5.3f, 13.2f); line(11.2f, 4.6f, 10.7f, 13.2f)
                line(9.5f, 4.6f, 9.6f, 13f); line(5.3f, 13.2f, 10.7f, 13.2f)
            }
            AviaryIconKind.PALETTE -> {
                drawCircle(tint, radius = 5.4f * u, center = p(8f, 8f), style = Stroke(width = width))
                listOf(Offset(5.8f, 6.2f), Offset(8.3f, 4.8f), Offset(10.7f, 6.4f), Offset(10.6f, 9.2f)).forEach {
                    drawCircle(tint, radius = 0.75f * u, center = p(it.x, it.y))
                }
            }
            AviaryIconKind.SUN -> {
                drawCircle(tint, radius = 3f * u, center = p(8f, 8f), style = Stroke(width = width))
                listOf(
                    listOf(8f, 1.8f, 8f, 3.1f), listOf(8f, 12.9f, 8f, 14.2f), listOf(1.8f, 8f, 3.1f, 8f),
                    listOf(12.9f, 8f, 14.2f, 8f), listOf(3.6f, 3.6f, 4.5f, 4.5f), listOf(11.5f, 11.5f, 12.4f, 12.4f),
                    listOf(12.4f, 3.6f, 11.5f, 4.5f), listOf(4.5f, 11.5f, 3.6f, 12.4f),
                ).forEach { line(it[0], it[1], it[2], it[3], soft) }
            }
            AviaryIconKind.MOON -> path {
                moveTo(12.7f * u, 9.7f * u)
                cubicTo(9.4f * u, 11.5f * u, 5.1f * u, 9.4f * u, 5.6f * u, 5.1f * u)
                cubicTo(5.9f * u, 3.8f * u, 6.9f * u, 2.9f * u, 7.8f * u, 2.7f * u)
                cubicTo(4.2f * u, 3.4f * u, 2.8f * u, 8.7f * u, 5.6f * u, 11.8f * u)
                cubicTo(7.8f * u, 14.2f * u, 11.4f * u, 13.3f * u, 12.7f * u, 9.7f * u)
            }
            AviaryIconKind.SEARCH -> {
                drawCircle(tint, radius = 3.6f * u, center = p(7f, 7f), style = Stroke(width = width))
                line(9.8f, 9.8f, 13.4f, 13.4f)
            }
            AviaryIconKind.MIC -> {
                drawRoundRect(tint, p(6f, 2.5f), Size(4f * u, 7f * u), androidx.compose.ui.geometry.CornerRadius(2f * u, 2f * u), style = Stroke(width))
                path {
                    moveTo(3.6f * u, 7.5f * u)
                    cubicTo(3.6f * u, 11.4f * u, 12.4f * u, 11.4f * u, 12.4f * u, 7.5f * u)
                }
                line(8f, 11.8f, 8f, 13.6f, soft)
            }
            AviaryIconKind.PAPERCLIP -> path {
                moveTo(11.8f * u, 7.4f * u); lineTo(7.2f * u, 12f * u)
                cubicTo(5.6f * u, 13.6f * u, 3.4f * u, 11.4f * u, 5f * u, 9.8f * u)
                lineTo(9.6f * u, 5.2f * u)
                cubicTo(10.7f * u, 4.1f * u, 12.4f * u, 5.8f * u, 11.3f * u, 6.9f * u)
                lineTo(6.9f * u, 11.3f * u)
            }
            AviaryIconKind.PIN -> {
                path {
                    moveTo(9.6f * u, 2.7f * u); lineTo(13.3f * u, 6.4f * u); lineTo(11.1f * u, 8.1f * u)
                    lineTo(11.1f * u, 10.5f * u); lineTo(5.5f * u, 10.5f * u); lineTo(5.5f * u, 8.1f * u); close()
                }
                line(8.3f, 10.4f, 6.2f, 13.6f, soft)
            }
            AviaryIconKind.PEOPLE -> {
                drawCircle(tint, radius = 2.3f * u, center = p(6f, 5.8f), style = Stroke(width))
                drawCircle(tint, radius = 1.8f * u, center = p(11f, 6.6f), style = Stroke(width = soft))
                path {
                    moveTo(2.5f * u, 13.2f * u); cubicTo(2.5f * u, 9.2f * u, 9.5f * u, 9.2f * u, 9.5f * u, 13.2f * u)
                }
                path {
                    moveTo(9.6f * u, 10.2f * u); cubicTo(12.4f * u, 9.8f * u, 13.6f * u, 11.4f * u, 13.6f * u, 13f * u)
                }
            }
            AviaryIconKind.SIGN_OUT -> {
                path {
                    moveTo(8.6f * u, 3f * u); lineTo(3.2f * u, 3f * u); lineTo(3.2f * u, 13f * u)
                    lineTo(8.6f * u, 13f * u)
                }
                line(6.8f, 8f, 13.4f, 8f); line(10.8f, 5.4f, 13.4f, 8f); line(10.8f, 10.6f, 13.4f, 8f)
            }
            AviaryIconKind.DOT -> drawCircle(tint, radius = 3.2f * u, center = p(8f, 8f))
            AviaryIconKind.CODE -> {
                path {
                    moveTo(5.8f * u, 4.6f * u); lineTo(2.6f * u, 8f * u); lineTo(5.8f * u, 11.4f * u)
                }
                path {
                    moveTo(10.2f * u, 4.6f * u); lineTo(13.4f * u, 8f * u); lineTo(10.2f * u, 11.4f * u)
                }
                line(9f, 3.4f, 7f, 12.6f, soft)
            }
            AviaryIconKind.LIST -> {
                line(5.2f, 4.4f, 13f, 4.4f); line(5.2f, 8f, 13f, 8f); line(5.2f, 11.6f, 13f, 11.6f)
                listOf(3f, 8f, 11.6f).forEach { y -> drawCircle(tint, radius = 0.7f * u, center = p(3f, y)) }
            }
            AviaryIconKind.EDIT -> {
                path {
                    moveTo(3f * u, 13f * u); lineTo(3.4f * u, 10.1f * u); lineTo(10.6f * u, 2.9f * u)
                    lineTo(13.1f * u, 5.4f * u); lineTo(5.9f * u, 12.6f * u); close()
                }
                line(9.2f, 4.3f, 11.7f, 6.8f, soft)
            }
            AviaryIconKind.SIDEBAR -> {
                drawRoundRect(tint, p(2.4f, 3f), Size(11.2f * u, 10f * u), androidx.compose.ui.geometry.CornerRadius(1.6f * u, 1.6f * u), style = Stroke(width = width))
                line(6.3f, 3.2f, 6.3f, 12.8f, soft)
            }
            AviaryIconKind.PLAY -> drawPath(
                Path().apply { moveTo(5f * u, 3.2f * u); lineTo(12.8f * u, 8f * u); lineTo(5f * u, 12.8f * u); close() },
                tint,
            )
            AviaryIconKind.PAUSE -> {
                drawRoundRect(tint, p(4.4f, 3.4f), Size(2.6f * u, 9.2f * u), androidx.compose.ui.geometry.CornerRadius(1f * u, 1f * u))
                drawRoundRect(tint, p(9f, 3.4f), Size(2.6f * u, 9.2f * u), androidx.compose.ui.geometry.CornerRadius(1f * u, 1f * u))
            }
            AviaryIconKind.SHARE -> {
                drawCircle(tint, radius = 1.7f * u, center = p(11.6f, 3.5f), style = Stroke(width = width))
                drawCircle(tint, radius = 1.7f * u, center = p(4.4f, 8f), style = Stroke(width = width))
                drawCircle(tint, radius = 1.7f * u, center = p(11.6f, 12.5f), style = Stroke(width = width))
                line(5.8f, 7.2f, 10.2f, 4.3f, soft)
                line(5.8f, 8.8f, 10.2f, 11.7f, soft)
            }
            AviaryIconKind.CLOCK -> {
                drawCircle(tint, radius = 5.2f * u, center = p(8f, 8f), style = Stroke(width = width))
                line(8f, 4.8f, 8f, 8f, soft)
                line(8f, 8f, 10.4f, 9.6f, soft)
            }
        }
    }
}
