package com.geomine3d.geometry.vtu;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.assertEquals;
class VtuSliceAreaTest {
 @Test void tetra(){double[][]p={{0,-1,0},{2,-1,0},{0,1,0},{0,0,2}};assertEquals(1,VtuSliceArea.sum(new VtuReader.Grid(p,new long[]{0,1,2,3},new long[]{4},new byte[]{10}),new VtuSliceArea.Plane(0)),1e-9);}
 @Test void wedge(){double[][]p={{0,-1,0},{2,-1,0},{0,-1,2},{0,1,0},{2,1,0},{0,1,2}};assertEquals(2,VtuSliceArea.sum(new VtuReader.Grid(p,new long[]{0,1,2,3,4,5},new long[]{6},new byte[]{13}),new VtuSliceArea.Plane(0)),1e-9);}
 @Test void pyramid(){double[][]p={{-1,-1,-1},{1,-1,-1},{1,-1,1},{-1,-1,1},{0,1,0}};assertEquals(1,VtuSliceArea.sum(new VtuReader.Grid(p,new long[]{0,1,2,3,4},new long[]{5},new byte[]{14}),new VtuSliceArea.Plane(0)),1e-9);}
}
