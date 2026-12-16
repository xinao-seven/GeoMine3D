#!/usr/bin/env python3
"""P7b §6 data cleanup for the GeoMine3D Java delivery database (owner-approved Plan B).

Plan B keeps project 7 "锦界煤矿三维地质模型" plus TWO READY versions:
  * version 7 - the formal 12-04 package (active version, 8 assets / 12 boreholes /
    268 segments, P3 auxiliary models, P4 settlement field, visual preference id=1,
    publication id=9, import run id=7, section cache 2439, audits 13/14/20/21/22/24/25);
  * version 8 - the P5 borehole resource source version (8 assets / 182 boreholes /
    765 segments, borehole_resource_sources 7->8, borehole_log_segments 3268,
    modeling task id=1, import run id=9, visual preference id=2, section cache 60,
    audits 16/17/18/19, and the MinIO modeling-tasks/1/ inputs).

Two-phase, auditable operational cleanup (no public delete API is added):

  Phase 1 (single transaction):
    Removes test projects 1-6/8 and their versions, project 7 versions other than
    7/8 (1-6, 9), test bookmarks 6/8/9/84, test-only audit/import/publication rows
    and section cache for removed versions. Publication id=9 keeps from=8 -> to=7
    (version 8 is retained, so it is no longer nulled). Test project-level rows
    outside the kept versions are removed; kept versions 7/8 stay byte-for-byte.

  Phase 2 (only with --purge-orphan-blobs, after phase 1 commit and
    verification): deletes file_blobs rows that are no longer referenced by any
    retained record (Plan B: 8 orphan rows / 85,021 bytes). With --purge-minio
    (only allowed on the delivery DB with --confirm-delivery) the matching MinIO
    objects are deleted through the S3 API. modeling-tasks/1/ is retained under
    Plan B because modeling task 1 is kept.

Safety:
  * --dry-run (default) runs the whole transaction and verification, prints
    the result, then ROLLBACKs.
  * --verify-only is a read-only verification of the post-cleanup state
    (expects the formal bookmark and zero orphan blobs).
  * --execute requires --backup-dir whose manifest.json SHA-256 hashes are
    verified before any statement runs. Against the production database name
    (geomine3d) it additionally requires --confirm-delivery (owner approval).
  * No credentials are printed. MySQL credentials come from environment
    variables (MYSQL_ROOT_PASSWORD / MYSQL_PWD / DB_PASSWORD) and are passed
    to the container through MYSQL_PWD.
  * Unexpected projects/versions (not in the audited P7b removal lists) or an
    active-version pointer not already on project 7 / version 7 abort the run.

Usage:
  python backend-java/scripts/p7b_cleanup.py --dry-run \
      --db geomine3d_p7_dryrun --backup-dir E:/orca_work/GeoMine3D/backups/p7b-...

  # Only after owner confirmation, in a low-write window:
  python backend-java/scripts/p7b_cleanup.py --execute --confirm-delivery \
      --backup-dir E:/orca_work/GeoMine3D/backups/p7b-... \
      --purge-orphan-blobs --json-out docs/v2-p7/p7b/execute-result.json

  # Read-only post-execution verification:
  python backend-java/scripts/p7b_cleanup.py --verify-only \
      --json-out docs/v2-p7/p7b/verify-after.json
"""
from __future__ import annotations

import argparse
import datetime
import hashlib
import hmac
import json
import os
import subprocess
import sys
import urllib.parse
import urllib.request
from pathlib import Path

# ---------------------------------------------------------------------------
# Audited P7b constants (owner-approved Plan B; see docs/v2-p7/p7b/PLAN.md)
# ---------------------------------------------------------------------------
FORMAL_PROJECT_ID = 7
FORMAL_VERSION_ID = 7
RESOURCE_SOURCE_VERSION_ID = 8
KEPT_VERSION_IDS = [FORMAL_VERSION_ID, RESOURCE_SOURCE_VERSION_ID]
PRODUCTION_DB = "geomine3d"

REMOVABLE_PROJECT_IDS = [1, 2, 3, 4, 5, 6, 8]
# Audit starting point: versions 1-6 and 9 are removed; version 8 is kept under Plan B.
REMOVABLE_VERSION_IDS = [1, 2, 3, 4, 5, 6, 9]
TEST_BOOKMARK_IDS = [6, 8, 9, 84]
# project 7 test-only audit rows: 15 = failed import test, 23 = failed aux register test.
# v8 formal/modeling rows 16/17/18/19 are kept under Plan B.
TEST_AUDIT_EVENT_IDS = [15, 23]
REMOVABLE_AUDIT_EVENT_IDS = [15, 23]
# project 7 failed test import run (id 8); import run 9 (v8 modeling) is kept.
TEST_IMPORT_RUN_IDS = [8]
# Modeling task 1 ("模型生成示例", v8, import 9) is kept under Plan B.
KEPT_MODELING_TASK_IDS = [1]
REMOVED_MODELING_TASK_IDS: list[int] = []

# Orphan file_blobs expected after Plan B phase 1 (test project blobs only):
# 32 total - 17 kept (v7 formal records) - 7 kept (v8 identity/assets) = 8 rows / 85,021 bytes.
KNOWN_TEST_ORPHAN_HASHES = {
    "16cfa60f90a6bd600026acea00e1743e194b93d7f17e21f564b6b0c69c0e6a13",  # 21 B, version 1 asset
    "6c5e4d7566a0c4f30e6960075018a2404a7461f6b63031c70cf69c8d660a83bc",  # 14 B, version 1 asset
    "f5173b15d92cccf72567dc0bf5c27346e4fbbba7af9d5d19e9aa6fabdad68de8",  # 20 B, version 1 asset
    "b9d78dc1bfa9bdf42a7a1af8949523a65d60cc082d0ea8a7523599f0bede009c",  # 13 B, version 1 asset
    "d77eba15bbc3ac22a1641afbb8b7d8bde1acf8e766dbb95b93b4ffd06bcfd0bc",  # 4473 B, versions 3/4 manifest
    "dafb5334baa2886e3776fd868d8e5d1fdd87fca174d0a8597a90df78a8bc5585",  # 75976 B, versions 3/4 snapshot
    "5c5abdf0768519eb0dd27d125b7243fedaca8c0a357395dd8b691fbc7609c229",  # 31 B, version 5 snapshot
    "a67acb2f18ba216480cbdfa97e29a792aba679258702672b0636fb979fc7f2c7",  # 4473 B, version 5 manifest
}
EXPECTED_TEST_ORPHAN_COUNT = 8
EXPECTED_TEST_ORPHAN_BYTES = 85021

FORMAL_BOOKMARK = {
    "name": "B—B′ 主剖面",
    "projectId": FORMAL_PROJECT_ID,
    "modelVersionId": FORMAL_VERSION_ID,
    "ownerId": 1,
    "ax": 37421672.485,
    "ay": 4300144.085,
    "bx": 37434472.485,
    "by": 4300144.085,
    "corridorHalfWidthM": 300.0,
    "retainedSide": "LEFT",
    "displayZScale": 20.0,
    "camera": {
        "up": {"x": 0.0, "y": 0.0, "z": 1.0},
        "zoom": 1.5,
        "targetM": {"x": 37428072.485, "y": 4300344.085, "z": 1100.0},
        "positionM": {"x": 37428072.485, "y": 4300144.085, "z": 1500.0},
    },
    "layerStates": [
        {"opacity": 0.4, "visible": False, "objectCode": "L01"},
        {"opacity": 0.65, "visible": True, "objectCode": "L02"},
    ],
}

EXPECTED = {
    "catalogSha256": "0f335cc82a032dec637b78509fee294826e237b853bab0d2fb007a855573c7aa",
    "packageManifestSha256": "ebb32e1c6e93472fd48b576e2d1a967ce5ca67f2fbda43108683f7e1d8b39a53",
    "boreholeSnapshotSha256": "6dbdabd62f3479176e4aadec93ff48b476983b9a6ba82cb3cc6550f6c7854d69",
    "assetHashes": {
        "L01": "6c42b476829c19d7d030a6b83c833e4e1b874f1792b4cbf557e7ac8cdba17583",
        "L02": "02c7be684645062f0c1f637dab92bfd6c34b935659daa629dc13dd7d9677953a",
        "U04F1": "e033ba4688fce65fca2dabdabf616e020db7ded817e072df2404778db8a37e70",
        "U04F2": "f48bbabbce3c0412295d60f652811f13384298cbc92542aa3672f90649425799",
        "U04F3": "cd397ba1277f1ff74972a99f4ef9a6d585d6ee8e3b7ea0e56c94c1520f41ac83",
        "C22": "7980cab2274e0df96f0783392ab4975005290a6399e3ae0e594d11bb2605e836",
        "L06": "ddff4c53b1dcba1cd452521e95b0508a5d121c02b5cc9b5581f915e13e8bc924",
        "L07": "5bd24bb5b77c226bac3954cd3835fa5da56ce337ecb900c84e6425bb8b670ed6",
    },
    "auxiliary": {
        "roadway": {
            "fileSha256": "f5cd2701f0bf3c43b23e39e3b9f2b90811267b7cdd19fd73d4554e772c86ecab",
            "alignmentSha256": "eac2566fc069c173ffdfee091e5312f07d0b96895977f9733b41c660326524ce",
        },
        "workingFace": {
            "fileSha256": "e07684004648cc79b66dfdccb5f145d5588702b558ed8295e1d77babb96caca8",
            "alignmentSha256": "eac2566fc069c173ffdfee091e5312f07d0b96895977f9733b41c660326524ce",
        },
    },
    "settlement": {
        "fieldName": "formal_8obj_pim_v1",
        "dataSha256": "413309872fdd10ff1cc3c2f03ebd51179bac29d7b4e6eb481cbf20753af13418",
        "manifestSha256": "9fb7c856c69328fa72e0f5a82c9ecd10b8631695e35e0692a28cacd91590080f",
        "npzSha256": "beed41e0ae854a38e08a7753eae45d4f1138a225069f8922d2dfd65cbaf6715d",
    },
    "assetCount": 8,
    "boreholeCount": 12,
    "boreholeSegmentCount": 268,
    "keptAuditEventIds": [13, 14, 16, 17, 18, 19, 20, 21, 22, 24, 25],
    "keptImportRunIds": [7, 9],
    "keptVisualPreferenceIds": [1, 2],
    "sectionResultsByVersion": {"7": 2439, "8": 60},
    "resourceSourceLogSegments": 3268,
}

# Version 8 ("模型生成示例", P5/P6 resource-source version) retained under Plan B.
V8_EXPECTED = {
    "catalogSha256": "e28d93c49cc2338a8d0acda4feca96e33a4ec21028dcada6636d76584d642339",
    "packageManifestSha256": "59f6922b580eff65bcd1af0d269ea4000e1a9ebdad8bebc1d651b7cc349f496c",
    "boreholeSnapshotSha256": "929eeda8dd5861b806564f408f348c316d95a06f42209cec93e213ab0c2843d2",
    "assetHashes": {
        "L01": "6c42b476829c19d7d030a6b83c833e4e1b874f1792b4cbf557e7ac8cdba17583",
        "L02": "02c7be684645062f0c1f637dab92bfd6c34b935659daa629dc13dd7d9677953a",
        "U04F1": "2a1d475f009f0a4140390663ce5bbe306d3ef21422280aeb6bf16b99568eb6df",
        "U04F2": "b243d14f22056c94975b46005212cd1f6492c9b746da871f90c7efe31dc2d44d",
        "U04F3": "c83bbcfafba6a8d143fedf7b8c2ec8e9a03250efcaaebb12fa94e4c1ba930c86",
        "C22": "7980cab2274e0df96f0783392ab4975005290a6399e3ae0e594d11bb2605e836",
        "L06": "bf5cdf6d8c5eeee31a189f88bb682de73990551be5b8705847e9ab08f6afb2a3",
        "L07": "5bd24bb5b77c226bac3954cd3835fa5da56ce337ecb900c84e6425bb8b670ed6",
    },
    "assetCount": 8,
    "boreholeCount": 182,
    "boreholeSegmentCount": 765,
}


def now_utc() -> str:
    return datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


# ---------------------------------------------------------------------------
# MySQL access through the running container (same pattern as P7 tooling)
# ---------------------------------------------------------------------------
class Mysql:
    def __init__(self, container: str, db: str, user: str, password: str):
        self.container = container
        self.db = db
        self.user = user
        self.password = password

    def run(self, sql: str) -> str:
        env = dict(os.environ)
        env["MYSQL_PWD"] = self.password  # never echoed or logged
        cmd = [
            "docker", "exec", "-i",
            "-e", f"MYSQL_PWD={self.password}",
            self.container,
            "mysql", f"-u{self.user}", "--default-character-set=utf8mb4",
            "--batch", "--raw", "-N", self.db,
        ]
        proc = subprocess.run(cmd, input=sql.encode("utf-8"), stdout=subprocess.PIPE,
                              stderr=subprocess.PIPE, env=env)
        if proc.returncode != 0:
            err = proc.stderr.decode("utf-8", "replace").strip()
            raise RuntimeError(f"mysql failed ({proc.returncode}): {err}")
        return proc.stdout.decode("utf-8")

    def json_value(self, sql: str):
        out = self.run(sql).strip()
        return json.loads(out) if out else None

    def base_tables(self) -> list[str]:
        out = self.run(
            "SELECT table_name FROM information_schema.tables "
            f"WHERE table_schema='{self.db}' AND table_type='BASE TABLE' ORDER BY table_name;"
        )
        return [line.strip() for line in out.splitlines() if line.strip()]


def parse_tags(output: str):
    affected = {}
    values = {}
    for line in output.splitlines():
        if not line.startswith("P7B\t"):
            continue
        parts = line.split("\t", 3)
        if len(parts) < 4:
            continue
        _, kind, name, value = parts
        if kind == "AFFECTED":
            affected[name] = int(value)
        elif kind == "JSON":
            values[name] = json.loads(value)
    return affected, values


# ---------------------------------------------------------------------------
# Snapshot + verification SQL (all read-only)
# ---------------------------------------------------------------------------
def snapshot_sql(tables: list[str]) -> str:
    count_fields = ",".join(
        f"'{t}',(SELECT COUNT(*) FROM `{t}`)" for t in tables
    )
    return f"""
SELECT 'P7B','JSON','projects',COALESCE(JSON_ARRAYAGG(JSON_OBJECT(
  'id',id,'name',name,'activeVersionId',active_version_id,'archivedAt',archived_at
)),JSON_ARRAY()) FROM projects;
SELECT 'P7B','JSON','versions',COALESCE(JSON_ARRAYAGG(JSON_OBJECT(
  'id',id,'projectId',project_id,'versionNo',version_no,'label',label,'state',state,
  'catalogSha256',LOWER(HEX(catalog_sha256)),
  'packageManifestSha256',LOWER(HEX(package_manifest_sha256)),
  'boreholeSnapshotSha256',LOWER(HEX(borehole_snapshot_sha256))
)),JSON_ARRAY()) FROM model_versions;
SELECT 'P7B','JSON','assets',COALESCE(JSON_ARRAYAGG(JSON_OBJECT(
  'id',id,'modelVersionId',model_version_id,'code',code,'layerIndex',layer_index,'name',name,
  'renderSha256',LOWER(HEX(render_sha256)),'shellSha256',LOWER(HEX(shell_sha256)),
  'vtuSha256',LOWER(HEX(vtu_sha256))
)),JSON_ARRAY()) FROM model_assets;
SELECT 'P7B','JSON','auxiliaryModels',COALESCE(JSON_ARRAYAGG(JSON_OBJECT(
  'id',id,'projectId',project_id,'modelVersionId',model_version_id,'kind',kind,
  'fileSha256',LOWER(HEX(file_sha256)),'alignmentSha256',LOWER(HEX(alignment_sha256))
)),JSON_ARRAY()) FROM auxiliary_models;
SELECT 'P7B','JSON','settlementFields',COALESCE(JSON_ARRAYAGG(JSON_OBJECT(
  'id',id,'projectId',project_id,'modelVersionId',model_version_id,'fieldName',field_name,
  'maxSubsidenceM',max_subsidence_m,'stageCount',stage_count,
  'dataSha256',LOWER(HEX(data_sha256)),'manifestSha256',LOWER(HEX(manifest_sha256)),
  'npzSha256',LOWER(HEX(npz_sha256))
)),JSON_ARRAY()) FROM settlement_fields;
SELECT 'P7B','JSON','bookmarks',COALESCE(JSON_ARRAYAGG(JSON_OBJECT(
  'id',id,'projectId',project_id,'modelVersionId',model_version_id,'ownerId',owner_id,'name',name,
  'ax',ax_m,'ay',ay_m,'bx',bx_m,'by',by_m,
  'corridorHalfWidthM',corridor_half_width_m,'retainedSide',retained_side,
  'displayZScale',display_z_scale,
  'cameraState',CAST(camera_state AS CHAR),'layerState',CAST(layer_state AS CHAR)
)),JSON_ARRAY()) FROM section_bookmarks;
SELECT 'P7B','JSON','modelingTasks',COALESCE(JSON_ARRAYAGG(JSON_OBJECT(
  'id',id,'projectId',project_id,'modelVersionId',model_version_id,'label',label,
  'status',status,'importRunId',import_run_id,'inputSha256',LOWER(input_sha256)
)),JSON_ARRAY()) FROM modeling_tasks;
SELECT 'P7B','JSON','resourceSources',COALESCE(JSON_ARRAYAGG(JSON_OBJECT(
  'projectId',project_id,'modelVersionId',model_version_id,'sourceVersionId',source_version_id
)),JSON_ARRAY()) FROM borehole_resource_sources;
SELECT 'P7B','JSON','boreholesByVersion',COALESCE(JSON_OBJECTAGG(mv, c), JSON_OBJECT()) FROM (
  SELECT CAST(model_version_id AS CHAR) mv, COUNT(*) c FROM boreholes GROUP BY model_version_id
) x;
SELECT 'P7B','JSON','boreholeSegmentsByVersion',COALESCE(JSON_OBJECTAGG(mv, c), JSON_OBJECT()) FROM (
  SELECT CAST(b.model_version_id AS CHAR) mv, COUNT(*) c
  FROM borehole_segments s JOIN boreholes b ON b.id = s.borehole_id GROUP BY b.model_version_id
) x;
SELECT 'P7B','JSON','sectionResultsByVersion',COALESCE(JSON_OBJECTAGG(mv, c), JSON_OBJECT()) FROM (
  SELECT CAST(model_version_id AS CHAR) mv, COUNT(*) c FROM section_results GROUP BY model_version_id
) x;
SELECT 'P7B','JSON','publications',COALESCE(JSON_ARRAYAGG(JSON_OBJECT(
  'id',id,'projectId',project_id,'fromVersionId',from_version_id,'toVersionId',to_version_id,'action',action
)),JSON_ARRAY()) FROM version_publications;
SELECT 'P7B','JSON','importRuns',COALESCE(JSON_ARRAYAGG(JSON_OBJECT(
  'id',id,'projectId',project_id,'modelVersionId',model_version_id,'status',status
)),JSON_ARRAY()) FROM import_runs;
SELECT 'P7B','JSON','auditEvents',COALESCE(JSON_ARRAYAGG(JSON_OBJECT(
  'id',id,'projectId',project_id,'modelVersionId',model_version_id,'action',action,'result',result
)),JSON_ARRAY()) FROM audit_events;
SELECT 'P7B','JSON','visualPreferences',COALESCE(JSON_ARRAYAGG(JSON_OBJECT(
  'id',id,'projectId',project_id,'modelVersionId',model_version_id,'userId',user_id,
  'revision',revision,'formatVersion',format_version
)),JSON_ARRAY()) FROM visual_preferences;
SELECT 'P7B','JSON','counts',JSON_OBJECT({count_fields});
SELECT 'P7B','JSON','orphanBlobs',COALESCE(JSON_ARRAYAGG(JSON_OBJECT(
  'sha256',LOWER(HEX(b.sha256)),'sizeBytes',b.size_bytes
)),JSON_ARRAY())
FROM file_blobs b
WHERE NOT EXISTS (SELECT 1 FROM model_assets a WHERE a.render_sha256=b.sha256 OR a.shell_sha256=b.sha256 OR a.vtu_sha256=b.sha256)
  AND NOT EXISTS (SELECT 1 FROM model_versions v WHERE v.catalog_sha256=b.sha256 OR v.package_manifest_sha256=b.sha256 OR v.borehole_snapshot_sha256=b.sha256)
  AND NOT EXISTS (SELECT 1 FROM auxiliary_models a WHERE a.file_sha256=b.sha256 OR a.alignment_sha256=b.sha256)
  AND NOT EXISTS (SELECT 1 FROM settlement_fields s WHERE s.data_sha256=b.sha256 OR s.manifest_sha256=b.sha256 OR s.npz_sha256=b.sha256);
SELECT 'P7B','JSON','fkViolations',JSON_ARRAY(
  JSON_OBJECT('name','model_versions.project','count',(SELECT COUNT(*) FROM model_versions v LEFT JOIN projects p ON p.id=v.project_id WHERE p.id IS NULL)),
  JSON_OBJECT('name','model_versions.file_blobs','count',(SELECT COUNT(*) FROM model_versions v WHERE (v.catalog_sha256 IS NOT NULL AND NOT EXISTS (SELECT 1 FROM file_blobs b WHERE b.sha256=v.catalog_sha256)) OR (v.package_manifest_sha256 IS NOT NULL AND NOT EXISTS (SELECT 1 FROM file_blobs b WHERE b.sha256=v.package_manifest_sha256)) OR (v.borehole_snapshot_sha256 IS NOT NULL AND NOT EXISTS (SELECT 1 FROM file_blobs b WHERE b.sha256=v.borehole_snapshot_sha256)))),
  JSON_OBJECT('name','projects.active_version','count',(SELECT COUNT(*) FROM projects p LEFT JOIN model_versions v ON v.project_id=p.id AND v.id=p.active_version_id WHERE p.active_version_id IS NOT NULL AND v.id IS NULL)),
  JSON_OBJECT('name','model_assets.version','count',(SELECT COUNT(*) FROM model_assets a LEFT JOIN model_versions v ON v.id=a.model_version_id WHERE v.id IS NULL)),
  JSON_OBJECT('name','model_assets.file_blobs','count',(SELECT COUNT(*) FROM model_assets a WHERE NOT EXISTS (SELECT 1 FROM file_blobs b WHERE b.sha256=a.render_sha256) OR NOT EXISTS (SELECT 1 FROM file_blobs b WHERE b.sha256=a.shell_sha256) OR (a.vtu_sha256 IS NOT NULL AND NOT EXISTS (SELECT 1 FROM file_blobs b WHERE b.sha256=a.vtu_sha256)))),
  JSON_OBJECT('name','boreholes.version','count',(SELECT COUNT(*) FROM boreholes b LEFT JOIN model_versions v ON v.id=b.model_version_id WHERE v.id IS NULL)),
  JSON_OBJECT('name','borehole_segments.borehole','count',(SELECT COUNT(*) FROM borehole_segments s LEFT JOIN boreholes b ON b.id=s.borehole_id WHERE b.id IS NULL)),
  JSON_OBJECT('name','borehole_resource_sources.versions','count',(SELECT COUNT(*) FROM borehole_resource_sources r LEFT JOIN model_versions t ON t.project_id=r.project_id AND t.id=r.model_version_id LEFT JOIN model_versions s ON s.project_id=r.project_id AND s.id=r.source_version_id WHERE t.id IS NULL OR s.id IS NULL)),
  JSON_OBJECT('name','borehole_log_segments.refs','count',(SELECT COUNT(*) FROM borehole_log_segments l LEFT JOIN borehole_resource_sources r ON r.model_version_id=l.model_version_id LEFT JOIN boreholes b ON b.id=l.borehole_id WHERE r.model_version_id IS NULL OR b.id IS NULL)),
  JSON_OBJECT('name','visual_preferences.refs','count',(SELECT COUNT(*) FROM visual_preferences p LEFT JOIN model_versions v ON v.project_id=p.project_id AND v.id=p.model_version_id WHERE v.id IS NULL)),
  JSON_OBJECT('name','section_bookmarks.refs','count',(SELECT COUNT(*) FROM section_bookmarks k LEFT JOIN model_versions v ON v.project_id=k.project_id AND v.id=k.model_version_id WHERE v.id IS NULL)),
  JSON_OBJECT('name','section_results.refs','count',(SELECT COUNT(*) FROM section_results r LEFT JOIN model_versions v ON v.id=r.model_version_id WHERE v.id IS NULL)),
  JSON_OBJECT('name','section_jobs.refs','count',(SELECT COUNT(*) FROM section_jobs j LEFT JOIN model_versions v ON v.id=j.model_version_id LEFT JOIN section_results r ON r.model_version_id=j.model_version_id AND r.fingerprint=j.result_fingerprint WHERE v.id IS NULL OR (j.result_fingerprint IS NOT NULL AND r.fingerprint IS NULL))),
  JSON_OBJECT('name','import_runs.refs','count',(SELECT COUNT(*) FROM import_runs i LEFT JOIN projects p ON p.id=i.project_id LEFT JOIN model_versions v ON v.project_id=i.project_id AND v.id=i.model_version_id WHERE p.id IS NULL OR (i.model_version_id IS NOT NULL AND v.id IS NULL))),
  JSON_OBJECT('name','modeling_tasks.refs','count',(SELECT COUNT(*) FROM modeling_tasks t LEFT JOIN projects p ON p.id=t.project_id LEFT JOIN model_versions v ON v.project_id=t.project_id AND v.id=t.model_version_id LEFT JOIN import_runs i ON i.id=t.import_run_id WHERE p.id IS NULL OR (t.model_version_id IS NOT NULL AND v.id IS NULL) OR (t.import_run_id IS NOT NULL AND i.id IS NULL))),
  JSON_OBJECT('name','version_publications.refs','count',(SELECT COUNT(*) FROM version_publications p LEFT JOIN model_versions f ON f.project_id=p.project_id AND f.id=p.from_version_id LEFT JOIN model_versions t ON t.project_id=p.project_id AND t.id=p.to_version_id WHERE (p.from_version_id IS NOT NULL AND f.id IS NULL) OR t.id IS NULL)),
  JSON_OBJECT('name','audit_events.refs','count',(SELECT COUNT(*) FROM audit_events e LEFT JOIN projects p ON p.id=e.project_id LEFT JOIN model_versions v ON v.project_id=e.project_id AND v.id=e.model_version_id WHERE p.id IS NULL OR (e.model_version_id IS NOT NULL AND v.id IS NULL))),
  JSON_OBJECT('name','auxiliary_models.refs','count',(SELECT COUNT(*) FROM auxiliary_models a LEFT JOIN model_versions v ON v.project_id=a.project_id AND v.id=a.model_version_id LEFT JOIN file_blobs b1 ON b1.sha256=a.file_sha256 LEFT JOIN file_blobs b2 ON b2.sha256=a.alignment_sha256 WHERE v.id IS NULL OR b1.sha256 IS NULL OR b2.sha256 IS NULL)),
  JSON_OBJECT('name','settlement_fields.refs','count',(SELECT COUNT(*) FROM settlement_fields s LEFT JOIN model_versions v ON v.project_id=s.project_id AND v.id=s.model_version_id LEFT JOIN file_blobs b1 ON b1.sha256=s.data_sha256 LEFT JOIN file_blobs b2 ON b2.sha256=s.manifest_sha256 LEFT JOIN file_blobs b3 ON b3.sha256=s.npz_sha256 WHERE v.id IS NULL OR b1.sha256 IS NULL OR b2.sha256 IS NULL OR (s.npz_sha256 IS NOT NULL AND b3.sha256 IS NULL)))
);
"""


def precheck(mysql: Mysql) -> dict:
    projects = mysql.json_value(
        "SELECT COALESCE(JSON_ARRAYAGG(JSON_OBJECT('id',id,'name',name,'activeVersionId',active_version_id,'archivedAt',archived_at)),JSON_ARRAY()) FROM projects;"
    )
    versions = mysql.json_value(
        "SELECT COALESCE(JSON_ARRAYAGG(JSON_OBJECT('id',id,'projectId',project_id,'state',state,"
        "'catalogSha256',LOWER(HEX(catalog_sha256)),'packageManifestSha256',LOWER(HEX(package_manifest_sha256)),"
        "'boreholeSnapshotSha256',LOWER(HEX(borehole_snapshot_sha256)))),JSON_ARRAY()) FROM model_versions;"
    )
    bk = mysql.json_value(
        "SELECT COALESCE(JSON_ARRAYAGG(JSON_OBJECT('id',id,'projectId',project_id,'modelVersionId',model_version_id,'name',name)),JSON_ARRAY()) FROM section_bookmarks;"
    )
    tasks = mysql.json_value(
        "SELECT COALESCE(JSON_ARRAYAGG(JSON_OBJECT('id',id,'projectId',project_id,'modelVersionId',model_version_id)),JSON_ARRAY()) FROM modeling_tasks;"
    )
    resources = mysql.json_value(
        "SELECT COALESCE(JSON_ARRAYAGG(JSON_OBJECT('projectId',project_id,'modelVersionId',model_version_id,'sourceVersionId',source_version_id)),JSON_ARRAY()) FROM borehole_resource_sources;"
    )
    errors = []
    p7 = next((p for p in projects if p["id"] == FORMAL_PROJECT_ID), None)
    if not p7:
        errors.append("demo project 7 is missing")
    elif p7["activeVersionId"] != FORMAL_VERSION_ID:
        errors.append(f"project 7 activeVersionId={p7['activeVersionId']} (must be {FORMAL_VERSION_ID}; publish formal version first)")
    v7 = next((v for v in versions if v["id"] == FORMAL_VERSION_ID and v["projectId"] == FORMAL_PROJECT_ID), None)
    if not v7 or v7["state"] != "READY":
        errors.append("formal version 7 is missing or not READY")
    else:
        for key in ("catalogSha256", "packageManifestSha256", "boreholeSnapshotSha256"):
            if v7[key] != EXPECTED[key]:
                errors.append(f"version 7 {key} mismatch: {v7[key]}")
    v8 = next((v for v in versions if v["id"] == RESOURCE_SOURCE_VERSION_ID and v["projectId"] == FORMAL_PROJECT_ID), None)
    if not v8 or v8["state"] != "READY":
        errors.append("resource-source version 8 is missing or not READY (Plan B requires keeping version 8)")
    else:
        for key in ("catalogSha256", "packageManifestSha256", "boreholeSnapshotSha256"):
            if v8[key] != V8_EXPECTED[key]:
                errors.append(f"version 8 {key} mismatch: {v8[key]}")
    unexpected_p = sorted(p["id"] for p in projects if p["id"] != FORMAL_PROJECT_ID and p["id"] not in REMOVABLE_PROJECT_IDS)
    if unexpected_p:
        errors.append(f"unexpected projects not in audited removal list: {unexpected_p}")
    unexpected_v = sorted(v["id"] for v in versions if v["id"] not in KEPT_VERSION_IDS and v["id"] not in REMOVABLE_VERSION_IDS)
    if unexpected_v:
        errors.append(f"unexpected versions not in audited removal list: {unexpected_v}")
    expected_resources = [{"projectId": FORMAL_PROJECT_ID, "modelVersionId": FORMAL_VERSION_ID,
                           "sourceVersionId": RESOURCE_SOURCE_VERSION_ID}]
    if sorted(resources, key=lambda r: (r["projectId"], r["modelVersionId"], r["sourceVersionId"])) != expected_resources:
        errors.append(f"borehole_resource_sources is not the expected 7->8 link: {resources}")
    task_ids = sorted(t["id"] for t in tasks)
    if task_ids != sorted(KEPT_MODELING_TASK_IDS):
        errors.append(f"unexpected modeling_tasks (Plan B keeps only ids {KEPT_MODELING_TASK_IDS}): {task_ids}")
    unexpected_b = sorted(b["id"] for b in bk if b["id"] not in TEST_BOOKMARK_IDS)
    # bookmarks outside the test list are preserved, not an error; report them
    return {
        "ok": not errors,
        "errors": errors,
        "projectIds": sorted(p["id"] for p in projects),
        "versionIds": sorted(v["id"] for v in versions),
        "bookmarkIds": sorted(b["id"] for b in bk),
        "preservedBookmarkIds": unexpected_b,
        "modelingTaskIds": task_ids,
        "resourceSources": resources,
    }


CLEANUP_SQL = f"""
START TRANSACTION;
DELETE FROM section_bookmarks
 WHERE project_id <> {FORMAL_PROJECT_ID}
    OR id IN ({','.join(map(str, TEST_BOOKMARK_IDS))})
    OR model_version_id NOT IN ({','.join(map(str, KEPT_VERSION_IDS))});
SELECT 'P7B','AFFECTED','delete_bookmarks',ROW_COUNT();
DELETE FROM section_jobs WHERE model_version_id NOT IN ({','.join(map(str, KEPT_VERSION_IDS))});
SELECT 'P7B','AFFECTED','delete_section_jobs',ROW_COUNT();
DELETE FROM section_results WHERE model_version_id NOT IN ({','.join(map(str, KEPT_VERSION_IDS))});
SELECT 'P7B','AFFECTED','delete_section_results',ROW_COUNT();
DELETE FROM borehole_log_segments
 WHERE model_version_id NOT IN ({','.join(map(str, KEPT_VERSION_IDS))})
    OR NOT EXISTS (SELECT 1 FROM borehole_resource_sources r
                    WHERE r.project_id = {FORMAL_PROJECT_ID}
                      AND r.model_version_id = borehole_log_segments.model_version_id
                      AND r.source_version_id = {RESOURCE_SOURCE_VERSION_ID})
    OR borehole_id NOT IN (SELECT id FROM boreholes WHERE model_version_id = {RESOURCE_SOURCE_VERSION_ID});
SELECT 'P7B','AFFECTED','delete_borehole_log_segments',ROW_COUNT();
DELETE FROM borehole_resource_sources
 WHERE NOT (project_id = {FORMAL_PROJECT_ID}
            AND model_version_id = {FORMAL_VERSION_ID}
            AND source_version_id = {RESOURCE_SOURCE_VERSION_ID});
SELECT 'P7B','AFFECTED','delete_borehole_resource_sources',ROW_COUNT();
DELETE FROM visual_preferences WHERE project_id <> {FORMAL_PROJECT_ID} OR model_version_id NOT IN ({','.join(map(str, KEPT_VERSION_IDS))});
SELECT 'P7B','AFFECTED','delete_visual_preferences',ROW_COUNT();
DELETE FROM auxiliary_models WHERE project_id <> {FORMAL_PROJECT_ID} OR model_version_id NOT IN ({','.join(map(str, KEPT_VERSION_IDS))});
SELECT 'P7B','AFFECTED','delete_auxiliary_models',ROW_COUNT();
DELETE FROM settlement_fields WHERE project_id <> {FORMAL_PROJECT_ID} OR model_version_id NOT IN ({','.join(map(str, KEPT_VERSION_IDS))});
SELECT 'P7B','AFFECTED','delete_settlement_fields',ROW_COUNT();
DELETE FROM modeling_tasks
 WHERE NOT (id IN ({','.join(map(str, KEPT_MODELING_TASK_IDS))})
            AND project_id = {FORMAL_PROJECT_ID}
            AND model_version_id = {RESOURCE_SOURCE_VERSION_ID});
SELECT 'P7B','AFFECTED','delete_modeling_tasks',ROW_COUNT();
DELETE FROM import_runs
 WHERE project_id <> {FORMAL_PROJECT_ID}
    OR (model_version_id IS NOT NULL AND model_version_id NOT IN ({','.join(map(str, KEPT_VERSION_IDS))}))
    OR id IN ({','.join(map(str, TEST_IMPORT_RUN_IDS))});
SELECT 'P7B','AFFECTED','delete_import_runs',ROW_COUNT();
DELETE FROM version_publications
 WHERE project_id <> {FORMAL_PROJECT_ID}
    OR to_version_id NOT IN ({','.join(map(str, KEPT_VERSION_IDS))})
    OR (from_version_id IS NOT NULL AND from_version_id NOT IN ({','.join(map(str, KEPT_VERSION_IDS))}));
SELECT 'P7B','AFFECTED','delete_publications_other',ROW_COUNT();
DELETE FROM audit_events
 WHERE project_id <> {FORMAL_PROJECT_ID}
    OR (model_version_id IS NOT NULL AND model_version_id NOT IN ({','.join(map(str, KEPT_VERSION_IDS))}))
    OR id IN ({','.join(map(str, REMOVABLE_AUDIT_EVENT_IDS))});
SELECT 'P7B','AFFECTED','delete_audit_events',ROW_COUNT();
DELETE FROM model_assets WHERE model_version_id NOT IN ({','.join(map(str, KEPT_VERSION_IDS))});
SELECT 'P7B','AFFECTED','delete_model_assets',ROW_COUNT();
DELETE FROM borehole_segments WHERE borehole_id IN (SELECT id FROM boreholes WHERE model_version_id NOT IN ({','.join(map(str, KEPT_VERSION_IDS))}));
SELECT 'P7B','AFFECTED','delete_borehole_segments',ROW_COUNT();
DELETE FROM boreholes WHERE model_version_id NOT IN ({','.join(map(str, KEPT_VERSION_IDS))});
SELECT 'P7B','AFFECTED','delete_boreholes',ROW_COUNT();
UPDATE projects SET active_version_id = NULL WHERE id <> {FORMAL_PROJECT_ID} AND active_version_id IS NOT NULL;
SELECT 'P7B','AFFECTED','clear_removed_active_versions',ROW_COUNT();
DELETE FROM model_versions WHERE id NOT IN ({','.join(map(str, KEPT_VERSION_IDS))});
SELECT 'P7B','AFFECTED','delete_model_versions',ROW_COUNT();
DELETE FROM projects WHERE id <> {FORMAL_PROJECT_ID};
SELECT 'P7B','AFFECTED','delete_projects',ROW_COUNT();
"""

PURGE_BLOBS_SQL = """
START TRANSACTION;
DELETE FROM file_blobs b
WHERE NOT EXISTS (SELECT 1 FROM model_assets a WHERE a.render_sha256=b.sha256 OR a.shell_sha256=b.sha256 OR a.vtu_sha256=b.sha256)
  AND NOT EXISTS (SELECT 1 FROM model_versions v WHERE v.catalog_sha256=b.sha256 OR v.package_manifest_sha256=b.sha256 OR v.borehole_snapshot_sha256=b.sha256)
  AND NOT EXISTS (SELECT 1 FROM auxiliary_models a WHERE a.file_sha256=b.sha256 OR a.alignment_sha256=b.sha256)
  AND NOT EXISTS (SELECT 1 FROM settlement_fields s WHERE s.data_sha256=b.sha256 OR s.manifest_sha256=b.sha256 OR s.npz_sha256=b.sha256);
SELECT 'P7B','AFFECTED','purge_orphan_blobs',ROW_COUNT();
"""


def _approx_equal(a, b, tol: float = 1e-9) -> bool:
    if isinstance(a, dict) and isinstance(b, dict):
        return set(a) == set(b) and all(_approx_equal(a[k], b[k], tol) for k in a)
    if isinstance(a, list) and isinstance(b, list):
        return len(a) == len(b) and all(_approx_equal(x, y, tol) for x, y in zip(a, b))
    if isinstance(a, bool) or isinstance(b, bool):
        return a is b
    if isinstance(a, (int, float)) and isinstance(b, (int, float)):
        return abs(float(a) - float(b)) <= tol
    return a == b


def _asset_set_matches(version_id: int, expected_hashes: dict, assets: list) -> tuple[bool, dict]:
    subset = {a["code"]: a for a in assets if a["modelVersionId"] == version_id}
    ok = (len(subset) == len(expected_hashes) and set(subset) == set(expected_hashes)
          and all(a["renderSha256"] == expected_hashes[code] and a["shellSha256"] == expected_hashes[code]
                  for code, a in subset.items()))
    return ok, subset


def verify_snapshot(snap: dict, *, expect_formal_bookmark: bool = False,
                    expect_no_orphans: bool = False) -> dict:
    projects = snap.get("projects", [])
    versions = snap.get("versions", [])
    assets = snap.get("assets", [])
    aux = snap.get("auxiliaryModels", [])
    settle = snap.get("settlementFields", [])
    bookmarks = snap.get("bookmarks", [])
    pubs = snap.get("publications", [])
    imports = snap.get("importRuns", [])
    audits = snap.get("auditEvents", [])
    prefs = snap.get("visualPreferences", [])
    tasks = snap.get("modelingTasks", [])
    resources = snap.get("resourceSources", [])
    boreholes_by_version = snap.get("boreholesByVersion", {})
    segments_by_version = snap.get("boreholeSegmentsByVersion", {})
    section_by_version = snap.get("sectionResultsByVersion", {})
    counts = snap.get("counts", {})
    fk = snap.get("fkViolations", [])
    orphans = snap.get("orphanBlobs", [])

    def check(name, ok, detail=""):
        return {"name": name, "ok": bool(ok), "detail": detail}

    checks = []
    p7 = projects[0] if len(projects) == 1 else None
    checks.append(check("only one project (id 7)", len(projects) == 1 and p7["id"] == FORMAL_PROJECT_ID and p7["name"] == "锦界煤矿三维地质模型",
                        f"projects={[(p['id'], p['name']) for p in projects]}"))
    checks.append(check("active pointer is version 7", p7 and p7["activeVersionId"] == FORMAL_VERSION_ID,
                        f"activeVersionId={p7['activeVersionId'] if p7 else None}"))
    checks.append(check("project 7 not archived", p7 and p7["archivedAt"] is None))

    version_ids = sorted(v["id"] for v in versions)
    checks.append(check("exactly two kept READY versions (7 formal, 8 resource source)",
                        version_ids == KEPT_VERSION_IDS and all(
                            v["projectId"] == FORMAL_PROJECT_ID and v["state"] == "READY" for v in versions),
                        f"versions={[(v['id'], v['projectId'], v['state']) for v in versions]}"))
    v7 = next((v for v in versions if v["id"] == FORMAL_VERSION_ID and v["projectId"] == FORMAL_PROJECT_ID), None)
    v8 = next((v for v in versions if v["id"] == RESOURCE_SOURCE_VERSION_ID and v["projectId"] == FORMAL_PROJECT_ID), None)
    if v7:
        for key in ("catalogSha256", "packageManifestSha256", "boreholeSnapshotSha256"):
            checks.append(check(f"version 7 {key}", v7[key] == EXPECTED[key], v7[key]))
    else:
        checks.append(check("version 7 present", False))
    if v8:
        for key in ("catalogSha256", "packageManifestSha256", "boreholeSnapshotSha256"):
            checks.append(check(f"version 8 {key}", v8[key] == V8_EXPECTED[key], v8[key]))
    else:
        checks.append(check("version 8 present", False))

    checks.append(check("16 assets total (8 per kept version)",
                        len(assets) == 16 and counts.get("model_assets") == 16, f"count={len(assets)}"))
    v7_assets_ok, v7_assets = _asset_set_matches(FORMAL_VERSION_ID, EXPECTED["assetHashes"], assets)
    checks.append(check("version 7 asset codes/layer hashes match formal 12-04 package",
                        len(v7_assets) == 8 and v7_assets_ok, f"codes={sorted(v7_assets)}"))
    v8_assets_ok, v8_assets = _asset_set_matches(RESOURCE_SOURCE_VERSION_ID, V8_EXPECTED["assetHashes"], assets)
    checks.append(check("version 8 asset codes/layer hashes match resource-source package",
                        len(v8_assets) == 8 and v8_assets_ok, f"codes={sorted(v8_assets)}"))

    def _bv(version_id, mapping):
        return mapping.get(str(version_id), mapping.get(version_id))

    checks.append(check("version 7 boreholes 12 / segments 268",
                        _bv(7, boreholes_by_version) == EXPECTED["boreholeCount"]
                        and _bv(7, segments_by_version) == EXPECTED["boreholeSegmentCount"]
                        and counts.get("boreholes") == 194 and counts.get("borehole_segments") == 1033,
                        f"holes={boreholes_by_version}, segs={segments_by_version}, totals={counts.get('boreholes')}/{counts.get('borehole_segments')}"))
    checks.append(check("version 8 boreholes 182 / segments 765",
                        _bv(8, boreholes_by_version) == V8_EXPECTED["boreholeCount"]
                        and _bv(8, segments_by_version) == V8_EXPECTED["boreholeSegmentCount"],
                        f"holes={boreholes_by_version}, segs={segments_by_version}"))

    aux_map = {a["kind"]: a for a in aux}
    checks.append(check("2 P3 auxiliary models with formal hashes on version 7",
                        len(aux) == 2 and set(aux_map) == set(EXPECTED["auxiliary"]) and all(
                            aux_map[k]["projectId"] == FORMAL_PROJECT_ID and aux_map[k]["modelVersionId"] == FORMAL_VERSION_ID
                            and aux_map[k]["fileSha256"] == EXPECTED["auxiliary"][k]["fileSha256"]
                            and aux_map[k]["alignmentSha256"] == EXPECTED["auxiliary"][k]["alignmentSha256"] for k in aux_map),
                        f"kinds={sorted(aux_map)}"))
    s = settle[0] if len(settle) == 1 else None
    checks.append(check("1 P4 settlement field with formal hashes on version 7",
                        s is not None and s["projectId"] == FORMAL_PROJECT_ID and s["modelVersionId"] == FORMAL_VERSION_ID
                        and s["fieldName"] == EXPECTED["settlement"]["fieldName"]
                        and s["dataSha256"] == EXPECTED["settlement"]["dataSha256"]
                        and s["manifestSha256"] == EXPECTED["settlement"]["manifestSha256"]
                        and s["npzSha256"] == EXPECTED["settlement"]["npzSha256"],
                        f"fields={[(x['fieldName'], x['modelVersionId']) for x in settle]}"))

    # Bookmarks: test bookmarks must be gone; anything else must stay on a kept version.
    bad_bk = [b for b in bookmarks
              if b["projectId"] != FORMAL_PROJECT_ID or b["modelVersionId"] not in KEPT_VERSION_IDS
              or b["id"] in TEST_BOOKMARK_IDS]
    checks.append(check("no test bookmarks / no bookmark references removed versions", not bad_bk,
                        f"bookmarks={[(b['id'], b['modelVersionId']) for b in bookmarks]}"))
    if expect_formal_bookmark:
        formal = [b for b in bookmarks if b["name"] == FORMAL_BOOKMARK["name"]]
        match = len(formal) == 1 and len(bookmarks) == 1
        if match:
            b = formal[0]
            camera = json.loads(b.get("cameraState") or "null")
            layers = json.loads(b.get("layerState") or "null")
            expected_layers = sorted(FORMAL_BOOKMARK["layerStates"], key=lambda x: x["objectCode"])
            actual_layers = sorted(layers or [], key=lambda x: x["objectCode"])
            match = (b["projectId"] == FORMAL_PROJECT_ID and b["modelVersionId"] == FORMAL_VERSION_ID
                     and b["ownerId"] == FORMAL_BOOKMARK["ownerId"]
                     and _approx_equal({"ax": b["ax"], "ay": b["ay"], "bx": b["bx"], "by": b["by"]},
                                       {k: FORMAL_BOOKMARK[k] for k in ("ax", "ay", "bx", "by")})
                     and _approx_equal(b["corridorHalfWidthM"], FORMAL_BOOKMARK["corridorHalfWidthM"])
                     and b["retainedSide"] == FORMAL_BOOKMARK["retainedSide"]
                     and _approx_equal(b["displayZScale"], FORMAL_BOOKMARK["displayZScale"])
                     and _approx_equal(camera, FORMAL_BOOKMARK["camera"])
                     and _approx_equal(actual_layers, expected_layers))
        checks.append(check("formal bookmark 'B—B′ 主剖面' on project 7/version 7 owned by admin matches bookmark 84 geometry",
                            match, f"bookmarks={[(b['id'], b['name'], b['ownerId'], b['modelVersionId']) for b in bookmarks]}"))

    checks.append(check("publication record 9 is the only publication (from=8 -> to=7)",
                        len(pubs) == 1 and all(p["projectId"] == FORMAL_PROJECT_ID for p in pubs)
                        and pubs[0]["id"] == 9 and pubs[0]["toVersionId"] == FORMAL_VERSION_ID
                        and pubs[0]["fromVersionId"] == RESOURCE_SOURCE_VERSION_ID
                        and pubs[0]["action"] == "PUBLISH",
                        f"publications={pubs}"))
    import_map = {i["id"]: i for i in imports}
    checks.append(check("import_runs kept are 7 (v7) and 9 (v8 modeling)",
                        sorted(import_map) == EXPECTED["keptImportRunIds"]
                        and all(i["projectId"] == FORMAL_PROJECT_ID and i["status"] == "SUCCESS" for i in imports)
                        and import_map[7]["modelVersionId"] == FORMAL_VERSION_ID
                        and import_map[9]["modelVersionId"] == RESOURCE_SOURCE_VERSION_ID,
                        f"imports={[(i['id'], i['modelVersionId'], i['status']) for i in imports]}"))
    audit_ids = sorted(a["id"] for a in audits)
    checks.append(check("audit_events kept are the 11 project 7 formal/modeling rows",
                        audit_ids == EXPECTED["keptAuditEventIds"]
                        and all(a["projectId"] == FORMAL_PROJECT_ID
                                and a["modelVersionId"] in KEPT_VERSION_IDS + [None]
                                and a["id"] not in TEST_AUDIT_EVENT_IDS for a in audits),
                        f"auditIds={audit_ids}"))
    t = tasks[0] if len(tasks) == 1 else None
    checks.append(check("modeling task 1 kept (project 7, version 8, import run 9, SUCCEEDED)",
                        t is not None and t["id"] == 1 and t["projectId"] == FORMAL_PROJECT_ID
                        and t["modelVersionId"] == RESOURCE_SOURCE_VERSION_ID
                        and t["importRunId"] == 9 and t["status"] == "SUCCEEDED",
                        f"tasks={[(x['id'], x['projectId'], x['modelVersionId'], x['status'], x['importRunId']) for x in tasks]}"))
    pref_pairs = sorted((p["id"], p["modelVersionId"]) for p in prefs)
    checks.append(check("visual_preferences kept are id 1 (v7) and id 2 (v8) for user 1",
                        len(prefs) == 2 and pref_pairs == [(1, 7), (2, 8)]
                        and all(p["projectId"] == FORMAL_PROJECT_ID and p["userId"] == 1 for p in prefs),
                        f"prefs={prefs}"))
    checks.append(check("borehole resource tree kept: 1 source link (7->8) + 3268 log segments",
                        len(resources) == 1
                        and resources[0]["projectId"] == FORMAL_PROJECT_ID
                        and resources[0]["modelVersionId"] == FORMAL_VERSION_ID
                        and resources[0]["sourceVersionId"] == RESOURCE_SOURCE_VERSION_ID
                        and counts.get("borehole_resource_sources") == 1
                        and counts.get("borehole_log_segments") == EXPECTED["resourceSourceLogSegments"],
                        f"resources={resources}, log_segments={counts.get('borehole_log_segments')}"))
    baseline_section = {str(k): int(v) for k, v in EXPECTED["sectionResultsByVersion"].items()}
    actual_section = {str(k): int(v) for k, v in section_by_version.items()}
    section_ok = (set(actual_section) == set(baseline_section)
                  and all(actual_section[k] >= baseline_section[k] for k in baseline_section)
                  and counts.get("section_results") == sum(actual_section.values())
                  and counts.get("section_jobs") == 0)
    checks.append(check("section cache only for kept v7/v8 (>= 2439 + 60 baseline) and no section jobs",
                        section_ok,
                        f"byVersion={section_by_version}, total={counts.get('section_results')}, jobs={counts.get('section_jobs')}"))
    bad_fk = [x for x in fk if x["count"] != 0]
    checks.append(check("referential integrity (all FK checks zero)", not bad_fk, json.dumps(bad_fk, ensure_ascii=False)))
    if expect_no_orphans:
        checks.append(check("orphan file_blobs zero", orphans == [], f"count={len(orphans)}"))
    else:
        orphan_hashes = {o["sha256"] for o in orphans}
        orphan_bytes = sum(o["sizeBytes"] for o in orphans)
        checks.append(check("orphan file_blobs are exactly the 8 test-project blobs",
                            len(orphans) == EXPECTED_TEST_ORPHAN_COUNT
                            and orphan_hashes == KNOWN_TEST_ORPHAN_HASHES
                            and orphan_bytes == EXPECTED_TEST_ORPHAN_BYTES,
                            f"count={len(orphans)}, bytes={orphan_bytes}"))
    return {"ok": all(c["ok"] for c in checks), "checks": checks}


# ---------------------------------------------------------------------------
# Backup verification
# ---------------------------------------------------------------------------
def verify_backup(backup_dir: Path) -> dict:
    manifest_path = backup_dir / "manifest.json"
    if not manifest_path.is_file():
        raise RuntimeError(f"backup manifest missing: {manifest_path}")
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    errors = []
    checked = []
    for entry in manifest.get("files", []):
        path = backup_dir / entry["path"]
        if not path.is_file():
            errors.append(f"missing {entry['path']}")
            continue
        size = path.stat().st_size
        digest = sha256_file(path)
        if size != entry["bytes"]:
            errors.append(f"size mismatch {entry['path']}: {size} != {entry['bytes']}")
        if digest != entry["sha256"]:
            errors.append(f"sha256 mismatch {entry['path']}: {digest} != {entry['sha256']}")
        checked.append({"path": entry["path"], "bytes": size, "sha256": digest})
    names = {e["path"] for e in manifest.get("files", [])}
    for required in ("geomine3d-full.sql", "counts-before.json", "minio-objects.json"):
        if required not in names:
            errors.append(f"manifest missing required entry {required}")
    if errors:
        raise RuntimeError("backup verification failed: " + "; ".join(errors))
    return {"dir": str(backup_dir), "verified": True, "manifestSha256": sha256_file(manifest_path), "files": checked}


# ---------------------------------------------------------------------------
# MinIO S3 (SigV4, stdlib only) for optional orphan purge
# ---------------------------------------------------------------------------
def _sign(key: bytes, msg: str) -> bytes:
    return hmac.new(key, msg.encode("utf-8"), hashlib.sha256).digest()


class S3:
    def __init__(self):
        self.endpoint = os.environ.get("MINIO_ENDPOINT", "http://localhost:9000").rstrip("/")
        self.bucket = os.environ.get("MINIO_BUCKET", "geomine3d")
        self.access = os.environ.get("MINIO_ACCESS_KEY", "minioadmin")
        self.secret = os.environ.get("MINIO_SECRET_KEY", "minioadmin")
        self.host = urllib.parse.urlparse(self.endpoint).netloc

    def _headers(self, method: str, canonical_uri: str, query: str, payload_hash: str):
        now = datetime.datetime.now(datetime.timezone.utc)
        amzdate = now.strftime("%Y%m%dT%H%M%SZ")
        datestamp = now.strftime("%Y%m%d")
        region, service = "us-east-1", "s3"
        canonical_headers = f"host:{self.host}\nx-amz-content-sha256:{payload_hash}\nx-amz-date:{amzdate}\n"
        signed_headers = "host;x-amz-content-sha256;x-amz-date"
        canonical_request = "\n".join([method, canonical_uri, query, canonical_headers, signed_headers, payload_hash])
        scope = f"{datestamp}/{region}/{service}/aws4_request"
        string_to_sign = "\n".join(["AWS4-HMAC-SHA256", amzdate, scope,
                                    hashlib.sha256(canonical_request.encode("utf-8")).hexdigest()])
        k_date = _sign(("AWS4" + self.secret).encode("utf-8"), datestamp)
        k_region = _sign(k_date, region)
        k_service = _sign(k_region, service)
        k_signing = _sign(k_service, "aws4_request")
        signature = hmac.new(k_signing, string_to_sign.encode("utf-8"), hashlib.sha256).hexdigest()
        return {
            "Host": self.host,
            "x-amz-date": amzdate,
            "x-amz-content-sha256": payload_hash,
            "Authorization": f"AWS4-HMAC-SHA256 Credential={self.access}/{scope}, SignedHeaders={signed_headers}, Signature={signature}",
        }

    def delete(self, key: str):
        canonical_uri = f"/{self.bucket}/{urllib.parse.quote(key, safe='/')}"
        payload_hash = hashlib.sha256(b"").hexdigest()
        req = urllib.request.Request(self.endpoint + canonical_uri,
                                     method="DELETE", headers=self._headers("DELETE", canonical_uri, "", payload_hash))
        with urllib.request.urlopen(req, timeout=60) as resp:
            if resp.status not in (200, 204):
                raise RuntimeError(f"MinIO DELETE {key} returned {resp.status}")


# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------
def main() -> int:
    ap = argparse.ArgumentParser(description="P7b GeoMine3D Java DB cleanup, Plan B (backup-gated, two-phase)")
    mode = ap.add_mutually_exclusive_group()
    mode.add_argument("--dry-run", action="store_true", help="run cleanup in a transaction, verify, then ROLLBACK (default)")
    mode.add_argument("--execute", action="store_true", help="commit cleanup (requires verified --backup-dir)")
    mode.add_argument("--verify-only", action="store_true",
                      help="read-only verification of the post-cleanup state (expects the formal bookmark and zero orphan blobs)")
    ap.add_argument("--db", default=PRODUCTION_DB, help="target MySQL database (default: geomine3d)")
    ap.add_argument("--mysql-container", default="geomine3d-java-mysql")
    ap.add_argument("--mysql-user", default=os.environ.get("DB_USERNAME", "root"))
    ap.add_argument("--backup-dir", help="backup directory containing manifest.json; required for --execute")
    ap.add_argument("--confirm-delivery", action="store_true",
                    help="required with --execute when --db is the production database name")
    ap.add_argument("--purge-orphan-blobs", action="store_true",
                    help="phase 2: after phase 1 commit + verification, delete unreferenced file_blobs rows")
    ap.add_argument("--purge-minio", action="store_true",
                    help="phase 2: delete orphan MinIO sha256 objects (delivery DB only; requires orphan file_blobs to be zero or purged in the same run)")
    ap.add_argument("--json-out", help="write the full result JSON to this path")
    args = ap.parse_args()

    execute = bool(args.execute)
    verify_only = bool(args.verify_only)
    db = args.db
    if execute and db == PRODUCTION_DB and not args.confirm_delivery:
        print("REFUSED: --execute on production database requires --confirm-delivery (owner approval)", file=sys.stderr)
        return 2
    if args.purge_minio and (db != PRODUCTION_DB or not execute or not args.confirm_delivery):
        print("REFUSED: --purge-minio is only allowed with --execute --confirm-delivery on the delivery DB", file=sys.stderr)
        return 2

    backup = None
    if args.backup_dir:
        try:
            backup = verify_backup(Path(args.backup_dir))
        except Exception as exc:  # noqa: BLE001
            print(f"BACKUP CHECK FAILED: {exc}", file=sys.stderr)
            return 2
    elif execute:
        print("REFUSED: --execute requires --backup-dir with a verifiable manifest.json", file=sys.stderr)
        return 2

    password = (os.environ.get("MYSQL_PWD") or os.environ.get("MYSQL_ROOT_PASSWORD")
                or os.environ.get("DB_PASSWORD") or "root")
    mysql = Mysql(args.mysql_container, db, args.mysql_user, password)

    result = {
        "schema": "p7b-cleanup-v2-plan-b",
        "mode": "verify-only" if verify_only else ("execute" if execute else "dry-run"),
        "db": db,
        "startedAtUtc": now_utc(),
        "backup": backup,
    }

    pre = precheck(mysql)
    result["precheck"] = pre
    if not pre["ok"]:
        result["ok"] = False
        print(json.dumps(result, ensure_ascii=False, indent=2))
        return 1

    tables = mysql.base_tables()
    snap_sql = snapshot_sql(tables)
    if verify_only:
        output = mysql.run(snap_sql)
        _, snap = parse_tags(output)
        verification = verify_snapshot(snap, expect_formal_bookmark=True, expect_no_orphans=True)
        result["snapshot"] = snap
        result["counts"] = snap.get("counts", {})
        result["orphanBlobs"] = snap.get("orphanBlobs", [])
        result["verification"] = verification
        result["ok"] = verification["ok"]
        result["finishedAtUtc"] = now_utc()
        text = json.dumps(result, ensure_ascii=False, indent=2)
        if args.json_out:
            path = Path(args.json_out)
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(text + "\n", encoding="utf-8")
        summary = {
            "ok": result["ok"],
            "mode": result["mode"],
            "db": db,
            "counts": result["counts"],
            "verification": verification,
            "orphanBlobs": result["orphanBlobs"],
            "jsonOut": args.json_out,
        }
        print(json.dumps(summary, ensure_ascii=False, indent=2))
        return 0 if result["ok"] else 1

    before_output = mysql.run(snap_sql)
    _, before_snap = parse_tags(before_output)
    result["countsBefore"] = before_snap.get("counts", {})
    # Already-cleaned state (idempotent re-run, e.g. optional post-demo --purge-minio):
    # cleanup statements affect 0 rows and orphan file_blobs are already zero.
    before_clean = (
        len(before_snap.get("projects", [])) == 1
        and sorted(v["id"] for v in before_snap.get("versions", [])) == KEPT_VERSION_IDS
        and not before_snap.get("orphanBlobs")
    )
    result["beforeStateAlreadyClean"] = before_clean

    # Transaction: cleanup + in-transaction snapshot
    txn = "BEGIN;\n" + CLEANUP_SQL + snap_sql
    txn += "\nCOMMIT;\n" if execute else "\nROLLBACK;\n"
    out = mysql.run(txn)
    affected, values = parse_tags(out)
    result["affected"] = affected
    result["snapshotInTransaction"] = values
    planned_verify = verify_snapshot(values, expect_formal_bookmark=False,
                                     expect_no_orphans=before_clean)
    result["verificationInTransaction"] = planned_verify
    if not planned_verify["ok"]:
        # If execute already committed, surface the failure loudly. For dry-run
        # the rollback has already happened.
        result["ok"] = False
        result["error"] = "in-transaction verification failed after cleanup"
        result["finishedAtUtc"] = now_utc()
        print(json.dumps(result, ensure_ascii=False, indent=2))
        return 1

    # Post-rollback / post-commit read-only snapshot
    post_output = mysql.run(snap_sql)
    _, post_snap = parse_tags(post_output)
    result["snapshotAfter"] = post_snap
    if not execute:
        unchanged = post_snap.get("counts", {}) == result["countsBefore"]
        result["rollbackVerifiedCountsUnchanged"] = unchanged
        result["ok"] = unchanged
        result["countsAfter"] = post_snap.get("counts", {})
    else:
        # Phase 2: blob purge (separate transaction, after verification)
        orphan_list = post_snap.get("orphanBlobs", [])
        result["orphanBlobs"] = orphan_list
        result["minioOrphans"] = {
            "sha256Keys": [f"sha256/{o['sha256'][:2]}/{o['sha256']}" for o in orphan_list],
            "modelingTaskPrefixes": [f"modeling-tasks/{tid}/" for tid in REMOVED_MODELING_TASK_IDS],
        }
        if args.purge_orphan_blobs:
            purge_out = mysql.run(PURGE_BLOBS_SQL + "\nCOMMIT;\n")
            purge_affected, _ = parse_tags(purge_out)
            result["blobPurge"] = purge_affected
            post_purge_output = mysql.run(snap_sql)
            _, post_snap = parse_tags(post_purge_output)
            result["snapshotAfter"] = post_snap
            result["orphanBlobsAfterPurge"] = post_snap.get("orphanBlobs", [])
        final_verify = verify_snapshot(
            post_snap, expect_formal_bookmark=False,
            expect_no_orphans=(bool(args.purge_orphan_blobs)
                               or (before_clean and not post_snap.get("orphanBlobs"))))
        result["verification"] = final_verify
        result["countsAfter"] = post_snap.get("counts", {})
        minio_result = None
        if args.purge_minio:
            if post_snap.get("orphanBlobs"):
                # DB still has unreferenced file_blobs rows: purge them in the same
                # run (--purge-orphan-blobs) before touching MinIO objects.
                print("REFUSED: --purge-minio requires zero orphan file_blobs (run with --purge-orphan-blobs)", file=sys.stderr)
                result["ok"] = False
                result["error"] = "minio purge refused: DB still has orphan blobs"
            else:
                referenced = referenced_hashes(post_snap)
                s3 = S3()
                keys = list_model_prefix(s3, "sha256/") + list_model_prefix(s3, "modeling-tasks/")
                deleted, skipped = [], []
                removed_tasks = {str(t) for t in REMOVED_MODELING_TASK_IDS}
                for key in sorted(keys):
                    orphan = False
                    if key.startswith("sha256/"):
                        orphan = key.rsplit("/", 1)[-1].lower() not in referenced
                    elif key.startswith("modeling-tasks/"):
                        parts = key.split("/")
                        orphan = len(parts) > 1 and parts[1] in removed_tasks
                    if orphan:
                        s3.delete(key)
                        deleted.append(key)
                    else:
                        skipped.append(key)
                minio_result = {"deleted": deleted, "kept": len(skipped), "referencedHashes": len(referenced)}
        result["minioPurge"] = minio_result
        result["ok"] = final_verify["ok"] and (not args.purge_minio or minio_result is not None)
        # counts diff
        diff = {}
        for t in sorted(set(result["countsBefore"]) | set(result["countsAfter"])):
            b = result["countsBefore"].get(t, 0)
            a = result["countsAfter"].get(t, 0)
            if a != b:
                diff[t] = {"before": b, "after": a, "delta": a - b}
        result["countsDiff"] = diff

    if not execute and not verify_only:
        diff = {}
        planned = result["snapshotInTransaction"].get("counts", {})
        for t in sorted(set(result["countsBefore"]) | set(planned)):
            b = result["countsBefore"].get(t, 0)
            a = planned.get(t, 0)
            if a != b:
                diff[t] = {"before": b, "after": a, "delta": a - b}
        result["plannedCountsDiff"] = diff

    result["finishedAtUtc"] = now_utc()
    text = json.dumps(result, ensure_ascii=False, indent=2)
    if args.json_out:
        path = Path(args.json_out)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text + "\n", encoding="utf-8")
    summary = {
        "ok": result["ok"],
        "mode": result["mode"],
        "db": db,
        "backupVerified": bool(backup and backup.get("verified")),
        "affected": result.get("affected"),
        "verification": (result.get("verification") or planned_verify),
        "orphanBlobs": [o["sha256"] for o in result.get("orphanBlobs", result.get("snapshotInTransaction", {}).get("orphanBlobs", []))],
        "countsDiff": result.get("countsDiff", result.get("plannedCountsDiff")),
        "rollbackVerifiedCountsUnchanged": result.get("rollbackVerifiedCountsUnchanged"),
        "jsonOut": args.json_out,
    }
    print(json.dumps(summary, ensure_ascii=False, indent=2))
    return 0 if result["ok"] else 1


def referenced_hashes(snap: dict) -> set[str]:
    refs: set[str] = set()
    for v in snap.get("versions", []):
        for k in ("catalogSha256", "packageManifestSha256", "boreholeSnapshotSha256"):
            if v.get(k):
                refs.add(v[k].lower())
    for a in snap.get("assets", []):
        for k in ("renderSha256", "shellSha256", "vtuSha256"):
            if a.get(k):
                refs.add(a[k].lower())
    for a in snap.get("auxiliaryModels", []):
        for k in ("fileSha256", "alignmentSha256"):
            if a.get(k):
                refs.add(a[k].lower())
    for s in snap.get("settlementFields", []):
        for k in ("dataSha256", "manifestSha256", "npzSha256"):
            if s.get(k):
                refs.add(s[k].lower())
    return refs


def list_model_prefix(s3: S3, prefix: str) -> list[str]:
    """List object keys under a prefix (SigV4 ListObjectsV2)."""
    keys, token = [], None
    while True:
        params = [("list-type", "2"), ("max-keys", "1000"), ("prefix", prefix)]
        if token:
            params.append(("continuation-token", token))
        q = "&".join(f"{urllib.parse.quote(k, safe='-_.~')}={urllib.parse.quote(v, safe='-_.~')}" for k, v in sorted(params))
        canonical_uri = f"/{s3.bucket}"
        payload_hash = hashlib.sha256(b"").hexdigest()
        req = urllib.request.Request(s3.endpoint + canonical_uri + "?" + q,
                                     headers=s3._headers("GET", canonical_uri, q, payload_hash))
        with urllib.request.urlopen(req, timeout=60) as resp:
            body = resp.read()
        import xml.etree.ElementTree as ET
        root = ET.fromstring(body)
        ns = {"s3": root.tag.split("}")[0].strip("{")} if "}" in root.tag else {}
        for c in (root.findall("s3:Contents", ns) if ns else root.findall("Contents")):
            k = c.find("s3:Key", ns) if ns else c.find("Key")
            if k is not None and k.text:
                keys.append(k.text)
        trunc = root.find("s3:IsTruncated", ns) if ns else root.find("IsTruncated")
        if trunc is None or (trunc.text or "").lower() != "true":
            break
        nxt = root.find("s3:NextContinuationToken", ns) if ns else root.find("NextContinuationToken")
        token = nxt.text if nxt is not None else None
        if not token:
            break
    return keys


if __name__ == "__main__":
    sys.exit(main())
