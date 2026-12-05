# Phase 0 — Environment Discovery & Existing System Baseline Audit

**Audit Timestamp:** `2026-12-05T00:52:34Z` (`02:52 EET`)  
**Repository Root:** `/opt/lci-sfm` (`main...origin/main`, base commit `c5dfe57`, uncommitted Management Agent + docs)  
**Pre-Program Backups Created & Verified:**
- Application DB: `/opt/lci-sfm/backups/lci_sfm_pre_roadmap_20261205T005234Z.db` (`348 KB`, `0600`, `PRAGMA integrity_check = ok`)
- Management DB: `/opt/lci-sfm/backups/mgmt_pre_roadmap_20261205T005234Z.db` (`92 KB`, `0600`, `PRAGMA integrity_check = ok`)
- Agent Config: `/etc/lci-sfm-agent/config-history/pre_roadmap_20261205T005234Z.json` (`0600`)

---

## Classification Legend
- **VERIFIED:** Directly observed via live host commands or file inspection during this audit.
- **HISTORICAL:** Recorded in prior session/repo docs; requires re-verification before relying on operational edge cases.
- **ASSUMPTION:** Reasonable engineering inference not yet tested on external hardware.
- **UNKNOWN:** Information not yet available (e.g., future End Node hardware models, static IP plan).

---

## 1. Verified Current Architecture (`VERIFIED`)

LCI-SFM runs as two isolated layers on `bedo-pc` (`Ubuntu 26.04.1 LTS`, kernel `7.0.0-44-generic x86_64`, `4 vCPU`, `5.2 GiB RAM` with `2.3 GiB` available, `35 GiB` root disk with `19 GiB` free, timezone `Africa/Cairo`, NTP active):

1. **Host Management Plane (Native `systemd`, Outside Docker):**
   - `lci-sfm-agent.service` (Node.js `v22.22.1`, user `lci-mgmt`, HTTPS on `127.0.0.1:9443`).
   - `lci-sfm-privd.socket` / `lci-sfm-privd.service` (root socket-activated privileged helper on `/run/lci-sfm-agent/privd.sock`, `0660 root:lci-mgmt`).
   - Dedicated SQLite database `/var/lib/lci-sfm-agent/mgmt.db` (`WAL` mode, `0600 lci-mgmt:lci-mgmt`).
2. **Application Plane (Docker Compose `2.40.3`, Docker `29.1.3`):**
   - `lci_frontend` (`nginx:1.27-alpine`) serving the Vite 6 SPA + TLS (`80`/`443`).
   - `lci_backend` (`lci-sfm-backend:2.0.0-rc.1`, Node.js `v24.22.3`, `healthy`) with embedded `node:sqlite`.
   - `lci_mqtt_broker` (`eclipse-mosquitto:2.0`, authenticated MQTT on `127.0.0.1:1883`).

---

## 2. Existing Component Inventory (`VERIFIED`)

| Component | Location / Runtime | Status |
|---|---|---|
| Main Frontend SPA | `/opt/lci-sfm/frontend/`, built to `dist/`, served by `lci_frontend` | Deployed, 16 routes, custom SVG illustrations |
| Main Backend API/WS/MQTT | `/opt/lci-sfm/backend/src/`, container `lci_backend` | Running (`healthy`), 30 SQLite tables |
| MQTT Broker | `/opt/lci-sfm/mosquitto/`, container `lci_mqtt_broker` | Running (`127.0.0.1:1883`) |
| Management Agent | `/opt/lci-sfm/management/` → `/usr/lib/lci-sfm-agent/` | Running (`enabled`, `active`), 8 UI routes |
| Privileged Helper (`privd`) | `/usr/lib/lci-sfm-agent/bin/lci-sfm-privd.js` | Socket-activated (`enabled`, `active`) |
| CLI Recovery Tool | `/usr/local/sbin/lci-sfm-agent-ctl` | Installed (`verify-audit`, `emergency-local`) |
| Install/Update Scripts | `install.sh`, `update.sh`, `install-offline.sh`, `update-offline.sh`, `scripts/build-offline-bundle.sh`, `management/scripts/install-agent.sh` | Verified via `bash -n` |

---

## 3. Existing Service & Port Inventory (`VERIFIED`)

| Port / Socket | Binding | Process / Service | Firewall (UFW) |
|---|---|---|---|
| `9443/tcp` | `127.0.0.1:9443` (`LOCAL_ONLY`) | `lci-sfm-agent.service` (`node`) | `ALLOW IN` from `192.168.204.0/24` |
| `443/tcp` | `127.0.0.1:443`, `192.168.204.139:443` | `lci_frontend` (`docker-proxy`) | `ALLOW IN` from `192.168.204.0/24` |
| `80/tcp` | `127.0.0.1:80`, `192.168.204.139:80` | `lci_frontend` (`docker-proxy`) | `ALLOW IN` from `192.168.204.0/24` |
| `1883/tcp` | `127.0.0.1:1883` | `lci_mqtt_broker` (`docker-proxy`) | Loopback only |
| `3000/tcp` | Docker internal bridge (`br-481975f7f248`) | `lci_backend` | Not host-exposed |
| `22/tcp` | `ssh`/`sshd` currently `inactive` | OpenSSH (not active) | `ALLOW IN` Anywhere (`lci-sfm-ssh`) |
| Unix Socket | `/run/lci-sfm-agent/privd.sock` (`0660`) | `lci-sfm-privd.socket` | Local IPC only |

**Network (`VERIFIED`):** `ens33` has `192.168.204.139/24` via DHCP (`default via 192.168.204.2`, DNS `192.168.204.2`).

---

## 4. Database & Backup Inventory (`VERIFIED`)

- **Application SQLite DB:** Docker volume `lci-sfm_sqlite_data` → `/app/data/lci_sfm.db` (`30` tables, `PRAGMA integrity_check = ok`).
- **Management SQLite DB:** `/var/lib/lci-sfm-agent/mgmt.db` (`7` tables: `mgmt_admins`, `mgmt_audit_log`, `mgmt_backups`, `mgmt_login_events`, `mgmt_schema_migrations`, `mgmt_sessions`, `mgmt_tasks`; `WAL` mode, `PRAGMA integrity_check = ok`; audit hash chain verified `7` entries).
- **Backups on Disk:** 7 verified backups in `/opt/lci-sfm/backups/` (`0600`) and 1 managed backup in `/var/lib/lci-sfm-agent/backups/`.

---

## 5. Security Posture (`VERIFIED`)

- **Strengths:** UFW active (`deny incoming`), bootstrap credentials removed after password rotation, `scrypt` password hashing, `HttpOnly`/`SameSite=Strict` cookies + CSRF token validation, local CA + TLS 1.2+ with SAN (`127.0.0.1`, `192.168.204.139`), strict `privd` allowlist, tamper-evident SHA-256 audit log, zero secrets in Git working tree.
- **Gaps / Items to Harden:**
  - Role-based authorization in Management Agent currently has a single admin role (`admin`); granular RBAC (`SuperAdmin`, `Operator`, `Auditor`) is not yet implemented.
  - Management Agent is still in `LOCAL_ONLY` mode (LAN `BOTH` activation not yet confirmed).
  - Release signature verification (Ed25519) and signed manifests are not yet implemented.

---

## 6. Existing Features (`VERIFIED`)

- **Main LCI-SFM App:** 16-route operational SPA, rooms/devices/endpoints, RFID/PIN credentials, alarm rules & notifications, WebSocket live streams, MQTT `MQTT_V1` + `LEGACY_V1` ingestion, command truthfulness coordinator, camera snapshot SSRF proxy, CSV exports.
- **Management Agent (Current 8-Section Console):** Overview, Installation Wizard (basic 5-step), Network & Access (transactional 60s rollback), Services (Docker status/restart), Application Settings (`.env` editor), Security & Audit (password rotation, session policy, hash-chain audit viewer), Backup & Recovery (manual SQLite/config/full backup), Logs (journald/container viewer).

---

## 7. Known Defects & Technical Debt (`VERIFIED` / `HISTORICAL`)

1. `TD-06` (`HISTORICAL`, non-blocking): `ReleaseOperationsService.tick()` polls per-device every `1000ms` (SQLite N+1 at 100+ devices).
2. `mgmt_tasks` is currently a lightweight log rather than a resumable, multi-stage persistent Job Orchestrator with rollback state transitions.
3. Management GUI currently has 8 sections; 5 target sections (**Server Configuration**, **Deployment Center**, **Deployment Profiles**, **Component Management / Update Center**, **End Node Management**, **Maintenance & Health**) are not yet built.
4. `ens33` IP `192.168.204.139/24` is DHCP-assigned (`dynamic`), risking IP drift across reboots.

---

## 8. Missing Functionality (Target Program Scope)

- **Phase 2:** Expanded 13-section Management GUI Foundation with RBAC visibility, real-time job tracking, and responsive/accessible navigation.
- **Phase 3:** GUI-First Bootstrap + 14-stage Installation Wizard + Deployment Profiles + Persistent Job Orchestrator.
- **Phase 4:** Full Server Configuration Manager (hostname, NIC, DHCP/static Netplan, gateway/DNS, MQTT settings, TLS lifecycle).
- **Phase 5:** Component Registry, Versioned Signed Release Manifests, Update Planner, 9-stage Update Pipeline, Offline Artifact Cache, Agent Self-Updater.
- **Phase 6:** Hardware-Independent End Node Registry, Lifecycle State Machine, Device Adapter Interface (`ESP32`, `Linux`, `Sensor`, `Camera/Access`).
- **Phase 7:** Capability-Aware Firmware Management & Staged Rollout Engine.
- **Phase 8:** Scheduled Backups, Retention Policy, Restore Preview & Automated Restore Verification.
- **Phase 9:** Full Threat Model Security Hardening, Granular RBAC, Security Test Suite.
- **Phase 10:** Multi-Server / Multi-Site Entity Model & Local-Autonomy Extension Points.

---

## 9. Existing Test Coverage (`VERIFIED`)

- Main App (`lci-sfm-validator:node24`): `npm run lint` (`57/57` modules), `npm test` (`71/71` tests passing).
- Management Agent: `node --test management/test/*.test.js` (`6/6` passing) + Playwright UI smoke (`management/test/mgmt-ui-smoke.mjs`, `8/8` routes, `0` external requests).
- Shell scripts: `bash -n` (`6/6` scripts passing).

---

## 10. Risks, Assumptions & Unknowns

- **Unknowns:** Exact physical End Node hardware models, ESP32/Linux bootloader OTA capabilities, and target static LAN IP/DNS allocation.
- **Assumptions:** Ubuntu 24.04/26.04 LTS with `systemd`, Docker Engine, and UFW remains the host target; single-site local operation is the immediate deployment target.
- **Top Risks:** (1) DHCP IP drift on `ens33`; (2) Host reboot persistence not yet live-tested; (3) Uncommitted Management Agent work in `/opt/lci-sfm` not yet pushed to GitHub.
