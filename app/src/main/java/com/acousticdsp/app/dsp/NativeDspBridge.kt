package com.acousticdsp.app.dsp

object NativeDspBridge {
    init {
        System.loadLibrary("acoustic_dsp")
    }

    external fun nativeStart(sampleRateHz: Int): Boolean
    external fun nativeStop()
    external fun nativeRestart(sampleRateHz: Int)
    external fun nativeSetDspEnabled(enabled: Boolean)
    external fun nativeSetMonitorSource(sourceOrdinal: Int)
    external fun nativeSetPcmLoop(interleavedStereo: FloatArray?)
    external fun nativePushCaptureFrames(interleavedStereo: FloatArray, frameCount: Int)
    external fun nativeClearCaptureBuffer()
    external fun nativeUpdateEq(
        preGainDb: Float,
        packedL: FloatArray,
        countL: Int,
        packedR: FloatArray,
        countR: Int
    )
    external fun nativeUpdateFxChain(
        typeNames: Array<String>,
        enabledFlags: BooleanArray,
        paramHashes: LongArray,
        paramArrays: Array<FloatArray>
    )
    external fun nativeGetKernelCount(): Int
    external fun nativeGetActiveFxHandleCount(): Int
    external fun nativeGetSpectrumBins(): FloatArray
    external fun nativeGetGrDb(): Float
    external fun nativeGetSampleRate(): Int
}
