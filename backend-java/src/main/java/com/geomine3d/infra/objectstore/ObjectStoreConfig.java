package com.geomine3d.infra.objectstore;

import com.geomine3d.domain.port.ObjectStore;
import com.geomine3d.infra.config.AppProperties;
import io.minio.MinioClient;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

/**
 * 对象存储装配：生产用 MinIO，测试用内存实现。
 * 通过 {@code app.object-store.type=minio|memory} 切换。
 */
@Configuration
public class ObjectStoreConfig {

    @Bean
    @ConditionalOnProperty(name = "app.object-store.type", havingValue = "minio", matchIfMissing = true)
    public MinioClient minioClient(AppProperties properties) {
        AppProperties.ObjectStoreSettings settings = properties.objectStore();
        return MinioClient.builder()
                .endpoint(settings.endpoint())
                .credentials(settings.accessKey(), settings.secretKey())
                .build();
    }

    @Bean
    @ConditionalOnProperty(name = "app.object-store.type", havingValue = "minio", matchIfMissing = true)
    public ObjectStore minioObjectStore(MinioClient minioClient, AppProperties properties) {
        return new MinioObjectStore(minioClient, properties.objectStore().bucket());
    }

    @Bean
    @ConditionalOnProperty(name = "app.object-store.type", havingValue = "memory")
    public ObjectStore inMemoryObjectStore() {
        return new InMemoryObjectStore();
    }
}
