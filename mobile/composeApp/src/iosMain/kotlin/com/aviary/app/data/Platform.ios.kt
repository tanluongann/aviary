// iOS implementation: Keychain for the device token and base URL, NSUserDefaults for UI state, the
// system browser for approval, and a small Swift host bridge for document picking, sharing and media views.

package com.aviary.app.data

import com.russhwolf.settings.KeychainSettings
import com.russhwolf.settings.NSUserDefaultsSettings
import com.russhwolf.settings.Settings
import kotlinx.cinterop.ExperimentalForeignApi
import kotlinx.cinterop.alloc
import kotlinx.cinterop.memScoped
import kotlinx.cinterop.ptr
import kotlinx.coroutines.suspendCancellableCoroutine
import platform.Foundation.NSBundle
import platform.Foundation.NSURL
import platform.Foundation.NSUserDefaults
import platform.UIKit.UIApplication
import platform.posix.gettimeofday
import platform.posix.timeval
import kotlin.coroutines.resume

class IosPlatformServices(private val host: IosHostBridge? = null) : PlatformServices {
    override val settings: Settings = NSUserDefaultsSettings(NSUserDefaults.standardUserDefaults)
    override val secure: Settings = KeychainSettings(service = "com.aviary.app")
    override val platform: String = "ios"
    override val defaultBridgeUrl: String =
        (NSBundle.mainBundle.objectForInfoDictionaryKey("AviaryDefaultBridgeURL") as? String)
            ?.takeIf { it.isNotBlank() } ?: "https://aviary.example.com"
    override val timeZone: String get() = host?.timeZoneName()?.takeIf { it.isNotBlank() } ?: "UTC"

    override fun openUrl(url: String) {
        val target = NSURL.URLWithString(url) ?: return
        UIApplication.sharedApplication.openURL(target, options = emptyMap<Any?, Any>(), completionHandler = null)
    }

    override suspend fun pickFiles(): List<PickedFile> {
        val bridge = host ?: return emptyList()
        return suspendCancellableCoroutine { continuation ->
            bridge.pickFiles { files -> if (continuation.isActive) continuation.resume(files) }
        }
    }

    override fun shareFile(name: String, mime: String, bytes: ByteArray) {
        host?.shareFile(name, mime, bytes)
    }

    override val supportsVoiceBoth: Boolean get() = true

    override fun startDictation(
        onPartial: (String) -> Unit,
        onFinal: (String) -> Unit,
        onError: (String) -> Unit,
    ): VoiceSession? = host?.startDictation(onPartial, onFinal, onError)

    override fun startRecording(onFinished: (AudioCapture) -> Unit, onError: (String) -> Unit): VoiceSession? =
        host?.startRecording(onFinished, onError)

    override fun startVoiceBoth(
        onPartial: (String) -> Unit,
        onFinished: (AudioCapture, String) -> Unit,
        onError: (String) -> Unit,
    ): VoiceSession? = host?.startVoiceBoth(onPartial, onFinished, onError)
}

@OptIn(ExperimentalForeignApi::class)
actual fun epochMillis(): Long = memScoped {
    val tv = alloc<timeval>()
    gettimeofday(tv.ptr, null)
    tv.tv_sec.toLong() * 1000L + tv.tv_usec.toLong() / 1000L
}
