package com.geomine3d.support;

import org.springframework.transaction.annotation.Transactional;

/**
 * 带事务回滚的 HTTP 契约测试基类。
 *
 * <p>使用 Testcontainers MySQL + 内存对象存储。每个用例结束后回滚数据库，
 * 避免用例间互相污染（对象存储为内容寻址，重复无害）。异步任务用例继承
 * {@link AbstractWebTest}（无事务），因为执行线程看不到未提交数据。</p>
 */
@Transactional
public abstract class AbstractApiTest extends AbstractWebTest {
}
