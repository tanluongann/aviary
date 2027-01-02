package com.aviary.app

import android.Manifest
import android.annotation.SuppressLint
import android.app.DownloadManager
import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.SharedPreferences
import android.content.pm.PackageManager
import android.content.res.ColorStateList
import android.content.res.Configuration
import android.graphics.Color
import android.graphics.Typeface
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.provider.MediaStore
import android.text.InputType
import android.util.Base64
import android.util.Log
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.DownloadListener
import android.webkit.JavascriptInterface
import android.webkit.PermissionRequest
import android.webkit.RenderProcessGoneDetail
import android.webkit.SslErrorHandler
import android.webkit.URLUtil
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.FileProvider
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.webkit.ScriptHandler
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.io.OutputStream
import java.util.ArrayDeque
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicLong

/**
 * Android ships the web experience inside a native WebView shell. The web app stays live from the
 * bridge (every feature and deploy lands immediately); the shell adds the native essentials:
 * safe areas, theme-matched system bars, back handling, file upload/download/share, microphone
 * permission, external-browser links and a native bridge-address screen when the host is unreachable.
 */
class MainActivity : ComponentActivity() {
    private lateinit var root: FrameLayout
    private lateinit var web: WebView
    private lateinit var prefs: SharedPreferences
    private var bridgeUri: Uri? = null
    private var bridgeOrigin = ""
    private var allowAuthExternal = false

    @Volatile
    private var pageTrusted = false
    private var documentScriptSupported = false
    private var scriptHandler: ScriptHandler? = null
    private var fileCallback: ValueCallback<Array<Uri>>? = null
    private var pendingMic: PermissionRequest? = null
    private var micPromptInFlight = false
    private val pendingNativeMic = ArrayDeque<Pair<() -> Unit, () -> Unit>>()
    private var audioBridge: AudioBridge? = null
    private var errorView: View? = null
    private var splash: View? = null
    private var isDark = false

    private val sessions = ConcurrentHashMap<String, FileSession>()
    private val sessionSeq = AtomicLong(0)

    private val openSingle = registerForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        deliverFiles(uri?.let { arrayOf(it) })
    }
    private val openMultiple = registerForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { uris ->
        deliverFiles(uris.takeIf { it.isNotEmpty() }?.toTypedArray())
    }
    private val micPermission = registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        micPromptInFlight = false
        val request = pendingMic
        pendingMic = null
        if (request != null) {
            val audio = request.resources.filter { it == PermissionRequest.RESOURCE_AUDIO_CAPTURE }.toTypedArray()
            if (granted && audio.isNotEmpty()) request.grant(audio) else request.deny()
        }
        val pending = ArrayList(pendingNativeMic)
        pendingNativeMic.clear()
        for ((onGranted, onDenied) in pending) {
            runCatching { if (granted) onGranted() else onDenied() }
        }
    }

    private fun ensureMicPermission(onGranted: () -> Unit, onDenied: () -> Unit) {
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
            onGranted()
            return
        }
        pendingNativeMic.addLast(onGranted to onDenied)
        if (!micPromptInFlight) {
            micPromptInFlight = true
            try {
                micPermission.launch(Manifest.permission.RECORD_AUDIO)
            } catch (_: Throwable) {
                micPromptInFlight = false
                val pending = ArrayList(pendingNativeMic)
                pendingNativeMic.clear()
                for ((_, denied) in pending) runCatching { denied() }
            }
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge(
            statusBarStyle = SystemBarStyle.auto(Color.TRANSPARENT, Color.TRANSPARENT),
            navigationBarStyle = SystemBarStyle.auto(Color.TRANSPARENT, Color.TRANSPARENT),
        )
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) window.isNavigationBarContrastEnforced = false
        prefs = getSharedPreferences("aviary_shell", MODE_PRIVATE)
        isDark = (resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES
        root = FrameLayout(this).apply { setBackgroundColor(surfaceColor(isDark)) }
        web = WebView(this)
        root.addView(web, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        setContentView(root)
        ViewCompat.setOnApplyWindowInsetsListener(root) { _, insets ->
            val bars = insets.getInsets(
                WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout(),
            )
            val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
            root.setPadding(bars.left, bars.top, bars.right, maxOf(bars.bottom, ime.bottom))
            WindowInsetsCompat.CONSUMED
        }
        setupWeb()
        audioBridge = AudioBridge(
            context = applicationContext,
            emit = { json -> emitSpeechEvent(json) },
            ensureMic = { onGranted, onDenied -> runOnUiThread { ensureMicPermission(onGranted, onDenied) } },
        )
        AudioHost.bridge = audioBridge
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (::web.isInitialized && web.canGoBack()) web.goBack() else finish()
            }
        })
        showSplash()
        val stored = prefs.getString("bridge_url", null) ?: BuildConfig.DEFAULT_BRIDGE_URL
        val normalized = normalizeBridgeUrl(stored)
        if (normalized != null) loadBridge(normalized) else showConnectError("Enter the address of your Aviary bridge.")
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun setupWeb() {
        if (BuildConfig.DEBUG) WebView.setWebContentsDebuggingEnabled(true)
        web.setBackgroundColor(surfaceColor(isDark))
        web.alpha = 0f
        web.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            loadsImagesAutomatically = true
            useWideViewPort = true
            loadWithOverviewMode = true
            setSupportZoom(false)
            builtInZoomControls = false
            displayZoomControls = false
            allowFileAccess = false
            allowContentAccess = true
            javaScriptCanOpenWindowsAutomatically = false
            setSupportMultipleWindows(false)
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            cacheMode = WebSettings.LOAD_DEFAULT
        }
        CookieManager.getInstance().apply {
            setAcceptCookie(true)
            setAcceptThirdPartyCookies(web, false)
        }
        web.addJavascriptInterface(Bridge(), "AviaryShell")
        web.addJavascriptInterface(SpeechBridge(), "AviarySpeech")
        web.webViewClient = ShellClient()
        web.webChromeClient = ShellChrome()
        web.setDownloadListener(DownloadListener { url, _, contentDisposition, mimetype, _ ->
            if (!pageTrusted) return@DownloadListener
            val uri = runCatching { Uri.parse(url) }.getOrNull() ?: return@DownloadListener
            if (uri.scheme?.lowercase() == "blob" || uri.scheme?.lowercase() == "data") return@DownloadListener
            val name = URLUtil.guessFileName(url, contentDisposition, mimetype)
            enqueueDownload(uri, sanitizeName(name))
        })
    }

    // ---- navigation and loading -----------------------------------------------------------------

    private inner class ShellClient : WebViewClient() {
        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
            if (!request.isForMainFrame) return false
            val uri = request.url
            val scheme = uri.scheme?.lowercase() ?: return false
            if (scheme == "about" || scheme == "javascript" || scheme == "blob" || scheme == "data") return false
            if (scheme != "http" && scheme != "https") {
                if (scheme == "mailto" || scheme == "tel" || scheme == "sms") openExternalUrl(uri)
                return true
            }
            if (isSameOrigin(uri)) {
                allowAuthExternal = false
                if (uri.path?.startsWith("/api/auth/login") == true) allowAuthExternal = true
                return false
            }
            if (allowAuthExternal) return false
            openExternalUrl(uri)
            return true
        }

        override fun onPageStarted(view: WebView, url: String?, favicon: android.graphics.Bitmap?) {
            super.onPageStarted(view, url, favicon)
            val uri = url?.let { runCatching { Uri.parse(it) }.getOrNull() }
            pageTrusted = uri != null && isSameOrigin(uri)
            if (uri != null && isSameOrigin(uri) && uri.path?.startsWith("/api/auth/login") != true) {
                allowAuthExternal = false
            }
        }

        override fun onPageCommitVisible(view: WebView, url: String?) {
            super.onPageCommitVisible(view, url)
            revealWeb()
        }

        override fun onPageFinished(view: WebView, url: String?) {
            super.onPageFinished(view, url)
            if (!documentScriptSupported) {
                view.evaluateJavascript(SHELL_SCRIPT, null)
                view.evaluateJavascript(VOICE_SHIM_SCRIPT, null)
            }
            pageTrusted = url != null && isSameOrigin(Uri.parse(url))
            revealWeb()
        }

        override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
            super.onReceivedError(view, request, error)
            if (request.isForMainFrame) {
                val raw = error.description?.toString()?.trim().orEmpty()
                val message = if (raw.isEmpty() || raw.startsWith("net::") || raw.startsWith("ERR_")) {
                    "The bridge could not be reached."
                } else raw
                showConnectError(message)
            }
        }

        override fun onReceivedSslError(view: WebView, handler: SslErrorHandler, error: android.net.http.SslError) {
            handler.cancel()
            val url = error.url
            if (url == null || isSameOrigin(Uri.parse(url))) {
                showConnectError("The bridge's certificate could not be verified.")
            }
        }

        override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
            if (detail.didCrash()) {
                recreate()
                return true
            }
            return super.onRenderProcessGone(view, detail)
        }
    }

    private inner class ShellChrome : WebChromeClient() {
        override fun onShowFileChooser(
            webView: WebView,
            filePathCallback: ValueCallback<Array<Uri>>,
            fileChooserParams: FileChooserParams,
        ): Boolean {
            this@MainActivity.fileCallback?.onReceiveValue(null)
            this@MainActivity.fileCallback = filePathCallback
            val multiple = fileChooserParams.mode == FileChooserParams.MODE_OPEN_MULTIPLE
            val mimes = acceptedMimes(fileChooserParams.acceptTypes)
            return try {
                if (multiple) openMultiple.launch(mimes) else openSingle.launch(mimes)
                true
            } catch (error: Throwable) {
                this@MainActivity.fileCallback = null
                filePathCallback.onReceiveValue(null)
                false
            }
        }

        override fun onPermissionRequest(request: PermissionRequest) {
            val origin = request.origin?.let { runCatching { Uri.parse(it.toString()) }.getOrNull() }
            if (origin == null || !isSameOrigin(origin)) {
                request.deny()
                return
            }
            val audio = PermissionRequest.RESOURCE_AUDIO_CAPTURE
            if (!request.resources.contains(audio)) {
                request.deny()
                return
            }
            if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
                request.grant(arrayOf(audio))
            } else {
                pendingMic?.deny()
                pendingMic = request
                if (!micPromptInFlight) {
                    micPromptInFlight = true
                    try {
                        micPermission.launch(Manifest.permission.RECORD_AUDIO)
                    } catch (_: Throwable) {
                        micPromptInFlight = false
                        pendingMic = null
                        request.deny()
                    }
                }
            }
        }

        override fun onConsoleMessage(consoleMessage: android.webkit.ConsoleMessage): Boolean {
            if (BuildConfig.DEBUG) Log.d("AviaryWeb", consoleMessage.message())
            return super.onConsoleMessage(consoleMessage)
        }
    }

    private fun acceptedMimes(raw: Array<String>?): Array<String> {
        val list = raw.orEmpty().mapNotNull { value ->
            val type = value.trim()
            if (type.isEmpty() || type.startsWith(".")) null else if (type.contains("/")) type else null
        }.distinct()
        return if (list.isEmpty()) arrayOf("*/*") else list.toTypedArray()
    }

    private fun deliverFiles(uris: Array<Uri>?) {
        val callback = fileCallback
        fileCallback = null
        if (uris != null) {
            for (uri in uris) {
                try {
                    contentResolver.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION)
                } catch (_: Throwable) {
                    /* some providers do not offer persistable grants; the current read grant is enough */
                }
            }
        }
        callback?.onReceiveValue(uris)
    }

    // ---- address, theme and splash --------------------------------------------------------------

    private fun normalizeBridgeUrl(raw: String): String? {
        var text = raw.trim()
        if (text.isEmpty()) return null
        if (!Regex("^[a-zA-Z][a-zA-Z0-9+.-]*://").containsMatchIn(text)) text = "https://$text"
        val uri = runCatching { Uri.parse(text) }.getOrNull() ?: return null
        val scheme = uri.scheme?.lowercase() ?: return null
        val host = uri.host?.lowercase() ?: return null
        if (host.isBlank()) return null
        if (scheme != "https" && scheme != "http") return null
        if (scheme == "http" && host !in setOf("localhost", "127.0.0.1", "10.0.2.2")) return null
        val port = if (uri.port != -1) ":${uri.port}" else ""
        return "$scheme://$host$port"
    }

    private fun originOf(uri: Uri): String {
        val scheme = uri.scheme?.lowercase() ?: "https"
        val host = uri.host?.lowercase() ?: ""
        val defaultPort = if (scheme == "https") 443 else 80
        val port = if (uri.port != -1 && uri.port != defaultPort) ":${uri.port}" else ""
        return "$scheme://$host$port"
    }

    private fun isSameOrigin(uri: Uri): Boolean {
        if (bridgeOrigin.isEmpty()) return false
        val scheme = uri.scheme?.lowercase() ?: return false
        if (scheme != "http" && scheme != "https") return false
        return originOf(uri) == bridgeOrigin
    }

    private fun loadBridge(url: String) {
        val uri = Uri.parse(url)
        bridgeUri = uri
        bridgeOrigin = originOf(uri)
        allowAuthExternal = false
        pageTrusted = false
        installDocumentScript()
        hideError()
        web.alpha = 0f
        showSplash()
        web.loadUrl(url.trimEnd('/') + "/")
    }

    private fun installDocumentScript() {
        scriptHandler?.let { handler -> runCatching { handler.remove() } }
        scriptHandler = null
        documentScriptSupported = WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)
        if (!documentScriptSupported) return
        val origin = bridgeUri?.let { originOf(it) } ?: return
        scriptHandler = runCatching {
            WebViewCompat.addDocumentStartJavaScript(web, SHELL_SCRIPT + "\n" + VOICE_SHIM_SCRIPT, setOf(origin))
        }.getOrNull()
    }

    private fun showSplash() {
        if (splash != null) return
        val dark = isDark
        val overlay = FrameLayout(this).apply {
            setBackgroundColor(surfaceColor(dark))
            layoutParams = FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
        }
        val mark = TextView(this).apply {
            text = "aviary"
            textSize = 26f
            setTextColor(Color.parseColor(if (dark) "#F5F5F5" else "#171717"))
            typeface = Typeface.DEFAULT_BOLD
            gravity = Gravity.CENTER
        }
        overlay.addView(mark, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        root.addView(overlay)
        splash = overlay
    }

    private fun revealWeb() {
        splash?.let { view ->
            splash = null
            view.animate().alpha(0f).setDuration(140).withEndAction { root.removeView(view) }.start()
        }
        if (web.alpha < 1f) {
            web.animate().cancel()
            web.animate().alpha(1f).setDuration(140).start()
        }
    }

    private fun hideError() {
        errorView?.let { root.removeView(it) }
        errorView = null
    }

    private fun showConnectError(message: String) {
        runOnUiThread {
            if (isFinishing || isDestroyed) return@runOnUiThread
            errorView?.let { root.removeView(it) }
            errorView = null
            splash?.let { root.removeView(it) }
            splash = null
            web.alpha = 0f
            val dark = isDark
            val bg = surfaceColor(dark)
            val fg = Color.parseColor(if (dark) "#F5F5F5" else "#171717")
            val muted = Color.parseColor(if (dark) "#B1B1B1" else "#5A5A5A")
            val danger = Color.parseColor(if (dark) "#FF9494" else "#A51D16")
            val accent = Color.parseColor(if (dark) "#8FE3B8" else "#0F7A52")
            val accentInk = Color.parseColor(if (dark) "#0B2B1D" else "#FFFFFF")
            val column = LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                gravity = Gravity.CENTER
                setPadding(dp(28), dp(28), dp(28), dp(28))
                setBackgroundColor(bg)
                layoutParams = FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
            }
            val title = TextView(this).apply {
                text = "Connect to your bridge"
                textSize = 22f
                setTextColor(fg)
                typeface = Typeface.DEFAULT_BOLD
            }
            val detail = TextView(this).apply {
                text = "$message\nEnter the address of your Aviary deployment and try again."
                textSize = 14f
                setTextColor(muted)
                setLineSpacing(dp(2).toFloat(), 1f)
                setPadding(0, dp(10), 0, dp(20))
            }
            val label = TextView(this).apply {
                text = "BRIDGE ADDRESS"
                textSize = 11f
                setTextColor(muted)
                letterSpacing = 0.08f
                setPadding(0, 0, 0, dp(6))
            }
            val input = EditText(this).apply {
                setText(bridgeUri?.toString() ?: BuildConfig.DEFAULT_BRIDGE_URL)
                setSelection(text.length)
                hint = "https://aviary.example.com"
                inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
                isSingleLine = true
                setTextColor(fg)
                setHintTextColor(muted)
                backgroundTintList = ColorStateList.valueOf(accent)
                setPadding(0, dp(4), 0, dp(4))
            }
            val button = Button(this).apply {
                text = "Continue"
                isAllCaps = false
                setTextColor(accentInk)
                backgroundTintList = ColorStateList.valueOf(accent)
                setOnClickListener {
                    val normalized = normalizeBridgeUrl(input.text.toString())
                    if (normalized == null) {
                        detail.text = "Enter a valid HTTPS bridge address. Plain HTTP is allowed only for localhost, 127.0.0.1 or 10.0.2.2."
                        detail.setTextColor(danger)
                    } else {
                        prefs.edit().putString("bridge_url", normalized).apply()
                        hideError()
                        loadBridge(normalized)
                    }
                }
            }
            column.addView(title)
            column.addView(detail)
            column.addView(label)
            column.addView(input, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
            column.addView(button, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = dp(18) })
            root.addView(column)
            errorView = column
        }
    }

    private fun applyTheme(background: String, dark: Boolean) {
        val color = parseThemeColor(background) ?: return
        isDark = dark
        root.setBackgroundColor(color)
        web.setBackgroundColor(color)
        val controller = WindowCompat.getInsetsController(window, web)
        controller.isAppearanceLightStatusBars = !dark
        controller.isAppearanceLightNavigationBars = !dark
    }

    private fun parseThemeColor(raw: String): Int? {
        val text = raw.trim()
        if (text.startsWith("#")) {
            val hex = when (text.length) {
                4 -> "#" + text.drop(1).map { "$it$it" }.joinToString("")
                7 -> text
                else -> return null
            }
            return runCatching { Color.parseColor(hex) }.getOrNull()
        }
        val match = Regex("^rgba?\\(\\s*(\\d+)\\s*,\\s*(\\d+)\\s*,\\s*(\\d+)").find(text) ?: return null
        val r = match.groupValues[1].toIntOrNull()?.coerceIn(0, 255) ?: return null
        val g = match.groupValues[2].toIntOrNull()?.coerceIn(0, 255) ?: return null
        val b = match.groupValues[3].toIntOrNull()?.coerceIn(0, 255) ?: return null
        return Color.rgb(r, g, b)
    }

    private fun surfaceColor(dark: Boolean): Int = Color.parseColor(if (dark) "#161616" else "#F8F8F8")

    private fun dp(value: Int): Int = (value * resources.displayMetrics.density).toInt()

    // ---- native links, downloads, share ---------------------------------------------------------

    private fun openExternalUrl(uri: Uri) {
        try {
            val intent = Intent(Intent.ACTION_VIEW, uri)
            if (uri.scheme?.lowercase() == "http" || uri.scheme?.lowercase() == "https") intent.addCategory(Intent.CATEGORY_BROWSABLE)
            startActivity(intent)
        } catch (_: ActivityNotFoundException) {
            Toast.makeText(this, "No app can open this link", Toast.LENGTH_SHORT).show()
        } catch (_: SecurityException) {
            Toast.makeText(this, "No app can open this link", Toast.LENGTH_SHORT).show()
        }
    }

    private fun enqueueDownload(uri: Uri, name: String) {
        val scheme = uri.scheme?.lowercase()
        if (scheme != "http" && scheme != "https") return
        try {
            val request = DownloadManager.Request(uri)
            request.setTitle(name)
            request.setDescription("Aviary download")
            request.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
            request.addRequestHeader("User-Agent", web.settings.userAgentString)
            val cookies = CookieManager.getInstance().getCookie(uri.toString())
            if (!cookies.isNullOrBlank()) request.addRequestHeader("Cookie", cookies)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                request.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, name)
            } else {
                request.setDestinationInExternalFilesDir(this, Environment.DIRECTORY_DOWNLOADS, name)
            }
            val manager = getSystemService(Context.DOWNLOAD_SERVICE) as DownloadManager
            manager.enqueue(request)
            Toast.makeText(this, "Downloading $name", Toast.LENGTH_SHORT).show()
        } catch (_: Throwable) {
            Toast.makeText(this, "Could not download $name", Toast.LENGTH_SHORT).show()
        }
    }

    private fun sanitizeName(raw: String): String {
        val base = raw.substringAfterLast('/').substringAfterLast('\\')
        val cleaned = base.map { ch ->
            if (ch.code < 32 || ch in "<>:\"|?*") '_' else ch
        }.joinToString("").trim()
        return cleaned.ifEmpty { "download" }.take(120)
    }

    private fun createFileSession(name: String, mime: String, mode: String): String {
        val safeName = sanitizeName(name)
        val safeMime = mime.takeIf { it.isNotBlank() } ?: "application/octet-stream"
        val id = "f${sessionSeq.incrementAndGet()}-${UUID.randomUUID().toString().take(8)}"
        val session = when (mode) {
            "download" -> createDownloadSession(id, safeName, safeMime)
            else -> createCacheSession(id, safeName, safeMime, mode)
        } ?: return ""
        sessions[id] = session
        return id
    }

    private fun createDownloadSession(id: String, name: String, mime: String): FileSession? {
        return try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                val values = ContentValues().apply {
                    put(MediaStore.Downloads.DISPLAY_NAME, name)
                    put(MediaStore.Downloads.MIME_TYPE, mime)
                    put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS)
                    put(MediaStore.Downloads.IS_PENDING, 1)
                }
                val uri = contentResolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values) ?: return null
                val out = contentResolver.openOutputStream(uri) ?: run {
                    contentResolver.delete(uri, null, null)
                    return null
                }
                FileSession(id, name, mime, "download", out, null, uri)
            } else {
                val dir = getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS) ?: File(filesDir, "downloads")
                if (!dir.exists()) dir.mkdirs()
                val file = uniqueFile(dir, name)
                FileSession(id, file.name, mime, "download", FileOutputStream(file), file, null)
            }
        } catch (_: Throwable) {
            null
        }
    }

    private fun createCacheSession(id: String, name: String, mime: String, mode: String): FileSession? {
        return try {
            val dir = File(cacheDir, "shared")
            if (!dir.exists()) dir.mkdirs()
            val file = uniqueFile(dir, name)
            FileSession(id, file.name, mime, mode, FileOutputStream(file), file, null)
        } catch (_: Throwable) {
            null
        }
    }

    private fun uniqueFile(dir: File, name: String): File {
        var candidate = File(dir, name)
        if (!candidate.exists()) return candidate
        val dot = name.lastIndexOf('.')
        val stem = if (dot > 0) name.substring(0, dot) else name
        val ext = if (dot > 0) name.substring(dot) else ""
        var index = 1
        while (candidate.exists()) {
            candidate = File(dir, "$stem-$index$ext")
            index += 1
        }
        return candidate
    }

    private fun finishSession(id: String): Boolean {
        val session = sessions.remove(id) ?: return false
        synchronized(session.lock) {
            try {
                session.out.flush()
                session.out.close()
            } catch (_: Throwable) {
                cleanupSession(session, delete = true)
                return false
            }
        }
        return when (session.mode) {
            "download" -> {
                if (session.uri != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    val values = ContentValues().apply { put(MediaStore.Downloads.IS_PENDING, 0) }
                    try {
                        contentResolver.update(session.uri, values, null, null)
                    } catch (_: Throwable) {
                        return false
                    }
                }
                runOnUiThread { Toast.makeText(this, "Saved to Downloads: ${session.name}", Toast.LENGTH_SHORT).show() }
                true
            }
            "open" -> openSessionFile(session)
            "share" -> shareSessionFile(session)
            else -> false
        }
    }

    private fun abortSession(id: String) {
        val session = sessions.remove(id) ?: return
        synchronized(session.lock) {
            runCatching { session.out.close() }
        }
        cleanupSession(session, delete = true)
    }

    private fun cleanupSession(session: FileSession, delete: Boolean) {
        if (delete) {
            if (session.uri != null) runCatching { contentResolver.delete(session.uri, null, null) }
            session.file?.let { runCatching { it.delete() } }
        }
    }

    private fun openSessionFile(session: FileSession): Boolean {
        val file = session.file ?: return false
        val uri = try {
            FileProvider.getUriForFile(this, "$packageName.files", file)
        } catch (_: Throwable) {
            return false
        }
        val intent = Intent(Intent.ACTION_VIEW).apply {
            setDataAndType(uri, session.mime)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            clipData = ClipData.newRawUri(session.name, uri)
        }
        runOnUiThread {
            try {
                startActivity(intent)
            } catch (_: Throwable) {
                Toast.makeText(this, "No app can open ${session.name}", Toast.LENGTH_SHORT).show()
            }
        }
        return true
    }

    private fun shareSessionFile(session: FileSession): Boolean {
        val file = session.file ?: return false
        val uri = try {
            FileProvider.getUriForFile(this, "$packageName.files", file)
        } catch (_: Throwable) {
            return false
        }
        val intent = Intent(Intent.ACTION_SEND).apply {
            type = session.mime
            putExtra(Intent.EXTRA_STREAM, uri)
            putExtra(Intent.EXTRA_TITLE, session.name)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            clipData = ClipData.newRawUri(session.name, uri)
        }
        runOnUiThread {
            try {
                startActivity(Intent.createChooser(intent, "Share ${session.name}"))
            } catch (_: Throwable) {
                Toast.makeText(this, "Could not share ${session.name}", Toast.LENGTH_SHORT).show()
            }
        }
        return true
    }

    private fun sharePlainText(title: String, text: String): Boolean {
        val intent = Intent(Intent.ACTION_SEND).apply {
            type = "text/plain"
            putExtra(Intent.EXTRA_TEXT, text)
            if (title.isNotBlank()) putExtra(Intent.EXTRA_SUBJECT, title)
        }
        runOnUiThread {
            try {
                startActivity(Intent.createChooser(intent, title.ifBlank { "Share" }))
            } catch (_: Throwable) {
                Toast.makeText(this, "Could not share", Toast.LENGTH_SHORT).show()
            }
        }
        return true
    }

    // ---- the JavaScript bridge ------------------------------------------------------------------

    private fun emitSpeechEvent(json: String) {
        runOnUiThread {
            if (!::web.isInitialized || !pageTrusted) return@runOnUiThread
            val quoted = JSONObject.quote(json)
            web.evaluateJavascript("window.__aviarySpeechEvent && window.__aviarySpeechEvent($quoted)", null)
        }
    }

    private inner class SpeechBridge {
        private fun ok(): String = "{\"ok\":true}"

        private fun fail(error: String): String = JSONObject().put("ok", false).put("error", error).toString()

        @JavascriptInterface
        fun callStart(lang: String?): String {
            if (!pageTrusted) return fail("untrusted page")
            val bridge = audioBridge ?: return fail("audio is unavailable")
            bridge.startCall(lang.orEmpty())
            return ok()
        }

        @JavascriptInterface
        fun callStop(): String {
            if (!pageTrusted) return fail("untrusted page")
            audioBridge?.stopCall()
            return ok()
        }

        @JavascriptInterface
        fun callListen(): String {
            if (!pageTrusted) return fail("untrusted page")
            audioBridge?.callListen()
            return ok()
        }

        @JavascriptInterface
        fun stopAudio(): String {
            if (!pageTrusted) return fail("untrusted page")
            audioBridge?.stopPlayback("stopped")
            return ok()
        }

        @JavascriptInterface
        fun playStreamStart(id: String?, sampleRate: Int, channels: Int, lang: String?): String {
            if (!pageTrusted) return fail("untrusted page")
            val bridge = audioBridge ?: return fail("audio is unavailable")
            return bridge.playStreamStart(id.orEmpty(), sampleRate, channels)
        }

        @JavascriptInterface
        fun playStreamChunk(id: String?, base64: String?): String {
            if (!pageTrusted) return fail("untrusted page")
            val bridge = audioBridge ?: return fail("audio is unavailable")
            return bridge.playStreamChunk(id.orEmpty(), base64.orEmpty())
        }

        @JavascriptInterface
        fun playStreamEnd(id: String?): String {
            if (!pageTrusted) return fail("untrusted page")
            val bridge = audioBridge ?: return fail("audio is unavailable")
            return bridge.playStreamEnd(id.orEmpty())
        }

        @JavascriptInterface
        fun captureStart(mode: String?, lang: String?): String {
            if (!pageTrusted) return fail("untrusted page")
            val bridge = audioBridge ?: return fail("audio is unavailable")
            bridge.captureStart(mode ?: "voice", lang.orEmpty())
            return ok()
        }

        @JavascriptInterface
        fun captureStop(): String {
            if (!pageTrusted) return fail("untrusted page")
            audioBridge?.captureStop()
            return ok()
        }

        @JavascriptInterface
        fun captureCancel(): String {
            if (!pageTrusted) return fail("untrusted page")
            audioBridge?.captureCancel()
            return ok()
        }
    }

    private inner class Bridge {
        @JavascriptInterface
        fun setTheme(background: String, dark: Boolean) {
            if (!pageTrusted) return
            runOnUiThread { applyTheme(background, dark) }
        }

        @JavascriptInterface
        fun toast(message: String) {
            runOnUiThread { Toast.makeText(this@MainActivity, message.take(200), Toast.LENGTH_SHORT).show() }
        }

        @JavascriptInterface
        fun openExternal(url: String) {
            if (!pageTrusted) return
            val uri = runCatching { Uri.parse(url) }.getOrNull() ?: return
            val scheme = uri.scheme?.lowercase()
            if (scheme != "http" && scheme != "https" && scheme != "mailto" && scheme != "tel" && scheme != "sms") return
            runOnUiThread { openExternalUrl(uri) }
        }

        @JavascriptInterface
        fun downloadUrl(url: String, filename: String) {
            if (!pageTrusted) return
            val uri = runCatching { Uri.parse(url) }.getOrNull() ?: return
            val scheme = uri.scheme?.lowercase()
            if (scheme != "http" && scheme != "https") return
            val name = sanitizeName(filename)
            runOnUiThread { enqueueDownload(uri, name) }
        }

        @JavascriptInterface
        fun beginFile(name: String, mime: String, mode: String): String {
            if (!pageTrusted) return ""
            if (mode != "download" && mode != "open" && mode != "share") return ""
            return createFileSession(name, mime, mode)
        }

        @JavascriptInterface
        fun writeFile(id: String, base64: String): Boolean {
            if (!pageTrusted) return false
            val session = sessions[id] ?: return false
            val bytes = try {
                Base64.decode(base64, Base64.DEFAULT)
            } catch (_: Throwable) {
                return false
            }
            synchronized(session.lock) {
                return try {
                    session.out.write(bytes)
                    true
                } catch (_: Throwable) {
                    false
                }
            }
        }

        @JavascriptInterface
        fun finishFile(id: String): Boolean {
            if (!pageTrusted) {
                abortSession(id)
                return false
            }
            return finishSession(id)
        }

        @JavascriptInterface
        fun abortFile(id: String) {
            abortSession(id)
        }

        @JavascriptInterface
        fun shareText(title: String, text: String): Boolean {
            if (!pageTrusted) return false
            return sharePlainText(title, text)
        }
    }

    private data class FileSession(
        val id: String,
        val name: String,
        val mime: String,
        val mode: String,
        val out: OutputStream,
        val file: File?,
        val uri: Uri?,
        val lock: Any = Any(),
    )

    override fun onPause() {
        super.onPause()
        CookieManager.getInstance().flush()
    }

    override fun onDestroy() {
        sessions.keys.toList().forEach { abortSession(it) }
        audioBridge?.shutdown()
        audioBridge = null
        AudioHost.bridge = null
        if (::web.isInitialized) {
            web.removeJavascriptInterface("AviaryShell")
            web.removeJavascriptInterface("AviarySpeech")
            web.destroy()
        }
        super.onDestroy()
    }
}
