package com.geomine3d.infra.persistence;

import java.time.Instant;
import java.time.LocalDateTime;
import java.time.ZoneOffset;

/**
 * UTC 时间转换。数据库 DATETIME(6) 不携带时区，约定统一按 UTC 存取（BREAKDOWN §1.2）。
 */
public final class UtcTime {

    private UtcTime() {
    }

    public static LocalDateTime toDb(Instant instant) {
        return instant == null ? null : LocalDateTime.ofInstant(instant, ZoneOffset.UTC);
    }

    public static Instant toInstant(LocalDateTime value) {
        return value == null ? null : value.toInstant(ZoneOffset.UTC);
    }
}
