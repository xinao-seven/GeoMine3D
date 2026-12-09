package com.geomine3d.geometry.vtu;

import javax.xml.XMLConstants;
import javax.xml.parsers.DocumentBuilderFactory;
import java.io.ByteArrayOutputStream;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Base64;
import java.util.List;
import java.util.zip.Inflater;
import org.w3c.dom.Document;
import org.w3c.dom.Element;
import org.w3c.dom.Node;

/**
 * VTK XML UnstructuredGrid (.vtu) 内联 binary 读取器（VTK XML 0.1，LittleEndian）。
 *
 * <p>12-04 文件使用 vtkZLibDataCompressor：DataArray 文本由两个独立 Base64
 * 段组成。第一段是 [nblocks, blockSize, lastBlockSize] 和 nblocks 个压缩长度；
 * 第二段是逐块 zlib 流。必须在 header 的 Base64 边界重启解码器，不能把两段
 * 当作一个连续 Base64 串。解析只接受无外部实体 XML，字段由 caller 按 Points、
 * connectivity、offsets、types 映射为网格数据。</p>
 */
public final class VtuReader {
    private VtuReader() {}

    public record Grid(double[][] points, long[] connectivity, long[] offsets, byte[] types) {
        public int cellCount() { return offsets.length; }
    }

    public static Grid read(Path path) {
        try {
            DocumentBuilderFactory f = DocumentBuilderFactory.newInstance();
            f.setFeature(XMLConstants.FEATURE_SECURE_PROCESSING, true);
            f.setFeature("http://apache.org/xml/features/disallow-doctype-decl", true);
            f.setExpandEntityReferences(false);
            Document doc = f.newDocumentBuilder().parse(Files.newInputStream(path));
            Element piece = (Element) doc.getElementsByTagName("Piece").item(0);
            if (piece == null) throw new IllegalArgumentException("VTU 缺少 Piece");
            Element points = find(piece, "Points", "Points");
            Element cells = find(piece, "Cells", "Cells");
            byte[] pointBytes = decode(dataArray(points, "Points"));
            byte[] conBytes = decode(dataArray(cells, "connectivity"));
            byte[] offBytes = decode(dataArray(cells, "offsets"));
            byte[] typeBytes = decode(dataArray(cells, "types"));
            ByteBuffer pb = ByteBuffer.wrap(pointBytes).order(ByteOrder.LITTLE_ENDIAN);
            double[][] xyz = new double[pointBytes.length / 24][3];
            for (double[] p : xyz) { p[0] = pb.getDouble(); p[1] = pb.getDouble(); p[2] = pb.getDouble(); }
            ByteBuffer cb = ByteBuffer.wrap(conBytes).order(ByteOrder.LITTLE_ENDIAN);
            long[] connectivity = new long[conBytes.length / 8]; for (int i=0;i<connectivity.length;i++) connectivity[i]=cb.getLong();
            ByteBuffer ob = ByteBuffer.wrap(offBytes).order(ByteOrder.LITTLE_ENDIAN);
            long[] offsets = new long[offBytes.length / 8]; for (int i=0;i<offsets.length;i++) offsets[i]=ob.getLong();
            return new Grid(xyz, connectivity, offsets, typeBytes);
        } catch (Exception e) { throw new IllegalArgumentException("VTU 读取失败: " + path, e); }
    }

    private static Element find(Element parent, String tag, String what) {
        var list = parent.getElementsByTagName(tag); if (list.getLength()==0) throw new IllegalArgumentException("VTU 缺少"+what); return (Element) list.item(0);
    }
    private static Element dataArray(Element parent, String name) {
        var list = parent.getElementsByTagName("DataArray"); for (int i=0;i<list.getLength();i++) { Element e=(Element)list.item(i); if (name.equals(e.getAttribute("Name"))) return e; }
        throw new IllegalArgumentException("VTU 缺少 DataArray="+name);
    }
    private static String text(Element e) {
        StringBuilder s=new StringBuilder();
        for (Node n=e.getChildNodes().item(0); n!=null; n=n.getNextSibling()) if (n.getNodeType()==Node.TEXT_NODE || n.getNodeType()==Node.CDATA_SECTION_NODE) s.append(n.getNodeValue());
        return s.toString().replaceAll("\\s", "");
    }
    private static byte[] decode(Element e) {
        String s=text(e); if (s.length()<8) throw new IllegalArgumentException("VTU binary DataArray 为空");
        int n=ByteBuffer.wrap(Base64.getDecoder().decode(s.substring(0,8))).order(ByteOrder.LITTLE_ENDIAN).getInt();
        int headerBytes=12+4*n, chars=4*((headerBytes+2)/3);
        byte[] header=Base64.getDecoder().decode(s.substring(0,chars));
        byte[] compressed=Base64.getDecoder().decode(s.substring(chars));
        ByteBuffer hb=ByteBuffer.wrap(header).order(ByteOrder.LITTLE_ENDIAN); hb.position(12);
        int[] sizes=new int[n]; for(int i=0;i<n;i++) sizes[i]=hb.getInt();
        ByteArrayOutputStream out=new ByteArrayOutputStream(); int at=0;
        for(int size:sizes){ Inflater z=new Inflater(); z.setInput(compressed,at,size); at+=size; byte[] buf=new byte[32768]; try { while(!z.finished()) { int k=z.inflate(buf); if(k==0 && z.needsInput()) throw new IllegalArgumentException("VTU zlib block truncated"); out.write(buf,0,k); } } catch(Exception ex){ throw new IllegalArgumentException("VTU zlib block inflate failed",ex); } finally { z.end(); } }
        return out.toByteArray();
    }
}
