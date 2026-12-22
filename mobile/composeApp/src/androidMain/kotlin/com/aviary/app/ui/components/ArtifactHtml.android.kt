package com.aviary.app.ui.components

import android.annotation.SuppressLint
import android.os.Handler
import android.os.Looper
import android.view.ViewGroup
import android.webkit.JavascriptInterface
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.viewinterop.AndroidView
import com.aviary.app.ui.theme.aviaryColors

private fun hex(color: androidx.compose.ui.graphics.Color): String {
    val argb = color.toArgb()
    return "#%06X".format(argb and 0xFFFFFF)
}

/** A minimal wrapper: theme tokens plus the narrow input bridge, then the artifact's own markup. */
private fun artifactDocument(html: String, dark: Boolean, accentHue: Int?): String {
    val c = aviaryColors(dark, accentHue)
    val theme = if (dark) "dark" else "light"
    return """
        <!doctype html><html><head><meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1">
        <style>
          :root { color-scheme: $theme;
            --surface-0: ${hex(c.surface0)}; --surface-1: ${hex(c.surface1)}; --surface-2: ${hex(c.surface2)};
            --text: ${hex(c.text)}; --text-muted: ${hex(c.textMuted)}; --text-faint: ${hex(c.textFaint)};
            --accent: ${hex(c.accent)}; --accent-ink: ${hex(c.accentInk)};
            --border: ${hex(c.borderStrong)}; --warn: ${hex(c.warn)}; --danger: ${hex(c.danger)};
          }
          html, body { margin: 0; padding: 0; background: var(--surface-0); color: var(--text);
            font-family: Inter, -apple-system, BlinkMacSystemFont, system-ui, sans-serif; }
        </style></head><body>
        <script>
          window.aviaryInput = {
            postMessage: function (data) {
              try {
                if (window.aviaryInputBridge) window.aviaryInputBridge.postMessage(typeof data === 'string' ? data : JSON.stringify(data));
              } catch (e) {}
            }
          };
          window.addEventListener('message', function (event) {
            if (!event.data || event.data.type !== 'aviary-input') return;
            window.aviaryInput.postMessage(event.data.data);
          });
        </script>
        $html
        </body></html>
    """.trimIndent()
}

@SuppressLint("SetJavaScriptEnabled", "JavascriptInterface")
@Composable
actual fun HtmlArtifactView(
    html: String,
    dark: Boolean,
    accentHue: Int?,
    onInput: (String) -> Unit,
    modifier: Modifier,
) {
    val main = remember { Handler(Looper.getMainLooper()) }
    val bridge = remember {
        object {
            @JavascriptInterface
            fun postMessage(data: String) {
                main.post { onInput(data) }
            }
        }
    }
    AndroidView(
        modifier = modifier,
        factory = { context ->
            WebView(context).apply {
                layoutParams = ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
                setBackgroundColor(android.graphics.Color.TRANSPARENT)
                settings.javaScriptEnabled = true
                settings.domStorageEnabled = false
                settings.databaseEnabled = false
                settings.allowFileAccess = false
                settings.allowContentAccess = false
                settings.javaScriptCanOpenWindowsAutomatically = false
                settings.setSupportMultipleWindows(false)
                settings.mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
                settings.blockNetworkLoads = true
                settings.builtInZoomControls = false
                settings.displayZoomControls = false
                webViewClient = object : WebViewClient() {
                    override fun shouldOverrideUrlLoading(view: WebView?, url: String?): Boolean = true
                    override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean = true
                }
                webChromeClient = WebChromeClient()
                addJavascriptInterface(bridge, "aviaryInputBridge")
            }
        },
        update = { view ->
            val doc = artifactDocument(html, dark, accentHue)
            if (view.tag != doc) {
                view.tag = doc
                view.loadDataWithBaseURL(null, doc, "text/html", "utf-8", null)
            }
        },
    )
}
