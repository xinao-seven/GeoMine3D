"""参数文件（params.json）的读取、默认值与校验。

与 Java 的契约只认这一份 JSON；字段名不做别名，缺省即取论文 B 口径默认值。
校验失败抛 :class:`EngineError`，由 CLI 映射为退出码 2。
"""
from __future__ import annotations

import json
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any


class EngineError(RuntimeError):
    """带稳定错误码与退出码的引擎异常。"""

    def __init__(self, code: str, message: str, exit_code: int = 4, details: Any = None):
        super().__init__(message)
        self.code = code
        self.message = message
        self.exit_code = exit_code
        self.details = details


# 论文 B 口径（12-04 交付）默认值：与冻结产物逐字节一致。
# margin 定义为"冻结范围之外的额外外扩"，论文口径为 0（直接复用 12800 m TIN）。
DEFAULT_GRID_SPACING_M = 200.0
DEFAULT_MARGIN_M = 0.0
DEFAULT_PINCH_THRESHOLD_M = 0.15
DEFAULT_DISPLAY_SCALE = 20.0
DEFAULT_EXTERNAL_CORRECTIONS = "on"
# 外部修正平面错位闸门：近孔残差中位数超过该值自动降级为 off（评估 §4.2 建议）。
DEFAULT_RESIDUAL_THRESHOLD_M = 18.0

# 评估 §2.4 建议的枚举口径：100 = 论文 14 层口径，200 = 12-04 交付口径。
PAPER_CALIBERS = {100.0: "paper-14-layer", 200.0: "delivery-12-04"}


@dataclass
class Params:
    """一次建模任务的几何参数与外部修正开关。"""

    grid_spacing: float = DEFAULT_GRID_SPACING_M
    margin: float = DEFAULT_MARGIN_M
    pinch_threshold: float = DEFAULT_PINCH_THRESHOLD_M
    display_scale: float = DEFAULT_DISPLAY_SCALE
    external_corrections: bool = True
    residual_threshold: float = DEFAULT_RESIDUAL_THRESHOLD_M
    raw: dict[str, Any] = field(default_factory=dict)

    @property
    def is_delivery_default(self) -> bool:
        """是否为 12-04 冻结口径（决定是否直接复用冻结网格）。"""
        return (
            self.grid_spacing == DEFAULT_GRID_SPACING_M
            and self.margin == DEFAULT_MARGIN_M
        )

    @property
    def caliber(self) -> str:
        if self.is_delivery_default:
            return PAPER_CALIBERS[DEFAULT_GRID_SPACING_M]
        return "custom"

    def as_dict(self) -> dict[str, Any]:
        return {
            "gridSpacing": self.grid_spacing,
            "margin": self.margin,
            "pinchThreshold": self.pinch_threshold,
            "displayScale": self.display_scale,
            "externalCorrections": "on" if self.external_corrections else "off",
            "externalCorrectionResidualThreshold": self.residual_threshold,
        }

    def copy(self) -> "Params":
        """复制参数（闸门降级时只改副本，保留请求值用于清单）。"""
        return Params(
            grid_spacing=self.grid_spacing,
            margin=self.margin,
            pinch_threshold=self.pinch_threshold,
            display_scale=self.display_scale,
            external_corrections=self.external_corrections,
            residual_threshold=self.residual_threshold,
            raw=dict(self.raw),
        )


def _number(data: dict[str, Any], key: str, default: float) -> float:
    value = data.get(key, default)
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise EngineError("PARAMS_INVALID", f"参数 {key} 必须是数字，收到 {value!r}", 2)
    return float(value)


def load_params(path: Path | None) -> Params:
    """读取 params.json；文件缺省时全部取默认值。"""
    data: dict[str, Any] = {}
    if path is not None:
        if not path.is_file():
            raise EngineError("PARAMS_NOT_FOUND", f"参数文件不存在: {path}", 2)
        try:
            raw = json.loads(path.read_text(encoding="utf-8-sig"))
        except json.JSONDecodeError as exc:
            raise EngineError("PARAMS_INVALID", f"参数文件不是合法 JSON: {exc}", 2) from exc
        if not isinstance(raw, dict):
            raise EngineError("PARAMS_INVALID", "params.json 顶层必须是对象", 2)
        data = raw

    params = Params(
        grid_spacing=_number(data, "gridSpacing", DEFAULT_GRID_SPACING_M),
        margin=_number(data, "margin", DEFAULT_MARGIN_M),
        pinch_threshold=_number(data, "pinchThreshold", DEFAULT_PINCH_THRESHOLD_M),
        display_scale=_number(data, "displayScale", DEFAULT_DISPLAY_SCALE),
        residual_threshold=_number(
            data, "externalCorrectionResidualThreshold", DEFAULT_RESIDUAL_THRESHOLD_M
        ),
        raw=data,
    )

    flag = data.get("externalCorrections", DEFAULT_EXTERNAL_CORRECTIONS)
    if isinstance(flag, bool):
        params.external_corrections = flag
    elif isinstance(flag, str) and flag.lower() in {"on", "off"}:
        params.external_corrections = flag.lower() == "on"
    else:
        raise EngineError(
            "PARAMS_INVALID", f"externalCorrections 只能是 \"on\"/\"off\"，收到 {flag!r}", 2
        )

    _validate(params)
    return params


def _validate(p: Params) -> None:
    if not (50.0 <= p.grid_spacing <= 1000.0):
        raise EngineError("PARAMS_INVALID", f"gridSpacing 需在 50–1000 m，收到 {p.grid_spacing}", 2)
    if not (0.0 <= p.margin <= 5000.0):
        raise EngineError("PARAMS_INVALID", f"margin 需在 0–5000 m，收到 {p.margin}", 2)
    if not (0.0 <= p.pinch_threshold <= 10.0):
        raise EngineError(
            "PARAMS_INVALID", f"pinchThreshold 需在 0–10 m，收到 {p.pinch_threshold}", 2
        )
    if not (1.0 <= p.display_scale <= 100.0):
        raise EngineError(
            "PARAMS_INVALID", f"displayScale 需在 1–100，收到 {p.display_scale}", 2
        )
    if not (0.0 < p.residual_threshold <= 1000.0):
        raise EngineError(
            "PARAMS_INVALID",
            f"externalCorrectionResidualThreshold 需在 0–1000 m（不含 0），收到 {p.residual_threshold}",
            2,
        )
