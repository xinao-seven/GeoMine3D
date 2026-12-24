package com.geomine3d.geometry.glb;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.geomine3d.common.domain.DomainException;
import com.geomine3d.common.domain.ErrorCode;
import com.geomine3d.common.domain.FieldIssue;

import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.channels.FileChannel;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import java.util.ArrayList;
import java.util.List;

/**
 * 最小 GLB 2.0 解析器（BREAKDOWN §3.1）。
 *
 * <p>只支持 12-04 正式包使用的 accessor 组合：</p>
 * <ul>
 *   <li>{@code POSITION = float32 VEC3}</li>
 *   <li>{@code COLOR_0 = normalized unsigned byte VEC4}</li>
 *   <li>{@code indices = unsigned int SCALAR}，primitive 必须是 indexed TRIANGLES（mode=4）</li>
 * </ul>
 *
 * <p>节点不允许任何变换；不支持外部 URI、Draco/meshopt/量化扩展、sparse accessor、
 * morph target、非索引或非三角形 primitive。其它组合统一返回 {@code GLB_UNSUPPORTED}，
 * 并携带对象编码、JSON 字段路径与包内相对路径，便于业主/前端逐项定位。</p>
 *
 * <p><b>内存边界：</b>{@link #validate(Path, GlbSource)} 以固定大小缓冲区流式读取
 * 顶点与索引，只保留计数和包围盒；{@link #read(Path, GlbSource)} 才把数组整体载入，
 * 供 W3 求交使用。这样导入 4 GB 级交付包时不会因为单个大 GLB 把堆打满。</p>
 *
 * <p><b>坐标约定：</b>输出的三角形仍是 GLB 内的 Z-up 局部米制坐标，float32 读入后
 * 立即提升为 double。项目原点、Y-up 与 20× 显示倍率都不在本层处理。</p>
 */
public final class GlbReader {

    private static final ObjectMapper JSON = new ObjectMapper();

    private static final int GLB_MAGIC = 0x46546C67;      // "glTF"
    private static final int CHUNK_JSON = 0x4E4F534A;      // "JSON"
    private static final int CHUNK_BIN = 0x004E4942;       // "BIN\0"

    private static final int COMPONENT_FLOAT = 5126;
    private static final int COMPONENT_UNSIGNED_BYTE = 5121;
    private static final int COMPONENT_UNSIGNED_INT = 5125;

    private static final int MODE_TRIANGLES = 4;

    /** JSON chunk 上限；正式包约 1 KB，这里给足余量同时防止畸形包撑爆内存。 */
    private static final long MAX_JSON_CHUNK_BYTES = 64L * 1024 * 1024;
    /** 流式读取时每批最大的元素数。 */
    private static final int STREAM_BATCH_ELEMENTS = 8192;
    /** 流式读取每批最多占用的字节数，避免异常大的 byteStride 导致一次分配过大。 */
    private static final int STREAM_BATCH_BYTES = 4 * 1024 * 1024;
    /** 单个 GLB 可整体载入内存的索引上限（仅 read() 使用）。 */
    private static final long MAX_MATERIALIZED_INDICES = 120_000_000L;

    private GlbReader() {
    }

    // ------------------------------------------------------------------
    // 对外入口
    // ------------------------------------------------------------------

    /**
     * 流式校验一个 GLB，返回顶点/三角形计数与包围盒。
     * 导入链路使用该方法，不保留大数组。
     */
    public static GlbSummary validate(Path file, GlbSource source) {
        try (Container container = Container.open(file, source)) {
            Stats stats = inspect(container, source, false);
            return new GlbSummary(source, stats.vertexCount, stats.triangleCount,
                    stats.primitiveCount, stats.min, stats.max);
        } catch (IOException e) {
            throw parseError(source, "GLB 文件读取失败：" + e.getMessage());
        }
    }

    /**
     * 完整解析为三角形数组，供 W3 剖面求交复用。
     * 索引规模超过 {@link #MAX_MATERIALIZED_INDICES} 时拒绝，避免无界内存。
     */
    public static GlbMesh read(Path file, GlbSource source) {
        try (Container container = Container.open(file, source)) {
            InspectResult result = inspectDetailed(container, source, true);
            return new GlbMesh(source, result.primitives);
        } catch (IOException e) {
            throw parseError(source, "GLB 文件读取失败：" + e.getMessage());
        }
    }

    // ------------------------------------------------------------------
    // 容器解析
    // ------------------------------------------------------------------

    private static final class Container implements AutoCloseable {
        final JsonNode json;
        final FileChannel channel;
        final long binOffset;
        final long binLength;

        private Container(JsonNode json, FileChannel channel, long binOffset, long binLength) {
            this.json = json;
            this.channel = channel;
            this.binOffset = binOffset;
            this.binLength = binLength;
        }

        static Container open(Path file, GlbSource source) throws IOException {
            long fileSize = java.nio.file.Files.size(file);
            FileChannel channel = FileChannel.open(file, StandardOpenOption.READ);
            try {
                if (fileSize < 20) {
                    throw parseError(source, "GLB 文件过短：" + fileSize + " 字节");
                }
                // GLB 头与 chunk 头均按 glTF 规范使用 little-endian；不能沿用
                // ByteBuffer 默认的大端序，否则所有正式文件都会被误报为错误魔数。
                ByteBuffer header = readBytesBuffer(channel, 12, 0).order(ByteOrder.LITTLE_ENDIAN);
                int magic = header.getInt(0);
                int version = header.getInt(4);
                long declaredLength = Integer.toUnsignedLong(header.getInt(8));
                if (magic != GLB_MAGIC) {
                    throw parseError(source, "GLB 魔数不是 glTF");
                }
                if (version != 2) {
                    throw unsupported(source, "asset.version", "GLB 2.0", version,
                            "GLB_VERSION_UNSUPPORTED");
                }
                if (declaredLength != fileSize) {
                    throw parseError(source, "GLB 头部长度 " + declaredLength
                            + " 与文件大小 " + fileSize + " 不一致");
                }
                if (declaredLength % 4 != 0) {
                    throw parseError(source, "GLB 总长度必须 4 字节对齐");
                }

                JsonNode jsonChunk = null;
                long binOffset = -1;
                long binLength = -1;
                long position = 12;
                boolean firstChunk = true;
                while (position < declaredLength) {
                    if (declaredLength - position < 8) {
                        throw parseError(source, "GLB chunk 头被截断");
                    }
                    ByteBuffer chunkHeader = readBytesBuffer(channel, 8, position).order(ByteOrder.LITTLE_ENDIAN);
                    long chunkLength = Integer.toUnsignedLong(chunkHeader.getInt(0));
                    int chunkType = chunkHeader.getInt(4);
                    long dataOffset = position + 8;
                    if (chunkLength % 4 != 0) {
                        throw parseError(source, "GLB chunk 长度必须 4 字节对齐");
                    }
                    if (dataOffset + chunkLength > declaredLength) {
                        throw parseError(source, "GLB chunk 越界：offset=" + dataOffset
                                + ", length=" + chunkLength);
                    }
                    if (firstChunk && chunkType != CHUNK_JSON) {
                        throw parseError(source, "GLB 第一个 chunk 必须是 JSON");
                    }
                    firstChunk = false;
                    if (chunkType == CHUNK_JSON) {
                        if (jsonChunk != null) {
                            throw parseError(source, "GLB 包含多个 JSON chunk");
                        }
                        if (chunkLength > MAX_JSON_CHUNK_BYTES) {
                            throw unsupported(source, "chunks[JSON]", "<= "
                                            + MAX_JSON_CHUNK_BYTES + " bytes",
                                    chunkLength, "JSON_CHUNK_TOO_LARGE");
                        }
                        jsonChunk = parseJson(readBytes(channel, dataOffset, (int) chunkLength), source);
                    } else if (chunkType == CHUNK_BIN) {
                        if (binOffset >= 0) {
                            throw parseError(source, "GLB 包含多个 BIN chunk");
                        }
                        binOffset = dataOffset;
                        binLength = chunkLength;
                    }
                    // 未知 chunk 按 glTF 规范可忽略，但仍校验其长度边界
                    position = dataOffset + chunkLength;
                }
                if (jsonChunk == null) {
                    throw parseError(source, "GLB 缺少 JSON chunk");
                }
                if (binOffset < 0) {
                    throw parseError(source, "GLB 缺少内嵌 BIN chunk（不支持外部 buffer URI）");
                }
                validateContainer(jsonChunk, binLength, source);
                return new Container(jsonChunk, channel, binOffset, binLength);
            } catch (RuntimeException | IOException e) {
                channel.close();
                throw e;
            }
        }

        @Override
        public void close() throws IOException {
            channel.close();
        }
    }

    /** 校验 asset / 扩展 / buffers / bufferViews。 */
    private static void validateContainer(JsonNode json, long binLength, GlbSource source) {
        JsonNode asset = json.get("asset");
        if (asset == null || !asset.isObject()) {
            throw parseError(source, "缺少 asset 对象");
        }
        if (!"2.0".equals(asset.path("version").asText(null))) {
            throw unsupported(source, "asset.version", "2.0",
                    asset.path("version").asText(null), "GLB_VERSION_UNSUPPORTED");
        }

        JsonNode required = json.get("extensionsRequired");
        if (required != null && required.isArray() && !required.isEmpty()) {
            throw unsupported(source, "extensionsRequired", "[]", required.toString(),
                    "REQUIRED_EXTENSION_UNSUPPORTED");
        }
        JsonNode used = json.get("extensionsUsed");
        if (used != null && used.isArray()) {
            for (JsonNode extension : used) {
                String name = extension.asText("");
                if (name.contains("draco") || name.contains("meshopt")
                        || name.contains("quantization") || name.contains("mesh_gpu_instancing")) {
                    throw unsupported(source, "extensionsUsed", "无几何扩展", name,
                            "GEOMETRY_EXTENSION_UNSUPPORTED");
                }
            }
        }

        JsonNode buffers = json.get("buffers");
        if (buffers == null || !buffers.isArray() || buffers.size() != 1) {
            throw parseError(source, "buffers 必须恰好包含一个内嵌 buffer");
        }
        JsonNode buffer = buffers.get(0);
        if (buffer.has("uri")) {
            throw unsupported(source, "buffers[0].uri", "内嵌 BIN（无 uri）",
                    buffer.get("uri").asText(), "EXTERNAL_BUFFER_UNSUPPORTED");
        }
        long byteLength = requireLong(buffer, "byteLength", "buffers[0].byteLength", source);
        if (byteLength <= 0) {
            throw parseError(source, "buffers[0].byteLength 必须大于 0");
        }
        if (byteLength > binLength || binLength - byteLength >= 4) {
            throw parseError(source, "buffers[0].byteLength=" + byteLength
                    + " 与 BIN chunk 长度 " + binLength + " 不一致");
        }

        JsonNode views = json.get("bufferViews");
        if (views == null || !views.isArray() || views.isEmpty()) {
            throw parseError(source, "bufferViews 不能为空");
        }
        for (int i = 0; i < views.size(); i++) {
            JsonNode view = views.get(i);
            String field = "bufferViews[" + i + "]";
            int bufferIndex = requireInt(view, "buffer", field + ".buffer", source);
            if (bufferIndex != 0) {
                throw unsupported(source, field + ".buffer", 0, bufferIndex,
                        "EXTERNAL_BUFFER_UNSUPPORTED");
            }
            long offset = optionalLong(view, "byteOffset", 0L, field + ".byteOffset", source);
            long length = requireLong(view, "byteLength", field + ".byteLength", source);
            if (offset < 0 || length <= 0 || offset + length > byteLength) {
                throw parseError(source, field + " 越界：offset=" + offset + ", length=" + length);
            }
            if (view.has("byteStride")) {
                long stride = requireLong(view, "byteStride", field + ".byteStride", source);
                if (stride <= 0 || stride % 4 != 0) {
                    throw parseError(source, field + ".byteStride 必须是正的 4 的倍数");
                }
            }
        }
    }

    // ------------------------------------------------------------------
    // 场景遍历与 primitive 校验
    // ------------------------------------------------------------------

    private record InspectResult(List<GlbPrimitive> primitives, Stats stats) {
    }

    private static final class Stats {
        long vertexCount;
        long triangleCount;
        int primitiveCount;
        double[] min;
        double[] max;

        void include(double[] localMin, double[] localMax, long vertices, long triangles) {
            vertexCount += vertices;
            triangleCount += triangles;
            primitiveCount++;
            if (min == null) {
                min = new double[]{localMin[0], localMin[1], localMin[2]};
                max = new double[]{localMax[0], localMax[1], localMax[2]};
            } else {
                for (int i = 0; i < 3; i++) {
                    min[i] = Math.min(min[i], localMin[i]);
                    max[i] = Math.max(max[i], localMax[i]);
                }
            }
        }
    }

    private static Stats inspect(Container container, GlbSource source, boolean materialize) {
        return inspectDetailed(container, source, materialize).stats;
    }

    private static InspectResult inspectDetailed(Container container, GlbSource source,
                                                 boolean materialize) {
        Stats stats = new Stats();
        List<GlbPrimitive> primitives = new ArrayList<>();
        JsonNode scenes = container.json.get("scenes");
        if (scenes == null || !scenes.isArray() || scenes.isEmpty()) {
            throw parseError(source, "缺少 scenes");
        }
        int sceneIndex = container.json.has("scene")
                ? requireInt(container.json, "scene", "scene", source) : 0;
        if (sceneIndex < 0 || sceneIndex >= scenes.size()) {
            throw parseError(source, "scene 索引越界：" + sceneIndex);
        }
        JsonNode rootNodes = scenes.get(sceneIndex).get("nodes");
        if (rootNodes == null || !rootNodes.isArray() || rootNodes.isEmpty()) {
            throw parseError(source, "scene[" + sceneIndex + "].nodes 不能为空");
        }
        for (JsonNode node : rootNodes) {
            walkNode(container, node, source, stats, primitives, materialize, "scene.nodes");
        }
        if (stats.primitiveCount == 0) {
            throw parseError(source, "场景中没有可读取的 mesh primitive");
        }
        return new InspectResult(primitives, stats);
    }

    private static void walkNode(Container container, JsonNode nodeRef, GlbSource source, Stats stats,
                                 List<GlbPrimitive> primitives, boolean materialize, String field) {
        if (nodeRef == null || !nodeRef.isIntegralNumber()) {
            throw parseError(source, field + " 必须是节点索引");
        }
        int index = nodeRef.asInt();
        JsonNode nodes = container.json.get("nodes");
        if (nodes == null || !nodes.isArray() || index < 0 || index >= nodes.size()) {
            throw parseError(source, field + " 节点索引越界：" + index);
        }
        JsonNode node = nodes.get(index);
        String nodeField = "nodes[" + index + "]";
        // 正式包八个壳均为无变换节点；任何变换都会让局部坐标不再等同于文件坐标。
        for (String transform : List.of("matrix", "translation", "rotation", "scale")) {
            if (node.has(transform)) {
                throw unsupported(source, nodeField + "." + transform, "无节点变换",
                        node.get(transform).toString(), "NODE_TRANSFORM_UNSUPPORTED");
            }
        }
        if (node.has("skin")) {
            throw unsupported(source, nodeField + ".skin", "无蒙皮", node.get("skin").asInt(),
                    "SKINNED_MESH_UNSUPPORTED");
        }
        if (node.has("extensions")) {
            throw unsupported(source, nodeField + ".extensions", "无节点扩展",
                    node.get("extensions").toString(), "NODE_EXTENSION_UNSUPPORTED");
        }
        if (node.has("mesh")) {
            int meshIndex = requireInt(node, "mesh", nodeField + ".mesh", source);
            processMesh(container, meshIndex, source, stats, primitives, materialize);
        }
        JsonNode children = node.get("children");
        if (children != null && children.isArray()) {
            for (JsonNode child : children) {
                walkNode(container, child, source, stats, primitives, materialize,
                        nodeField + ".children");
            }
        }
    }

    private static void processMesh(Container container, int meshIndex, GlbSource source, Stats stats,
                                    List<GlbPrimitive> primitives, boolean materialize) {
        JsonNode meshes = container.json.get("meshes");
        if (meshes == null || !meshes.isArray() || meshIndex < 0 || meshIndex >= meshes.size()) {
            throw parseError(source, "mesh 索引越界：" + meshIndex);
        }
        JsonNode mesh = meshes.get(meshIndex);
        JsonNode primitivesNode = mesh.get("primitives");
        if (primitivesNode == null || !primitivesNode.isArray() || primitivesNode.isEmpty()) {
            throw parseError(source, "meshes[" + meshIndex + "].primitives 不能为空");
        }
        for (int p = 0; p < primitivesNode.size(); p++) {
            JsonNode primitive = primitivesNode.get(p);
            String field = "meshes[" + meshIndex + "].primitives[" + p + "]";
            int mode = primitive.has("mode")
                    ? requireInt(primitive, "mode", field + ".mode", source) : MODE_TRIANGLES;
            if (mode != MODE_TRIANGLES) {
                throw unsupported(source, field + ".mode", MODE_TRIANGLES, mode,
                        "PRIMITIVE_MODE_UNSUPPORTED");
            }
            if (primitive.has("extensions")) {
                throw unsupported(source, field + ".extensions", "无 primitive 扩展",
                        primitive.get("extensions").toString(), "PRIMITIVE_EXTENSION_UNSUPPORTED");
            }
            if (primitive.has("targets")) {
                throw unsupported(source, field + ".targets", "无 morph target",
                        "present", "MORPH_TARGET_UNSUPPORTED");
            }
            if (!primitive.has("indices")) {
                throw unsupported(source, field + ".indices", "indexed TRIANGLES",
                        null, "NON_INDEXED_UNSUPPORTED");
            }

            JsonNode attributes = primitive.get("attributes");
            if (attributes == null || !attributes.isObject()) {
                throw parseError(source, field + ".attributes 不能为空");
            }
            // 只接受正式包的两个属性；NORMAL/TEXCOORD 等一律视为超出最小解析器范围。
            var names = attributes.fieldNames();
            while (names.hasNext()) {
                String name = names.next();
                if (!"POSITION".equals(name) && !"COLOR_0".equals(name)) {
                    throw unsupported(source, field + ".attributes." + name, "POSITION/COLOR_0",
                            name, "ATTRIBUTE_UNSUPPORTED");
                }
            }
            if (!attributes.has("POSITION")) {
                throw parseError(source, field + ".attributes 缺少 POSITION");
            }

            Accessor position = accessor(container.json, attributes.get("POSITION"), source,
                    field + ".attributes.POSITION");
            requirePositionAccessor(position, source, field + ".attributes.POSITION");

            if (attributes.has("COLOR_0")) {
                Accessor color = accessor(container.json, attributes.get("COLOR_0"), source,
                        field + ".attributes.COLOR_0");
                requireColorAccessor(color, position.count, source, field + ".attributes.COLOR_0");
            }

            Accessor indices = accessor(container.json, primitive.get("indices"), source,
                    field + ".indices");
            requireIndexAccessor(indices, source, field + ".indices");

            if (position.count <= 0) {
                throw parseError(source, "GLB 顶点为空", field + ".attributes.POSITION.count",
                        "> 0", position.count, "EMPTY_GEOMETRY");
            }
            if (indices.count <= 0) {
                throw parseError(source, "GLB 索引为空", field + ".indices.count",
                        "> 0", indices.count, "EMPTY_INDICES");
            }
            if (indices.count % 3 != 0) {
                throw parseError(source, "索引数量必须是 3 的倍数", field + ".indices.count",
                        "3 的倍数", indices.count, "INDEX_COUNT_INVALID");
            }

            double[] bounds = validatePositions(container, position, source, field);
            validateIndices(container, indices, position.count, source, field);

            if (materialize) {
                if (indices.count > MAX_MATERIALIZED_INDICES) {
                    throw unsupported(source, field + ".indices.count", "<= "
                                    + MAX_MATERIALIZED_INDICES, indices.count,
                            "GEOMETRY_TOO_LARGE_TO_MATERIALIZE");
                }
                double[] positions = readPositions(container, position, source, field);
                int[] triangleIndices = readIndices(container, indices, source, field);
                primitives.add(new GlbPrimitive(positions, triangleIndices,
                        new double[]{bounds[0], bounds[1], bounds[2]},
                        new double[]{bounds[3], bounds[4], bounds[5]}));
            }
            stats.include(
                    new double[]{bounds[0], bounds[1], bounds[2]},
                    new double[]{bounds[3], bounds[4], bounds[5]},
                    position.count, indices.count / 3);
        }
    }

    private record Accessor(int bufferViewIndex, long byteOffset, long count,
                            int componentType, String type, boolean normalized,
                            int elementSize, int componentSize) {
    }

    private static Accessor accessor(JsonNode json, JsonNode accessorRef, GlbSource source,
                                     String field) {
        if (accessorRef == null || !accessorRef.isIntegralNumber()) {
            throw parseError(source, field + " 必须是 accessor 索引");
        }
        int index = accessorRef.asInt();
        JsonNode accessors = json.get("accessors");
        if (accessors == null || !accessors.isArray() || index < 0 || index >= accessors.size()) {
            throw parseError(source, field + " accessor 索引越界：" + index);
        }
        JsonNode node = accessors.get(index);
        String accessorField = "accessors[" + index + "]";
        if (node.has("sparse")) {
            throw unsupported(source, accessorField + ".sparse", "无 sparse accessor",
                    "present", "SPARSE_ACCESSOR_UNSUPPORTED");
        }
        if (!node.has("bufferView")) {
            throw parseError(source, accessorField + ".bufferView 缺失");
        }
        int bufferViewIndex = requireInt(node, "bufferView", accessorField + ".bufferView", source);
        long byteOffset = optionalLong(node, "byteOffset", 0L, accessorField + ".byteOffset", source);
        long count = requireLong(node, "count", accessorField + ".count", source);
        if (byteOffset < 0 || count < 0) {
            throw parseError(source, accessorField + " 的 byteOffset/count 不能为负");
        }
        int componentType = requireInt(node, "componentType",
                accessorField + ".componentType", source);
        String type = requireText(node, "type", accessorField + ".type", source);
        boolean normalized = node.has("normalized") && node.get("normalized").asBoolean(false);
        int[] sizes = componentAndElementSize(componentType, type, source, accessorField);
        return new Accessor(bufferViewIndex, byteOffset, count, componentType, type,
                normalized, sizes[1], sizes[0]);
    }

    private static int[] componentAndElementSize(int componentType, String type,
                                                 GlbSource source, String field) {
        int componentSize = switch (componentType) {
            case 5120, 5121 -> 1; // BYTE / UNSIGNED_BYTE
            case 5122, 5123 -> 2; // SHORT / UNSIGNED_SHORT
            case 5125, 5126 -> 4; // UNSIGNED_INT / FLOAT
            default -> throw unsupported(source, field + ".componentType",
                    "5121/5125/5126", componentType, "COMPONENT_TYPE_UNSUPPORTED");
        };
        int components = switch (type) {
            case "SCALAR" -> 1;
            case "VEC2" -> 2;
            case "VEC3" -> 3;
            case "VEC4" -> 4;
            case "MAT2" -> 4;
            case "MAT3" -> 9;
            case "MAT4" -> 16;
            default -> throw unsupported(source, field + ".type", "SCALAR/VEC3/VEC4",
                    type, "ACCESSOR_TYPE_UNSUPPORTED");
        };
        return new int[]{componentSize, componentSize * components};
    }

    private static void requirePositionAccessor(Accessor accessor, GlbSource source, String field) {
        if (accessor.componentType != COMPONENT_FLOAT || !"VEC3".equals(accessor.type)
                || accessor.normalized) {
            throw unsupported(source, field, "POSITION float32 VEC3",
                    accessor.componentType + "/" + accessor.type, "POSITION_ACCESSOR_UNSUPPORTED");
        }
    }

    private static void requireColorAccessor(Accessor accessor, long vertexCount,
                                              GlbSource source, String field) {
        if (accessor.componentType != COMPONENT_UNSIGNED_BYTE || !"VEC4".equals(accessor.type)
                || !accessor.normalized) {
            throw unsupported(source, field, "COLOR_0 normalized ubyte4 VEC4",
                    accessor.componentType + "/" + accessor.type,
                    "COLOR_ACCESSOR_UNSUPPORTED");
        }
        if (accessor.count != vertexCount) {
            throw parseError(source, "COLOR_0 数量与顶点数量不一致", field + ".count",
                    vertexCount, accessor.count, "COLOR_COUNT_MISMATCH");
        }
    }

    private static void requireIndexAccessor(Accessor accessor, GlbSource source, String field) {
        if (accessor.componentType != COMPONENT_UNSIGNED_INT || !"SCALAR".equals(accessor.type)) {
            throw unsupported(source, field, "indices uint32 SCALAR",
                    accessor.componentType + "/" + accessor.type, "INDEX_ACCESSOR_UNSUPPORTED");
        }
    }

    // ------------------------------------------------------------------
    // bufferView 定位与流式读取
    // ------------------------------------------------------------------

    private record Slice(long absoluteOffset, long stride, long elementSize) {
    }

    private static Slice slice(Container container, Accessor accessor, GlbSource source,
                               String field) {
        JsonNode view = container.json.get("bufferViews").get(accessor.bufferViewIndex);
        String viewField = "bufferViews[" + accessor.bufferViewIndex + "]";
        long viewOffset = optionalLong(view, "byteOffset", 0L, viewField + ".byteOffset", source);
        long viewLength = requireLong(view, "byteLength", viewField + ".byteLength", source);
        long stride = view.has("byteStride")
                ? requireLong(view, "byteStride", viewField + ".byteStride", source)
                : accessor.elementSize;
        if (stride < accessor.elementSize) {
            throw parseError(source, field + " 的 byteStride 小于元素大小");
        }
        long absoluteWithinView = Math.addExact(viewOffset, accessor.byteOffset);
        if (accessor.count > 0) {
            long lastByte;
            try {
                lastByte = Math.addExact(absoluteWithinView,
                        Math.addExact(Math.multiplyExact(accessor.count - 1, stride),
                                accessor.elementSize));
            } catch (ArithmeticException e) {
                throw parseError(source, field + " 的偏移计算溢出");
            }
            if (lastByte > viewOffset + viewLength) {
                throw parseError(source, field + " 越界：需要读到 " + lastByte
                        + "，bufferView 只到 " + (viewOffset + viewLength));
            }
        }
        if (absoluteWithinView % accessor.componentSize != 0) {
            throw parseError(source, field + " 的绝对偏移未按 componentType 对齐");
        }
        long absoluteOffset = Math.addExact(container.binOffset, absoluteWithinView);
        return new Slice(absoluteOffset, stride, accessor.elementSize);
    }

    private static double[] validatePositions(Container container, Accessor accessor,
                                               GlbSource source, String field) {
        Slice slice = slice(container, accessor, source, field + ".attributes.POSITION");
        double minX = Double.POSITIVE_INFINITY, minY = Double.POSITIVE_INFINITY,
                minZ = Double.POSITIVE_INFINITY;
        double maxX = Double.NEGATIVE_INFINITY, maxY = Double.NEGATIVE_INFINITY,
                maxZ = Double.NEGATIVE_INFINITY;
        try {
            long remaining = accessor.count;
            long elementIndex = 0;
            while (remaining > 0) {
                int batch = batchSize(remaining, slice.stride);
                ByteBuffer buffer = readElements(container.channel, slice.absoluteOffset, slice.stride,
                        elementIndex, batch);
                for (int i = 0; i < batch; i++) {
                    int at = (int) (i * slice.stride);
                    float x = buffer.getFloat(at);
                    float y = buffer.getFloat(at + 4);
                    float z = buffer.getFloat(at + 8);
                    if (!Float.isFinite(x) || !Float.isFinite(y) || !Float.isFinite(z)) {
                        throw parseError(source, "顶点坐标含 NaN/Infinity",
                                field + ".attributes.POSITION", "有限浮点数",
                                "x=" + x + ", y=" + y + ", z=" + z, "NON_FINITE_VERTEX");
                    }
                    if (x < minX) minX = x;
                    if (y < minY) minY = y;
                    if (z < minZ) minZ = z;
                    if (x > maxX) maxX = x;
                    if (y > maxY) maxY = y;
                    if (z > maxZ) maxZ = z;
                }
                remaining -= batch;
                elementIndex += batch;
            }
        } catch (IOException e) {
            throw parseError(source, "读取顶点失败：" + e.getMessage());
        }
        return new double[]{minX, minY, minZ, maxX, maxY, maxZ};
    }

    private static void validateIndices(Container container, Accessor accessor, long vertexCount,
                                         GlbSource source, String field) {
        Slice slice = slice(container, accessor, source, field + ".indices");
        if (slice.stride != 4) {
            throw unsupported(source, field + ".indices", "uint32 索引紧密排列",
                    slice.stride, "INDEX_STRIDE_UNSUPPORTED");
        }
        try {
            long remaining = accessor.count;
            long elementIndex = 0;
            while (remaining > 0) {
                int batch = batchSize(remaining, 4L);
                ByteBuffer buffer = readElements(container.channel, slice.absoluteOffset, 4L,
                        elementIndex, batch);
                for (int i = 0; i < batch; i++) {
                    long index = Integer.toUnsignedLong(buffer.getInt(i * 4));
                    if (index >= vertexCount) {
                        throw parseError(source, "索引越界", field + ".indices",
                                "< " + vertexCount, index, "INDEX_OUT_OF_BOUNDS");
                    }
                }
                remaining -= batch;
                elementIndex += batch;
            }
        } catch (IOException e) {
            throw parseError(source, "读取索引失败：" + e.getMessage());
        }
    }

    private static double[] readPositions(Container container, Accessor accessor,
                                           GlbSource source, String field) {
        Slice slice = slice(container, accessor, source, field + ".attributes.POSITION");
        if (accessor.count > Integer.MAX_VALUE / 3) {
            throw unsupported(source, field + ".attributes.POSITION.count", "可载入内存的规模",
                    accessor.count, "GEOMETRY_TOO_LARGE_TO_MATERIALIZE");
        }
        double[] positions = new double[(int) accessor.count * 3];
        try {
            long remaining = accessor.count;
            long elementIndex = 0;
            while (remaining > 0) {
                int batch = batchSize(remaining, slice.stride);
                ByteBuffer buffer = readElements(container.channel, slice.absoluteOffset, slice.stride,
                        elementIndex, batch);
                for (int i = 0; i < batch; i++) {
                    int at = (int) (i * slice.stride);
                    int dest = (int) ((elementIndex + i) * 3);
                    positions[dest] = buffer.getFloat(at);
                    positions[dest + 1] = buffer.getFloat(at + 4);
                    positions[dest + 2] = buffer.getFloat(at + 8);
                }
                remaining -= batch;
                elementIndex += batch;
            }
        } catch (IOException e) {
            throw parseError(source, "读取顶点失败：" + e.getMessage());
        }
        return positions;
    }

    private static int[] readIndices(Container container, Accessor accessor,
                                      GlbSource source, String field) {
        Slice slice = slice(container, accessor, source, field + ".indices");
        int[] indices = new int[(int) accessor.count];
        try {
            long remaining = accessor.count;
            long elementIndex = 0;
            while (remaining > 0) {
                int batch = batchSize(remaining, 4L);
                ByteBuffer buffer = readElements(container.channel, slice.absoluteOffset, 4L,
                        elementIndex, batch);
                for (int i = 0; i < batch; i++) {
                    indices[(int) (elementIndex + i)] = buffer.getInt(i * 4);
                }
                remaining -= batch;
                elementIndex += batch;
            }
        } catch (IOException e) {
            throw parseError(source, "读取索引失败：" + e.getMessage());
        }
        return indices;
    }

    /** 每批元素数同时受元素个数与字节数限制，异常大的 byteStride 也不会一次分配过多内存。 */
    private static int batchSize(long remaining, long stride) {
        long byBytes = Math.max(1L, STREAM_BATCH_BYTES / Math.max(1L, stride));
        return (int) Math.min(Math.min(remaining, STREAM_BATCH_ELEMENTS), byBytes);
    }

    private static ByteBuffer readElements(FileChannel channel, long absoluteOffset, long stride,
                                           long elementIndex, int batch) throws IOException {
        long position = absoluteOffset + elementIndex * stride;
        long length = (long) batch * stride;
        if (length > Integer.MAX_VALUE) {
            throw new IOException("读取批次过大: " + length);
        }
        ByteBuffer buffer = readBytesBuffer(channel, (int) length, position);
        buffer.order(ByteOrder.LITTLE_ENDIAN);
        return buffer;
    }

    // ------------------------------------------------------------------
    // 基础 IO / JSON 工具
    // ------------------------------------------------------------------

    private static ByteBuffer readBytesBuffer(FileChannel channel, int length, long position)
            throws IOException {
        if (length < 0) {
            throw new IOException("负数读取长度");
        }
        ByteBuffer buffer = ByteBuffer.allocate(length);
        long offset = position;
        while (buffer.hasRemaining()) {
            int read = channel.read(buffer, offset);
            if (read < 0) {
                throw new IOException("文件在偏移 " + offset + " 处提前结束");
            }
            offset += read;
        }
        buffer.flip();
        // GLB 头部、chunk 头、accessor 数据全部是小端
        buffer.order(ByteOrder.LITTLE_ENDIAN);
        return buffer;
    }

    private static byte[] readBytes(FileChannel channel, long position, int length)
            throws IOException {
        ByteBuffer buffer = readBytesBuffer(channel, length, position);
        byte[] bytes = new byte[length];
        buffer.get(bytes);
        return bytes;
    }

    private static JsonNode parseJson(byte[] bytes, GlbSource source) {
        try {
            String text = new String(bytes, StandardCharsets.UTF_8);
            JsonNode node = JSON.reader().with(com.fasterxml.jackson.databind.DeserializationFeature.FAIL_ON_TRAILING_TOKENS).readTree(text);
            if (node == null || !node.isObject()) {
                throw parseError(source, "GLB JSON chunk 不是对象");
            }
            return node;
        } catch (IOException e) {
            throw parseError(source, "GLB JSON chunk 解析失败：" + e.getMessage());
        }
    }

    private static int requireInt(JsonNode parent, String key, String field, GlbSource source) {
        long value = requireLong(parent, key, field, source);
        if (value < Integer.MIN_VALUE || value > Integer.MAX_VALUE) {
            throw parseError(source, field + " 超出 int 范围");
        }
        return (int) value;
    }

    private static long requireLong(JsonNode parent, String key, String field, GlbSource source) {
        JsonNode node = parent.get(key);
        if (node == null || !node.isIntegralNumber()) {
            throw parseError(source, field + " 必须是整数");
        }
        return node.asLong();
    }

    private static long optionalLong(JsonNode parent, String key, long defaultValue, String field,
                                     GlbSource source) {
        if (!parent.has(key)) {
            return defaultValue;
        }
        return requireLong(parent, key, field, source);
    }

    private static String requireText(JsonNode parent, String key, String field, GlbSource source) {
        JsonNode node = parent.get(key);
        if (node == null || !node.isTextual() || node.asText().isEmpty()) {
            throw parseError(source, field + " 必须是非空字符串");
        }
        return node.asText();
    }

    private static DomainException parseError(GlbSource source, String message) {
        return new DomainException(ErrorCode.PACKAGE_INVALID, message,
                List.of(issue(source, null, null, null, "GLB_PARSE_ERROR")));
    }

    private static DomainException parseError(GlbSource source, String message, String field,
                                              Object expected, Object actual, String reason) {
        return new DomainException(ErrorCode.PACKAGE_INVALID, message,
                List.of(issue(source, field, expected, actual, reason)));
    }

    private static DomainException unsupported(GlbSource source, String field, Object expected,
                                               Object actual, String reason) {
        return new DomainException(ErrorCode.GLB_UNSUPPORTED,
                "GLB 使用了最小解析器不支持的构造：" + field,
                List.of(issue(source, field, expected, actual, reason)));
    }

    private static FieldIssue issue(GlbSource source, String field, Object expected,
                                    Object actual, String reason) {
        return new FieldIssue(
                source == null ? null : source.objectCode(),
                field,
                source == null ? null : source.relativePath(),
                expected == null ? null : String.valueOf(expected),
                actual == null ? null : String.valueOf(actual),
                reason);
    }
}
