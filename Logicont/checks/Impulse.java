import java.util.*;
import com.acousticdsp.app.audio.*;
class Impulse {
 static float[] tap(int delay){float[] h=new float[32];h[delay]=.4f;return h;}
 static void test(String name,Map<String,Number> p,int left,int right){
  var d=DynAudit.start(name,p);
  float[] l=new float[256],r=l.clone();l[0]=.1f;
  int a=-1,b=-1;
  for(int k=0;k<264;k++){
   d.processStereo(l,r,256);
   for(int i=0;i<256;i++){
    if(a<0&&Math.abs(l[i])>.00001)a=k*256+i;
    if(b<0&&Math.abs(r[i])>.00001)b=k*256+i;
   }
   Arrays.fill(l,0);Arrays.fill(r,0);
  }
  d.release();
  System.out.println(name+" "+p+" expected "+left+","+right+" actual "+a+","+b);
  if(a!=left||b!=right)throw new AssertionError();
 }
 public static void main(String[] args){
  IrBufferStore.INSTANCE.put("known",48000,tap(7),tap(13));
  IrBufferStore.INSTANCE.put("known:extra",48000,tap(17),tap(23));
  for(int latency:new int[]{0,128,256,512,1024})for(int mode:new int[]{0,2,3,4})
   test("IRReverb",Map.of("latency",latency,"channelMode",mode,"wetLevel",0,"dryEnabled",0,"preDelay",1),latency+55,mode==2?-1:latency+48+(mode==4?17:13));
  CtcIrStore.INSTANCE.put("known",48000,tap(7),tap(13),tap(17),tap(23));
  for(int delay:new int[]{0,2048,65536})test("CrosstalkCancellation", Map.of("filterDelaySamples",delay,"strength",100,"latencyMode",1),delay+135,delay+145);
 }
}
