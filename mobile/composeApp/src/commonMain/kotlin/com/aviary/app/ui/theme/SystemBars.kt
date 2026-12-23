package com.aviary.app.ui.theme

import androidx.compose.runtime.Composable

/** Match the platform status/navigation bar icon contrast to the app's own light or dark scheme. */
@Composable
expect fun PlatformSystemBars(dark: Boolean)
