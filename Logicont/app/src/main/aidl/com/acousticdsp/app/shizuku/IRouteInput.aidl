package com.acousticdsp.app.shizuku;
import android.os.ParcelFileDescriptor;

interface IRouteInput {
    void destroy() = 16777114;
    ParcelFileDescriptor open(IBinder owner, int rate, int encoding) = 1;
    void closeInput() = 2;
}
