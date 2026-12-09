package com.geomine3d.domain.port;

import com.geomine3d.domain.identity.AppUser;

import java.util.List;
import java.util.Optional;

/** 账户仓储端口。 */
public interface UserRepository {
    Optional<AppUser> findById(long id);

    Optional<AppUser> findByUsername(String username);

    List<AppUser> findAll();

    /** 插入并回填自增 id。 */
    AppUser insert(AppUser user);

    /** 按 id 更新 role/enabled/password_hash。 */
    void update(AppUser user);
}
