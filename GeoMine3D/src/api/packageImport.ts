/**
 * Java 交付包导入接口（手动导入模型包弹窗使用）。
 *
 * 契约（后端 `PackageImportController`）：
 * - `POST /api/v1/projects/{p}/package-imports/async`：multipart（`archive`、可选
 *   `boreholeSnapshot`、可选 `label`），202 返回 PENDING 任务；
 * - `GET /api/v1/projects/{p}/package-imports/{id}`：任务详情/终态（含 `progress`、
 *   `stage`、`version`、`warnings`、`errors`、`traceId`）。
 *
 * 大包上传不设前端超时；请求复用 `javaRequest` 的登录、401 重登与上下文取消逻辑。
 */
import { javaRequest, type JavaVersionInfo } from './javaClient'

/** 后端统一错误明细（ErrorDetail，字段可为 null） */
export interface JavaErrorDetail {
    objectCode?: string | null
    field?: string | null
    path?: string | null
    expected?: string | null
    actual?: string | null
    reason?: string | null
}

/** Java `ImportRunView`（同步/异步任务详情同构） */
export interface JavaImportRunView {
    id: string
    projectId: string
    status: 'PENDING' | 'RUNNING' | 'SUCCESS' | 'FAILED' | 'CANCELED' | string
    version: JavaVersionInfo | null
    reused: boolean
    warnings: string[]
    errors: JavaErrorDetail[]
    progress: number | null
    stage: string | null
    createdAt: string | null
    completedAt: string | null
    traceId: string | null
}

export interface JavaPackageImportInput {
    /** 交付包 ZIP（单文件，必须含 catalog.json） */
    archive: File
    /** 可选钻孔快照 JSON；不传按无钻孔 READY 版本密封 */
    boreholeSnapshot?: File | null
    /** 可选版本标签；缺省由后端取 catalog.variant */
    label?: string
}

export async function startJavaPackageImport(
    projectId: string,
    input: JavaPackageImportInput,
    signal?: AbortSignal,
): Promise<JavaImportRunView> {
    const form = new FormData()
    form.append('archive', input.archive, input.archive.name)
    if (input.boreholeSnapshot) {
        form.append('boreholeSnapshot', input.boreholeSnapshot, input.boreholeSnapshot.name)
    }
    const label = input.label?.trim()
    if (label) form.append('label', label)
    return javaRequest<JavaImportRunView>(
        `/projects/${projectId}/package-imports/async`,
        { method: 'POST', body: form, signal },
    )
}

export async function getJavaPackageImport(
    projectId: string,
    importRunId: string,
    signal?: AbortSignal,
): Promise<JavaImportRunView> {
    return javaRequest<JavaImportRunView>(
        `/projects/${projectId}/package-imports/${importRunId}`,
        { signal },
    )
}

export function isJavaImportTerminal(run: JavaImportRunView): boolean {
    return run.status === 'SUCCESS' || run.status === 'FAILED' || run.status === 'CANCELED'
}
