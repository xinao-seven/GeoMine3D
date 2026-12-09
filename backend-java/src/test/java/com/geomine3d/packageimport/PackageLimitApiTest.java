package com.geomine3d.packageimport;

import com.fasterxml.jackson.databind.JsonNode;
import com.geomine3d.support.AbstractApiTest;
import com.geomine3d.support.PackageFixtures;
import org.junit.jupiter.api.Test;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.web.servlet.MvcResult;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * 交付包限额（BREAKDOWN §2.4：10 GB / 500 文件）。
 *
 * <p>通过测试属性把上限调小，覆盖“文件数超限”和“总体积超限”两条 413 分支。
 * 默认值 10 GB / 500 在 {@code application.yml}。</p>
 */
@TestPropertySource(properties = {
        "app.package-import.max-files=3",
        "app.package-import.max-bytes=100"
})
class PackageLimitApiTest extends AbstractApiTest {

    @Test
    void rejectsTooManyFiles() throws Exception {
        String admin = adminToken();
        String projectId = createProject(admin, "limit-files", "Gauss-Kruger")
                .path("id").asText();

        // twoLayers = catalog + 2 render + 2 shell = 5 个文件 > 3
        MvcResult result = importPackage(admin, projectId,
                PackageFixtures.twoLayers("limit-files"), null);
        assertThat(result.getResponse().getStatus()).isEqualTo(413);
        JsonNode error = json(result);
        assertThat(error.path("code").asText()).isEqualTo("PACKAGE_TOO_LARGE");
        assertThat(error.path("details").toString()).contains("TOO_MANY_FILES");
        assertThat(count("SELECT COUNT(*) FROM model_versions WHERE project_id = ?", projectId))
                .isZero();
    }

    @Test
    void rejectsTooManyBytes() throws Exception {
        String admin = adminToken();
        String projectId = createProject(admin, "limit-bytes", "Gauss-Kruger")
                .path("id").asText();

        // singleLayer = 3 个文件（未超文件数），但总体积 > 100 字节
        MvcResult result = importPackage(admin, projectId,
                PackageFixtures.singleLayer("L01", 1, true), null);
        assertThat(result.getResponse().getStatus()).isEqualTo(413);
        JsonNode error = json(result);
        assertThat(error.path("code").asText()).isEqualTo("PACKAGE_TOO_LARGE");
        assertThat(error.path("details").toString()).contains("PACKAGE_TOO_LARGE");
        assertThat(count("SELECT COUNT(*) FROM model_versions WHERE project_id = ?", projectId))
                .isZero();
    }
}
