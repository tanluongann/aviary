// Render the safe Markdown subset with Compose text. Links open through Compose's LinkAnnotation; code
// stays in Geist Mono on a raised surface; tables scroll horizontally rather than crushing cells.

package com.aviary.app.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.withLink
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import com.aviary.app.domain.Block
import com.aviary.app.domain.Inline
import com.aviary.app.domain.parseMarkdown
import com.aviary.app.ui.theme.LocalAviaryColors
import com.aviary.app.ui.theme.LocalAviaryTypography

@Composable
fun MarkdownText(
    source: String,
    modifier: Modifier = Modifier,
    color: Color? = null,
    baseStyle: TextStyle? = null,
) {
    val blocks = remember(source) {
        runCatching { parseMarkdown(source) }.getOrDefault(listOf(Block.Paragraph(listOf(Inline.Text(source)))))
    }
    val colors = LocalAviaryColors.current
    val typography = LocalAviaryTypography.current
    val textColor = color ?: colors.text
    val bodyStyle = (baseStyle ?: typography.body).copy(color = textColor)
    val mono = typography.mono.fontFamily

    Column(modifier = modifier, verticalArrangement = Arrangement.spacedBy(8.dp)) {
        for (block in blocks) {
            when (block) {
                is Block.Paragraph -> Text(
                    inlineText(block.children, mono, colors.surface2),
                    style = bodyStyle,
                )
                is Block.Heading -> {
                    val style = when (block.level) {
                        1 -> typography.title
                        2 -> typography.heading
                        else -> typography.label.copy(fontWeight = FontWeight.SemiBold)
                    }.copy(color = textColor)
                    Text(inlineText(block.children, mono, colors.surface2), style = style)
                }
                is Block.ListBlock -> {
                    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        block.items.forEachIndexed { index, item ->
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                Text(
                                    text = if (block.ordered) "${(block.start ?: 1) + index}." else "•",
                                    style = bodyStyle,
                                    color = colors.textMuted,
                                    modifier = Modifier.widthIn(min = 16.dp),
                                )
                                Text(
                                    inlineText(item, mono, colors.surface2),
                                    style = bodyStyle,
                                    modifier = Modifier.weight(1f),
                                )
                            }
                        }
                    }
                }
                is Block.Quote -> {
                    Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        Box(Modifier.width(2.dp).height(20.dp).background(colors.borderStrong))
                        Column(verticalArrangement = Arrangement.spacedBy(6.dp), modifier = Modifier.weight(1f)) {
                            for (inner in block.blocks) {
                                when (inner) {
                                    is Block.Paragraph -> Text(
                                        inlineText(inner.children, mono, colors.surface2),
                                        style = bodyStyle.copy(color = colors.textMuted),
                                    )
                                    is Block.CodeBlock -> Text(inner.text, style = typography.mono.copy(color = colors.textMuted))
                                    else -> Text(plainText(inner), style = typography.secondary, color = colors.textMuted)
                                }
                            }
                        }
                    }
                }
                is Block.CodeBlock -> {
                    val scroll = rememberScrollState()
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(8.dp))
                            .background(colors.surface2)
                            .horizontalScroll(scroll)
                            .padding(10.dp),
                    ) {
                        Text(block.text, style = typography.mono.copy(color = textColor))
                    }
                }
                Block.Rule -> Box(
                    Modifier.fillMaxWidth().padding(vertical = 2.dp).height(1.dp).background(colors.border),
                )
                is Block.Table -> {
                    val scroll = rememberScrollState()
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(8.dp))
                            .horizontalScroll(scroll)
                            .padding(1.dp),
                    ) {
                        TableRow(block.header.map { inlineText(it, mono, colors.surface2) }, header = true)
                        block.rows.forEach { row ->
                            TableRow(row.map { inlineText(it, mono, colors.surface2) }, header = false)
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun TableRow(cells: List<AnnotatedString>, header: Boolean) {
    val colors = LocalAviaryColors.current
    val typography = LocalAviaryTypography.current
    Row(
        modifier = Modifier
            .background(if (header) colors.surface2 else colors.surface1)
            .padding(horizontal = 10.dp, vertical = 7.dp),
        horizontalArrangement = Arrangement.spacedBy(18.dp),
    ) {
        cells.forEach { cell ->
            Text(
                text = cell,
                style = if (header) typography.label.copy(fontWeight = FontWeight.SemiBold, color = colors.text) else typography.secondary,
                maxLines = 6,
            )
        }
    }
}

private fun AnnotatedString.Builder.appendInline(
    nodes: List<Inline>,
    mono: FontFamily?,
    codeBackground: Color,
) {
    for (node in nodes) {
        when (node) {
            is Inline.Text -> append(node.text)
            is Inline.Code -> withStyle(SpanStyle(fontFamily = mono, background = codeBackground)) { append(node.text) }
            is Inline.Strong -> withStyle(SpanStyle(fontWeight = FontWeight.SemiBold)) {
                appendInline(node.children, mono, codeBackground)
            }
            is Inline.Emph -> withStyle(SpanStyle(fontStyle = FontStyle.Italic)) {
                appendInline(node.children, mono, codeBackground)
            }
            is Inline.Del -> withStyle(SpanStyle(textDecoration = TextDecoration.LineThrough)) {
                appendInline(node.children, mono, codeBackground)
            }
            is Inline.Link -> withLink(LinkAnnotation.Url(node.href)) {
                withStyle(SpanStyle(textDecoration = TextDecoration.Underline)) {
                    appendInline(node.children, mono, codeBackground)
                }
            }
        }
    }
}

private fun inlineText(nodes: List<Inline>, mono: FontFamily?, codeBackground: Color): AnnotatedString =
    buildAnnotatedString { appendInline(nodes, mono, codeBackground) }

private fun plainText(block: Block): String = when (block) {
    is Block.Paragraph -> block.children.joinToString("") { inlinePlain(it) }
    is Block.Heading -> block.children.joinToString("") { inlinePlain(it) }
    is Block.CodeBlock -> block.text
    else -> ""
}

private fun inlinePlain(node: Inline): String = when (node) {
    is Inline.Text -> node.text
    is Inline.Code -> node.text
    is Inline.Strong -> node.children.joinToString("") { inlinePlain(it) }
    is Inline.Emph -> node.children.joinToString("") { inlinePlain(it) }
    is Inline.Del -> node.children.joinToString("") { inlinePlain(it) }
    is Inline.Link -> node.children.joinToString("") { inlinePlain(it) }
}
