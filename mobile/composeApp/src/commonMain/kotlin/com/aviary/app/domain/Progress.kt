// Agent-declared task progress, ported from src/lib/progress.ts: the agent owns the estimate, the
// client only fills time, calls out stale/overdue work, and never invents completion.

package com.aviary.app.domain

import com.aviary.app.model.TaskProgress
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

fun hasLiveProgress(tasks: List<TaskProgress>?): Boolean = tasks?.any { it.state != "done" } == true
fun hasActiveProgress(tasks: List<TaskProgress>?): Boolean = tasks?.any { it.state == "active" } == true

data class ProgressView(val percent: Int?, val note: String, val tone: String)

private fun remaining(ms: Long): String {
    val sec = max(0, ((ms + 999) / 1000))
    return when {
        sec < 60 -> "~${sec}s left"
        sec < 3600 -> "~${(sec + 59) / 60}m left"
        else -> "~${(sec + 3599) / 3600}h left"
    }
}

fun progressView(task: TaskProgress, nowMs: Long = nowMillis()): ProgressView {
    if (task.state == "failed") return ProgressView(task.percent ?: 100, "failed", "is-failed")
    val updated = IsoTime.parseMillis(task.updatedAt) ?: nowMs
    val elapsed = max(0L, nowMs - updated)
    val etaMs = task.etaSeconds?.takeIf { it > 0 }?.times(1000)
    val staleAfter = max(90_000L, (etaMs ?: 90_000L) * 2)
    val stale = elapsed > staleAfter
    val overdue = etaMs != null && elapsed > etaMs && (task.percent ?: 0) < 100
    val percent = when {
        task.percent != null -> min(100, max(0, task.percent))
        etaMs != null -> min(95, max(0, (elapsed.toDouble() / etaMs * 95).roundToInt()))
        else -> null
    }
    if (stale) return ProgressView(percent, "no update", "is-stale")
    if (overdue) return ProgressView(percent, "taking longer than expected", "is-overdue")
    val parts = mutableListOf<String>()
    if (task.percent != null) parts += "${percent ?: 0}%"
    if (etaMs != null) parts += remaining(etaMs - elapsed)
    return ProgressView(percent, if (parts.isEmpty()) "working" else parts.joinToString(" · "), "is-active")
}
