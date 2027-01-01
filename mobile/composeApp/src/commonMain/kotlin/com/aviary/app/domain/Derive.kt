// Pure derivations from the web client (src/lib/derive.ts): ordering, status, attention, transcript
// merging and the agent's stable avatar hue. The native UI consumes these instead of inventing its
// own rules, so the two clients agree about what a session is doing.

package com.aviary.app.domain

import com.aviary.app.model.Agent
import com.aviary.app.model.ModelRef
import com.aviary.app.model.Runtime
import com.aviary.app.model.Session
import com.aviary.app.model.SessionItem
import com.aviary.app.model.TaskProgress
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToLong

const val NOTE_RUNTIME_KEY = "note:notes"

/** The scope key a note shares with the web/Mac client for pins, colour, tabs and sensitivity. */
fun noteScope(noteId: String): String = "$NOTE_RUNTIME_KEY|$noteId"

const val TURN_TAIL_GRACE_MS = 15_000L
const val LOCAL_LINE_LIFETIME_MS = 10 * 60_000L
private const val SAME_LINE_WINDOW_MS = 2 * 60_000L

enum class StatusTone(val css: String) {
    FOCUSING("is-focusing"),
    RUNNING("is-running"),
    WORKING("is-working"),
    ATTENTION("is-attention"),
    IDLE("is-idle"),
    OFFLINE("is-offline"),
    DONE("is-done"),
}

data class SessionStatus(val label: String, val tone: StatusTone)

enum class SessionKind { USER, A2A, DREAMING, TASK, SYSTEM }

data class AgentStatus(val label: String, val tone: StatusTone)

data class AgentOverview(
    val online: Boolean = false,
    val running: Int = 0,
    val focusing: Int = 0,
    val working: Int = 0,
    val attention: Int = 0,
    val open: Int = 0,
    val closed: Int = 0,
    val lastActive: String? = null,
)

data class ComposerState(val enabled: Boolean, val reason: String? = null)

data class ToolEntry(val call: SessionItem, val result: SessionItem? = null)

private val CLOSED_STATUS = setOf(
    "done", "complete", "completed", "succeeded", "success", "failed",
    "cancelled", "canceled", "closed", "archived", "expired",
)

fun deriveModelHistory(items: List<SessionItem>): List<Pair<ModelRef, String>> {
    val out = mutableListOf<Pair<ModelRef, String>>()
    for (item in items) {
        val model = item.servedBy ?: continue
        val last = out.lastOrNull()?.first
        if (last == null || last.provider != model.provider || last.model != model.model) out += model to item.at
    }
    return out
}

fun currentModel(session: Session): ModelRef? =
    deriveModelHistory(session.items).lastOrNull()?.first ?: session.model

fun sortSessions(sessions: List<Session>): List<Session> {
    fun at(s: Session): String = s.updatedAt ?: s.createdAt.ifEmpty { s.asOf }
    return sessions.sortedWith { a, b ->
        if (a.primary != b.primary) return@sortedWith if (a.primary) -1 else 1
        val byTime = at(b).compareTo(at(a))
        if (byTime != 0) byTime else a.id.compareTo(b.id)
    }
}

fun newestStamp(sessions: List<Session>): String? {
    var newest: String? = null
    fun take(at: String?) {
        val stamp = IsoTime.stamp(at) ?: return
        if (newest == null || stamp > newest!!) newest = stamp
    }
    for (session in sessions) {
        take(session.updatedAt ?: session.createdAt)
        session.progress?.forEach { take(it.updatedAt) }
    }
    return newest
}

fun mergeChangedRows(current: List<Session>, changed: List<Session>): List<Session> {
    if (changed.isEmpty()) return current
    val byId = LinkedHashMap<String, Session>()
    for (row in current) byId[row.id] = row
    for (row in changed) byId[row.id] = row
    return byId.values.toList()
}

fun railSessions(sessions: Map<String, List<Session>>): Map<String, List<Session>> =
    sessions.mapValues { (_, list) ->
        list.filter { session ->
            session.surface !in setOf("feishu", "other", "dreaming", "a2a") && !isClosedSession(session)
        }
    }

fun pickSelection(
    agents: List<Agent>,
    sessions: Map<String, List<Session>>,
    saved: com.aviary.app.model.SessionSelection?,
): com.aviary.app.model.SessionSelection? {
    if (saved == null || saved.agentId.isBlank()) return null
    val agent = agents.firstOrNull { it.id == saved.agentId } ?: return null
    val runtime = agent.runtimes.firstOrNull { it.id == saved.runtimeId } ?: agent.runtimes.firstOrNull() ?: return null
    val list = sessions["${agent.id}/${runtime.id}"] ?: emptyList()
    val chosen = list.firstOrNull { it.id == saved.sessionId } ?: sortSessions(list).firstOrNull()
    return com.aviary.app.model.SessionSelection(agent.id, runtime.id, chosen?.id)
}

fun needsAttention(session: Session, nowMs: Long = nowMillis()): Boolean {
    if (session.lastError != null) return true
    if (session.approvals.isNotEmpty()) return true
    val until = IsoTime.parseMillis(session.waitingOn?.until)
    return until != null && until < nowMs
}

fun attentionCount(sessions: List<Session>, nowMs: Long = nowMillis()): Int =
    sessions.count { !isClosedSession(it) && needsAttention(it, nowMs) }

fun isClosedSession(session: Session): Boolean =
    session.closed == true || (session.status?.lowercase()?.let { it in CLOSED_STATUS } == true)

fun isStale(asOf: String, nowMs: Long = nowMillis(), thresholdSec: Long = 60): Boolean {
    val at = IsoTime.parseMillis(asOf) ?: return true
    return (nowMs - at) / 1000.0 > thresholdSec
}

fun formatAge(asOf: String, nowMs: Long = nowMillis()): String {
    val at = IsoTime.parseMillis(asOf) ?: return ""
    val sec = max(0, ((nowMs - at) / 1000.0).toLong())
    return when {
        sec < 60 -> "${sec}s ago"
        sec < 3600 -> "${(sec / 60.0).toLong()}m ago"
        sec < 86_400 -> "${(sec / 3600.0).toLong()}h ago"
        sec < 604_800 -> "${(sec / 86_400.0).toLong()}d ago"
        sec < 2_592_000 -> "${(sec / 604_800.0).toLong()}w ago"
        sec < 31_536_000 -> "${(sec / 2_592_000.0).toLong()}mo ago"
        else -> "${(sec / 31_536_000.0).toLong()}y ago"
    }
}

/** A schedule's next occurrence as a short wait: "in 5m", "in 3h", or "due" once past. */
fun formatNext(at: String?, nowMs: Long = nowMillis()): String {
    val whenMs = IsoTime.parseMillis(at) ?: return ""
    val ms = whenMs - nowMs
    if (ms <= 0) return "due"
    val sec = max(1.0, (ms / 1000.0).roundToLong().toDouble())
    return when {
        sec < 60 -> "in ${sec.toLong()}s"
        sec < 3600 -> "in ${(sec / 60.0).roundToLong()}m"
        sec < 86_400 -> "in ${(sec / 3600.0).roundToLong()}h"
        sec < 604_800 -> "in ${(sec / 86_400.0).roundToLong()}d"
        else -> "in ${(sec / 604_800.0).roundToLong()}w"
    }
}

fun sessionStatusLabel(status: String?): String {
    if (status.isNullOrBlank()) return ""
    return if (status.lowercase() == "running") "thinking" else status
}

fun sessionStatusTone(status: String?): StatusTone = when (status?.lowercase()) {
    "running" -> StatusTone.RUNNING
    "failed", "error" -> StatusTone.OFFLINE
    "needs_input", "needs-attention", "needs_attention" -> StatusTone.ATTENTION
    "done", "complete", "completed", "succeeded", "success" -> StatusTone.DONE
    else -> StatusTone.IDLE
}

fun turnInProgress(session: Session, nowMs: Long = nowMillis()): Boolean {
    if (session.focusing == true) return false
    val status = session.status?.lowercase() ?: ""
    if (status == "running") return true
    if (status.isNotEmpty() && status != "idle") return false
    var index = session.items.lastIndex
    while (index >= 0 && isLocalLine(session.items[index])) index -= 1
    val last = session.items.getOrNull(index) ?: return false
    if (last.undelivered == true) return false
    if (last.role != "user" && last.role != "tool") return false
    val at = IsoTime.parseMillis(last.at) ?: return false
    val age = nowMs - at
    return age in 0 until TURN_TAIL_GRACE_MS
}

fun sessionStatusOf(session: Session, nowMs: Long = nowMillis()): SessionStatus {
    if (session.focusing == true) return SessionStatus("focusing", StatusTone.FOCUSING)
    if (turnInProgress(session, nowMs)) return SessionStatus("thinking", StatusTone.RUNNING)
    val status = session.status?.lowercase() ?: ""
    if (hasActiveProgress(session.progress) && (status.isEmpty() || status == "idle")) {
        return SessionStatus("working", StatusTone.WORKING)
    }
    return SessionStatus(sessionStatusLabel(session.status), sessionStatusTone(session.status))
}

fun agentStatusOf(overview: AgentOverview): AgentStatus = when {
    !overview.online -> AgentStatus("unreachable", StatusTone.OFFLINE)
    overview.focusing > 0 -> AgentStatus("focusing", StatusTone.FOCUSING)
    overview.running > 0 -> AgentStatus("thinking", StatusTone.RUNNING)
    overview.attention > 0 -> AgentStatus("needs attention", StatusTone.ATTENTION)
    overview.working > 0 -> AgentStatus("working", StatusTone.WORKING)
    else -> AgentStatus("idle", StatusTone.IDLE)
}

fun agentOverview(agent: Agent, sessions: List<Session>, nowMs: Long = nowMillis()): AgentOverview {
    val closed = sessions.count(::isClosedSession)
    var last = ""
    for (session in sessions) {
        val at = session.updatedAt ?: session.createdAt
        if (at > last) last = at
    }
    val active = sessions.filter { !isClosedSession(it) }
    val states = active.map { sessionStatusOf(it, nowMs) }
    return AgentOverview(
        online = agent.runtimes.any { it.reachable },
        running = states.count { it.label == "thinking" },
        focusing = states.count { it.label == "focusing" },
        working = states.count { it.label == "working" },
        attention = attentionCount(active, nowMs),
        open = sessions.size - closed,
        closed = closed,
        lastActive = last.takeIf { it.isNotEmpty() }?.let { formatAge(it, nowMs) },
    )
}

fun agentStatus(agent: Agent, sessions: List<Session>, nowMs: Long = nowMillis()): AgentStatus =
    agentStatusOf(agentOverview(agent, sessions, nowMs))

fun sessionKind(session: Session): SessionKind = when {
    session.surface == "dreaming" -> SessionKind.DREAMING
    session.surface == "a2a" -> SessionKind.A2A
    session.surface == "other" -> SessionKind.SYSTEM
    session.origin == "task" -> SessionKind.TASK
    else -> SessionKind.USER
}

fun toolLine(item: SessionItem): String {
    val tool = item.tool ?: return item.text
    val state = if (tool.state == "start") "running" else "done"
    return "${tool.name} · $state" + (tool.summary?.takeIf { it.isNotBlank() }?.let { " — $it" } ?: "")
}

fun pairToolCalls(items: List<SessionItem>): List<ToolEntry> {
    val entries = mutableListOf<ToolEntry>()
    val waiting = ArrayDeque<SessionItem>()
    for (item in items) {
        if (item.tool?.state == "start") {
            waiting.addLast(item)
            continue
        }
        val call = waiting.removeFirstOrNull()
        entries += if (call != null) ToolEntry(call, item) else ToolEntry(item)
    }
    while (waiting.isNotEmpty()) entries += ToolEntry(waiting.removeFirst())
    return entries
}

fun composerState(session: Session): ComposerState {
    if (!session.acceptsTurns) {
        val reason = when {
            session.origin == "task" -> "this is a task — it reports outcomes, it does not take messages"
            session.surface == "dreaming" -> "the nightly dream lane — its report is read-only here"
            session.surface == "a2a" -> "agent-to-agent — this conversation is read-only here"
            session.surface == "feishu" -> "this conversation belongs to Feishu — it is read-only in Aviary"
            session.surface == "other" -> "this session was not started in Aviary — it is read-only here"
            else -> "this session is read-only here"
        }
        return ComposerState(false, reason)
    }
    session.lease?.let { return ComposerState(false, "held by ${it.holder} since ${it.since}") }
    return ComposerState(true)
}

fun runtimeBlockReason(runtime: Runtime?): String? {
    if (runtime == null) return null
    if (!runtime.reachable) return "${runtime.kind} on ${runtime.host} is unreachable — nothing here is live"
    if (runtime.capabilities.send == false) {
        return "${runtime.kind} on ${runtime.host} is read-only from here — nothing can be sent"
    }
    return null
}

fun isLocalLine(item: SessionItem): Boolean = item.id.startsWith("local-")

fun displayTitle(title: String?): String = title?.trim()?.takeIf { it.isNotEmpty() } ?: "(untitled session)"

private fun itemTime(item: SessionItem): Long = IsoTime.parseMillis(item.at) ?: Long.MAX_VALUE

fun orderTranscript(items: List<SessionItem>): List<SessionItem> {
    var ordered = true
    for (index in 1 until items.size) {
        if (itemTime(items[index]) < itemTime(items[index - 1])) {
            ordered = false
            break
        }
    }
    if (ordered) return items
    return items.mapIndexed { index, item -> Triple(index, itemTime(item), item) }
        .sortedWith { a, b -> if (a.second == b.second) a.first.compareTo(b.first) else a.second.compareTo(b.second) }
        .map { it.third }
}

fun mergeTranscript(older: List<SessionItem>, newer: List<SessionItem>): List<SessionItem> {
    if (older.isEmpty()) return orderTranscript(newer)
    if (newer.isEmpty()) return orderTranscript(older)
    val out = older.toMutableList()
    val index = out.mapIndexed { i, item -> item.id to i }.toMap().toMutableMap()
    for (item in newer) {
        val at = index[item.id]
        if (at == null) {
            index[item.id] = out.size
            out += item
        } else {
            out[at] = item
        }
    }
    return orderTranscript(out)
}

fun mergeLocalItems(fetched: List<SessionItem>, local: List<SessionItem>, nowMs: Long = nowMillis()): List<SessionItem> {
    if (local.isEmpty()) return fetched
    val claimed = mutableSetOf<Int>()
    val dropped = mutableSetOf<Int>()
    val ordered = local.mapIndexed { index, line -> line to index }
        .sortedWith { a, b ->
            val ua = if (a.first.undelivered == true) 1 else 0
            val ub = if (b.first.undelivered == true) 1 else 0
            if (ua != ub) ua.compareTo(ub)
            else (IsoTime.parseMillis(b.first.at) ?: 0L).compareTo(IsoTime.parseMillis(a.first.at) ?: 0L)
        }
    for ((line, index) in ordered) {
        val at = IsoTime.parseMillis(line.at) ?: nowMs
        if (line.undelivered != true && nowMs - at >= LOCAL_LINE_LIFETIME_MS) {
            dropped += index
            continue
        }
        val words = line.text.trim()
        val hasMedia = line.attachments?.any { it.kind != "ui" } == true
        val matchWindow = if (hasMedia) LOCAL_LINE_LIFETIME_MS else SAME_LINE_WINDOW_MS
        val needsMedia = words.isEmpty() && hasMedia
        var match = -1
        for ((fetchedIndex, fetchedItem) in fetched.withIndex()) {
            if (fetchedIndex in claimed || fetchedItem.role != "user") continue
            val matchesText = if (needsMedia) {
                val fetchedKinds = fetchedItem.attachments?.filter { it.kind != "ui" }?.map { it.kind }?.sorted() ?: emptyList()
                val localKinds = line.attachments?.filter { it.kind != "ui" }?.map { it.kind }?.sorted() ?: emptyList()
                localKinds.isNotEmpty() && localKinds == fetchedKinds
            } else {
                fetchedItem.text.trim() == words
            }
            if (!matchesText) continue
            val fetchedAt = IsoTime.parseMillis(fetchedItem.at) ?: 0L
            if (kotlin.math.abs(fetchedAt - at) >= matchWindow) continue
            if (line.undelivered == true && fetchedAt < at - 5_000) continue
            match = fetchedIndex
            break
        }
        if (match >= 0) {
            claimed += match
            dropped += index
        }
    }
    val keep = local.filterIndexed { index, _ -> index !in dropped }
    return if (keep.isNotEmpty()) fetched + keep else fetched
}

fun initialsOf(name: String): String {
    val words = name.trim().split(Regex("\\s+")).filter { it.isNotEmpty() }
    if (words.isEmpty()) return "?"
    val first = words.first().firstOrNull()?.toString() ?: ""
    val last = if (words.size > 1) words.last().firstOrNull()?.toString() ?: "" else ""
    return (first + last).uppercase()
}

const val AVATAR_HUES = 24

fun avatarHue(id: String): Int {
    var hash = 0x811c9dc5.toInt()
    for (ch in id) {
        hash = hash xor ch.code
        hash *= 0x01000193
    }
    return (((hash.toUInt() shr 16) % AVATAR_HUES.toUInt()).toInt()) * (360 / AVATAR_HUES)
}

fun formatTokens(n: Long): String = when {
    n >= 1_000_000 -> {
        val whole = n / 1_000_000
        val rem = n % 1_000_000
        if (rem == 0L) "${whole}M" else "${whole}.${(rem / 100_000)}M"
    }
    n >= 1_000 -> "${(n + 500) / 1000}k"
    else -> n.toString()
}

fun contextRatio(used: Long, window: Long): Float {
    if (window <= 0) return 0f
    return min(1f, max(0f, used.toFloat() / window.toFloat()))
}
