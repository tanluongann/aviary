package com.aviary.app.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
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
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.aviary.app.domain.SessionKind
import com.aviary.app.domain.displayTitle
import com.aviary.app.domain.formatAge
import com.aviary.app.domain.isClosedSession
import com.aviary.app.domain.nowMillis
import com.aviary.app.domain.sessionKind
import com.aviary.app.domain.sessionStatusOf
import com.aviary.app.model.Agent
import com.aviary.app.model.Runtime
import com.aviary.app.model.Session
import com.aviary.app.ui.AppState
import com.aviary.app.ui.components.AgentAvatar
import com.aviary.app.ui.components.Avatar
import com.aviary.app.ui.components.AviaryIcon
import com.aviary.app.ui.components.AviaryIconButton
import com.aviary.app.ui.components.AviaryIconKind
import com.aviary.app.ui.components.EmptyState
import com.aviary.app.ui.components.RenameDialog
import com.aviary.app.ui.components.SearchField
import com.aviary.app.ui.components.StatusText
import com.aviary.app.ui.theme.LocalAviaryColors
import com.aviary.app.ui.theme.LocalAviaryTypography

private data class UserEntry(val agent: Agent, val runtime: Runtime, val session: Session)

@Composable
fun UserPageScreen(state: AppState, onBack: () -> Unit) {
    val colors = LocalAviaryColors.current
    val typography = LocalAviaryTypography.current
    val user = state.me?.user
    val now = remember(state.sessionsByRuntime, state.agents) { nowMillis() }
    var query by remember { mutableStateOf("") }
    var editName by remember { mutableStateOf(false) }
    val scroll = rememberScrollState()

    Column(Modifier.fillMaxSize().background(colors.surface0)) {
        Row(
            modifier = Modifier.fillMaxWidth().height(58.dp).background(colors.surface1).padding(horizontal = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            AviaryIconButton(AviaryIconKind.BACK, "back", onBack, size = 40.dp)
            if (user != null) Avatar(user.name.ifBlank { user.id }, user.id, size = 30.dp)
            Text(
                user?.name ?: "your page",
                style = typography.body.copy(fontWeight = FontWeight.SemiBold),
                color = colors.text,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )
        }
        Box(Modifier.fillMaxWidth().height(1.dp).background(colors.border))
        if (user == null) {
            EmptyState("Not signed in")
            return@Column
        }

        val entries = remember(state.agents, state.sessionsByRuntime, state.preferences.privacyMode, state.preferences.sessionSensitivity) {
            val list = mutableListOf<UserEntry>()
            for (agent in state.agents) {
                for (runtime in agent.runtimes) {
                    val runtimeKey = "${agent.id}/${runtime.id}"
                    for (session in state.agentSessions(agent.id, runtime.id)) {
                        if (sessionKind(session) != SessionKind.USER) continue
                        if (state.isHiddenSession(runtimeKey, session)) continue
                        list += UserEntry(agent, runtime, session)
                    }
                }
            }
            list.sortedWith { a, b ->
                val sa = a.session.updatedAt ?: a.session.createdAt
                val sb = b.session.updatedAt ?: b.session.createdAt
                sb.compareTo(sa)
            }
        }
        val openCount = entries.count { !isClosedSession(it.session) }
        val closedCount = entries.size - openCount
        val lastActive = entries.firstOrNull()?.session?.let { formatAge(it.updatedAt ?: it.createdAt, now) }
        val q = query.trim().lowercase()
        val shown = if (q.isEmpty()) entries else entries.filter { entry ->
            val model = com.aviary.app.domain.currentModel(entry.session) ?: entry.session.model
            listOf(
                displayTitle(entry.session.title),
                entry.agent.name,
                entry.agent.id,
                entry.session.status.orEmpty(),
                entry.session.surface.orEmpty(),
                model?.let { "${it.provider}/${it.model}" }.orEmpty(),
                entry.runtime.kind,
                entry.runtime.instance,
            ).joinToString(" ").lowercase().contains(q)
        }

        Column(
            modifier = Modifier.fillMaxSize().verticalScroll(scroll),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Column(
                modifier = Modifier.widthIn(max = 760.dp).fillMaxWidth().padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(14.dp),
            ) {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(14.dp))
                        .background(colors.surface1)
                        .border(1.dp, colors.border, RoundedCornerShape(14.dp))
                        .padding(16.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                        Avatar(user.name.ifBlank { user.id }, user.id, size = 48.dp)
                        Column(Modifier.weight(1f)) {
                            Text(user.name.ifBlank { user.id }, style = typography.title, color = colors.text)
                            user.email?.let { Text(it, style = typography.secondary, color = colors.textMuted) }
                            Text("${user.role} · ${state.baseUrl}", style = typography.meta, color = colors.textFaint, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        }
                        AviaryIconButton(AviaryIconKind.EDIT, "edit display name", { editName = true }, size = 36.dp, iconSize = 16.dp)
                    }
                    val facts = mutableListOf<String>()
                    facts += "${entries.size} conversation${if (entries.size == 1) "" else "s"}"
                    facts += "$openCount open"
                    if (closedCount > 0) facts += "$closedCount closed"
                    if (state.notesAvailable) facts += "${state.notes.size} note${if (state.notes.size == 1) "" else "s"}"
                    lastActive?.takeIf { it.isNotBlank() }?.let { facts += "last active $it" }
                    Text(facts.joinToString(" · "), style = typography.secondary, color = colors.textMuted)
                }

                SearchField(value = query, onValueChange = { query = it }, placeholder = "search your conversations…")
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    AviaryIcon(AviaryIconKind.NOTE, size = 13.dp, tint = colors.textFaint)
                    Text("Your private notes stay on the rail's notes shelf.", style = typography.meta, color = colors.textFaint)
                }

                if (shown.isEmpty()) {
                    EmptyState(
                        if (entries.isEmpty()) "No conversations yet" else "No conversations match",
                        if (entries.isEmpty()) "Chats you start with agents will appear here." else "Try a different search.",
                    )
                } else {
                    for (entry in shown) {
                        UserSessionCard(state, entry, now)
                    }
                }
            }
        }
    }

    if (editName) {
        RenameDialog(
            title = "display name",
            initial = user?.name.orEmpty(),
            placeholder = "Your name",
            onDismiss = { editName = false },
            onSave = { value ->
                state.renameSelf(value) { error -> if (error == null) editName = false }
            },
        )
    }
}

@Composable
private fun UserSessionCard(state: AppState, entry: UserEntry, now: Long) {
    val colors = LocalAviaryColors.current
    val typography = LocalAviaryTypography.current
    val status = sessionStatusOf(entry.session, now)
    val closed = isClosedSession(entry.session)
    val time = formatAge(entry.session.updatedAt ?: entry.session.createdAt, now)
    val snippet = entry.session.preview?.takeIf { it.isNotBlank() }
        ?: entry.session.items.lastOrNull { it.role == "assistant" && it.text.isNotBlank() }?.text?.take(140)
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(12.dp))
            .background(colors.surface1)
            .border(1.dp, colors.border, RoundedCornerShape(12.dp))
            .clickable { state.selectSession(entry.agent.id, entry.runtime.id, entry.session.id) }
            .padding(12.dp),
        horizontalArrangement = Arrangement.spacedBy(10.dp),
        verticalAlignment = Alignment.Top,
    ) {
        AgentAvatar(entry.agent, size = 32.dp)
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(
                    displayTitle(entry.session.title),
                    style = typography.body.copy(fontWeight = FontWeight.SemiBold),
                    color = if (closed) colors.textMuted else colors.text,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
                if (!closed) StatusText(status.label, status.tone) else Text("closed", style = typography.meta, color = colors.textFaint)
            }
            if (!snippet.isNullOrBlank()) {
                Text(snippet, style = typography.secondary, color = colors.textMuted, maxLines = 2, overflow = TextOverflow.Ellipsis)
            }
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(entry.agent.name.ifBlank { entry.agent.id }, style = typography.meta, color = colors.textFaint)
                if (time.isNotBlank()) Text("· $time", style = typography.meta, color = colors.textFaint)
            }
        }
    }
}
