package com.geomine3d.infra.modeling;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;

import java.util.Optional;

/** 引擎 stdout 进度协议：{@code [progress] {"stage":...,"percent":...,"message":...}}。 */
public final class EngineProgressParser {

    private static final String PREFIX = "[progress]";
    private final ObjectMapper objectMapper;

    public EngineProgressParser(ObjectMapper objectMapper) {
        this.objectMapper = objectMapper;
    }

    public Optional<EngineProgress> parse(String line) {
        if (line == null) {
            return Optional.empty();
        }
        String trimmed = line.strip();
        if (!trimmed.startsWith(PREFIX)) {
            return Optional.empty();
        }
        String json = trimmed.substring(PREFIX.length()).strip();
        if (json.isEmpty()) {
            return Optional.empty();
        }
        try {
            JsonNode node = objectMapper.readTree(json);
            if (node == null || !node.isObject()) {
                return Optional.empty();
            }
            String stage = node.path("stage").asText("");
            if (stage.isBlank()) {
                return Optional.empty();
            }
            double percent = node.path("percent").asDouble(Double.NaN);
            if (!Double.isFinite(percent)) {
                return Optional.empty();
            }
            double clamped = Math.max(0.0d, Math.min(100.0d, percent));
            String message = node.path("message").isMissingNode() || node.path("message").isNull()
                    ? "" : node.path("message").asText("");
            return Optional.of(new EngineProgress(stage, clamped, message));
        } catch (Exception e) {
            // 非协议行或半行（进程被杀时常见）直接忽略，不能中断 stdout 读取
            return Optional.empty();
        }
    }

    /** 一条已解析的进度。 */
    public record EngineProgress(String stage, double percent, String message) {
    }
}
