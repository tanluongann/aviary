package com.aviary.app

import com.aviary.app.data.AviaryApi
import com.aviary.app.data.SseFrame
import com.aviary.app.model.DeviceCodeResponse
import com.aviary.app.model.DevicePollResponse
import com.aviary.app.model.MessageBody
import com.aviary.app.model.AviaryJson
import com.aviary.app.model.ReadMark
import com.aviary.app.model.ReadsBody
import com.aviary.app.model.UserPreferences
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.respond
import io.ktor.client.engine.mock.toByteArray
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import io.ktor.http.headersOf
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class AviaryApiTest {
    private fun jsonHeaders() = headersOf(HttpHeaders.ContentType, "application/json")

    @Test
    fun deviceCodeRequestCarriesNamePlatformOriginAndDecodes() = runTest {
        var seenMethod: HttpMethod? = null
        var seenPath = ""
        var seenOrigin: String? = null
        var seenBody = ""
        val engine = MockEngine { request ->
            seenMethod = request.method
            seenPath = request.url.encodedPath
            seenOrigin = request.headers["Origin"]
            seenBody = request.body.toByteArray().decodeToString()
            respond(
                content = """{"deviceCode":"secret-code","userCode":"ABCD-EFGH","verificationUrl":"https://aviary.example.com/?device=ABCD-EFGH","expiresAt":"2026-12-22T10:10:00.000Z","interval":2}""",
                status = HttpStatusCode.Created,
                headers = jsonHeaders(),
            )
        }
        val api = AviaryApi("https://aviary.example.com/", null, engine)
        val code = api.requestDeviceCode("Aviary on Android", "android")
        assertEquals(HttpMethod.Post, seenMethod)
        assertEquals("/api/devices/code", seenPath)
        assertEquals("https://aviary.example.com", seenOrigin)
        assertTrue(seenBody.contains("\"name\":\"Aviary on Android\""))
        assertTrue(seenBody.contains("\"platform\":\"android\""))
        assertEquals("ABCD-EFGH", code.userCode)
        assertEquals("secret-code", code.deviceCode)
        assertEquals(2, code.interval)
    }

    @Test
    fun deviceTokenMapsPendingApprovedAndConflicts() = runTest {
        var count = 0
        val engine = MockEngine { _ ->
            count += 1
            when (count) {
                1 -> respond("""{"status":"pending","interval":2}""", HttpStatusCode.OK, jsonHeaders())
                2 -> respond("""{"status":"approved","token":"avd_token","deviceId":"dev_1","device":{"id":"dev_1","name":"Pixel","platform":"android"}}""", HttpStatusCode.OK, jsonHeaders())
                3 -> respond("""{"error":"this device code was already used"}""", HttpStatusCode.Conflict, jsonHeaders())
                else -> respond("""{"error":"unknown"}""", HttpStatusCode.NotFound, jsonHeaders())
            }
        }
        val api = AviaryApi("https://aviary.example.com", null, engine)
        assertEquals(DevicePollResponse("pending", interval = 2), api.pollDeviceToken("code"))
        val approved = api.pollDeviceToken("code")
        assertEquals("approved", approved.status)
        assertEquals("avd_token", approved.token)
        assertEquals("dev_1", approved.deviceId)
        assertEquals("consumed", api.pollDeviceToken("code").status)
        assertEquals("unknown", api.pollDeviceToken("code").status)
    }

    @Test
    fun getMeSendsBearerAndDecodesDefaults() = runTest {
        var auth: String? = null
        val engine = MockEngine { request ->
            auth = request.headers[HttpHeaders.Authorization]
            respond(
                """{"user":{"id":"avery","name":"Avery Quinn","role":"admin"},"preferences":{"scheme":"dark","privacyMode":"private"},"reads":{"a/r|s":{"u":"2026-12-22T10:00:00.000Z"}},"acks":{},"auth":"better"}""",
                HttpStatusCode.OK,
                jsonHeaders(),
            )
        }
        val api = AviaryApi("https://aviary.example.com", "avd_test", engine)
        val me = api.getMe()
        assertEquals("Bearer avd_test", auth)
        assertEquals("avery", me.user.id)
        assertEquals("dark", me.preferences.scheme)
        assertEquals("2026-12-22T10:00:00.000Z", me.reads["a/r|s"]?.u)
        assertTrue(me.acks.isEmpty())
    }

    @Test
    fun sendMessageFallsBackFromSteerToTurn() = runTest {
        val modes = mutableListOf<String>()
        var calls = 0
        val engine = MockEngine { request ->
            calls += 1
            val body = AviaryJson.decodeFromString(MessageBody.serializer(), request.body.toByteArray().decodeToString())
            modes += body.mode
            assertEquals("Europe/Paris", body.clientTimeZone)
            if (calls == 1) respond("""{"error":"no turn is running to steer"}""", HttpStatusCode.Conflict, jsonHeaders())
            else respond("""{"ok":true}""", HttpStatusCode.OK, jsonHeaders())
        }
        val api = AviaryApi("https://aviary.example.com", "avd_test", engine)
        api.timeZone = "Europe/Paris"
        val actual = api.sendMessage("fennel", "aviary-1", "hello", "steer")
        assertEquals("turn", actual)
        assertEquals(listOf("steer", "turn"), modes)
    }

    @Test
    fun readsAndPreferencesRoundTripBodies() = runTest {
        val bodies = mutableListOf<String>()
        var auth: String? = null
        val engine = MockEngine { request ->
            bodies += request.body.toByteArray().decodeToString()
            auth = request.headers[HttpHeaders.Authorization]
            when (request.url.encodedPath) {
                "/api/me/reads" -> respond(
                    """{"reads":{"a/r|s":{"id":"line-1","at":"2026-12-22T10:00:00.000Z","u":"2026-12-22T10:00:00.000Z"}}}""",
                    HttpStatusCode.OK,
                    jsonHeaders(),
                )
                else -> respond("{}", HttpStatusCode.OK, jsonHeaders())
            }
        }
        val api = AviaryApi("https://aviary.example.com", "avd_test", engine)
        val saved = api.saveReads(mapOf("a/r|s" to ReadMark(u = "2026-12-22T10:00:00.000Z")))
        assertEquals("line-1", saved["a/r|s"]?.id)
        assertTrue(bodies[0].contains("\"reads\""))
        assertTrue(api.savePreferences(UserPreferences(scheme = "light", accentHue = 250)))
        assertTrue(bodies[1].contains("\"scheme\":\"light\""))
        assertEquals("Bearer avd_test", auth)
    }

    @Test
    fun eventsParseSseFrames() = runTest {
        val engine = MockEngine { request ->
            assertEquals("/api/events", request.url.encodedPath)
            assertEquals("avd_test", request.headers[HttpHeaders.Authorization]?.removePrefix("Bearer "))
            respond(
                content = "id: 7\nevent: aviary/sync\ndata: {\"seq\":7,\"oldest\":0}\n\n: beat\n\nid: 8\nevent: aviary/say\ndata: {\"sessionId\":\"s1\",\"item\":{\"id\":\"i1\",\"role\":\"assistant\",\"text\":\"hi\",\"at\":\"2026-12-22T10:00:00.000Z\"}}\n\n",
                status = HttpStatusCode.OK,
                headers = headersOf(HttpHeaders.ContentType, "text/event-stream"),
            )
        }
        val api = AviaryApi("https://aviary.example.com", "avd_test", engine)
        val frames = api.events(5).toList()
        assertEquals(listOf("aviary/sync", "aviary/say"), frames.map { it.event })
        assertEquals("7", frames[0].id)
        assertTrue(frames[0].data.contains("\"seq\":7"))
        assertEquals("8", frames[1].id)
        assertTrue(frames[1].data.contains("assistant"))
    }

    @Test
    fun setAgentTagsPutsTheListAndNormalisesTheAnswer() = runTest {
        var path = ""
        var method: HttpMethod? = null
        var body = ""
        val engine = MockEngine { request ->
            path = request.url.encodedPath
            method = request.method
            body = request.body.toByteArray().decodeToString()
            respond("""{"tags":["#Work","work","ops"]}""", HttpStatusCode.OK, jsonHeaders())
        }
        val api = AviaryApi("https://aviary.example.com", "avd_test", engine)
        val stored = api.setAgentTags("fennel", listOf("Work", "ops"))
        assertEquals(HttpMethod.Put, method)
        assertEquals("/api/agents/fennel/tags", path)
        assertTrue(body.contains("\"Work\""))
        assertEquals(listOf("Work", "ops"), stored)
    }

    @Test
    fun selfMessageEncodesInlineFiles() = runTest {
        var body = ""
        val engine = MockEngine { request ->
            body = request.body.toByteArray().decodeToString()
            respond(
                """{"id":"n1","title":"note","items":[],"artifacts":[],"approvals":[],"createdAt":"2026-12-22T10:00:00.000Z","updatedAt":"2026-12-22T10:00:00.000Z","asOf":"2026-12-22T10:00:00.000Z"}""",
                HttpStatusCode.OK,
                jsonHeaders(),
            )
        }
        val api = AviaryApi("https://aviary.example.com", "avd_test", engine)
        api.sendSelfMessage("n1", "hello", files = listOf(com.aviary.app.data.PickedFile("a.txt", "text/plain", "hi".encodeToByteArray())))
        assertTrue(body.contains("\"files\""))
        assertTrue(body.contains("\"name\":\"a.txt\""))
        assertTrue(body.contains("\"data\":\"aGk=\""))
    }

    @Test
    fun bytesResolvesAttachmentSignedUrlWithoutLeakingBearerToCdn() = runTest {
        val seenAuth = mutableListOf<String?>()
        val engine = MockEngine { request ->
            seenAuth += request.headers[HttpHeaders.Authorization]
            when (request.url.host) {
                "aviary.example.com" -> respond(
                    """{"url":"https://cdn.example/x?sign=1"}""",
                    HttpStatusCode.OK,
                    jsonHeaders(),
                )
                else -> respond(
                    content = "hello bytes".encodeToByteArray(),
                    status = HttpStatusCode.OK,
                    headers = headersOf(HttpHeaders.ContentType, "application/octet-stream"),
                )
            }
        }
        val api = AviaryApi("https://aviary.example.com", "avd_test", engine)
        val bytes = api.bytes("/api/attachments/fennel/s1/att1")
        assertEquals("hello bytes", bytes.decodeToString())
        assertEquals("Bearer avd_test", seenAuth[0])
        assertNull(seenAuth[1])
    }

    @Test
    fun uploadFileAuthenticatesTheLocalUploadRoute() = runTest {
        var putAuth: String? = null
        var completeAuth: String? = null
        val engine = MockEngine { request ->
            when (request.url.encodedPath) {
                "/api/uploads" -> respond(
                    """{"id":"file_1","upload":{"url":"/api/uploads/file_1/content","method":"PUT","headers":{"content-type":"text/plain"}}}""",
                    HttpStatusCode.Created,
                    jsonHeaders(),
                )
                "/api/uploads/file_1/content" -> {
                    putAuth = request.headers[HttpHeaders.Authorization]
                    assertEquals("abc", request.body.toByteArray().decodeToString())
                    respond("""{"id":"file_1","status":"active"}""", HttpStatusCode.OK, jsonHeaders())
                }
                "/api/uploads/file_1/complete" -> {
                    completeAuth = request.headers[HttpHeaders.Authorization]
                    respond("""{"id":"file_1","name":"a.txt","mime":"text/plain","size":3}""", HttpStatusCode.OK, jsonHeaders())
                }
                else -> respond("""{"error":"unexpected"}""", HttpStatusCode.NotFound, jsonHeaders())
            }
        }
        val api = AviaryApi("https://aviary.example.com", "avd_test", engine)
        val ref = api.uploadFile("fennel", "s1", "a.txt", "text/plain", "abc".encodeToByteArray())
        assertEquals("file_1", ref.id)
        assertEquals("Bearer avd_test", putAuth)
        assertEquals("Bearer avd_test", completeAuth)
    }

    @Test
    fun renameSessionPatchesTheBridgeTitleOverride() = runTest {
        var method: HttpMethod? = null
        var path = ""
        var queryAgent: String? = null
        var body = ""
        val engine = MockEngine { request ->
            method = request.method
            path = request.url.encodedPath
            queryAgent = request.url.parameters["agent"]
            body = request.body.toByteArray().decodeToString()
            respond("""{"ok":true,"title":"Renamed chat"}""", HttpStatusCode.OK, jsonHeaders())
        }
        val api = AviaryApi("https://aviary.example.com", "avd_test", engine)
        val saved = api.renameSession("fennel", "s1", "Renamed chat")
        assertEquals(HttpMethod.Patch, method)
        assertEquals("/api/sessions/s1/title", path)
        assertEquals("fennel", queryAgent)
        assertTrue(body.contains("\"title\":\"Renamed chat\""))
        assertEquals("Renamed chat", saved)
    }

    @Test
    fun selfSessionClosePostsAndDecodesTheNote() = runTest {
        var method: HttpMethod? = null
        var path = ""
        val engine = MockEngine { request ->
            method = request.method
            path = request.url.encodedPath
            respond(
                """{"id":"n1","title":"note","closed":true,"items":[],"artifacts":[],"approvals":[],"createdAt":"2026-12-22T10:00:00.000Z","updatedAt":"2026-12-22T10:00:00.000Z","asOf":"2026-12-22T10:00:00.000Z"}""",
                HttpStatusCode.OK,
                jsonHeaders(),
            )
        }
        val api = AviaryApi("https://aviary.example.com", "avd_test", engine)
        val closed = api.setSelfSessionClosed("n1", true)
        assertEquals(HttpMethod.Post, method)
        assertEquals("/api/self/sessions/n1/close", path)
        assertEquals(true, closed.closed)
    }

    @Test
    fun normalizeBridgeUrlAcceptsHttpsAndLocalHttpOnly() {
        assertEquals("https://aviary.example.com", com.aviary.app.data.normalizeBridgeUrl("aviary.example.com/"))
        assertEquals("https://aviary.example.com", com.aviary.app.data.normalizeBridgeUrl("https://aviary.example.com/path"))
        assertEquals("https://aviary.example.com:8443", com.aviary.app.data.normalizeBridgeUrl("https://aviary.example.com:8443"))
        assertEquals("http://127.0.0.1:4173", com.aviary.app.data.normalizeBridgeUrl("http://127.0.0.1:4173"))
        assertEquals("http://10.0.2.2:4173", com.aviary.app.data.normalizeBridgeUrl("http://10.0.2.2:4173"))
        assertNull(com.aviary.app.data.normalizeBridgeUrl("http://example.com"))
        assertNull(com.aviary.app.data.normalizeBridgeUrl("ftp://example.com"))
        assertNull(com.aviary.app.data.normalizeBridgeUrl(""))
    }
}
