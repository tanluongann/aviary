// Small platform boundary: where the token/prefs live, how a browser is opened, and the device's own
// labels. Android uses Keystore-backed EncryptedSharedPreferences + Custom Tabs; iOS uses Keychain +
// the system browser. Nothing in commonMain touches a platform API directly.

package com.aviary.app.data

import com.russhwolf.settings.Settings

data class PickedFile(val name: String, val mime: String, val bytes: ByteArray)

data class AudioCapture(val bytes: ByteArray, val mime: String, val durationMs: Long)

interface VoiceSession {
    fun stop()
    fun cancel()
}

interface PlatformServices {
    /** non-secret preferences and cached snapshots */
    val settings: Settings

    /** the device token and base URL; encrypted on Android, Keychain on iOS */
    val secure: Settings

    val platform: String
    val defaultBridgeUrl: String
    val timeZone: String

    fun openUrl(url: String)

    /** Pick local files for an attachment (empty when the person cancels). */
    suspend fun pickFiles(): List<PickedFile> = emptyList()

    /** Save or share a downloaded attachment through the platform's share sheet. */
    fun shareFile(name: String, mime: String, bytes: ByteArray) {}

    /** Whether this platform can record audio and transcribe it in one session ("both" voice mode). */
    val supportsVoiceBoth: Boolean get() = false

    /** Start speech-to-text dictation; callbacks may arrive on the main thread. Null when unavailable. */
    fun startDictation(
        onPartial: (String) -> Unit,
        onFinal: (String) -> Unit,
        onError: (String) -> Unit,
    ): VoiceSession? = null

    /** Start recording a voice note; stop() delivers the encoded audio. Null when unavailable. */
    fun startRecording(onFinished: (AudioCapture) -> Unit, onError: (String) -> Unit): VoiceSession? = null

    /** Record audio and transcribe it in one session, for the "both" voice mode. */
    fun startVoiceBoth(
        onPartial: (String) -> Unit,
        onFinished: (AudioCapture, String) -> Unit,
        onError: (String) -> Unit,
    ): VoiceSession? = null
}

expect fun epochMillis(): Long

