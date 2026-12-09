package com.geomine3d.support;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.transaction.annotation.Transactional;

import java.nio.charset.StandardCharsets;
import java.util.Map;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/**
 * HTTP 契约测试基类。
 *
 * <p>使用 Testcontainers MySQL + 内存对象存储。测试方法带 {@code @Transactional}，
 * 每个用例结束后回滚数据库，避免用例间互相污染（对象存储为内容寻址，重复无害）。</p>
 */
@SpringBootTest
@AutoConfigureMockMvc
@ActiveProfiles("test")
@Transactional
public abstract class AbstractApiTest {

    protected static final String TEST_JWT_SECRET = "test-only-secret-change-me-0123456789abcdef";

    @Autowired
    protected MockMvc mockMvc;

    @Autowired
    protected ObjectMapper objectMapper;

    @Autowired
    protected JdbcTemplate jdbcTemplate;

    @DynamicPropertySource
    static void mysqlProperties(DynamicPropertyRegistry registry) {
        registry.add("spring.datasource.url", MySqlTestContainer.INSTANCE::getJdbcUrl);
        registry.add("spring.datasource.username", MySqlTestContainer.INSTANCE::getUsername);
        registry.add("spring.datasource.password", MySqlTestContainer.INSTANCE::getPassword);
    }

    protected String bearer(String token) {
        return "Bearer " + token;
    }

    protected String login(String username, String password) throws Exception {
        String body = objectMapper.writeValueAsString(Map.of("username", username, "password", password));
        MvcResult result = mockMvc.perform(post("/api/v1/auth/login")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body))
                .andExpect(status().isOk())
                .andReturn();
        return json(result).path("data").path("accessToken").asText();
    }

    protected String adminToken() throws Exception {
        return login("admin", "Admin@12345");
    }

    protected JsonNode json(MvcResult result) throws Exception {
        return objectMapper.readTree(result.getResponse().getContentAsString(StandardCharsets.UTF_8));
    }

    protected JsonNode createProject(String token, String name, String crsKey) throws Exception {
        String body = objectMapper.writeValueAsString(Map.of(
                "name", name,
                "description", "test project",
                "crsKey", crsKey));
        MvcResult result = mockMvc.perform(post("/api/v1/projects")
                        .header(HttpHeaders.AUTHORIZATION, bearer(token))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body))
                .andExpect(status().isCreated())
                .andReturn();
        return json(result).path("data");
    }

    protected JsonNode createVersion(String token, long projectId, String label) throws Exception {
        String body = objectMapper.writeValueAsString(Map.of("label", label));
        MvcResult result = mockMvc.perform(post("/api/v1/projects/{p}/versions", projectId)
                        .header(HttpHeaders.AUTHORIZATION, bearer(token))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body))
                .andExpect(status().isCreated())
                .andReturn();
        return json(result).path("data");
    }

    protected JsonNode createUser(String adminToken, String username, String password, String role)
            throws Exception {
        String body = objectMapper.writeValueAsString(Map.of(
                "username", username, "password", password, "role", role));
        MvcResult result = mockMvc.perform(post("/api/v1/users")
                        .header(HttpHeaders.AUTHORIZATION, bearer(adminToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body))
                .andExpect(status().isCreated())
                .andReturn();
        return json(result).path("data");
    }

    protected MockMultipartFile jsonPart(String name, Object value) throws Exception {
        return new MockMultipartFile(name, "", MediaType.APPLICATION_JSON_VALUE,
                objectMapper.writeValueAsBytes(value));
    }

    protected MockMultipartFile filePart(String name, String filename, byte[] bytes) {
        return new MockMultipartFile(name, filename, MediaType.APPLICATION_OCTET_STREAM_VALUE, bytes);
    }

    /** 交付包导入的 multipart 帮助方法：files[] + 可选 boreholeSnapshot。 */
    protected org.springframework.test.web.servlet.MvcResult importPackage(
            String token, String projectId, com.geomine3d.support.PackageFixtures.SyntheticPackage pkg,
            byte[] snapshot) throws Exception {
        org.springframework.test.web.servlet.request.MockMultipartHttpServletRequestBuilder builder =
                org.springframework.test.web.servlet.request.MockMvcRequestBuilders.multipart(
                        "/api/v1/projects/{p}/package-imports", projectId);
        for (MockMultipartFile file : pkg.multipartFiles()) {
            builder.file(file);
        }
        if (snapshot != null) {
            builder.file(new MockMultipartFile("boreholeSnapshot", "snapshot.json",
                    MediaType.APPLICATION_JSON_VALUE, snapshot));
        }
        return mockMvc.perform(builder.header(HttpHeaders.AUTHORIZATION, bearer(token)))
                .andReturn();
    }

    protected long count(String sql, Object... args) {
        Long value = jdbcTemplate.queryForObject(sql, Long.class, args);
        return value == null ? 0 : value;
    }

    protected JsonNode getJson(String url, String token, Object... uriVars) throws Exception {
        MvcResult result = mockMvc.perform(get(url, uriVars)
                        .header(HttpHeaders.AUTHORIZATION, bearer(token)))
                .andExpect(status().isOk())
                .andReturn();
        return json(result);
    }
}
