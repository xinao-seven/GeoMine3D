package com.geomine3d.domain.port;

import java.util.function.Supplier;

/**
 * 事务端口。domain 用例通过它声明事务边界，由 infra 的 Spring TransactionTemplate 实现。
 */
public interface TransactionRunner {

    <T> T inTransaction(Supplier<T> work);

    default void inTransaction(Runnable work) {
        inTransaction(() -> {
            work.run();
            return null;
        });
    }
}
