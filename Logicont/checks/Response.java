import java.util.*;
import com.acousticdsp.app.audio.*;
class Response {
 static void peq(int n,int band,int t){
  int f=1200;double freq=1100,q=4;
  String name=n==5?"FiveBandPEQ":"FifteenBandPEQ";
  var d=DynAudit.start(name,Map.of("filterTypes["+band+"]",t,"frequencies["+band+"]",freq,"qValues["+band+"]",q));
  double re=0,im=0;float[] l=new float[256],r=l.clone();
  for(int k=0;k<100;k++){
   for(int i=0;i<256;i++)l[i]=r[i]=(float)(.1*Math.sin(2*Math.PI*f*(k*256+i)/48000));
   d.processStereo(l,r,256);
   if(k>=75)for(int i=0;i<256;i++){double a=2*Math.PI*f*(k*256+i)/48000;re+=l[i]*Math.sin(a)/320;im+=l[i]*Math.cos(a)/320;}
  }
  d.release();
  double x=Math.tan(Math.PI*f/48000)/Math.tan(Math.PI*freq/48000),b=1-x*x,p=x/q,den=b*b+p*p;
  double u=t==5?0:b,v=t==6?0:t==7?-p:p;
  double er=(u*b+v*p)/den,ei=(v*b-u*p)/den;
  System.out.printf(Locale.ROOT,"%s,%d,%d,%.9f,%.9f,%.9f,%.9f%n",name,band,t,20*Math.log10(Math.hypot(er,ei)),20*Math.log10(Math.hypot(re,im)),Math.atan2(ei,er),Math.atan2(im,re));
  if(Math.hypot(er-re,ei-im)>1e-5)throw new AssertionError();
 }
 public static void main(String[] args){
  System.out.println("name,band,type,ideal_db,actual_db,ideal_radians,actual_radians");
  for(int n:new int[]{5,15})for(int i=0;i<n;i++)for(int t=5;t<=7;t++)peq(n,i,t);
 }
}
