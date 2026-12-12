package com.acousticdsp.app.audio

import android.content.Context
import android.content.SharedPreferences
import java.util.concurrent.CopyOnWriteArraySet
import java.util.concurrent.atomic.AtomicLong

object DspStateStore {
    private const val PREFS_NAME = "acoustic_dsp_native_state"
    private const val KEY_SNAPSHOT_JSON = "snapshot_json"
    private const val KEY_SETTINGS_JSON = "settings_json"

    private var prefs: SharedPreferences? = null

    @Volatile
    var currentSnapshot: DspSnapshot = DspSnapshot()
        private set

    @Volatile
    var currentSettings: HostSettings = HostSettings()
        private set

    val version = AtomicLong(1L)

    private val listeners = CopyOnWriteArraySet<(DspSnapshot, HostSettings) -> Unit>()

    fun init(context: Context) {
        if (prefs != null) return
        val p = context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        prefs = p
        p.getString(KEY_SNAPSHOT_JSON, null)?.let { json ->
            DspJsonParser.parseSnapshot(json)?.let { currentSnapshot = it }
        }
        p.getString(KEY_SETTINGS_JSON, null)?.let { json ->
            DspJsonParser.parseSettings(json)?.let { currentSettings = it }
        }
        version.incrementAndGet()
    }

    fun updateSnapshotFromJson(jsonStr: String) {
        val parsed = DspJsonParser.parseSnapshot(jsonStr) ?: return
        currentSnapshot = parsed
        version.incrementAndGet()
        prefs?.edit()?.putString(KEY_SNAPSHOT_JSON, jsonStr)?.apply()
        notifyListeners()
    }

    fun updateSettingsFromJson(jsonStr: String) {
        val parsed = DspJsonParser.parseSettings(jsonStr) ?: return
        currentSettings = parsed
        version.incrementAndGet()
        prefs?.edit()?.putString(KEY_SETTINGS_JSON, jsonStr)?.apply()
        notifyListeners()
    }

    fun toggleMasterDspBypass(): Boolean {
        val next = !currentSnapshot.dspEnabled
        currentSnapshot = currentSnapshot.copy(dspEnabled = next, eqEnabled = next, fxEnabled = next)
        version.incrementAndGet()
        notifyListeners()
        return next
    }

    fun addListener(listener: (DspSnapshot, HostSettings) -> Unit) {
        listeners.add(listener)
    }

    fun removeListener(listener: (DspSnapshot, HostSettings) -> Unit) {
        listeners.remove(listener)
    }

    private fun notifyListeners() {
        val snap = currentSnapshot
        val set = currentSettings
        for (l in listeners) {
            l(snap, set)
        }
    }
}
