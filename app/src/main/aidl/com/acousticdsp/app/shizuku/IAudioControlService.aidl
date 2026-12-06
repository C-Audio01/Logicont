package com.acousticdsp.app.shizuku;

import android.os.ParcelFileDescriptor;

interface IAudioControlService {
    void destroy();
    int[] listActiveAudioSessions();
    boolean setPackageCaptureAllowed(String packageName, boolean allowed);
    boolean attachGlobalEq(boolean enabled, float preGainDb, in float[] freqs, in float[] gains, in float[] qs);
    ParcelFileDescriptor startLoopbackCapture(int appUid, int sampleRateHz);
    void stopLoopbackCapture();
    String getServiceDiagnostics();
}
