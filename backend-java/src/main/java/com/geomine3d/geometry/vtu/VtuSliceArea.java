package com.geomine3d.geometry.vtu;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;

/** 独立于 GLB 壳路径的凸 VTU 单元平面截面面积计算。 */
public final class VtuSliceArea {
 private VtuSliceArea() {}
 public record Plane(double y) {}
 public static double sum(VtuReader.Grid g, Plane plane) {
  long[] con=g.connectivity(), off=g.offsets(); double total=0; int from=0;
  for(int ci=0;ci<g.cellCount();ci++){int to=(int)off[ci]; byte type=g.types()[ci]; int[] edges=edges(type); List<double[]> pts=new ArrayList<>();
   for(int e=0;e<edges.length;e+=2){double[] a=g.points()[(int)con[from+edges[e]]],b=g.points()[(int)con[from+edges[e+1]]]; double da=a[1]-plane.y(),db=b[1]-plane.y();
    if((da>=-1e-9&&db<=1e-9)||(da<=1e-9&&db>=-1e-9)){double t=da/(da-db);pts.add(new double[]{a[0]+t*(b[0]-a[0]),a[2]+t*(b[2]-a[2])});}}
   if(pts.size()>=3){double x=pts.stream().mapToDouble(p->p[0]).average().orElse(0),z=pts.stream().mapToDouble(p->p[1]).average().orElse(0);pts.sort(Comparator.comparingDouble(p->Math.atan2(p[1]-z,p[0]-x)));double ar=0;for(int i=0;i<pts.size();i++){double[] a=pts.get(i),b=pts.get((i+1)%pts.size());ar+=a[0]*b[1]-b[0]*a[1];}total+=Math.abs(ar)/2;}
   from=to;
  } return total;
 }
 private static int[] edges(byte t){ return switch(t){case 10->new int[]{0,1,1,2,2,0,0,3,1,3,2,3}; case 13->new int[]{0,1,1,2,2,0,3,4,4,5,5,3,0,3,1,4,2,5}; case 14->new int[]{0,1,1,2,2,3,3,0,0,4,1,4,2,4,3,4}; default->throw new IllegalArgumentException("unsupported VTK cell type "+t);}; }
}
