package com.aviary.app.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.aviary.app.domain.attentionCount
import com.aviary.app.domain.agentStatusOf
import com.aviary.app.domain.agentOverview
import com.aviary.app.domain.displayTitle
import com.aviary.app.domain.formatAge
import com.aviary.app.domain.isClosedSession
import com.aviary.app.domain.needsAttention
import com.aviary.app.domain.nowMillis
import com.aviary.app.domain.railSessions
import com.aviary.app.domain.sessionStatusOf
import com.aviary.app.domain.sortSessions
import com.aviary.app.domain.sensitiveLabel
import com.aviary.app.ui.AppState
import com.aviary.app.ui.MainPage
import com.aviary.app.ui.components.AgentAvatar
import com.aviary.app.ui.components.Avatar
import com.aviary.app.ui.components.AviaryIcon
import com.aviary.app.ui.components.AviaryIconButton
import com.aviary.app.ui.components.AviaryIconKind
import com.aviary.app.ui.components.EmptyState
import com.aviary.app.ui.components.StatusText
import com.aviary.app.ui.components.Tag
import com.aviary.app.ui.components.UnreadPill
import com.aviary.app.ui.components.shortTime
import com.aviary.app.ui.components.toneColor
import com.aviary.app.ui.theme.LocalAviaryColors
import com.aviary.app.ui.theme.LocalAviaryTypography

@Composable
fun MainScreen(state: AppState) {
    val colors = LocalAviaryColors.current
    BoxWithConstraints(Modifier.fillMaxSize().background(colors.surface0)) {
        val wide = maxWidth >= 760.dp
        androidx.compose.runtime.LaunchedEffect(wide) { state.wideLayout = wide }
        if (wide) {
            Row(Modifier.fillMaxSize()) {
                RailPane(state, Modifier.width(330.dp).fillMaxHeight())
                Box(Modifier.width(1.dp).fillMaxHeight().background(colors.border))
                Box(Modifier.weight(1f).fillMaxHeight()) {
                    when (state.page) {
                        MainPage.SETTINGS -> SettingsScreen(state, onBack = { state.closeSettings() })
                        MainPage.CONVERSATION -> ConversationOrEmpty(state, wide = true, onBack = null)
                    }
                }
            }
        } else {
            when {
                state.page == MainPage.SETTINGS -> SettingsScreen(state, onBack = { state.closeSettings() })
                state.phoneTree -> RailPane(state, Modifier.fillMaxSize())
                else -> ConversationOrEmpty(state, wide = false, onBack = { state.showTree() })
            }
        }
        // A dismissible error strip sits over the top edge rather than shifting the layout.
        val error = state.errorBanner
        if (!error.isNullOrBlank()) {
            Row(
                modifier = Modifier
                    .align(Alignment.TopCenter)
                    .padding(top = 8.dp, start = 16.dp, end = 16.dp)
                    .clip(RoundedCornerShape(10.dp))
                    .background(colors.tintDanger)
                    .border(1.dp, colors.danger.copy(alpha = 0.4f), RoundedCornerShape(10.dp))
                    .padding(start = 12.dp, top = 6.dp, bottom = 6.dp, end = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                AviaryIcon(AviaryIconKind.ALERT, size = 15.dp, tint = colors.danger)
                Text(error, style = LocalAviaryTypography.current.secondary, color = colors.text, modifier = Modifier.weight(1f, fill = false))
                AviaryIconButton(AviaryIconKind.CLOSE, "dismiss", { state.dismissError() }, size = 30.dp, iconSize = 14.dp)
            }
        }
    }
}

@Composable
private fun RailPane(state: AppState, modifier: Modifier = Modifier) {
    val colors = LocalAviaryColors.current
    val typography = LocalAviaryTypography.current
    val now = remember(state.sessionsByRuntime, state.agents) { nowMillis() }
    val visibleAgents = state.agents.filter { it.id !in state.hiddenAgents }
    Column(modifier.background(colors.surface1)) {
        Row(
            modifier = Modifier.fillMaxWidth().height(58.dp).padding(horizontal = 14.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            AviaryLogo()
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(2.dp)) {
                if (state.refreshing) {
                    Text("syncing", style = typography.meta, color = colors.textFaint)
                }
                AviaryIconButton(
                    AviaryIconKind.REFRESH,
                    "refresh",
                    { state.refreshAll() },
                    size = 34.dp,
                    iconSize = 15.dp,
                )
            }
        }
        Box(Modifier.fillMaxWidth().height(1.dp).background(colors.border))
        LazyColumn(
            modifier = Modifier.weight(1f).fillMaxWidth(),
            contentPadding = PaddingValues(bottom = 12.dp),
        ) {
            if (state.notesAvailable) {
                item(key = "notes-header") {
                    Row(
                        modifier = Modifier.fillMaxWidth().padding(start = 14.dp, end = 6.dp, top = 12.dp, bottom = 4.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            "notes to self",
                            style = typography.meta.copy(fontWeight = FontWeight.Medium),
                            color = colors.textFaint,
                            modifier = Modifier.weight(1f),
                        )
                        AviaryIconButton(AviaryIconKind.PLUS, "new note", { state.createNote() }, size = 30.dp, iconSize = 15.dp)
                    }
                }
                val visibleNotes = state.notes.filterNot { state.isHiddenSession("note:notes", it) }
                if (visibleNotes.isEmpty()) {
                    item(key = "notes-empty") {
                        Text(
                            "A private place for your own notes.",
                            style = typography.meta,
                            color = colors.textFaint,
                            modifier = Modifier.padding(horizontal = 14.dp, vertical = 4.dp),
                        )
                    }
                } else {
                    items(visibleNotes, key = { "note-${it.id}" }) { note ->
                        NoteRow(state, note)
                    }
                }
                item(key = "notes-divider") {
                    Box(Modifier.fillMaxWidth().padding(top = 10.dp, bottom = 4.dp).height(1.dp).background(colors.border))
                }
            }

            if (visibleAgents.isEmpty()) {
                item(key = "agents-empty") {
                    EmptyState("No agents yet", "Agents with access to this bridge will appear here.")
                }
            }
            for (agent in visibleAgents) {
                val all = agent.runtimes.flatMap { runtime -> state.agentSessions(agent.id, runtime.id) }
                val overview = agentOverview(agent, all, now)
                val status = agentStatusOf(overview)
                val attention = attentionCount(all.filterNot { isClosedSession(it) }, now)
                item(key = "agent-${agent.id}") {
                    AgentHeaderRow(state, agent, status.label, status.tone, attention)
                }
                val rows = agent.runtimes.flatMap { runtime ->
                    val runtimeKey = "${agent.id}/${runtime.id}"
                    val filtered = railSessions(mapOf(runtimeKey to state.agentSessions(agent.id, runtime.id)))[runtimeKey].orEmpty()
                        .filterNot { state.isHiddenSession(runtimeKey, it) }
                    filtered.map { runtime to it }
                }.sortedWith { a, b ->
                    val at = a.second.updatedAt ?: a.second.createdAt
                    val bt = b.second.updatedAt ?: b.second.createdAt
                    bt.compareTo(at)
                }
                if (rows.isEmpty()) {
                    item(key = "empty-${agent.id}") {
                        Text(
                            "no open chats",
                            style = typography.meta,
                            color = colors.textFaint,
                            modifier = Modifier.padding(start = 44.dp, bottom = 6.dp, top = 2.dp),
                        )
                    }
                } else {
                    items(rows, key = { "row-${agent.id}-${it.first.id}-${it.second.id}" }) { (runtime, session) ->
                        SessionRow(state, agent, runtime.id, session, now)
                    }
                }
            }
        }
        Box(Modifier.fillMaxWidth().height(1.dp).background(colors.border))
        val user = state.me?.user
        Row(
            modifier = Modifier.fillMaxWidth().height(58.dp).padding(horizontal = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            if (user != null) {
                Avatar(user.name.ifBlank { user.id }, user.id, size = 30.dp)
                Column(Modifier.weight(1f)) {
                    Text(user.name.ifBlank { user.id }, style = typography.label, color = colors.text, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Text(user.role, style = typography.meta, color = colors.textFaint)
                }
            }
            AviaryIconButton(AviaryIconKind.SETTINGS, "settings", { state.openSettings() }, size = 38.dp, iconSize = 18.dp)
        }
    }
}

@Composable
private fun NoteRow(state: AppState, note: com.aviary.app.model.Session) {
    val colors = LocalAviaryColors.current
    val typography = LocalAviaryTypography.current
    val selected = state.selectedNoteId == note.id && !state.phoneTree
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 6.dp, vertical = 1.dp)
            .clip(RoundedCornerShape(8.dp))
            .background(if (selected) colors.fillSelected else Color.Transparent)
            .clickable { state.selectNote(note.id) }
            .padding(horizontal = 8.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Box(
            modifier = Modifier.size(30.dp).clip(CircleShape).background(colors.surface2),
            contentAlignment = Alignment.Center,
        ) {
            AviaryIcon(AviaryIconKind.NOTE, size = 15.dp, tint = colors.textMuted)
        }
        Column(Modifier.weight(1f)) {
            Text(
                state.noteSummaryTitle(note),
                style = typography.body,
                color = colors.text,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            val preview = note.preview?.takeIf { it.isNotBlank() }
            Text(
                preview ?: "note to self",
                style = typography.meta,
                color = colors.textFaint,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        shortTime(note.updatedAt ?: note.createdAt).takeIf { it.isNotEmpty() }?.let {
            Text(it, style = typography.meta, color = colors.textFaint)
        }
    }
}

@Composable
private fun AgentHeaderRow(
    state: AppState,
    agent: com.aviary.app.model.Agent,
    label: String,
    tone: com.aviary.app.domain.StatusTone,
    attention: Int,
) {
    val colors = LocalAviaryColors.current
    val typography = LocalAviaryTypography.current
    val canCreate = agent.runtimes.any { it.capabilities.createSession == true }
    val targetRuntime = agent.runtimes.firstOrNull { it.capabilities.createSession == true } ?: agent.runtimes.firstOrNull()
    val sessions = agent.runtimes.flatMap { state.agentSessions(agent.id, it.id) }
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(start = 6.dp, end = 6.dp, top = 8.dp)
            .clip(RoundedCornerShape(8.dp))
            .clickable {
                targetRuntime?.let { rt ->
                    val first = sortSessions(state.agentSessions(agent.id, rt.id)).firstOrNull()
                    state.selectSession(agent.id, rt.id, first?.id)
                }
            }
            .padding(horizontal = 8.dp, vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        AgentAvatar(agent, size = 30.dp)
        Column(Modifier.weight(1f)) {
            Text(agent.name.ifBlank { agent.id }, style = typography.label.copy(fontWeight = FontWeight.SemiBold), color = colors.text, maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (label.isNotBlank()) {
                StatusText(label, tone)
            }
        }
        if (attention > 0) {
            Box(
                modifier = Modifier.clip(RoundedCornerShape(99.dp)).background(colors.tintWarn).padding(horizontal = 6.dp, vertical = 2.dp),
                contentAlignment = Alignment.Center,
            ) {
                Text(attention.toString(), style = typography.meta.copy(fontWeight = FontWeight.SemiBold), color = colors.warn)
            }
        }
        if (canCreate && targetRuntime != null) {
            AviaryIconButton(
                AviaryIconKind.PLUS,
                "new chat with ${agent.name}",
                { state.createSession(agent.id, targetRuntime.id) },
                size = 30.dp,
                iconSize = 15.dp,
            )
        }
    }
}

@Composable
private fun SessionRow(
    state: AppState,
    agent: com.aviary.app.model.Agent,
    runtimeId: String,
    session: com.aviary.app.model.Session,
    now: Long,
) {
    val colors = LocalAviaryColors.current
    val typography = LocalAviaryTypography.current
    val runtimeKey = "${agent.id}/$runtimeId"
    val selected = state.selectedNoteId == null && state.selectedSessionId == session.id && state.selectedAgentId == agent.id && !state.phoneTree
    val unread = state.unreadFor(runtimeKey, session)
    val status = sessionStatusOf(session, now)
    val scopeKey = "$runtimeKey|${session.id}"
    val sensitive = if (state.preferences.privacyMode != "public") {
        sensitiveLabel(scopeKey, session.tags, state.preferences.sessionSensitivity)
    } else null
    val attention = needsAttention(session, now) && !isClosedSession(session)
    val time = shortTime(session.updatedAt ?: session.createdAt)
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 6.dp, vertical = 1.dp)
            .clip(RoundedCornerShape(8.dp))
            .background(if (selected) colors.fillSelected else Color.Transparent)
            .clickable { state.selectSession(agent.id, runtimeId, session.id) }
            .padding(start = 48.dp, end = 8.dp, top = 7.dp, bottom = 7.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            Text(
                displayTitle(session.title),
                style = typography.body,
                color = if (unread.fresh) colors.text else colors.textMuted,
                fontWeight = if (unread.fresh) FontWeight.Medium else FontWeight.Normal,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )
            if (attention) {
                Box(Modifier.size(7.dp).clip(CircleShape).background(colors.warn))
            }
            if (unread.fresh) UnreadPill(unread.count, true)
        }
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            if (status.label.isNotBlank()) {
                StatusText(status.label, status.tone)
            }
            if (sensitive != null) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(3.dp)) {
                    AviaryIcon(AviaryIconKind.LOCK, size = 11.dp, tint = colors.privateTint)
                    Text(sensitive, style = typography.meta, color = colors.privateTint, maxLines = 1)
                }
            }
            if (time.isNotEmpty()) {
                Text(time, style = typography.meta, color = colors.textFaint)
            }
        }
    }
}

@Composable
private fun ConversationOrEmpty(state: AppState, wide: Boolean, onBack: (() -> Unit)?) {
    val session = state.activeSession
    if (session != null) {
        ConversationScreen(state, wide = wide, onBack = onBack)
    } else {
        val colors = LocalAviaryColors.current
        val typography = LocalAviaryTypography.current
        Column(Modifier.fillMaxSize().background(colors.surface0)) {
            Row(
                modifier = Modifier.fillMaxWidth().height(58.dp).background(colors.surface1).padding(horizontal = 6.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                if (onBack != null) {
                    AviaryIconButton(AviaryIconKind.BACK, "back", onBack, size = 42.dp)
                }
                Text("aviary", style = typography.heading, color = colors.text, modifier = Modifier.padding(start = 6.dp))
            }
            Box(Modifier.fillMaxWidth().height(1.dp).background(colors.border))
            Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                if (state.selectedSessionId != null || state.selectedNoteId != null) {
                    Text("opening…", style = typography.secondary, color = colors.textFaint)
                } else {
                    EmptyState("Choose a conversation", "Pick a chat on the left, or start a new one with +.")
                }
            }
        }
    }
}
