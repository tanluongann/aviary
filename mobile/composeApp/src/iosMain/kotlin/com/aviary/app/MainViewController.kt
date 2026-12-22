package com.aviary.app

import androidx.compose.ui.window.ComposeUIViewController
import com.aviary.app.data.IosHost
import com.aviary.app.data.IosHostBridge
import com.aviary.app.data.IosPlatformServices
import com.aviary.app.ui.AviaryApp

fun MainViewController(hostBridge: IosHostBridge? = null) = ComposeUIViewController {
    IosHost.bridge = hostBridge
    AviaryApp(IosPlatformServices(hostBridge))
}
