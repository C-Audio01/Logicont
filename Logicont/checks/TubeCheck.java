import com.acousticdsp.app.audio.*;
import java.util.*;
import java.util.concurrent.*;
class TubeCheck {
 public static void main(String[] args)throws Exception{
  var d=new NativeDspProcessor(48000);
  var mods=new ArrayList<FxModuleConfig>();
  for(int i=0;i<16;i++)mods.add(new FxModuleConfig(""+i,"TubeSimulator",true,null,Map.of(),Map.of()));
  var s=new DspSnapshot(true,false,true,0,0,0,"L+R",EqPhaseMode.LINEAR,4097,List.of(),List.of(),mods);
  d.syncSnapshotIfNeeded(s,1);
  var reader=new FutureTask<Void>(()->{
    for(int i=0;i<100000;i++){
     d.collectGrSnapshot();
     var t=d.collectTubeTelemetrySnapshot();
     if(t.size()!=16)throw new AssertionError(t.size());
    }return null;});
  new Thread(reader).start();
  float[] l=new float[32],r=l.clone();
  for(int i=2;i<=50001;i++){d.syncSnapshotIfNeeded(s,i);if(i%50==0){l[0]=.25f;d.processStereo(l,r,32);}}
  reader.get();d.release();System.out.println("Tube OK");
 }
}
