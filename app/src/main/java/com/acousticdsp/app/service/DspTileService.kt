package com.acousticdsp.app.service

import android.service.quicksettings.Tile
import android.service.quicksettings.TileService
import com.acousticdsp.app.dsp.NativeDspBridge

class DspTileService : TileService() {
    override fun onStartListening() {
        qsTile?.apply {
            label = "AcousticDSP"
            state = if (DspStateStore.dspEnabled) Tile.STATE_ACTIVE else Tile.STATE_INACTIVE
            updateTile()
        }
    }

    override fun onClick() {
        val next = !DspStateStore.dspEnabled
        DspStateStore.dspEnabled = next
        NativeDspBridge.nativeSetDspEnabled(next)
        onStartListening()
    }
}

object DspStateStore {
    @Volatile var dspEnabled: Boolean = true
}
