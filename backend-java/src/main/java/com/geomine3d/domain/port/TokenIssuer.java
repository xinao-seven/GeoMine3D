package com.geomine3d.domain.port;

import com.geomine3d.domain.identity.AppUser;

/**
 * JWT 签发端口。domain 只关心“签发结果”，具体算法与密钥由 infra 配置。
 */
public interface TokenIssuer {

    IssuedToken issue(AppUser user);

    record IssuedToken(String accessToken, String tokenType, long expiresInSeconds) {
    }
}
