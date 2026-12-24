package com.geomine3d.security;

import com.geomine3d.common.domain.DomainException;
import com.geomine3d.service.identity.AppUser;
import com.geomine3d.service.identity.AuthenticatedUser;
import com.geomine3d.service.identity.JwtClaims;
import com.geomine3d.port.UserRepository;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.http.HttpHeaders;
import org.springframework.security.authentication.BadCredentialsException;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.web.authentication.WebAuthenticationDetailsSource;
import org.springframework.stereotype.Component;
import org.springframework.web.filter.OncePerRequestFilter;

import java.io.IOException;
import java.util.List;

/**
 * Bearer JWT 认证过滤器。
 *
 * <p>校验顺序：签名/有效期（JwtService）→ 账户存在且未禁用（回查数据库）→
 * 写入 SecurityContext。禁用账号的旧令牌因此会立即失效。</p>
 */
@Component
public class JwtAuthenticationFilter extends OncePerRequestFilter {

    private static final String BEARER_PREFIX = "Bearer ";

    private final JwtService jwtService;
    private final UserRepository userRepository;
    private final RestAuthenticationEntryPoint authenticationEntryPoint;

    public JwtAuthenticationFilter(JwtService jwtService,
                                   UserRepository userRepository,
                                   RestAuthenticationEntryPoint authenticationEntryPoint) {
        this.jwtService = jwtService;
        this.userRepository = userRepository;
        this.authenticationEntryPoint = authenticationEntryPoint;
    }

    @Override
    protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response,
                                    FilterChain filterChain) throws ServletException, IOException {
        String header = request.getHeader(HttpHeaders.AUTHORIZATION);
        if (header != null && header.regionMatches(true, 0, BEARER_PREFIX, 0, BEARER_PREFIX.length())) {
            String token = header.substring(BEARER_PREFIX.length()).trim();
            try {
                JwtClaims claims = jwtService.parse(token);
                AppUser user = userRepository.findById(claims.userId()).orElse(null);
                if (user == null || !user.enabled() || user.tokenVersion() != claims.tokenVersion()
                        || (user.mustChangePassword() && !List.of("/api/v1/auth/me",
                                "/api/v1/auth/password", "/api/v1/auth/logout").contains(request.getRequestURI()))) {
                    SecurityContextHolder.clearContext();
                    authenticationEntryPoint.commence(request, response,
                            new BadCredentialsException("请重新登录或修改初始密码"));
                    return;
                }
                AuthenticatedUser principal = new AuthenticatedUser(user.id(), user.username(), user.role());
                UsernamePasswordAuthenticationToken authentication =
                        new UsernamePasswordAuthenticationToken(principal, null,
                                List.of(new SimpleGrantedAuthority("ROLE_" + user.role().name())));
                authentication.setDetails(new WebAuthenticationDetailsSource().buildDetails(request));
                SecurityContextHolder.getContext().setAuthentication(authentication);
            } catch (DomainException e) {
                SecurityContextHolder.clearContext();
                authenticationEntryPoint.commence(request, response,
                        new BadCredentialsException(e.getMessage()));
                return;
            }
        }
        filterChain.doFilter(request, response);
    }
}
