package com.aviary.app

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat

/** Holds the process-lifetime audio bridge so the notification can stop an active call/recording. */
object AudioHost {
    @Volatile
    var bridge: AudioBridge? = null
}

/**
 * Keeps the process foreground while the microphone or a streaming reply is active: backgrounded
 * calls and recordings keep their audio route and the notification carries an explicit hang-up.
 */
class AviaryAudioService : Service() {
    override fun onCreate() {
        super.onCreate()
        createChannel()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_STOP -> {
                AudioHost.bridge?.stopAllFromNotification()
                stopForeground(STOP_FOREGROUND_REMOVE)
                stopSelf()
            }
            else -> {
                val label = intent?.getStringExtra(EXTRA_LABEL)?.takeIf { it.isNotBlank() } ?: "Audio active"
                startForeground(NOTIFICATION_ID, notification(label))
            }
        }
        return START_NOT_STICKY
    }

    override fun onBind(intent: Intent?): IBinder? = null

    private fun createChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val manager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (manager.getNotificationChannel(CHANNEL_ID) != null) return
        val channel = NotificationChannel(CHANNEL_ID, "Voice and audio", NotificationManager.IMPORTANCE_LOW).apply {
            description = "Active voice calls and microphone capture"
            setShowBadge(false)
        }
        manager.createNotificationChannel(channel)
    }

    private fun notification(label: String): Notification {
        val open = packageManager.getLaunchIntentForPackage(packageName)?.let { intent ->
            PendingIntent.getActivity(this, 1, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        }
        val stop = PendingIntent.getService(
            this,
            2,
            Intent(this, AviaryAudioService::class.java).setAction(ACTION_STOP),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_notification_icon)
            .setContentTitle("Aviary")
            .setContentText(label)
            .setContentIntent(open)
            .setOngoing(true)
            .setSilent(true)
            .addAction(0, "End", stop)
            .build()
    }

    companion object {
        private const val CHANNEL_ID = "aviary_audio"
        private const val NOTIFICATION_ID = 4102
        const val ACTION_START = "com.aviary.app.action.AUDIO_START"
        const val ACTION_STOP = "com.aviary.app.action.AUDIO_STOP"
        const val EXTRA_LABEL = "label"

        fun start(context: Context, label: String) {
            try {
                val intent = Intent(context, AviaryAudioService::class.java)
                    .setAction(ACTION_START)
                    .putExtra(EXTRA_LABEL, label)
                ContextCompat.startForegroundService(context, intent)
            } catch (_: Throwable) {
                /* audio still works in the foreground when the service cannot start */
            }
        }

        fun stop(context: Context) {
            try {
                context.stopService(Intent(context, AviaryAudioService::class.java))
            } catch (_: Throwable) {
                /* already stopped */
            }
        }
    }
}
