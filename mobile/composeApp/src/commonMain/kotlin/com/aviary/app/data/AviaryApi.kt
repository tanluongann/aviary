// The native bridge client. Everything goes directly to the configured bridge over HTTPS with the
// device bearer; mutations carry Origin so the bridge's sameOrigin guard applies. Model decoding uses
// the shared lenient Json instance, and errors keep the bridge's own message.

package com.aviary.app.data

import com.aviary.app.model.AcksBody
import com.aviary.app.model.Agent
import com.aviary.app.model.Artifact
import com.aviary.app.model.ArtifactsResponse
import com.aviary.app.model.AudioPayload
import com.aviary.app.model.AuthConfig
import com.aviary.app.model.AviaryJson
import com.aviary.app.model.DeviceCodeRequest
import com.aviary.app.model.DeviceCodeResponse
import com.aviary.app.model.DevicePollResponse
import com.aviary.app.model.DeviceTokenRequest
import com.aviary.app.model.DevicesResponse
import com.aviary.app.model.FileReference
import com.aviary.app.model.InlineFile
import com.aviary.app.model.Me
import com.aviary.app.model.MessageBody
import com.aviary.app.model.SelfMessageBody
import com.aviary.app.model.SelfSessionsResponse
import com.aviary.app.model.SignedUrlResponse
import com.aviary.app.model.NativeDevice
import com.aviary.app.model.NoteUpdate
import com.aviary.app.model.ReadMarks
import com.aviary.app.model.ReadsBody
import com.aviary.app.model.Session
import com.aviary.app.model.SessionTitleBody
import com.aviary.app.model.SessionTitleResponse
import com.aviary.app.model.TagsRequest
import com.aviary.app.model.TagsResponse
import com.aviary.app.model.UploadTicket
import com.aviary.app.model.UserPreferences
import com.aviary.app.domain.normaliseTags
import io.ktor.client.HttpClient
import io.ktor.client.engine.HttpClientEngine
import io.ktor.client.plugins.HttpTimeout
import io.ktor.client.plugins.HttpTimeoutConfig
import io.ktor.client.plugins.timeout
import io.ktor.client.request.header
import io.ktor.client.request.prepareGet
import io.ktor.client.request.request
import io.ktor.client.request.setBody
import io.ktor.client.statement.HttpResponse
import io.ktor.client.statement.bodyAsChannel
import io.ktor.client.statement.bodyAsBytes
import io.ktor.client.statement.bodyAsText
import io.ktor.http.ContentType
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpMethod
import io.ktor.http.Url
import io.ktor.http.content.ByteArrayContent
import io.ktor.http.content.TextContent
import io.ktor.http.contentType
import io.ktor.http.isSuccess
import io.ktor.utils.io.readUTF8Line
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flow
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.jsonPrimitive

class ApiException(val status: Int, message: String) : Exception(message)

data class SseFrame(val event: String, val data: String, val id: String?)

fun percentEncode(value: String): String {
    val unreserved = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~"
    val out = StringBuilder()
    for (byte in value.encodeToByteArray()) {
        val code = byte.toInt() and 0xff
        val ch = code.toChar()
        if (ch in unreserved) out.append(ch) else out.append('%').append(code.toString(16).uppercase().padStart(2, '0'))
    }
    return out.toString()
}

class AviaryApi(
    baseUrl: String,
    token: String? = null,
    engine: HttpClientEngine? = null,
) {
    var baseUrl: String = baseUrl.trimEnd('/')
        private set
    var token: String? = token
        private set
    var timeZone: String = "UTC"

    private val client: HttpClient = if (engine != null) {
        HttpClient(engine) { configure() }
    } else {
        HttpClient { configure() }
    }

    private fun io.ktor.client.HttpClientConfig<*>.configure() {
        // Bodies are encoded/decoded explicitly with AviaryJson; ContentNegotiation is deliberately
        // absent so a String request body is never double-encoded as a JSON string.
        install(HttpTimeout) {
            requestTimeoutMillis = 30_000
            connectTimeoutMillis = 15_000
            socketTimeoutMillis = 30_000
        }
        expectSuccess = false
    }

    fun update(baseUrl: String, token: String?) {
        this.baseUrl = baseUrl.trimEnd('/')
        this.token = token
    }

    fun close() {
        client.close()
    }

    private fun url(path: String): String = if (path.startsWith("http://") || path.startsWith("https://")) path else "$baseUrl$path"

    private fun origin(): String = baseUrl

    private fun io.ktor.client.request.HttpRequestBuilder.authHeaders(accept: String = "application/json") {
        header(HttpHeaders.Accept, accept)
        header("Origin", origin())
        token?.let { header(HttpHeaders.Authorization, "Bearer $it") }
    }

    private suspend fun request(
        httpMethod: HttpMethod,
        path: String,
        body: String? = null,
        timeoutMs: Long = 30_000,
        accept: String = "application/json",
    ): HttpResponse {
        return client.request(url(path)) {
            method = httpMethod
            authHeaders(accept)
            if (body != null) {
                setBody(TextContent(body, ContentType.Application.Json))
            }
            timeout {
                requestTimeoutMillis = timeoutMs
                socketTimeoutMillis = timeoutMs
                connectTimeoutMillis = 15_000
            }
        }
    }

    private fun errorFrom(text: String, status: Int, fallback: String): ApiException {
        val message = try {
            val element = Json.parseToJsonElement(text)
            (element as? JsonObject)?.get("error")?.jsonPrimitive?.content
        } catch (_: Throwable) {
            null
        }
        return ApiException(status, message?.takeIf { it.isNotBlank() } ?: "$fallback (HTTP $status)")
    }

    private suspend fun textOf(response: HttpResponse): String {
        val text = response.bodyAsText()
        if (!response.status.isSuccess()) throw errorFrom(text, response.status.value, "request failed")
        return text
    }

    private suspend inline fun <reified T> jsonOf(response: HttpResponse): T {
        val text = textOf(response)
        return AviaryJson.decodeFromString<T>(text)
    }

    private suspend inline fun <reified T> get(path: String, timeoutMs: Long = 30_000): T =
        jsonOf(request(HttpMethod.Get, path, timeoutMs = timeoutMs))

    private suspend inline fun <reified T> post(path: String, body: String? = null, timeoutMs: Long = 55_000): T =
        jsonOf(request(HttpMethod.Post, path, body = body, timeoutMs = timeoutMs))

    private suspend fun postUnit(path: String, body: String? = null): HttpResponse =
        request(HttpMethod.Post, path, body = body)

    // ---- authentication and device sign-in ------------------------------------------------

    suspend fun authConfig(): AuthConfig = get("/api/auth-config")

    suspend fun requestDeviceCode(name: String, platform: String): DeviceCodeResponse =
        post("/api/devices/code", AviaryJson.encodeToString(DeviceCodeRequest.serializer(), DeviceCodeRequest(name, platform)), 15_000)

    suspend fun pollDeviceToken(deviceCode: String): DevicePollResponse {
        val response = request(
            HttpMethod.Post,
            "/api/devices/token",
            AviaryJson.encodeToString(DeviceTokenRequest.serializer(), DeviceTokenRequest(deviceCode)),
            timeoutMs = 15_000,
        )
        if (response.status.value == 404) return DevicePollResponse("unknown")
        if (response.status.value == 409) return DevicePollResponse("consumed")
        if (!response.status.isSuccess()) throw errorFrom(response.bodyAsText(), response.status.value, "device sign-in failed")
        return AviaryJson.decodeFromString(DevicePollResponse.serializer(), response.bodyAsText())
    }

    suspend fun getMe(): Me = get("/api/me")

    suspend fun updateMe(name: String): Me =
        jsonOf(request(HttpMethod.Patch, "/api/me", buildJsonObject { put("name", name) }.toString()))

    suspend fun savePreferences(preferences: UserPreferences): Boolean {
        val response = request(
            HttpMethod.Put,
            "/api/me/preferences",
            AviaryJson.encodeToString(UserPreferences.serializer(), preferences),
            timeoutMs = 15_000,
        )
        return response.status.isSuccess()
    }

    suspend fun getReads(): ReadMarks = get<ReadsBody>("/api/me/reads").reads

    suspend fun saveReads(marks: ReadMarks): ReadMarks = jsonOf<ReadsBody>(
        request(HttpMethod.Put, "/api/me/reads", AviaryJson.encodeToString(ReadsBody.serializer(), ReadsBody(marks)), timeoutMs = 15_000),
    ).reads

    suspend fun getAcks(): com.aviary.app.model.ErrorAcks = get<AcksBody>("/api/me/acks").acks

    suspend fun saveAcks(acks: com.aviary.app.model.ErrorAcks): com.aviary.app.model.ErrorAcks = jsonOf<AcksBody>(
        request(HttpMethod.Put, "/api/me/acks", AviaryJson.encodeToString(AcksBody.serializer(), AcksBody(acks)), timeoutMs = 15_000),
    ).acks

    suspend fun listDevices(): List<NativeDevice> = get<DevicesResponse>("/api/me/devices").devices

    suspend fun revokeDevice(id: String): Boolean =
        request(HttpMethod.Delete, "/api/me/devices/${percentEncode(id)}", timeoutMs = 15_000).status.isSuccess()

    suspend fun revokeCurrentDevice(): Boolean =
        postUnit("/api/me/devices/current/revoke").status.isSuccess()

    // ---- fleet and sessions ---------------------------------------------------------------

    suspend fun listAgents(): List<Agent> = get("/api/agents")

    suspend fun listSessions(agentId: String, runtimeId: String, since: String? = null): List<Session> {
        val query = if (!since.isNullOrBlank()) "?since=${percentEncode(since)}" else ""
        return get("/api/agents/${percentEncode(agentId)}/runtimes/${percentEncode(runtimeId)}/sessions$query", 45_000)
    }

    private fun throughBridge(session: Session, agentId: String, sessionId: String): Session {
        if (session.items.none { !it.attachments.isNullOrEmpty() }) return session
        return session.copy(
            items = session.items.map { item ->
                val attachments = item.attachments ?: return@map item
                item.copy(
                    attachments = attachments.map { attachment ->
                        if (attachment.url.startsWith("/attachments/")) {
                            attachment.copy(
                                url = "/api/attachments/${percentEncode(agentId)}/${percentEncode(sessionId)}/${percentEncode(attachment.id)}",
                            )
                        } else attachment
                    },
                )
            },
        )
    }

    suspend fun getSession(agentId: String, sessionId: String, before: String? = null): Session {
        val cursor = if (before != null) "&before=${percentEncode(before)}" else ""
        val session = get<Session>("/api/sessions/${percentEncode(sessionId)}?agent=${percentEncode(agentId)}$cursor", 90_000)
        return throughBridge(session, agentId, sessionId)
    }

    suspend fun getArtifacts(agentId: String, sessionId: String): List<Artifact> =
        get<ArtifactsResponse>("/api/sessions/${percentEncode(sessionId)}/artifacts?agent=${percentEncode(agentId)}", 90_000).artifacts

    suspend fun artifactHtml(agentId: String, sessionId: String, artifactId: String): String {
        val response = request(
            HttpMethod.Get,
            "/api/sessions/${percentEncode(sessionId)}/artifacts/${percentEncode(artifactId)}?agent=${percentEncode(agentId)}",
            timeoutMs = 45_000,
            accept = "text/plain",
        )
        return textOf(response)
    }

    suspend fun setAgentTags(agentId: String, tags: List<String>): List<String> = jsonOf<TagsResponse>(
        request(
            HttpMethod.Put,
            "/api/agents/${percentEncode(agentId)}/tags",
            AviaryJson.encodeToString(TagsRequest.serializer(), TagsRequest(tags)),
            timeoutMs = 15_000,
        ),
    ).let { normaliseTags(it.tags) }

    suspend fun createSession(agentId: String): Session {
        val session = post<Session>("/api/agents/${percentEncode(agentId)}/sessions", "{}", 30_000)
        return session.copy(
            title = if (session.title == session.id) "" else session.title,
            asOf = session.asOf.ifEmpty { session.updatedAt ?: session.createdAt },
        )
    }

    suspend fun sendMessage(
        agentId: String,
        sessionId: String,
        text: String,
        mode: String,
        files: List<FileReference>? = null,
        audio: AudioPayload? = null,
        uploaded: List<FileReference>? = null,
    ): String? {
        val wireFiles = uploaded ?: files
        val path = "/api/sessions/${percentEncode(sessionId)}/messages?agent=${percentEncode(agentId)}"
        suspend fun post(asMode: String): HttpResponse = request(
            HttpMethod.Post,
            path,
            AviaryJson.encodeToString(MessageBody.serializer(), MessageBody(text = text, mode = asMode, audio = audio, files = wireFiles, clientTimeZone = timeZone)),
            timeoutMs = 55_000,
        )
        val response = post(mode)
        if (response.status.value == 409 && mode == "steer") return if (post("turn").status.isSuccess()) "turn" else null
        return if (response.status.isSuccess()) mode else null
    }

    suspend fun interruptSession(agentId: String, sessionId: String): Boolean {
        val response = postUnit("/api/sessions/${percentEncode(sessionId)}/interrupt?agent=${percentEncode(agentId)}")
        if (response.status.isSuccess()) return true
        if (response.status.value != 409) return false
        val text = response.bodyAsText()
        return Regex("no turn is running|no task is running", RegexOption.IGNORE_CASE).containsMatchIn(text)
    }

    suspend fun setSessionClosed(agentId: String, sessionId: String, closed: Boolean): Boolean {
        val action = if (closed) "close" else "unclose"
        return postUnit("/api/sessions/${percentEncode(sessionId)}/$action?agent=${percentEncode(agentId)}").status.isSuccess()
    }

    /** Aviary's own title override for a session; an empty title restores the harness's own name. */
    suspend fun renameSession(agentId: String, sessionId: String, title: String): String = jsonOf<SessionTitleResponse>(
        request(
            HttpMethod.Patch,
            "/api/sessions/${percentEncode(sessionId)}/title?agent=${percentEncode(agentId)}",
            AviaryJson.encodeToString(SessionTitleBody.serializer(), SessionTitleBody(title)),
            timeoutMs = 15_000,
        ),
    ).title

    suspend fun decideApproval(approvalId: String, choice: String): Boolean {
        val body = AviaryJson.encodeToString(buildJsonObject { put("verdict", choice) })
        return postUnit("/api/approvals/${percentEncode(approvalId)}", body).status.isSuccess()
    }

    // ---- notes to self (self sessions) -----------------------------------------------------

    suspend fun listSelfSessions(since: String? = null): List<Session> {
        val query = if (!since.isNullOrBlank()) "?since=${percentEncode(since)}" else ""
        return get<SelfSessionsResponse>("/api/self/sessions$query").sessions
    }

    suspend fun createSelfSession(): Session = post("/api/self/sessions", "{}", 30_000)

    suspend fun getSelfSession(id: String): Session = get("/api/self/sessions/${percentEncode(id)}", 90_000)

    suspend fun sendSelfMessage(id: String, text: String, audio: AudioPayload? = null, files: List<PickedFile>? = null): Session {
        val body = SelfMessageBody(
            text = text,
            audio = audio,
            files = files?.takeIf { it.isNotEmpty() }?.map { InlineFile(it.name, it.mime, encodeBase64(it.bytes)) },
        )
        return post("/api/self/sessions/${percentEncode(id)}/messages", AviaryJson.encodeToString(SelfMessageBody.serializer(), body), 55_000)
    }

    suspend fun getSelfArtifacts(id: String): List<Artifact> =
        get<ArtifactsResponse>("/api/self/sessions/${percentEncode(id)}/artifacts", 90_000).artifacts

    suspend fun setSelfSessionClosed(id: String, closed: Boolean): Session {
        val action = if (closed) "close" else "unclose"
        return post("/api/self/sessions/${percentEncode(id)}/$action", null, 30_000)
    }

    suspend fun updateNote(id: String, patch: NoteUpdate): Session = jsonOf(
        request(
            HttpMethod.Patch,
            "/api/notes/${percentEncode(id)}",
            AviaryJson.encodeToString(NoteUpdate.serializer(), patch),
            timeoutMs = 15_000,
        ),
    )

    suspend fun deleteNote(id: String): Boolean =
        request(HttpMethod.Delete, "/api/notes/${percentEncode(id)}", timeoutMs = 15_000).status.isSuccess()

    // ---- direct object upload and binary fetch --------------------------------------------

    suspend fun uploadFile(agentId: String, sessionId: String?, name: String, mime: String, bytes: ByteArray): FileReference {
        val ticketBody = buildJsonObject {
            put("agent", agentId)
            if (!sessionId.isNullOrBlank()) put("sessionId", sessionId)
            put("name", name)
            put("mime", mime)
            put("size", bytes.size)
        }
        val ticket = post<UploadTicket>("/api/uploads", ticketBody.toString(), 15_000)
        val upload = ticket.upload ?: throw ApiException(500, "the bridge did not issue an upload ticket")
        val uploadUrl = url(upload.url)
        val put = client.request(uploadUrl) {
            method = HttpMethod.parse(upload.method.uppercase())
            upload.headers.forEach { (key, value) ->
                if (key.equals("content-type", ignoreCase = true)) return@forEach
                header(key, value)
            }
            if (uploadUrl.startsWith(baseUrl)) {
                // Local upload content route: authenticate like any other bridge API call.
                token?.let { header(HttpHeaders.Authorization, "Bearer $it") }
                header("Origin", origin())
            }
            // An S3 presigned URL carries its own signature and gets no bridge bearer or Origin.
            setBody(ByteArrayContent(bytes, ContentType.parse(mime.takeIf { it.isNotBlank() } ?: "application/octet-stream")))
            timeout {
                requestTimeoutMillis = 120_000
                socketTimeoutMillis = 120_000
            }
        }
        if (!put.status.isSuccess()) throw ApiException(put.status.value, "upload failed (HTTP ${put.status.value})")
        val done = post<Map<String, JsonElement>>("/api/uploads/${percentEncode(ticket.id)}/complete", null, 30_000)
        val id = done["id"]?.jsonPrimitive?.content ?: ticket.id
        val finalName = done["name"]?.jsonPrimitive?.content ?: ticket.name ?: name
        val finalMime = done["mime"]?.jsonPrimitive?.content ?: ticket.mime ?: mime
        return FileReference(id, finalName, finalMime)
    }

    private suspend fun fetchBytes(target: String, timeoutMs: Long): ByteArray {
        if (target.startsWith("/")) {
            val response = request(HttpMethod.Get, target, timeoutMs = timeoutMs, accept = "*/*")
            if (!response.status.isSuccess()) throw errorFrom(response.bodyAsText(), response.status.value, "download failed")
            return response.bodyAsBytes()
        }
        // External signed media URL: never send the bridge bearer or Origin to another host.
        val response = client.request(target) {
            method = HttpMethod.Get
            header(HttpHeaders.Accept, "*/*")
            timeout {
                requestTimeoutMillis = timeoutMs
                socketTimeoutMillis = timeoutMs
                connectTimeoutMillis = 15_000
            }
        }
        if (!response.status.isSuccess()) throw errorFrom(response.bodyAsText(), response.status.value, "download failed")
        return response.bodyAsBytes()
    }

    suspend fun bytes(pathOrUrl: String, timeoutMs: Long = 60_000): ByteArray {
        var target = pathOrUrl
        if (target.startsWith(baseUrl)) target = target.removePrefix(baseUrl)
        if (target.startsWith("/")) {
            val pathOnly = target.substringBefore('?')
            val needsSigned =
                (pathOnly.startsWith("/api/attachments/") && !target.contains("json=1")) ||
                    (pathOnly.startsWith("/api/files/") && !pathOnly.endsWith("/content") && !target.contains("json=1"))
            if (needsSigned) {
                val separator = if (target.contains("?")) "&" else "?"
                val signed = get<SignedUrlResponse>(target + separator + "json=1", 30_000).url
                if (signed.isNotBlank()) return fetchBytes(signed, timeoutMs)
            }
        }
        return fetchBytes(target, timeoutMs)
    }

    suspend fun text(path: String, timeoutMs: Long = 30_000): String =
        textOf(request(HttpMethod.Get, path, timeoutMs = timeoutMs, accept = "*/*"))

    // ---- live events ----------------------------------------------------------------------

    /**
     * A resumable SSE stream. The caller owns reconnecting (with `since` set to the last applied id or
     * seq); a normal end or an IOException completes the flow and the UI reconnects.
     */
    fun events(since: Long? = null): Flow<SseFrame> = flow {
        val path = if (since != null) "/api/events?since=$since" else "/api/events"
        client.prepareGet(Url(url(path))) {
            authHeaders("text/event-stream")
            header(HttpHeaders.CacheControl, "no-cache")
            timeout {
                requestTimeoutMillis = HttpTimeoutConfig.INFINITE_TIMEOUT_MS
                socketTimeoutMillis = HttpTimeoutConfig.INFINITE_TIMEOUT_MS
                connectTimeoutMillis = 15_000
            }
        }.execute { response ->
            if (!response.status.isSuccess()) {
                throw ApiException(response.status.value, "event stream refused (HTTP ${response.status.value})")
            }
            val channel = response.bodyAsChannel()
            var event = "message"
            val data = StringBuilder()
            var id: String? = null
            while (true) {
                val line = channel.readUTF8Line() ?: break
                when {
                    line.isEmpty() -> {
                        if (data.isNotEmpty()) {
                            val frame = SseFrame(event, data.toString(), id)
                            event = "message"
                            data.clear()
                            id = null
                            emit(frame)
                        }
                    }
                    line.startsWith(":") -> {}
                    line.startsWith("event:") -> event = line.substringAfter(":").trim()
                    line.startsWith("data:") -> {
                        if (data.isNotEmpty()) data.append("\n")
                        data.append(line.substringAfter(":").trimStart())
                    }
                    line.startsWith("id:") -> id = line.substringAfter(":").trim()
                }
            }
        }
    }

}
