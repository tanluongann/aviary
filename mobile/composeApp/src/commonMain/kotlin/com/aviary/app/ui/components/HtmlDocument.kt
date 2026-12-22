package com.aviary.app.ui.components

import androidx.compose.ui.graphics.Color
import com.aviary.app.ui.theme.aviaryColors
import kotlin.math.roundToInt

private fun hexDigit(value: Int): Char = "0123456789ABCDEF"[value.coerceIn(0, 15)]

private fun channel(value: Float): String {
    val n = (value.coerceIn(0f, 1f) * 255f).roundToInt()
    return "${hexDigit(n shr 4)}${hexDigit(n and 0x0f)}"
}

private fun hex(color: Color): String = "#${channel(color.red)}${channel(color.green)}${channel(color.blue)}"

/**
 * Wrap an artifact's markup with Aviary's theme tokens, a locked-down CSP and the narrow input bridge.
 * External network loads are blocked; inline scripts/styles and data/blob media stay available.
 */
fun artifactHtmlDocument(html: String, dark: Boolean, accentHue: Int?): String {
    val c = aviaryColors(dark, accentHue)
    val scheme = if (dark) "dark" else "light"
    return """
        <!doctype html><html><head><meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1">
        <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:">
        <style>
          :root { color-scheme: $scheme;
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
                var text = typeof data === 'string' ? data : JSON.stringify(data);
                if (window.aviaryInputBridge) window.aviaryInputBridge.postMessage(text);
                else if (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.aviaryInputBridge) {
                  window.webkit.messageHandlers.aviaryInputBridge.postMessage(text);
                }
              } catch (e) {}
            }
          };
          window.addEventListener('message', function (event) {
            if (!event.data || event.data.type !== 'aviary-input') return;
            window.aviaryInput.postMessage(event.data.data);
          });
          document.addEventListener('click', function (event) {
            var node = event.target;
            while (node && node !== document) {
              if (node.tagName === 'A') { event.preventDefault(); break; }
              node = node.parentNode;
            }
          }, true);
        </script>
        $html
        </body></html>
    """.trimIndent()
}
