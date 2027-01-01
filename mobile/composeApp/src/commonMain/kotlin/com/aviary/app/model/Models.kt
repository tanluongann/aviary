// The canonical Aviary wire model (the Kotlin mirror of src/types.ts). Unknown fields are ignored by
// the shared Json instance, while every field the native client depends on stays explicit here.

package com.aviary.app.model

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

val AviaryJson = Json {
    ignoreUnknownKeys = true
    coerceInputValues = true
    explicitNulls = false
    encodeDefaults = true
}

@Serializable
data class ModelRef(val provider: String = "", val model: String = "")

@Serializable
data class ChatTheme(
    val hue: Int? = null,
    val dark: SchemeColors? = null,
    val light: SchemeColors? = null,
    val avatar: AvatarTheme? = null,
)

@Serializable
data class SchemeColors(val text: String? = null, val icon: String? = null)

@Serializable
data class AvatarTheme(val hue: Int? = null, val initials: String? = null, val image: String? = null)

@Serializable
data class Capabilities(
    val createSession: Boolean? = null,
    val send: Boolean? = null,
    val steering: Boolean? = null,
    val interrupt: Boolean? = null,
    val progress: Boolean? = null,
    val audioInput: Boolean? = null,
    val files: Boolean? = null,
    val images: Boolean? = null,
    val sessions: Boolean = false,
    val primarySession: Boolean = false,
    val tasks: Boolean = false,
    val approvals: Boolean = false,
    val artifacts: Boolean = false,
    val modelSwitch: Boolean = false,
    val streaming: String = "poll",
)

@Serializable
data class Schedule(
    val id: String,
    val title: String = "",
    val kind: String? = null,
    val cadence: String? = null,
    val nextAt: String? = null,
    val lastAt: String? = null,
    val enabled: Boolean? = null,
    val sessionId: String? = null,
    val target: String? = null,
)

@Serializable
data class Runtime(
    val id: String,
    val kind: String = "",
    val host: String = "",
    val instance: String = "",
    val endpoint: String = "",
    val reachable: Boolean = false,
    val lastSeenAt: String? = null,
    val implementation: String? = null,
    val readVia: String? = null,
    val primarySessionId: String? = null,
    val capabilities: Capabilities = Capabilities(),
    /** absent when the harness cannot report schedules at all; an empty list means none */
    val schedules: List<Schedule>? = null,
)

@Serializable
data class Agent(
    val id: String,
    val name: String = "",
    val tags: List<String>? = null,
    val canTag: Boolean? = null,
    val runtimes: List<Runtime> = emptyList(),
    val theme: ChatTheme? = null,
)

@Serializable
data class Attachment(
    val id: String,
    val kind: String = "file",
    val url: String = "",
    val mime: String? = null,
    val alt: String? = null,
    val title: String? = null,
    val durationMs: Long? = null,
    val size: Long? = null,
    val html: String? = null,
    val artifact: String? = null,
)

@Serializable
data class SessionParty(
    val kind: String = "human",
    val id: String = "",
    val name: String? = null,
    val avatar: AvatarTheme? = null,
)

@Serializable
data class ToolInfo(
    val name: String = "",
    val state: String = "end",
    val summary: String? = null,
)

@Serializable
data class SessionItem(
    val id: String,
    val role: String = "assistant",
    val sender: SessionParty? = null,
    val text: String = "",
    val tool: ToolInfo? = null,
    val servedBy: ModelRef? = null,
    val undelivered: Boolean? = null,
    val attachments: List<Attachment>? = null,
    val at: String = "",
)

@Serializable
data class Artifact(
    val id: String,
    val kind: String = "html",
    val title: String = "",
    val html: String? = null,
    val url: String? = null,
    val revision: String? = null,
    val open: String? = null,
    val sessionId: String? = null,
)

@Serializable
data class Approval(
    val id: String,
    val sessionId: String = "",
    val title: String = "",
    val detail: String = "",
    val options: List<String> = emptyList(),
    val expiresAt: String? = null,
)

@Serializable
data class TaskProgress(
    val id: String,
    val label: String = "",
    val percent: Int? = null,
    val etaSeconds: Long? = null,
    val state: String = "active",
    val at: String = "",
    val updatedAt: String = "",
)

@Serializable
data class SessionError(
    val message: String = "",
    val at: String? = null,
    val code: String? = null,
    val turn: Int? = null,
)

@Serializable
data class WaitingOn(val label: String = "", val until: String? = null)

@Serializable
data class Lease(val holder: String = "", val since: String = "")

@Serializable
data class PeerRef(val id: String = "", val name: String? = null)

@Serializable
data class Lineage(val parentId: String? = null)

@Serializable
data class Session(
    val id: String,
    val title: String = "",
    val primary: Boolean = false,
    val acceptsTurns: Boolean = false,
    val surface: String? = null,
    val peer: PeerRef? = null,
    val sender: SessionParty? = null,
    val recipient: SessionParty? = null,
    val preview: String? = null,
    val entryCount: Int? = null,
    val threadId: String? = null,
    val hubState: String? = null,
    val origin: String = "session",
    val status: String? = null,
    val focusing: Boolean? = null,
    val closed: Boolean? = null,
    val tags: List<String>? = null,
    val lastError: SessionError? = null,
    val waitingOn: WaitingOn? = null,
    val model: ModelRef? = null,
    val context: ContextUsage? = null,
    val lease: Lease? = null,
    val lineage: Lineage? = null,
    val items: List<SessionItem> = emptyList(),
    val progress: List<TaskProgress>? = null,
    val artifacts: List<Artifact> = emptyList(),
    val approvals: List<Approval> = emptyList(),
    val theme: ChatTheme? = null,
    val createdAt: String = "",
    val updatedAt: String? = null,
    val asOf: String = "",
    val hasMore: Boolean? = null,
    val cursor: String? = null,
)

@Serializable
data class ContextUsage(val usedTokens: Long = 0, val windowTokens: Long = 0)

@Serializable
data class CurrentUser(
    val id: String = "",
    val name: String = "",
    val email: String? = null,
    val avatar: String? = null,
    val role: String = "member",
)

@Serializable
data class SessionSelection(
    val agentId: String = "",
    val runtimeId: String = "",
    val sessionId: String? = null,
)

@Serializable
data class NotesPrefs(val expanded: Boolean? = null, val selected: String? = null)

@Serializable
data class UserPreferences(
    val scheme: String? = null,
    val typeScale: String? = null,
    val accentHue: Int? = null,
    val railWidth: Int? = null,
    val railCollapsed: Boolean? = null,
    val panelWidth: Int? = null,
    val voiceMode: String? = null,
    val selection: SessionSelection? = null,
    val hiddenAgents: List<String>? = null,
    val pinnedSessions: List<String>? = null,
    val chatHues: Map<String, Int>? = null,
    val privacyMode: String? = null,
    val sessionSensitivity: Map<String, Boolean>? = null,
    val notes: NotesPrefs? = null,
)

@Serializable
data class ReadMark(val id: String? = null, val at: String? = null, val u: String? = null)

typealias ReadMarks = Map<String, ReadMark>
typealias ErrorAcks = Map<String, List<String>>

@Serializable
data class SocialConfig(val github: Boolean? = null, val google: Boolean? = null)

@Serializable
data class Me(
    val user: CurrentUser = CurrentUser(),
    val preferences: UserPreferences = UserPreferences(),
    val reads: ReadMarks = emptyMap(),
    val acks: ErrorAcks = emptyMap(),
    val controlPlaneUrl: String? = null,
    val auth: String? = null,
    val passkeys: Boolean? = null,
    val social: SocialConfig? = null,
)

@Serializable
data class AuthConfig(
    val mode: String = "better",
    val passkeys: Boolean? = null,
    val email: Boolean? = null,
    val social: SocialConfig? = null,
)

@Serializable
data class DeviceCodeRequest(val name: String, val platform: String)

@Serializable
data class DeviceCodeResponse(
    val deviceCode: String,
    val userCode: String,
    val verificationUrl: String,
    val expiresAt: String,
    val interval: Int = 2,
)

@Serializable
data class DeviceTokenRequest(val deviceCode: String)

@Serializable
data class NativeDevice(
    val id: String,
    val name: String = "Device",
    val platform: String = "other",
    val createdAt: String = "",
    val lastSeenAt: String? = null,
    val current: Boolean = false,
)

@Serializable
data class DevicePollResponse(
    val status: String,
    val token: String? = null,
    val deviceId: String? = null,
    val device: NativeDevice? = null,
    val interval: Int? = null,
)

@Serializable
data class DevicesResponse(val devices: List<NativeDevice> = emptyList())

@Serializable
data class DeviceApprovalRequest(val userCode: String)

@Serializable
data class ReadsBody(val reads: ReadMarks = emptyMap())

@Serializable
data class AcksBody(val acks: ErrorAcks = emptyMap())

@Serializable
data class FileReference(
    val id: String,
    val name: String? = null,
    val mime: String? = null,
)

@Serializable
data class InlineFile(val name: String, val mime: String, val data: String)

@Serializable
data class SelfMessageBody(
    val text: String,
    val audio: AudioPayload? = null,
    val files: List<InlineFile>? = null,
)

@Serializable
data class SignedUrlResponse(val url: String = "")

@Serializable
data class ContentTab(
    val id: String,
    val title: String,
    val kind: String,
    val mime: String? = null,
    val url: String? = null,
    val html: String? = null,
)

@Serializable
data class ContentTabStore(val tabs: List<ContentTab> = emptyList(), val activeId: String? = null)

@Serializable
data class MessageBody(
    val text: String,
    val mode: String,
    val audio: AudioPayload? = null,
    val files: List<FileReference>? = null,
    val clientTimeZone: String? = null,
)

@Serializable
data class UploadInstruction(
    val url: String = "",
    val method: String = "PUT",
    val headers: Map<String, String> = emptyMap(),
    val expiresAt: String? = null,
)

@Serializable
data class UploadTicket(
    val id: String,
    val name: String? = null,
    val mime: String? = null,
    val size: Long? = null,
    val upload: UploadInstruction? = null,
)

@Serializable
data class ArtifactsResponse(val artifacts: List<Artifact> = emptyList())

@Serializable
data class SelfSessionsResponse(val sessions: List<Session> = emptyList())

@Serializable
data class AudioPayload(
    val mime: String,
    val data: String,
    val durationMs: Long? = null,
)

@Serializable
data class NoteUpdate(val title: String? = null, val tags: List<String>? = null)

@Serializable
data class SessionTitleBody(val title: String)

@Serializable
data class SessionTitleResponse(val title: String = "")

@Serializable
data class TagsRequest(val tags: List<String> = emptyList())

@Serializable
data class TagsResponse(val tags: List<String> = emptyList())

@Serializable
data class ChatHue(val hue: Int? = null)

// Event payloads the native stream understands; a missing/unknown field is harmless.
@Serializable
data class EventPin(
    val agent: String? = null,
    val sessionId: String? = null,
    val seq: Long? = null,
    val oldest: Long? = null,
)

@Serializable
data class SayEvent(
    val agent: String? = null,
    val sessionId: String? = null,
    val item: SessionItem? = null,
    val notify: Boolean? = null,
)

@Serializable
data class ProgressEvent(
    val agent: String? = null,
    val sessionId: String? = null,
    val task: TaskProgress? = null,
    val taskId: String? = null,
    val removed: Boolean? = null,
)

@Serializable
data class ClosedEvent(
    val agent: String? = null,
    val sessionId: String? = null,
    val closed: Boolean? = null,
)

@Serializable
data class ItemEvent(
    val agent: String? = null,
    val sessionId: String? = null,
    val items: List<SessionItem>? = null,
    val title: String? = null,
)

@Serializable
data class RowEvent(
    val agent: String? = null,
    val sessionId: String? = null,
    val session: Session? = null,
)

@Serializable
data class HostEvent(
    val agent: String? = null,
    val sessionId: String? = null,
)
