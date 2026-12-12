package com.acousticdsp.app.shizuku

import android.app.AppOpsManager
import android.content.ComponentName
import android.content.Context
import android.content.ServiceConnection
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.Process
import com.acousticdsp.app.BuildConfig
import rikka.shizuku.Shizuku
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

class ProjectMediaGranter(private val context: Context) {

    data class GrantOutcome(
        val commandExitCode: Int,
        val projectMediaAllowed: Boolean,
        val dumpGranted: Boolean,
        val error: Throwable?
    )

    private val ioExecutor = Executors.newSingleThreadExecutor()
    private val mainHandler = Handler(Looper.getMainLooper())

    private val userServiceArgs: Shizuku.UserServiceArgs by lazy {
        Shizuku.UserServiceArgs(
            ComponentName(
                BuildConfig.APPLICATION_ID,
                AppOpsUserService::class.java.name
            )
        )
            .daemon(false)
            // 13.1.5 では未指定(null)だと NullPointerException が発生するため必須
            .processNameSuffix("appops_service")
            .tag("AppOpsUserService")
            .version(BuildConfig.VERSION_CODE)
            .debuggable(BuildConfig.DEBUG)
    }

    companion object {
        private const val OPSTR_PROJECT_MEDIA = "android:project_media"

        fun isProjectMediaAllowedLocally(context: Context): Boolean {
            return try {
                val appOps = context.getSystemService(Context.APP_OPS_SERVICE) as? AppOpsManager
                    ?: return false
                @Suppress("DEPRECATION")
                val mode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    appOps.unsafeCheckOpNoThrow(
                        OPSTR_PROJECT_MEDIA,
                        Process.myUid(),
                        context.packageName
                    )
                } else {
                    appOps.checkOpNoThrow(
                        OPSTR_PROJECT_MEDIA,
                        Process.myUid(),
                        context.packageName
                    )
                }
                mode == AppOpsManager.MODE_ALLOWED
            } catch (_: Throwable) {
                false
            }
        }
    }

    fun grantProjectMedia(onResult: (GrantOutcome) -> Unit) {
        if (!Shizuku.pingBinder()) {
            mainHandler.post {
                onResult(
                    GrantOutcome(
                        commandExitCode = -1,
                        projectMediaAllowed = isProjectMediaAllowedLocally(context),
                        dumpGranted = false,
                        error = IllegalStateException("Shizuku binder is not alive")
                    )
                )
            }
            return
        }

        val completed = AtomicBoolean(false)
        lateinit var connection: ServiceConnection

        val timeoutRunnable = Runnable {
            if (completed.compareAndSet(false, true)) {
                cleanup(connection)
                onResult(
                    GrantOutcome(
                        commandExitCode = -1,
                        projectMediaAllowed = isProjectMediaAllowedLocally(context),
                        dumpGranted = false,
                        error = IllegalStateException("UserService bind timeout")
                    )
                )
            }
        }

        connection = object : ServiceConnection {
            override fun onServiceConnected(name: ComponentName?, binder: IBinder?) {
                if (binder == null || !binder.pingBinder()) {
                    mainHandler.removeCallbacks(timeoutRunnable)
                    if (completed.compareAndSet(false, true)) {
                        cleanup(this)
                        mainHandler.post {
                            onResult(
                                GrantOutcome(
                                    commandExitCode = -1,
                                    projectMediaAllowed = isProjectMediaAllowedLocally(context),
                                    dumpGranted = false,
                                    error = IllegalStateException("UserService binder is null or dead")
                                )
                            )
                        }
                    }
                    return
                }

                val service = IAppOpsUserService.Stub.asInterface(binder)
                ioExecutor.execute {
                    var exitCode = -1
                    var allowed = false
                    var dumpGranted = false
                    var err: Throwable? = null
                    try {
                        val userId = Process.myUserHandle().hashCode()
                        exitCode = service.grantProjectMedia(context.packageName, userId)
                        // OriginOS 6 等で exitCode==0 でも実際には変わらないサイレント失敗を検証
                        allowed = service.isProjectMediaAllowed(context.packageName, userId)
                        // 任意: DUMP 付与を試行（失敗しても本体処理は継続）
                        val dumpCode = service.grantDumpPermission(context.packageName, userId)
                        dumpGranted = (dumpCode == 0)
                    } catch (t: Throwable) {
                        err = t
                    } finally {
                        mainHandler.removeCallbacks(timeoutRunnable)
                        cleanup(this@object)
                        if (completed.compareAndSet(false, true)) {
                            val localFallback = allowed || isProjectMediaAllowedLocally(context)
                            mainHandler.post {
                                onResult(
                                    GrantOutcome(
                                        commandExitCode = exitCode,
                                        projectMediaAllowed = localFallback,
                                        dumpGranted = dumpGranted,
                                        error = err
                                    )
                                )
                            }
                        }
                    }
                }
            }

            override fun onServiceDisconnected(name: ComponentName?) {
                // ignore
            }
        }

        mainHandler.postDelayed(timeoutRunnable, 6000L)
        try {
            Shizuku.bindUserService(userServiceArgs, connection)
        } catch (t: Throwable) {
            mainHandler.removeCallbacks(timeoutRunnable)
            if (completed.compareAndSet(false, true)) {
                mainHandler.post {
                    onResult(
                        GrantOutcome(
                            commandExitCode = -1,
                            projectMediaAllowed = isProjectMediaAllowedLocally(context),
                            dumpGranted = false,
                            error = t
                        )
                    )
                }
            }
        }
    }

    private fun cleanup(connection: ServiceConnection) {
        try {
            if (Shizuku.pingBinder()) {
                Shizuku.unbindUserService(userServiceArgs, connection, true)
            }
        } catch (_: Throwable) {
            // ignore
        }
    }
}
