import java.util.*;
class Modes {
 static void test(String type,String key,double lo,double hi,Map<String,Double> state){
   var p=new HashMap<>(state);
   p.put(key,lo);var a=FxSweep.run(type,p,true);
   p.put(key,hi);var b=FxSweep.run(type,p,true);
   var rms=FxSweep.diff(a,b).rms();
   System.out.println(type+","+key+","+lo+","+hi+","+rms);
 }
 public static void main(String[] args){
  System.out.println("type,key,first,second,delta_rms");
  test("RotarySpeaker","acceleration",.1,.2,Map.of("speedState",2d));
  test("AutoFilter","sensitivity",48,60,Map.of("mode",1d));
  test("HumRemover","harmonics",12,64,Map.of());
  test("WowFlutter","randomnessCutoff",.1,.5,Map.of("randomness",50d));
  test("AdaptivePredictionEffect","weightDecay",10,60,Map.of());
  test("HornResonator","throatDiameter",.5,1,Map.of());
  test("HornResonatorPlus","throatDiameter",30,50,Map.of());
  test("TonalBalanceEQ","averageSpl",60,96,Map.of("averagingTime",.2));
  test("VinylArtifacts","cracklesPerMinute",600,2000,Map.of());
  test("MP3CodecSimulator","bitReservoir",0,1,Map.of("codecRate",1d,"bitrate",2d));
  test("DSD64IMDSimulator","imdPathHpf",0,8,Map.of("dryWet",100d));
  test("BrickwallLimiter","oversampling",0,3,Map.of("threshold",-12d));
  test("CombFilter","feedbackGain",.95,1,Map.of("combType",1d));
 }
}
