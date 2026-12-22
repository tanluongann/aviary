package com.aviary.app

import androidx.compose.ui.window.ComposeUIViewController
import com.aviary.app.data.IosPlatformServices
import com.aviary.app.ui.AviaryApp

fun MainViewController() = ComposeUIViewController { AviaryApp(IosPlatformServices()) }
