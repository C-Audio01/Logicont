import com.acousticdsp.app.audio.*;
import java.io.*;
import java.nio.file.*;
import java.util.*;
class Audit {
 public static void main(String[] args)throws Exception{
  var d=new NativeDspProcessor(48000);int v=0;
  var f=d.getClass().getDeclaredField("activeOrder");f.setAccessible(true);
  for(String line:Files.readAllLines(Path.of(args[0]))){
   var a=line.split("\t");var p=new HashMap<String,Double>();
   for(int i=2;i<a.length;i++){var kv=a[i].split("=");p.put(kv[0],Double.valueOf(kv[1]));}
   var m=new FxModuleConfig(""+(++v),a[0],true,null,p,Map.of());
   d.syncSnapshotIfNeeded(new DspSnapshot(true,false,true,0,0,0,"L+R",EqPhaseMode.MINIMUM,4097,List.of(),List.of(),List.of(m)),v);
   var nodes=(List<?>)f.get(d);
   String name=nodes.isEmpty()?"Section":nodes.get(0).getClass().getSimpleName();
   var rand=new Random(42);float[] l=new float[256],r=l.clone();double delta=0;long hash=0;
   for(int b=0;b<48;b++){
    for(int i=0;i<256;i++){
     int j=b*256+i;l[i]=(float)(.3*Math.sin(j*.13)+.21*rand.nextGaussian());r[i]=(float)(.15*Math.cos(j*.022)+.08*rand.nextGaussian());
    }
    var x=l.clone();var y=r.clone();d.processStereo(l,r,256);
    for(int i=0;i<256;i++){
     delta=Math.max(delta,Math.max(Math.abs(l[i]-x[i]),Math.abs(r[i]-y[i])));
     hash=31*(31*hash+Float.floatToIntBits(l[i]))+Float.floatToIntBits(r[i]);
    }
   }
   System.out.println(a[0]+"\t"+a[1]+"\t"+name+"\t"+delta+"\t"+hash);
  }
  d.release();
  var pending=d.getClass().getDeclaredField("pendingFir");pending.setAccessible(true);
  try(var out=new DataOutputStream(new BufferedOutputStream(new FileOutputStream(args[1])))){
   for(int taps:new int[]{2049,4097,8193,16385})for(var type:EqFilterType.values())for(double hz:new double[]{32,1000,16000}){
    d=new NativeDspProcessor(48000);
    var bands=List.of(new EqBandConfig("b",type,true,hz,6,1.41));
    d.syncSnapshotIfNeeded(new DspSnapshot(true,true,false,0,0,-6,"L+R",EqPhaseMode.LINEAR,taps,bands,List.of(),List.of()),1);
    for(int i=0;pending.get(d)==null;i++){if(i>5000)throw new Error();Thread.sleep(1);}
    float[] l=new float[256],r=l.clone();
    for(int b=0;b<128;b++){
     Arrays.fill(l,0);Arrays.fill(r,0);if(b==32)l[0]=r[0]=.25f;
     d.processStereo(l,r,256);
     for(int i=0;i<256;i++){out.writeFloat(l[i]);out.writeFloat(r[i]);}
    }d.release();
   }
  }
 }
}
