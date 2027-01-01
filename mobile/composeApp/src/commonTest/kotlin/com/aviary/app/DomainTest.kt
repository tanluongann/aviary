package com.aviary.app

import com.aviary.app.domain.IsoTime
import com.aviary.app.domain.NOTHING
import com.aviary.app.domain.SessionKind
import com.aviary.app.domain.SessionStatus
import com.aviary.app.domain.StatusTone
import com.aviary.app.domain.Unread
import com.aviary.app.domain.acknowledgeError
import com.aviary.app.domain.addTags
import com.aviary.app.domain.advanceMark
import com.aviary.app.domain.agentStatusOf
import com.aviary.app.domain.attentionCount
import com.aviary.app.domain.avatarHue
import com.aviary.app.domain.Block
import com.aviary.app.domain.TableAlign
import com.aviary.app.domain.baselineMark
import com.aviary.app.domain.cleanAcks
import com.aviary.app.domain.cleanTag
import com.aviary.app.domain.cleanMarks
import com.aviary.app.domain.composerState
import com.aviary.app.domain.errorSignature
import com.aviary.app.domain.formatNext
import com.aviary.app.domain.formatTokens
import com.aviary.app.domain.hasActiveProgress
import com.aviary.app.domain.initialsOf
import com.aviary.app.domain.isClosedSession
import com.aviary.app.domain.isErrorAcknowledged
import com.aviary.app.domain.mergeAcks
import com.aviary.app.domain.mergeMarks
import com.aviary.app.domain.mergeTranscript
import com.aviary.app.domain.newestStamp
import com.aviary.app.domain.normaliseTags
import com.aviary.app.domain.noteScope
import com.aviary.app.domain.orderTranscript
import com.aviary.app.domain.parseMarkdown
import com.aviary.app.domain.pairToolCalls
import com.aviary.app.domain.progressView
import com.aviary.app.domain.safeHref
import com.aviary.app.domain.sessionKind
import com.aviary.app.domain.sessionStatusOf
import com.aviary.app.domain.sortSessions
import com.aviary.app.domain.turnInProgress
import com.aviary.app.domain.unreadOf
import com.aviary.app.domain.railSessions
import com.aviary.app.domain.hiddenForSession
import com.aviary.app.domain.sensitiveLabel
import com.aviary.app.domain.tagProblem
import com.aviary.app.model.Agent
import com.aviary.app.model.Runtime
import com.aviary.app.model.Session
import com.aviary.app.model.SessionError
import com.aviary.app.model.SessionItem
import com.aviary.app.model.TaskProgress
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

private fun item(id: String, role: String, text: String = "", at: String, extra: SessionItem.() -> SessionItem = { this }) =
    SessionItem(id = id, role = role, text = text, at = at).extra()

private fun session(
    id: String = "s1",
    status: String? = "idle",
    updatedAt: String = "2026-12-22T10:00:00.000Z",
    items: List<SessionItem> = emptyList(),
    over: Session.() -> Session = { this },
) = Session(
    id = id,
    title = "A chat",
    acceptsTurns = true,
    origin = "session",
    status = status,
    items = items,
    createdAt = "2026-12-22T09:00:00.000Z",
    updatedAt = updatedAt,
    asOf = "2026-12-22T10:00:00.000Z",
).over()

class DomainTest {
    @Test
    fun noteScopeAndScheduleNextMatchTheWebKeys() {
        assertEquals("note:notes|n1", noteScope("n1"))
        val now = IsoTime.parseMillis("2026-12-22T10:00:00.000Z")!!
        assertEquals("due", formatNext("2026-12-22T09:59:00.000Z", now))
        assertEquals("in 5m", formatNext("2026-12-22T10:05:00.000Z", now))
        assertEquals("in 2h", formatNext("2026-12-22T12:00:00.000Z", now))
        assertEquals("in 3d", formatNext("2026-12-25T10:00:00.000Z", now))
        assertEquals("", formatNext(null, now))
    }

    @Test
    fun isoTimeParsesAndNormalizesOffsets() {
        assertEquals("2026-12-22T10:00:00.000Z", IsoTime.stamp("2026-12-22T10:00:00Z"))
        assertEquals("2026-12-22T09:00:00.000Z", IsoTime.stamp("2026-12-22T10:00:00+01:00"))
        assertEquals("2026-12-22T10:00:00.123Z", IsoTime.stamp("2026-12-22T10:00:00.123456Z"))
        assertNull(IsoTime.parseMillis("not a timestamp"))
        assertNull(IsoTime.parseMillis("2026-13-22T10:00:00Z"))
    }

    @Test
    fun avatarHueIsStableAndSpreadAcrossThePalette() {
        assertEquals(avatarHue("fennel"), avatarHue("fennel"))
        assertTrue(avatarHue("fennel") in 0 until 360)
        assertEquals(0, avatarHue("fennel") % 15)
        assertFalse(avatarHue("fennel") == avatarHue("willow"))
        assertEquals("AQ", initialsOf("Avery Quinn"))
        assertEquals("F", initialsOf("fennel"))
        assertEquals("?", initialsOf("   "))
    }

    @Test
    fun sortSessionsPutsPrimaryFirstThenNewestActivity() {
        val older = session("old", updatedAt = "2026-12-22T09:00:00.000Z")
        val newer = session("new", updatedAt = "2026-12-22T10:00:00.000Z")
        val primary = session("main", updatedAt = "2026-12-20T09:00:00.000Z", over = { copy(primary = true) })
        assertEquals(listOf("main", "new", "old"), sortSessions(listOf(older, newer, primary)).map { it.id })
        assertEquals("2026-12-22T10:00:00.000Z", newestStamp(listOf(older, newer)))
    }

    @Test
    fun transcriptOrdersByTimestampAndMergesNewerCopies() {
        val a = item("a", "user", "hi", "2026-12-22T10:00:00.000Z")
        val b = item("b", "assistant", "hello", "2026-12-22T10:01:00.000Z")
        assertEquals(listOf("a", "b"), orderTranscript(listOf(b, a)).map { it.id })
        val updatedA = a.copy(text = "hi again")
        val merged = mergeTranscript(listOf(a, b), listOf(updatedA, item("c", "user", "next", "2026-12-22T10:02:00.000Z")))
        assertEquals(listOf("a", "b", "c"), merged.map { it.id })
        assertEquals("hi again", merged.first().text)
    }

    @Test
    fun statusAndAttentionFollowTheSharedVocabulary() {
        val now = IsoTime.parseMillis("2026-12-22T10:00:20.000Z")!!
        val running = session(status = "running")
        assertEquals(SessionStatus("thinking", StatusTone.RUNNING), sessionStatusOf(running, now))
        assertTrue(turnInProgress(running, now))

        val idleTail = session(
            status = "idle",
            items = listOf(item("u", "user", "hello", "2026-12-22T10:00:10.000Z")),
        )
        assertTrue(turnInProgress(idleTail, now))
        assertEquals("thinking", sessionStatusOf(idleTail, now).label)

        val answered = session(
            status = "idle",
            items = listOf(
                item("u", "user", "hello", "2026-12-22T10:00:10.000Z"),
                item("a", "assistant", "hi", "2026-12-22T10:00:12.000Z"),
            ),
        )
        assertFalse(turnInProgress(answered, now))

        val focused = session(over = { copy(focusing = true) })
        assertEquals("focusing", sessionStatusOf(focused, now).label)
        assertFalse(turnInProgress(focused, now))

        val working = session(
            status = "idle",
            over = {
                copy(progress = listOf(TaskProgress(id = "t", label = "render", state = "active", updatedAt = "2026-12-22T10:00:15.000Z")))
            },
        )
        assertTrue(hasActiveProgress(working.progress))
        assertEquals("working", sessionStatusOf(working, now).label)

        val withError = session(over = { copy(lastError = SessionError(message = "boom", at = "2026-12-22T09:59:00.000Z")) })
        val closed = session("cl", status = "done")
        assertTrue(isClosedSession(closed))
        assertEquals(1, attentionCount(listOf(withError, closed), now))
        assertEquals("unreachable", agentStatusOf(com.aviary.app.domain.AgentOverview(online = false)).label)
    }

    @Test
    fun railSessionsHideOtherSurfacesAndClosedRows() {
        val sessions = mapOf(
            "fennel/dsh-1" to listOf(
                session("a"),
                session("closed", over = { copy(closed = true) }),
                session("feishu", over = { copy(surface = "feishu") }),
                session("a2a", over = { copy(surface = "a2a") }),
                session("other", over = { copy(surface = "other") }),
                session("dreaming", over = { copy(surface = "dreaming") }),
            ),
        )
        assertEquals(listOf("a"), railSessions(sessions)["fennel/dsh-1"]!!.map { it.id })
        assertEquals(SessionKind.USER, sessionKind(session("x")))
        assertEquals(SessionKind.TASK, sessionKind(session("x", over = { copy(origin = "task") })))
    }

    @Test
    fun composerRefusesReadOnlyLeasesAndTasks() {
        assertTrue(composerState(session()).enabled)
        val leased = session(over = { copy(lease = com.aviary.app.model.Lease("someone", "10:00")) })
        assertFalse(composerState(leased).enabled)
        assertTrue(composerState(leased).reason!!.contains("held by someone"))
        val task = session(over = { copy(acceptsTurns = false, origin = "task") })
        assertFalse(composerState(task).enabled)
        assertTrue(composerState(task).reason!!.contains("task"))
    }

    @Test
    fun unreadMarksOnlyMoveForward() {
        val mark = baselineMark(session())!!
        assertEquals(mark, advanceMark(null, mark))
        val seen = advanceMark(mark, com.aviary.app.model.ReadMark(id = "a", at = "2026-12-22T10:05:00.000Z", u = "2026-12-22T10:05:00.000Z"))
        val stale = advanceMark(seen, com.aviary.app.model.ReadMark(id = "old", at = "2026-12-22T09:00:00.000Z", u = "2026-12-22T09:00:00.000Z"))
        assertEquals(seen.id, stale.id)
        assertEquals(seen.at, stale.at)
        assertEquals(seen.u, stale.u)

        val later = session(updatedAt = "2026-12-22T10:06:00.000Z")
        val items = listOf(
            item("u1", "user", "hi", "2026-12-22T10:05:00.000Z"),
            item("a1", "assistant", "one", "2026-12-22T10:05:30.000Z"),
            item("a2", "assistant", "two", "2026-12-22T10:06:00.000Z"),
        )
        assertEquals(2, unreadOf(later, seen, items).count)
        assertEquals(NOTHING, unreadOf(session(updatedAt = "2026-12-22T09:30:00.000Z"), seen, emptyList()))

        val merged = mergeMarks(mapOf("s" to seen), mapOf("s" to mark, "t" to mark))
        assertEquals(seen, merged["s"])
        assertTrue(merged.containsKey("t"))
        assertEquals(emptyMap(), cleanMarks(mapOf("" to seen, "bad" to com.aviary.app.model.ReadMark(id = "x".repeat(201)))))
        assertEquals(mapOf("only-id" to com.aviary.app.model.ReadMark(id = "ok")), cleanMarks(mapOf("only-id" to com.aviary.app.model.ReadMark(id = "ok"))))
    }

    @Test
    fun acksUseWebCompatibleSignatures() {
        val error = SessionError(message = "boom", at = "2026-12-22T10:00:00.000Z", code = "E_FAIL", turn = 2)
        assertEquals("[\"2026-12-22T10:00:00.000Z\",\"E_FAIL\",2,\"boom\"]", errorSignature(error))
        assertEquals("[\"fallback\",\"\",\"\",\"quoted \\\"x\\\"\"]", errorSignature(SessionError(message = "quoted \"x\""), "fallback"))
        val acks = acknowledgeError(emptyMap(), "fennel/dsh-1|s1", error)
        assertTrue(isErrorAcknowledged(acks, "fennel/dsh-1|s1", error))
        val merged = mergeAcks(acks, mapOf("fennel/dsh-1|s1" to listOf("other"), "a" to listOf("sig")))
        assertEquals(2, merged["fennel/dsh-1|s1"]!!.size)
        assertTrue(merged["fennel/dsh-1|s1"]!!.contains(errorSignature(error)))
        assertEquals(listOf("sig"), merged["a"])
        assertEquals(emptyMap(), cleanAcks(mapOf("" to listOf("x"))))
    }

    @Test
    fun privacyHidesSensitiveSessionsInPublicMode() {
        val tagged = session(over = { copy(tags = listOf("NSFW")) })
        assertTrue(hiddenForSession("public", null, "coral/aerie-main", tagged))
        assertFalse(hiddenForSession("private", null, "coral/aerie-main", tagged))
        assertFalse(hiddenForSession("public", mapOf("coral/aerie-main|s1" to false), "coral/aerie-main", tagged))
        assertTrue(hiddenForSession("public", mapOf("coral/aerie-main|s1" to true), "coral/aerie-main", session()))
        assertEquals("nsfw", sensitiveLabel("coral/aerie-main|s1", tagged.tags))
        assertNull(sensitiveLabel("coral/aerie-main|s1", listOf("work")))
    }

    @Test
    fun progressViewReportsPercentEtaAndStaleness() {
        val now = IsoTime.parseMillis("2026-12-22T10:00:00.000Z")!!
        val active = TaskProgress(id = "t", label = "render", percent = 42, updatedAt = "2026-12-22T09:59:50.000Z")
        assertEquals("is-active", progressView(active, now).tone)
        assertEquals(42, progressView(active, now).percent)
        val overdue = TaskProgress(id = "t", label = "render", etaSeconds = 60, updatedAt = "2026-12-22T09:58:00.000Z")
        assertEquals("is-overdue", progressView(overdue, now).tone)
        val stale = TaskProgress(id = "t", label = "render", updatedAt = "2026-12-22T09:50:00.000Z")
        assertEquals("is-stale", progressView(stale, now).tone)
        val failed = TaskProgress(id = "t", label = "render", state = "failed", updatedAt = "2026-12-22T09:59:59.000Z")
        assertEquals("is-failed", progressView(failed, now).tone)
        assertEquals("1.2M", formatTokens(1_200_000))
        assertEquals("12k", formatTokens(12_000))
    }

    @Test
    fun toolCallsPairInOrder() {
        val start = item("t1", "tool", "", "2026-12-22T10:00:00.000Z", { copy(tool = com.aviary.app.model.ToolInfo("bash", "start", "ls")) })
        val end = item("t2", "tool", "ok", "2026-12-22T10:00:01.000Z", { copy(tool = com.aviary.app.model.ToolInfo("bash", "end", "exit 0")) })
        val paired = pairToolCalls(listOf(start, end))
        assertEquals(1, paired.size)
        assertEquals("t1", paired[0].call.id)
        assertEquals("t2", paired[0].result?.id)
    }

    @Test
    fun base64EncodesWithPadding() {
        assertEquals("", com.aviary.app.data.encodeBase64(ByteArray(0)))
        assertEquals("aGk=", com.aviary.app.data.encodeBase64("hi".encodeToByteArray()))
        assertEquals("aGVsbG8=", com.aviary.app.data.encodeBase64("hello".encodeToByteArray()))
    }

    @Test
    fun tagsFollowTheBridgeRules() {
        assertEquals("work", cleanTag("  #work "))
        assertNull(tagProblem("work.v2-a_b"))
        assertEquals("a tag cannot be empty", tagProblem(" # "))
        assertEquals("a tag is at most 24 characters", tagProblem("x".repeat(25)))
        assertEquals("a tag uses letters, numbers and . _ - only", tagProblem("two words"))
        val added = addTags(listOf("Work"), "work review, #urgent")
        assertNull(added.error)
        assertEquals(listOf("Work", "review", "urgent"), added.tags)
        assertEquals("type a tag", addTags(emptyList(), "  , ").error)
        assertEquals(listOf("a", "b"), normaliseTags(listOf("a", "#A", "bad tag", "b", "c".repeat(30))))
    }

    @Test
    fun safeMarkdownParsesBlocksAndDropsUnsafeLinks() {
        assertNull(safeHref("javascript:alert(1)"))
        assertNull(safeHref("data:text/html,<script>"))
        assertNull(safeHref("https://example.com/a b"))
        assertEquals("https://example.com/x?y=1", safeHref("https://example.com/x?y=1"))
        assertEquals("mailto:avery@example.com", safeHref("mailto:avery@example.com"))

        val blocks = parseMarkdown(
            """
            # Title

            A **bold** and `code` [link](https://example.com) and [bad](javascript:alert(1)).

            - one
            - two

            ```kotlin
            println("hi")
            ```

            | left | right |
            | :--- | ---: |
            | 1 | 2 |

            > quoted
            """.trimIndent(),
        )
        assertTrue(blocks.any { it is Block.Heading && it.level == 1 })
        val paragraph = blocks.filterIsInstance<Block.Paragraph>().first()
        assertTrue(paragraph.children.any { it is com.aviary.app.domain.Inline.Strong })
        assertTrue(paragraph.children.any { it is com.aviary.app.domain.Inline.Code })
        val link = paragraph.children.filterIsInstance<com.aviary.app.domain.Inline.Link>().single()
        assertEquals("https://example.com", link.href)
        val list = blocks.filterIsInstance<Block.ListBlock>().first()
        assertEquals(2, list.items.size)
        val code = blocks.filterIsInstance<Block.CodeBlock>().first()
        assertEquals("kotlin", code.lang)
        assertEquals("println(\"hi\")", code.text)
        val table = blocks.filterIsInstance<Block.Table>().first()
        assertEquals(listOf(TableAlign.LEFT, TableAlign.RIGHT), table.align)
        assertEquals(1, table.rows.size)
        assertTrue(blocks.any { it is Block.Quote })
    }
}
