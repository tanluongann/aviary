package com.aviary.app

import android.Manifest
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.provider.OpenableColumns
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.activity.compose.setContent
import androidx.activity.result.ActivityResultLauncher
import androidx.activity.result.contract.ActivityResultContracts
import com.aviary.app.data.AndroidPlatformServices
import com.aviary.app.data.PickedFile
import com.aviary.app.ui.AviaryApp
import kotlinx.coroutines.CancellableContinuation
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import java.io.ByteArrayOutputStream
import kotlin.coroutines.resume

class MainActivity : ComponentActivity() {
    private lateinit var pickLauncher: ActivityResultLauncher<Array<String>>
    private lateinit var permissionLauncher: ActivityResultLauncher<String>
    private var pickContinuation: CancellableContinuation<List<PickedFile>>? = null
    private var permissionContinuation: CancellableContinuation<Boolean>? = null
    private val ioScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge(
            statusBarStyle = SystemBarStyle.auto(Color.TRANSPARENT, Color.TRANSPARENT),
            navigationBarStyle = SystemBarStyle.auto(Color.TRANSPARENT, Color.TRANSPARENT),
        )
        window.isNavigationBarContrastEnforced = false
        pickLauncher = registerForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { uris ->
            val continuation = pickContinuation ?: return@registerForActivityResult
            pickContinuation = null
            if (uris.isEmpty()) {
                if (continuation.isActive) continuation.resume(emptyList())
                return@registerForActivityResult
            }
            ioScope.launch {
                try {
                    val files = readPicked(uris)
                    withContext(Dispatchers.Main) { if (continuation.isActive) continuation.resume(files) }
                } catch (cause: Throwable) {
                    withContext(Dispatchers.Main) {
                        if (continuation.isActive) continuation.resumeWith(Result.failure(cause))
                    }
                }
            }
        }
        permissionLauncher = registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
            val continuation = permissionContinuation
            permissionContinuation = null
            if (continuation != null && continuation.isActive) continuation.resume(granted)
        }
        val services = AndroidPlatformServices(this)
        services.permissionRequester = { permission ->
            suspendCancellableCoroutine { continuation ->
                val previous = permissionContinuation
                permissionContinuation = continuation
                continuation.invokeOnCancellation { if (permissionContinuation === continuation) permissionContinuation = null }
                if (previous != null && previous.isActive) previous.resume(false)
                permissionLauncher.launch(permission)
            }
        }
        services.filePicker = {
            suspendCancellableCoroutine { continuation ->
                val previous = pickContinuation
                pickContinuation = continuation
                continuation.invokeOnCancellation { if (pickContinuation === continuation) pickContinuation = null }
                if (previous != null && previous.isActive) previous.resume(emptyList())
                pickLauncher.launch(arrayOf("*/*"))
            }
        }
        setContent { AviaryApp(services) }
    }

    private fun readPicked(uris: List<Uri>): List<PickedFile> {
        val files = mutableListOf<PickedFile>()
        var total = 0L
        for (uri in uris.take(8)) {
            val name = displayName(uri) ?: "file-${files.size + 1}"
            val mime = contentResolver.getType(uri) ?: "application/octet-stream"
            val stream = contentResolver.openInputStream(uri) ?: continue
            val bytes = stream.use { input ->
                val out = ByteArrayOutputStream()
                val buffer = ByteArray(64 * 1024)
                while (true) {
                    val read = input.read(buffer)
                    if (read <= 0) break
                    total += read
                    if (total > 8L * 1024 * 1024) {
                        throw IllegalStateException("files can total at most 8 MiB")
                    }
                    out.write(buffer, 0, read)
                }
                out.toByteArray()
            }
            files += PickedFile(name, mime, bytes)
            if (files.size >= 8) break
        }
        return files
    }

    private fun displayName(uri: Uri): String? {
        val projection = arrayOf(OpenableColumns.DISPLAY_NAME)
        contentResolver.query(uri, projection, null, null, null)?.use { cursor ->
            if (cursor.moveToFirst()) {
                val index = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                if (index >= 0) return cursor.getString(index)
            }
        }
        return uri.lastPathSegment
    }
}
