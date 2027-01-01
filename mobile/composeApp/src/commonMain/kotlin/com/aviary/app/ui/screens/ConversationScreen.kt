package com.aviary.app.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.aviary.app.domain.nowMillis
import com.aviary.app.domain.TURN_TAIL_GRACE_MS
import com.aviary.app.domain.agentOverview
import com.aviary.app.domain.composerState
import com.aviary.app.domain.displayTitle
import com.aviary.app.domain.hasActiveProgress
import com.aviary.app.domain.orderTranscript
import com.aviary.app.domain.progressView
import com.aviary.app.domain.runtimeBlockReason
import com.aviary.app.domain.sessionStatusOf
import com.aviary.app.domain.toolLine
import com.aviary.app.model.Approval
import com.aviary.app.model.Artifact
import com.aviary.app.model.Attachment
import com.aviary.app.model.Session
import com.aviary.app.model.SessionItem
import com.aviary.app.model.TaskProgress
import com.aviary.app.ui.AppState
import com.aviary.app.ui.components.AgentAvatar
import com.aviary.app.ui.components.AviaryButton
import com.aviary.app.ui.components.AviaryIcon
import com.aviary.app.ui.components.AviaryIconButton
import com.aviary.app.ui.components.AviaryIconKind
import com.aviary.app.ui.components.AudioPlayerView
import com.aviary.app.ui.components.ContentViewerDialog
import com.aviary.app.ui.components.ImageViewer
import com.aviary.app.ui.components.ConfirmDialog
import com.aviary.app.ui.components.HuePickerDialog
import com.aviary.app.ui.components.Avatar
import com.aviary.app.ui.components.EmptyState
import com.aviary.app.ui.components.HtmlArtifactView
import com.aviary.app.ui.components.MarkdownText
import com.aviary.app.ui.components.RenameDialog
import com.aviary.app.ui.components.SessionSchedules
import com.aviary.app.ui.components.StatusText
import com.aviary.app.ui.components.TagEditorDialog
import com.aviary.app.ui.components.Tag
import com.aviary.app.ui.components.chatThemeOf
import com.aviary.app.ui.components.shortTime
import com.aviary.app.ui.components.toneColor
import com.aviary.app.ui.theme.LocalAviaryColors
import com.aviary.app.ui.theme.LocalAviaryTypography
import com.aviary.app.ui.theme.chatText

private data class ChatEntry(val call: SessionItem, val result: SessionItem?)

private fun buildEntries(items: List<SessionItem>): List<ChatEntry> {
    val ordered = orderTranscript(items)
    val consumed = mutableSetOf<Int>()
    val out = mutableListOf<ChatEntry>()
    for (index in ordered.indices) {
        if (index in consumed) continue
        val item = ordered[index]
        if (item.tool == null) {
            out += ChatEntry(item, null)
            continue
        }
        if (item.tool.state == "start") {
            val endIndex = (index + 1 until ordered.size).firstOrNull { other ->
                other !in consumed && ordered[other].tool?.state == "end"
            }
            if (endIndex != null) {
                consumed += endIndex
                out += ChatEntry(item, ordered[endIndex])
            } else {
                out += ChatEntry(item, null)
            }
        } else {
            out += ChatEntry(item, null)
        }
    }
    return out
}

@Composable
fun ConversationScreen(state: AppState, wide: Boolean, onBack: (() -> Unit)?) {
    val colors = LocalAviaryColors.current
    val typography = LocalAviaryTypography.current
    val session = state.activeSession ?: return
    val agent = state.activeAgent
    val activeKey = state.activeScopeKey ?: ""
    val isNote = state.activeIsNote
    val now = remember(session.items, session.status, session.updatedAt) { nowMillis() }
    val status = sessionStatusOf(session, now)
    val entries = remember(session.items) { buildEntries(session.items) }
    val schedules = if (isNote) emptyList() else (agent?.runtimes ?: emptyList()).flatMap { runtime ->
        runtime.schedules.orEmpty().filter { it.sessionId == session.id }
    }
    val listState = rememberLazyListState()
    var menuOpen by remember { mutableStateOf(false) }
    var renameOpen by remember { mutableStateOf(false) }
    var tagsOpen by remember { mutableStateOf(false) }
    var deleteOpen by remember { mutableStateOf(false) }
    var colorOpen by remember { mutableStateOf(false) }
    val hue = state.preferences.chatHues?.get(activeKey)
        ?: session.theme?.hue
        ?: if (!isNote) agent?.theme?.hue else null
    val runtime = agent?.runtimes?.firstOrNull { it.id == state.selectedRuntimeId }
    val composer = composerState(session)
    val blocked = if (isNote) null else runtimeBlockReason(runtime) ?: composer.reason ?: if (session.closed == true) "this chat is closed — reopen it to write" else null
    val draft = state.currentDraft(activeKey)
    val pending = state.pendingFilesFor(activeKey)
    androidx.compose.runtime.LaunchedEffect(activeKey) { state.ensureContentScope() }
    val canAttach = if (isNote) true else runtime?.capabilities?.files == true

    val lastContentKey = entries.lastOrNull()?.call?.id ?: session.approvals.lastOrNull()?.id ?: session.progress?.lastOrNull()?.id
    LaunchedEffect(activeKey, lastContentKey) {
        kotlinx.coroutines.delay(50)
        if (listState.layoutInfo.totalItemsCount > 0) {
            runCatching { listState.animateScrollToItem(listState.layoutInfo.totalItemsCount - 1) }
        }
    }

    Column(Modifier.fillMaxSize().background(colors.surface0)) {
        // Header: one line of type and one of meta, matching the web chat header.
        Row(
            modifier = Modifier.fillMaxWidth().height(58.dp).background(colors.surface1).padding(horizontal = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            if (onBack != null) {
                AviaryIconButton(AviaryIconKind.BACK, "back to chats", onBack, size = 40.dp)
            }
            if (isNote) {
                val user = state.me?.user
                Avatar(user?.name ?: "You", user?.id ?: "you", size = 30.dp)
            } else if (agent != null) {
                AgentAvatar(agent, size = 30.dp)
            }
            Column(Modifier.weight(1f).padding(start = if (onBack == null) 8.dp else 0.dp)) {
                Text(
                    text = if (isNote) state.noteSummaryTitle(session) else displayTitle(session.title),
                    style = typography.body.copy(fontWeight = FontWeight.SemiBold),
                    color = colors.text,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text(
                        if (isNote) "note to self" else (agent?.name ?: "Aviary"),
                        style = typography.meta,
                        color = colors.textFaint,
                        maxLines = 1,
                    )
                    if (!isNote && status.label.isNotBlank()) {
                        Text("·", style = typography.meta, color = colors.textFaint)
                        StatusText(status.label, status.tone)
                    }
                    if (!isNote) {
                        state.currentModelLabel(session)?.let { model ->
                            Text("· $model", style = typography.meta, color = colors.textFaint, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        }
                    }
                    if (isNote) {
                        session.tags.orEmpty().take(3).forEach { tag ->
                            Text("· #$tag", style = typography.meta, color = colors.textFaint, maxLines = 1)
                        }
                    }
                }
            }
            val working = !isNote && (status.label == "thinking" || hasActiveProgress(session.progress))
            if (working && runtime?.capabilities?.interrupt == true) {
                AviaryIconButton(
                    AviaryIconKind.STOP,
                    "stop the running turn",
                    { state.interruptCurrent() },
                    size = 38.dp,
                    iconSize = 16.dp,
                    tint = colors.danger,
                )
            }
            if (session.artifacts.isNotEmpty() || state.contentTabs.isNotEmpty()) {
                AviaryIconButton(AviaryIconKind.FILE, "files and artifacts", { state.openContentPanel() }, size = 38.dp, iconSize = 17.dp)
            }
            Box {
                AviaryIconButton(AviaryIconKind.MORE, "conversation actions", { menuOpen = true }, size = 38.dp, iconSize = 18.dp)
                DropdownMenu(expanded = menuOpen, onDismissRequest = { menuOpen = false }) {
                    DropdownMenuItem(
                        text = { Text("refresh", style = typography.body, color = colors.text) },
                        onClick = {
                            menuOpen = false
                            state.refreshSelected()
                        },
                    )
                    DropdownMenuItem(
                        text = { Text(if (isNote) "rename note" else "rename chat", style = typography.body, color = colors.text) },
                        onClick = {
                            menuOpen = false
                            renameOpen = true
                        },
                    )
                    if (isNote) {
                        DropdownMenuItem(
                            text = { Text("edit tags", style = typography.body, color = colors.text) },
                            onClick = {
                                menuOpen = false
                                tagsOpen = true
                            },
                        )
                    }
                    DropdownMenuItem(
                        text = { Text(if (isNote) "note colour" else "chat colour", style = typography.body, color = colors.text) },
                        onClick = {
                            menuOpen = false
                            colorOpen = true
                        },
                    )
                    DropdownMenuItem(
                        text = {
                            Text(
                                if (state.isPinned(activeKey)) {
                                    if (isNote) "unpin note" else "unpin chat"
                                } else {
                                    if (isNote) "pin note" else "pin chat"
                                },
                                style = typography.body,
                                color = colors.text,
                            )
                        },
                        onClick = {
                            menuOpen = false
                            state.togglePinCurrent()
                        },
                    )
                    DropdownMenuItem(
                        text = {
                            Text(
                                if (session.closed == true) {
                                    if (isNote) "reopen note" else "reopen chat"
                                } else {
                                    if (isNote) "close note" else "close chat"
                                },
                                style = typography.body,
                                color = colors.text,
                            )
                        },
                        onClick = {
                            menuOpen = false
                            state.closeCurrentSession(session.closed != true)
                        },
                    )
                    if (session.artifacts.isNotEmpty() || state.contentTabs.isNotEmpty()) {
                        DropdownMenuItem(
                            text = { Text("files and artifacts", style = typography.body, color = colors.text) },
                            onClick = {
                                menuOpen = false
                                state.openContentPanel()
                            },
                        )
                    }
                    if (isNote) {
                        DropdownMenuItem(
                            text = { Text("delete note", style = typography.body, color = colors.danger) },
                            onClick = {
                                menuOpen = false
                                deleteOpen = true
                            },
                        )
                        DropdownMenuItem(
                            text = { Text("back to chats", style = typography.body, color = colors.text) },
                            onClick = {
                                menuOpen = false
                                state.showTree()
                            },
                        )
                    }
                }
            }
        }
        Box(Modifier.fillMaxWidth().height(1.dp).background(colors.border))

        LazyColumn(
            state = listState,
            modifier = Modifier.weight(1f).fillMaxWidth(),
            contentPadding = PaddingValues(horizontal = 14.dp, vertical = 14.dp),
            verticalArrangement = Arrangement.spacedBy(9.dp),
        ) {
            if (schedules.isNotEmpty()) {
                item(key = "session-schedules") {
                    SessionSchedules(schedules, now)
                }
            }
            if (session.hasMore == true && !isNote) {
                item(key = "earlier") {
                    Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
                        AviaryButton("Load earlier messages", { state.loadEarlier() }, primary = false)
                    }
                }
            }
            if (!isNote && session.lastError != null && !state.isErrorAcknowledged(session)) {
                item(key = "error") { ErrorCard(state, session) }
            }
            if (entries.isEmpty() && session.approvals.isEmpty() && session.progress.isNullOrEmpty()) {
                item(key = "empty") {
                    EmptyState(
                        if (isNote) "A private note to self" else "Start the conversation",
                        if (isNote) "Write something below — only you can see this." else "Say hello to ${agent?.name ?: "the agent"} below.",
                    )
                }
            }
            items(entries, key = { it.call.id }) { entry ->
                if (entry.call.tool != null) {
                    ToolRow(entry.call, entry.result)
                } else {
                    MessageRow(state, entry.call, hue, isNote)
                }
            }
            val activeProgress = session.progress.orEmpty().filter { it.state != "done" }
            if (activeProgress.isNotEmpty()) {
                item(key = "progress-head") {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        AviaryIcon(AviaryIconKind.DOT, size = 10.dp, tint = colors.textWorking)
                        Text("work in progress", style = typography.meta, color = colors.textFaint)
                    }
                }
                items(activeProgress, key = { "progress-${it.id}" }) { task ->
                    ProgressCard(task, now)
                }
            }
            items(session.approvals, key = { "approval-${it.id}" }) { approval ->
                ApprovalCard(state, approval)
            }
            if (!isNote && status.label in setOf("focusing", "thinking", "working") && activeProgress.isEmpty() && session.approvals.isEmpty()) {
                item(key = "thinking") {
                    Row(
                        modifier = Modifier.padding(horizontal = 4.dp, vertical = 2.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Box(Modifier.size(6.dp).clip(CircleShape).background(toneColor(colors, status.tone)))
                        Text(status.label, style = typography.meta, color = toneColor(colors, status.tone))
                    }
                }
            }
        }

        // Composer: one line plus air at rest, growing up to a few lines, with stop while a turn runs.
        Box(Modifier.fillMaxWidth().height(1.dp).background(colors.border))
        if (blocked != null) {
            Row(
                modifier = Modifier.fillMaxWidth().background(colors.surface1).padding(horizontal = 16.dp, vertical = 13.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                AviaryIcon(AviaryIconKind.LOCK, size = 14.dp, tint = colors.textFaint)
                Text(blocked, style = typography.secondary, color = colors.textFaint, modifier = Modifier.weight(1f))
            }
        } else {
            Column(Modifier.fillMaxWidth().background(colors.surface1).padding(horizontal = 10.dp, vertical = 8.dp)) {
                if (state.voiceActive) {
                    Row(
                        modifier = Modifier.fillMaxWidth().padding(bottom = 6.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(7.dp),
                    ) {
                        Box(Modifier.size(7.dp).clip(CircleShape).background(colors.danger))
                        Text(
                            when (state.voiceKind) {
                                "voice" -> "recording voice note — tap stop to send"
                                "both" -> "recording and listening — tap stop to send"
                                else -> "listening — tap stop when done"
                            },
                            style = typography.meta,
                            color = colors.textMuted,
                        )
                        if (state.voicePartial.isNotBlank() && state.voiceKind != "voice") {
                            Text(
                                "· ${state.voicePartial}",
                                style = typography.meta,
                                color = colors.textFaint,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                modifier = Modifier.weight(1f),
                            )
                        }
                    }
                }
                if (pending.isNotEmpty()) {
                    Row(
                        modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(bottom = 6.dp),
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        pending.forEachIndexed { index, file ->
                            Row(
                                modifier = Modifier
                                    .clip(RoundedCornerShape(8.dp))
                                    .background(colors.surface2)
                                    .padding(start = 8.dp, end = 2.dp, top = 2.dp, bottom = 2.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(4.dp),
                            ) {
                                AviaryIcon(AviaryIconKind.FILE, size = 13.dp, tint = colors.textMuted)
                                Text(
                                    file.name,
                                    style = typography.meta,
                                    color = colors.text,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                    modifier = Modifier.widthIn(max = 180.dp),
                                )
                                AviaryIconButton(
                                    AviaryIconKind.CLOSE,
                                    "remove ${file.name}",
                                    { state.removePendingFile(index, activeKey) },
                                    size = 24.dp,
                                    iconSize = 11.dp,
                                )
                            }
                        }
                    }
                }
                Row(verticalAlignment = Alignment.Bottom, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    if (canAttach) {
                        AviaryIconButton(
                            AviaryIconKind.PAPERCLIP,
                            if (isNote) "attach files to this note" else "attach files",
                            { state.attachFiles() },
                            enabled = !state.sending,
                            size = 40.dp,
                            iconSize = 17.dp,
                        )
                    }
                    Box(
                        modifier = Modifier
                            .weight(1f)
                            .clip(RoundedCornerShape(14.dp))
                            .background(colors.surface0)
                            .border(1.dp, colors.border, RoundedCornerShape(14.dp))
                            .padding(horizontal = 12.dp, vertical = 9.dp),
                    ) {
                        BasicTextField(
                            value = draft,
                            onValueChange = { state.updateDraft(it, activeKey) },
                            maxLines = 6,
                            textStyle = typography.body.copy(color = colors.text),
                            cursorBrush = SolidColor(colors.accent),
                            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Default),
                            decorationBox = { inner ->
                                if (draft.isEmpty()) {
                                    Text(
                                        if (isNote) "Write a note to yourself…" else "Message ${agent?.name ?: "the agent"}…",
                                        style = typography.body,
                                        color = colors.textFaint,
                                    )
                                }
                                inner()
                            },
                        )
                    }
                    AviaryIconButton(
                        if (state.voiceActive) AviaryIconKind.STOP else AviaryIconKind.MIC,
                        if (state.voiceActive) "stop voice input" else "voice input",
                        { state.toggleVoice() },
                        enabled = !state.sending,
                        size = 40.dp,
                        iconSize = 17.dp,
                        tint = if (state.voiceActive) colors.danger else colors.textMuted,
                    )
                    val canSend = (draft.isNotBlank() || pending.isNotEmpty()) && !state.sending && !state.voiceActive
                    Box(
                        modifier = Modifier
                            .size(40.dp)
                            .clip(CircleShape)
                            .background(if (canSend) colors.accent else colors.surface2)
                            .clickable(enabled = canSend) {
                                val text = state.currentDraft(activeKey)
                                state.sendMessage(text)
                            },
                        contentAlignment = Alignment.Center,
                    ) {
                        AviaryIcon(AviaryIconKind.SEND, size = 18.dp, tint = if (canSend) colors.accentInk else colors.textFaint)
                    }
                }
                if (state.sending) {
                    Text(
                        "handing over…",
                        style = typography.meta,
                        color = colors.textFaint,
                        modifier = Modifier.padding(start = 4.dp, top = 4.dp),
                    )
                }
            }
        }
    }

    if (state.activeArtifacts != null) ArtifactDialog(state)

    if (renameOpen) {
        RenameDialog(
            title = if (isNote) "rename note" else "rename chat",
            initial = session.title,
            placeholder = if (isNote) "Note title" else "Chat title",
            hint = if (isNote) "Leave it empty to use the first line as the title." else "Leave it empty to use the harness's own title.",
            onDismiss = { renameOpen = false },
            onSave = { title ->
                if (isNote) {
                    state.renameNote(session.id, title) { error -> if (error == null) renameOpen = false }
                } else {
                    state.renameCurrentSession(title) { error -> if (error == null) renameOpen = false }
                }
            },
        )
    }
    if (isNote && tagsOpen) {
        TagEditorDialog(
            title = "note tags",
            initialTags = session.tags.orEmpty(),
            onDismiss = { tagsOpen = false },
            onSave = { tags ->
                state.setNoteTags(session.id, tags) { error -> if (error == null) tagsOpen = false }
            },
        )
    }
    if (isNote && deleteOpen) {
        ConfirmDialog(
            title = "Delete this note?",
            body = "This removes the note and its attachments for you. It cannot be undone.",
            confirmLabel = "delete",
            onDismiss = { deleteOpen = false },
            onConfirm = {
                state.deleteNote(session.id) { error -> if (error == null) deleteOpen = false }
            },
        )
    }
    if (colorOpen) {
        HuePickerDialog(
            title = if (isNote) "note colour" else "chat colour",
            initialHue = hue,
            onDismiss = { colorOpen = false },
            onSave = { picked ->
                colorOpen = false
                state.setChatHue(activeKey, picked)
            },
        )
    }
    state.contentViewer?.let { viewer -> ContentViewerDialog(state, viewer) }
}

@Composable
private fun ErrorCard(state: AppState, session: Session) {
    val colors = LocalAviaryColors.current
    val typography = LocalAviaryTypography.current
    val error = session.lastError ?: return
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(12.dp))
            .background(colors.tintDanger)
            .border(1.dp, colors.danger.copy(alpha = 0.35f), RoundedCornerShape(12.dp))
            .padding(12.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            AviaryIcon(AviaryIconKind.ALERT, size = 16.dp, tint = colors.danger)
            Text("the last turn failed", style = typography.label.copy(fontWeight = FontWeight.SemiBold), color = colors.danger)
            error.at?.let { Text("· ${shortTime(it)}", style = typography.meta, color = colors.textFaint) }
        }
        Text(error.message, style = typography.secondary, color = colors.text)
        if (!error.code.isNullOrBlank()) {
            Text(error.code!!, style = typography.monoSmall, color = colors.textFaint)
        }
        AviaryButton("dismiss", { state.acknowledgeError(session) }, primary = false)
    }
}

@Composable
private fun MessageRow(state: AppState, item: SessionItem, hue: Int?, isNote: Boolean) {
    val colors = LocalAviaryColors.current
    val typography = LocalAviaryTypography.current
    val isUser = item.role == "user"
    val bodyColor = if (isUser) colors.text else colors.chatText(hue)
    val attachmentBlock: @Composable () -> Unit = {
        if (!item.attachments.isNullOrEmpty()) {
            Spacer(Modifier.height(6.dp))
            AttachmentsRow(state, item.attachments, onOpen = { state.openAttachment(it) })
        }
    }
    if (isUser) {
        Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.End) {
            Box(
                modifier = Modifier
                    .fillMaxWidth(0.88f)
                    .clip(RoundedCornerShape(16.dp))
                    .background(colors.bubbleUser)
                    .border(1.dp, colors.border, RoundedCornerShape(16.dp))
                    .padding(horizontal = 12.dp, vertical = 9.dp),
            ) {
                Column {
                    if (item.text.isNotBlank()) {
                        MarkdownText(item.text, color = bodyColor, baseStyle = typography.body)
                    }
                    attachmentBlock()
                }
            }
            if (item.undelivered == true) {
                Text("not delivered", style = typography.meta, color = colors.danger, modifier = Modifier.padding(top = 3.dp, end = 4.dp))
            }
        }
    } else {
        val senderName = item.sender?.name?.takeIf { it.isNotBlank() && item.sender.kind != "agent" }
        Column(Modifier.fillMaxWidth()) {
            if (senderName != null) {
                Text(senderName, style = typography.meta, color = colors.textFaint, modifier = Modifier.padding(bottom = 2.dp))
            }
            if (item.text.isNotBlank()) {
                MarkdownText(item.text, color = bodyColor, baseStyle = typography.body)
            }
            attachmentBlock()
        }
    }
}

@Composable
private fun AttachmentsRow(
    state: AppState,
    attachments: List<Attachment>,
    onOpen: ((Attachment) -> Unit)? = null,
) {
    val colors = LocalAviaryColors.current
    val typography = LocalAviaryTypography.current
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        for (attachment in attachments) {
            if (attachment.kind == "image" && attachment.url.isNotBlank() && onOpen != null) {
                val bytes = state.cachedMedia(attachment.url)
                if (bytes != null && bytes.isNotEmpty()) {
                    ImageViewer(
                        bytes = bytes,
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(max = 240.dp)
                            .clip(RoundedCornerShape(10.dp))
                            .clickable { onOpen(attachment) },
                    )
                    continue
                }
                androidx.compose.runtime.LaunchedEffect(attachment.url) { state.prefetchMedia(attachment.url) }
            }
            if (attachment.kind == "audio" && attachment.url.isNotBlank() && !attachment.id.startsWith("local-")) {
                val bytes = state.cachedMedia(attachment.url)
                if (bytes != null && bytes.isNotEmpty()) {
                    AudioPlayerView(bytes, attachment.mime, Modifier.fillMaxWidth().padding(vertical = 2.dp))
                    continue
                }
                androidx.compose.runtime.LaunchedEffect(attachment.url) { state.prefetchMedia(attachment.url) }
            }
            val icon = when (attachment.kind) {
                "audio" -> AviaryIconKind.MIC
                "image" -> AviaryIconKind.WINDOW
                "ui" -> AviaryIconKind.CODE
                else -> AviaryIconKind.FILE
            }
            val label = when (attachment.kind) {
                "ui" -> "embedded view"
                "audio" -> attachment.title ?: "voice note"
                "image" -> attachment.title ?: attachment.alt ?: "image"
                else -> attachment.title ?: attachment.alt ?: attachment.kind
            }
            val openable = onOpen != null && (attachment.url.isNotBlank() || attachment.html != null)
            Row(
                modifier = Modifier
                    .clip(RoundedCornerShape(8.dp))
                    .background(colors.surface1)
                    .border(1.dp, colors.border, RoundedCornerShape(8.dp))
                    .then(if (openable) Modifier.clickable { onOpen?.invoke(attachment) } else Modifier)
                    .padding(horizontal = 8.dp, vertical = 6.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                AviaryIcon(icon, size = 14.dp, tint = colors.textMuted)
                Text(label, style = typography.secondary, color = colors.text, maxLines = 1, overflow = TextOverflow.Ellipsis)
                attachment.mime?.takeIf { it.isNotBlank() }?.let {
                    Text(it, style = typography.meta, color = colors.textFaint, maxLines = 1)
                }
                if (openable) AviaryIcon(AviaryIconKind.FORWARD, size = 11.dp, tint = colors.textFaint)
            }
        }
    }
}

@Composable
private fun ToolRow(call: SessionItem, result: SessionItem?) {
    val colors = LocalAviaryColors.current
    val typography = LocalAviaryTypography.current
    var expanded by remember(call.id) { mutableStateOf(false) }
    val output = result?.text?.takeIf { it.isNotBlank() } ?: result?.tool?.summary
    val expandable = !output.isNullOrBlank()
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(10.dp))
            .background(colors.surface1)
            .border(1.dp, colors.border, RoundedCornerShape(10.dp)),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .then(if (expandable) Modifier.clickable { expanded = !expanded } else Modifier)
                .padding(horizontal = 10.dp, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            AviaryIcon(AviaryIconKind.CODE, size = 14.dp, tint = if (call.tool?.state == "start") colors.textThinking else colors.textFaint)
            Column(Modifier.weight(1f)) {
                Text(
                    toolLine(call),
                    style = typography.monoSmall,
                    color = if (call.tool?.state == "start") colors.textMuted else colors.textFaint,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
                if (result != null && result.tool != null) {
                    Text(
                        toolLine(result),
                        style = typography.monoSmall,
                        color = colors.textFaint,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
            if (expandable) {
                AviaryIcon(if (expanded) AviaryIconKind.BACK else AviaryIconKind.FORWARD, size = 12.dp, tint = colors.textFaint)
            }
        }
        if (expanded && !output.isNullOrBlank()) {
            Box(Modifier.fillMaxWidth().height(1.dp).background(colors.border))
            Box(Modifier.fillMaxWidth().background(colors.surface0).padding(10.dp)) {
                Text(output, style = typography.monoSmall, color = colors.textMuted)
            }
        }
    }
}

@Composable
private fun ProgressCard(task: TaskProgress, now: Long) {
    val colors = LocalAviaryColors.current
    val typography = LocalAviaryTypography.current
    val view = progressView(task, now)
    val barColor = when (view.tone) {
        "is-failed" -> colors.danger
        "is-overdue" -> colors.warn
        "is-stale" -> colors.textFaint
        else -> colors.textWorking
    }
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(12.dp))
            .background(colors.surface1)
            .border(1.dp, colors.border, RoundedCornerShape(12.dp))
            .padding(11.dp),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(task.label.ifBlank { "task" }, style = typography.label, color = colors.text, modifier = Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(view.note, style = typography.meta, color = barColor)
        }
        if (view.percent != null) {
            LinearProgressIndicator(
                progress = { (view.percent ?: 0) / 100f },
                modifier = Modifier.fillMaxWidth().height(4.dp).clip(RoundedCornerShape(99.dp)),
                color = barColor,
                trackColor = colors.surface2,
            )
        } else {
            LinearProgressIndicator(
                modifier = Modifier.fillMaxWidth().height(4.dp).clip(RoundedCornerShape(99.dp)),
                color = barColor,
                trackColor = colors.surface2,
            )
        }
    }
}

@Composable
private fun ApprovalCard(state: AppState, approval: Approval) {
    val colors = LocalAviaryColors.current
    val typography = LocalAviaryTypography.current
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(12.dp))
            .background(colors.tintWarn)
            .border(1.dp, colors.warn.copy(alpha = 0.35f), RoundedCornerShape(12.dp))
            .padding(12.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            AviaryIcon(AviaryIconKind.ALERT, size = 15.dp, tint = colors.warn)
            Text(approval.title.ifBlank { "approval needed" }, style = typography.label.copy(fontWeight = FontWeight.SemiBold), color = colors.warn)
        }
        if (approval.detail.isNotBlank()) {
            Text(approval.detail, style = typography.secondary, color = colors.text)
        }
        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
            approval.options.forEachIndexed { index, option ->
                val negative = Regex("deny|reject|cancel|no", RegexOption.IGNORE_CASE).containsMatchIn(option)
                AviaryButton(
                    text = option,
                    onClick = { state.decideApproval(approval.id, option) },
                    primary = index == 0 && !negative,
                    danger = false,
                    modifier = Modifier.fillMaxWidth(),
                )
            }
        }
    }
}

@Composable
private fun ArtifactDialog(state: AppState) {
    val colors = LocalAviaryColors.current
    val typography = LocalAviaryTypography.current
    val artifacts = state.activeArtifacts ?: return
    Dialog(
        onDismissRequest = { state.closeArtifacts() },
        properties = DialogProperties(usePlatformDefaultWidth = false),
    ) {
        Box(Modifier.fillMaxSize().padding(14.dp), contentAlignment = Alignment.Center) {
            Column(
                modifier = Modifier
                    .widthIn(max = 640.dp)
                    .fillMaxWidth()
                    .heightIn(max = 680.dp)
                    .clip(RoundedCornerShape(14.dp))
                    .background(colors.surface1)
                    .border(1.dp, colors.borderStrong, RoundedCornerShape(14.dp)),
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth().padding(start = 16.dp, end = 6.dp, top = 8.dp, bottom = 8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Text(
                        state.artifactTitle ?: "Artifacts",
                        style = typography.heading,
                        color = colors.text,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f),
                    )
                    AviaryIconButton(AviaryIconKind.CLOSE, "close artifacts", { state.closeArtifacts() }, size = 36.dp)
                }
                Box(Modifier.fillMaxWidth().height(1.dp).background(colors.border))
                when {
                    state.artifactLoading -> Box(Modifier.fillMaxWidth().height(220.dp), contentAlignment = Alignment.Center) {
                        Text("loading artifact…", style = typography.secondary, color = colors.textFaint)
                    }
                    state.artifactHtml != null -> {
                        HtmlArtifactView(
                            html = state.artifactHtml ?: "",
                            dark = colors.dark,
                            accentHue = state.preferences.accentHue,
                            onInput = { data -> if (data.isNotBlank()) state.updateDraft(data) },
                            modifier = Modifier.fillMaxWidth().height(520.dp),
                        )
                    }
                    else -> {
                        if (artifacts.isEmpty()) {
                            EmptyState("No artifacts")
                        } else {
                            LazyColumn(Modifier.fillMaxWidth().heightIn(max = 360.dp)) {
                                items(artifacts, key = { it.id }) { artifact ->
                                    ArtifactRow(state, artifact)
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun ArtifactRow(state: AppState, artifact: Artifact) {
    val colors = LocalAviaryColors.current
    val typography = LocalAviaryTypography.current
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable { state.openArtifact(artifact) }
            .padding(horizontal = 16.dp, vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        AviaryIcon(if (artifact.kind == "url") AviaryIconKind.EXTERNAL else AviaryIconKind.CODE, size = 16.dp, tint = colors.textMuted)
        Column(Modifier.weight(1f)) {
            Text(artifact.title.ifBlank { artifact.id }, style = typography.body, color = colors.text, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(if (artifact.kind == "url") "link" else "interactive view", style = typography.meta, color = colors.textFaint)
        }
        AviaryIcon(AviaryIconKind.FORWARD, size = 13.dp, tint = colors.textFaint)
    }
}
