#!/usr/bin/env python3
"""P7b §6 data cleanup for the GeoMine3D Java delivery database.

Two-phase, auditable operational cleanup (no public delete API is added):

  Phase 1 (single transaction):
    Removes test projects/versions, test bookmarks, the modeling example
    version and its dependent records, test audit/import/publication
    references, and the P5 borehole resource-tree rows whose source version
    is the removed version 8. The demo project (7) and the 12-04 formal
    READY version (7) plus its P3/P4 auxiliary models and settlement field
    are preserved byte-for-byte.

  Phase 2 (only with --purge-orphan-blobs, after phase 1 commit and
    verification): deletes file_blobs rows that are no longer referenced by
    any retained record. With --purge-minio (only allowed on the delivery DB
    with --confirm-delivery) the matching MinIO objects and removed modeling
    task input prefixes are deleted through the S3 API.

Safety:
  * --dry-run (default) runs the whole transaction and verification, prints
    the result, then ROLLBACKs.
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
      --purge-orphan-blobs --purge-minio --json-out docs/v2-p7/p7b/execute-result.json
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
# Audited P7b constants (see docs/v2-p7/p7b/PLAN.md)
# ---------------------------------------------------------------------------
FORMAL_PROJECT_ID = 7
FORMAL_VERSION_ID = 7
PRODUCTION_DB = "geomine3d"

REMOVABLE_PROJECT_IDS = [1, 2, 3, 4, 5, 6, 8]
REMOVABLE_VERSION_IDS = [1, 2, 3, 4, 5, 6, 8, 9]
TEST_BOOKMARK_IDS = [6, 8, 9, 84]
# project 7 audit rows that are test-only: 15 = failed import test, 16 = modeling example submit
# (model_version_id NULL), 23 = failed aux register test
TEST_AUDIT_EVENT_IDS = [15, 16, 23]
# project 7 failed test import run (id 8); id 9 references removed version 8
TEST_IMPORT_RUN_IDS = [8]
REMOVED_MODELING_TASK_IDS = [1]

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
  'id',id,'projectId',project_id,'modelVersionId',model_version_id,'ownerId',owner_id,'name',name
)),JSON_ARRAY()) FROM section_bookmarks;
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
    bk = mysql.json_value("SELECT COALESCE(JSON_ARRAYAGG(JSON_OBJECT('id',id,'projectId',project_id,'name',name)),JSON_ARRAY()) FROM section_bookmarks;")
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
    unexpected_p = sorted(p["id"] for p in projects if p["id"] != FORMAL_PROJECT_ID and p["id"] not in REMOVABLE_PROJECT_IDS)
    if unexpected_p:
        errors.append(f"unexpected projects not in audited removal list: {unexpected_p}")
    unexpected_v = sorted(v["id"] for v in versions if v["id"] != FORMAL_VERSION_ID and v["id"] not in REMOVABLE_VERSION_IDS)
    if unexpected_v:
        errors.append(f"unexpected versions not in audited removal list: {unexpected_v}")
    unexpected_b = sorted(b["id"] for b in bk if b["id"] not in TEST_BOOKMARK_IDS)
    # bookmarks outside the test list are preserved, not an error; report them
    return {
        "ok": not errors,
        "errors": errors,
        "projectIds": sorted(p["id"] for p in projects),
        "versionIds": sorted(v["id"] for v in versions),
        "bookmarkIds": sorted(b["id"] for b in bk),
        "preservedBookmarkIds": unexpected_b,
    }


CLEANUP_SQL = f"""
START TRANSACTION;
DELETE FROM section_bookmarks WHERE id IN ({','.join(map(str, TEST_BOOKMARK_IDS))}) OR project_id <> {FORMAL_PROJECT_ID};
SELECT 'P7B','AFFECTED','delete_bookmarks',ROW_COUNT();
DELETE FROM section_jobs WHERE model_version_id <> {FORMAL_VERSION_ID};
SELECT 'P7B','AFFECTED','delete_section_jobs',ROW_COUNT();
DELETE FROM section_results WHERE model_version_id <> {FORMAL_VERSION_ID};
SELECT 'P7B','AFFECTED','delete_section_results',ROW_COUNT();
DELETE FROM borehole_log_segments
 WHERE model_version_id IN (SELECT model_version_id FROM borehole_resource_sources
                            WHERE project_id <> {FORMAL_PROJECT_ID} OR model_version_id <> {FORMAL_VERSION_ID} OR source_version_id <> {FORMAL_VERSION_ID})
    OR model_version_id <> {FORMAL_VERSION_ID}
    OR borehole_id IN (SELECT id FROM boreholes WHERE model_version_id <> {FORMAL_VERSION_ID});
SELECT 'P7B','AFFECTED','delete_borehole_log_segments',ROW_COUNT();
DELETE FROM borehole_resource_sources
 WHERE project_id <> {FORMAL_PROJECT_ID} OR model_version_id <> {FORMAL_VERSION_ID} OR source_version_id <> {FORMAL_VERSION_ID};
SELECT 'P7B','AFFECTED','delete_borehole_resource_sources',ROW_COUNT();
DELETE FROM visual_preferences WHERE project_id <> {FORMAL_PROJECT_ID} OR model_version_id <> {FORMAL_VERSION_ID};
SELECT 'P7B','AFFECTED','delete_visual_preferences',ROW_COUNT();
DELETE FROM auxiliary_models WHERE project_id <> {FORMAL_PROJECT_ID} OR model_version_id <> {FORMAL_VERSION_ID};
SELECT 'P7B','AFFECTED','delete_auxiliary_models',ROW_COUNT();
DELETE FROM settlement_fields WHERE project_id <> {FORMAL_PROJECT_ID} OR model_version_id <> {FORMAL_VERSION_ID};
SELECT 'P7B','AFFECTED','delete_settlement_fields',ROW_COUNT();
DELETE FROM modeling_tasks
 WHERE project_id <> {FORMAL_PROJECT_ID}
    OR (model_version_id IS NOT NULL AND model_version_id <> {FORMAL_VERSION_ID})
    OR id IN ({','.join(map(str, REMOVED_MODELING_TASK_IDS))});
SELECT 'P7B','AFFECTED','delete_modeling_tasks',ROW_COUNT();
DELETE FROM import_runs
 WHERE project_id <> {FORMAL_PROJECT_ID}
    OR (model_version_id IS NOT NULL AND model_version_id <> {FORMAL_VERSION_ID})
    OR id IN ({','.join(map(str, TEST_IMPORT_RUN_IDS))});
SELECT 'P7B','AFFECTED','delete_import_runs',ROW_COUNT();
DELETE FROM version_publications WHERE project_id <> {FORMAL_PROJECT_ID} OR to_version_id <> {FORMAL_VERSION_ID};
SELECT 'P7B','AFFECTED','delete_publications_other',ROW_COUNT();
UPDATE version_publications SET from_version_id = NULL
 WHERE from_version_id IS NOT NULL AND from_version_id <> {FORMAL_VERSION_ID};
SELECT 'P7B','AFFECTED','null_publication_from_version',ROW_COUNT();
DELETE FROM audit_events
 WHERE project_id <> {FORMAL_PROJECT_ID}
    OR (model_version_id IS NOT NULL AND model_version_id <> {FORMAL_VERSION_ID})
    OR id IN ({','.join(map(str, TEST_AUDIT_EVENT_IDS))});
SELECT 'P7B','AFFECTED','delete_audit_events',ROW_COUNT();
DELETE FROM model_assets WHERE model_version_id <> {FORMAL_VERSION_ID};
SELECT 'P7B','AFFECTED','delete_model_assets',ROW_COUNT();
DELETE FROM borehole_segments WHERE borehole_id IN (SELECT id FROM boreholes WHERE model_version_id <> {FORMAL_VERSION_ID});
SELECT 'P7B','AFFECTED','delete_borehole_segments',ROW_COUNT();
DELETE FROM boreholes WHERE model_version_id <> {FORMAL_VERSION_ID};
SELECT 'P7B','AFFECTED','delete_boreholes',ROW_COUNT();
UPDATE projects SET active_version_id = NULL WHERE id <> {FORMAL_PROJECT_ID} AND active_version_id IS NOT NULL;
SELECT 'P7B','AFFECTED','clear_removed_active_versions',ROW_COUNT();
DELETE FROM model_versions WHERE id <> {FORMAL_VERSION_ID};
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


def verify_snapshot(snap: dict) -> dict:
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
    counts = snap.get("counts", {})
    fk = snap.get("fkViolations", [])

    def check(name, ok, detail=""):
        return {"name": name, "ok": bool(ok), "detail": detail}

    checks = []
    p7 = projects[0] if len(projects) == 1 else None
    checks.append(check("only one project (id 7)", len(projects) == 1 and p7["id"] == FORMAL_PROJECT_ID and p7["name"] == "锦界煤矿三维地质模型",
                        f"projects={[(p['id'], p['name']) for p in projects]}"))
    checks.append(check("active pointer is version 7", p7 and p7["activeVersionId"] == FORMAL_VERSION_ID,
                        f"activeVersionId={p7['activeVersionId'] if p7 else None}"))
    checks.append(check("project 7 not archived", p7 and p7["archivedAt"] is None))
    v7 = versions[0] if len(versions) == 1 else None
    checks.append(check("only one version (id 7, READY)",
                        len(versions) == 1 and v7["id"] == FORMAL_VERSION_ID and v7["projectId"] == 7 and v7["state"] == "READY",
                        f"versions={[(v['id'], v['state']) for v in versions]}"))
    if v7:
        for key in ("catalogSha256", "packageManifestSha256", "boreholeSnapshotSha256"):
            checks.append(check(f"version 7 {key}", v7[key] == EXPECTED[key], v7[key]))
    checks.append(check("8 formal assets", len(assets) == EXPECTED["assetCount"] and counts.get("model_assets") == 8, f"count={len(assets)}"))
    asset_map = {a["code"]: a for a in assets}
    checks.append(check("asset codes/layer hashes match formal 12-04 package",
                        set(asset_map) == set(EXPECTED["assetHashes"]) and all(
                            a["modelVersionId"] == 7 and a["renderSha256"] == EXPECTED["assetHashes"][code]
                            and a["shellSha256"] == EXPECTED["assetHashes"][code] for code, a in asset_map.items()),
                        f"codes={sorted(asset_map)}"))
    checks.append(check("12 formal boreholes", counts.get("boreholes") == EXPECTED["boreholeCount"], f"count={counts.get('boreholes')}"))
    checks.append(check("268 formal borehole segments", counts.get("borehole_segments") == EXPECTED["boreholeSegmentCount"], f"count={counts.get('borehole_segments')}"))
    aux_map = {a["kind"]: a for a in aux}
    checks.append(check("2 P3 auxiliary models with formal hashes",
                        len(aux) == 2 and set(aux_map) == set(EXPECTED["auxiliary"]) and all(
                            aux_map[k]["modelVersionId"] == 7
                            and aux_map[k]["fileSha256"] == EXPECTED["auxiliary"][k]["fileSha256"]
                            and aux_map[k]["alignmentSha256"] == EXPECTED["auxiliary"][k]["alignmentSha256"] for k in aux_map),
                        f"kinds={sorted(aux_map)}"))
    s = settle[0] if len(settle) == 1 else None
    checks.append(check("1 P4 settlement field with formal hashes",
                        s is not None and s["modelVersionId"] == 7 and s["fieldName"] == EXPECTED["settlement"]["fieldName"]
                        and s["dataSha256"] == EXPECTED["settlement"]["dataSha256"]
                        and s["manifestSha256"] == EXPECTED["settlement"]["manifestSha256"]
                        and s["npzSha256"] == EXPECTED["settlement"]["npzSha256"],
                        f"fields={[(x['fieldName'], x['modelVersionId']) for x in settle]}"))
    # Bookmarks: test bookmarks must be gone; a bookmark created by the owner on
    # version 7 after P7b is preserved and reported.
    bad_bk = [b for b in bookmarks if b["modelVersionId"] != 7 or b["projectId"] != 7 or b["id"] in TEST_BOOKMARK_IDS]
    checks.append(check("no test bookmarks / no bookmark references removed versions", not bad_bk,
                        f"bookmarks={[b['id'] for b in bookmarks]}"))
    checks.append(check("publications reference only kept version 7",
                        len(pubs) >= 1 and all(p["projectId"] == 7 and p["toVersionId"] == 7 and p["fromVersionId"] in (None, 7) for p in pubs)
                        and any(p["id"] == 9 for p in pubs),
                        f"publications={pubs}"))
    checks.append(check("import_runs reference only kept version 7",
                        len(imports) >= 1 and all(i["projectId"] == 7 and i["modelVersionId"] in (7, None) for i in imports)
                        and any(i["id"] == 7 for i in imports),
                        f"imports={[(i['id'], i['modelVersionId'], i['status']) for i in imports]}"))
    checks.append(check("audit_events reference only kept project/version 7 or project-level rows",
                        len(audits) >= 7 and all(a["projectId"] == 7 and a["modelVersionId"] in (7, None) and a["id"] not in TEST_AUDIT_EVENT_IDS for a in audits),
                        f"auditIds={[a['id'] for a in audits]}"))
    checks.append(check("modeling_tasks emptied",
                        counts.get("modeling_tasks") == 0, f"count={counts.get('modeling_tasks')}"))
    checks.append(check("visual_preferences reference only kept version 7",
                        all(p["projectId"] == 7 and p["modelVersionId"] == 7 for p in prefs), f"prefs={prefs}"))
    checks.append(check("borehole resource-tree rows removed with removed source version 8",
                        counts.get("borehole_resource_sources") == 0 and counts.get("borehole_log_segments") == 0,
                        f"resource_sources={counts.get('borehole_resource_sources')}, log_segments={counts.get('borehole_log_segments')}"))
    bad_fk = [x for x in fk if x["count"] != 0]
    checks.append(check("referential integrity (all FK checks zero)", not bad_fk, json.dumps(bad_fk, ensure_ascii=False)))
    checks.append(check("orphan blobs listed", isinstance(snap.get("orphanBlobs"), list),
                        f"count={len(snap.get('orphanBlobs', []))}"))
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
    ap = argparse.ArgumentParser(description="P7b GeoMine3D Java DB cleanup (backup-gated, two-phase)")
    mode = ap.add_mutually_exclusive_group()
    mode.add_argument("--dry-run", action="store_true", help="run cleanup in a transaction, verify, then ROLLBACK (default)")
    mode.add_argument("--execute", action="store_true", help="commit cleanup (requires verified --backup-dir)")
    ap.add_argument("--db", default=PRODUCTION_DB, help="target MySQL database (default: geomine3d)")
    ap.add_argument("--mysql-container", default="geomine3d-java-mysql")
    ap.add_argument("--mysql-user", default=os.environ.get("DB_USERNAME", "root"))
    ap.add_argument("--backup-dir", help="backup directory containing manifest.json; required for --execute")
    ap.add_argument("--confirm-delivery", action="store_true",
                    help="required with --execute when --db is the production database name")
    ap.add_argument("--purge-orphan-blobs", action="store_true",
                    help="phase 2: after phase 1 commit + verification, delete unreferenced file_blobs rows")
    ap.add_argument("--purge-minio", action="store_true",
                    help="phase 2: delete orphan MinIO sha256 objects and removed modeling-task prefixes (delivery DB only; requires orphan file_blobs to be zero or purged in the same run)")
    ap.add_argument("--json-out", help="write the full result JSON to this path")
    args = ap.parse_args()

    execute = bool(args.execute)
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
        "schema": "p7b-cleanup-v1",
        "mode": "execute" if execute else "dry-run",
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
    before_output = mysql.run(snap_sql)
    _, before_snap = parse_tags(before_output)
    result["countsBefore"] = before_snap.get("counts", {})

    # Transaction: cleanup + in-transaction snapshot
    txn = "BEGIN;\n" + CLEANUP_SQL + snap_sql
    txn += "\nCOMMIT;\n" if execute else "\nROLLBACK;\n"
    out = mysql.run(txn)
    affected, values = parse_tags(out)
    result["affected"] = affected
    result["snapshotInTransaction"] = values
    planned_verify = verify_snapshot(values)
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
        final_verify = verify_snapshot(post_snap)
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

    if not execute:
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
