import com.acousticdsp.app.audio.*;
import java.util.*;
class Extra {
 public static void main(String[] args){
  System.out.println("name,setting,expected,measured");
  for(int hp:new int[]{0,1,4,8}){
   var d=DynAudit.start("DSD64IMDSimulator",Map.of("imdPathHpf",hp,"dryWet",0));
   float[] x=new float[256],y=x.clone();
   for(int i=0;i<x.length;i++)x[i]=.25f;
   d.processStereo(x,y,256);
   for(float v:x)if(v!=.25f)throw new Error();
   d.release();System.out.println("DSD dry,"+hp+",0,0");
  }
  for(int f:new int[]{1001,7000,12000,20000}){
   var d=DynAudit.start("CombFilter",Map.of("fundamentalFrequency",f,"combType",1,"dryWetMix",100,"feedbackGain",1));
   float[] x=new float[256],y=x.clone();x[0]=.125f;d.processStereo(x,y,256);
   double mass=0,weighted=0;
   for(int i=1;i<x.length;i++){mass+=x[i];weighted+=i*x[i];}
   double hz=48000*mass/weighted;d.release();
   System.out.println("Comb impulse centroid,"+f+","+f+","+hz);
   if(!Double.isFinite(hz)||Math.abs(hz-f)>.01)throw new Error();
  }
  for(String type:List.of("MP3CodecSimulator","G726ADPCMSimulator")){
   int[] rates=type.startsWith("MP3")?new int[]{32,48,64,80,96,112,128,160,192,224,256,320}:new int[]{16,24,32,40};
   for(int i=0;i<rates.length;i++){
    var a=FxSweep.run(type,Map.of("bitrate",(double)i),true);
    var b=FxSweep.run(type,Map.of("bitrate",(double)rates[i]),true);
    double delta=FxSweep.diff(a,b).rms();System.out.println(type+","+rates[i]+",0,"+delta);
    if(delta!=0)throw new Error();
   }
  }
 }
}
