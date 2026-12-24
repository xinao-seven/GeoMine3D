package com.geomine3d.repository;


import com.geomine3d.entity.AppUserDO;
import com.baomidou.mybatisplus.core.toolkit.Wrappers;
import com.geomine3d.common.domain.DomainException;
import com.geomine3d.common.domain.ErrorCode;
import com.geomine3d.service.identity.AppUser;
import com.geomine3d.service.identity.Role;
import com.geomine3d.port.UserRepository;
import com.geomine3d.mapper.AppUserMapper;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.stereotype.Repository;

import java.util.List;
import java.util.Optional;

/** 账户仓储的 MyBatis-Plus 实现。 */
@Repository
public class MybatisUserRepository implements UserRepository {

    private final AppUserMapper mapper;

    public MybatisUserRepository(AppUserMapper mapper) {
        this.mapper = mapper;
    }

    @Override
    public Optional<AppUser> findById(long id) {
        return Optional.ofNullable(mapper.selectById(id)).map(MybatisUserRepository::toDomain);
    }

    @Override
    public Optional<AppUser> findByUsername(String username) {
        return Optional.ofNullable(mapper.selectOne(
                        Wrappers.<AppUserDO>lambdaQuery().eq(AppUserDO::getUsername, username)))
                .map(MybatisUserRepository::toDomain);
    }

    @Override
    public List<AppUser> findAll() {
        return mapper.selectList(Wrappers.<AppUserDO>lambdaQuery().orderByAsc(AppUserDO::getId))
                .stream().map(MybatisUserRepository::toDomain).toList();
    }

    @Override
    public AppUser insert(AppUser user) {
        AppUserDO row = toDo(user);
        try {
            mapper.insert(row);
        } catch (DuplicateKeyException e) {
            throw new DomainException(ErrorCode.USERNAME_EXISTS, "用户名已存在");
        }
        return toDomain(row);
    }

    @Override
    public void update(AppUser user) {
        AppUserDO row = toDo(user);
        row.setTokenVersion(user.tokenVersion() + 1);
        if (mapper.update(row, Wrappers.<AppUserDO>lambdaUpdate()
                .eq(AppUserDO::getId, user.id())
                .eq(AppUserDO::getTokenVersion, user.tokenVersion())) != 1) {
            throw new DomainException(ErrorCode.AUTH_REQUIRED, "账户已变更，请重新登录");
        }
    }

    private static AppUser toDomain(AppUserDO row) {
        return new AppUser(
                row.getId(),
                row.getUsername(),
                row.getPasswordHash(),
                Role.valueOf(row.getRole()),
                Boolean.TRUE.equals(row.getEnabled()),
                UtcTime.toInstant(row.getCreatedAt()), row.getTokenVersion(), row.isMustChangePassword());
    }

    private static AppUserDO toDo(AppUser user) {
        AppUserDO row = new AppUserDO();
        row.setId(user.id() == 0 ? null : user.id());
        row.setTokenVersion(user.tokenVersion());
        row.setMustChangePassword(user.mustChangePassword());
        row.setUsername(user.username());
        row.setPasswordHash(user.passwordHash());
        row.setRole(user.role().name());
        row.setEnabled(user.enabled());
        row.setCreatedAt(UtcTime.toDb(user.createdAt()));
        return row;
    }
}
