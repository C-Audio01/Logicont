// Appended inside a JVM test copy of the service's analyzer implementation.
    fun verify() {
        val dsp = NativeDspProcessor(48000)
        dspProcessor = dsp
        try {
            dsp.syncSnapshotIfNeeded(com.acousticdsp.app.audio.DspSnapshot(), 1L)
            for (frames in listOf(1024, 2048, 4096, 128, 256, 257, 1023, 1024)) {
                val l = FloatArray(frames) { (0.12 * kotlin.math.sin(it * Math.PI / 24)).toFloat() }
                val r = FloatArray(frames) { -l[it] / 2 }
                val beforeL = l.copyOf()
                val beforeR = r.copyOf()
                dsp.processStereo(l, r, frames)
                val outL = l.copyOf()
                val outR = r.copyOf()
                latestAnalyzerJson = ""
                submitAnalyzerSnapshot(beforeL, beforeR, l, r, frames, 48000)
                analyzerExecutor.submit {}.get(5, java.util.concurrent.TimeUnit.SECONDS)
                check(!analyzerWorkerBusy.get())
                check(l.contentEquals(outL) && r.contentEquals(outR))
                println("$frames $latestAnalyzerJson")
            }
        } finally { analyzerExecutor.shutdown(); dsp.release() }
    }
