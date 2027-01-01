// The native client's state holder. It owns the bridge connection, device sign-in, the fleet/transcript
// cache, the SSE stream, read marks/acks, notes, and the settings that persist per person.

package com.aviary.app.ui

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.aviary.app.data.ApiException
import com.aviary.app.data.AviaryApi
import com.aviary.app.data.AudioCapture
import com.aviary.app.data.PickedFile
import com.aviary.app.data.PlatformServices
import com.aviary.app.data.VoiceSession
import com.aviary.app.data.encodeBase64
import com.aviary.app.data.normalizeBridgeUrl
import com.aviary.app.data.percentEncode
import com.aviary.app.data.SseFrame
import com.aviary.app.model.AcksBody
import com.aviary.app.model.Agent
import com.aviary.app.model.Artifact
import com.aviary.app.model.Attachment
import com.aviary.app.model.AudioPayload
import com.aviary.app.model.ContentTab
import com.aviary.app.model.ContentTabStore
import com.aviary.app.model.AviaryJson
import com.aviary.app.model.ClosedEvent
import com.aviary.app.model.CurrentUser
import com.aviary.app.model.DeviceCodeResponse
import com.aviary.app.model.ErrorAcks
import com.aviary.app.model.EventPin
import com.aviary.app.model.HostEvent
import com.aviary.app.model.ItemEvent
import com.aviary.app.model.Me
import com.aviary.app.model.NativeDevice
import com.aviary.app.model.NoteUpdate
import com.aviary.app.model.ProgressEvent
import com.aviary.app.model.ReadMark
import com.aviary.app.model.ReadMarks
import com.aviary.app.model.ReadsBody
import com.aviary.app.model.RowEvent
import com.aviary.app.model.SayEvent
import com.aviary.app.model.Session
import com.aviary.app.model.SessionItem
import com.aviary.app.model.SessionSelection
import com.aviary.app.model.UserPreferences
import com.aviary.app.domain.IsoTime
import com.aviary.app.domain.acknowledgeError
import com.aviary.app.domain.advanceMark
import com.aviary.app.domain.baselineMark
import com.aviary.app.domain.currentModel
import com.aviary.app.domain.displayTitle
import com.aviary.app.domain.isClosedSession
import com.aviary.app.domain.isLocalLine
import com.aviary.app.domain.lastLine
import com.aviary.app.domain.mergeMarks
import com.aviary.app.domain.mergeTranscript
import com.aviary.app.domain.newestStamp
import com.aviary.app.domain.nowMillis
import com.aviary.app.domain.noteScope
import com.aviary.app.domain.pickSelection
import com.aviary.app.domain.pruneMarks
import com.aviary.app.domain.readKey
import com.aviary.app.domain.sameMarks
import com.aviary.app.domain.sessionStatusOf
import com.aviary.app.domain.sortSessions
import com.aviary.app.domain.stamp
import com.aviary.app.domain.unreadTracked
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collect
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.serialization.Serializable
import kotlin.math.max

enum class EntryPhase { LOADING, CONNECT, AUTHORIZING, MAIN }
enum class MainPage { CONVERSATION, SETTINGS, AGENT, YOU }

private data class VoiceTarget(
    val key: String,
    val noteId: String? = null,
    val agentId: String? = null,
    val runtimeId: String? = null,
    val sessionId: String? = null,
)

data class ForegroundNotice(
    val text: String,
    val agentId: String,
    val runtimeId: String,
    val sessionId: String,
)

data class ContentViewerState(
    val title: String,
    val kind: String,
    val mime: String? = null,
    val url: String? = null,
    val html: String? = null,
    val text: String? = null,
    val bytes: ByteArray? = null,
    val loading: Boolean = false,
    val error: String? = null,
)

@Serializable
private data class DraftStore(val drafts: Map<String, String> = emptyMap())

class AppState(val services: PlatformServices) {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    val api = AviaryApi(services.defaultBridgeUrl, null)

    var phase by mutableStateOf(EntryPhase.LOADING)
    var baseUrl by mutableStateOf(services.defaultBridgeUrl)
    private var token: String? = null

    var me by mutableStateOf<Me?>(null)
    var preferences by mutableStateOf(UserPreferences())
    var agents by mutableStateOf<List<Agent>>(emptyList())
    var sessionsByRuntime by mutableStateOf<Map<String, List<Session>>>(emptyMap())
    var details by mutableStateOf<Map<String, Session>>(emptyMap())
    var notes by mutableStateOf<List<Session>>(emptyList())
    var noteDetails by mutableStateOf<Map<String, Session>>(emptyMap())
    var notesAvailable by mutableStateOf(true)
    var reads by mutableStateOf<ReadMarks>(emptyMap())
    private var acks by mutableStateOf<ErrorAcks>(emptyMap())
    var drafts by mutableStateOf<Map<String, String>>(emptyMap())
    var pendingFiles by mutableStateOf<Map<String, List<PickedFile>>>(emptyMap())
    var contentViewer by mutableStateOf<ContentViewerState?>(null)
    var contentTabs by mutableStateOf<List<ContentTab>>(emptyList())
    var activeContentTabId by mutableStateOf<String?>(null)
    var contentPanelOpen by mutableStateOf(false)
    private var contentScopeKey: String? = null
    var mediaRevision by mutableStateOf(0)
    var foregroundNotice by mutableStateOf<ForegroundNotice?>(null)
    var voiceActive by mutableStateOf(false)
    var voicePartial by mutableStateOf("")
    var voiceKind by mutableStateOf<String?>(null)
    private var voiceSession: VoiceSession? = null
    private var voiceTarget: VoiceTarget? = null
    private var voiceBaseDraft: String = ""
    private var voiceGeneration = 0
    private var noticeJob: Job? = null
    private val mediaCache = mutableMapOf<String, ByteArray>()

    var selectedAgentId by mutableStateOf<String?>(null)
    var selectedRuntimeId by mutableStateOf<String?>(null)
    var selectedSessionId by mutableStateOf<String?>(null)
    var selectedNoteId by mutableStateOf<String?>(null)
    var agentPageId by mutableStateOf<String?>(null)
    var page by mutableStateOf(MainPage.CONVERSATION)
    var phoneTree by mutableStateOf(true)
    var wideLayout by mutableStateOf(false)
    var refreshing by mutableStateOf(false)
    var sending by mutableStateOf(false)
    var errorBanner by mutableStateOf<String?>(null)
    var devices by mutableStateOf<List<NativeDevice>>(emptyList())
    var devicesLoading by mutableStateOf(false)

    var connectBusy by mutableStateOf(false)
    var connectError by mutableStateOf<String?>(null)
    var authCode by mutableStateOf<DeviceCodeResponse?>(null)
    var authStatus by mutableStateOf("idle")
    var authError by mutableStateOf<String?>(null)

    var activeArtifacts by mutableStateOf<List<Artifact>?>(null)
    var artifactTitle by mutableStateOf<String?>(null)
    var artifactHtml by mutableStateOf<String?>(null)
    var artifactLoading by mutableStateOf(false)
    var artifactUrl by mutableStateOf<String?>(null)

    private var pollJob: Job? = null
    private var streamJob: Job? = null
    private var authJob: Job? = null
    private var prefsSaveJob: Job? = null
    private var readsSaveJob: Job? = null
    private var acksSaveJob: Job? = null
    private val listRefreshJobs = mutableMapOf<String, Job>()
    private var streamCursor: Long? = null
    private var localCounter = 0

    val activeSession: Session?
        get() = selectedNoteId?.let { noteDetails[it] } ?: activeScopeKey?.let { details[it] }

    val activeScopeKey: String?
        get() {
            selectedNoteId?.let { return noteScope(it) }
            val agent = selectedAgentId
            val runtime = selectedRuntimeId
            val session = selectedSessionId
            return if (agent != null && runtime != null && session != null) readKey(agent, runtime, session) else null
        }

    val activeAgent: Agent?
        get() = selectedAgentId?.let { id -> agents.firstOrNull { it.id == id } }

    val activeIsNote: Boolean get() = selectedNoteId != null

    val activeKeyForServer: String
        get() = selectedNoteId?.let { noteScope(it) } ?: readKey(selectedAgentId ?: "", selectedRuntimeId ?: "", selectedSessionId ?: "")

    val hiddenAgents: Set<String> get() = preferences.hiddenAgents.orEmpty().toSet()

    val hasSavedSession: Boolean get() = !services.secure.getStringOrNull("device_token").isNullOrBlank()

    fun currentDraft(key: String = activeKeyForServer): String = drafts[key] ?: ""

    fun updateDraft(text: String, key: String = activeKeyForServer) {
        drafts = drafts + (key to text)
        persistDrafts()
    }

    fun pendingFilesFor(key: String = activeKeyForServer): List<PickedFile> = pendingFiles[key].orEmpty()

    val supportsVoiceBoth: Boolean get() = services.supportsVoiceBoth

    fun setVoiceMode(mode: String) = savePrefs { it.copy(voiceMode = mode) }

    private fun resetVoice() {
        voiceGeneration += 1
        voiceSession = null
        voiceTarget = null
        voiceActive = false
        voicePartial = ""
        voiceKind = null
    }

    fun cancelVoice() {
        val session = voiceSession
        resetVoice()
        runCatching { session?.cancel() }
    }

    private fun combineDraft(base: String, spoken: String): String {
        val clean = spoken.trim()
        return when {
            base.isBlank() -> clean
            clean.isEmpty() -> base
            base.endsWith(" ") || base.endsWith("\n") -> base + clean
            else -> base + " " + clean
        }
    }

    fun toggleVoice() {
        if (voiceActive) {
            runCatching { voiceSession?.stop() }
            return
        }
        if (sending) return
        val key = activeKeyForServer
        val noteId = selectedNoteId
        val target = if (noteId != null) {
            VoiceTarget(key = key, noteId = noteId)
        } else {
            val agentId = selectedAgentId ?: return
            val runtimeId = selectedRuntimeId ?: return
            val sessionId = selectedSessionId ?: return
            VoiceTarget(key = key, agentId = agentId, runtimeId = runtimeId, sessionId = sessionId)
        }
        val runtime = if (target.noteId != null) null else activeAgent?.runtimes?.firstOrNull { it.id == target.runtimeId }
        val canAudio = target.noteId != null || runtime?.capabilities?.audioInput == true || runtime?.capabilities?.files == true
        val preferred = preferences.voiceMode ?: "both"
        val kind = when (preferred) {
            "transcript" -> "transcript"
            "voice" -> if (canAudio) "voice" else "transcript"
            else -> when {
                services.supportsVoiceBoth && canAudio -> "both"
                canAudio -> "voice"
                else -> "transcript"
            }
        }
        voiceTarget = target
        voiceBaseDraft = currentDraft(key)
        voicePartial = ""
        voiceKind = kind
        val generation = ++voiceGeneration
        fun current(): Boolean = generation == voiceGeneration && voiceActive

        fun failed(message: String) {
            if (generation != voiceGeneration) return
            resetVoice()
            errorBanner = message
        }

        if (kind == "transcript") {
            var started = false
            val session = services.startDictation(
                onPartial = { text ->
                    if (current()) {
                        voicePartial = text
                        updateDraft(combineDraft(voiceBaseDraft, text), key)
                    }
                },
                onFinal = { text ->
                    if (current()) {
                        updateDraft(combineDraft(voiceBaseDraft, text), key)
                        resetVoice()
                    }
                },
                onError = { message -> failed(message) },
            )
            if (session == null) {
                resetVoice()
                errorBanner = "dictation is not available on this device"
                return
            }
            started = true
            voiceSession = session
            voiceActive = true
            if (!started) resetVoice()
            return
        }
        if (kind == "voice") {
            val session = services.startRecording(
                onFinished = { capture ->
                    if (generation != voiceGeneration) return@startRecording
                    val currentTarget = voiceTarget
                    resetVoice()
                    if (currentTarget != null) {
                        val text = currentDraft(currentTarget.key).takeIf { it.isNotBlank() } ?: ""
                        sendVoiceCapture(currentTarget, capture, text, clearDraft = text.isNotEmpty())
                    }
                },
                onError = { message -> failed(message) },
            )
            if (session == null) {
                resetVoice()
                errorBanner = "voice recording is not available on this device"
                return
            }
            voiceSession = session
            voiceActive = true
            return
        }
        // both: audio + words together
        val session = services.startVoiceBoth(
            onPartial = { text ->
                if (current()) {
                    voicePartial = text
                    updateDraft(combineDraft(voiceBaseDraft, text), key)
                }
            },
            onFinished = { capture, transcript ->
                if (generation != voiceGeneration) return@startVoiceBoth
                val currentTarget = voiceTarget
                val full = combineDraft(voiceBaseDraft, transcript)
                resetVoice()
                if (currentTarget != null) {
                    if (full.isNotBlank()) updateDraft(full, currentTarget.key)
                    sendVoiceCapture(currentTarget, capture, full, clearDraft = true)
                }
            },
            onError = { message -> failed(message) },
        )
        if (session == null) {
            resetVoice()
            errorBanner = "voice capture is not available on this device"
            return
        }
        voiceSession = session
        voiceActive = true
    }

    private fun sendVoiceCapture(target: VoiceTarget, capture: AudioCapture, transcript: String, clearDraft: Boolean) {
        if (target.key != activeKeyForServer) {
            errorBanner = "the conversation changed — the recording was discarded"
            return
        }
        val sender = me?.user?.let { user ->
            com.aviary.app.model.SessionParty(
                "human",
                user.id,
                user.name,
                user.avatar?.let { image -> com.aviary.app.model.AvatarTheme(image = image) },
            )
        }
        val localId = "local-${nowMillis()}-${localCounter++}"
        val localAttachment = Attachment(
            id = "$localId-audio",
            kind = "audio",
            url = "",
            mime = capture.mime,
            title = "voice note",
            durationMs = capture.durationMs,
            size = capture.bytes.size.toLong(),
        )
        val localItem = SessionItem(
            id = localId,
            role = "user",
            sender = sender,
            text = transcript,
            at = IsoTime.format(nowMillis()),
            attachments = listOf(localAttachment),
        )
        val payload = AudioPayload(capture.mime, encodeBase64(capture.bytes), capture.durationMs.takeIf { it > 0 })
        val noteId = target.noteId
        if (noteId != null) {
            val current = noteDetails[noteId] ?: return
            noteDetails = noteDetails + (noteId to current.copy(
                focusing = true,
                items = mergeTranscript(current.items, listOf(localItem)),
            ))
            val previousDraft = currentDraft(target.key)
            if (clearDraft) updateDraft("", target.key)
            sending = true
            scope.launch {
                try {
                    val updated = api.sendSelfMessage(noteId, transcript, audio = payload)
                    val prev = noteDetails[noteId]
                    noteDetails = noteDetails + (noteId to mergeDetail(prev, updated).copy(focusing = false))
                    notes = notes.map { if (it.id == noteId) summaryOf(updated) else it }
                } catch (cause: CancellationException) {
                    throw cause
                } catch (cause: Throwable) {
                    if (clearDraft && currentDraft(target.key).isEmpty()) updateDraft(previousDraft, target.key)
                    val cur = noteDetails[noteId]
                    if (cur != null) {
                        noteDetails = noteDetails + (noteId to cur.copy(
                            focusing = false,
                            items = cur.items.map { if (it.id == localId) it.copy(undelivered = true) else it },
                        ))
                    }
                    errorBanner = "could not save the voice note — ${logError(cause)}"
                } finally {
                    sending = false
                }
            }
            return
        }
        val agentId = target.agentId ?: return
        val runtimeId = target.runtimeId ?: return
        val sessionId = target.sessionId ?: return
        val runtime = agents.firstOrNull { it.id == agentId }?.runtimes?.firstOrNull { it.id == runtimeId } ?: return
        val audioInput = runtime.capabilities.audioInput == true
        val filesInput = runtime.capabilities.files == true
        if (!audioInput && !filesInput) {
            errorBanner = "this harness cannot accept voice notes — use transcript mode or type instead"
            return
        }
        val scopeKey = readKey(agentId, runtimeId, sessionId)
        val current = details[scopeKey] ?: return
        details = details + (scopeKey to current.copy(
            focusing = true,
            items = mergeTranscript(current.items, listOf(localItem)),
        ))
        val previousDraft = currentDraft(target.key)
        if (clearDraft) updateDraft("", target.key)
        val mode = if (sessionStatusOf(current).label == "thinking") "steer" else "turn"
        sending = true
        scope.launch {
            try {
                val sent = if (audioInput) {
                    api.sendMessage(agentId, sessionId, transcript, mode, audio = payload)
                } else {
                    val ext = capture.mime.substringAfter('/', "m4a").substringBefore(';').takeIf { it.isNotBlank() } ?: "m4a"
                    val uploaded = api.uploadFile(agentId, sessionId, "voice-note.$ext", capture.mime, capture.bytes)
                    api.sendMessage(agentId, sessionId, transcript, mode, uploaded = listOf(uploaded))
                }
                if (sent == null) {
                    if (clearDraft && currentDraft(target.key).isEmpty()) updateDraft(previousDraft, target.key)
                    val cur = details[scopeKey]
                    if (cur != null) {
                        details = details + (scopeKey to cur.copy(
                            focusing = false,
                            items = cur.items.map { if (it.id == localId) it.copy(undelivered = true) else it },
                        ))
                    }
                    errorBanner = "the voice note was not delivered"
                } else {
                    val cur = details[scopeKey]
                    if (cur != null) details = details + (scopeKey to cur.copy(focusing = false))
                    refreshSelected(silent = true)
                    refreshListsOnly(agentId)
                }
            } catch (cause: CancellationException) {
                throw cause
            } catch (cause: Throwable) {
                if (clearDraft && currentDraft(target.key).isEmpty()) updateDraft(previousDraft, target.key)
                val cur = details[scopeKey]
                if (cur != null) {
                    details = details + (scopeKey to cur.copy(
                        focusing = false,
                        items = cur.items.map { if (it.id == localId) it.copy(undelivered = true) else it },
                    ))
                }
                errorBanner = "the voice note was not delivered — ${logError(cause)}"
            } finally {
                sending = false
            }
        }
    }

    fun attachFiles() {
        val key = activeKeyForServer
        if (phase != EntryPhase.MAIN) return
        if (!activeIsNote) {
            val runtime = activeAgent?.runtimes?.firstOrNull { it.id == selectedRuntimeId }
            if (runtime?.capabilities?.files != true) {
                errorBanner = "this harness does not accept files"
                return
            }
        }
        scope.launch {
            val picked = try {
                services.pickFiles()
            } catch (cause: CancellationException) {
                throw cause
            } catch (cause: Throwable) {
                errorBanner = "could not read the files — ${logError(cause)}"
                return@launch
            }
            if (picked.isEmpty()) return@launch
            val merged = pendingFilesFor(key) + picked
            if (merged.size > 8) {
                errorBanner = "at most 8 files per message"
                return@launch
            }
            if (merged.sumOf { it.bytes.size.toLong() } > 8L * 1024 * 1024) {
                errorBanner = "files can total at most 8 MiB"
                return@launch
            }
            pendingFiles = pendingFiles + (key to merged)
        }
    }

    fun removePendingFile(index: Int, key: String = activeKeyForServer) {
        val current = pendingFiles[key].orEmpty().toMutableList()
        if (index !in current.indices) return
        current.removeAt(index)
        pendingFiles = if (current.isEmpty()) pendingFiles - key else pendingFiles + (key to current)
    }

    fun dismissForegroundNotice() {
        noticeJob?.cancel()
        foregroundNotice = null
    }

    fun openForegroundNotice() {
        val notice = foregroundNotice ?: return
        foregroundNotice = null
        noticeJob?.cancel()
        if (agents.any { it.id == notice.agentId }) selectSession(notice.agentId, notice.runtimeId, notice.sessionId)
    }

    private fun showForegroundNotice(agentId: String, sessionId: String, event: String) {
        val currentVisible = page == MainPage.CONVERSATION && !phoneTree && selectedNoteId == null &&
            selectedAgentId == agentId && selectedSessionId == sessionId
        if (currentVisible) return
        if (event == "turn/end" && selectedSessionId == sessionId && selectedAgentId == agentId && page == MainPage.CONVERSATION) return
        val runtime = agents.firstOrNull { it.id == agentId }?.runtimes?.firstOrNull { runtime ->
            sessionsByRuntime["$agentId/${runtime.id}"].orEmpty().any { it.id == sessionId }
        } ?: return
        val session = sessionsByRuntime["$agentId/${runtime.id}"].orEmpty().firstOrNull { it.id == sessionId } ?: return
        val agentName = agents.firstOrNull { it.id == agentId }?.name?.ifBlank { agentId } ?: agentId
        val title = displayTitle(session.title)
        val verb = when (event) {
            "approval/request" -> "needs your approval"
            "turn/end" -> "finished a turn"
            else -> "updated"
        }
        foregroundNotice = ForegroundNotice("$agentName $verb — $title", agentId, runtime.id, sessionId)
        noticeJob?.cancel()
        noticeJob = scope.launch {
            delay(4500)
            if (foregroundNotice?.agentId == agentId && foregroundNotice?.sessionId == sessionId) foregroundNotice = null
        }
    }

    fun cachedMedia(url: String): ByteArray? {
        mediaRevision // observe cache updates
        return mediaCache[url]
    }

    fun prefetchMedia(url: String) {
        if (url.isBlank() || mediaCache.containsKey(url)) return
        mediaCache[url] = ByteArray(0)
        scope.launch {
            try {
                val bytes = api.bytes(url)
                if (bytes.size > 50 * 1024 * 1024) {
                    mediaCache.remove(url)
                    return@launch
                }
                mediaCache[url] = bytes
                mediaRevision += 1
            } catch (cause: CancellationException) {
                mediaCache.remove(url)
                throw cause
            } catch (_: Throwable) {
                mediaCache.remove(url)
            }
        }
    }

    private fun contentKind(attachment: Attachment): String {
        val mime = attachment.mime.orEmpty().lowercase()
        return when {
            attachment.html != null || attachment.kind == "ui" -> "html"
            mime == "application/pdf" || attachment.title?.endsWith(".pdf", ignoreCase = true) == true -> "pdf"
            attachment.kind == "image" || mime.startsWith("image/") -> "image"
            attachment.kind == "audio" || mime.startsWith("audio/") -> "audio"
            attachment.kind == "video" || mime.startsWith("video/") -> "video"
            mime == "text/html" || mime == "application/xhtml+xml" -> "html"
            mime == "text/markdown" || mime == "text/x-markdown" || attachment.title?.endsWith(".md", ignoreCase = true) == true -> "markdown"
            mime.startsWith("text/") || mime == "application/json" || mime == "application/xml" -> "text"
            else -> "binary"
        }
    }

    private fun leaveContentScope() {
        saveContentTabs()
        contentScopeKey = null
        contentTabs = emptyList()
        activeContentTabId = null
        contentPanelOpen = false
        contentViewer = null
        activeArtifacts = null
        artifactTitle = null
        artifactHtml = null
        artifactUrl = null
    }

    fun ensureContentScope() {
        val scope = activeKeyForServer
        if (contentScopeKey == scope) return
        contentScopeKey = scope
        val raw = services.settings.getStringOrNull("content.tabs.$userId.$scope")
        val store = raw?.let { runCatching { AviaryJson.decodeFromString(ContentTabStore.serializer(), it) }.getOrNull() }
        contentTabs = store?.tabs.orEmpty().takeLast(12)
        activeContentTabId = store?.activeId?.takeIf { id -> contentTabs.any { it.id == id } }
        contentViewer = null
        contentPanelOpen = false
    }

    private fun saveContentTabs() {
        val scope = contentScopeKey ?: return
        if (userId == "anon") return
        val key = "content.tabs.$userId.$scope"
        if (contentTabs.isEmpty()) {
            services.settings.remove(key)
        } else {
            services.settings.putString(
                key,
                AviaryJson.encodeToString(ContentTabStore.serializer(), ContentTabStore(contentTabs, activeContentTabId)),
            )
        }
    }

    private fun addOrSelectTab(tab: ContentTab) {
        ensureContentScope()
        val next = contentTabs.filterNot { it.id == tab.id } + tab
        contentTabs = next.takeLast(12)
        activeContentTabId = tab.id
        saveContentTabs()
        showContentTab(tab)
    }

    private fun showContentTab(tab: ContentTab) {
        contentPanelOpen = true
        activeContentTabId = tab.id
        if (tab.kind == "url") {
            contentViewer = ContentViewerState(
                title = tab.title,
                kind = "url",
                mime = null,
                url = tab.url,
                html = null,
                loading = false,
            )
            return
        }
        if (tab.html != null) {
            contentViewer = ContentViewerState(
                title = tab.title,
                kind = "html",
                mime = tab.mime,
                url = tab.url,
                html = tab.html,
                loading = false,
            )
            return
        }
        val url = tab.url
        val base = ContentViewerState(
            title = tab.title,
            kind = tab.kind,
            mime = tab.mime,
            url = url,
            loading = true,
        )
        if (url.isNullOrBlank()) {
            contentViewer = base.copy(loading = false, error = "this tab has no downloadable bytes")
            return
        }
        val cached = mediaCache[url]?.takeIf { it.isNotEmpty() }
        if (cached != null) {
            contentViewer = base.copy(
                loading = false,
                bytes = cached,
                text = if (tab.kind in setOf("html", "markdown", "text")) cached.decodeToString() else null,
            )
            return
        }
        contentViewer = base
        val scopeSnapshot = contentScopeKey
        scope.launch {
            try {
                val bytes = api.bytes(url)
                if (bytes.size > 50 * 1024 * 1024) throw IllegalStateException("attachment is too large to preview")
                mediaCache[url] = bytes
                mediaRevision += 1
                if (contentPanelOpen && activeContentTabId == tab.id && contentScopeKey == scopeSnapshot) {
                    contentViewer = contentViewer?.copy(
                        loading = false,
                        bytes = bytes,
                        text = if (tab.kind in setOf("html", "markdown", "text")) bytes.decodeToString() else null,
                        error = null,
                    )
                }
            } catch (cause: CancellationException) {
                throw cause
            } catch (cause: Throwable) {
                if (contentPanelOpen && activeContentTabId == tab.id && contentScopeKey == scopeSnapshot) {
                    contentViewer = contentViewer?.copy(loading = false, error = logError(cause))
                }
            }
        }
    }

    fun selectContentTab(id: String) {
        ensureContentScope()
        val tab = contentTabs.firstOrNull { it.id == id } ?: return
        activeContentTabId = id
        saveContentTabs()
        showContentTab(tab)
    }

    fun closeContentTab(id: String) {
        ensureContentScope()
        val index = contentTabs.indexOfFirst { it.id == id }
        if (index < 0) return
        val next = contentTabs.filterNot { it.id == id }
        contentTabs = next
        if (activeContentTabId == id) {
            val replacement = next.getOrNull(index.coerceAtMost(next.lastIndex))
            if (replacement != null) {
                activeContentTabId = replacement.id
                showContentTab(replacement)
            } else {
                activeContentTabId = null
                contentViewer = null
                contentPanelOpen = false
            }
        }
        saveContentTabs()
    }

    fun openCurrentTabExternally() {
        val viewer = contentViewer ?: return
        val target = viewer.url
        if (target.isNullOrBlank()) return
        val absolute = if (target.startsWith("http://") || target.startsWith("https://")) target else "$baseUrl${if (target.startsWith("/")) target else "/$target"}"
        services.openUrl(absolute)
    }

    fun openAttachment(attachment: Attachment) {
        val mime = attachment.mime.orEmpty().lowercase()
        val title = attachment.title ?: attachment.alt ?: when (attachment.kind) {
            "audio" -> "voice note"
            "image" -> "image"
            "video" -> "video"
            else -> "attachment"
        }
        val kind = contentKind(attachment)
        if (attachment.html != null) {
            addOrSelectTab(
                ContentTab(
                    id = "attachment:${attachment.id}",
                    title = title,
                    kind = "html",
                    mime = attachment.mime,
                    html = attachment.html,
                ),
            )
            return
        }
        if (attachment.kind == "ui") {
            errorBanner = "this inline view has no markup"
            return
        }
        if (attachment.url.isBlank()) {
            errorBanner = "this attachment has no downloadable bytes yet"
            return
        }
        addOrSelectTab(
            ContentTab(
                id = "attachment:${attachment.id}",
                title = title,
                kind = kind,
                mime = attachment.mime,
                url = attachment.url,
            ),
        )
    }

    fun closeContentViewer() {
        contentPanelOpen = false
        contentViewer = null
        activeContentTabId = null
        saveContentTabs()
    }

    fun shareViewerContent() {
        val viewer = contentViewer ?: return
        val bytes = viewer.bytes ?: viewer.html?.encodeToByteArray() ?: viewer.text?.encodeToByteArray()
        if (bytes == null) {
            errorBanner = "nothing to share yet"
            return
        }
        val name = when (viewer.kind) {
            "html" -> if (viewer.title.endsWith(".html", ignoreCase = true)) viewer.title else "${viewer.title}.html"
            "markdown" -> if (viewer.title.endsWith(".md", ignoreCase = true)) viewer.title else "${viewer.title}.md"
            "text" -> if (viewer.title.contains('.')) viewer.title else "${viewer.title}.txt"
            else -> viewer.title
        }
        val mime = viewer.mime?.takeIf { it.isNotBlank() } ?: when (viewer.kind) {
            "html" -> "text/html"
            "markdown" -> "text/markdown"
            "text" -> "text/plain"
            "pdf" -> "application/pdf"
            "image" -> "image/*"
            "audio" -> "audio/*"
            "video" -> "video/*"
            else -> "application/octet-stream"
        }
        try {
            services.shareFile(name, mime, bytes)
        } catch (cause: Throwable) {
            errorBanner = "could not share the file — ${logError(cause)}"
        }
    }

    private val userId: String get() = me?.user?.id ?: "anon"

    private fun logError(cause: Throwable): String = when (cause) {
        is ApiException -> cause.message ?: "request failed (HTTP ${cause.status})"
        else -> cause.message ?: "network error"
    }

    init {
        scope.launch { bootstrap() }
    }

    private suspend fun bootstrap() {
        phase = EntryPhase.LOADING
        val savedBase = services.secure.getStringOrNull("base_url")?.takeIf { it.isNotBlank() } ?: services.defaultBridgeUrl
        val savedToken = services.secure.getStringOrNull("device_token")
        baseUrl = savedBase
        token = savedToken
        api.update(savedBase, savedToken)
        if (savedToken.isNullOrBlank()) {
            phase = EntryPhase.CONNECT
            return
        }
        try {
            val loaded = api.getMe()
            enterMain(loaded)
        } catch (cause: CancellationException) {
            throw cause
        } catch (cause: ApiException) {
            if (cause.status == 401) {
                clearToken()
                authError = "this device is no longer signed in — approve it again"
                phase = EntryPhase.CONNECT
            } else {
                connectError = logError(cause)
                phase = EntryPhase.CONNECT
            }
        } catch (cause: Throwable) {
            connectError = "could not reach the bridge — ${logError(cause)}"
            phase = EntryPhase.CONNECT
        }
    }

    private fun clearToken() {
        token = null
        services.secure.remove("device_token")
        services.secure.remove("device_id")
        api.update(baseUrl, null)
    }

    private fun resetSessionState() {
        pollJob?.cancel()
        streamJob?.cancel()
        authJob?.cancel()
        listRefreshJobs.values.forEach { it.cancel() }
        listRefreshJobs.clear()
        me = null
        agents = emptyList()
        sessionsByRuntime = emptyMap()
        details = emptyMap()
        notes = emptyList()
        noteDetails = emptyMap()
        reads = emptyMap()
        acks = emptyMap()
        drafts = emptyMap()
        pendingFiles = emptyMap()
        contentViewer = null
        contentTabs = emptyList()
        activeContentTabId = null
        contentPanelOpen = false
        contentScopeKey = null
        foregroundNotice = null
        noticeJob?.cancel()
        resetVoice()
        mediaCache.clear()
        selectedAgentId = null
        selectedRuntimeId = null
        selectedSessionId = null
        selectedNoteId = null
        agentPageId = null
        page = MainPage.CONVERSATION
        phoneTree = true
        refreshing = false
        sending = false
        devices = emptyList()
        activeArtifacts = null
        artifactHtml = null
        artifactUrl = null
    }

    private fun enterMain(loaded: Me) {
        me = loaded
        preferences = loaded.preferences
        reads = pruneMarks(mergeMarks(loadCachedReads(loaded.user.id), loaded.reads))
        acks = loaded.acks
        drafts = loadDrafts(loaded.user.id)
        streamCursor = services.settings.getStringOrNull("events.cursor.${loaded.user.id}")?.toLongOrNull()
        authCode = null
        authError = null
        connectError = null
        phase = EntryPhase.MAIN
        restoreSelection()
        scope.launch { refreshAll() }
        startPolling()
        startEvents()
    }

    private fun restoreSelection() {
        val saved = preferences.selection
        val picked = pickSelection(agents, sessionsByRuntime, saved)
        if (picked != null) {
            selectedAgentId = picked.agentId
            selectedRuntimeId = picked.runtimeId
            selectedSessionId = picked.sessionId
            if (picked.sessionId != null) phoneTree = false
        }
        val savedNote = preferences.notes?.selected
        if (savedNote != null && notes.any { it.id == savedNote }) {
            selectedNoteId = savedNote
            phoneTree = false
        }
    }

    private fun loadCachedReads(id: String): ReadMarks {
        val raw = services.settings.getStringOrNull("reads.$id") ?: return emptyMap()
        return runCatching { AviaryJson.decodeFromString(ReadsBody.serializer(), raw).reads }.getOrDefault(emptyMap())
    }

    private fun persistReads() {
        services.settings.putString("reads.$userId", AviaryJson.encodeToString(ReadsBody.serializer(), ReadsBody(reads)))
    }

    private fun loadDrafts(id: String): Map<String, String> {
        val raw = services.settings.getStringOrNull("drafts.$id") ?: return emptyMap()
        return runCatching { AviaryJson.decodeFromString(DraftStore.serializer(), raw).drafts }.getOrDefault(emptyMap())
    }

    private fun persistDrafts() {
        services.settings.putString("drafts.$userId", AviaryJson.encodeToString(DraftStore.serializer(), DraftStore(drafts)))
    }

    private fun savePrefs(transform: (UserPreferences) -> UserPreferences) {
        val next = transform(preferences)
        preferences = next
        me = me?.copy(preferences = next)
        services.settings.putString("prefs.$userId", AviaryJson.encodeToString(UserPreferences.serializer(), next))
        prefsSaveJob?.cancel()
        prefsSaveJob = scope.launch {
            delay(180)
            runCatching { api.savePreferences(next) }
        }
    }

    // ---- device sign-in -------------------------------------------------------------------

    fun startDeviceSignIn(input: String) {
        if (connectBusy) return
        val normalized = normalizeBridgeUrl(input)
        if (normalized == null) {
            connectError = "enter a valid bridge URL (HTTPS; plain HTTP only for localhost or 10.0.2.2)"
            return
        }
        connectBusy = true
        connectError = null
        authError = null
        scope.launch {
            try {
                api.update(normalized, null)
                api.authConfig()
                baseUrl = normalized
                services.secure.putString("base_url", normalized)
                val platformLabel = when (services.platform) {
                    "android" -> "Android"
                    "ios" -> "iOS"
                    else -> "device"
                }
                val code = api.requestDeviceCode("Aviary on $platformLabel", services.platform)
                authCode = code
                authStatus = "pending"
                authError = null
                phase = EntryPhase.AUTHORIZING
                services.openUrl(code.verificationUrl)
                startAuthPolling(code)
            } catch (cause: CancellationException) {
                throw cause
            } catch (cause: Throwable) {
                connectError = "could not start sign-in — ${logError(cause)}"
            } finally {
                connectBusy = false
            }
        }
    }

    fun retryConnect() {
        scope.launch { bootstrap() }
    }

    fun reopenApprovalPage() {
        authCode?.let { services.openUrl(it.verificationUrl) }
    }

    fun cancelDeviceSignIn() {
        authJob?.cancel()
        authCode = null
        authStatus = "idle"
        authError = null
        phase = EntryPhase.CONNECT
    }

    private fun startAuthPolling(code: DeviceCodeResponse) {
        authJob?.cancel()
        authJob = scope.launch {
            val expiresAt = IsoTime.parseMillis(code.expiresAt) ?: (nowMillis() + 10 * 60_000)
            while (isActive) {
                delay(max(1000L, code.interval * 1000L))
                if (nowMillis() > expiresAt + 5_000) {
                    authStatus = "expired"
                    authError = "this sign-in request expired — start again"
                    return@launch
                }
                val result = try {
                    api.pollDeviceToken(code.deviceCode)
                } catch (cause: CancellationException) {
                    throw cause
                } catch (_: Throwable) {
                    continue
                }
                when (result.status) {
                    "pending" -> continue
                    "approved" -> {
                        val issued = result.token
                        if (issued.isNullOrBlank()) {
                            authStatus = "error"
                            authError = "the bridge approved the device without a token"
                            return@launch
                        }
                        authStatus = "approved"
                        try {
                            token = issued
                            services.secure.putString("device_token", issued)
                            result.deviceId?.let { services.secure.putString("device_id", it) }
                            api.update(baseUrl, issued)
                            val loaded = api.getMe()
                            enterMain(loaded)
                        } catch (cause: CancellationException) {
                            throw cause
                        } catch (cause: Throwable) {
                            authStatus = "error"
                            authError = "could not finish sign-in — ${logError(cause)}"
                        }
                        return@launch
                    }
                    "denied" -> {
                        authStatus = "denied"
                        authError = "the request was denied in the browser"
                        return@launch
                    }
                    "expired" -> {
                        authStatus = "expired"
                        authError = "this sign-in request expired — start again"
                        return@launch
                    }
                    else -> {
                        authStatus = "error"
                        authError = "this sign-in request is no longer available — start again"
                        return@launch
                    }
                }
            }
        }
    }

    // ---- fleet, sessions and polling ------------------------------------------------------

    private fun startPolling() {
        pollJob?.cancel()
        pollJob = scope.launch {
            while (isActive && phase == EntryPhase.MAIN) {
                delay(5_000)
                if (phase == EntryPhase.MAIN) {
                    refreshAll(silent = true)
                    refreshSelected(silent = true)
                }
            }
        }
    }

    private fun startEvents() {
        streamJob?.cancel()
        streamJob = scope.launch {
            var backoff = 1000L
            while (isActive && phase == EntryPhase.MAIN) {
                try {
                    api.events(streamCursor).collect { frame ->
                        backoff = 1000L
                        handleFrame(frame)
                    }
                } catch (cause: CancellationException) {
                    throw cause
                } catch (cause: ApiException) {
                    if (cause.status == 401) {
                        handleUnauthorized()
                        return@launch
                    }
                } catch (_: Throwable) {
                    // reconnect after a short backoff; the router/lifecycle also polls
                }
                delay(backoff)
                backoff = minOf(backoff * 2, 10_000L)
            }
        }
    }

    private fun handleUnauthorized() {
        authError = "this device is no longer signed in — approve it again"
        clearToken()
        resetSessionState()
        phase = EntryPhase.CONNECT
    }

    private fun updateCursor(value: Long?) {
        if (value == null || value < 0) return
        streamCursor = value
        services.settings.putString("events.cursor.$userId", value.toString())
    }

    private fun handleFrame(frame: SseFrame) {
        val frameId = frame.id?.toLongOrNull()
        when (frame.event) {
            "aviary/sync" -> {
                updateCursor(frameId)
                runCatching { AviaryJson.decodeFromString(EventPin.serializer(), frame.data) }
                    .getOrNull()?.seq?.let { updateCursor(it) }
            }
            "aviary/reset" -> {
                updateCursor(frameId)
                runCatching { AviaryJson.decodeFromString(EventPin.serializer(), frame.data) }
                    .getOrNull()?.seq?.let { updateCursor(it) }
                scope.launch {
                    refreshAll(silent = true)
                    refreshSelected(silent = true)
                }
            }
            "aviary/say" -> {
                updateCursor(frameId)
                val payload = runCatching { AviaryJson.decodeFromString(SayEvent.serializer(), frame.data) }.getOrNull() ?: return
                val agent = payload.agent ?: selectedAgentId ?: return
                val sessionId = payload.sessionId ?: return
                val item = payload.item ?: return
                if (selectedNoteId == null && agent == selectedAgentId && sessionId == selectedSessionId) {
                    val key = readKey(agent, selectedRuntimeId ?: "", sessionId)
                    val current = details[key] ?: return
                    if (current.items.none { it.id == item.id }) {
                        details = details + (key to current.copy(items = mergeTranscript(current.items, listOf(item))))
                    }
                }
                scheduleListRefresh(agent)
            }
            "aviary/closed" -> {
                updateCursor(frameId)
                val payload = runCatching { AviaryJson.decodeFromString(ClosedEvent.serializer(), frame.data) }.getOrNull() ?: return
                val agent = payload.agent ?: selectedAgentId ?: return
                val sessionId = payload.sessionId ?: return
                val closed = payload.closed ?: return
                applySessionEvent(agent, sessionId) { it.copy(closed = closed) }
            }
            "aviary/progress" -> {
                updateCursor(frameId)
                val payload = runCatching { AviaryJson.decodeFromString(ProgressEvent.serializer(), frame.data) }.getOrNull() ?: return
                val agent = payload.agent ?: selectedAgentId ?: return
                val sessionId = payload.sessionId ?: return
                applySessionEvent(agent, sessionId) { session ->
                    val list = session.progress.orEmpty()
                    val next = when {
                        payload.removed == true && payload.taskId != null -> list.filter { it.id != payload.taskId }
                        payload.task != null -> {
                            val task = payload.task
                            if (list.any { it.id == task.id }) list.map { if (it.id == task.id) task else it } else list + task
                        }
                        else -> list
                    }
                    session.copy(progress = next)
                }
            }
            "aviary/item" -> {
                updateCursor(frameId)
                val payload = runCatching { AviaryJson.decodeFromString(ItemEvent.serializer(), frame.data) }.getOrNull() ?: return
                val agent = payload.agent ?: selectedAgentId ?: return
                val sessionId = payload.sessionId ?: return
                if (selectedNoteId != null || agent != selectedAgentId || sessionId != selectedSessionId) return
                val key = readKey(agent, selectedRuntimeId ?: "", sessionId)
                val current = details[key] ?: return
                val items = if (!payload.items.isNullOrEmpty()) mergeTranscript(current.items, payload.items) else current.items
                details = details + (key to current.copy(title = payload.title ?: current.title, items = items, lastError = null))
            }
            "aviary/row" -> {
                updateCursor(frameId)
                val payload = runCatching { AviaryJson.decodeFromString(RowEvent.serializer(), frame.data) }.getOrNull() ?: return
                val agent = payload.agent ?: selectedAgentId ?: return
                val sessionId = payload.sessionId ?: return
                val row = payload.session ?: return
                val meta = row.copy(items = emptyList(), artifacts = emptyList(), approvals = emptyList())
                applySessionEvent(agent, sessionId) { current ->
                    current.copy(
                        title = meta.title,
                        status = meta.status,
                        updatedAt = meta.updatedAt ?: current.updatedAt,
                        progress = meta.progress ?: current.progress,
                        lastError = meta.lastError,
                        closed = meta.closed ?: current.closed,
                        waitingOn = meta.waitingOn,
                        model = meta.model,
                        context = meta.context,
                        lease = meta.lease,
                        tags = meta.tags,
                    )
                }
            }
            "user/message", "assistant/message", "tool/start", "tool/result", "turn/start", "turn/end",
            "session/title", "approval/request" -> {
                updateCursor(frameId)
                val payload = runCatching { AviaryJson.decodeFromString(HostEvent.serializer(), frame.data) }.getOrNull() ?: return
                val agent = payload.agent ?: selectedAgentId ?: return
                val sessionId = payload.sessionId ?: return
                scheduleListRefresh(agent)
                if (selectedNoteId == null && agent == selectedAgentId && sessionId == selectedSessionId) {
                    scope.launch { refreshSelected(silent = true) }
                }
                if (frame.event == "turn/end" || frame.event == "approval/request") {
                    showForegroundNotice(agent, sessionId, frame.event)
                }
            }
        }
    }

    private fun applySessionEvent(agentId: String, sessionId: String, transform: (Session) -> Session) {
        val runtimes = agents.firstOrNull { it.id == agentId }?.runtimes?.map { it.id } ?: emptyList()
        var updated = sessionsByRuntime
        for (runtimeId in runtimes) {
            val key = "$agentId/$runtimeId"
            val rows = updated[key] ?: continue
            if (rows.none { it.id == sessionId }) continue
            updated = updated + (key to rows.map { if (it.id == sessionId) transform(it) else it })
        }
        if (updated !== sessionsByRuntime) sessionsByRuntime = updated
        var nextDetails = details
        for (runtimeId in runtimes) {
            val scopeKey = readKey(agentId, runtimeId, sessionId)
            val current = nextDetails[scopeKey] ?: continue
            nextDetails = nextDetails + (scopeKey to transform(current))
        }
        if (nextDetails !== details) details = nextDetails
    }

    private fun scheduleListRefresh(agentId: String) {
        listRefreshJobs[agentId]?.cancel()
        listRefreshJobs[agentId] = scope.launch {
            delay(180)
            refreshListsOnly(agentId)
        }
    }

    fun refreshAll(silent: Boolean = false) {
        if (phase != EntryPhase.MAIN || refreshing) return
        if (!silent) errorBanner = null
        refreshing = true
        scope.launch {
            try {
                val loadedAgents = api.listAgents()
                agents = loadedAgents
                val previous = sessionsByRuntime
                val next = LinkedHashMap<String, List<Session>>()
                val jobs = loadedAgents.flatMap { agent ->
                    agent.runtimes.map { runtime ->
                        scope.async {
                            val key = "${agent.id}/${runtime.id}"
                            val result = runCatching { api.listSessions(agent.id, runtime.id) }
                            key to result.getOrNull()
                        }
                    }
                }
                val results = jobs.awaitAll()
                // Drop keys for agents/runtimes that vanished; keep last known rows for a failed runtime.
                for (agent in loadedAgents) {
                    for (runtime in agent.runtimes) {
                        val key = "${agent.id}/${runtime.id}"
                        val fresh = results.firstOrNull { it.first == key }?.second
                        next[key] = fresh ?: previous[key] ?: emptyList()
                    }
                }
                sessionsByRuntime = next
                refreshNotesInternal()
                ensureSelection()
                baselineUnread()
                refreshSelected(silent = true)
            } catch (cause: CancellationException) {
                throw cause
            } catch (cause: ApiException) {
                if (cause.status == 401) handleUnauthorized() else if (!silent) errorBanner = logError(cause)
            } catch (cause: Throwable) {
                if (!silent) errorBanner = "could not refresh — ${logError(cause)}"
            } finally {
                refreshing = false
            }
        }
    }

    fun refreshListsOnly(agentId: String) {
        if (phase != EntryPhase.MAIN) return
        scope.launch {
            val agent = agents.firstOrNull { it.id == agentId } ?: return@launch
            var next = sessionsByRuntime
            for (runtime in agent.runtimes) {
                val key = "$agentId/${runtime.id}"
                val fresh = runCatching { api.listSessions(agentId, runtime.id) }.getOrNull() ?: continue
                next = next + (key to mergeRows(next[key].orEmpty(), fresh))
            }
            sessionsByRuntime = next
            baselineUnread()
        }
    }

    private fun mergeRows(current: List<Session>, changed: List<Session>): List<Session> {
        if (changed.isEmpty()) return current
        val byId = LinkedHashMap<String, Session>()
        for (row in current) byId[row.id] = row
        for (row in changed) byId[row.id] = row
        return byId.values.toList()
    }

    private suspend fun refreshNotesInternal() {
        if (!notesAvailable) return
        val result = runCatching { api.listSelfSessions() }
        val rows = result.getOrNull()
        if (rows == null) {
            if ((result.exceptionOrNull() as? ApiException)?.status == 404) notesAvailable = false
            return
        }
        notes = rows
    }

    private fun ensureSelection() {
        val visibleAgents = agents.filter { it.id !in hiddenAgents }
        if (selectedAgentId != null && agents.none { it.id == selectedAgentId }) {
            selectedAgentId = null
            selectedRuntimeId = null
            selectedSessionId = null
        }
        if (selectedAgentId == null) {
            val picked = pickSelection(visibleAgents.ifEmpty { agents }, sessionsByRuntime, preferences.selection)
            if (picked != null) {
                selectedAgentId = picked.agentId
                selectedRuntimeId = picked.runtimeId
                selectedSessionId = picked.sessionId
            } else {
                val first = agents.firstOrNull { it.id !in hiddenAgents && it.runtimes.isNotEmpty() } ?: agents.firstOrNull { it.runtimes.isNotEmpty() }
                val runtime = first?.runtimes?.firstOrNull { it.reachable } ?: first?.runtimes?.firstOrNull()
                if (first != null && runtime != null) {
                    selectedAgentId = first.id
                    selectedRuntimeId = runtime.id
                    selectedSessionId = sortSessions(sessionsByRuntime["${first.id}/${runtime.id}"].orEmpty()).firstOrNull()?.id
                }
            }
        }
        if (selectedNoteId == null && selectedSessionId == null) {
            val savedNote = preferences.notes?.selected
            if (savedNote != null && notes.any { it.id == savedNote }) selectedNoteId = savedNote
        }
    }

    private fun baselineUnread() {
        var next = reads
        var changed = false
        for ((key, rows) in sessionsByRuntime) {
            for (session in rows) {
                val scopeKey = "${key}|${session.id}"
                if (next[scopeKey] != null) continue
                if (!unreadTracked(session)) continue
                val mark = baselineMark(session) ?: continue
                next = next + (scopeKey to mark)
                changed = true
            }
        }
        if (changed) {
            reads = next
            persistReads()
            scheduleSaveReads()
        }
    }

    private fun scheduleSaveReads() {
        readsSaveJob?.cancel()
        readsSaveJob = scope.launch {
            delay(350)
            val current = reads
            val merged = runCatching { api.saveReads(current) }.getOrNull() ?: return@launch
            val after = mergeMarks(reads, merged)
            if (!sameMarks(after, reads)) {
                reads = after
                persistReads()
            }
        }
    }

    private fun markRead(session: Session) {
        if (selectedNoteId != null) return
        if (page != MainPage.CONVERSATION) return
        if (!wideLayout && phoneTree) return
        val agent = selectedAgentId ?: return
        val runtime = selectedRuntimeId ?: return
        val scopeKey = readKey(agent, runtime, session.id)
        val last = lastLine(session.items)
        val next = ReadMark(
            id = last?.id,
            at = last?.at,
            u = stamp(session.updatedAt) ?: stamp(session.createdAt),
        )
        val advanced = advanceMark(reads[scopeKey], next)
        val prev = reads[scopeKey]
        if (prev != null && prev.id == advanced.id && prev.at == advanced.at && prev.u == advanced.u) return
        reads = reads + (scopeKey to advanced)
        persistReads()
        scheduleSaveReads()
    }

    private fun ensureValidSelected() {
        val agent = selectedAgentId
        val runtime = selectedRuntimeId
        if (agent != null && runtime != null) {
            val rows = sessionsByRuntime["$agent/$runtime"]
            if (rows != null && selectedSessionId != null && rows.none { it.id == selectedSessionId }) {
                selectedSessionId = sortSessions(rows).firstOrNull()?.id
            }
        }
    }

    fun selectSession(agentId: String, runtimeId: String, sessionId: String?) {
        cancelVoice()
        leaveContentScope()
        selectedNoteId = null
        selectedAgentId = agentId
        selectedRuntimeId = runtimeId
        selectedSessionId = sessionId
        page = MainPage.CONVERSATION
        phoneTree = false
        savePrefs {
            it.copy(
                selection = SessionSelection(agentId, runtimeId, sessionId),
                notes = (it.notes ?: com.aviary.app.model.NotesPrefs()).copy(selected = null),
            )
        }
        ensureContentScope()
        if (sessionId != null) scope.launch { refreshSelected() }
    }

    fun selectNote(noteId: String) {
        cancelVoice()
        leaveContentScope()
        selectedNoteId = noteId
        page = MainPage.CONVERSATION
        phoneTree = false
        savePrefs { it.copy(notes = (it.notes ?: com.aviary.app.model.NotesPrefs()).copy(selected = noteId)) }
        ensureContentScope()
        scope.launch { refreshSelected() }
    }

    fun refreshSelected(silent: Boolean = false) {
        if (phase != EntryPhase.MAIN) return
        val noteId = selectedNoteId
        if (noteId != null) {
            scope.launch {
                try {
                    val fetched = api.getSelfSession(noteId)
                    val prev = noteDetails[noteId]
                    val merged = mergeDetail(prev, fetched)
                    noteDetails = noteDetails + (noteId to merged)
                    notes = notes.map { if (it.id == noteId) summaryOf(merged) else it }
                } catch (cause: CancellationException) {
                    throw cause
                } catch (cause: ApiException) {
                    if (cause.status == 401) handleUnauthorized()
                    else if (!silent) errorBanner = logError(cause)
                } catch (cause: Throwable) {
                    if (!silent) errorBanner = logError(cause)
                }
            }
            return
        }
        val agent = selectedAgentId ?: return
        val runtime = selectedRuntimeId ?: return
        val sessionId = selectedSessionId ?: return
        scope.launch {
            try {
                val fetched = api.getSession(agent, sessionId)
                val key = readKey(agent, runtime, sessionId)
                val prev = details[key]
                val merged = mergeDetail(prev, fetched)
                details = details + (key to merged)
                markRead(merged)
            } catch (cause: CancellationException) {
                throw cause
            } catch (cause: ApiException) {
                if (cause.status == 401) handleUnauthorized()
                else if (!silent) errorBanner = logError(cause)
            } catch (cause: Throwable) {
                if (!silent) errorBanner = logError(cause)
            }
        }
    }

    private fun mergeDetail(prev: Session?, fetched: Session): Session {
        if (prev == null) return fetched
        val local = prev.items.filter { isLocalLine(it) }
        val mergedItems = com.aviary.app.domain.mergeLocalItems(
            mergeTranscript(prev.items.filter { !isLocalLine(it) }, fetched.items.filter { !isLocalLine(it) }),
            local,
        )
        val keepOlder = if (prev.items.size > fetched.items.size) prev.items.filter { p -> fetched.items.none { it.id == p.id } && !isLocalLine(p) } else emptyList()
        return fetched.copy(
            items = mergeTranscript(mergedItems, keepOlder),
            hasMore = if (prev.items.size > fetched.items.size) prev.hasMore ?: fetched.hasMore else fetched.hasMore,
            cursor = if (prev.items.size > fetched.items.size) prev.cursor ?: fetched.cursor else fetched.cursor,
            focusing = if (prev.focusing == true && fetched.items.any { it.role == "user" && !isLocalLine(it) }) false else prev.focusing,
        )
    }

    private fun summaryOf(session: Session): Session = session.copy(items = emptyList(), artifacts = emptyList(), approvals = emptyList())

    fun loadEarlier() {
        val session = activeSession ?: return
        if (activeIsNote) return
        val agent = selectedAgentId ?: return
        val runtime = selectedRuntimeId ?: return
        val sessionId = session.id
        val cursor = session.cursor ?: return
        if (session.hasMore != true) return
        scope.launch {
            try {
                val older = api.getSession(agent, sessionId, before = cursor)
                val key = readKey(agent, runtime, sessionId)
                val current = details[key] ?: session
                val merged = mergeDetail(current, older).copy(
                    hasMore = older.hasMore,
                    cursor = older.cursor,
                )
                details = details + (key to merged)
            } catch (cause: CancellationException) {
                throw cause
            } catch (cause: Throwable) {
                errorBanner = logError(cause)
            }
        }
    }

    fun createSession(agentId: String, runtimeId: String) {
        val agent = agents.firstOrNull { it.id == agentId } ?: return
        val runtime = agent.runtimes.firstOrNull { it.id == runtimeId } ?: agent.runtimes.firstOrNull() ?: return
        val capabilities = runtime.capabilities
        if (capabilities.createSession == false) {
            errorBanner = "this harness cannot create sessions"
            return
        }
        scope.launch {
            try {
                val created = api.createSession(agentId)
                val key = "$agentId/${runtime.id}"
                sessionsByRuntime = sessionsByRuntime + (key to mergeRows(sessionsByRuntime[key].orEmpty(), listOf(created)))
                selectSession(agentId, runtime.id, created.id)
            } catch (cause: CancellationException) {
                throw cause
            } catch (cause: Throwable) {
                errorBanner = "could not create a session — ${logError(cause)}"
            }
        }
    }

    fun createNote() {
        if (!notesAvailable) return
        scope.launch {
            try {
                val created = api.createSelfSession()
                notes = listOf(created) + notes
                noteDetails = noteDetails + (created.id to created)
                selectNote(created.id)
            } catch (cause: CancellationException) {
                throw cause
            } catch (cause: Throwable) {
                errorBanner = "could not create a note — ${logError(cause)}"
            }
        }
    }

    private fun applyNoteMeta(noteId: String, updated: Session) {
        val current = noteDetails[noteId]
        if (current != null) {
            noteDetails = noteDetails + (noteId to current.copy(
                title = updated.title,
                tags = updated.tags,
                closed = updated.closed,
                updatedAt = updated.updatedAt ?: current.updatedAt,
            ))
        }
        notes = notes.map { row ->
            if (row.id == noteId) row.copy(
                title = updated.title,
                tags = updated.tags,
                closed = updated.closed,
                updatedAt = updated.updatedAt ?: row.updatedAt,
            ) else row
        }
    }

    fun renameSession(
        agentId: String,
        runtimeId: String,
        sessionId: String,
        title: String,
        onResult: (String?) -> Unit = {},
    ) {
        val cleaned = title.trim()
        if (cleaned.length > 120) {
            onResult("a session title can be at most 120 characters")
            return
        }
        scope.launch {
            try {
                val saved = api.renameSession(agentId, sessionId, cleaned)
                val runtimeKey = "$agentId/$runtimeId"
                sessionsByRuntime = sessionsByRuntime + (runtimeKey to sessionsByRuntime[runtimeKey].orEmpty().map {
                    if (it.id == sessionId) it.copy(title = saved) else it
                })
                val scopeKey = readKey(agentId, runtimeId, sessionId)
                val current = details[scopeKey]
                if (current != null) details = details + (scopeKey to current.copy(title = saved))
                onResult(null)
            } catch (cause: CancellationException) {
                throw cause
            } catch (cause: Throwable) {
                val message = logError(cause)
                errorBanner = "could not rename this chat — $message"
                onResult(message)
            }
        }
    }

    fun renameCurrentSession(title: String, onResult: (String?) -> Unit = {}) {
        if (activeIsNote) {
            selectedNoteId?.let { renameNote(it, title, onResult) }
            return
        }
        val agent = selectedAgentId ?: return
        val runtime = selectedRuntimeId ?: return
        val sessionId = selectedSessionId ?: return
        renameSession(agent, runtime, sessionId, title, onResult)
    }

    fun setNoteClosed(noteId: String, closed: Boolean) {
        scope.launch {
            try {
                val updated = api.setSelfSessionClosed(noteId, closed)
                applyNoteMeta(noteId, updated)
                if (closed && selectedNoteId == noteId) {
                    selectedNoteId = null
                    phoneTree = true
                }
            } catch (cause: CancellationException) {
                throw cause
            } catch (cause: Throwable) {
                errorBanner = if (closed) "could not close the note — ${logError(cause)}" else "could not reopen the note — ${logError(cause)}"
            }
        }
    }

    fun renameNote(noteId: String, title: String, onResult: (String?) -> Unit = {}) {
        val cleaned = title.trim()
        if (cleaned.length > 120) {
            onResult("a note title can be at most 120 characters")
            return
        }
        scope.launch {
            try {
                val updated = api.updateNote(noteId, com.aviary.app.model.NoteUpdate(title = cleaned))
                applyNoteMeta(noteId, updated)
                onResult(null)
            } catch (cause: CancellationException) {
                throw cause
            } catch (cause: Throwable) {
                val message = logError(cause)
                errorBanner = "could not rename the note — $message"
                onResult(message)
            }
        }
    }

    fun setNoteTags(noteId: String, tags: List<String>, onResult: (String?) -> Unit = {}) {
        scope.launch {
            try {
                val updated = api.updateNote(noteId, com.aviary.app.model.NoteUpdate(tags = tags))
                applyNoteMeta(noteId, updated)
                onResult(null)
            } catch (cause: CancellationException) {
                throw cause
            } catch (cause: Throwable) {
                val message = logError(cause)
                errorBanner = "could not save note tags — $message"
                onResult(message)
            }
        }
    }

    fun deleteNote(noteId: String, onResult: (String?) -> Unit = {}) {
        scope.launch {
            try {
                if (!api.deleteNote(noteId)) throw ApiException(404, "no such note")
                notes = notes.filterNot { it.id == noteId }
                noteDetails = noteDetails - noteId
                if (selectedNoteId == noteId) {
                    selectedNoteId = null
                    phoneTree = true
                }
                if (preferences.notes?.selected == noteId) {
                    savePrefs { it.copy(notes = (it.notes ?: com.aviary.app.model.NotesPrefs()).copy(selected = null)) }
                }
                onResult(null)
            } catch (cause: CancellationException) {
                throw cause
            } catch (cause: Throwable) {
                val message = logError(cause)
                errorBanner = "could not delete the note — $message"
                onResult(message)
            }
        }
    }

    fun isPinned(scopeKey: String): Boolean = preferences.pinnedSessions.orEmpty().contains(scopeKey)

    fun togglePinnedScope(scopeKey: String) {
        if (scopeKey.isBlank()) return
        savePrefs { prefs ->
            val next = prefs.pinnedSessions.orEmpty().toMutableList()
            if (!next.remove(scopeKey)) next.add(0, scopeKey)
            prefs.copy(pinnedSessions = next.take(50))
        }
    }

    fun togglePinCurrent() {
        val scopeKey = if (activeIsNote) {
            selectedNoteId?.let(::noteScope) ?: return
        } else {
            val agent = selectedAgentId ?: return
            val runtime = selectedRuntimeId ?: return
            val sessionId = selectedSessionId ?: return
            readKey(agent, runtime, sessionId)
        }
        togglePinnedScope(scopeKey)
    }

    fun toggleNotePin(noteId: String) = togglePinnedScope(noteScope(noteId))

    fun setChatHue(scopeKey: String, hue: Int?) {
        if (scopeKey.isBlank()) return
        savePrefs { prefs ->
            val next = prefs.chatHues.orEmpty().toMutableMap()
            if (hue == null) next.remove(scopeKey) else next[scopeKey] = hue.mod(360)
            prefs.copy(chatHues = next)
        }
    }

    fun updateAgentTags(agentId: String, tags: List<String>, onResult: (String?) -> Unit = {}) {
        scope.launch {
            try {
                val stored = api.setAgentTags(agentId, tags)
                agents = agents.map { if (it.id == agentId) it.copy(tags = stored) else it }
                onResult(null)
            } catch (cause: CancellationException) {
                throw cause
            } catch (cause: Throwable) {
                val message = logError(cause)
                errorBanner = "could not save agent tags — $message"
                onResult(message)
            }
        }
    }

    fun sendMessage(text: String) {
        val session = activeSession ?: run {
            // If a session was selected but its transcript has not loaded yet, load and keep the draft.
            refreshSelected()
            return
        }
        val key = activeKeyForServer
        val files = pendingFilesFor(key)
        if (text.isBlank() && files.isEmpty()) return
        if (sending) return
        sending = true
        errorBanner = null
        val isNote = activeIsNote
        val localId = "local-${nowMillis()}-${localCounter++}"
        val nowIso = IsoTime.format(nowMillis())
        val sender = me?.user?.let { com.aviary.app.model.SessionParty("human", it.id, it.name, it.avatar?.let { image -> com.aviary.app.model.AvatarTheme(image = image) }) }
        val localAttachments = files.mapIndexed { index, file ->
            Attachment(
                id = "$localId-$index",
                kind = when {
                    file.mime.startsWith("image/") -> "image"
                    file.mime.startsWith("audio/") -> "audio"
                    file.mime.startsWith("video/") -> "video"
                    else -> "file"
                },
                url = "",
                mime = file.mime,
                title = file.name,
                size = file.bytes.size.toLong(),
            )
        }.takeIf { it.isNotEmpty() }
        val localItem = SessionItem(id = localId, role = "user", sender = sender, text = text, at = nowIso, attachments = localAttachments)

        if (isNote) {
            val noteId = selectedNoteId!!
            val current = noteDetails[noteId] ?: session
            noteDetails = noteDetails + (noteId to current.copy(focusing = true, items = mergeTranscript(current.items, listOf(localItem))))
            updateDraft("", key)
            scope.launch {
                try {
                    val updated = api.sendSelfMessage(noteId, text, files = files)
                    pendingFiles = pendingFiles - key
                    val prev = noteDetails[noteId]
                    noteDetails = noteDetails + (noteId to mergeDetail(prev, updated).copy(focusing = false))
                    notes = notes.map { if (it.id == noteId) summaryOf(updated) else it }
                } catch (cause: CancellationException) {
                    throw cause
                } catch (cause: Throwable) {
                    val cur = noteDetails[noteId]
                    if (cur != null) {
                        noteDetails = noteDetails + (noteId to cur.copy(
                            focusing = false,
                            items = cur.items.map { if (it.id == localId) it.copy(undelivered = true) else it },
                        ))
                    }
                    errorBanner = "could not save the note — ${logError(cause)}"
                } finally {
                    sending = false
                }
            }
            return
        }

        val agentId = selectedAgentId!!
        val runtimeId = selectedRuntimeId!!
        val sessionId = session.id
        val scopeKey = readKey(agentId, runtimeId, sessionId)
        val current = details[scopeKey] ?: session
        details = details + (scopeKey to current.copy(focusing = true, items = mergeTranscript(current.items, listOf(localItem))))
        updateDraft("", key)
        val mode = if (sessionStatusOf(current).label == "thinking") "steer" else "turn"
        scope.launch {
            try {
                val uploaded = files.map { file -> api.uploadFile(agentId, sessionId, file.name, file.mime, file.bytes) }
                val sent = api.sendMessage(agentId, sessionId, text, mode, uploaded = uploaded.takeIf { it.isNotEmpty() })
                if (sent == null) {
                    val cur = details[scopeKey]
                    if (cur != null) {
                        details = details + (scopeKey to cur.copy(
                            focusing = false,
                            items = cur.items.map { if (it.id == localId) it.copy(undelivered = true) else it },
                        ))
                    }
                    errorBanner = "the message was not delivered"
                    if ((drafts[key] ?: "").isEmpty()) updateDraft(text, key)
                } else {
                    pendingFiles = pendingFiles - key
                    val cur = details[scopeKey]
                    if (cur != null) details = details + (scopeKey to cur.copy(focusing = false))
                    refreshSelected(silent = true)
                    refreshListsOnly(agentId)
                }
            } catch (cause: CancellationException) {
                throw cause
            } catch (cause: ApiException) {
                if (cause.status == 401) handleUnauthorized()
                else {
                    val cur = details[scopeKey]
                    if (cur != null) {
                        details = details + (scopeKey to cur.copy(
                            focusing = false,
                            items = cur.items.map { if (it.id == localId) it.copy(undelivered = true) else it },
                        ))
                    }
                    errorBanner = "the message was not delivered — ${cause.message}"
                    if ((drafts[key] ?: "").isEmpty()) updateDraft(text, key)
                }
            } catch (cause: Throwable) {
                val cur = details[scopeKey]
                if (cur != null) {
                    details = details + (scopeKey to cur.copy(
                        focusing = false,
                        items = cur.items.map { if (it.id == localId) it.copy(undelivered = true) else it },
                    ))
                }
                errorBanner = "the message was not delivered — ${logError(cause)}"
                if ((drafts[key] ?: "").isEmpty()) updateDraft(text, key)
            } finally {
                sending = false
            }
        }
    }

    fun interruptCurrent() {
        if (activeIsNote) return
        val agent = selectedAgentId ?: return
        val sessionId = selectedSessionId ?: return
        scope.launch {
            runCatching { api.interruptSession(agent, sessionId) }
            refreshSelected(silent = true)
            refreshListsOnly(agent)
        }
    }

    fun closeCurrentSession(closed: Boolean) {
        if (activeIsNote) {
            selectedNoteId?.let { setNoteClosed(it, closed) }
            return
        }
        val agent = selectedAgentId ?: return
        val sessionId = selectedSessionId ?: return
        scope.launch {
            val ok = runCatching { api.setSessionClosed(agent, sessionId, closed) }.getOrDefault(false)
            if (!ok) errorBanner = if (closed) "could not close this chat" else "could not reopen this chat"
            else {
                if (closed) {
                    selectedSessionId = null
                    phoneTree = true
                }
                refreshListsOnly(agent)
                refreshSelected(silent = true)
            }
        }
    }

    fun decideApproval(approvalId: String, choice: String) {
        scope.launch {
            val ok = runCatching { api.decideApproval(approvalId, choice) }.getOrDefault(false)
            if (!ok) errorBanner = "the approval was refused"
            refreshSelected(silent = true)
        }
    }

    fun acknowledgeError(session: Session) {
        val error = session.lastError ?: return
        val agent = selectedAgentId ?: return
        val runtime = selectedRuntimeId ?: return
        val scopeKey = readKey(agent, runtime, session.id)
        val next = com.aviary.app.domain.acknowledgeError(acks, scopeKey, error, session.updatedAt ?: session.createdAt)
        acks = next
        acksSaveJob?.cancel()
        acksSaveJob = scope.launch {
            delay(250)
            runCatching { api.saveAcks(next) }
        }
    }

    fun isErrorAcknowledged(session: Session): Boolean {
        val error = session.lastError ?: return true
        val agent = selectedAgentId ?: return false
        val runtime = selectedRuntimeId ?: return false
        return com.aviary.app.domain.isErrorAcknowledged(acks, readKey(agent, runtime, session.id), error, session.updatedAt ?: session.createdAt)
    }

    // ---- settings, devices and account ----------------------------------------------------

    fun setScheme(scheme: String?) = savePrefs { it.copy(scheme = scheme) }
    fun setTypeScale(scale: String) = savePrefs { it.copy(typeScale = scale) }
    fun setAccentHue(hue: Int?) = savePrefs { it.copy(accentHue = hue) }
    fun setPrivacyMode(mode: String) = savePrefs { it.copy(privacyMode = mode) }
    fun setAgentVisible(agentId: String, visible: Boolean) = savePrefs { prefs ->
        val current = prefs.hiddenAgents.orEmpty().toMutableSet()
        if (visible) current.remove(agentId) else current.add(agentId)
        prefs.copy(hiddenAgents = current.toList())
    }

    fun renameSelf(name: String, onResult: (String?) -> Unit = {}) {
        val trimmed = name.trim()
        if (trimmed.isEmpty()) {
            onResult("a display name is required")
            return
        }
        if (trimmed.length > 200) {
            onResult("a display name can be at most 200 characters")
            return
        }
        scope.launch {
            try {
                val updated = api.updateMe(trimmed)
                me = me?.copy(user = updated.user)
                onResult(null)
            } catch (cause: CancellationException) {
                throw cause
            } catch (cause: Throwable) {
                val message = logError(cause)
                errorBanner = "could not update your name — $message"
                onResult(message)
            }
        }
    }

    fun loadDevices() {
        if (devicesLoading) return
        devicesLoading = true
        scope.launch {
            try {
                devices = api.listDevices()
            } catch (cause: CancellationException) {
                throw cause
            } catch (cause: Throwable) {
                errorBanner = "could not load devices — ${logError(cause)}"
            } finally {
                devicesLoading = false
            }
        }
    }

    fun revokeDevice(device: NativeDevice) {
        scope.launch {
            val ok = runCatching { api.revokeDevice(device.id) }.getOrDefault(false)
            if (ok) devices = devices.filterNot { it.id == device.id } else errorBanner = "could not revoke this device"
        }
    }

    fun openDownloads() {
        services.openUrl("$baseUrl/downloads.html")
    }

    fun openAdmin() {
        services.openUrl("$baseUrl/admin")
    }

    fun openApproval() {
        // no-op: the browser approval page is opened by the sign-in flow
    }

    fun signOut() {
        scope.launch {
            runCatching { api.revokeCurrentDevice() }
            clearToken()
            services.settings.remove("events.cursor.$userId")
            resetSessionState()
            phase = EntryPhase.CONNECT
        }
    }

    fun openSettings() {
        cancelVoice()
        page = MainPage.SETTINGS
        phoneTree = false
        loadDevices()
    }

    fun closeSettings() {
        page = MainPage.CONVERSATION
        if (selectedSessionId == null && selectedNoteId == null) phoneTree = true
    }

    fun openAgentPage(agentId: String) {
        if (agents.none { it.id == agentId }) return
        agentPageId = agentId
        page = MainPage.AGENT
        phoneTree = false
    }

    fun openUserPage() {
        page = MainPage.YOU
        phoneTree = false
    }

    fun closePage() {
        page = MainPage.CONVERSATION
        agentPageId = null
        phoneTree = true
    }

    fun showTree() {
        cancelVoice()
        page = MainPage.CONVERSATION
        agentPageId = null
        phoneTree = true
    }

    fun openContentPanel() {
        ensureContentScope()
        if (contentTabs.isNotEmpty()) {
            val tab = contentTabs.firstOrNull { it.id == activeContentTabId } ?: contentTabs.last()
            selectContentTab(tab.id)
            return
        }
        if (activeSession?.artifacts?.isNotEmpty() == true) openArtifacts()
    }

    fun openArtifacts() {
        val session = activeSession ?: return
        activeArtifacts = session.artifacts
        artifactTitle = null
        artifactHtml = null
        artifactUrl = null
        val noteId = selectedNoteId
        if (noteId != null) {
            scope.launch {
                val fetched = runCatching { api.getSelfArtifacts(noteId) }.getOrNull() ?: return@launch
                if (selectedNoteId == noteId) activeArtifacts = fetched
                val current = noteDetails[noteId]
                if (current != null) noteDetails = noteDetails + (noteId to current.copy(artifacts = fetched))
            }
        }
    }

    fun closeArtifacts() {
        activeArtifacts = null
        artifactTitle = null
        artifactHtml = null
        artifactUrl = null
        artifactLoading = false
    }

    fun openArtifact(artifact: Artifact) {
        ensureContentScope()
        if (artifact.kind == "url") {
            val target = artifact.url
            if (target.isNullOrBlank()) {
                errorBanner = "this link has no address"
                return
            }
            activeArtifacts = null
            addOrSelectTab(
                ContentTab(
                    id = "url:${artifact.id}",
                    title = artifact.title.ifBlank { artifact.id },
                    kind = "url",
                    url = target,
                ),
            )
            return
        }
        val noteId = selectedNoteId
        val url = when {
            artifact.html != null -> null
            noteId != null -> "/api/notes/${percentEncode(noteId)}/artifacts/${percentEncode(artifact.id)}"
            else -> {
                val agent = selectedAgentId ?: return
                val sessionId = selectedSessionId ?: return
                "/api/sessions/${percentEncode(sessionId)}/artifacts/${percentEncode(artifact.id)}?agent=${percentEncode(agent)}"
            }
        }
        activeArtifacts = null
        addOrSelectTab(
            ContentTab(
                id = "artifact:${artifact.id}",
                title = artifact.title.ifBlank { artifact.id },
                kind = "html",
                mime = "text/html",
                url = url,
                html = artifact.html,
            ),
        )
    }

    fun dismissError() {
        errorBanner = null
    }

    fun isHiddenSession(runtimeKey: String, session: Session): Boolean =
        com.aviary.app.domain.hiddenForSession(preferences.privacyMode, preferences.sessionSensitivity, runtimeKey, session)

    fun unreadFor(runtimeKey: String, session: Session): com.aviary.app.domain.Unread {
        val scopeKey = "$runtimeKey|${session.id}"
        val detail = details[scopeKey]
        return com.aviary.app.domain.unreadOf(session, reads[scopeKey], detail?.items)
    }

    fun notesUnread(): Int = 0

    fun currentModelLabel(session: Session): String? =
        currentModel(session)?.let { "${it.provider}/${it.model}" }

    fun displayTitleOf(session: Session): String = displayTitle(session.title)

    // The selectors that the rail and detail header share.
    fun agentSessions(agentId: String, runtimeId: String): List<Session> =
        sortSessions(sessionsByRuntime["$agentId/$runtimeId"].orEmpty())

    fun noteSummaryTitle(note: Session): String {
        val title = displayTitle(note.title)
        if (title != "(untitled session)") return title
        note.preview?.takeIf { it.isNotBlank() }?.let { return it.take(60) }
        return "New note"
    }

    fun close(): Unit {
        pollJob?.cancel()
        streamJob?.cancel()
        authJob?.cancel()
        api.close()
    }
}
