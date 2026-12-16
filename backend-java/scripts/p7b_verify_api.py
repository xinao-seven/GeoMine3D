#!/usr/bin/env python3
"""Read-only post-cleanup API verification for P7b (owner-approved Plan B).

Checks the delivery backend (default http://127.0.0.1:18080) after the Plan B
cleanup: 1 project, 2 READY versions (7 formal active, 8 resource source),
v7/v8 asset hashes and files, 12/268 snapshot + 182/3268 RESOURCE tree,
B—B' section 8 objects/27 rings, corridor, virtual borehole, auxiliary models,
settlement field files, formal bookmark, publications/imports/audits/modeling
task/visual preferences, and 404s for removed projects/versions/bookmarks.
No credentials are printed or written; it logs in with the local demo admin
(default Admin@12345, override with P7B_ADMIN_PASSWORD).
"""
from __future__ import annotations

import datetime
import hashlib
import json
import os
import sys
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(Path(__file__).resolve().parent))
import p7b_cleanup as p7b  # noqa: E402

BASE = os.environ.get("P7B_API_BASE", "http://127.0.0.1:18080").rstrip("/")
ADMIN_PASSWORD = os.environ.get("P7B_ADMIN_PASSWORD", "Admin@12345")
OUT = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / "docs/v2-p7/p7b/api-verify-planb-result.json"

checks: list[dict] = []


def check(name: str, ok: bool, detail: object = "") -> None:
    checks.append({"name": name, "ok": bool(ok), "detail": str(detail)})
    print(("PASS " if ok else "FAIL ") + name + ((" | " + str(detail)[:180]) if detail != "" else ""))


def req(method: str, path: str, body=None, token: str | None = None, raw: bool = False):
    data = json.dumps(body, ensure_ascii=False).encode("utf-8") if body is not None else None
    headers = {"Content-Type": "application/json"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    r = urllib.request.Request(BASE + path, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(r, timeout=240) as resp:
            b = resp.read()
            return resp.status, (b if raw else (json.loads(b) if b else None)), dict(resp.headers.items())
    except urllib.error.HTTPError as e:
        b = e.read()
        return e.code, (b if raw else b.decode("utf-8", "replace")), (dict(e.headers.items()) if e.headers else {})


def data_of(resp_json):
    return resp_json.get("data") if isinstance(resp_json, dict) else None


def main() -> int:
    # 0) auth
    st, login, _ = req("POST", "/api/v1/auth/login", {"username": "admin", "password": ADMIN_PASSWORD})
    check("POST /api/v1/auth/login (admin) -> 200", st == 200, f"status={st}")
    if st != 200:
        return fail()
    token = login["data"]["accessToken"]
    user = login["data"]["user"]
    check("admin user is id 1 ADMIN", user["id"] == "1" and user["role"] == "ADMIN",
          f"id={user['id']} role={user['role']}")

    # 1) projects
    st, body, _ = req("GET", "/api/v1/projects", token=token)
    projects = data_of(body) or []
    check("GET /projects -> exactly 1 project id 7 锦界煤矿三维地质模型",
          st == 200 and len(projects) == 1 and projects[0]["id"] == "7"
          and projects[0]["name"] == "锦界煤矿三维地质模型",
          f"status={st} projects={[(p['id'], p['name']) for p in projects]}")
    p7 = projects[0] if projects else {}
    check("project 7 activeVersionId == 7 (not archived)", p7.get("activeVersionId") == "7",
          f"activeVersionId={p7.get('activeVersionId')}")

    # 2) versions
    st, body, _ = req("GET", "/api/v1/projects/7/versions", token=token)
    versions = data_of(body) or []
    vmap = {v["id"]: v for v in versions}
    check("GET /projects/7/versions -> exactly 2 READY versions (7 formal, 8 resource source)",
          st == 200 and sorted(vmap) == ["7", "8"] and all(v["state"] == "READY" for v in versions),
          f"versions={[(v['id'], v['versionNo'], v['state'], v['label']) for v in versions]}")
    for vid, expected in (("7", p7b.EXPECTED), ("8", p7b.V8_EXPECTED)):
        v = vmap.get(vid)
        ok = bool(v) and v["catalogSha256"] == expected["catalogSha256"] \
            and v["packageManifestSha256"] == expected["packageManifestSha256"] \
            and v["boreholeSnapshotSha256"] == expected["boreholeSnapshotSha256"]
        check(f"version {vid} READY + three identity hashes match", ok,
              f"catalog={v['catalogSha256'][:16] if v else None} "
              f"manifest={v['packageManifestSha256'][:16] if v else None} "
              f"snapshot={v['boreholeSnapshotSha256'][:16] if v else None}")
        stv, vbody, _ = req("GET", f"/api/v1/projects/7/versions/{vid}", token=token)
        vd = data_of(vbody) or {}
        check(f"GET /projects/7/versions/{vid} -> 200 label/displayZScale",
              stv == 200 and vd.get("id") == vid,
              f"status={stv} label={vd.get('label')} zScale={vd.get('displayZScale')}")

    # 3) assets metadata + representative files
    asset_ids: dict[str, dict[str, str]] = {}
    for vid, expected in (("7", p7b.EXPECTED), ("8", p7b.V8_EXPECTED)):
        st, body, _ = req("GET", f"/api/v1/projects/7/versions/{vid}/assets", token=token)
        assets = data_of(body) or []
        amap = {a["code"]: a for a in assets}
        asset_ids[vid] = {a["code"]: a["id"] for a in assets}
        ok = (st == 200 and len(assets) == 8 and set(amap) == set(expected["assetHashes"])
              and all(amap[c]["renderSha256"] == expected["assetHashes"][c]
                      and amap[c]["shellSha256"] == expected["assetHashes"][c] for c in amap))
        check(f"GET /projects/7/versions/{vid}/assets -> 8 assets with matching render/shell hashes",
              ok, f"codes={sorted(amap)} hashes_match={ok}")
    for vid, code in (("7", "L01"), ("8", "U04F1")):
        aid = asset_ids[vid][code]
        expected_sha = (p7b.EXPECTED if vid == "7" else p7b.V8_EXPECTED)["assetHashes"][code]
        st, body, _ = req("GET", f"/api/v1/projects/7/versions/{vid}/assets/{aid}/file?variant=render",
                          token=token, raw=True)
        sha = hashlib.sha256(body).hexdigest() if st == 200 else None
        check(f"asset file v{vid} {code} (render) -> 200, sha256 matches",
              st == 200 and sha == expected_sha and len(body) > 0,
              f"status={st} bytes={len(body) if isinstance(body, bytes) else None} sha={sha[:16] if sha else None}")

    # 4) boreholes
    def borehole_counts(path: str):
        st_, body_, _ = req("GET", path, token=token)
        d = data_of(body_)
        if st_ != 200 or not isinstance(d, list):
            return st_, None, None
        return st_, len(d), sum(len(h.get("segments") or []) for h in d)

    st, holes, segs = borehole_counts("/api/v1/projects/7/versions/7/boreholes")
    check("GET v7 boreholes?scope=SNAPSHOT (default) -> 12 holes / 268 segments",
          st == 200 and holes == 12 and segs == 268, f"status={st} holes={holes} segs={segs}")
    st, holes8, segs8 = borehole_counts("/api/v1/projects/7/versions/8/boreholes")
    check("GET v8 boreholes?scope=SNAPSHOT -> 182 holes / 765 segments",
          st == 200 and holes8 == 182 and segs8 == 765, f"status={st} holes={holes8} segs={segs8}")
    st, rholes, rsegs = borehole_counts("/api/v1/projects/7/versions/7/boreholes?scope=RESOURCE")
    check("GET v7 boreholes?scope=RESOURCE -> 182 holes / 3268 segments (P5 resource tree intact)",
          st == 200 and rholes == 182 and rsegs == 3268, f"status={st} holes={rholes} segs={rsegs}")

    # 5) analysis
    section_body = {"modelVersionId": 7, "a": {"x": 37421672.485, "y": 4300144.085},
                    "b": {"x": 37434472.485, "y": 4300144.085}, "corridorHalfWidthM": 300.0}
    st, body, _ = req("POST", "/api/v1/projects/7/analysis/section", section_body, token=token)
    sec = data_of(body) or {}
    check("POST analysis/section B—B' v7 -> 8 objects / 27 rings (length 12800, z 1041..1293.34)",
          st == 200 and sec.get("objectCount") == 8 and sec.get("ringCount") == 27
          and abs(sec.get("lengthM", 0) - 12800.0) < 1e-6
          and abs((sec.get("zRangeM") or [0, 0])[0] - 1041.0) < 1e-6
          and abs((sec.get("zRangeM") or [0, 0])[1] - 1293.34) < 1e-6
          and sec.get("skipped") == [],
          f"status={st} objects={sec.get('objectCount')} rings={sec.get('ringCount')} z={sec.get('zRangeM')}")
    corr_inline = sec.get("corridor")
    check("section inline corridor -> 12 holes / 268 segments",
          bool(corr_inline) and corr_inline["holeCount"] == 12 and corr_inline["segmentCount"] == 268,
          f"corridor={None if not corr_inline else (corr_inline['holeCount'], corr_inline['segmentCount'])}")
    st, body, _ = req("POST", "/api/v1/projects/7/analysis/section-boreholes", section_body, token=token)
    corr = data_of(body) or {}
    check("POST analysis/section-boreholes v7 -> 12 holes / 268 segments",
          st == 200 and corr.get("holeCount") == 12 and corr.get("segmentCount") == 268,
          f"status={st} holes={corr.get('holeCount')} segs={corr.get('segmentCount')}")
    res_corr_body = dict(section_body, useResourceBoreholes=True)
    st, body, _ = req("POST", "/api/v1/projects/7/analysis/section-boreholes", res_corr_body, token=token)
    rcorr = data_of(body) or {}
    check("POST analysis/section-boreholes v7 useResourceBoreholes=true -> 200 (16 holes / 305 segments)",
          st == 200 and rcorr.get("holeCount") == 16 and rcorr.get("segmentCount") == 305,
          f"status={st} holes={rcorr.get('holeCount')} segs={rcorr.get('segmentCount')}")
    st, body, _ = req("POST", "/api/v1/projects/7/analysis/virtual-borehole",
                      {"modelVersionId": 7, "point": {"x": 37428072.485, "y": 4300144.085}}, token=token)
    virt = data_of(body) or {}
    coal = next((l for l in (virt.get("layers") or []) if l["layerName"] == "煤3-1"), None)
    check("POST analysis/virtual-borehole v7 midpoint -> usedNeighbors 8, nearest J707 186.95m, 煤3-1 104.80/108.04/3.23",
          st == 200 and virt.get("usedNeighbors") == 8
          and (virt.get("neighbors") or [{}])[0].get("code") == "J707"
          and abs(virt.get("nearestDistanceM", 0) - 186.95) < 1e-6 and coal is not None
          and abs(coal["topDepthM"] - 104.80) < 1e-6
          and abs(coal["bottomDepthM"] - 108.04) < 1e-6
          and abs(coal["thicknessM"] - 3.23) < 1e-6,
          f"status={st} used={virt.get('usedNeighbors')} "
          f"nearest={(virt.get('neighbors') or [{}])[0].get('code')} "
          f"coal={None if not coal else (coal['topDepthM'], coal['bottomDepthM'], coal['thicknessM'])}")
    st, body, _ = req("POST", "/api/v1/projects/7/analysis/virtual-borehole",
                      {"modelVersionId": 7, "point": {"x": 37428072.485, "y": 4300144.085},
                       "useResourceBoreholes": True}, token=token)
    vres = data_of(body) or {}
    check("POST analysis/virtual-borehole v7 useResourceBoreholes=true -> 200 with layers",
          st == 200 and len(vres.get("layers") or []) > 0,
          f"status={st} used={vres.get('usedNeighbors')} layers={len(vres.get('layers') or [])}")

    # 6) auxiliary models + files
    st, body, _ = req("GET", "/api/v1/projects/7/versions/7/auxiliary-models", token=token)
    aux = data_of(body) or []
    amap = {a["kind"]: a for a in aux}
    aux_ok = (st == 200 and set(amap) == {"roadway", "workingFace"} and all(
        amap[k]["fileSha256"] == p7b.EXPECTED["auxiliary"][k]["fileSha256"]
        and amap[k]["alignmentSha256"] == p7b.EXPECTED["auxiliary"][k]["alignmentSha256"]
        and amap[k]["modelVersionId"] == "7" for k in amap))
    check("GET v7 auxiliary-models -> 2 (roadway, workingFace) with formal hashes", aux_ok,
          f"status={st} kinds={sorted(amap)}")
    for kind, aid in (("roadway", "1"), ("workingFace", "2")):
        st, body, _ = req("GET", f"/api/v1/projects/7/versions/7/auxiliary-models/{aid}/file",
                          token=token, raw=True)
        sha = hashlib.sha256(body).hexdigest() if st == 200 else None
        check(f"auxiliary {kind} file -> 200, sha256 matches",
              st == 200 and sha == p7b.EXPECTED["auxiliary"][kind]["fileSha256"],
              f"status={st} bytes={len(body) if isinstance(body, bytes) else None} sha={sha[:16] if sha else None}")

    # 7) settlement
    st, body, _ = req("GET", "/api/v1/projects/7/versions/7/settlement-fields", token=token)
    fields = data_of(body) or []
    f = fields[0] if st == 200 and fields else None
    check("GET v7 settlement-fields -> 1 formal_8obj_pim_v1 with formal hashes",
          f is not None and len(fields) == 1 and f["fieldName"] == "formal_8obj_pim_v1"
          and f["modelVersionId"] == "7"
          and f["dataSha256"] == p7b.EXPECTED["settlement"]["dataSha256"]
          and f["manifestSha256"] == p7b.EXPECTED["settlement"]["manifestSha256"]
          and f["npzSha256"] == p7b.EXPECTED["settlement"]["npzSha256"] and f["stageCount"] == 4,
          f"status={st} fields={[(x['id'], x['fieldName'], x['modelVersionId']) for x in fields]}")
    st, body, _ = req("GET", "/api/v1/projects/7/versions/7/settlement-fields/1/manifest", token=token, raw=True)
    sha = hashlib.sha256(body).hexdigest() if st == 200 else None
    check("settlement manifest -> 200, sha256 matches",
          st == 200 and sha == p7b.EXPECTED["settlement"]["manifestSha256"],
          f"status={st} bytes={len(body) if isinstance(body, bytes) else None} sha={sha[:16] if sha else None}")
    st, body, _ = req("GET", "/api/v1/projects/7/versions/7/settlement-fields/1/data", token=token, raw=True)
    sha = hashlib.sha256(body).hexdigest() if st == 200 else None
    check("settlement data -> 200, sha256 matches",
          st == 200 and sha == p7b.EXPECTED["settlement"]["dataSha256"],
          f"status={st} bytes={len(body) if isinstance(body, bytes) else None} sha={sha[:16] if sha else None}")

    # 8) bookmarks
    st, body, _ = req("GET", "/api/v1/projects/7/section-bookmarks?page=1&pageSize=50", token=token)
    bms = data_of(body) or []
    meta = body.get("meta") if isinstance(body, dict) else None
    fb = p7b.FORMAL_BOOKMARK
    b = bms[0] if st == 200 and len(bms) == 1 else None
    bookmark_ok = (b is not None and meta and meta["total"] == 1 and b["name"] == fb["name"]
                   and b["ownerId"] == "1" and b["modelVersionId"] == "7"
                   and b["a"]["x"] == fb["ax"] and b["a"]["y"] == fb["ay"]
                   and b["b"]["x"] == fb["bx"] and b["b"]["y"] == fb["by"]
                   and b["retainedSide"] == fb["retainedSide"]
                   and b["corridorHalfWidthM"] == fb["corridorHalfWidthM"]
                   and b["displayZScale"] == fb["displayZScale"] and len(b["layerStates"]) == 2)
    check("GET /projects/7/section-bookmarks -> 1 formal 'B—B′ 主剖面' (v7, admin, bookmark 84 geometry)",
          bookmark_ok,
          f"status={st} total={meta['total'] if meta else None} "
          f"items={[(x['id'], x['name'], x['ownerId'], x['modelVersionId']) for x in bms]}")
    if b:
        st, body, _ = req("GET", f"/api/v1/projects/7/section-bookmarks/{b['id']}", token=token)
        one = data_of(body) or {}
        check("GET formal bookmark by id -> 200 round-trip matches",
              st == 200 and one.get("id") == b["id"] and one.get("name") == fb["name"]
              and one.get("a") == b["a"] and one.get("b") == b["b"],
              f"status={st} id={one.get('id')}")
    for bid in (6, 8, 9, 84):
        st, _, _ = req("GET", f"/api/v1/projects/7/section-bookmarks/{bid}", token=token)
        check(f"GET removed test bookmark {bid} on project 7 -> 404", st == 404, f"status={st}")

    # 9) publications / imports / audit / modeling / prefs
    st, body, _ = req("GET", "/api/v1/projects/7/version-publications", token=token)
    pubs = data_of(body) or []
    check("GET version-publications -> 1 record id 9 (from 8 -> to 7, PUBLISH)",
          st == 200 and len(pubs) == 1 and pubs[0]["id"] == "9"
          and pubs[0]["fromVersionId"] == "8" and pubs[0]["toVersionId"] == "7"
          and pubs[0]["action"] == "PUBLISH", f"status={st} pubs={pubs}")

    st7, b7, _ = req("GET", "/api/v1/projects/7/package-imports/7", token=token)
    st9, b9, _ = req("GET", "/api/v1/projects/7/package-imports/9", token=token)
    st8, _, _ = req("GET", "/api/v1/projects/7/package-imports/8", token=token)
    imp7, imp9 = data_of(b7) or {}, data_of(b9) or {}
    check("GET package-imports 7 (v7) and 9 (v8) -> 200 SUCCESS; import 8 removed -> 404",
          st7 == 200 and st9 == 200 and st8 == 404
          and imp7.get("status") == "SUCCESS" and imp9.get("status") == "SUCCESS"
          and (imp7.get("version") or {}).get("id") == "7"
          and (imp9.get("version") or {}).get("id") == "8",
          f"st7={st7} st9={st9} st8={st8} "
          f"v7={(imp7.get('version') or {}).get('id')} v8={(imp9.get('version') or {}).get('id')}")

    st, body, _ = req("GET", "/api/v1/projects/7/audit-events?limit=100", token=token)
    audits = data_of(body) or []
    aud_ids = sorted(int(a["id"]) for a in audits) if st == 200 else []
    check("GET audit-events -> 11 kept v7/v8 records (ids 13,14,16-22,24,25)",
          st == 200 and aud_ids == p7b.EXPECTED["keptAuditEventIds"]
          and all(a["projectId"] == "7" and a.get("modelVersionId") in ("7", "8", None) for a in audits),
          f"status={st} ids={aud_ids}")

    st, body, _ = req("GET", "/api/v1/projects/7/modeling-tasks?page=1&pageSize=20", token=token)
    tasks = data_of(body) or []
    tmeta = body.get("meta") if isinstance(body, dict) else {}
    t1 = tasks[0] if st == 200 and len(tasks) == 1 else None
    check("GET modeling-tasks -> 1 task id 1 (version 8, import 9, SUCCEEDED)",
          t1 is not None and tmeta.get("total") == 1 and t1["id"] == "1"
          and t1.get("versionId") == "8" and t1.get("importRunId") == "9"
          and t1["status"] == "SUCCEEDED" and t1["label"] == "模型生成示例",
          f"status={st} total={tmeta.get('total')} "
          f"task={None if not t1 else (t1['id'], t1['label'], t1.get('versionId'), t1.get('importRunId'), t1['status'])}")
    st, body, _ = req("GET", "/api/v1/projects/7/modeling-tasks/1", token=token)
    task1 = data_of(body) or {}
    check("GET modeling-tasks/1 -> 200 version 8 / import 9 / SUCCEEDED",
          st == 200 and task1.get("versionId") == "8" and task1.get("importRunId") == "9"
          and task1.get("status") == "SUCCEEDED",
          f"status={st} versionId={task1.get('versionId')} importRunId={task1.get('importRunId')}")
    st, body, _ = req("GET", "/api/v1/projects/7/modeling-tasks/1/audit", token=token)
    taskaud = data_of(body) or []
    taids = sorted(int(a["id"]) for a in taskaud) if st == 200 else []
    check("GET modeling-tasks/1/audit -> 4 events (16,17,18,19)",
          st == 200 and taids == [16, 17, 18, 19], f"status={st} ids={taids}")

    for vid, rev in (("7", 299), ("8", 70)):
        st, body, _ = req("GET", f"/api/v1/projects/7/versions/{vid}/visual-preferences/me", token=token)
        pref = data_of(body) or {}
        check(f"GET visual-preferences/me v{vid} -> 200 revision >= {rev} (live edits allowed)",
              st == 200 and isinstance(pref.get("revision"), int) and pref.get("revision") >= rev
              and pref.get("versionId") == vid and pref.get("userId") == "1",
              f"status={st} rev={pref.get('revision')}")
    st, _, _ = req("GET", "/api/v1/projects/7/versions/9/visual-preferences/me", token=token)
    check("GET visual-preferences for removed version 9 -> 404", st == 404, f"status={st}")

    # 10) removed -> 404
    for pid in (1, 2, 3, 4, 5, 6, 8):
        st, _, _ = req("GET", f"/api/v1/projects/{pid}", token=token)
        check(f"GET removed project {pid} -> 404", st == 404, f"status={st}")
    for vid in (1, 2, 3, 4, 5, 6, 9):
        st, _, _ = req("GET", f"/api/v1/projects/7/versions/{vid}", token=token)
        check(f"GET removed version 7/{vid} -> 404", st == 404, f"status={st}")
    st, _, _ = req("GET", "/api/v1/projects/8/versions/9", token=token)
    check("GET removed project 8/version 9 -> 404", st == 404, f"status={st}")

    return finish()


def fail() -> int:
    return finish()


def finish() -> int:
    result = {
        "schema": "p7b-api-verify-plan-b-v1",
        "checkedAtUtc": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "backend": BASE,
        "ok": bool(checks) and all(c["ok"] for c in checks),
        "checks": checks,
    }
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"\nTOTAL {sum(c['ok'] for c in checks)}/{len(checks)} ok={result['ok']} -> {OUT}")
    return 0 if result["ok"] else 1


if __name__ == "__main__":
    sys.exit(main())
