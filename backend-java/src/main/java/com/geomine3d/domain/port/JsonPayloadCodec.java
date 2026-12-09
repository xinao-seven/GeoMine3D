package com.geomine3d.domain.port;

import java.util.Optional;

/**
 * JSON 载荷编解码端口：domain 用结果 DTO 表达缓存值，序列化细节留在 infra。
 *
 * <p>编码失败必须抛出运行时异常（说明 DTO 不可序列化，属于程序错误）；
 * 解码失败返回空，表示缓存内容不可用，应按未命中处理。</p>
 */
public interface JsonPayloadCodec {

    String encode(Object value);

    <T> Optional<T> decode(String payload, Class<T> type);
}
