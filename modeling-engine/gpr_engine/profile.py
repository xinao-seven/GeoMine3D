"""thesisProfile：本次产物是否仍是论文 B 口径（12-04 交付）。

判据（全部满足才为 true）：
* gridSpacing = 200
* margin = 0（冻结范围之外不再外扩）
* pinchThreshold = 0.15
* displayScale = 20
* externalCorrections = on（有效状态；因残差闸门降级也算偏离）
* 引擎使用的论文管线与冻结提交一致（provenance 匹配）

不额外拦截非默认参数；manifest 与两份 catalog 顶层写 ``thesisProfile`` 与
``thesisProfileDeviations``。
"""
from __future__ import annotations

from .config import (
    DEFAULT_DISPLAY_SCALE,
    DEFAULT_GRID_SPACING_M,
    DEFAULT_MARGIN_M,
    DEFAULT_PINCH_THRESHOLD_M,
    Params,
)


def thesis_profile(
    params: Params, *, provenance_match: bool, degraded: bool = False, degraded_reason: str | None = None
) -> tuple[bool, list[str]]:
    deviations: list[str] = []
    if params.grid_spacing != DEFAULT_GRID_SPACING_M:
        deviations.append(f"gridSpacing={params.grid_spacing:g}（论文 {DEFAULT_GRID_SPACING_M:g}）")
    if params.margin != DEFAULT_MARGIN_M:
        deviations.append(f"margin={params.margin:g}（论文 {DEFAULT_MARGIN_M:g}）")
    if params.pinch_threshold != DEFAULT_PINCH_THRESHOLD_M:
        deviations.append(
            f"pinchThreshold={params.pinch_threshold:g}（论文 {DEFAULT_PINCH_THRESHOLD_M:g}）"
        )
    if params.display_scale != DEFAULT_DISPLAY_SCALE:
        deviations.append(f"displayScale={params.display_scale:g}（论文 {DEFAULT_DISPLAY_SCALE:g}）")
    if not params.external_corrections:
        if degraded:
            deviations.append("externalCorrections=off（请求 on，近孔残差超阈值降级）")
        else:
            deviations.append("externalCorrections=off（论文 on）")
    if not provenance_match:
        deviations.append("provenance 与冻结论文提交不一致")
    return (not deviations), deviations
