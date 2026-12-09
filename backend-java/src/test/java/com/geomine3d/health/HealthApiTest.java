package com.geomine3d.health;

import com.geomine3d.support.AbstractApiTest;
import org.junit.jupiter.api.Test;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/** W1-01 验收：liveness/readiness 探针可公开访问，且反映 MySQL/Flyway/MinIO(内存) 可用性。 */
class HealthApiTest extends AbstractApiTest {

    @Test
    void livenessIsUp() throws Exception {
        mockMvc.perform(get("/actuator/health/liveness"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("UP"));
    }

    @Test
    void readinessChecksDatabaseSchemaAndObjectStore() throws Exception {
        mockMvc.perform(get("/actuator/health/readiness"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("UP"))
                .andExpect(jsonPath("$.components.db.status").value("UP"))
                .andExpect(jsonPath("$.components.schema.status").value("UP"))
                .andExpect(jsonPath("$.components.objectStore.status").value("UP"));
    }
}
