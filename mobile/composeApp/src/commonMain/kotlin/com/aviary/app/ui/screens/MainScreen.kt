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
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Text
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.ExperimentalComposeUiApi
import androidx.compose.ui.backhandler.BackHandler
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
import com.aviary.app.domain.noteScope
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
import com.aviary.app.ui.components.SearchField
import com.aviary.app.ui.components.StatusText
import com.aviary.app.ui.components.Tag
import com.aviary.app.ui.components.UnreadPill
import com.aviary.app.ui.components.shortTime
import com.aviary.app.ui.components.toneColor
import com.aviary.app.ui.theme.LocalAviaryColors
import com.aviary.app.ui.theme.LocalAviaryTypography

@OptIn(ExperimentalComposeUiApi::class)
@Composable
fun MainScreen(state: AppState) {
    val colors = LocalAviaryColors.current
    BoxWithConstraints(Modifier.fillMaxSize().background(colors.surface0)) {
        val wide = maxWidth >= 760.dp
        androidx.compose.runtime.LaunchedEffect(wide) { state.wideLayout = wide }
        val backEnabled = state.page != MainPage.CONVERSATION || (!wide && !state.phoneTree)
        BackHandler(enabled = backEnabled) {
            when (state.page) {
                MainPage.SETTINGS -> state.closeSettings()
                MainPage.AGENT, MainPage.YOU -> state.closePage()
                MainPage.CONVERSATION -> state.showTree()
            }
        }
        if (wide) {
            Row(Modifier.fillMaxSize()) {
                RailPane(state, Modifier.width(330.dp).fillMaxHeight())
                Box(Modifier.width(1.dp).fillMaxHeight().background(colors.border))
                Box(Modifier.weight(1f).fillMaxHeight()) {
                    when (state.page) {
                        MainPage.SETTINGS -> SettingsScreen(state, onBack = { state.closeSettings() })
                        MainPage.AGENT -> AgentPageScreen(state, onBack = { state.closePage() })
                        MainPage.YOU -> UserPageScreen(state, onBack = { state.closePage() })
                        MainPage.CONVERSATION -> ConversationOrEmpty(state, wide = true, onBack = null)
                    }
                }
            }
        } else {
            when (state.page) {
                MainPage.SETTINGS -> SettingsScreen(state, onBack = { state.closeSettings() })
                MainPage.AGENT -> AgentPageScreen(state, onBack = { state.closePage() })
                MainPage.YOU -> UserPageScreen(state, onBack = { state.closePage() })
                MainPage.CONVERSATION -> {
                    if (state.phoneTree) RailPane(state, Modifier.fillMaxSize())
                    else ConversationOrEmpty(state, wide = false, onBack = { state.showTree() })
                }
            }
        }
        // Dismissible overlays sit over the top edge rather than shifting the layout.
        Column(
            modifier = Modifier.align(Alignment.TopCenter).padding(top = 8.dp, start = 16.dp, end = 16.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            val error = state.errorBanner
            if (!error.isNullOrBlank()) {
                Row(
                    modifier = Modifier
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
            val notice = state.foregroundNotice
            if (notice != null) {
                Row(
                    modifier = Modifier
                        .clip(RoundedCornerShape(10.dp))
                        .background(colors.surface2)
                        .border(1.dp, colors.borderStrong, RoundedCornerShape(10.dp))
                        .clickable { state.openForegroundNotice() }
                        .padding(start = 12.dp, top = 6.dp, bottom = 6.dp, end = 4.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    AviaryIcon(AviaryIconKind.DOT, size = 10.dp, tint = colors.newDot)
                    Text(notice.text, style = LocalAviaryTypography.current.secondary, color = colors.text, modifier = Modifier.weight(1f, fill = false))
                    AviaryIconButton(AviaryIconKind.CLOSE, "dismiss notification", { state.dismissForegroundNotice() }, size = 30.dp, iconSize = 14.dp)
                }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun RailPane(state: AppState, modifier: Modifier = Modifier) {
    val colors = LocalAviaryColors.current
    val typography = LocalAviaryTypography.current
    val now = remember(state.sessionsByRuntime, state.agents) { nowMillis() }
    val visibleAgents = state.agents.filter { it.id !in state.hiddenAgents }
    var query by remember { mutableStateOf("") }
    var tagFilter by remember { mutableStateOf<String?>(null) }
    var showClosedNotes by remember { mutableStateOf(false) }
    val q = query.trim().lowercase()
    val allTags = remember(state.agents, state.sessionsByRuntime, state.notes) {
        val seen = LinkedHashMap<String, String>()
        fun add(values: List<String>?) {
            for (value in values.orEmpty()) {
                val clean = value.trim()
                if (clean.isNotEmpty() && !seen.containsKey(clean.lowercase())) seen[clean.lowercase()] = clean
            }
        }
        state.agents.forEach { add(it.tags) }
        state.sessionsByRuntime.values.forEach { rows -> rows.forEach { add(it.tags) } }
        state.notes.forEach { add(it.tags) }
        seen.values.sortedBy { it.lowercase() }
    }
    fun agentTextMatch(agent: com.aviary.app.model.Agent): Boolean =
        q.isNotEmpty() && (
            agent.name.lowercase().contains(q) || agent.id.lowercase().contains(q) ||
                agent.tags.orEmpty().any { it.lowercase().contains(q) }
            )
    fun tagOk(agent: com.aviary.app.model.Agent, session: com.aviary.app.model.Session): Boolean {
        val wanted = tagFilter ?: return true
        return agent.tags.orEmpty().any { it.equals(wanted, ignoreCase = true) } ||
            session.tags.orEmpty().any { it.equals(wanted, ignoreCase = true) }
    }
    fun sessionMatch(agent: com.aviary.app.model.Agent, runtimeId: String, session: com.aviary.app.model.Session): Boolean {
        if (!tagOk(agent, session)) return false
        if (q.isEmpty() || agentTextMatch(agent)) return true
        val model = com.aviary.app.domain.currentModel(session) ?: session.model
        return listOf(
            displayTitle(session.title),
            session.status.orEmpty(),
            session.preview.orEmpty(),
            session.tags.orEmpty().joinToString(" "),
            model?.let { "${it.provider}/${it.model}" }.orEmpty(),
            runtimeId,
        ).joinToString(" ").lowercase().contains(q)
    }
    fun noteMatch(note: com.aviary.app.model.Session): Boolean {
        if (tagFilter != null && note.tags.orEmpty().none { it.equals(tagFilter, ignoreCase = true) }) return false
        if (q.isEmpty()) return true
        return listOf(
            state.noteSummaryTitle(note),
            note.preview.orEmpty(),
            note.tags.orEmpty().joinToString(" "),
        ).joinToString(" ").lowercase().contains(q)
    }
    val pinnedEntries = buildList {
        for (scope in state.preferences.pinnedSessions.orEmpty()) {
            if (scope.startsWith("note:notes|")) {
                val noteId = scope.substringAfter('|')
                val note = state.notes.firstOrNull { it.id == noteId } ?: continue
                if (isClosedSession(note) || state.isHiddenSession("note:notes", note)) continue
                add(PinnedEntry(scope, null, null, note))
            } else {
                val runtimeKey = scope.substringBefore('|')
                val sessionId = scope.substringAfter('|', "")
                val agentId = runtimeKey.substringBefore('/')
                val runtimeId = runtimeKey.substringAfter('/', "")
                val agent = visibleAgents.firstOrNull { it.id == agentId } ?: continue
                val session = state.sessionsByRuntime[runtimeKey].orEmpty().firstOrNull { it.id == sessionId } ?: continue
                if (isClosedSession(session) || state.isHiddenSession(runtimeKey, session)) continue
                add(PinnedEntry(scope, agent, runtimeId, session))
            }
        }
    }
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
        Column(Modifier.fillMaxWidth().padding(start = 10.dp, end = 10.dp, top = 8.dp, bottom = 4.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            SearchField(value = query, onValueChange = { query = it }, placeholder = "search chats, notes, agents…")
            if (allTags.isNotEmpty()) {
                Row(
                    modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    for (tag in allTags) {
                        val on = tagFilter?.equals(tag, ignoreCase = true) == true
                        Box(
                            modifier = Modifier
                                .clip(RoundedCornerShape(6.dp))
                                .background(if (on) colors.tintAccent else colors.surface2)
                                .clickable { tagFilter = if (on) null else tag },
                        ) {
                            Text(
                                "#$tag",
                                style = typography.meta,
                                color = if (on) colors.accent else colors.textMuted,
                                modifier = Modifier.padding(horizontal = 7.dp, vertical = 3.dp),
                            )
                        }
                    }
                }
            }
        }
        PullToRefreshBox(
            isRefreshing = state.refreshing,
            onRefresh = { state.refreshAll() },
            modifier = Modifier.weight(1f).fillMaxWidth(),
        ) {
        LazyColumn(
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(bottom = 12.dp),
        ) {
            if (pinnedEntries.isNotEmpty()) {
                item(key = "pinned-shelf") {
                    PinnedShelf(state, pinnedEntries, now)
                }
            }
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
                val visibleNotes = state.notes
                    .filterNot { state.isHiddenSession("note:notes", it) }
                    .filter(::noteMatch)
                val openNotes = visibleNotes
                    .filterNot { isClosedSession(it) }
                    .sortedWith { a, b ->
                        val ap = state.isPinned(noteScope(a.id))
                        val bp = state.isPinned(noteScope(b.id))
                        if (ap != bp) return@sortedWith if (ap) -1 else 1
                        (b.updatedAt ?: b.createdAt).compareTo(a.updatedAt ?: a.createdAt)
                    }
                val closedNotes = visibleNotes
                    .filter { isClosedSession(it) }
                    .sortedByDescending { it.updatedAt ?: it.createdAt }
                if (visibleNotes.isEmpty() && q.isEmpty() && tagFilter == null) {
                    item(key = "notes-empty") {
                        Text(
                            "A private place for your own notes.",
                            style = typography.meta,
                            color = colors.textFaint,
                            modifier = Modifier.padding(horizontal = 14.dp, vertical = 4.dp),
                        )
                    }
                } else if (openNotes.isEmpty()) {
                    item(key = "notes-empty") {
                        Text(
                            "no open notes",
                            style = typography.meta,
                            color = colors.textFaint,
                            modifier = Modifier.padding(horizontal = 14.dp, vertical = 4.dp),
                        )
                    }
                } else {
                    items(openNotes, key = { "note-${it.id}" }) { note ->
                        NoteRow(state, note)
                    }
                }
                if (closedNotes.isNotEmpty()) {
                    item(key = "notes-closed-toggle") {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clickable { showClosedNotes = !showClosedNotes }
                                .padding(horizontal = 14.dp, vertical = 6.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            Text(
                                "closed (${closedNotes.size})",
                                style = typography.meta,
                                color = if (showClosedNotes) colors.text else colors.textMuted,
                                modifier = Modifier.weight(1f),
                            )
                            AviaryIcon(if (showClosedNotes) AviaryIconKind.BACK else AviaryIconKind.FORWARD, size = 11.dp, tint = colors.textFaint)
                        }
                    }
                }
                if (showClosedNotes && closedNotes.isNotEmpty()) {
                    items(closedNotes, key = { "note-${it.id}" }) { note ->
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
                val rows = agent.runtimes.flatMap { runtime ->
                    val runtimeKey = "${agent.id}/${runtime.id}"
                    val filtered = railSessions(mapOf(runtimeKey to state.agentSessions(agent.id, runtime.id)))[runtimeKey].orEmpty()
                        .filterNot { state.isHiddenSession(runtimeKey, it) }
                    filtered.map { runtime to it }
                }.filter { (runtime, session) -> sessionMatch(agent, runtime.id, session) }
                    .sortedWith { a, b ->
                        val ap = state.isPinned("${agent.id}/${a.first.id}|${a.second.id}")
                        val bp = state.isPinned("${agent.id}/${b.first.id}|${b.second.id}")
                        if (ap != bp) return@sortedWith if (ap) -1 else 1
                        val at = a.second.updatedAt ?: a.second.createdAt
                        val bt = b.second.updatedAt ?: b.second.createdAt
                        bt.compareTo(at)
                    }
                val filtering = q.isNotEmpty() || tagFilter != null
                val agentTagOk = tagFilter == null || agent.tags.orEmpty().any { it.equals(tagFilter, ignoreCase = true) }
                if (filtering && rows.isEmpty() && !agentTagOk && !agentTextMatch(agent)) continue
                item(key = "agent-${agent.id}") {
                    AgentHeaderRow(state, agent, status.label, status.tone, attention)
                }
                if (rows.isEmpty()) {
                    item(key = "empty-${agent.id}") {
                        Text(
                            if (filtering) "no matching chats" else "no open chats",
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
        }
        Box(Modifier.fillMaxWidth().height(1.dp).background(colors.border))
        val user = state.me?.user
        Row(
            modifier = Modifier.fillMaxWidth().height(58.dp).padding(horizontal = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            if (user != null) {
                Row(
                    modifier = Modifier.weight(1f).clip(RoundedCornerShape(8.dp)).clickable { state.openUserPage() }.padding(4.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    Avatar(user.name.ifBlank { user.id }, user.id, size = 30.dp)
                    Column(Modifier.weight(1f)) {
                        Text(user.name.ifBlank { user.id }, style = typography.label, color = colors.text, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        Text(user.role, style = typography.meta, color = colors.textFaint)
                    }
                }
            } else {
                Spacer(Modifier.weight(1f))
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
    val scope = noteScope(note.id)
    val closed = isClosedSession(note)
    val sensitive = if (state.preferences.privacyMode != "public") {
        sensitiveLabel(scope, note.tags, state.preferences.sessionSensitivity)
    } else null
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
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(5.dp)) {
                Text(
                    state.noteSummaryTitle(note),
                    style = typography.body,
                    color = if (closed) colors.textMuted else colors.text,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f, fill = false),
                )
                if (state.isPinned(scope)) AviaryIcon(AviaryIconKind.PIN, size = 11.dp, tint = colors.textFaint)
                if (closed) Text("closed", style = typography.meta, color = colors.textFaint)
            }
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(5.dp)) {
                val preview = note.preview?.takeIf { it.isNotBlank() }
                Text(
                    preview ?: "note to self",
                    style = typography.meta,
                    color = colors.textFaint,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f, fill = false),
                )
                if (sensitive != null) {
                    AviaryIcon(AviaryIconKind.LOCK, size = 10.dp, tint = colors.privateTint)
                    Text(sensitive, style = typography.meta, color = colors.privateTint, maxLines = 1)
                }
            }
        }
        shortTime(note.updatedAt ?: note.createdAt).takeIf { it.isNotEmpty() }?.let {
            Text(it, style = typography.meta, color = colors.textFaint)
        }
    }
}

private data class PinnedEntry(
    val scope: String,
    val agent: com.aviary.app.model.Agent?,
    val runtimeId: String?,
    val session: com.aviary.app.model.Session,
)

@Composable
private fun PinnedShelf(state: AppState, entries: List<PinnedEntry>, now: Long) {
    val colors = LocalAviaryColors.current
    val typography = LocalAviaryTypography.current
    Column(Modifier.fillMaxWidth().padding(top = 8.dp, bottom = 4.dp)) {
        Row(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(5.dp),
        ) {
            AviaryIcon(AviaryIconKind.PIN, size = 11.dp, tint = colors.textFaint)
            Text("pinned", style = typography.meta.copy(fontWeight = FontWeight.Medium), color = colors.textFaint)
        }
        for (entry in entries) {
            val note = entry.agent == null
            val selected = if (note) {
                state.selectedNoteId == entry.session.id && !state.phoneTree
            } else {
                state.selectedNoteId == null && state.selectedAgentId == entry.agent?.id &&
                    state.selectedSessionId == entry.session.id && !state.phoneTree
            }
            val title = if (note) state.noteSummaryTitle(entry.session) else displayTitle(entry.session.title)
            val subtitle = if (note) "note to self" else (entry.agent?.name?.ifBlank { entry.agent.id } ?: "agent")
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 6.dp, vertical = 1.dp)
                    .clip(RoundedCornerShape(8.dp))
                    .background(if (selected) colors.fillSelected else Color.Transparent)
                    .clickable {
                        if (note) {
                            state.selectNote(entry.session.id)
                        } else {
                            entry.agent?.let { agent -> state.selectSession(agent.id, entry.runtimeId.orEmpty(), entry.session.id) }
                        }
                    }
                    .padding(horizontal = 8.dp, vertical = 6.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                if (entry.agent != null) {
                    AgentAvatar(entry.agent, size = 26.dp)
                } else {
                    Box(
                        modifier = Modifier.size(26.dp).clip(CircleShape).background(colors.surface2),
                        contentAlignment = Alignment.Center,
                    ) {
                        AviaryIcon(AviaryIconKind.NOTE, size = 13.dp, tint = colors.textMuted)
                    }
                }
                Column(Modifier.weight(1f)) {
                    Text(title, style = typography.body, color = colors.text, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Text(subtitle, style = typography.meta, color = colors.textFaint, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
                AviaryIconButton(
                    AviaryIconKind.PIN,
                    "unpin $title",
                    { state.togglePinnedScope(entry.scope) },
                    size = 28.dp,
                    iconSize = 12.dp,
                    tint = colors.textMuted,
                )
            }
        }
        Box(Modifier.fillMaxWidth().padding(top = 6.dp, bottom = 4.dp).height(1.dp).background(colors.border))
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
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(start = 6.dp, end = 6.dp, top = 8.dp)
            .clip(RoundedCornerShape(8.dp))
            .clickable { state.openAgentPage(agent.id) }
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
            if (state.isPinned(scopeKey)) {
                AviaryIcon(AviaryIconKind.PIN, size = 12.dp, tint = colors.textFaint)
            }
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
