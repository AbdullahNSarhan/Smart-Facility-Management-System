# LCI-SFM — Release and Update Architecture

**Status:** CLI `update.sh` / `update-offline.sh` Implemented; Manifest, Registry, Planner & GUI Pipeline Planned (Phase 5)

---

## 1. Local-First Release Principle

GitHub Releases (`AbdullahNSarhan/Smart-Facility-Management-System`) is an **optional distribution source**, never a runtime dependency. Administrators can either fetch signed releases when online or import verified offline bundles from USB/LAN storage into `/var/lib/lci-sfm-agent/releases/`.

---

## 2. Versioned Release Manifest Schema (`lci-release-manifest/v1`)

Every release artifact bundle MUST include a canonical JSON manifest validated against a strict schema before any download or staging action:

```json
{
  "schema_version": "1.0.0",
  "release_id": "lci-sfm-2.1.0",
  "release_version": "2.1.0",
  "release_date": "2026-12-15T00:00:00Z",
  "min_agent_version": "2.0.0",
  "components": [
    {
      "component_id": "lci-backend",
      "version": "2.1.0",
      "artifact_uri": "artifacts/lci-backend-2.1.0.tar.gz",
      "sha256": "<64-hex-chars>",
      "signature_ed25519": "<base64-signature>",
      "dependencies": { "lci-mqtt": ">=2.0.0 <3.0.0" },
      "compatible_with": { "lci-frontend": ">=2.1.0 <3.0.0" },
      "migrations": ["005_example.sql"],
      "config_changes": [],
      "hardware_compat": null,
      "rollback_supported": true,
      "install_strategy": "docker-image-load-and-recreate",
      "recovery_strategy": "restore-previous-image-and-db-snapshot"
    }
  ]
}
```

---

## 3. Verification & Security Gates

1. **Zero Execution Before Verification:** Artifacts are staged in `/var/lib/lci-sfm-agent/releases/staging/` (`0700`) and verified with `node:crypto` SHA-256 + pinned Ed25519 public key before extraction or Docker image load.
2. **Dependency & Compatibility Solver (`Update Planner`):** Computes transitive dependencies, detects version incompatibilities, identifies required SQLite migrations, estimates downtime, checks free disk space (`>= 2x` artifact size), and blocks unsafe combinations.
3. **Honest Rollback Reporting:** The planner explicitly flags whether each component supports automated rollback (e.g., container image rollback = `true`; irreversible schema migration = `db-snapshot-restore-only`; non-OTA firmware = `manual-only`).

---

## 4. 9-Stage Update Pipeline

`1. CHECK` → `2. PLAN` → `3. REVIEW` → `4. APPROVE` → `5. BACKUP` → `6. STAGE` → `7. APPLY` → `8. VERIFY` → `9. COMMIT` (or `ROLLBACK`)

- Every stage persists state to `mgmt_jobs` / `mgmt_job_steps`.
- Post-apply verification checks `/api/health/live`, `/api/health/ready`, SQLite `PRAGMA integrity_check`, and MQTT connectivity before committing.

---

## 5. Management Agent Self-Update Safety

Because `lci-sfm-agent` cannot safely overwrite its own running process without risking lockout, Agent self-updates run through an independent helper (`lci-sfm-agent-updater.service` / staged symlink swap under `/usr/lib/lci-sfm-agent-releases/<ver>`) that verifies `/api/mgmt/v1/health` within 30 seconds and automatically reverts the symlink + restarts the previous version on failure.
