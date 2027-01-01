// Scheduled work as the bridge reports it: the next fire (or the explicit "no next fire" when a
// schedule exists but is unarmed), the cadence and the last delivery, in the chat and on the agent page.

package com.aviary.app.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.aviary.app.domain.formatAge
import com.aviary.app.domain.formatNext
import com.aviary.app.model.Schedule
import com.aviary.app.ui.theme.LocalAviaryColors
import com.aviary.app.ui.theme.LocalAviaryTypography

@Composable
fun ScheduleLineView(
    schedule: Schedule,
    now: Long,
    modifier: Modifier = Modifier,
    onClick: (() -> Unit)? = null,
) {
    val colors = LocalAviaryColors.current
    val typography = LocalAviaryTypography.current
    val off = schedule.enabled == false
    val next = formatNext(schedule.nextAt, now)
    val nextLabel = if (off) "" else when (next) {
        "" -> ""
        "due" -> "due"
        else -> "next $next"
    }
    val lastLabel = schedule.lastAt?.takeIf { it.isNotBlank() }?.let { "last ${formatAge(it, now)}" } ?: "no delivery yet"
    val meta = listOfNotNull(
        nextLabel.takeIf { it.isNotBlank() },
        schedule.cadence?.takeIf { it.isNotBlank() },
        lastLabel,
    ).joinToString(" · ")
    val base = modifier
        .fillMaxWidth()
        .clip(androidx.compose.foundation.shape.RoundedCornerShape(8.dp))
        .let { if (onClick != null) it.clickable(onClick = onClick) else it }
    Column(
        modifier = base.padding(vertical = 5.dp),
        verticalArrangement = Arrangement.spacedBy(2.dp),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Text(
                schedule.title.ifBlank { schedule.id },
                style = typography.body.copy(fontWeight = FontWeight.Medium),
                color = colors.text,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )
            if (off) {
                Tag("off", colors.textMuted, colors.surface2)
            } else if (nextLabel.isEmpty()) {
                Tag("no next fire", colors.warn, colors.tintWarn)
            }
        }
        if (meta.isNotBlank()) {
            Text(meta, style = typography.meta, color = colors.textFaint, maxLines = 2, overflow = TextOverflow.Ellipsis)
        }
    }
}

@Composable
fun SessionSchedules(schedules: List<Schedule>, now: Long) {
    if (schedules.isEmpty()) return
    val colors = LocalAviaryColors.current
    val typography = LocalAviaryTypography.current
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(androidx.compose.foundation.shape.RoundedCornerShape(12.dp))
            .background(colors.surface1)
            .border(1.dp, colors.border, androidx.compose.foundation.shape.RoundedCornerShape(12.dp))
            .padding(horizontal = 12.dp, vertical = 10.dp),
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            AviaryIcon(AviaryIconKind.CLOCK, size = 12.dp, tint = colors.textFaint)
            Text("scheduled in this conversation", style = typography.meta, color = colors.textFaint)
        }
        for (schedule in schedules) {
            ScheduleLineView(schedule, now)
        }
    }
}
