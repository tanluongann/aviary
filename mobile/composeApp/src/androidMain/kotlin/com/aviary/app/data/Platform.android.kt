// Android implementation: EncryptedSharedPreferences (Keystore-backed) for the device token and base
// URL, ordinary private preferences for UI state, and Chrome Custom Tabs for the browser approval flow.

package com.aviary.app.data

import android.Manifest
import android.content.Context
import android.content.Intent
import androidx.core.content.FileProvider
import android.media.MediaRecorder
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import androidx.browser.customtabs.CustomTabsIntent
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey
import com.aviary.app.BuildConfig
import com.russhwolf.settings.Settings
import com.russhwolf.settings.SharedPreferencesSettings
import java.io.File
import java.util.TimeZone
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch

class AndroidPlatformServices(private val context: Context) : PlatformServices {
    override val settings: Settings =
        SharedPreferencesSettings(context.getSharedPreferences("aviary_prefs", Context.MODE_PRIVATE))

    override val secure: Settings by lazy {
        val masterKey = MasterKey.Builder(context)
            .setKeyScheme(MasterKey.KeyScheme.AES256_GCM)
            .build()
        val encrypted = EncryptedSharedPreferences.create(
            context,
            "aviary_secure",
            masterKey,
            EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
            EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM,
        )
        SharedPreferencesSettings(encrypted)
    }

    override val platform: String = "android"
    override val defaultBridgeUrl: String = BuildConfig.DEFAULT_BRIDGE_URL
    override val timeZone: String get() = TimeZone.getDefault().id

    /** Set by MainActivity, which owns the ActivityResult launchers. */
    var filePicker: (suspend () -> List<PickedFile>)? = null
    var permissionRequester: (suspend (String) -> Boolean)? = null

    override suspend fun pickFiles(): List<PickedFile> = filePicker?.invoke() ?: emptyList()

    override fun shareFile(name: String, mime: String, bytes: ByteArray) {
        val dir = File(context.cacheDir, "shared").apply { mkdirs() }
        val safe = name.replace(Regex("[^A-Za-z0-9._-]"), "_").ifBlank { "attachment.bin" }
        val file = File(dir, safe)
        file.writeBytes(bytes)
        val uri = FileProvider.getUriForFile(context, "${context.packageName}.files", file)
        val send = Intent(Intent.ACTION_SEND).apply {
            type = mime.takeIf { it.isNotBlank() } ?: "application/octet-stream"
            putExtra(Intent.EXTRA_STREAM, uri)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        val chooser = Intent.createChooser(send, null).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        context.startActivity(chooser)
    }

    override fun startDictation(
        onPartial: (String) -> Unit,
        onFinal: (String) -> Unit,
        onError: (String) -> Unit,
    ): VoiceSession? {
        val handler = Handler(Looper.getMainLooper())
        var recognizer: SpeechRecognizer? = null
        var active = true
        var stopRequested = false

        fun finishError(message: String) {
            if (!active) return
            active = false
            handler.post {
                runCatching { recognizer?.destroy() }
                recognizer = null
                onError(message)
            }
        }

        val session = object : VoiceSession {
            override fun stop() {
                handler.post {
                    if (recognizer == null) {
                        stopRequested = true
                    } else {
                        runCatching { recognizer?.stopListening() }
                    }
                }
            }

            override fun cancel() {
                active = false
                handler.post {
                    runCatching { recognizer?.cancel() }
                    runCatching { recognizer?.destroy() }
                    recognizer = null
                }
            }
        }

        CoroutineScope(Dispatchers.Main).launch {
            val granted = permissionRequester?.invoke(Manifest.permission.RECORD_AUDIO) ?: true
            if (!granted) {
                active = false
                onError("microphone permission is required for dictation")
                return@launch
            }
            if (!active || stopRequested) {
                active = false
                return@launch
            }
            val rec = SpeechRecognizer.createSpeechRecognizer(context)
            recognizer = rec
            rec.setRecognitionListener(object : RecognitionListener {
                override fun onReadyForSpeech(params: Bundle?) {}
                override fun onBeginningOfSpeech() {}
                override fun onRmsChanged(rmsdB: Float) {}
                override fun onBufferReceived(buffer: ByteArray?) {}
                override fun onEndOfSpeech() {}
                override fun onEvent(eventType: Int, params: Bundle?) {}
                override fun onPartialResults(partialResults: Bundle?) {
                    if (!active) return
                    val text = partialResults?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull().orEmpty()
                    if (text.isNotBlank()) onPartial(text)
                }

                override fun onResults(results: Bundle?) {
                    if (!active) return
                    active = false
                    val text = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull().orEmpty()
                    handler.post {
                        runCatching { recognizer?.destroy() }
                        recognizer = null
                        onFinal(text)
                    }
                }

                override fun onError(error: Int) {
                    if (!active) return
                    active = false
                    handler.post {
                        runCatching { recognizer?.destroy() }
                        recognizer = null
                    }
                    val message = when (error) {
                        SpeechRecognizer.ERROR_NO_MATCH, SpeechRecognizer.ERROR_SPEECH_TIMEOUT -> "no speech was heard"
                        SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> "microphone permission is required for dictation"
                        SpeechRecognizer.ERROR_NETWORK, SpeechRecognizer.ERROR_NETWORK_TIMEOUT -> "speech recognition needs a network connection"
                        else -> "speech recognition failed"
                    }
                    onError(message)
                }
            })
            if (stopRequested) {
                active = false
                runCatching { rec.destroy() }
                recognizer = null
                return@launch
            }
            val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
                putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
                putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
            }
            try {
                rec.startListening(intent)
            } catch (cause: Throwable) {
                finishError("could not start dictation")
            }
        }
        return session
    }

    override fun startRecording(onFinished: (AudioCapture) -> Unit, onError: (String) -> Unit): VoiceSession? {
        val handler = Handler(Looper.getMainLooper())
        var recorder: MediaRecorder? = null
        var file: File? = null
        var startedAt = 0L
        var active = true
        var cancelled = false

        fun stopRecorder() {
            if (!active) return
            active = false
            val rec = recorder ?: return
            recorder = null
            val elapsed = (System.currentTimeMillis() - startedAt).coerceAtLeast(0)
            val out = file
            file = null
            try {
                rec.stop()
            } catch (cause: Throwable) {
                runCatching { rec.release() }
                out?.delete()
                onError("could not finish the recording")
                return
            }
            runCatching { rec.release() }
            val bytes = runCatching { out?.readBytes() }.getOrNull()
            out?.delete()
            if (bytes == null || bytes.isEmpty()) {
                onError("the recording was empty")
            } else {
                onFinished(AudioCapture(bytes, "audio/mp4", elapsed))
            }
        }

        val session = object : VoiceSession {
            override fun stop() {
                handler.post {
                    if (recorder == null) cancelled = true else stopRecorder()
                }
            }

            override fun cancel() {
                handler.post {
                    cancelled = true
                    active = false
                    runCatching { recorder?.stop() }
                    runCatching { recorder?.release() }
                    recorder = null
                    file?.delete()
                    file = null
                }
            }
        }

        CoroutineScope(Dispatchers.Main).launch {
            val granted = permissionRequester?.invoke(Manifest.permission.RECORD_AUDIO) ?: true
            if (!granted) {
                active = false
                onError("microphone permission is required for voice notes")
                return@launch
            }
            if (!active || cancelled) {
                active = false
                return@launch
            }
            try {
                val output = File(context.cacheDir, "voice-${System.currentTimeMillis()}.m4a")
                @Suppress("DEPRECATION")
                val rec = if (Build.VERSION.SDK_INT >= 31) MediaRecorder(context) else MediaRecorder()
                rec.setAudioSource(MediaRecorder.AudioSource.MIC)
                rec.setOutputFormat(MediaRecorder.OutputFormat.MPEG_4)
                rec.setAudioEncoder(MediaRecorder.AudioEncoder.AAC)
                rec.setAudioEncodingBitRate(96_000)
                rec.setAudioSamplingRate(44_100)
                rec.setOutputFile(output.absolutePath)
                rec.prepare()
                if (!active || cancelled) {
                    runCatching { rec.release() }
                    output.delete()
                    active = false
                    return@launch
                }
                rec.start()
                file = output
                recorder = rec
                startedAt = System.currentTimeMillis()
                handler.postDelayed({ if (active) stopRecorder() }, 120_000)
            } catch (cause: Throwable) {
                active = false
                runCatching { recorder?.release() }
                recorder = null
                file?.delete()
                file = null
                onError("could not start voice recording")
            }
        }
        return session
    }

    override fun openUrl(url: String) {
        val uri = Uri.parse(url)
        try {
            CustomTabsIntent.Builder().setShowTitle(true).build().launchUrl(context, uri)
        } catch (_: Throwable) {
            val fallback = Intent(Intent.ACTION_VIEW, uri).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            context.startActivity(fallback)
        }
    }
}

actual fun epochMillis(): Long = System.currentTimeMillis()
