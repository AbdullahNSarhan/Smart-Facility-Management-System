<div align="center">

# LCI-SFM
### Local-Centric Intelligent Smart Facility Management

*One Agent. One Management Console. Local-First Facility Operations.*

[![Release](https://img.shields.io/badge/Release-2.0.0--rc.1-2563eb?style=flat-square)](https://github.com/AbdullahNSarhan/Smart-Facility-Management-System)
[![Node.js](https://img.shields.io/badge/Node.js-22.5%2B-339933?style=flat-square&logo=node.js&logoColor=white)](https://nodejs.org/)
[![Docker Compose](https://img.shields.io/badge/Docker-Compose%20v2-2496ed?style=flat-square&logo=docker&logoColor=white)](https://docs.docker.com/compose/)
[![Architecture](https://img.shields.io/badge/Architecture-Local--First-0f766e?style=flat-square)](docs/architecture/SYSTEM_ARCHITECTURE.md)
[![Control Plane](https://img.shields.io/badge/Control%20Plane-Native%20systemd%20Agent-475569?style=flat-square)](docs/MANAGEMENT_AGENT.md)

**A self-hosted, cloud-independent Smart Facility Management platform for monitoring, access control, actuation, and host lifecycle administration on your own Ubuntu server.**

[Quick Start](#quick-start) · [Unified Deployment](#one-agent-one-management-console-complete-platform-deployment) · [Management Agent](#management-agent-control-plane) · [Architecture](#system-architecture) · [Documentation](#documentation)

</div>

---

## Why LCI-SFM?

Critical server rooms, ICT spaces, and private facilities cannot depend on external cloud connectivity to monitor environmental telemetry, enforce physical access control, or recover host services.

**LCI-SFM** runs entirely on your local infrastructure with **two strictly separated planes**:

- **Independent Host Management Plane (`lci-sfm-agent`)** — A native Ubuntu `systemd` control plane and HTTPS Management Console (`:9443`) that stays reachable for diagnostics, backups, and recovery even if Docker, Nginx, the Backend, or MQTT fail.
- **Facility Application Plane (Docker Compose)** — A local-first operational dashboard (`Nginx` + Vite SPA), `Node.js` API & WebSocket engine, embedded `SQLite (WAL)` database, and authenticated `Eclipse Mosquitto` MQTT broker.

---

## Core Platform Highlights

- 🏠 **Local-First & Offline-Ready** — Operates without cloud services, external CDNs, or permanent internet connectivity.
- 🖥️ **GUI-First Host Administration** — Configure hostname, network/Netplan, MQTT, TLS certificates, firewall access, jobs, and backups from the Management Console.
- 🔒 **Security by Design** — Default `LOCAL_ONLY` loopback binding, unprivileged `lci-mgmt` service user, socket-activated allowlisted privileged helper (`lci-sfm-privd`), RBAC, CSRF protection, and a SHA-256 hash-chained audit log.
- 🔁 **Transactional Safety & Recovery** — 60-second automatic rollback on network changes, approval-gated configuration proposals, persistent crash-recoverable jobs, and hot SQLite backups with `PRAGMA integrity_check`.
- 📡 **Facility Operations & Device Integration** — Multi-room dashboard, live WebSocket telemetry, RFID/PIN access control, alarm rules, camera snapshot proxy, and authenticated `MQTT_V1` / `LEGACY_V1` device protocols.

---

## One Agent. One Management Console. Complete Platform Deployment.

The **LCI-SFM Management Agent** is the official control plane for installing, configuring, verifying, and maintaining the platform. Terminal access is used for initial bootstrap installation and emergency recovery; day-to-day administration moves into the Management Console GUI.

```mermaid
flowchart LR
    S1["1. Bootstrap Agent\n(CLI script)"] --> S2["2. Sign In Safely\n(HTTPS :9443\nLOCAL_ONLY)"]
    S2 --> S3["3. Configure Server\n(Hostname, Netplan,\nMQTT, TLS, Access)"]
    S3 --> S4["4. Validate & Plan\n(Host Resources,\nPorts, Dependencies)"]
    S4 --> S5["5. Approve & Deploy\n(Persistent Job\nOrchestrator)"]
    S5 --> S6["6. Verify & Operate\n(Health, Audit,\nBackups, Recovery)"]
```

### How the Unified Workflow Works

1. **Bootstrap the Management Agent** — Run the verified Ubuntu installer script (`install.sh --with-agent` for the full stack + agent, or `management/scripts/install-agent.sh` for the agent alone). It checks prerequisites, creates the restricted `lci-mgmt` user, generates a local CA HTTPS certificate, initializes the management database, and starts `lci-sfm-agent.service`.
2. **Access the Management Console** — Open `https://127.0.0.1:9443/` on the host. The agent defaults strictly to `LOCAL_ONLY` (loopback). Sign in using the locally generated bootstrap credentials file (`/etc/lci-sfm-agent/INITIAL-MGMT-CREDENTIALS.txt`, mode `0600`) and complete mandatory first-login password rotation. Broader LAN access (`BOTH` or `LAN_ONLY`) is opt-in and protected by a 60-second transactional rollback timer.
3. **Configure the Server** — Use **Server Configuration** (`/server-config`) to inspect and manage hostname, NIC/Netplan addressing, MQTT broker settings & connectivity tests, custom TLS certificate imports, and firewall exposure. Disruptive changes follow **Inspect → Validate → Preview → Backup → Approve → Stage/Apply → Verify → Commit or Rollback**.
4. **Assess & Plan Deployment** — Use the **14-Stage Installation Wizard** (`/wizard`) and **Deployment Profiles** (`/profiles`) to inspect real host CPU, memory, disk space, TCP ports, and Docker readiness. The planner resolves component dependencies and blocks unsafe or conflicted plans before execution.
5. **Deploy & Orchestrate Platform Components** — Submit deployment jobs through the persistent **Job Orchestrator** (`/deployments`) with explicit administrator approval.
   - *Current implementation status:* Full-stack orchestration (`app.install` reusing `install.sh --non-interactive` or `install-offline.sh`, `tls.ensureApp`, existing healthy stack preservation, post-deploy `APP_READY` verification, and failure rollback) is **implemented and verified in isolated automated tests (`16/16` + `13/13` Playwright)**. Live end-to-end validation on a **clean disposable Ubuntu VM** is still pending before advertising blank-host GUI-only deployment as field-proven (see [Testing Guide](docs/TESTING.md)).
6. **Verify & Manage** — Monitor live container readiness, MQTT connectivity, SQLite integrity, tamper-evident audit chains, and verified hot backups from **Overview**, **Component Management**, **Backup & Recovery**, and **Maintenance & Health**.

---

## Management Agent Control Plane

The Management Console (`https://127.0.0.1:9443/`) provides 13 operational sections backed by live host APIs:

| Section | Route | Purpose | Current Status |
|---|---|---|---|
| **Overview** | `/overview` | Live host, Docker, database, and access posture summary | ✅ Implemented |
| **Installation Wizard** | `/wizard` | 14-stage persistent setup, live validation, plan review & job approval | ✅ Implemented *(clean disposable VM E2E test pending)* |
| **Server Configuration** | `/server-config` | Hostname, Netplan validation/staging, MQTT test/config, TLS import, approvals & history | ✅ Implemented *(live Netplan swap intentionally staged for safety)* |
| **Network & Access** | `/network` | `LOCAL_ONLY` / `BOTH` / `LAN_ONLY` mode switching with 60s auto-rollback & UFW | ✅ Implemented |
| **Credentials & Security** | `/security` | Password rotation, session policy, RBAC visibility, SHA-256 audit verification | ✅ Implemented |
| **Deployment Center** | `/deployments` | Persistent Job Orchestrator queue, step history, approve/reject/cancel/retry | ✅ Implemented |
| **Deployment Profiles** | `/profiles` | Built-in blueprints (`minimal-mgmt`, `standard-sfm`, `full-facility`, `offline-airgap`, `custom`) | ✅ Implemented |
| **Component Management** | `/components` | Live native + Docker + SQLite inventory with confirmed restart actions | ✅ Implemented |
| **End Node Management** | `/nodes` | Hardware-independent node registry & Device Adapter capability catalog | 🟡 Partial *(catalog & registry live; provisioning/OTA in Phases 6–7)* |
| **Update Center** | `/updates` | Local release cache & verification posture | 🟡 Partial *(signed selective GUI updates planned in Phase 5; CLI updaters live)* |
| **Backup & Recovery** | `/backups` | Hot SQLite, config, and full backups with SHA-256 & `PRAGMA integrity_check` | ✅ Implemented *(scheduled retention & restore preview planned in Phase 8)* |
| **Logs & Audit** | `/logs` | Journald, privileged operation logs, container logs, and audit trail | ✅ Implemented |
| **Maintenance & Health** | `/maintenance` | Live CPU/RAM/disk, SQLite integrity, Docker readiness, live audit chain check | ✅ Implemented |

> **Device & OTA Capability Note:** LCI-SFM does **not** assume all End Nodes support Over-The-Air (OTA) firmware updates. Supported capabilities (`discovery`, `telemetry`, `configuration`, `reboot`, `ota_conditional`, `manual_only`, or `none`) are declared explicitly per Device Adapter and hardware model.

---

## System Architecture

```mermaid
flowchart TB
    Admin["Administrator Browser\n(Local / Authorized LAN)"] -->|HTTPS :9443| Console["Management Console UI\n(13-Section Offline SPA)"]
    Operator["Facility Operator Browser\n(Local / LAN)"] -->|HTTPS :443 / HTTP :80| Frontend["lci_frontend\n(Nginx + Vite SPA)"]

    subgraph Host["Ubuntu Server (Local Autonomous Host)"]
        subgraph ControlPlane["Independent Management Plane (Native systemd)"]
            Console --> Agent["lci-sfm-agent.service\n(Node.js, lci-mgmt user)"]
            Agent <--> MgmtDB[("mgmt.db\nSQLite WAL + Audit Chain")]
            Agent <-->|Unix Socket Allowlist| Privd["lci-sfm-privd.socket\n(Restricted Root Helper)"]
            Agent --- Engine["Job Orchestrator, Deployment Planner\n& Server Configuration Service"]
        end

        subgraph AppPlane["Application Plane (Docker Compose)"]
            Frontend <--> Backend["lci_backend\n(Node.js Express + WS)"]
            Backend <--> AppDB[("lci_sfm.db\nSQLite WAL")]
            Backend <--> MQTT["lci_mqtt_broker\n(Mosquitto 2.0 :1883)"]
        end

        Privd -. "Audited Docker, UFW, TLS,\nBackup & Config Ops" .-> AppPlane
    end

    MQTT <-->|Authenticated MQTT_V1 / LEGACY_V1| Nodes["Managed End Nodes\n(ESP32, Linux, Sensors, Access)"]
```

---

## Updates & Recovery Philosophy

LCI-SFM follows a strict, fail-safe lifecycle for disruptive configuration changes and platform updates:

```text
Check → Plan → Approve → Backup & Stage → Apply → Verify → Commit or Rollback
```

- **Implemented Today:** Pre-change hot SQLite backups (`PRAGMA integrity_check = ok`), configuration history snapshots with rollback (Hostname, MQTT `.env`, TLS certificates), 60-second automatic network rollback, startup crash recovery in `JobOrchestrator` (auto-resuming safe stages while halting interrupted non-idempotent stages in `RECOVERY_PENDING`), CLI emergency loopback recovery (`sudo lci-sfm-agent-ctl emergency-local`), and verified online/offline update scripts (`update.sh`, `update-offline.sh`).
- **Planned (Phase 5 — M4):** Signed release manifests (`SHA-256` + `Ed25519`), GUI-driven selective component updates, dependency compatibility solver, and an independent Management Agent self-updater.

---

## Quick Start

### Prerequisites
- **Target Machine:** 64-bit Ubuntu Server / Desktop (`22.04` / `24.04` / `26.04 LTS`) with `sudo` access and Docker Engine + Docker Compose v2 (installed automatically by `install.sh`).
- **Default Ports:** Management Console `127.0.0.1:9443` (HTTPS, `LOCAL_ONLY`), Dashboard `80`/`443`, MQTT `127.0.0.1:1883`.

### 1. Standard Online Deployment (Full Platform + Management Agent)

```bash
git clone https://github.com/AbdullahNSarhan/Smart-Facility-Management-System.git /opt/lci-sfm
cd /opt/lci-sfm
sudo ./install.sh --with-agent
```

Or install **only the independent Management Agent** on an existing LCI-SFM host:

```bash
sudo /opt/lci-sfm/management/scripts/install-agent.sh
```

### 2. Access the Management Console & Complete Setup

1. On the Ubuntu host, open **`https://127.0.0.1:9443/`** (accept the local CA certificate or trust `/etc/lci-sfm-agent/tls/ca.crt`).
2. Retrieve the one-time bootstrap password from `/etc/lci-sfm-agent/INITIAL-MGMT-CREDENTIALS.txt` (root-only, `0600`), sign in, and rotate the password immediately (then remove the bootstrap file).
3. Use **Server Configuration**, **Network & Access**, **Installation Wizard**, and **Maintenance & Health** to configure, validate, and monitor the platform.
4. Open the Facility Dashboard at the URL shown by the installer (initial dashboard admin credentials are written to `/opt/lci-sfm/DEPLOYMENT-CREDENTIALS.txt`).

### 3. Offline / Air-Gapped Deployment

On an internet-connected build host:
```bash
npm run bundle:offline
```
Transfer the generated bundle to the air-gapped Ubuntu server, verify its checksum, and run:
```bash
sudo ./install-offline.sh --with-agent
```

### 4. Upgrading an Existing Installation

Online update (preserves TLS, access overrides, credentials, and syncs the Management Agent):
```bash
cd /opt/lci-sfm
sudo ./update.sh
```
Offline update:
```bash
sudo ./update-offline.sh
```

### 5. Local Development & Quality Verification

Requires Node.js `22.5+` (Node.js `24` recommended):
```bash
npm ci
npm run lint
npm test                 # Application backend & facility test suite
npm run test:mgmt        # Management Agent unit, DB, recovery, planner & M3 config tests
npm run test:mgmt:ui     # Playwright 13-route Management Console E2E smoke suite
```

---

## Security & Operational Guardrails

- **Loopback-First Exposure:** The Management Agent defaults to `LOCAL_ONLY` (`127.0.0.1:9443`) and is never exposed to the public internet by default.
- **No Arbitrary Shell Execution:** All privileged operations pass through `lci-sfm-privd` over `/run/lci-sfm-agent/privd.sock` (`0660 root:lci-mgmt`) using strict allowlists and `execFile(..., { shell: false })`.
- **Zero Secret Leakage:** Private keys, `.env` files, SQLite databases, backups, and credential files are excluded from Git, Docker builds, API responses, and redacted audit records.
- **Emergency Recovery CLI:** If a LAN configuration issue ever interrupts access, restore loopback-only management locally with:
  ```bash
  sudo /usr/local/sbin/lci-sfm-agent-ctl emergency-local
  sudo /usr/local/sbin/lci-sfm-agent-ctl verify-audit
  ```

---

## Documentation

| Category | Guide | Description |
|---|---|---|
| **Architecture** | [System Architecture](docs/architecture/SYSTEM_ARCHITECTURE.md) | Two-plane isolation, local autonomy, and multi-site extension points |
| **Control Plane** | [Management Agent Guide](docs/MANAGEMENT_AGENT.md) | Independent `systemd` agent, `privd` helper, and CLI recovery tool |
| **Control Plane** | [Management Agent Architecture](docs/management-agent/MANAGEMENT_AGENT_ARCHITECTURE.md) | Modular monolith design and 19 logical responsibilities |
| **Deployment** | [Deployment Specification](docs/deployment/DEPLOYMENT_SPECIFICATION.md) | Bootstrap flow, 14-stage wizard, deployment profiles, and job lifecycle |
| **Deployment** | [Deployment Guide](docs/DEPLOYMENT_GUIDE.md) | Online/offline installation, Docker Compose, TLS, and backups |
| **Configuration** | [Configuration Specification](docs/configuration/CONFIGURATION_SPECIFICATION.md) | Hostname, Netplan, MQTT, TLS, firewall, and rollback safety |
| **API & GUI** | [API & Integration Contracts](docs/api/API_AND_INTEGRATION_CONTRACTS.md) | Management REST APIs, `privd` IPC, and application endpoints |
| **API & GUI** | [GUI/UX Specification](docs/architecture/GUI_UX_SPECIFICATION.md) | 13 Management Console sections, RBAC rules, and UX invariants |
| **Security & Data** | [Security Architecture](docs/security/SECURITY_ARCHITECTURE.md) | Threat model, trust boundaries, RBAC, and audit hash chain |
| **Security & Data** | [Database & State Management](docs/database/DATABASE_AND_STATE_MANAGEMENT.md) | Dual SQLite isolation, migrations (`001`–`004`), and hot backups |
| **Devices & Updates** | [End Node Architecture](docs/end-nodes/END_NODE_ARCHITECTURE.md) | Node lifecycle, Device Adapters, and hardware-aware firmware tiers |
| **Devices & Updates** | [Release & Update Architecture](docs/updates/RELEASE_AND_UPDATE_ARCHITECTURE.md) | Signed manifests, dependency planning, and controlled update pipeline |
| **Operations** | [Operations](docs/OPERATIONS.md) · [Recovery](docs/RECOVERY.md) · [Testing](docs/TESTING.md) | Day-to-day operations, emergency recovery, and automated test commands |
| **Roadmap & Status** | [Implementation Status](docs/IMPLEMENTATION_STATUS.md) · [Roadmap](docs/roadmap/IMPLEMENTATION_ROADMAP.md) | Verified milestone status, ADRs, risks, and changelog |

---

<div align="center">

**LCI-SFM** (`v2.0.0-rc.1`) — Local-first Smart Facility Management on your own infrastructure.<br/>
*Software release candidate — validate hardware, firmware, and site network policies before production commissioning.*

</div>
