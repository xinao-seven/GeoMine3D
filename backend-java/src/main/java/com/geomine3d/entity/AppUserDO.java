package com.geomine3d.entity;

import com.baomidou.mybatisplus.annotation.IdType;
import com.baomidou.mybatisplus.annotation.TableId;
import com.baomidou.mybatisplus.annotation.TableName;
import lombok.Data;

import java.time.LocalDateTime;

/** app_users 持久化对象。 */
@Data
@TableName("app_users")
public class AppUserDO {
    @TableId(type = IdType.AUTO)
    private Long id;
    private long tokenVersion;
    private boolean mustChangePassword;
    private String username;
    private String passwordHash;
    private String role;
    private Boolean enabled;
    private LocalDateTime createdAt;
}
