"""stdout 进度协议：``[progress] {"stage":...,"percent":...,"message":...}``。

Java 侧（W7-02 SSE）逐行解析 stdout；非 ``[progress]`` 行一律忽略。管线自身
的打印会重定向到 stderr，因此 stdout 只承载协议行。

百分比单调不回退；长阶段（建模约 80 s）由心跳线程每 10 s 补一帧当前阶段，
避免前端误判卡死。
"""
from __future__ import annotations

import json
import sys
import threading
import time
from typing import TextIO


class Reporter:
    def __init__(self, stream: TextIO | None = None, heartbeat_seconds: float = 10.0):
        self.stream = stream or sys.stdout
        self.percent = 0.0
        self.stage = "PENDING"
        self.message = ""
        self.base_message = ""
        self._lock = threading.Lock()
        self._stop = threading.Event()
        self._heartbeat_seconds = heartbeat_seconds
        self._thread: threading.Thread | None = None
        self._started = time.monotonic()

    # ---- 协议输出 -------------------------------------------------------
    def emit(
        self,
        stage: str,
        percent: float,
        message: str,
        *,
        force: bool = False,
        heartbeat: bool = False,
    ) -> None:
        with self._lock:
            if not heartbeat:
                self.base_message = message
            percent = max(self.percent, float(percent))
            if not force and percent == self.percent and stage == self.stage and message == self.message:
                return
            self.percent = max(0.0, min(100.0, percent))
            self.stage = stage
            self.message = message
            payload = {"stage": stage, "percent": round(self.percent, 1), "message": message}
            self.stream.write("[progress] " + json.dumps(payload, ensure_ascii=False) + "\n")
            self.stream.flush()

    def stage_start(self, stage: str, percent: float, message: str) -> None:
        self.emit(stage, percent, message, force=True)

    def fail(self, stage: str, message: str) -> None:
        self.emit(stage, self.percent, message, force=True)

    # ---- 心跳 -----------------------------------------------------------
    def start_heartbeat(self) -> None:
        if self._thread is not None:
            return
        self._thread = threading.Thread(target=self._beat, name="progress-heartbeat", daemon=True)
        self._thread.start()

    def _beat(self) -> None:
        while not self._stop.wait(self._heartbeat_seconds):
            elapsed = time.monotonic() - self._started
            self.emit(
                self.stage,
                self.percent,
                f"{self.base_message}（已运行 {elapsed:.0f} s）",
                force=True,
                heartbeat=True,
            )

    def stop_heartbeat(self) -> None:
        self._stop.set()
        if self._thread is not None:
            self._thread.join(timeout=2.0)
            self._thread = None
