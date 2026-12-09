package com.geomine3d.support;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import java.io.ByteArrayOutputStream;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;

/**
 * 测试用最小 GLB 构造器。
 *
 * <p>生成与正式包同构的 GLB：Z-up 局部米制、无节点变换、单 indexed TRIANGLES、
 * POSITION float32 VEC3 + COLOR_0 normalized ubyte4 + indices uint32。
 * 通过修改 JSON/BIN 构造截断、越界索引、未支持 accessor、节点变换等错误样本。</p>
 */
public final class GlbFixtures {

    private static final ObjectMapper JSON = new ObjectMapper();

    private static final int HEADER = 12;

    private GlbFixtures() {
    }

    /** 合法三角形 GLB；颜色参与内容寻址，可用来构造不同版本的包。 */
    public static byte[] valid(byte r, byte g, byte b) {
        return build(baseJson(), baseBin(r, g, b, new int[]{0, 1, 2}));
    }

    public static byte[] validWithIndices(int[] indices) {
        return build(baseJson(), baseBin((byte) 1, (byte) 2, (byte) 3, indices));
    }

    public static byte[] truncated(byte[] glb) {
        return Arrays.copyOf(glb, glb.length - 10);
    }

    public static byte[] badMagic(byte[] glb) {
        byte[] copy = glb.clone();
        copy[0] = 'X';
        return copy;
    }

    public static byte[] indexOutOfBounds() {
        return build(baseJson(), baseBin((byte) 1, (byte) 2, (byte) 3, new int[]{0, 1, 99}));
    }

    public static byte[] unsupportedPositionType() {
        ObjectNode json = baseJson();
        ((ObjectNode) json.get("accessors").get(1)).put("componentType", 5122);
        return build(json, baseBin((byte) 1, (byte) 2, (byte) 3, new int[]{0, 1, 2}));
    }

    public static byte[] unsupportedIndexType() {
        ObjectNode json = baseJson();
        ((ObjectNode) json.get("accessors").get(0)).put("componentType", 5123);
        return build(json, baseBin((byte) 1, (byte) 2, (byte) 3, new int[]{0, 1, 2}));
    }

    public static byte[] colorCountMismatch() {
        ObjectNode json = baseJson();
        ((ObjectNode) json.get("accessors").get(2)).put("count", 2);
        return build(json, baseBin((byte) 1, (byte) 2, (byte) 3, new int[]{0, 1, 2}));
    }

    public static byte[] emptyIndices() {
        ObjectNode json = baseJson();
        ((ObjectNode) json.get("accessors").get(0)).put("count", 0);
        return build(json, baseBin((byte) 1, (byte) 2, (byte) 3, new int[]{0, 1, 2}));
    }

    public static byte[] nodeTransform() {
        ObjectNode json = baseJson();
        ObjectNode geometry = (ObjectNode) json.get("nodes").get(1);
        geometry.putArray("translation").add(1).add(2).add(3);
        return build(json, baseBin((byte) 1, (byte) 2, (byte) 3, new int[]{0, 1, 2}));
    }

    public static byte[] nonIndexed() {
        ObjectNode json = baseJson();
        ((ObjectNode) json.get("meshes").get(0).get("primitives").get(0)).remove("indices");
        return build(json, baseBin((byte) 1, (byte) 2, (byte) 3, new int[]{0, 1, 2}));
    }

    public static byte[] dracoExtension() {
        ObjectNode json = baseJson();
        json.putArray("extensionsUsed").add("KHR_draco_mesh_compression");
        json.putArray("extensionsRequired").add("KHR_draco_mesh_compression");
        return build(json, baseBin((byte) 1, (byte) 2, (byte) 3, new int[]{0, 1, 2}));
    }

    public static byte[] externalBuffer() {
        ObjectNode json = baseJson();
        ((ObjectNode) json.get("buffers").get(0)).put("uri", "geometry.bin");
        return build(json, baseBin((byte) 1, (byte) 2, (byte) 3, new int[]{0, 1, 2}));
    }

    public static byte[] sparseAccessor() {
        ObjectNode json = baseJson();
        ObjectNode position = (ObjectNode) json.get("accessors").get(1);
        position.putObject("sparse").put("count", 1);
        return build(json, baseBin((byte) 1, (byte) 2, (byte) 3, new int[]{0, 1, 2}));
    }

    public static byte[] extraAttribute() {
        ObjectNode json = baseJson();
        ObjectNode attributes = (ObjectNode) json.get("meshes").get(0)
                .get("primitives").get(0).get("attributes");
        attributes.put("NORMAL", 1);
        return build(json, baseBin((byte) 1, (byte) 2, (byte) 3, new int[]{0, 1, 2}));
    }

    // ------------------------------------------------------------------
    // 组装
    // ------------------------------------------------------------------

    private static ObjectNode baseJson() {
        ObjectNode root = JSON.createObjectNode();
        root.putObject("asset").put("version", "2.0").put("generator", "geomine3d-test");
        root.put("scene", 0);
        root.putArray("scenes").addObject().putArray("nodes").add(0);
        ArrayNode nodes = root.putArray("nodes");
        nodes.addObject().put("name", "world").putArray("children").add(1);
        nodes.addObject().put("name", "geometry_0").put("mesh", 0);

        ObjectNode primitive = root.putArray("meshes").addObject()
                .put("name", "geometry_0")
                .putArray("primitives").addObject();
        primitive.put("mode", 4);
        primitive.put("indices", 0);
        ObjectNode attributes = primitive.putObject("attributes");
        attributes.put("POSITION", 1);
        attributes.put("COLOR_0", 2);

        root.putArray("buffers").addObject().put("byteLength", 60);

        ArrayNode views = root.putArray("bufferViews");
        views.addObject().put("buffer", 0).put("byteOffset", 0).put("byteLength", 12);
        views.addObject().put("buffer", 0).put("byteOffset", 12).put("byteLength", 36);
        views.addObject().put("buffer", 0).put("byteOffset", 48).put("byteLength", 12);

        ArrayNode accessors = root.putArray("accessors");
        ObjectNode indexAccessor = accessors.addObject();
        indexAccessor.put("bufferView", 0).put("componentType", 5125)
                .put("count", 3).put("type", "SCALAR");
        indexAccessor.putArray("min").add(0);
        indexAccessor.putArray("max").add(2);

        ObjectNode positionAccessor = accessors.addObject();
        positionAccessor.put("bufferView", 1).put("componentType", 5126)
                .put("count", 3).put("type", "VEC3");
        positionAccessor.putArray("min").add(0).add(0).add(0);
        positionAccessor.putArray("max").add(1).add(1).add(0);

        ObjectNode colorAccessor = accessors.addObject();
        colorAccessor.put("bufferView", 2).put("componentType", 5121)
                .put("normalized", true).put("count", 3).put("type", "VEC4");
        colorAccessor.putArray("min").add(0).add(0).add(0).add(255);
        colorAccessor.putArray("max").add(255).add(255).add(255).add(255);
        return root;
    }

    private static byte[] baseBin(byte r, byte g, byte b, int[] indices) {
        ByteBuffer bin = ByteBuffer.allocate(60).order(ByteOrder.LITTLE_ENDIAN);
        for (int index : indices) {
            bin.putInt(index);
        }
        float[] positions = {0f, 0f, 0f, 1f, 0f, 0f, 0f, 1f, 0f};
        for (float value : positions) {
            bin.putFloat(value);
        }
        for (int i = 0; i < 3; i++) {
            bin.put(r).put(g).put(b).put((byte) 255);
        }
        return bin.array();
    }

    private static byte[] build(ObjectNode json, byte[] bin) {
        try {
            byte[] jsonBytes = JSON.writeValueAsBytes(json);
            int jsonPadding = (4 - (jsonBytes.length % 4)) % 4;
            byte[] jsonPadded = Arrays.copyOf(jsonBytes, jsonBytes.length + jsonPadding);
            for (int i = jsonBytes.length; i < jsonPadded.length; i++) {
                jsonPadded[i] = ' ';
            }
            int binPadding = (4 - (bin.length % 4)) % 4;
            byte[] binPadded = Arrays.copyOf(bin, bin.length + binPadding);

            int total = HEADER + 8 + jsonPadded.length + 8 + binPadded.length;
            ByteBuffer glb = ByteBuffer.allocate(total).order(ByteOrder.LITTLE_ENDIAN);
            glb.putInt(0x46546C67);
            glb.putInt(2);
            glb.putInt(total);
            glb.putInt(jsonPadded.length);
            glb.putInt(0x4E4F534A);
            glb.put(jsonPadded);
            glb.putInt(binPadded.length);
            glb.putInt(0x004E4942);
            glb.put(binPadded);
            return glb.array();
        } catch (Exception e) {
            throw new IllegalStateException("构造测试 GLB 失败", e);
        }
    }

    /** 便于测试中直接读取 JSON chunk 做断言。 */
    public static JsonNode jsonChunk(byte[] glb) {
        try {
            ByteBuffer buffer = ByteBuffer.wrap(glb).order(ByteOrder.LITTLE_ENDIAN);
            buffer.position(12);
            int length = buffer.getInt();
            buffer.getInt();
            byte[] json = new byte[length];
            buffer.get(json);
            return JSON.readTree(new String(json, StandardCharsets.UTF_8).trim());
        } catch (Exception e) {
            throw new IllegalStateException("读取测试 GLB JSON 失败", e);
        }
    }

    public static ByteArrayOutputStream emptyStream() {
        return new ByteArrayOutputStream();
    }
}
