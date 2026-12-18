package com.geomine3d.service.project;

/**
 * 模型版本状态机：草稿可写；READY 表示输入快照已密封，版本数据不可变。
 */
public enum VersionState {
    DRAFT,
    READY
}
