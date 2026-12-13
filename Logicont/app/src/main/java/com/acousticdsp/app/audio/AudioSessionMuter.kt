package com.acousticdsp.app.audio

import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.ServiceConnection
import android.media.AudioManager
import android.media.AudioPlaybackConfiguration
import android.media.audiofx.AudioEffect
import android.media.audiofx.DynamicsProcessing
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.IBinder
import android.os.Process
import androidx.annotation.RequiresApi
import androidx.core.content.ContextCompat
import com.acousticdsp.app.BuildConfig
import com.acousticdsp.app.shizuku.AppOpsUserService
import com.acousticdsp.app.shizuku.IAppOpsUserService
import com.acousticdsp.app.shizuku.ShizukuPermissionHelper
import rikka.shizuku.Shizuku
import java.util.concurrent.ConcurrentHashMap

/**
 * AudioPlaybackCapture は他アプリの音声を「コピー（分岐）」して取得するため、
 * 元のセッションをミュートしないと原音とDSP処理音が二重再生される。
 * 本クラスは以下の2経路でキャプチャ対象（非禁止フラグ）の他アプリセッションIDを検出し、
 * DynamicsProcessing の入力ゲイン -200 dB で原音側を消音する（RootlessJamesDSP 方式）。
 * 1. 標準ブロードキャスト (ACTION_OPEN_AUDIO_EFFECT_CONTROL_SESSION)
 * 2. Shizuku UserService 経由の dumpsys audio 解析 (YouTube / ゲーム等向け)
 */
@RequiresApi(Build.VERSION_CODES.P)
class AudioSessionMuter(private val context: Context) {

    companion object {
        private const val FLAG_NO_MEDIA_PROJECTION = 0x400
        private const val FLAG_NO_SYSTEM_CAPTURE = 0x1000
        private const val MUTE_GAIN_DB = -200f

        private val REGEX_CONFIG_SPLIT = Regex("AudioPlaybackConfiguration\\s+")
        private val REGEX_UID_PID = Regex("u/pid:(\\d+)/(\\d+)")
        private val REGEX_STATE = Regex("state:(\\S+)")
        private val REGEX_USAGE = Regex("usage=(USAGE_[A-Z0-9_]+)")
        private val REGEX_FLAGS = Regex("flags=0x([0-9a-fA-F]+)")
        private val REGEX_SESSION_ID = Regex("sessionId:(\\d+)")
    }

    private val audioManager =
        context.applicationContext.getSystemService(Context.AUDIO_SERVICE) as AudioManager

    private val workerThread = HandlerThread("AcousticSessionMuter").apply { start() }
    private val workerHandler = Handler(workerThread.looper)

    private val broadcastSessions = ConcurrentHashMap.newKeySet<Int>()
    private val mutedEffects = ConcurrentHashMap<Int, DynamicsProcessing>()

    @Volatile
    private var selfAudioTrackSessionId: Int = 0

    @Volatile
    private var started = false

    @Volatile
    private var userService: IAppOpsUserService? = null
    private var userServiceBound = false

    private val userServiceArgs: Shizuku.UserServiceArgs by lazy {
        Shizuku.UserServiceArgs(
            ComponentName(
                BuildConfig.APPLICATION_ID,
                AppOpsUserService::class.java.name
            )
        )
            .daemon(false)
            .processNameSuffix("appops_service")
            .tag("AppOpsSessionService")
            .version(BuildConfig.VERSION_CODE)
            .debuggable(BuildConfig.DEBUG)
    }

    private val userServiceConnection = object : ServiceConnection {
        override fun onServiceConnected(name: ComponentName?, binder: IBinder?) {
            if (binder != null && binder.pingBinder()) {
                userService = IAppOpsUserService.Stub.asInterface(binder)
                scheduleSync(delayMs = 50L)
            }
        }

        override fun onServiceDisconnected(name: ComponentName?) {
            userService = null
            userServiceBound = false
        }
    }

    private val sessionBroadcastReceiver = object : BroadcastReceiver() {
        override fun onReceive(ctx: Context?, intent: Intent?) {
            if (intent == null) return
            val pkg = intent.getStringExtra(AudioEffect.EXTRA_PACKAGE_NAME)
            if (pkg == context.packageName) return
            val sessionId = intent.getIntExtra(AudioEffect.EXTRA_AUDIO_SESSION, 0)
            if (sessionId <= 0 || sessionId == selfAudioTrackSessionId) return

            when (intent.action) {
                AudioEffect.ACTION_OPEN_AUDIO_EFFECT_CONTROL_SESSION -> {
                    broadcastSessions.add(sessionId)
                    scheduleSync(delayMs = 20L)
                }
                AudioEffect.ACTION_CLOSE_AUDIO_EFFECT_CONTROL_SESSION -> {
                    broadcastSessions.remove(sessionId)
                    workerHandler.post { releaseSessionEffect(sessionId) }
                }
            }
        }
    }

    private val playbackCallback = object : AudioManager.AudioPlaybackCallback() {
        override fun onPlaybackConfigChanged(configs: MutableList<AudioPlaybackConfiguration>?) {
            scheduleSync(delayMs = 80L)
        }
    }

    private val syncRunnable = Runnable {
        if (started) {
            syncMutedSessions()
        }
    }

    fun start(selfSessionId: Int) {
        if (started) return
        started = true
        selfAudioTrackSessionId = selfSessionId

        val filter = IntentFilter().apply {
            addAction(AudioEffect.ACTION_OPEN_AUDIO_EFFECT_CONTROL_SESSION)
            addAction(AudioEffect.ACTION_CLOSE_AUDIO_EFFECT_CONTROL_SESSION)
        }
        ContextCompat.registerReceiver(
            context,
            sessionBroadcastReceiver,
            filter,
            ContextCompat.RECEIVER_EXPORTED
        )
        audioManager.registerAudioPlaybackCallback(playbackCallback, workerHandler)

        if (ShizukuPermissionHelper.isReadyAndGranted()) {
            try {
                userServiceBound = true
                Shizuku.bindUserService(userServiceArgs, userServiceConnection)
            } catch (_: Throwable) {
                userServiceBound = false
            }
        }

        scheduleSync(delayMs = 100L)
    }

    fun updateSelfSessionId(sessionId: Int) {
        selfAudioTrackSessionId = sessionId
        if (sessionId > 0) {
            broadcastSessions.remove(sessionId)
            workerHandler.post { releaseSessionEffect(sessionId) }
        }
    }

    fun stopAndRelease() {
        started = false
        workerHandler.removeCallbacks(syncRunnable)
        try {
            context.unregisterReceiver(sessionBroadcastReceiver)
        } catch (_: Throwable) {
        }
        try {
            audioManager.unregisterAudioPlaybackCallback(playbackCallback)
        } catch (_: Throwable) {
        }

        // 終了時はすべてのセッションのゲインを即座に戻して解放
        releaseAllSynchronously()

        if (userServiceBound) {
            try {
                if (Shizuku.pingBinder()) {
                    Shizuku.unbindUserService(userServiceArgs, userServiceConnection, true)
                }
            } catch (_: Throwable) {
            }
            userServiceBound = false
            userService = null
        }

        workerThread.quitSafely()
    }

    fun getMutedSessionCount(): Int = mutedEffects.size

    private fun scheduleSync(delayMs: Long) {
        workerHandler.removeCallbacks(syncRunnable)
        workerHandler.postDelayed(syncRunnable, delayMs)
    }

    private fun syncMutedSessions() {
        val desiredSessions = HashSet<Int>()
        desiredSessions.addAll(broadcastSessions)

        val dumpText = queryAudioDumpText()
        if (!dumpText.isNullOrBlank()) {
            desiredSessions.addAll(parseCapturableSessionsFromDump(dumpText))
        }

        // 自アプリのセッションIDは絶対にミュートしない
        desiredSessions.remove(0)
        if (selfAudioTrackSessionId > 0) {
            desiredSessions.remove(selfAudioTrackSessionId)
        }

        // 停止したセッションを解除
        val existingIds = mutedEffects.keys.toList()
        for (sid in existingIds) {
            if (!desiredSessions.contains(sid)) {
                releaseSessionEffect(sid)
            }
        }

        // 新規に検出されたキャプチャ可能セッションに -200 dB 減衰をアタッチ
        for (sid in desiredSessions) {
            if (!mutedEffects.containsKey(sid)) {
                attachMuteEffect(sid)
            }
        }
    }

    private fun queryAudioDumpText(): String? {
        val svc = userService
        if (svc != null) {
            try {
                return svc.dumpAudioPlayback()
            } catch (_: Throwable) {
                userService = null
            }
        }
        // DUMP 権限が付与されている端末では直接取得も試みる
        return try {
            val proc = Runtime.getRuntime().exec(arrayOf("dumpsys", "audio"))
            val out = proc.inputStream.bufferedReader().use { it.readText() }
            proc.errorStream.bufferedReader().use { it.readText() }
            proc.waitFor()
            out
        } catch (_: Throwable) {
            null
        }
    }

    private fun parseCapturableSessionsFromDump(dumpText: String): Set<Int> {
        val result = HashSet<Int>()
        val myUid = Process.myUid()
        val blocks = dumpText.split(REGEX_CONFIG_SPLIT)
        for (block in blocks) {
            val stateMatch = REGEX_STATE.find(block) ?: continue
            val state = stateMatch.groupValues[1]
            if (!state.equals("started", ignoreCase = true)) continue

            val uidPidMatch = REGEX_UID_PID.find(block) ?: continue
            val uid = uidPidMatch.groupValues[1].toIntOrNull() ?: continue
            if (uid == myUid) continue

            val usage = REGEX_USAGE.find(block)?.groupValues?.get(1) ?: ""
            if (usage != "USAGE_MEDIA" && usage != "USAGE_GAME" && usage != "USAGE_UNKNOWN") {
                continue
            }

            // キャプチャ禁止フラグを持つアプリ（Spotify等）はミュートしない（無音化防止）
            val flagsHex = REGEX_FLAGS.find(block)?.groupValues?.get(1)
            val flags = flagsHex?.toIntOrNull(16) ?: 0
            if ((flags and (FLAG_NO_MEDIA_PROJECTION or FLAG_NO_SYSTEM_CAPTURE)) != 0) {
                continue
            }

            val sessionId = REGEX_SESSION_ID.find(block)?.groupValues?.get(1)?.toIntOrNull() ?: 0
            if (sessionId > 0 && sessionId != selfAudioTrackSessionId) {
                result.add(sessionId)
            }
        }
        return result
    }

    private fun attachMuteEffect(sessionId: Int) {
        try {
            val config = DynamicsProcessing.Config.Builder(
                DynamicsProcessing.VARIANT_FAVOR_FREQUENCY_RESOLUTION,
                2,
                false, 0,
                false, 0,
                false, 0,
                false
            ).build()
            val dp = DynamicsProcessing(0, sessionId, config)
            dp.setInputGainAllChannelsTo(MUTE_GAIN_DB)
            dp.enabled = true
            mutedEffects[sessionId] = dp
        } catch (_: Throwable) {
            // OEMや同時エフェクト上限等でアタッチ失敗時はアプリを落とさない
        }
    }

    private fun releaseSessionEffect(sessionId: Int) {
        val dp = mutedEffects.remove(sessionId) ?: return
        try {
            dp.setInputGainAllChannelsTo(0f)
            dp.enabled = false
            dp.release()
        } catch (_: Throwable) {
        }
    }

    private fun releaseAllSynchronously() {
        val ids = mutedEffects.keys.toList()
        for (sid in ids) {
            releaseSessionEffect(sid)
        }
        broadcastSessions.clear()
    }
}
