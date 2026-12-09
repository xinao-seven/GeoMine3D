package com.geomine3d.geometry.vtu;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;

/** 独立于 GLB 壳路径的凸 VTU 单元平面截面面积计算。 */
public final class VtuSliceArea {
 private VtuSliceArea() {}
 public record Plane(double y) {}

 /**
  * 凸单元（VTK tetra=10 / wedge=13 / pyramid=14）与水平面的交多边形面积之和。
  *
  * <p>忠实复刻冻结 QA 的 pyvista `slice(normal=(0,1,0), origin=(0,0,0))`：
  * VTK 隐函数的 inside 约定为 f&gt;=0，因此只有“含 f&lt;0 顶点且含 f&gt;=0 顶点”的单元
  * 才与平面相交；恰在平面上的顶点既不算穿越也不产生插值，仅作为截面顶点保留。
  * 直接按“所有边上取交点”的朴素做法会把贴平面单元重复计入，实测总量会翻倍。</p>
  */
 public static double sum(VtuReader.Grid g, Plane plane) {
  long[] con=g.connectivity(), off=g.offsets(); double total=0; int from=0;
  for(int ci=0;ci<g.cellCount();ci++){
   int to=(int)off[ci]; byte type=g.types()[ci]; int[] edges=edges(type); List<double[]> pts=new ArrayList<>();
   boolean anyOutside=false, anyInside=false;
   for(int k=0;k<typeVertexCount(type);k++){
    double f=g.points()[(int)con[from+k]][1]-plane.y();
    if(f<0) anyOutside=true; else anyInside=true;
   }
   if(!(anyOutside&&anyInside)){ from=to; continue; }   // VTK：仅跨平面单元贡献截面
   for(int e=0;e<edges.length;e+=2){
    double[] a=g.points()[(int)con[from+edges[e]]],b=g.points()[(int)con[from+edges[e+1]]];
    double fa=a[1]-plane.y(),fb=b[1]-plane.y();
    boolean ia=fa>=0, ib=fb>=0;
    if(ia==ib) continue;                               // 同侧，无边交点
    double fIn=ia?fa:fb, fOut=ia?fb:fa;
    double[] pIn=ia?a:b, pOut=ia?b:a;
    if(fIn==0){ pts.add(new double[]{pIn[0],pIn[2]}); }
    else{ double t=fIn/(fIn-fOut); pts.add(new double[]{pIn[0]+t*(pOut[0]-pIn[0]),pIn[2]+t*(pOut[2]-pIn[2])}); }
   }
   if(pts.size()>=3){
    double x=pts.stream().mapToDouble(p->p[0]).average().orElse(0),z=pts.stream().mapToDouble(p->p[1]).average().orElse(0);
    pts.sort(Comparator.comparingDouble(p->Math.atan2(p[1]-z,p[0]-x)));
    double ar=0; for(int i=0;i<pts.size();i++){double[] a=pts.get(i),b=pts.get((i+1)%pts.size()); ar+=a[0]*b[1]-b[0]*a[1];}
    total+=Math.abs(ar)/2;
   }
   from=to;
  }
  return total;
 }
 private static int typeVertexCount(byte t){ return switch(t){case 10->4; case 13->6; case 14->5; default->throw new IllegalArgumentException("unsupported VTK cell type "+t);}; }
 private static int[] edges(byte t){ return switch(t){
  case 10->new int[]{0,1,1,2,2,0,0,3,1,3,2,3};
  case 13->new int[]{0,1,1,2,2,0,3,4,4,5,5,3,0,3,1,4,2,5};
  case 14->new int[]{0,1,1,2,2,3,3,0,0,4,1,4,2,4,3,4};
  default->throw new IllegalArgumentException("unsupported VTK cell type "+t);}; }
}
