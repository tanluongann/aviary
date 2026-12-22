// Small ISO-8601 helper for the canonical timestamps (no extra date library in common code). All
// comparisons are against the harness's own stamps, normalized to UTC milliseconds, exactly as the
// web client does — the device clock never decides whether a chat is unread.

package com.aviary.app.domain

import com.aviary.app.data.epochMillis

fun nowMillis(): Long = epochMillis()

object IsoTime {
    private const val DAY_MS = 86_400_000L
    private val PATTERN = Regex(
        "^(\\d{4})-(\\d{2})-(\\d{2})[T ](\\d{2}):(\\d{2}):(\\d{2})(?:\\.(\\d{1,9}))?(Z|[+-]\\d{2}:?\\d{2})?$",
    )

    fun parseMillis(value: String?): Long? {
        if (value.isNullOrBlank()) return null
        val match = PATTERN.matchEntire(value.trim()) ?: return null
        val year = match.groupValues[1].toInt()
        val month = match.groupValues[2].toInt()
        val day = match.groupValues[3].toInt()
        val hour = match.groupValues[4].toInt()
        val minute = match.groupValues[5].toInt()
        val second = match.groupValues[6].toInt()
        val fraction = match.groupValues[7]
        val zone = match.groupValues[8]
        if (month !in 1..12 || day !in 1..31 || hour !in 0..23 || minute !in 0..59 || second !in 0..60) return null
        val millis = if (fraction.isEmpty()) 0 else fraction.padEnd(3, '0').take(3).toLong()
        var offsetMinutes = 0
        if (zone.isNotEmpty() && zone != "Z") {
            val sign = if (zone.startsWith("-")) -1 else 1
            val digits = zone.drop(1).replace(":", "")
            val hours = digits.take(2).toIntOrNull() ?: return null
            val mins = digits.drop(2).toIntOrNull() ?: return null
            offsetMinutes = sign * (hours * 60 + mins)
        }
        val days = daysFromCivil(year, month, day)
        return days * DAY_MS + (hour * 3600L + minute * 60L + second) * 1000L + millis - offsetMinutes * 60_000L
    }

    fun isStamp(value: String?): Boolean = parseMillis(value) != null

    /** The canonical UTC ISO string (millisecond precision) for a parsed stamp. */
    fun stamp(value: String?): String? = parseMillis(value)?.let(::format)

    fun format(millis: Long): String {
        val days = floorDiv(millis, DAY_MS)
        val inDay = millis - days * DAY_MS
        val (year, month, day) = civilFromDays(days)
        val hour = (inDay / 3_600_000L).toInt()
        val minute = ((inDay % 3_600_000L) / 60_000L).toInt()
        val second = ((inDay % 60_000L) / 1000L).toInt()
        val ms = (inDay % 1000L).toInt()
        return "${year.toString().padStart(4, '0')}-${month.toString().padStart(2, '0')}-${day.toString().padStart(2, '0')}" +
            "T${hour.toString().padStart(2, '0')}:${minute.toString().padStart(2, '0')}:${second.toString().padStart(2, '0')}" +
            ".${ms.toString().padStart(3, '0')}Z"
    }

    private fun floorDiv(value: Long, divisor: Long): Long {
        var q = value / divisor
        if ((value % divisor != 0L) && ((value < 0) != (divisor < 0))) q -= 1
        return q
    }

    // Howard Hinnant's civil calendar algorithms (days since 1970-01-01).
    private fun daysFromCivil(year: Int, month: Int, day: Int): Long {
        val y = year - if (month <= 2) 1 else 0
        val era = (if (y >= 0) y else y - 399) / 400
        val yoe = y - era * 400
        val doy = (153 * (month + if (month > 2) -3 else 9) + 2) / 5 + day - 1
        val doe = yoe * 365 + yoe / 4 - yoe / 100 + doy
        return era * 146097L + doe - 719468L
    }

    private fun civilFromDays(days: Long): Triple<Int, Int, Int> {
        val z = days + 719468L
        val era = (if (z >= 0) z else z - 146096) / 146097
        val doe = z - era * 146097
        val yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365
        val y = yoe + era * 400
        val doy = doe - (365 * yoe + yoe / 4 - yoe / 100)
        val mp = (5 * doy + 2) / 153
        val d = doy - (153 * mp + 2) / 5 + 1
        val m = mp + if (mp < 10) 3 else -9
        val year = (y + if (m <= 2) 1 else 0).toInt()
        return Triple(year, m.toInt(), d.toInt())
    }
}
