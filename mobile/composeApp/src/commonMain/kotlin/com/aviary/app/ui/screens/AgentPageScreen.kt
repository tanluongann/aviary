package com.aviary.app.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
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
import com.aviary.app.domain.SessionKind
import com.aviary.app.domain.StatusTone
import com.aviary.app.domain.attentionCount
import com.aviary.app.domain.agentOverview
import com.aviary.app.domain.currentModel
import com.aviary.app.domain.displayTitle
import com.aviary.app.domain.formatAge
import com.aviary.app.domain.isClosedSession
import com.aviary.app.domain.needsAttention
import com.aviary.app.domain.nowMillis
import com.aviary.app.domain.sessionKind
import com.aviary.app.domain.sessionStatusOf
import com.aviary.app.model.Agent
import com.aviary.app.model.Session
import com.aviary.app.ui.AppState
import com.aviary.app.ui.components.AgentAvatar
import com.aviary.app.ui.components.AviaryButton
import com.aviary.app.ui.components.AviaryIcon
import com.aviary.app.ui.components.AviaryIconButton
import com.aviary.app.ui.components.AviaryIconKind
import com.aviary.app.ui.components.EmptyState
import com.aviary.app.ui.components.ScheduleLineView
import com.aviary.app.ui.components.SearchField
import com.aviary.app.ui.components.StatusText
import com.aviary.app.ui.components.Tag
import com.aviary.app.ui.components.TagEditorDialog
import com.aviary.app.ui.components.toneColor
import com.aviary.app.ui.theme.LocalAviaryColors
import com.aviary.app.ui.theme.LocalAviaryTypography

@Composable
fun AgentPageScreen(state: AppState, onBack: () -> Unit) {
    val colors = LocalAviaryColors.current
    val typography = LocalAviaryTypography.current
    val agent = state.agentPageId?.let { id -> state.agents.firstOrNull { it.id == id } }
    val now = remember(state.sessionsByRuntime, state.agents) { nowMillis() }
    var query by remember { mutableStateOf("") }
    var showClosed by remember { mutableStateOf(false) }
    var showSystem by remember { mutableStateOf(false) }
    var onlyAttention by remember { mutableStateOf(false) }
    var tagsOpen by remember { mutableStateOf(false) }
    val scroll = rememberScrollState()

    Column(Modifier.fillMaxSize().background(colors.surface0)) {
        Row(
            modifier = Modifier.fillMaxWidth().height(58.dp).background(colors.surface1).padding(horizontal = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            AviaryIconButton(AviaryIconKind.BACK, "back", onBack, size = 40.dp)
            if (agent != null) AgentAvatar(agent, size = 30.dp)
            Column(Modifier.weight(1f)) {
                Text(
                    agent?.name?.ifBlank { agent.id } ?: "agent",
                    style = typography.body.copy(fontWeight = FontWeight.SemiBold),
                    color = colors.text,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                if (agent != null) {
                    val overview = agentOverview(agent, agent.runtimes.flatMap { state.agentSessions(agent.id, it.id) }, now)
                    val status = com.aviary.app.domain.agentStatusOf(overview)
                    StatusText(status.label, status.tone)
                }
            }
        }
        Box(Modifier.fillMaxWidth().height(1.dp).background(colors.border))
        if (agent == null) {
            EmptyState("This agent is no longer available")
            return@Column
        }

        val allSessions = agent.runtimes.flatMap { runtime ->
            state.agentSessions(agent.id, runtime.id).map { runtime to it }
        }.filterNot { (runtime, session) -> state.isHiddenSession("${agent.id}/${runtime.id}", session) }
        val overview = agentOverview(agent, allSessions.map { it.second }, now)
        val openCount = allSessions.count { !isClosedSession(it.second) }
        val closedCount = allSessions.size - openCount
        val attention = attentionCount(allSessions.map { it.second }.filterNot(::isClosedSession), now)
        val schedules = agent.runtimes.flatMap { runtime ->
            runtime.schedules.orEmpty().map { schedule -> runtime to schedule }
        }
        val hasSchedules = agent.runtimes.any { it.schedules != null }
        val q = query.trim().lowercase()
        val shown = allSessions.filter { (runtime, session) ->
            if (!showClosed && isClosedSession(session)) return@filter false
            if (!showSystem && !onlyAttention && sessionKind(session) == SessionKind.SYSTEM) return@filter false
            if (onlyAttention && (isClosedSession(session) || !needsAttention(session, now))) return@filter false
            if (q.isEmpty()) return@filter true
            val model = currentModel(session) ?: session.model
            listOf(
                displayTitle(session.title),
                session.status.orEmpty(),
                session.origin,
                session.surface.orEmpty(),
                session.peer?.id.orEmpty(),
                session.peer?.name.orEmpty(),
                model?.let { "${it.provider}/${it.model}" }.orEmpty(),
                runtime.kind,
                runtime.instance,
                session.tags.orEmpty().joinToString(" "),
            ).joinToString(" ").lowercase().contains(q)
        }.sortedByDescending { it.second.updatedAt ?: it.second.createdAt }

        Column(
            modifier = Modifier.fillMaxSize().verticalScroll(scroll),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Column(
                modifier = Modifier.widthIn(max = 760.dp).fillMaxWidth().padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(14.dp),
            ) {
                // Hero: identity, tags, and the agent's own facts from the sessions on screen.
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(14.dp))
                        .background(colors.surface1)
                        .border(1.dp, colors.border, RoundedCornerShape(14.dp))
                        .padding(16.dp),
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                        AgentAvatar(agent, size = 48.dp)
                        Column(Modifier.weight(1f)) {
                            Text(agent.name.ifBlank { agent.id }, style = typography.title, color = colors.text)
                            val parts = mutableListOf<String>()
                            parts += "${openCount} open"
                            if (closedCount > 0) parts += "$closedCount closed"
                            if (attention > 0) parts += "$attention need attention"
                            overview.lastActive?.let { parts += "active $it" }
                            Text(parts.joinToString(" · "), style = typography.secondary, color = colors.textMuted)
                        }
                    }
                    val tags = agent.tags
                    if (tags != null) {
                        Row(
                            modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            if (tags.isEmpty()) {
                                Text("no tags", style = typography.meta, color = colors.textFaint)
                            } else {
                                for (tag in tags) Tag("#$tag", colors.accent, colors.tintAccent)
                            }
                            if (agent.canTag == true) {
                                AviaryIconButton(
                                    AviaryIconKind.EDIT,
                                    if (tags.isEmpty()) "add tags" else "edit tags",
                                    { tagsOpen = true },
                                    size = 26.dp,
                                    iconSize = 13.dp,
                                )
                            }
                        }
                    }
                    Column(verticalArrangement = Arrangement.spacedBy(5.dp)) {
                        for (runtime in agent.runtimes) {
                            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                Box(
                                    Modifier.size(7.dp).clip(CircleShape).background(
                                        if (runtime.reachable) colors.newDot else colors.danger,
                                    ),
                                )
                                Text(
                                    "${runtime.kind} · ${runtime.host}${if (runtime.instance.isNotBlank()) " / ${runtime.instance}" else ""}",
                                    style = typography.secondary,
                                    color = if (runtime.reachable) colors.textMuted else colors.danger,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                                if (runtime.capabilities.send == false) {
                                    Text("read-only", style = typography.meta, color = colors.warn)
                                }
                            }
                        }
                    }
                    if (hasSchedules) {
                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(10.dp))
                                .background(colors.surface0)
                                .border(1.dp, colors.border, RoundedCornerShape(10.dp))
                                .padding(horizontal = 12.dp, vertical = 10.dp),
                            verticalArrangement = Arrangement.spacedBy(4.dp),
                        ) {
                            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                AviaryIcon(AviaryIconKind.CLOCK, size = 12.dp, tint = colors.textFaint)
                                Text("schedules", style = typography.meta, color = colors.textFaint)
                            }
                            if (schedules.isEmpty()) {
                                Text("none scheduled", style = typography.secondary, color = colors.textFaint)
                            } else {
                                for ((runtime, schedule) in schedules) {
                                    val sessionId = schedule.sessionId
                                    ScheduleLineView(
                                        schedule = schedule,
                                        now = now,
                                        modifier = Modifier,
                                        onClick = if (!sessionId.isNullOrBlank()) {
                                            { state.selectSession(agent.id, runtime.id, sessionId) }
                                        } else null,
                                    )
                                }
                            }
                        }
                    }
                }

                SearchField(value = query, onValueChange = { query = it }, placeholder = "search this agent's sessions…")
                Row(
                    modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    ToggleChip("needs attention", onlyAttention) { onlyAttention = !onlyAttention }
                    ToggleChip("closed", showClosed) { showClosed = !showClosed }
                    ToggleChip("system / a2a", showSystem) { showSystem = !showSystem }
                }

                if (shown.isEmpty()) {
                    EmptyState("No sessions match", "Try a different search or show closed and system rows.")
                } else {
                    for ((runtime, session) in shown) {
                        AgentSessionCard(state, agent, runtime.id, session, now)
                    }
                }
            }
        }
    }

    if (tagsOpen && agent != null) {
        TagEditorDialog(
            title = "agent tags",
            initialTags = agent.tags.orEmpty(),
            onDismiss = { tagsOpen = false },
            onSave = { tags ->
                state.updateAgentTags(agent.id, tags) { error -> if (error == null) tagsOpen = false }
            },
        )
    }
}

@Composable
private fun ToggleChip(label: String, on: Boolean, onClick: () -> Unit) {
    val colors = LocalAviaryColors.current
    val typography = LocalAviaryTypography.current
    Box(
        modifier = Modifier
            .clip(RoundedCornerShape(8.dp))
            .background(if (on) colors.fillSelected else colors.surface1)
            .border(1.dp, if (on) colors.borderStrong else colors.border, RoundedCornerShape(8.dp))
            .clickable(onClick = onClick)
            .padding(horizontal = 10.dp, vertical = 6.dp),
    ) {
        Text(label, style = typography.meta, color = if (on) colors.text else colors.textMuted)
    }
}

@Composable
private fun AgentSessionCard(state: AppState, agent: Agent, runtimeId: String, session: Session, now: Long) {
    val colors = LocalAviaryColors.current
    val typography = LocalAviaryTypography.current
    val status = sessionStatusOf(session, now)
    val closed = isClosedSession(session)
    val time = formatAge(session.updatedAt ?: session.createdAt, now)
    val snippet = session.preview?.takeIf { it.isNotBlank() }
        ?: session.items.lastOrNull { it.role == "assistant" && it.text.isNotBlank() }?.text?.take(140)
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(12.dp))
            .background(colors.surface1)
            .border(1.dp, colors.border, RoundedCornerShape(12.dp))
            .clickable { state.selectSession(agent.id, runtimeId, session.id) }
            .padding(12.dp),
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(
                displayTitle(session.title),
                style = typography.body.copy(fontWeight = FontWeight.SemiBold),
                color = if (closed) colors.textMuted else colors.text,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )
            if (!closed) {
                StatusText(status.label, status.tone)
            } else {
                Text("closed", style = typography.meta, color = colors.textFaint)
            }
        }
        if (!snippet.isNullOrBlank()) {
            Text(snippet, style = typography.secondary, color = colors.textMuted, maxLines = 2, overflow = TextOverflow.Ellipsis)
        }
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            val model = currentModel(session) ?: session.model
            model?.let { Text("${it.provider}/${it.model}", style = typography.meta, color = colors.textFaint, maxLines = 1) }
            if (time.isNotBlank()) Text(time, style = typography.meta, color = colors.textFaint)
            session.tags.orEmpty().take(3).forEach { Tag("#$it", colors.textMuted, colors.surface2) }
        }
    }
}
