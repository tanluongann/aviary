package com.aviary.app.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.key
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.viewinterop.UIKitView
import com.aviary.app.data.IosHost
import com.aviary.app.ui.theme.LocalAviaryColors
import com.aviary.app.ui.theme.LocalAviaryTypography
import platform.UIKit.UIView

private fun byteHash(bytes: ByteArray): Int {
    var hash = 1
    for (byte in bytes) hash = hash * 31 + byte.toInt()
    return hash
}

@Composable
fun IosHostView(
    kind: String,
    bytes: ByteArray,
    mime: String?,
    html: String,
    onInput: (String) -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = LocalAviaryColors.current
    val typography = LocalAviaryTypography.current
    val bridge = IosHost.bridge
    if (bridge == null) {
        Box(modifier.fillMaxSize().background(colors.surface0), contentAlignment = Alignment.Center) {
            Text("media viewer unavailable", style = typography.secondary, color = colors.textFaint)
        }
        return
    }
    key(kind, byteHash(bytes), html) {
        UIKitView(
            factory = { bridge.createView(kind, bytes, mime, html, onInput) ?: UIView() },
            modifier = modifier,
            update = {},
        )
    }
}
