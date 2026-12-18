package com.geomine3d.service.packageimport;

/**
 * catalog.json 解析端口。infra 用 Jackson 实现，domain 只接收已校验的 {@link DeliveryCatalog}。
 */
public interface DeliveryCatalogReader {

    DeliveryCatalog read(byte[] catalogBytes);
}
