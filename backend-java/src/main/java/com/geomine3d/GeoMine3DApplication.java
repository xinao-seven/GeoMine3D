package com.geomine3d;

import org.mybatis.spring.annotation.MapperScan;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.boot.autoconfigure.security.servlet.UserDetailsServiceAutoConfiguration;
import org.springframework.boot.context.properties.ConfigurationPropertiesScan;

/**
 * GeoMine3D Java 后端启动类。
 *
 * <p>W1 里程碑只实现工程骨架、Flyway 基础迁移、JWT/RBAC 以及项目与资产 CRUD；
 * 剖面、钻孔与导入等几何/领域能力在后续里程碑按 BREAKDOWN §5 追加。</p>
 *
 * <p>排除 Spring Security 默认的内存用户自动配置：本服务只使用自己的 JWT 账户表，
 * 避免启动时生成无用的默认账户与随机密码日志。</p>
 */
@SpringBootApplication(exclude = UserDetailsServiceAutoConfiguration.class)
@ConfigurationPropertiesScan
@MapperScan("com.geomine3d.infra.persistence.mapper")
public class GeoMine3DApplication {

    public static void main(String[] args) {
        SpringApplication.run(GeoMine3DApplication.class, args);
    }
}
