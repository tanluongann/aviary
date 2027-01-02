package com.aviary.app

import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.media.audiofx.AcousticEchoCanceler
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.AudioTrack
import android.media.MediaRecorder
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.ParcelFileDescriptor
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.util.Base64
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.File
import java.util.Locale
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.math.sqrt

/**
 * Android's native audio layer behind the web client's speech contract:
 *  - voice notes and "both" record a 16 kHz WAV with AudioRecord,
 *  - transcript and call listening use the platform SpeechRecognizer,
 *  - call replies stream PCM from the bridge into AudioTrack,
 *  - a voice-communication AudioRecord + AcousticEchoCanceler watches for barge-in while speaking.
 * All events leave through [emit] on the main thread.
 */
class AudioBridge(
    context: Context,
    private val emit: (String) -> Unit,
    private val ensureMic: (onGranted: () -> Unit, onDenied: () -> Unit) -> Unit,
) {
    private val appContext = context.applicationContext
    private val main = Handler(Looper.getMainLooper())
    private val audioManager = appContext.getSystemService(Context.AUDIO_SERVICE) as AudioManager

    private var utteranceSeq = 0
    private var callToken = 0
    private var callActive = false
    private var callListening = false
    private var callSpeaking = false
    private var callLang = defaultLanguage()
    private var callRecognizer: SpeechRecognizer? = null
    private var callIntentId: String? = null
    private var callPartial = ""
    private var callPlaybackId: String? = null
    private var savedAudioMode: Int? = null
    private var savedSpeaker: Boolean? = null

    private var captureToken = 0
    private var captureMode: String? = null
    private var captureStopping = false
    private var captureLang = defaultLanguage()
    private var capturePartial = ""
    private var captureStartedAt = 0L
    @Volatile
    private var captureStopped = false
    private var captureRecognizer: SpeechRecognizer? = null
    private var captureStopFallback: Runnable? = null
    private var captureRecord: AudioRecord? = null
    private var captureThread: Thread? = null
    private val capturePcm = ByteArrayOutputStream()
    private var transcribeRecognizer: SpeechRecognizer? = null
    private var transcribePfd: ParcelFileDescriptor? = null
    private var transcribeTemp: File? = null
    private var transcribeDone = false

    private val trackLock = Any()
    private var track: AudioTrack? = null
    private var trackStreamEnded = false
    private var totalFramesWritten = 0L
    private var trackDrainRunnable: Runnable? = null

    @Volatile
    private var bargeStop = false
    private var bargeRecord: AudioRecord? = null
    private var bargeAec: AcousticEchoCanceler? = null
    private var bargeThread: Thread? = null
    private var bargeStartedAt = 0L

    private fun defaultLanguage(): String =
        Locale.getDefault().toLanguageTag().takeIf { it.isNotBlank() } ?: "en-US"

    private fun normalizeLang(lang: String): String =
        lang.trim().replace('_', '-').takeIf { it.isNotEmpty() } ?: defaultLanguage()

    private fun onMainSync(timeoutMs: Long = 3000, block: () -> Unit) {
        if (Looper.myLooper() == Looper.getMainLooper()) {
            block()
            return
        }
        val latch = CountDownLatch(1)
        main.post {
            try {
                block()
            } finally {
                latch.countDown()
            }
        }
        latch.await(timeoutMs, TimeUnit.MILLISECONDS)
    }

    private fun event(type: String, vararg values: Pair<String, Any?>): JSONObject {
        val json = JSONObject()
        json.put("type", type)
        for ((key, value) in values) if (value != null) json.put(key, value)
        return json
    }

    private fun emitEvent(json: JSONObject) {
        val text = json.toString()
        main.post { emit(text) }
    }

    private fun okJson(): String = JSONObject().put("ok", true).toString()

    private fun failJson(error: String, reason: String? = null): String {
        val json = JSONObject().put("ok", false).put("error", error)
        if (reason != null) json.put("reason", reason)
        return json.toString()
    }

    private fun firstText(bundle: Bundle?): String {
        val rows = bundle?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION) ?: return ""
        return rows.firstOrNull()?.trim().orEmpty()
    }

    private fun recognizerIntent(lang: String, partials: Boolean = true): Intent =
        Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
            putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            putExtra(RecognizerIntent.EXTRA_LANGUAGE, normalizeLang(lang))
            putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, partials)
            putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
            putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, appContext.packageName)
            putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, 1000L)
            putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS, 1000L)
            putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_MINIMUM_LENGTH_MILLIS, 500L)
        }

    // ---- voice call -----------------------------------------------------------------------------

    fun startCall(lang: String) {
        onMainSync {
            cancelCaptureInternal()
            if (callActive) stopCallInternal(emitStopped = false)
            callActive = true
            callListening = false
            callSpeaking = false
            callLang = normalizeLang(lang)
            val token = ++callToken
            emitEvent(event("call_permission"))
            ensureMic({
                if (!callActive || callToken != token) return@ensureMic
                AviaryAudioService.start(appContext, "Voice call")
                beginCallAudio()
                startCallListening()
            }, {
                if (callToken != token) return@ensureMic
                callActive = false
                emitEvent(event("call_error", "error" to "microphone permission was denied — enable Microphone for Aviary in Settings"))
                AviaryAudioService.stop(appContext)
            })
        }
    }

    fun callListen() {
        onMainSync {
            if (callActive && !callSpeaking && !callListening) startCallListening()
        }
    }

    fun stopCall() {
        onMainSync { stopCallInternal(emitStopped = true) }
    }

    private fun stopCallInternal(emitStopped: Boolean) {
        val wasActive = callActive
        callActive = false
        callToken += 1
        callListening = false
        callSpeaking = false
        destroyCallRecognizer()
        finishPlayback("stopped")
        stopBargeMonitor()
        endCallAudio()
        AviaryAudioService.stop(appContext)
        if (wasActive && emitStopped) emitEvent(event("call_stopped"))
    }

    private fun startCallListening() {
        if (!callActive || callSpeaking || callListening || captureMode != null) return
        if (!SpeechRecognizer.isRecognitionAvailable(appContext)) {
            emitEvent(event("call_error", "error" to "speech recognition is unavailable on this device"))
            return
        }
        destroyCallRecognizer()
        val recognizer = try {
            SpeechRecognizer.createSpeechRecognizer(appContext)
        } catch (_: Throwable) {
            null
        }
        if (recognizer == null) {
            emitEvent(event("call_error", "error" to "speech recognition is unavailable on this device"))
            return
        }
        val id = "utt-${++utteranceSeq}"
        callRecognizer = recognizer
        callIntentId = id
        callPartial = ""
        callListening = true
        recognizer.setRecognitionListener(object : RecognitionListener {
            override fun onReadyForSpeech(params: Bundle?) {}
            override fun onBeginningOfSpeech() {
                if (callActive && callListening && callIntentId == id) {
                    emitEvent(event("hearing", "id" to id))
                }
            }
            override fun onRmsChanged(rmsdB: Float) {}
            override fun onBufferReceived(buffer: ByteArray?) {}
            override fun onEndOfSpeech() {}
            override fun onError(error: Int) {
                handleCallRecognitionError(id, error)
            }
            override fun onResults(results: Bundle?) {
                if (!callActive || callIntentId != id) return
                val text = firstText(results)
                destroyCallRecognizer()
                emitEvent(event("final", "id" to id, "text" to text))
            }
            override fun onPartialResults(partialResults: Bundle?) {
                if (!callActive || !callListening || callIntentId != id) return
                val text = firstText(partialResults)
                if (text.isNotEmpty() && text != callPartial) {
                    callPartial = text
                    emitEvent(event("partial", "id" to id, "text" to text))
                }
            }
            override fun onEvent(eventType: Int, params: Bundle?) {}
        })
        try {
            recognizer.startListening(recognizerIntent(callLang))
        } catch (_: Throwable) {
            destroyCallRecognizer()
            emitEvent(event("call_error", "error" to "speech recognition could not start"))
            return
        }
        emitEvent(event("listening", "id" to id))
    }

    private fun handleCallRecognitionError(id: String, error: Int) {
        if (!callActive || callIntentId != id) return
        destroyCallRecognizer()
        if (error == SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS) {
            emitEvent(event("call_error", "error" to "microphone permission is required"))
            return
        }
        if (error == SpeechRecognizer.ERROR_SERVER) {
            emitEvent(event("call_error", "error" to "speech recognition is unavailable right now"))
            return
        }
        if (callActive && !callSpeaking) {
            main.postDelayed({
                if (callActive && !callSpeaking && !callListening) startCallListening()
            }, 350)
        }
    }

    private fun destroyCallRecognizer() {
        val recognizer = callRecognizer
        callRecognizer = null
        callIntentId = null
        callListening = false
        if (recognizer != null) {
            runCatching { recognizer.cancel() }
            runCatching { recognizer.destroy() }
        }
    }

    @Suppress("DEPRECATION")
    private fun beginCallAudio() {
        try {
            savedAudioMode = audioManager.mode
            savedSpeaker = audioManager.isSpeakerphoneOn
            audioManager.mode = AudioManager.MODE_IN_COMMUNICATION
            audioManager.isSpeakerphoneOn = true
        } catch (_: Throwable) {
            /* use the current route if the device refuses the mode */
        }
    }

    @Suppress("DEPRECATION")
    private fun endCallAudio() {
        try {
            savedSpeaker?.let { audioManager.isSpeakerphoneOn = it }
            savedAudioMode?.let { audioManager.mode = it }
        } catch (_: Throwable) {
            /* ignore route restore failure */
        }
        savedSpeaker = null
        savedAudioMode = null
    }

    // ---- streamed TTS playback ------------------------------------------------------------------

    fun playStreamStart(id: String, sampleRate: Int, channels: Int): String {
        if (id.isBlank()) return failJson("audio stream needs an id", "error")
        if (channels != 1) return failJson("streaming speech must be mono", "error")
        val rate = if (sampleRate in 8000..96000) sampleRate else 24000
        var started = true
        onMainSync {
            destroyCallRecognizer()
            callListening = false
            callSpeaking = true
            callPlaybackId = id
            started = startAudioTrack(rate)
            if (started) startBargeMonitor()
        }
        if (!started) {
            callSpeaking = false
            callPlaybackId = null
            emitEvent(playFinishedEvent(id, "error"))
            return failJson("audio playback could not start", "error")
        }
        return okJson()
    }

    fun playStreamChunk(id: String, base64Pcm: String): String {
        val bytes = try {
            Base64.decode(base64Pcm, Base64.DEFAULT)
        } catch (_: Throwable) {
            return failJson("invalid audio chunk", "error")
        }
        val even = bytes.size - (bytes.size % 2)
        if (even <= 0) return okJson()
        synchronized(trackLock) {
            val audioTrack = track
            if (!callSpeaking || callPlaybackId != id || audioTrack == null) {
                return JSONObject().put("ok", false).put("reason", if (callActive) "barge_in" else "stopped").toString()
            }
            val written = try {
                audioTrack.write(bytes, 0, even, AudioTrack.WRITE_BLOCKING)
            } catch (_: Throwable) {
                -1
            }
            if (written <= 0) {
                return failJson("audio playback failed", "error")
            }
            totalFramesWritten += written.toLong() / 2
        }
        return okJson()
    }

    fun playStreamEnd(id: String): String {
        synchronized(trackLock) {
            if (callPlaybackId == id) trackStreamEnded = true
        }
        if (!callSpeaking || track == null) {
            emitEvent(playFinishedEvent(id, if (callActive) "barge_in" else "stopped"))
            return okJson()
        }
        scheduleDrainCheck()
        return okJson()
    }

    fun stopPlayback(reason: String = "stopped") {
        onMainSync { finishPlayback(reason) }
    }

    private fun startAudioTrack(rate: Int): Boolean {
        synchronized(trackLock) {
            releaseTrackLocked()
            val minBuffer = AudioTrack.getMinBufferSize(rate, AudioFormat.CHANNEL_OUT_MONO, AudioFormat.ENCODING_PCM_16BIT)
            if (minBuffer <= 0) return false
            val bufferBytes = maxOf(minBuffer, rate * 2 * 200 / 1000)
            val attrs = AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
                .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                .build()
            val format = AudioFormat.Builder()
                .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                .setSampleRate(rate)
                .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
                .build()
            val created = try {
                AudioTrack.Builder()
                    .setAudioAttributes(attrs)
                    .setAudioFormat(format)
                    .setBufferSizeInBytes(bufferBytes)
                    .setTransferMode(AudioTrack.MODE_STREAM)
                    .build()
            } catch (_: Throwable) {
                null
            }
            if (created == null || created.state != AudioTrack.STATE_INITIALIZED) {
                runCatching { created?.release() }
                return false
            }
            track = created
            trackStreamEnded = false
            totalFramesWritten = 0L
            try {
                created.play()
            } catch (_: Throwable) {
                runCatching { created.release() }
                track = null
                return false
            }
            return true
        }
    }

    private fun releaseTrackLocked() {
        val audioTrack = track
        track = null
        if (audioTrack != null) {
            runCatching { audioTrack.pause() }
            runCatching { audioTrack.flush() }
            runCatching { audioTrack.stop() }
            runCatching { audioTrack.release() }
        }
    }

    private fun scheduleDrainCheck() {
        trackDrainRunnable?.let { main.removeCallbacks(it) }
        val check = object : Runnable {
            override fun run() {
                if (!callSpeaking) return
                val audioTrack = track
                if (audioTrack == null) {
                    finishPlayback("error")
                    return
                }
                if (!trackStreamEnded) return
                val head = audioTrack.playbackHeadPosition.toLong() and 0xFFFFFFFFL
                if (totalFramesWritten <= 0L || head >= totalFramesWritten) {
                    finishPlayback("finished")
                    return
                }
                main.postDelayed(this, 40)
            }
        }
        trackDrainRunnable = check
        main.postDelayed(check, 40)
    }

    private fun finishPlayback(reason: String) {
        val id: String?
        synchronized(trackLock) {
            trackDrainRunnable?.let { main.removeCallbacks(it) }
            trackDrainRunnable = null
            releaseTrackLocked()
            id = callPlaybackId
            callPlaybackId = null
            callSpeaking = false
            trackStreamEnded = false
            totalFramesWritten = 0L
        }
        stopBargeMonitor()
        if (id != null) emitEvent(playFinishedEvent(id, reason))
    }

    private fun playFinishedEvent(id: String, reason: String): JSONObject = event(
        "play_finished",
        "id" to id,
        "result" to JSONObject().put("ok", reason == "finished").put("reason", reason),
    )

    // ---- barge-in monitor while TTS plays -------------------------------------------------------

    private fun startBargeMonitor() {
        stopBargeMonitor()
        bargeStop = false
        bargeStartedAt = System.currentTimeMillis()
        val rate = 16000
        val minBuffer = AudioRecord.getMinBufferSize(rate, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
        if (minBuffer <= 0) return
        val record = try {
            AudioRecord(
                MediaRecorder.AudioSource.VOICE_COMMUNICATION,
                rate,
                AudioFormat.CHANNEL_IN_MONO,
                AudioFormat.ENCODING_PCM_16BIT,
                maxOf(minBuffer * 2, 4096),
            )
        } catch (_: Throwable) {
            null
        }
        if (record == null || record.state != AudioRecord.STATE_INITIALIZED) {
            runCatching { record?.release() }
            return
        }
        try {
            if (AcousticEchoCanceler.isAvailable()) {
                bargeAec = AcousticEchoCanceler.create(record.audioSessionId)?.apply { enabled = true }
            }
        } catch (_: Throwable) {
            bargeAec = null
        }
        try {
            record.startRecording()
        } catch (_: Throwable) {
            runCatching { record.release() }
            runCatching { bargeAec?.release() }
            bargeAec = null
            return
        }
        bargeRecord = record
        val thread = Thread {
            val samples = ShortArray(320)
            var voiced = 0
            while (!bargeStop) {
                val read = try {
                    record.read(samples, 0, samples.size)
                } catch (_: Throwable) {
                    -1
                }
                if (read <= 0) continue
                if (System.currentTimeMillis() - bargeStartedAt < 320) continue
                var sum = 0.0
                for (index in 0 until read) {
                    val value = samples[index] / 32768.0
                    sum += value * value
                }
                val rms = sqrt(sum / read)
                if (rms > 0.025) voiced += 1 else voiced = 0
                if (voiced >= 3) {
                    bargeStop = true
                    main.post { handleBargeIn() }
                    break
                }
            }
        }
        thread.isDaemon = true
        bargeThread = thread
        thread.start()
    }

    private fun stopBargeMonitor() {
        bargeStop = true
        val record = bargeRecord
        bargeRecord = null
        runCatching { record?.stop() }
        runCatching { record?.release() }
        bargeAec?.let {
            runCatching { it.enabled = false }
            runCatching { it.release() }
        }
        bargeAec = null
        bargeThread = null
    }

    private fun handleBargeIn() {
        if (!callActive || !callSpeaking) return
        val id = callPlaybackId ?: ""
        stopBargeMonitor()
        synchronized(trackLock) {
            trackDrainRunnable?.let { main.removeCallbacks(it) }
            trackDrainRunnable = null
            releaseTrackLocked()
            callPlaybackId = null
            callSpeaking = false
            trackStreamEnded = false
            totalFramesWritten = 0L
        }
        emitEvent(event("barge_in", "id" to id))
        emitEvent(playFinishedEvent(id, "barge_in"))
        if (callActive) startCallListening()
    }

    // ---- voice notes, transcript and both -------------------------------------------------------

    fun captureStart(mode: String, lang: String) {
        onMainSync {
            stopCallInternal(emitStopped = false)
            cancelCaptureInternal()
            val chosen = if (mode == "transcript" || mode == "both") mode else "voice"
            val token = ++captureToken
            captureMode = chosen
            captureLang = normalizeLang(lang)
            captureStopping = false
            capturePartial = ""
            captureStartedAt = System.currentTimeMillis()
            ensureMic({
                if (captureToken != token || captureMode != chosen) return@ensureMic
                AviaryAudioService.start(appContext, if (chosen == "transcript") "Listening" else "Recording")
                if (chosen == "transcript") startCaptureTranscription(token)
                else startCaptureRecording(token)
            }, {
                if (captureToken != token) return@ensureMic
                failCapture("microphone permission was denied — enable Microphone for Aviary in Settings")
            })
        }
    }

    fun captureStop() {
        val mode = captureMode ?: return
        if (captureStopping) return
        captureStopping = true
        if (mode == "transcript") {
            onMainSync {
                val recognizer = captureRecognizer
                if (recognizer != null) runCatching { recognizer.stopListening() }
                scheduleCaptureStopFallback(captureToken)
            }
            return
        }
        captureStopped = true
        runCatching { captureRecord?.stop() }
        val thread = captureThread
        val token = captureToken
        Thread {
            if (thread != null) runCatching { thread.join(1500) }
            val pcm = synchronized(capturePcm) { capturePcm.toByteArray() }
            main.post { finishCaptureRecording(mode, pcm, token) }
        }.apply { isDaemon = true }.start()
    }

    fun captureCancel() {
        onMainSync { cancelCaptureInternal() }
    }

    private fun startCaptureRecording(token: Int) {
        val rate = 16000
        val minBuffer = AudioRecord.getMinBufferSize(rate, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
        if (minBuffer <= 0) {
            failCapture("this device cannot record audio")
            return
        }
        val record = try {
            AudioRecord(
                MediaRecorder.AudioSource.MIC,
                rate,
                AudioFormat.CHANNEL_IN_MONO,
                AudioFormat.ENCODING_PCM_16BIT,
                maxOf(minBuffer * 2, 4096),
            )
        } catch (_: Throwable) {
            null
        }
        if (record == null || record.state != AudioRecord.STATE_INITIALIZED) {
            runCatching { record?.release() }
            failCapture("microphone could not start")
            return
        }
        synchronized(capturePcm) { capturePcm.reset() }
        captureStopped = false
        captureRecord = record
        try {
            record.startRecording()
        } catch (_: Throwable) {
            captureRecord = null
            runCatching { record.release() }
            failCapture("microphone could not start")
            return
        }
        val thread = Thread {
            val buffer = ByteArray(3200)
            try {
                while (!captureStopped) {
                    val read = try {
                        record.read(buffer, 0, buffer.size)
                    } catch (_: Throwable) {
                        -1
                    }
                    if (read <= 0) {
                        if (captureStopped) break
                        continue
                    }
                    synchronized(capturePcm) { capturePcm.write(buffer, 0, read) }
                }
            } catch (_: Throwable) {
                /* recording stopped */
            } finally {
                runCatching { record.stop() }
                runCatching { record.release() }
            }
        }
        thread.isDaemon = true
        captureThread = thread
        thread.start()
    }

    private fun finishCaptureRecording(mode: String, pcm: ByteArray, token: Int) {
        if (captureToken != token || captureMode != mode) return
        captureRecord = null
        captureThread = null
        val durationMs = (System.currentTimeMillis() - captureStartedAt).coerceAtLeast(0)
        if (pcm.isEmpty()) {
            failCapture("the recording was empty")
            return
        }
        val wav = pcmToWav(pcm, 16000)
        if (mode == "voice") {
            emitCaptureFinal("", wav, durationMs)
            cleanupCaptureAfterFinal()
            return
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && SpeechRecognizer.isRecognitionAvailable(appContext)) {
            transcribeWav(wav, durationMs, token)
        } else {
            // Older recognizers cannot read a file; keep the audio and let the note send without words.
            emitCaptureFinal("", wav, durationMs)
            cleanupCaptureAfterFinal()
        }
    }

    private fun startCaptureTranscription(token: Int) {
        if (captureToken != token || captureMode != "transcript") return
        destroyCaptureRecognizer()
        if (!SpeechRecognizer.isRecognitionAvailable(appContext)) {
            failCapture("speech recognition is unavailable on this device")
            return
        }
        val recognizer = try {
            SpeechRecognizer.createSpeechRecognizer(appContext)
        } catch (_: Throwable) {
            null
        }
        if (recognizer == null) {
            failCapture("speech recognition is unavailable on this device")
            return
        }
        captureRecognizer = recognizer
        recognizer.setRecognitionListener(object : RecognitionListener {
            override fun onReadyForSpeech(params: Bundle?) {}
            override fun onBeginningOfSpeech() {}
            override fun onRmsChanged(rmsdB: Float) {}
            override fun onBufferReceived(buffer: ByteArray?) {}
            override fun onEndOfSpeech() {}
            override fun onError(error: Int) {
                if (captureToken != token || captureMode != "transcript") return
                if (captureStopping) {
                    finishCaptureTranscript(capturePartial, token)
                    return
                }
                if (error == SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS) {
                    failCapture("microphone permission is required")
                    return
                }
                if (error == SpeechRecognizer.ERROR_NO_MATCH || error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT) {
                    if (capturePartial.isNotBlank()) {
                        finishCaptureTranscript(capturePartial, token)
                    } else {
                        destroyCaptureRecognizer()
                        main.postDelayed({
                            if (captureMode == "transcript" && !captureStopping && captureToken == token) {
                                startCaptureTranscription(token)
                            }
                        }, 300)
                    }
                    return
                }
                if (error != SpeechRecognizer.ERROR_CLIENT) {
                    failCapture("speech recognition failed")
                }
            }
            override fun onResults(results: Bundle?) {
                if (captureToken != token || captureMode != "transcript") return
                finishCaptureTranscript(firstText(results), token)
            }
            override fun onPartialResults(partialResults: Bundle?) {
                if (captureToken != token || captureMode != "transcript" || captureStopping) return
                val text = firstText(partialResults)
                if (text.isNotEmpty() && text != capturePartial) {
                    capturePartial = text
                    emitEvent(event("capture_partial", "text" to text))
                }
            }
            override fun onEvent(eventType: Int, params: Bundle?) {}
        })
        try {
            recognizer.startListening(recognizerIntent(captureLang))
        } catch (_: Throwable) {
            destroyCaptureRecognizer()
            failCapture("speech recognition could not start")
        }
    }

    private fun scheduleCaptureStopFallback(token: Int) {
        captureStopFallback?.let { main.removeCallbacks(it) }
        val fallback = Runnable {
            if (captureToken == token && captureMode == "transcript" && captureStopping) {
                finishCaptureTranscript(capturePartial, token)
            }
        }
        captureStopFallback = fallback
        main.postDelayed(fallback, 1800)
    }

    private fun finishCaptureTranscript(text: String, token: Int) {
        if (captureToken != token || captureMode != "transcript") return
        captureStopFallback?.let { main.removeCallbacks(it) }
        captureStopFallback = null
        destroyCaptureRecognizer()
        emitEvent(event("capture_final", "text" to text.trim()))
        cleanupCaptureAfterFinal()
    }

    private fun destroyCaptureRecognizer() {
        val recognizer = captureRecognizer
        captureRecognizer = null
        if (recognizer != null) {
            runCatching { recognizer.cancel() }
            runCatching { recognizer.destroy() }
        }
    }

    private fun transcribeWav(wav: ByteArray, durationMs: Long, token: Int) {
        if (captureToken != token) return
        val file = try {
            File(appContext.cacheDir, "aviary-both-${System.currentTimeMillis()}.wav").also { it.writeBytes(wav) }
        } catch (_: Throwable) {
            emitCaptureFinal("", wav, durationMs)
            cleanupCaptureAfterFinal()
            return
        }
        val pfd = try {
            ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY)
        } catch (_: Throwable) {
            runCatching { file.delete() }
            emitCaptureFinal("", wav, durationMs)
            cleanupCaptureAfterFinal()
            return
        }
        val recognizer = try {
            SpeechRecognizer.createSpeechRecognizer(appContext)
        } catch (_: Throwable) {
            null
        }
        if (recognizer == null) {
            runCatching { pfd.close() }
            runCatching { file.delete() }
            emitCaptureFinal("", wav, durationMs)
            cleanupCaptureAfterFinal()
            return
        }
        transcribeRecognizer = recognizer
        transcribePfd = pfd
        transcribeTemp = file
        transcribeDone = false
        recognizer.setRecognitionListener(object : RecognitionListener {
            override fun onReadyForSpeech(params: Bundle?) {}
            override fun onBeginningOfSpeech() {}
            override fun onRmsChanged(rmsdB: Float) {}
            override fun onBufferReceived(buffer: ByteArray?) {}
            override fun onEndOfSpeech() {}
            override fun onError(error: Int) {
                finishTranscribe(token, wav, durationMs, "")
            }
            override fun onResults(results: Bundle?) {
                finishTranscribe(token, wav, durationMs, firstText(results))
            }
            override fun onPartialResults(partialResults: Bundle?) {}
            override fun onEvent(eventType: Int, params: Bundle?) {}
        })
        val intent = recognizerIntent(captureLang, partials = false).apply {
            putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE, pfd)
            putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_CHANNEL_COUNT, 1)
            putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_ENCODING, AudioFormat.ENCODING_PCM_16BIT)
            putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_SAMPLING_RATE, 16000)
        }
        try {
            recognizer.startListening(intent)
        } catch (_: Throwable) {
            finishTranscribe(token, wav, durationMs, "")
            return
        }
        main.postDelayed({ finishTranscribe(token, wav, durationMs, "") }, 15000)
    }

    private fun finishTranscribe(token: Int, wav: ByteArray, durationMs: Long, text: String) {
        if (transcribeDone) return
        transcribeDone = true
        val recognizer = transcribeRecognizer
        transcribeRecognizer = null
        if (recognizer != null) {
            runCatching { recognizer.cancel() }
            runCatching { recognizer.destroy() }
        }
        runCatching { transcribePfd?.close() }
        transcribePfd = null
        transcribeTemp?.let { runCatching { it.delete() } }
        transcribeTemp = null
        if (captureToken != token) return
        emitCaptureFinal(text.trim(), wav, durationMs)
        cleanupCaptureAfterFinal()
    }

    private fun emitCaptureFinal(text: String, wav: ByteArray?, durationMs: Long) {
        val json = event(
            "capture_final",
            "text" to text,
            "mime" to if (wav != null) "audio/wav" else null,
            "durationMs" to durationMs,
        )
        if (wav != null) json.put("audio", Base64.encodeToString(wav, Base64.NO_WRAP))
        emitEvent(json)
    }

    private fun cleanupCaptureAfterFinal() {
        captureStopFallback?.let { main.removeCallbacks(it) }
        captureStopFallback = null
        captureMode = null
        captureStopping = false
        capturePartial = ""
        captureToken += 1
        AviaryAudioService.stop(appContext)
    }

    private fun failCapture(message: String) {
        captureToken += 1
        captureStopping = false
        captureMode = null
        captureStopFallback?.let { main.removeCallbacks(it) }
        captureStopFallback = null
        destroyCaptureRecognizer()
        stopCaptureRecording()
        cleanupTranscribe()
        emitEvent(event("capture_error", "error" to message))
        AviaryAudioService.stop(appContext)
    }

    private fun stopCaptureRecording() {
        captureStopped = true
        val record = captureRecord
        captureRecord = null
        runCatching { record?.stop() }
        runCatching { record?.release() }
        captureThread = null
        synchronized(capturePcm) { capturePcm.reset() }
    }

    private fun cancelCaptureInternal() {
        captureToken += 1
        captureStopping = false
        captureMode = null
        capturePartial = ""
        captureStopFallback?.let { main.removeCallbacks(it) }
        captureStopFallback = null
        destroyCaptureRecognizer()
        stopCaptureRecording()
        cleanupTranscribe()
        AviaryAudioService.stop(appContext)
    }

    private fun cleanupTranscribe() {
        transcribeDone = true
        val recognizer = transcribeRecognizer
        transcribeRecognizer = null
        if (recognizer != null) {
            runCatching { recognizer.cancel() }
            runCatching { recognizer.destroy() }
        }
        runCatching { transcribePfd?.close() }
        transcribePfd = null
        transcribeTemp?.let { runCatching { it.delete() } }
        transcribeTemp = null
    }

    private fun pcmToWav(pcm: ByteArray, sampleRate: Int): ByteArray {
        val out = ByteArrayOutputStream(44 + pcm.size)
        fun ascii(text: String) { out.write(text.toByteArray(Charsets.US_ASCII)) }
        fun int32(value: Int) {
            out.write(value and 0xff)
            out.write((value shr 8) and 0xff)
            out.write((value shr 16) and 0xff)
            out.write((value shr 24) and 0xff)
        }
        fun int16(value: Int) {
            out.write(value and 0xff)
            out.write((value shr 8) and 0xff)
        }
        val dataSize = pcm.size
        ascii("RIFF")
        int32(36 + dataSize)
        ascii("WAVE")
        ascii("fmt ")
        int32(16)
        int16(1)
        int16(1)
        int32(sampleRate)
        int32(sampleRate * 2)
        int16(2)
        int16(16)
        ascii("data")
        int32(dataSize)
        out.write(pcm)
        return out.toByteArray()
    }

    // ---- lifecycle --------------------------------------------------------------------------------

    fun stopAllFromNotification() {
        onMainSync {
            val wasCall = callActive
            val wasCapture = captureMode != null
            stopCallInternal(emitStopped = wasCall)
            cancelCaptureInternal()
            if (wasCapture) emitEvent(event("capture_error", "error" to "stopped"))
            finishPlayback("stopped")
            AviaryAudioService.stop(appContext)
        }
    }

    fun shutdown() {
        onMainSync {
            stopCallInternal(emitStopped = false)
            cancelCaptureInternal()
            stopBargeMonitor()
            finishPlayback("stopped")
            AviaryAudioService.stop(appContext)
        }
    }
}
