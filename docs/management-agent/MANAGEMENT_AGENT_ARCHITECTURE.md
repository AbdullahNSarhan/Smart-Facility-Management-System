# LCI-SFM — Management Agent Architecture

**Architecture Style:** Modular Monolith (Native Node.js `v22+`, zero external npm dependencies)  
**Runtime:** `lci-sfm-agent.service` (`lci-mgmt`) + `lci-sfm-privd.socket` (`root` allowlist helper)  
**Companion Reference:** [MANAGEMENT_AGENT.md](file:///opt/lci-sfm/docs/MANAGEMENT_AGENT.md)

---

## 1. Logical Module Architecture (19 Responsibilities)

All 19 logical responsibilities live inside `/opt/lci-sfm/management/src/` with strict service/controller boundaries and no microservice sprawl:

| # | Logical Module | Current Status | Primary Location / Target Location | Dependencies |
|---|---|---|---|---|
| 1 | **Authentication & Authorization** | `IMPLEMENTED` (basic admin) → `EXPAND` (RBAC) | `src/security/auth.js`, `src/controllers/authAndSecurityController.js` | `mgmt.db` (`mgmt_admins`, `mgmt_sessions`) |
| 2 | **Server Inventory** | `IMPLEMENTED` (basic) → `EXPAND` | `src/services/networkInspector.js`, `src/controllers/overviewController.js` | OS `/proc`, `ip`, `df`, `privd` |
| 3 | **Server Configuration Manager** | `PARTIAL` (`.env`, access) → `EXPAND` (Phase 4) | `src/services/envFileCodec.js`, `src/controllers/serverConfigController.js` | `privd` (`config.*`, `netplan.*`, `hostname.*`) |
| 4 | **Deployment Manager** | `PARTIAL` (wizard) → `EXPAND` (Phase 3) | `src/controllers/wizardBackupLogsController.js`, `src/services/deploymentService.js` | Job Orchestrator, Deployment Profiles, `privd` |
| 5 | **Deployment Profiles** | `PLANNED` (Phase 2/3) | `src/services/profileService.js` + `mgmt_deployment_profiles` | Component Registry |
| 6 | **Component Registry** | `PLANNED` (Phase 2/5) | `src/services/componentRegistry.js` + `mgmt_components` | Docker/systemd probes, `mgmt.db` |
| 7 | **Release Manager** | `PLANNED` (Phase 5) | `src/services/releaseManager.js` + `mgmt_releases` | Local Artifact Cache, `node:crypto` (SHA-256 + Ed25519) |
| 8 | **Update Planner** | `PLANNED` (Phase 5) | `src/services/updatePlanner.js` | Component Registry, Release Manager |
| 9 | **Update Executor** | `PLANNED` (Phase 5) | `src/services/updateExecutor.js` | Job Orchestrator, Backup Manager, `privd` |
| 10 | **Rollback Manager** | `PARTIAL` (60s network rollback) → `EXPAND` | `src/services/listenerManager.js`, `src/services/rollbackManager.js` | Config History, Backup Manager, `privd` |
| 11 | **Node Registry** | `PLANNED` (Phase 2/6) | `src/services/nodeRegistry.js` + `mgmt_nodes` | Device Adapter Manager, Main App MQTT/DB bridge |
| 12 | **Node Provisioner** | `PLANNED` (Phase 6) | `src/services/nodeProvisioner.js` | Node Registry, `privd` (`mqtt.provision`) |
| 13 | **Device Adapter Manager** | `PLANNED` (Phase 6) | `src/adapters/adapterManager.js` | Adapter plugins (`esp32`, `linux`, `sensor`, `camera`) |
| 14 | **Firmware Manager** | `PLANNED` (Phase 7) | `src/services/firmwareManager.js` + `mgmt_firmware_releases` | Release Manager, Device Adapter Manager |
| 15 | **Job Orchestrator** | `PARTIAL` (`taskRunner.js`) → `EXPAND` (Phase 2/3) | `src/services/jobOrchestrator.js` + `mgmt_jobs`, `mgmt_job_steps` | `mgmt.db`, Audit Manager |
| 16 | **Health Monitor** | `IMPLEMENTED` → `EXPAND` | `src/controllers/overviewController.js`, `src/services/healthMonitor.js` | HTTPS probes, Docker health, SQLite `PRAGMA`, disk/RAM |
| 17 | **Backup & Recovery Manager** | `IMPLEMENTED` (manual) → `EXPAND` (Phase 8) | `src/privd/opsBackup.js`, `src/services/backupService.js` | `privd`, `mgmt_backups`, retention scheduler |
| 18 | **Audit & Event Manager** | `IMPLEMENTED` (SHA-256 hash chain) | `src/db/mgmtDatabase.js` | `mgmt_audit_log`, `redactor.js` |
| 19 | **Notification Manager** | `PLANNED` (Phase 2/8) | `src/services/notificationService.js` + `mgmt_events` | Health Monitor, Job Orchestrator, Audit Manager |

---

## 2. Privileged Helper (`privd`) Contract

- **Transport:** Line-delimited JSON over `/run/lci-sfm-agent/privd.sock` (`0660 root:lci-mgmt`).
- **Execution Safety:** `execSafe.js` exclusively uses `child_process.execFile` with explicit binary paths and validated argument arrays (`shell: false`). Arbitrary command strings are structurally impossible.
- **Dispatch Allowlist:** Only actions matching `/^[a-z][a-zA-Z0-9._-]{2,48}$/` and registered in `src/privd/dispatcher.js` are executed.

---

## 3. Inter-Module Rules

1. **No Circular Dependencies:** `router.js` → `controllers/*` → `services/*` → (`db/*`, `privClient.js`, `security/*`).
2. **No Unaudited State Mutation:** Every mutating API route writes a redacted entry to `mgmt_audit_log` (including actor, IP, action, target, and outcome).
3. **Zero Fabricated Status:** Every status indicator in the GUI must come from live probes (`healthMonitor`, `privd`, `mgmt.db`), never hardcoded `"OK"` constants.
