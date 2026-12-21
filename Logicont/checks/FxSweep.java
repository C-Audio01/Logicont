import java.util.*;
import java.io.*;
import java.nio.file.*;
import org.json.*;
import com.acousticdsp.app.audio.*;
class FxSweep{
 static final int SR=48000, BS=256, LEN=32768;
 static final float[][] signal=new float[2][LEN];
 static {
  var rand=new Random(86753);
  double[] f={31,61,127,229,443,997,2129,6121,14957};
  for(int i=0;i<LEN;i++){
   int part=i/(LEN/8);double t=i/(double)SR,x=0,y=0;
   for(int j=0;j<f.length;j++){x+=Math.sin(2*Math.PI*f[j]*t+j*.38);y+=Math.sin(2*Math.PI*f[j]*t+j*.71);}
   x/=9;y/=9;
   switch(part){
    case 0 -> {x=i==64?.7:i%514==32?.26:0;y=i==68?-.55:0;}
    case 1 -> {x*=.007;y*=.003;}
    case 2 -> {x*=.18;y*=.23;}
    case 3 -> {x=.78*Math.sin(2*Math.PI*997*t);y=.56*Math.sin(2*Math.PI*1223*t);}
    case 4 -> {x=.57*(2*rand.nextDouble()-1);y=.57*(2*rand.nextDouble()-1);}
    case 5 -> {x=.7*(i%960<80?1:0)*Math.sin(2*Math.PI*110*t);y=x*.8;}
    case 6 -> {x=.65*Math.sin(2*Math.PI*121*t)+.03;y=.39*Math.sin(2*Math.PI*121*t)-.03;}
    default -> {x=0;y=0;}
   }
   signal[0][i]=(float)x;signal[1][i]=(float)y;
  }
 }
 record Audio(float[] x, float[] y, String error,int bad,double rms,double peak,boolean parsed){}
 record Diff(double rms, double max){}
 static Audio run(String type,Map<String,Double> params,boolean enabled) {
  var proc=new NativeDspProcessor(SR);
  try{
   var fx=new JSONObject(Map.of("id","sweep","type",type,"enabled",enabled,"params",params));
   var snap=DspJsonParser.INSTANCE.parseSnapshot(new JSONObject(Map.of("dspEnabled",true,"eqEnabled",false,"fxEnabled",true,"modules",new JSONArray().put(fx))).toString());
   var p=snap.getModules().get(0).getParams(); boolean exact=params.entrySet().stream().allMatch(e->Objects.equals(p.get(e.getKey()),e.getValue()));
   proc.syncSnapshotIfNeeded(snap,1);
   float[] x=new float[LEN],y=new float[LEN],l=new float[BS],r=new float[BS];
   for(int j=0;j<LEN;j+=BS){System.arraycopy(signal[0],j,l,0,BS);System.arraycopy(signal[1],j,r,0,BS);proc.processStereo(l,r,BS);System.arraycopy(l,0,x,j,BS);System.arraycopy(r,0,y,j,BS);}
   int bad=0;double ss=0,pk=0;for(int i=0;i<LEN;i++){if(!Float.isFinite(x[i])||!Float.isFinite(y[i])){bad++;continue;}ss+=(double)x[i]*x[i]+(double)y[i]*y[i];pk=Math.max(pk,Math.max(Math.abs(x[i]),Math.abs(y[i])));}
   return new Audio(x,y,"",bad,Math.sqrt(ss/(2*LEN)),pk,exact);
  }catch(Throwable e){
   if(e instanceof VirtualMachineError)throw (VirtualMachineError)e;
   return new Audio(null,null,e.getClass().getSimpleName()+":"+Objects.toString(e.getMessage(),""),0,Double.NaN,Double.NaN,false);
  }finally{proc.release();}
 }
 static Diff diff(Audio a,Audio b){if(!a.error.isEmpty()||!b.error.isEmpty()||a.bad>0||b.bad>0)return new Diff(Double.NaN,Double.NaN);
  double ss=0,m=0;for(int i=0;i<LEN;i++){double l=(double)a.x[i]-b.x[i],r=(double)a.y[i]-b.y[i];ss+=l*l+r*r;m=Math.max(m,Math.max(Math.abs(l),Math.abs(r)));}return new Diff(Math.sqrt(ss/(2*LEN)),m);}
 static String str(String s){return "\""+s.replace("\"","\"\"").replace('\n',' ')+"\"";}
 public static void main(String[] args)throws Exception{
  String json=Files.readString(Path.of("registry.json"));var registry=new JSONArray(json);
  try(var out=new PrintWriter("Logicont-FX-setpoint-sweep.csv")){
   out.println("fx,category,param,default_value,tested_value,unit,trial,dry_difference_rms,difference_from_default_rms,difference_from_default_peak,baseline_repeat_rms,rms,peak,nonfinite_frames,parser_preserved,error");
   var dry=new Audio(signal[0],signal[1],"",0,0,0,true);
   for(int z=0;z<registry.length();z++){
    var fx=registry.getJSONObject(z);var t=fx.getString("type");var c=fx.getString("category");var arr=fx.getJSONArray("params");
    if(args.length>0&&!Arrays.asList(args).contains(t))continue;
    Map<String,Double> opts=new LinkedHashMap<>();
    for(int i=0;i<arr.length();i++){var p=arr.getJSONObject(i);opts.put(p.getString("key"),p.getDouble("defaultValue"));}
    var base=run(t,opts,true);var repeat=run(t,opts,true);var drepeat=diff(base,repeat).rms;
    line(out,t,c,"",0,0,"","default",base,base,dry,drepeat);
    var off=run(t,opts,false);line(out,t,c,"",0,0,"","disabled",off,base,dry,drepeat);
    for(int i=0;i<arr.length();i++){
     var p=arr.getJSONObject(i);String key=p.getString("key"),unit=p.optString("unit","");
     double initial=opts.get(key),low=p.getDouble("min"),high=p.getDouble("max"),step=p.getDouble("step");
     var choices=new LinkedHashSet<Double>();choices.add(low);choices.add(high);
     if(p.has("options")){
      for(int mode=0;mode<p.getJSONArray("options").length();mode++){double v=low+mode*step;if(v<=high+1e-7)choices.add(v);}
     }else if(high>low && step>0){
      for(double f:new double[]{1.0/3,2.0/3}){double v=Math.min(high,low+Math.rint((high-low)*f/step)*step);if(v>=low)choices.add(v);}
     }
     choices.removeIf(v->Math.abs(v-initial)<1e-10);
     for(double value:choices){
      opts.put(key,value);var a=run(t,opts,true);line(out,t,c,key,initial,value,unit,"setting",a,base,dry,drepeat);
     }
     opts.put(key,initial);
    }
    out.flush();System.err.printf("%03d/%03d %s%n",z+1,registry.length(),t);
   }
  }
 }
 static void line(PrintWriter out,String t,String c,String k,double def,double v,String u,String trial,Audio a,Audio base,Audio dry,double rep){
  var delta=diff(a,base);var dd=diff(a,dry);
  out.printf(Locale.ROOT,"%s,%s,%s,%.12g,%.12g,%s,%s,%.10g,%.10g,%.10g,%.10g,%.10g,%.10g,%d,%s,%s%n",str(t),str(c),str(k),def,v,str(u),trial,dd.rms,delta.rms,delta.max,rep,a.rms,a.peak,a.bad,a.parsed,str(a.error));
 }
}
