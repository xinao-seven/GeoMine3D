package com.geomine3d.service.packageimport;

/**
 * 钻孔快照解析端口。infra 用 Jackson 实现，domain 只接收已校验的 {@link BoreholeSnapshot}。
 */
public interface BoreholeSnapshotReader {

    BoreholeSnapshot read(byte[] snapshotBytes);
}
