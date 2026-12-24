package com.geomine3d.service.model;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;

/**
 * 读取沉陷场 npz 里的顶点位置（P4 剖面采样）。
 *
 * <p>生成工具用 {@code np.savez_compressed} 写入 {@code positions_<code>}（N×3 float32）
 * 与 {@code offsets_<code>}；这里只需要位置数组，位移仍按 manifest 的字节偏移从
 * float32 bin 切片，避免把整份位移场常驻内存。</p>
 *
 * <p>实现覆盖 numpy v1/v2/v3 头、C 序、little-endian float32/float64；其余格式
 * （大端、Fortran 序、结构化 dtype）直接拒绝，由调用方回退默认剖面。</p>
 */
public final class NpyReader {

    private static final Pattern DESCR = Pattern.compile("'descr'\\s*:\\s*'([^']+)'");
    private static final Pattern FORTRAN = Pattern.compile("'fortran_order'\\s*:\\s*(True|False)");
    private static final Pattern SHAPE = Pattern.compile("'shape'\\s*:\\s*\\(([^)]*)\\)");
    private static final int MAX_VERTICES = 5_000_000;

    private NpyReader() {
    }

    /**
     * 从 npz 中读取 {@code positions_<code>}，返回按行紧密排列的 float 数组（N×3）。
     * 找不到条目或格式不支持时返回 {@code null}。
     */
    public static float[] readPositions(byte[] npzBytes, String layerCode) {
        if (npzBytes == null || npzBytes.length == 0) {
            return null;
        }
        String entryName = ("positions_" + layerCode.toUpperCase() + ".npy").toLowerCase();
        try (ZipInputStream zip = new ZipInputStream(new ByteArrayInputStream(npzBytes))) {
            int count = 0;
            long expanded = 0;
            long started = System.nanoTime();
            byte[] buffer = new byte[65536];
            ZipEntry entry;
            while ((entry = zip.getNextEntry()) != null) {
                if (++count > 500) return null;
                String name = entry.getName().toLowerCase(java.util.Locale.ROOT);
                boolean target = name.equals(entryName) || name.endsWith("/" + entryName);
                var bytes = target ? new java.io.ByteArrayOutputStream() : null;
                int n;
                while ((n = zip.read(buffer)) != -1) {
                    expanded += n;
                    if (expanded > (512L << 20) || expanded > Math.max(1L << 20, 250L * npzBytes.length)
                            || System.nanoTime() - started > 30_000_000_000L) return null;
                    if (target) {
                        if (bytes.size() + n > 120_065_548) return null;
                        bytes.write(buffer, 0, n);
                    }
                }
                if (target) return parse(bytes.toByteArray());
            }
        } catch (IOException | IllegalArgumentException ignored) {
            return null;
        }
        return null;
    }

    private static float[] parse(byte[] npy) {
        if (npy.length < 10 || (npy[0] & 0xFF) != 0x93
                || npy[1] != 'N' || npy[2] != 'U' || npy[3] != 'M'
                || npy[4] != 'P' || npy[5] != 'Y') {
            return null;
        }
        int major = npy[6] & 0xFF;
        int dataOffset;
        int headerLength;
        // 注意：绝对下标从数组 0 开始，不能用 ByteBuffer.wrap(array, 8, 4) 再 getShort(0)。
        ByteBuffer headerLenBuffer = ByteBuffer.wrap(npy).order(ByteOrder.LITTLE_ENDIAN);
        if (major == 1) {
            headerLength = headerLenBuffer.getShort(8) & 0xFFFF;
            dataOffset = 10;
        } else if (major == 2 || major == 3) {
            if (npy.length < 12) return null;
            headerLength = headerLenBuffer.getInt(8);
            dataOffset = 12;
        } else {
            return null;
        }
        if (headerLength <= 0 || headerLength > 65536 || dataOffset + headerLength > npy.length) {
            return null;
        }
        String header = new String(npy, dataOffset, headerLength, StandardCharsets.ISO_8859_1);

        Matcher descr = DESCR.matcher(header);
        Matcher fortran = FORTRAN.matcher(header);
        Matcher shape = SHAPE.matcher(header);
        if (!descr.find() || !fortran.find() || !shape.find()) {
            return null;
        }
        String dtype = descr.group(1);
        if (!"False".equals(fortran.group(1)) || dtype.startsWith(">") || !dtype.startsWith("<")) {
            return null;
        }
        boolean single = dtype.equals("<f4");
        boolean doublePrecision = dtype.equals("<f8");
        if (!single && !doublePrecision) {
            return null;
        }
        String[] dims = shape.group(1).split(",");
        int rows;
        int cols = 1;
        try {
            if (dims.length != 2 || dims[0].isBlank()) {
                return null;
            }
            rows = Integer.parseInt(dims[0].trim());
            if (dims.length > 1 && !dims[1].isBlank()) {
                cols = Integer.parseInt(dims[1].trim());
            }
        } catch (NumberFormatException error) {
            return null;
        }
        if (rows <= 0 || rows > MAX_VERTICES || cols != 3) {
            return null;
        }
        int elementSize = single ? 4 : 8;
        long expectedBytes = (long) rows * cols * elementSize;
        long available = (long) npy.length - dataOffset - headerLength;
        if (available != expectedBytes) {
            return null;
        }
        ByteBuffer data = ByteBuffer.wrap(npy, dataOffset + headerLength, (int) expectedBytes)
                .order(ByteOrder.LITTLE_ENDIAN);
        float[] values = new float[rows * cols];
        if (single) {
            for (int i = 0; i < values.length; i += 1) {
                values[i] = data.getFloat();
            }
        } else {
            for (int i = 0; i < values.length; i += 1) {
                values[i] = (float) data.getDouble();
            }
        }
        return values;
    }
}
