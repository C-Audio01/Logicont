import com.acousticdsp.app.service.PcmPipe;
import com.acousticdsp.app.audio.*;
import java.io.*;
import java.nio.*;
import java.util.*;

class RoutePcmCheck {
    public static void main(String[] args) throws Exception {
        for (boolean floating : new boolean[]{true,false}) {
            for (int size : new int[]{1024, 2048, 4096}) check(floating, size);
        }
    }
    static void check(boolean floating, int size) throws Exception {
        int stride = floating ? 8 : 4;
        // Exercise each block twice and end mid-frame.
        ByteBuffer b = ByteBuffer.allocate(stride * size * 2 + 1).order(ByteOrder.nativeOrder());
        for (int i=0; i<2*size; i++) {
            if (floating) b.putFloat(.25f).putFloat(-.125f);
            else b.putShort((short)8192).putShort((short)-4096);
        }
        InputStream source = new ByteArrayInputStream(b.array()) {
            @Override public int read(byte[] out,int off,int len) {
                return super.read(out,off,Math.min(13,len));
            }
        };
        PcmPipe pipe = new PcmPipe(source,size,floating);
        var dsp = new NativeDspProcessor(48000);
        try {
            var fx = new FxModuleConfig("gain","Volume",true,null,Map.of("volume",-6d),Map.of());
            dsp.syncSnapshotIfNeeded(new DspSnapshot(true,false,true,0,0,0,"L+R",EqPhaseMode.MINIMUM,
                4097,List.of(),List.of(),List.of(fx)),1L);
            float[] f = new float[size*2], l = new float[size], r = new float[size];
            short[] s = new short[size*2];
            for (int j=0;j<2;j++) {
                if (pipe.read(f,s)!=size*2) throw new AssertionError();
                for(int i=0;i<size;i++){
                    l[i]=floating ? f[2*i] : s[2*i]/32768f;
                    r[i]=floating ? f[2*i+1] : s[2*i+1]/32768f;
                }
                dsp.processStereo(l,r,size);
                for(int i=0;i<size;i++){
                    if (!(Math.abs(l[i]-.12529681)<1e-6 && Math.abs(r[i]+.06264840)<1e-6))
                        throw new AssertionError("stereo gain or alignment");
                }
            }
            try { pipe.read(f,s); throw new AssertionError("truncated frame"); }
            catch (Exception e) { if (!(e instanceof EOFException)) throw e; }
            System.out.println("PASS "+(floating?"float":"short")+" "+size);
        } finally { dsp.release(); }
    }
}
