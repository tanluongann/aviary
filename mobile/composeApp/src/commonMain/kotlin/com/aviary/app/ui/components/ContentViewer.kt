package com.aviary.app.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.foundation.layout.widthIn
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.aviary.app.ui.AppState
import com.aviary.app.ui.ContentViewerState
import com.aviary.app.ui.theme.LocalAviaryColors
import com.aviary.app.ui.theme.LocalAviaryTypography

/** The in-app attachment viewer: images, audio, video, PDF, Markdown/text, HTML and binary files. */
@Composable
fun ContentViewerDialog(state: AppState, viewer: ContentViewerState) {
    val colors = LocalAviaryColors.current
    val typography = LocalAviaryTypography.current
    Dialog(
        onDismissRequest = { state.closeContentViewer() },
        properties = DialogProperties(usePlatformDefaultWidth = false),
    ) {
        Box(Modifier.fillMaxSize().padding(12.dp), contentAlignment = Alignment.Center) {
            Column(
                modifier = Modifier
                    .widthIn(max = 760.dp)
                    .fillMaxWidth()
                    .heightIn(max = 760.dp)
                    .clip(RoundedCornerShape(14.dp))
                    .background(colors.surface1)
                    .border(1.dp, colors.borderStrong, RoundedCornerShape(14.dp)),
            ) {
                if (state.contentTabs.isNotEmpty()) {
                    Row(
                        modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(start = 8.dp, end = 8.dp, top = 7.dp, bottom = 3.dp),
                        horizontalArrangement = Arrangement.spacedBy(4.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        for (tab in state.contentTabs) {
                            val active = tab.id == state.activeContentTabId
                            Row(
                                modifier = Modifier
                                    .clip(RoundedCornerShape(7.dp))
                                    .background(if (active) colors.fillSelected else colors.surface2)
                                    .clickable { state.selectContentTab(tab.id) }
                                    .padding(start = 8.dp, end = 1.dp, top = 2.dp, bottom = 2.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(2.dp),
                            ) {
                                Text(
                                    tab.title,
                                    style = typography.meta,
                                    color = if (active) colors.text else colors.textMuted,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                    modifier = Modifier.widthIn(max = 140.dp),
                                )
                                AviaryIconButton(
                                    AviaryIconKind.CLOSE,
                                    "close ${tab.title}",
                                    { state.closeContentTab(tab.id) },
                                    size = 22.dp,
                                    iconSize = 10.dp,
                                )
                            }
                        }
                    }
                    Box(Modifier.fillMaxWidth().height(1.dp).background(colors.border))
                }
                Row(
                    modifier = Modifier.fillMaxWidth().padding(start = 16.dp, end = 6.dp, top = 8.dp, bottom = 8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Text(
                        viewer.title,
                        style = typography.heading,
                        color = colors.text,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f),
                    )
                    if (viewer.bytes != null || viewer.html != null || viewer.text != null) {
                        AviaryIconButton(AviaryIconKind.SHARE, "share or save", { state.shareViewerContent() }, size = 36.dp, iconSize = 16.dp)
                    }
                    AviaryIconButton(AviaryIconKind.CLOSE, "close viewer", { state.closeContentViewer() }, size = 36.dp)
                }
                Box(Modifier.fillMaxWidth().height(1.dp).background(colors.border))
                when {
                    viewer.loading -> Box(
                        Modifier.fillMaxWidth().height(240.dp),
                        contentAlignment = Alignment.Center,
                    ) {
                        Text("loading attachment…", style = typography.secondary, color = colors.textFaint)
                    }
                    viewer.error != null -> Box(
                        Modifier.fillMaxWidth().padding(24.dp),
                        contentAlignment = Alignment.Center,
                    ) {
                        Text(viewer.error, style = typography.secondary, color = colors.danger)
                    }
                    else -> when (viewer.kind) {
                        "image" -> viewer.bytes?.let {
                            ImageViewer(it, Modifier.fillMaxWidth().heightIn(max = 620.dp).padding(8.dp))
                        }
                        "audio" -> viewer.bytes?.let {
                            Column(Modifier.fillMaxWidth().padding(20.dp)) {
                                AudioPlayerView(it, viewer.mime, Modifier.fillMaxWidth())
                            }
                        }
                        "video" -> viewer.bytes?.let {
                            VideoPlayerView(it, viewer.mime, Modifier.fillMaxWidth().heightIn(max = 620.dp))
                        }
                        "pdf" -> viewer.bytes?.let {
                            PdfViewer(it, Modifier.fillMaxWidth().height(620.dp))
                        }
                        "url" -> Column(
                            modifier = Modifier.fillMaxWidth().padding(24.dp),
                            horizontalAlignment = Alignment.CenterHorizontally,
                            verticalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            AviaryIcon(AviaryIconKind.EXTERNAL, size = 26.dp, tint = colors.textFaint)
                            Text("This tab opens an external page.", style = typography.secondary, color = colors.textMuted)
                            viewer.url?.let { Text(it, style = typography.monoSmall, color = colors.textFaint) }
                            AviaryButton("open in browser", { state.openCurrentTabExternally() }, kind = AviaryIconKind.EXTERNAL)
                        }
                        "html" -> {
                            val html = viewer.html ?: viewer.text.orEmpty()
                            HtmlArtifactView(
                                html = html,
                                dark = colors.dark,
                                accentHue = state.preferences.accentHue,
                                onInput = { data -> if (data.isNotBlank()) state.updateDraft(data) },
                                modifier = Modifier.fillMaxWidth().height(620.dp),
                            )
                        }
                        "markdown" -> {
                            val scroll = rememberScrollState()
                            Box(Modifier.fillMaxWidth().heightIn(max = 620.dp).verticalScroll(scroll).padding(16.dp)) {
                                MarkdownText(viewer.text.orEmpty(), color = colors.text)
                            }
                        }
                        "text" -> {
                            val scroll = rememberScrollState()
                            Box(Modifier.fillMaxWidth().heightIn(max = 620.dp).verticalScroll(scroll).padding(16.dp)) {
                                Text(viewer.text.orEmpty(), style = typography.monoSmall, color = colors.text)
                            }
                        }
                        else -> Column(
                            modifier = Modifier.fillMaxWidth().padding(24.dp),
                            horizontalAlignment = Alignment.CenterHorizontally,
                            verticalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            AviaryIcon(AviaryIconKind.FILE, size = 28.dp, tint = colors.textFaint)
                            Text("No in-app preview for this file type.", style = typography.secondary, color = colors.textMuted)
                            if (viewer.mime != null) Text(viewer.mime, style = typography.meta, color = colors.textFaint)
                            viewer.bytes?.let { bytes ->
                                AviaryButton("share or save", { state.shareViewerContent() }, kind = AviaryIconKind.SHARE, primary = false)
                                Text("${bytes.size / 1024} KiB", style = typography.meta, color = colors.textFaint)
                            }
                        }
                    }
                }
            }
        }
    }
}
