package com.acousticdsp.app.service

import android.app.PendingIntent
import android.content.Intent
import android.os.Build
import android.service.quicksettings.Tile
import android.service.quicksettings.TileService
import androidx.annotation.RequiresApi
import com.acousticdsp.app.MainActivity
import com.acousticdsp.app.audio.DspStateStore

@RequiresApi(Build.VERSION_CODES.N)
class DspQuickSettingsTileService : TileService() {

    override fun onStartListening() {
        super.onStartListening()
        refreshTileState()
    }

    override fun onClick() {
        super.onClick()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && AudioCaptureDspService.isRunning) {
            DspStateStore.toggleMasterDspBypass()
            refreshTileState()
            return
        }

        val intent = Intent(this, MainActivity::class.java).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
            putExtra(MainActivity.EXTRA_REQUEST_START_CAPTURE, true)
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            val pending = PendingIntent.getActivity(
                this,
                100,
                intent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
            startActivityAndCollapse(pending)
        } else {
            @Suppress("DEPRECATION")
            startActivityAndCollapse(intent)
        }
    }

    private fun refreshTileState() {
        val tile = qsTile ?: return
        val capturing = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && AudioCaptureDspService.isRunning
        val dspOn = DspStateStore.currentSnapshot.dspEnabled

        tile.state = when {
            capturing && dspOn -> Tile.STATE_ACTIVE
            else -> Tile.STATE_INACTIVE
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            tile.subtitle = when {
                capturing && dspOn -> "DSP ON"
                capturing && !dspOn -> "BYPASS"
                else -> "停止中"
            }
        }
        tile.updateTile()
    }
}
