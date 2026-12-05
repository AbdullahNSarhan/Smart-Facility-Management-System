# LCI-SFM — Database and State Management

**Status:** Both SQLite Databases Verified (`PRAGMA integrity_check = ok`, `WAL` mode); Management Schema Expansion Planned (Phases 2–6)

---

## 1. Dual-Database Isolation

| Database | Location | Engine & Mode | Owner | Scope |
|---|---|---|---|---|
| **Application DB** | Docker volume `lci-sfm_sqlite_data` (`/app/data/lci_sfm.db`) | Node.js 24 `node:sqlite` (`WAL`) | `lci_backend` | 30 tables + 5 triggers: facility rooms, devices, endpoints, telemetry, commands, alarms, people, RFID/PIN credentials, operator accounts |
| **Management DB** | Host `/var/lib/lci-sfm-agent/mgmt.db` (`0600`) | Node.js 22 `node:sqlite` (`WAL`) | `lci-mgmt:lci-mgmt` | Host control plane: admins, sessions, audit hash chain, backups, jobs, profiles, components, releases, end-node registry |

---

## 2. Existing Management DB Schema (`001_mgmt_core.sql` — `VERIFIED`)

1. `mgmt_schema_migrations` — Applied SQL migration versions and timestamps.
2. `mgmt_admins` — Local management users (`username`, `password_hash`, `role`, `must_change_password`, lockout counters).
3. `mgmt_sessions` — Active session tokens (SHA-256 hashed), CSRF secrets, expiry, IP, user-agent.
4. `mgmt_login_events` — Login success/failure history for brute-force & audit visibility.
5. `mgmt_audit_log` — Append-only SHA-256 hash-chained administrative audit trail (`prev_hash`, `entry_hash`).
6. `mgmt_backups` — Inventory of created backups (`kind`, `file_path`, `size_bytes`, `sha256`, `integrity_status`).
7. `mgmt_tasks` — Legacy lightweight task records (superseded/extended by `mgmt_jobs`).

---

## 3. Planned Management DB Expansion (`002_control_plane_foundation.sql`+)

Every new table includes `organization_id` (default `'default'`), `site_id` (default `'local-site'`), and `server_id` (default `'local-server'`) for Phase 10 multi-site readiness:

- **`mgmt_jobs` & `mgmt_job_steps`**: Persistent state machine (`PENDING` → `COMPLETED` / `ROLLED_BACK` / `INTERRUPTED`), actor, approval timestamp, JSON payload, step-by-step logs.
- **`mgmt_deployment_profiles`**: Built-in and custom deployment profiles (`minimal-mgmt`, `standard-sfm`, `full-facility`, `custom`) with component lists and compatibility rules.
- **`mgmt_components`**: Registered platform components (`lci-sfm-agent`, `lci-frontend`, `lci-backend`, `lci-mqtt`, `sqlite-db`), installed version, target version, health status, rollback capability.
- **`mgmt_releases`** (Phase 5): Cached verified release manifests, SHA-256 checksums, Ed25519 signature status, local artifact paths.
- **`mgmt_nodes` & `mgmt_node_events`** (Phase 6): Hardware-independent End Node registry, adapter ID, declared capabilities, lifecycle state, provisioning/update history.
- **`mgmt_config_snapshots`**: Indexed metadata for `/etc/lci-sfm-agent/config-history/*.json`.

---

## 4. Migration & Backup Strategy

- **Forward-Safe Migrations:** Applied sequentially inside SQLite transactions via `mgmt_schema_migrations`; pre-migration hot backup taken automatically before schema upgrades.
- **Hot Backups:** Application DB uses `VACUUM INTO` / online backup API; Management DB uses SQLite `.backup` / online backup API; every backup is verified with `PRAGMA integrity_check = ok` and SHA-256 checksum.
