# LCI-SFM — Stable Production Baseline & Future Development Policy

**Document Status:** Production Baseline Reference  
**Platform Version:** `v2.0.0-rc.1` (Git base `c5dfe57` + Independent Host Management Agent)  
**Host Reference:** Ubuntu `26.04.1 LTS` (`x86_64`), native Node.js `v22.22.1`, Docker Compose stack  
**Scope:** Architecture baseline, operational boundaries, recovery procedures, and engineering governance for future work.

---

## 1. Current System Architecture

LCI-SFM runs as **two strictly isolated layers** on the Ubuntu host:

1. **Host-Level Management Plane (Native `systemd`, Outside Docker)**
   - Runs directly on Ubuntu via `lci-sfm-agent.service` (unprivileged `lci-mgmt` user) and `lci-sfm-privd.socket` / `lci-sfm-privd.service` (socket-activated root privileged helper).
   - Serves the standalone Management Console & API on HTTPS port `9443` (`/usr/lib/lci-sfm-agent`, `/etc/lci-sfm-agent`, `/var/lib/lci-sfm-agent`).
   - Remains operational even if Docker, Nginx, the Backend, or Mosquitto are stopped or broken.

2. **Application Plane (Docker Compose Stack)**
   - **`lci_frontend` (`nginx:1.27-alpine`)**: Serves the compiled Vite 6 Vanilla ES-Module SPA (`dist/`), proxies `/api/*` and `/ws/live` to `lci_backend`, and terminates HTTPS (`443/tcp`) when TLS is enabled (`docker-compose.tls.yml`).
   - **`lci_backend` (`lci-sfm-backend`, Node.js 24)**: Express REST API, WebSocket live streams, MQTT ingestion/command coordinator, alarm evaluation, and embedded SQLite (`node:sqlite`, WAL mode) persistence.
   - **`lci_mqtt_broker` (`eclipse-mosquitto:2.0`)**: Authenticated local MQTT broker (`1883/tcp`) for facility End Nodes.
   - **Note:** Node-RED is **not** part of the architecture.

---

## 2. Independent Management Agent Responsibilities

The Management Agent (`/opt/lci-sfm/management/`, deployed to `/usr/lib/lci-sfm-agent/`) provides controlled host administration without arbitrary shell execution:

- **Controlled Operations Only:** Every privileged action passes over `/run/lci-sfm-agent/privd.sock` (`0660 root:lci-mgmt`) through an explicit allowlist of typed handlers (`privd.mjs`). No raw shell execution API exists.
- **Standalone UI & API:** Zero external CDN dependencies, zero npm dependencies, native `node:https` + `node:sqlite`, dark-industrial 8-section console (`/overview`, `/install`, `/network`, `/services`, `/settings`, `/security`, `/backups`, `/logs`).
- **Dedicated Persistence & Audit:** Stores admin accounts, sessions, network/access config history, and a SHA-256 hash-chained tamper-evident audit log in `/var/lib/lci-sfm-agent/mgmt.db` (`0600 lci-mgmt:lci-mgmt`).
- **Safe Network Transitions:** Applies `LOCAL_ONLY`, `LAN_ONLY`, or `BOTH` mode transactionally with a 60-second confirmation window and automatic rollback if unconfirmed, plus CLI emergency recovery (`lci-sfm-agent-ctl emergency-local`).
- **Full Technical Reference:** See [MANAGEMENT_AGENT.md](file:///opt/lci-sfm/docs/MANAGEMENT_AGENT.md).

---

## 3. Application Plane Responsibilities

| Component | Runtime / Storage | Core Responsibilities |
|---|---|---|
| **Dashboard (Frontend)** | `lci_frontend` (`nginx:1.27-alpine`, Vite 6 build of `frontend/`) | 16-route SPA (`/`, `/login`, `/app/*`) with custom offline SVG device illustrations, category visual identities, live WebSocket synchronization, room/device/access/alarm/analytics/admin workflows. |
| **Backend API & Engine** | `lci_backend` (Node.js 24, `backend/src/`) | `scrypt` auth + `HttpOnly`/`SameSite=Strict` sessions + CSRF tokens, Zod validation, SSRF-hardened camera snapshot proxy, device manifest/quarantine governance, command lifecycle, alarm rules, CSV exports, `/api/health/live` & `/api/health/ready`. |
| **SQLite Database** | Docker volume `lci-sfm_sqlite_data` (`/app/data/lci_sfm.db`) | 30 tables + 5 triggers (WAL mode) storing `system_users` (operators), `people` & `physical_credentials` (RFID/PIN), `rooms`, `devices`, `endpoints`, `telemetry`, `commands`, `alarms`, `audit_log`. |
| **MQTT Broker** | `lci_mqtt_broker` (`lci-sfm_mosquitto_data`, `mosquitto/passwd`, `mosquitto/acl`) | Per-device authenticated MQTT pub/sub with ACL isolation. Credentials provisioned via `scripts/provision-mqtt-device.sh`. |

---

## 4. End Node Communication & Integration Boundaries

End Nodes communicate **exclusively** through the authenticated Mosquitto broker (never directly to SQLite or the Management Agent):

- **Modern Protocol (`MQTT_V1` — Preferred for New Nodes):**
  - Topic root: `lci/v1/d/<device_id>/...`
  - Device → Backend: `announce`, `status`, `telemetry`, `event`, `ack`, `enroll/event`.
  - Backend → Device: `cmd`, `enroll/cmd`.
- **Legacy Protocol (`LEGACY_V1` — Backward Compatibility):**
  - Subscribed: `lecf/node1/access_event`, `lecf/vision/mfa_result`, `lecf/env/telemetry`, `lecf/+/ack`, `lecf/+/status`, `lecf/+/error`, `lecf/+/enroll/event`, `lecf/system/errors`.
  - Published: `lecf/node1/cmd`, `lecf/env/cmd`, `lecf/node3/cmd`, `lecf/<id>/enroll/cmd`.
- **Strict Integration Rules:**
  1. **Command Truthfulness:** Commands must **never** be marked `CONFIRMED` / `state_confirmed` on publish or `ACK` alone; physical state telemetry from the End Node must confirm the target state before `expires_at`.
  2. **Discovery & Quarantine:** Unknown or drifted End Node manifests enter pending/quarantine review rather than silently mutating production device records.
  3. **Credential Separation:** Every End Node uses its own Mosquitto username/password and ACL rule; shared admin broker credentials are not distributed to field hardware.

---

## 5. Online & Offline Installation and Update Procedures

### Online Installation & Updates
- **Fresh Full Install (Application + Optional Management Agent):**
  ```bash
  sudo ./install.sh --with-agent
  ```
- **Standalone Management Agent Install / Re-sync:**
  ```bash
  sudo ./management/scripts/install-agent.sh
  ```
- **Application Update (Preserves TLS, Access Override, and Syncs Management Agent):**
  ```bash
  sudo ./update.sh
  ```
  `update.sh` automatically preserves `docker-compose.tls.yml` and `/etc/lci-sfm-agent/compose.access.override.yml` when active, and refreshes `/usr/lib/lci-sfm-agent` if the Management Agent is installed.

### Offline / Air-Gapped Installation & Updates
- **Build Offline Bundle (on an Internet-connected build host):**
  ```bash
  ./scripts/build-offline-bundle.sh
  ```
  Packages Docker images, application source, and Management Agent runtime files.
- **Install on Air-Gapped Host:**
  ```bash
  sudo ./install-offline.sh --with-agent
  ```
- **Update on Air-Gapped Host:**
  ```bash
  sudo ./update-offline.sh
  ```

---

## 6. Backup & Recovery Procedures

### Routine Backups
- **Via Management Console (`/backups`):** Supports creating and downloading `full`, `sqlite`, and `config` archives stored under `/var/lib/lci-sfm-agent/backups/`.
- **SQLite Hot Backup Integrity:** Every backup runs SQLite's online backup mechanism and verifies `PRAGMA integrity_check = ok` before marking the backup valid.
- **Pre-Change Snapshots:** Config changes in `/etc/lci-sfm-agent/agent.json` are archived under `/etc/lci-sfm-agent/config-history/` (`0600`).

### Emergency & Disaster Recovery
- **Management Console Locked Out / Bad LAN Config:**
  - Unconfirmed network changes automatically roll back after **60 seconds**.
  - For manual host-side recovery to loopback-only access:
    ```bash
    sudo lci-sfm-agent-ctl emergency-local
    ```
- **Verify Management Audit Chain:**
  ```bash
  sudo lci-sfm-agent-ctl verify-audit
  ```
- **Restore Application SQLite Database:** Stop `lci_backend`, restore a verified `.db` snapshot into the `lci-sfm_sqlite_data` volume (checking ownership and `PRAGMA integrity_check = ok`), and start `lci_backend`.

---

## 7. Security Boundaries & Access Modes

- **Access Modes:**
  - `LOCAL_ONLY` (Default on install): Management Agent listens only on `127.0.0.1:9443`.
  - `BOTH` (Recommended for managed LAN operations): Listens on `127.0.0.1:9443` and `<LAN_IP>:9443`.
  - `LAN_ONLY`: Listens on `<LAN_IP>:9443` with automatic Safe Recovery Mode fallback to `127.0.0.1:9443` if the LAN NIC disappears.
- **Network Defense-in-Depth:**
  - **UFW Host Firewall:** Default `deny incoming`, `allow outgoing`; SSH (`22/tcp`) preserved; Dashboard (`80/tcp`, `443/tcp`) and Management Agent (`9443/tcp`) restricted to the authorized LAN CIDR (`192.168.204.0/24`).
  - **Application CIDR Guard:** `cidrGuard.js` enforces the configured LAN CIDR allowlist at the Management Agent HTTP layer.
  - **No Public Internet Exposure:** Ports `9443`, `1883`, `80`, and `443` are scoped to loopback/LAN only.
- **Credentials & Secrets:**
  - Bootstrap credentials file `/etc/lci-sfm-agent/INITIAL-MGMT-CREDENTIALS.txt` is deleted after mandatory password rotation.
  - Secrets (`.env`, `DEPLOYMENT-CREDENTIALS.txt`, `mosquitto/passwd`, `mosquitto/device-credentials.txt`, `mosquitto/provisioned-credentials/`, `nginx/certs/`, `/etc/lci-sfm-agent/tls/*.key`) are excluded from Git and Docker build contexts.

---

## 8. Known Limitations & Pending Verification Items

1. **Management Agent `BOTH` Mode Activation Pending Live Confirmation:** UFW (`9443/tcp` from `192.168.204.0/24`) and TLS SAN (`IP:192.168.204.139`) are ready, but live `/etc/lci-sfm-agent/agent.json` is still `LOCAL_ONLY` (`127.0.0.1:9443`). Activate via `https://127.0.0.1:9443/network` → **Apply Transactional Network Change** → verify from Windows at `https://192.168.204.139:9443/` → click **Confirm**.
2. **Host Reboot Persistence Check Pending:** A full Ubuntu power-cycle/reboot test has not been executed yet; verify after the next planned maintenance window that `lci-sfm-agent.service`, `lci-sfm-privd.socket`, UFW, and all three Docker containers recover cleanly.
3. **DHCP Lease on `ens33`:** `192.168.204.139/24` is currently DHCP-assigned (`dynamic`). Assign a static DHCP reservation on the router/hypervisor or configure a static Netplan address during a maintenance window so LAN bindings and TLS SANs remain stable.
4. **Remaining Non-Blocking Technical Debt:** See [TECHNICAL_DEBT_AND_ISSUES.md](file:///opt/lci-sfm/project-knowledge/TECHNICAL_DEBT_AND_ISSUES.md) for lower-priority items (e.g., `ReleaseOperationsService.tick()` optimization at 100+ devices).

---

## 9. Future Development Policy

This baseline is **stable and production-ready**. Future engineering work must follow these governance rules to prevent regressions and unnecessary churn:

### Allowed Changes
- Adding new features requested for facility operations, analytics, or reporting.
- Fixing verified bugs with reproducible evidence and regression tests.
- Improving End Node firmware/protocol integrations, device profiles, and hardware commissioning workflows.
- Improving reliability, observability, security hardening, backup/restore UX, and usability without breaking stable interfaces.

### Changes Requiring Strong Justification
- Modifying core authentication, session/CSRF handling, or SQLite schema migrations.
- Changing Management Agent `privd` privilege boundaries, systemd unit hardening, or firewall/network orchestration.
- Adding new runtime dependencies or external packages.
- Altering MQTT topic contracts (`MQTT_V1` / `LEGACY_V1`) or Docker Compose service topology.

### Prohibited Development Practices
- Redesigning or rebuilding working components without an explicit architectural mandate.
- Introducing arbitrary shell execution APIs, unrestricted root helpers, or bypassing the Management Agent `privd` allowlist.
- Committing secrets, TLS private keys, `.env` files, SQLite databases, backups, or runtime state to Git.
- Marking End Node actuation commands as `CONFIRMED` without physical state telemetry confirmation.
- Skipping verification (`npm run lint`, `npm test`, `management/test/*.test.js`, `bash -n`) or claiming success without observed command output.
