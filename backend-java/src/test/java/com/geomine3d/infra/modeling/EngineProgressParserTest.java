package com.geomine3d.infra.modeling;

import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;

/** stdout 协议解析：合法行、非协议行、坏 JSON、百分比夹紧。 */
class EngineProgressParserTest {

    private final EngineProgressParser parser = new EngineProgressParser(new ObjectMapper());

    @Test
    void parsesProgressLineWithChineseMessage() {
        var parsed = parser.parse(
                "[progress] {\"stage\": \"MODELING\", \"percent\": 18.0, \"message\": \"钻孔插值\"}");
        assertThat(parsed).isPresent();
        assertThat(parsed.orElseThrow().stage()).isEqualTo("MODELING");
        assertThat(parsed.orElseThrow().percent()).isEqualTo(18.0d);
        assertThat(parsed.orElseThrow().message()).isEqualTo("钻孔插值");
    }

    @Test
    void ignoresNonProtocolAndBrokenLines() {
        assertThat(parser.parse("论文管线普通输出")).isEmpty();
        assertThat(parser.parse("[progress] {broken")).isEmpty();
        assertThat(parser.parse("[progress] {\"percent\": 10}")).isEmpty();
        assertThat(parser.parse(null)).isEmpty();
    }

    @Test
    void clampsPercentIntoRange() {
        assertThat(parser.parse("[progress] {\"stage\":\"X\",\"percent\":120}")
                .orElseThrow().percent()).isEqualTo(100.0d);
        assertThat(parser.parse("[progress] {\"stage\":\"X\",\"percent\":-5}")
                .orElseThrow().percent()).isZero();
    }
}
