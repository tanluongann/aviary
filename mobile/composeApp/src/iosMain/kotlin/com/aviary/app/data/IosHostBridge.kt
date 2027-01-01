package com.aviary.app.data

import platform.UIKit.UIView

interface IosHostBridge {
    fun pickFiles(callback: (List<PickedFile>) -> Unit)
    fun shareFile(name: String, mime: String, bytes: ByteArray)
    fun timeZoneName(): String
    fun createView(kind: String, bytes: ByteArray, mime: String?, html: String, onInput: (String) -> Unit): UIView?

    fun startDictation(
        onPartial: (String) -> Unit,
        onFinal: (String) -> Unit,
        onError: (String) -> Unit,
    ): VoiceSession?

    fun startRecording(onFinished: (AudioCapture) -> Unit, onError: (String) -> Unit): VoiceSession?

    fun startVoiceBoth(
        onPartial: (String) -> Unit,
        onFinished: (AudioCapture, String) -> Unit,
        onError: (String) -> Unit,
    ): VoiceSession?
}

object IosHost {
    var bridge: IosHostBridge? = null
}
