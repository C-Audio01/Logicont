import com.acousticdsp.app.audio.*;
import java.nio.file.*;
class UiOutput {
 public static void main(String[] args)throws Exception{
  System.out.println("effect,probe_hz,expected_db,actual_db");
  for(String name:new String[]{"HiPassFilter","LoPassFilter","BandPassFilter","FiveBandPEQ","FifteenBandPEQ"}){
   var s=DspJsonParser.INSTANCE.parseSnapshot(Files.readString(Path.of(name+".json")));
   var d=new NativeDspProcessor(48000);
   d.syncSnapshotIfNeeded(s,1);
   var pending=d.getClass().getDeclaredField("pendingFir");pending.setAccessible(true);
   for(int i=0;s.getEqEnabled()&&pending.get(d)==null;i++){if(i>5000)throw new Error();Thread.sleep(1);}
   int f=name.equals("LoPassFilter")?2000:name.endsWith("Filter")?500:1000;
   float[] l=new float[256],r=l.clone();double sum=0;
   for(int b=0;b<300;b++){
    for(int i=0;i<256;i++)l[i]=r[i]=(float)(.125*Math.sin(2*Math.PI*f*(256*b+i)/48000));
    d.processStereo(l,r,256);
    if(b>=225)for(float x:l)sum+=x*(double)x;
   }
   double actual=10*Math.log10(sum/(75*256*.125*.125/2)),expected=f==500?-24.644045565:f==2000?-24.749828623:6;
   System.out.println(name+","+f+","+expected+","+actual);d.release();
   if(Math.abs(actual-expected)>.001)throw new AssertionError(name);
  }
 }
}
