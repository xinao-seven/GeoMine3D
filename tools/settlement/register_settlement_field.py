#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""把生成好的模拟沉陷场登记到 Java `/settlement-fields`（P4）。

浏览器不再读取任何静态沉陷目录；登记后前端按 `id` 走 Java 接口：
manifest / data 内容寻址（ETag=sha256），profile 由 Java 采样。

示例::

    python tools/settlement/register_settlement_field.py \
        --project 7 --version 7 --field-name formal_8obj_pim_v1

默认从环境变量读取管理员账号：`P4_ADMIN`（admin）/ `P4_ADMIN_PASSWORD`。
"""
from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path

import requests

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")

DEFAULT_BASE = "http://127.0.0.1:18080/api/v1"
# 仓库内已入库的正式生成物（deploy-data/settlement/formal_8obj），可用 --out-dir 覆盖
DEFAULT_OUT_DIR = Path(__file__).resolve().parents[2] / "deploy-data/settlement/formal_8obj"


def login(base: str, username: str, password: str) -> str:
    response = requests.post(f"{base}/auth/login", json={"username": username, "password": password},
                             timeout=30)
    response.raise_for_status()
    token = (response.json().get("data") or {}).get("accessToken")
    if not token:
        raise RuntimeError("登录响应缺少 accessToken")
    return token


def etag_of(response: requests.Response) -> str:
    return response.headers.get("ETag", "")


def main() -> int:
    parser = argparse.ArgumentParser(description="登记模拟沉陷场到 Java")
    parser.add_argument("--base", default=os.environ.get("P4_BASE", DEFAULT_BASE))
    parser.add_argument("--project", default=os.environ.get("P4_PROJECT", "7"))
    parser.add_argument("--version", default=os.environ.get("P4_VERSION", "7"))
    parser.add_argument("--field-name", default="formal_8obj_pim_v1")
    parser.add_argument("--out-dir", default=str(DEFAULT_OUT_DIR))
    parser.add_argument("--username", default=os.environ.get("P4_ADMIN", "admin"))
    parser.add_argument("--password", default=os.environ.get("P4_ADMIN_PASSWORD", "Admin@12345"))
    parser.add_argument("--json-out", default="", help="把登记与 ETag 结果写入 JSON（证据用）")
    args = parser.parse_args()

    out_dir = Path(args.out_dir).resolve()
    manifest = out_dir / "manifest.json"
    data = out_dir / "settlement_field.bin"
    npz = out_dir / "settlement_field.npz"
    for path in (manifest, data, npz):
        if not path.is_file():
            print(f"[失败] 缺少生成物: {path}", file=sys.stderr)
            return 1

    token = login(args.base, args.username, args.password)
    headers = {"Authorization": f"Bearer {token}"}
    url = f"{args.base}/projects/{args.project}/versions/{args.version}/settlement-fields"
    with manifest.open("rb") as manifest_handle, data.open("rb") as data_handle, npz.open("rb") as npz_handle:
        response = requests.post(
            url,
            headers=headers,
            data={"fieldName": args.field_name},
            files={
                "manifest": ("manifest.json", manifest_handle, "application/json"),
                "data": ("settlement_field.bin", data_handle, "application/octet-stream"),
                "npz": ("settlement_field.npz", npz_handle, "application/octet-stream"),
            },
            timeout=300,
        )
    if not response.ok:
        print(f"[失败] HTTP {response.status_code}: {response.text[:800]}", file=sys.stderr)
        return 1
    body = response.json().get("data") or {}
    field = body.get("field") or {}
    if field.get("dataKind") != "simulated":
        print(f"[失败] dataKind 不是 simulated: {field.get('dataKind')}", file=sys.stderr)
        return 1

    field_id = str(field.get("id"))
    manifest_response = requests.get(f"{url}/{field_id}/manifest", headers=headers, timeout=60)
    data_response = requests.get(f"{url}/{field_id}/data", headers=headers, timeout=120)
    manifest_response.raise_for_status()
    data_response.raise_for_status()
    manifest_etag = etag_of(manifest_response)
    data_etag = etag_of(data_response)
    manifest_304 = requests.get(f"{url}/{field_id}/manifest", headers={
        **headers, "If-None-Match": manifest_etag}, timeout=60).status_code
    data_304 = requests.get(f"{url}/{field_id}/data", headers={
        **headers, "If-None-Match": data_etag}, timeout=120).status_code

    summary = {
        "projectId": str(args.project),
        "versionId": str(args.version),
        "fieldId": field_id,
        "fieldName": field.get("fieldName"),
        "dataKind": field.get("dataKind"),
        "reused": body.get("reused"),
        "stageCount": field.get("stageCount"),
        "layerCount": field.get("layerCount"),
        "vertexCount": field.get("vertexCount"),
        "maxSubsidenceM": field.get("maxSubsidenceM"),
        "dataSha256": field.get("dataSha256"),
        "manifestSha256": field.get("manifestSha256"),
        "npzSha256": field.get("npzSha256"),
        "manifestEtag": manifest_etag,
        "dataEtag": data_etag,
        "manifest304": manifest_304,
        "data304": data_304,
    }
    print(json.dumps(summary, ensure_ascii=False, indent=2))
    if args.json_out:
        Path(args.json_out).parent.mkdir(parents=True, exist_ok=True)
        Path(args.json_out).write_text(json.dumps(summary, ensure_ascii=False, indent=2) + "\n",
                                       encoding="utf-8")
    ok = (field.get("stageCount") == 4 and field.get("layerCount") == 8
          and field.get("vertexCount") == 344047 and body.get("reused") in (True, False)
          and manifest_304 == 304 and data_304 == 304)
    print("[PASS] 登记、4 阶段、8 对象、344047 顶点、ETag/304" if ok else "[FAIL] 登记结果与预期不符")
    return 0 if ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
