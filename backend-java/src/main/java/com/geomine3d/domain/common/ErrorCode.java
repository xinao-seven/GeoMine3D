package com.geomine3d.domain.common;

/**
 * 领域错误码。HTTP 状态映射由 api 层的异常处理器负责，domain 不感知 Web 协议。
 */
public enum ErrorCode {
    /** 请求参数、JSON、枚举或数值格式不合法。 */
    INVALID_REQUEST,
    /** 需要登录，或令牌缺失/过期/签名无效。 */
    AUTH_REQUIRED,
    /** 用户名或密码错误。 */
    INVALID_CREDENTIALS,
    /** 已登录但权限不足。 */
    FORBIDDEN,
    /** 资源不存在，或不属于 URL 指定的项目/版本（跨项目访问统一按 404 处理）。 */
    NOT_FOUND,
    /** 项目修订号不匹配。 */
    REVISION_CONFLICT,
    /** 无可用（READY）版本。 */
    VERSION_NOT_READY,
    /** 对 READY 版本做写操作（版本密封后不可变）。 */
    VERSION_IMMUTABLE,
    /** 回滚目标不合法。 */
    ROLLBACK_TARGET_INVALID,
    /** 项目已归档，停止新增与发布。 */
    PROJECT_ARCHIVED,
    /** 资产编码或层序冲突。 */
    ASSET_CONFLICT,
    /** 用户名已存在。 */
    USERNAME_EXISTS,
    /** 并发唯一约束冲突（兜底）。 */
    CONFLICT,
    /** 上传/交付包超过体积限制。 */
    PACKAGE_TOO_LARGE,
    /** 交付包目录、文件布局或字段校验失败（W2-01）。 */
    PACKAGE_INVALID,
    /** 建模输入双表校验失败：缺列、孔号/坐标/层段错误等（M01）。 */
    MODELING_INPUT_INVALID,
    /** GLB 容器或 accessor 组合超出最小解析器支持范围（W2-01、W3-02）。 */
    GLB_UNSUPPORTED,
    /** 沉陷场 manifest/数组/剖面参数不合法（P4）。 */
    SETTLEMENT_FIELD_INVALID,
    /** 传输格式不支持。 */
    UNSUPPORTED_MEDIA_TYPE,
    /** HTTP 方法不支持。 */
    METHOD_NOT_ALLOWED,
    /** 依赖（Redis/MinIO/MySQL）不可用。 */
    DEPENDENCY_UNAVAILABLE,
    /** 未预期错误。 */
    INTERNAL_ERROR
}
