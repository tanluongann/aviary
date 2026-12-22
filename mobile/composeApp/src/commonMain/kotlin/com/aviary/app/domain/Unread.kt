// Unread is derived, never stored as a flag (the Kotlin port of src/lib/unread.ts). The mark is how
// far this person has read, compared against the harness's own timestamps.

package com.aviary.app.domain

import com.aviary.app.model.ReadMark
import com.aviary.app.model.ReadMarks
import com.aviary.app.model.Session
import com.aviary.app.model.SessionItem
import kotlin.math.max

data class Unread(val fresh: Boolean, val count: Int)

val NOTHING = Unread(false, 0)
const val UNREAD_CAP = 99
const val READ_MAX_AGE_MS = 45L * 24 * 60 * 60 * 1000
const val READS_MAX = 500

fun readKey(agentId: String, runtimeId: String, sessionId: String): String = "$agentId/$runtimeId|$sessionId"

fun stamp(value: String?): String? = IsoTime.stamp(value)

fun laterStamp(a: String?, b: String?): String? = when {
    a == null -> b
    b == null -> a
    else -> if (a > b) a else b
}

fun unreadTracked(session: Session): Boolean = session.acceptsTurns && session.origin != "task"

fun baselineMark(session: Session): ReadMark? {
    val u = stamp(session.updatedAt) ?: return null
    return ReadMark(u = u)
}

fun lastLine(items: List<SessionItem>): SessionItem? {
    val ordered = orderTranscript(items)
    for (index in ordered.indices.reversed()) {
        val item = ordered[index]
        if (!isLocalLine(item) && stamp(item.at) != null) return item
    }
    return null
}

fun advanceMark(prev: ReadMark?, next: ReadMark): ReadMark {
    val nextAt = stamp(next.at)
    val nextU = stamp(next.u)
    if (prev == null) {
        return ReadMark(
            id = next.id?.takeIf { it.isNotEmpty() },
            at = nextAt,
            u = nextU,
        )
    }
    val prevAt = stamp(prev.at)
    val prevU = stamp(prev.u)
    var id: String? = null
    var at: String? = null
    if (nextAt != null && (prevAt == null || nextAt >= prevAt)) {
        id = next.id ?: if (nextAt == prevAt) prev.id else null
        at = nextAt
    } else if (prevAt != null) {
        id = prev.id
        at = prevAt
    }
    val u = laterStamp(prevU, nextU)
    return ReadMark(id = id?.takeIf { it.isNotEmpty() }, at = at, u = u)
}

fun mergeMarks(local: ReadMarks, incoming: ReadMarks): ReadMarks {
    val out = LinkedHashMap(local)
    for ((key, mark) in incoming) out[key] = advanceMark(out[key], mark)
    return out
}

fun sameMark(a: ReadMark?, b: ReadMark?): Boolean {
    if (a == null || b == null) return a == b
    return a.id == b.id && a.at == b.at && a.u == b.u
}

fun sameMarks(a: ReadMarks, b: ReadMarks): Boolean {
    if (a.size != b.size) return false
    return a.all { (key, mark) -> b[key]?.let { sameMark(mark, it) } == true }
}

fun movedSince(session: Session, mark: ReadMark?, covered: String? = null): Boolean {
    val now = stamp(session.updatedAt) ?: return false
    val seen = laterStamp(stamp(mark?.u), stamp(covered)) ?: return false
    return now > seen
}

fun newMessages(items: List<SessionItem>, mark: ReadMark): Int {
    val lines = orderTranscript(items).filter { !isLocalLine(it) }
    val index = if (!mark.id.isNullOrEmpty()) lines.indexOfFirst { it.id == mark.id } else -1
    val since = if (index >= 0) null else stamp(mark.at) ?: stamp(mark.u)
    var count = 0
    for (i in (if (index >= 0) index + 1 else 0) until lines.size) {
        val item = lines[i]
        if (item.role != "assistant") continue
        if (since != null && !((stamp(item.at) ?: "") > since)) continue
        count += 1
    }
    return count
}

fun unreadOf(session: Session, mark: ReadMark?, items: List<SessionItem>? = null): Unread {
    if (mark == null) return NOTHING
    val moved = movedSince(session, mark)
    val count = if (items != null) newMessages(items, mark) else 0
    if (!moved && count == 0) return NOTHING
    return Unread(true, count)
}

fun totalOf(states: Iterable<Unread>): Unread {
    var fresh = false
    var count = 0
    for (state in states) {
        if (!state.fresh) continue
        fresh = true
        count += state.count
    }
    return if (fresh) Unread(true, count) else NOTHING
}

fun unreadLabel(count: Int): String = if (count > UNREAD_CAP) "$UNREAD_CAP+" else count.toString()

private fun touched(mark: ReadMark): Long? {
    val last = laterStamp(stamp(mark.u), stamp(mark.at)) ?: return null
    return IsoTime.parseMillis(last)
}

fun pruneMarks(
    marks: ReadMarks,
    nowMs: Long = nowMillis(),
    maxAgeMs: Long = READ_MAX_AGE_MS,
    max: Int = READS_MAX,
): ReadMarks {
    return marks.entries
        .mapNotNull { (key, mark) -> touched(mark)?.let { tripleOf(key, mark, it) } }
        .filter { nowMs - it.third <= maxAgeMs }
        .sortedByDescending { it.third }
        .take(max)
        .associate { it.first to it.second }
}

private data class MarkEntry(val first: String, val second: ReadMark, val third: Long)
private fun tripleOf(key: String, mark: ReadMark, at: Long) = MarkEntry(key, mark, at)

fun cleanMarks(input: Map<String, ReadMark>?): ReadMarks {
    if (input == null) return emptyMap()
    val out = LinkedHashMap<String, ReadMark>()
    for ((key, raw) in input) {
        if (key.isEmpty() || key.length > 300) continue
        val id = raw.id?.takeIf { it.isNotEmpty() && it.length <= 200 }
        val at = stamp(raw.at)
        val u = stamp(raw.u)
        if (id != null || at != null || u != null) out[key] = ReadMark(id, at, u)
    }
    return out
}
