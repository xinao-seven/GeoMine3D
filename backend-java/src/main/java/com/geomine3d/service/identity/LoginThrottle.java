package com.geomine3d.service.identity;

import com.geomine3d.common.domain.DomainException;
import com.geomine3d.common.domain.ErrorCode;
import java.time.Clock;
import java.util.LinkedHashMap;
import java.util.Locale;
import java.util.Map;
import org.springframework.stereotype.Component;

@Component
public class LoginThrottle {
    private record Failure(int count, long until, long expires) {}
    private final Map<String, Failure> attempts = new LinkedHashMap<>();
    private final Clock clock;

    public LoginThrottle(Clock clock) { this.clock = clock; }

    public synchronized void check(String account, String ip) {
        long now = clock.millis();
        for (String key : keys(account, ip)) {
            Failure value = attempts.get(key);
            if (value != null && value.until > now) {
                throw new DomainException(ErrorCode.INVALID_CREDENTIALS, "用户名或密码错误");
            }
        }
    }

    public synchronized void failed(String account, String ip) {
        long now = clock.millis();
        for (String key : keys(account, ip)) {
            Failure previous = attempts.get(key);
            // 另一个并发请求可能已触发等待。等待期间不续期。
            if (previous != null && previous.until > now) continue;
            attempts.remove(key);
            int count = previous == null || previous.expires < now ? 1 : previous.count + 1;
            int over = count - (key.startsWith("ip:") ? 20 : 5);
            long delay = over < 0 ? 0 : 1000L << Math.min(8, over);
            if (attempts.size() >= 20000) attempts.remove(attempts.keySet().iterator().next());
            attempts.put(key, new Failure(count, now + delay, now + 900000));
        }
    }

    public synchronized void success(String account, String ip) {
        for (String key : keys(account, ip)) attempts.remove(key);
    }

    private String[] keys(String account, String ip) {
        return new String[]{"user:" + account.trim().toLowerCase(Locale.ROOT), "ip:" + ip};
    }
}
