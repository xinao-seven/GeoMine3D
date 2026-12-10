"""轻量单元测试（stdlib unittest；不触发 80 s 的完整建模）。

运行::

    D:/anaconda/envs/model_env/python.exe -B -m unittest discover -s tests -t .
"""
from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path

import numpy as np

from gpr_engine.config import EngineError, Params, load_params
from gpr_engine.gate import evaluate_correction_gate, road_residual_stats
from gpr_engine.inputs import Mapping, derive_controls, derive_samples, read_location, read_strata
from gpr_engine.mesh import build_structured_mesh
from gpr_engine.profile import thesis_profile
from gpr_engine.report import _correction_block

ROOT = Path(__file__).resolve().parents[1]
EXAMPLES = ROOT / "examples/input"


class ParamsTest(unittest.TestCase):
    def test_defaults(self):
        params = load_params(None)
        self.assertEqual(params.grid_spacing, 200.0)
        self.assertEqual(params.margin, 0.0)
        self.assertEqual(params.pinch_threshold, 0.15)
        self.assertEqual(params.display_scale, 20.0)
        self.assertEqual(params.residual_threshold, 18.0)
        self.assertTrue(params.external_corrections)
        self.assertTrue(params.is_delivery_default)

    def test_off_and_custom(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "params.json"
            path.write_text(
                json.dumps(
                    {
                        "gridSpacing": 100,
                        "margin": 300,
                        "pinchThreshold": 0.5,
                        "displayScale": 10,
                        "externalCorrections": "off",
                    }
                ),
                encoding="utf-8",
            )
            params = load_params(path)
            self.assertFalse(params.external_corrections)
            self.assertFalse(params.is_delivery_default)
            self.assertEqual(params.caliber, "custom")

    def test_invalid(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "params.json"
            path.write_text(json.dumps({"gridSpacing": 5}), encoding="utf-8")
            with self.assertRaises(EngineError):
                load_params(path)
            path.write_text(json.dumps({"externalCorrections": "maybe"}), encoding="utf-8")
            with self.assertRaises(EngineError):
                load_params(path)


class MeshTest(unittest.TestCase):
    def test_structured_counts_and_order(self):
        origin = np.array([1000.0, 2000.0, 30.0])
        mesh = build_structured_mesh(origin, spacing=200.0, half_extent=6400.0)
        self.assertEqual(len(mesh["xy"]), 65 * 65)
        self.assertEqual(len(mesh["triangles"]), 2 * 64 * 64)
        # 节点编号 i + j*nx：x 随 i 变化，y 随 j 变化。
        np.testing.assert_allclose(mesh["xy"][0], [1000 - 6400, 2000 - 6400])
        np.testing.assert_allclose(mesh["xy"][1], [1000 - 6200, 2000 - 6400])
        np.testing.assert_allclose(mesh["xy"][65], [1000 - 6400, 2000 - 6200])


class InputDerivationTest(unittest.TestCase):
    def test_examples_derive_controls(self):
        location = read_location(EXAMPLES / "location.csv")
        strata = read_strata(EXAMPLES / "strata.csv")
        mapping = Mapping.from_file(EXAMPLES / "layer_mapping.json")
        controls = derive_controls(location, strata, mapping)
        self.assertEqual(controls.hole.nunique(), 182)
        self.assertEqual(sorted(controls.interface.unique().tolist()), list(range(7)))
        # 示例由冻结 controls 反推，煤 3-1 顶底应与原值一致。
        frozen = controls[controls.observed & controls.source_interface.eq(9)]
        self.assertEqual(len(frozen), 182)
        self.assertTrue(np.isfinite(frozen.z).all())
        samples = derive_samples(location, strata, mapping)
        self.assertIsNone(samples)  # 映射里没有岩性类别


class GateTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        import pandas as pd

        cls.controls = pd.read_csv(ROOT / "assets/interface_controls.csv", encoding="utf-8-sig")
        cls.road = ROOT / "assets/road_support.csv"

    def test_real_road_keeps_corrections_on(self):
        params = load_params(None)
        bias, median_abs, holes = road_residual_stats(self.controls, self.road)
        self.assertLess(abs(bias), 5.0)
        self.assertLess(median_abs, 18.0)
        self.assertGreaterEqual(holes, 8)
        gate = evaluate_correction_gate(params, self.controls, self.road)
        self.assertTrue(gate.requested)
        self.assertTrue(gate.enabled)
        self.assertFalse(gate.degraded)
        self.assertEqual(gate.diagnostics(), [])

    def test_shifted_road_degrades(self):
        import pandas as pd

        with tempfile.TemporaryDirectory() as tmp:
            shifted = pd.read_csv(self.road, encoding="utf-8-sig")
            # 常量高程偏移会被 bias 吸收，不触发闸门；这里制造 10 m/km 的倾斜错位。
            shifted["z"] = shifted["z"] + (shifted["x"] - shifted["x"].mean()) / 1000.0 * 10.0
            path = Path(tmp) / "road_support.csv"
            shifted.to_csv(path, index=False, encoding="utf-8-sig")
            gate = evaluate_correction_gate(load_params(None), self.controls, path)
            self.assertTrue(gate.requested)
            self.assertFalse(gate.enabled)
            self.assertTrue(gate.degraded)
            self.assertGreater(gate.residual_median_m, 18.0)
            diagnostics = gate.diagnostics()
            self.assertEqual(diagnostics[0]["code"], "EXTERNAL_CORRECTION_DEGRADED")
            self.assertIn("近孔残差超阈值", diagnostics[0]["message"])

    def test_requested_off_skips_gate(self):
        params = load_params(None)
        params.external_corrections = False
        gate = evaluate_correction_gate(params, self.controls, self.road)
        self.assertFalse(gate.requested)
        self.assertFalse(gate.enabled)
        self.assertFalse(gate.degraded)


class CorrectionBlockTest(unittest.TestCase):
    """P2-4：结构化 note 必须跟随实际生效状态，不能把 off 写成“已启用”。"""

    def _gate(self, requested, degraded=False, residual=None):
        return {
            "requested": requested,
            "enabled": requested == "on" and not degraded,
            "degraded": degraded,
            "thresholdM": 18.0,
            "residualMedianM": residual,
        }

    def test_off_note_says_not_enabled(self):
        params = load_params(None)
        params.external_corrections = False
        block = _correction_block(params, self._gate("off"))
        self.assertEqual(block["requested"], "off")
        self.assertFalse(block["enabled"])
        self.assertEqual(block["note"], "未启用外部修正")
        self.assertFalse(block["terrain"])
        self.assertFalse(block["road"])

    def test_degraded_note_says_not_enabled(self):
        params = load_params(None)
        params.external_corrections = False
        block = _correction_block(params, self._gate("on", degraded=True, residual=21.5))
        self.assertTrue(block["degraded"])
        self.assertFalse(block["enabled"])
        self.assertIn("未启用外部修正", block["note"])
        self.assertIn("21.500", block["note"])

    def test_on_note_says_enabled(self):
        block = _correction_block(load_params(None), self._gate("on", residual=3.2))
        self.assertTrue(block["enabled"])
        self.assertEqual(block["note"], "外部修正已启用")


class ProfileTest(unittest.TestCase):
    def test_default_is_thesis_profile(self):
        profile, deviations = thesis_profile(load_params(None), provenance_match=True)
        self.assertTrue(profile)
        self.assertEqual(deviations, [])

    def test_non_default_params_are_deviations(self):
        params = Params(margin=300.0, grid_spacing=400.0, display_scale=10.0)
        profile, deviations = thesis_profile(params, provenance_match=True)
        self.assertFalse(profile)
        self.assertEqual(len(deviations), 3)
        self.assertTrue(any("margin=300" in item for item in deviations))

    def test_degraded_and_provenance(self):
        params = Params(external_corrections=False)
        profile, deviations = thesis_profile(
            params, provenance_match=False, degraded=True, degraded_reason="residual"
        )
        self.assertFalse(profile)
        self.assertTrue(any("近孔残差超阈值降级" in item for item in deviations))
        self.assertTrue(any("provenance" in item for item in deviations))


if __name__ == "__main__":
    unittest.main()
