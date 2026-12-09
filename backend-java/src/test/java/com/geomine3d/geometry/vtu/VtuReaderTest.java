package com.geomine3d.geometry.vtu;

import org.junit.jupiter.api.Assumptions;
import org.junit.jupiter.api.Test;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.stream.Stream;
import static org.junit.jupiter.api.Assertions.assertEquals;

/**
 * Python(meshio/VTK) 交叉核对锚点：L01 32826 points, 32337 cells, offsets[-1]=193765。
 *
 * <p>锚点来自仓库内十四层交付的 {@code server/static/models/web_package/vtu/L01.vtu}，
 * 与论文八对象包（另一套划分）不是同一文件，因此不走 -Dgeomine3d.package。
 * Maven 以 backend-java 为工作目录，IDE 可能从仓库根启动，两种相对路径都尝试。</p>
 */
class VtuReaderTest {
 @Test void decodesL01AnchorCounts() {
  Path p=Stream.of(
      Path.of("..","server","static","models","web_package","vtu","L01.vtu"),
      Path.of("server","static","models","web_package","vtu","L01.vtu"))
    .filter(Files::isRegularFile).findFirst().orElse(null);
  Assumptions.assumeTrue(p!=null, "仓库内缺少十四层交付的 L01.vtu，跳过");
  VtuReader.Grid g=VtuReader.read(p);
  assertEquals(32826,g.points().length); assertEquals(32337,g.cellCount()); assertEquals(193765,g.offsets()[g.offsets().length-1]);
 }
}
