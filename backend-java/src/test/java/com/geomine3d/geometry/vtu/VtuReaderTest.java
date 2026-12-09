package com.geomine3d.geometry.vtu;

import org.junit.jupiter.api.Assumptions;
import org.junit.jupiter.api.Test;
import java.nio.file.Files;
import java.nio.file.Path;
import static org.junit.jupiter.api.Assertions.assertEquals;

/** Python(meshio/VTK) 交叉核对锚点：L01 32826 points, 32337 cells, offsets[-1]=193765。 */
class VtuReaderTest {
 @Test void decodesL01AnchorCounts() {
  Path p=Path.of("server/static/models/web_package/vtu/L01.vtu");
  Assumptions.assumeTrue(Files.isRegularFile(p));
  VtuReader.Grid g=VtuReader.read(p);
  assertEquals(32826,g.points().length); assertEquals(32337,g.cellCount()); assertEquals(193765,g.offsets()[g.offsets().length-1]);
 }
}
