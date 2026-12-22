package com.aviary.app

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import com.aviary.app.data.AndroidPlatformServices
import com.aviary.app.ui.AviaryApp

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val services = AndroidPlatformServices(this)
        setContent { AviaryApp(services) }
    }
}
