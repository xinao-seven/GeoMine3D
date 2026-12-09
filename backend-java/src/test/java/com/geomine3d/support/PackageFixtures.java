package com.geomine3d.support;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import org.springframework.mock.web.MockMultipartFile;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;

/**
 * 测试用交付包构造器：catalog.json + 渲染轨/闭合壳 GLB，可选未消费的 VTU/z20/合并场景。
 */
public final class PackageFixtures {

    public static final String CATALOG = "catalog.json";
    public static final double ORIGIN_X = 37428072.485d;
    public static final double ORIGIN_Y = 4300144.085d;
    public static final double ORIGIN_Z = 1149.6585127075148d;

    private static final ObjectMapper JSON = new ObjectMapper();

    private PackageFixtures() {
    }

    public record LayerSpec(String code, int index, String name, String kind, String colorHex,
                            String renderPath, String shellPath) {
    }

    public record SyntheticPackage(LinkedHashMap<String, byte[]> files) {

        public byte[] catalog() {
            return files.get(CATALOG);
        }

        public List<MockMultipartFile> multipartFiles() {
            List<MockMultipartFile> parts = new ArrayList<>();
            files.forEach((path, bytes) -> parts.add(new MockMultipartFile(
                    "files", path,
                    path.endsWith(".json") ? "application/json" : "application/octet-stream",
                    bytes)));
            return parts;
        }

        public MockMultipartFile archive() {
            return new MockMultipartFile("archive", "package.zip", "application/zip", zip(files));
        }

        public SyntheticPackage with(String path, byte[] bytes) {
            LinkedHashMap<String, byte[]> copy = new LinkedHashMap<>(files);
            copy.put(path, bytes);
            return new SyntheticPackage(copy);
        }

        public SyntheticPackage without(String path) {
            LinkedHashMap<String, byte[]> copy = new LinkedHashMap<>(files);
            copy.remove(path);
            return new SyntheticPackage(copy);
        }
    }

    // ------------------------------------------------------------------
    // 合法包
    // ------------------------------------------------------------------

    public static SyntheticPackage singleLayer(String code, int colorSeed, boolean shared) {
        LayerSpec layer = new LayerSpec(code, 1, "测试层-" + code, "explicit", "#aabbcc",
                code + ".glb", "shells/" + code + "_shell.glb");
        LinkedHashMap<String, byte[]> files = new LinkedHashMap<>();
        files.put(CATALOG, catalog(List.of(layer), "test-" + code));
        files.put(layer.renderPath(), GlbFixtures.valid((byte) colorSeed, (byte) 2, (byte) 3));
        files.put(layer.shellPath(), shared
                ? GlbFixtures.valid((byte) colorSeed, (byte) 2, (byte) 3)
                : GlbFixtures.valid((byte) colorSeed, (byte) 9, (byte) 9));
        return new SyntheticPackage(files);
    }

    /** 两层包；渲染轨/闭合壳逐字节相同，用来验证 shared_geometry 提示。 */
    public static SyntheticPackage twoLayers(String variant) {
        List<LayerSpec> layers = List.of(
                new LayerSpec("L01", 1, "风积砂层", "explicit", "#ead4aa",
                        "L01.glb", "shells/L01_shell.glb"),
                new LayerSpec("L02", 2, "土层", "implicit", "#ad7954",
                        "L02.glb", "shells/L02_shell.glb"));
        LinkedHashMap<String, byte[]> files = new LinkedHashMap<>();
        files.put(CATALOG, catalog(layers, variant));
        for (LayerSpec layer : layers) {
            byte[] bytes = GlbFixtures.valid((byte) layer.index(), (byte) 7, (byte) 9);
            files.put(layer.renderPath(), bytes);
            files.put(layer.shellPath(), bytes);
        }
        return new SyntheticPackage(files);
    }

    public static SyntheticPackage withUnconsumedExtras(SyntheticPackage base) {
        return base
                .with("vtu/L01.vtu", "<VTKFile/>".getBytes(StandardCharsets.UTF_8))
                .with("z20/L01_z20.glb", GlbFixtures.valid((byte) 4, (byte) 5, (byte) 6))
                .with("model_combined.glb", GlbFixtures.valid((byte) 7, (byte) 8, (byte) 9));
    }

    // ------------------------------------------------------------------
    // 错误样本
    // ------------------------------------------------------------------

    public static SyntheticPackage missingShell(SyntheticPackage base) {
        return base.without("shells/L01_shell.glb");
    }

    public static SyntheticPackage corruptedRender(SyntheticPackage base) {
        byte[] broken = GlbFixtures.truncated(GlbFixtures.valid((byte) 1, (byte) 2, (byte) 3));
        return base.with("L01.glb", broken);
    }

    public static SyntheticPackage withCatalog(byte[] catalogBytes) {
        LinkedHashMap<String, byte[]> files = new LinkedHashMap<>();
        files.put(CATALOG, catalogBytes);
        files.put("L01.glb", GlbFixtures.valid((byte) 1, (byte) 2, (byte) 3));
        files.put("shells/L01_shell.glb", GlbFixtures.valid((byte) 1, (byte) 2, (byte) 3));
        return new SyntheticPackage(files);
    }

    public static byte[] catalog(List<LayerSpec> layers, String variant) {
        ObjectNode root = JSON.createObjectNode();
        root.put("schema_version", "1.0");
        root.put("variant", variant);
        ArrayNode layerArray = root.putArray("layers");
        for (LayerSpec layer : layers) {
            ObjectNode node = layerArray.addObject();
            node.put("code", layer.code());
            node.put("index", layer.index());
            node.put("name_cn", layer.name());
            node.put("kind", layer.kind());
            node.put("color_hex", layer.colorHex());
            node.putObject("glb").put("path", layer.renderPath());
            node.putObject("shell_glb").put("path", layer.shellPath());
        }
        ObjectNode origin = root.putObject("origin_restore");
        origin.put("x_origin_m", ORIGIN_X);
        origin.put("y_origin_m", ORIGIN_Y);
        origin.put("z_origin_m", ORIGIN_Z);
        origin.putObject("display_recommendation").put("z_scale", 20.0d);
        try {
            return JSON.writeValueAsBytes(root);
        } catch (Exception e) {
            throw new IllegalStateException("构造测试 catalog 失败", e);
        }
    }

    public static byte[] catalog(ObjectNode root) {
        try {
            return JSON.writeValueAsBytes(root);
        } catch (Exception e) {
            throw new IllegalStateException("构造测试 catalog 失败", e);
        }
    }

    public static ObjectNode parseCatalog(byte[] bytes) {
        try {
            return (ObjectNode) JSON.readTree(bytes);
        } catch (Exception e) {
            throw new IllegalStateException("解析测试 catalog 失败", e);
        }
    }

    public static byte[] zip(Map<String, byte[]> files) {
        try {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            try (ZipOutputStream zip = new ZipOutputStream(out, StandardCharsets.UTF_8)) {
                for (Map.Entry<String, byte[]> entry : files.entrySet()) {
                    zip.putNextEntry(new ZipEntry(entry.getKey()));
                    zip.write(entry.getValue());
                    zip.closeEntry();
                }
            }
            return out.toByteArray();
        } catch (IOException e) {
            throw new IllegalStateException("构造测试 ZIP 失败", e);
        }
    }
}
