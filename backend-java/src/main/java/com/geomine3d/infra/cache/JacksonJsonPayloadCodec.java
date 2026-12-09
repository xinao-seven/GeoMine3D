package com.geomine3d.infra.cache;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.geomine3d.domain.common.DomainException;
import com.geomine3d.domain.common.ErrorCode;
import com.geomine3d.domain.port.JsonPayloadCodec;
import org.springframework.stereotype.Component;

import java.util.Optional;

/**
 * Jackson 实现的缓存 JSON 编解码。
 *
 * <p>与 REST 层共用同一个 {@link ObjectMapper}，保证写入缓存的 JSON 与接口
 * 响应同构；编码失败按程序错误抛出，解码失败按缓存未命中返回空。</p>
 */
@Component
public class JacksonJsonPayloadCodec implements JsonPayloadCodec {

    private final ObjectMapper objectMapper;

    public JacksonJsonPayloadCodec(ObjectMapper objectMapper) {
        this.objectMapper = objectMapper;
    }

    @Override
    public String encode(Object value) {
        try {
            return objectMapper.writeValueAsString(value);
        } catch (Exception e) {
            throw new DomainException(ErrorCode.INTERNAL_ERROR,
                    "序列化分析缓存失败：" + e.getMessage());
        }
    }

    @Override
    public <T> Optional<T> decode(String payload, Class<T> type) {
        try {
            return Optional.ofNullable(objectMapper.readValue(payload, type));
        } catch (Exception e) {
            return Optional.empty();
        }
    }
}
