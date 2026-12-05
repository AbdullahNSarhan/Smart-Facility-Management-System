# LCI-SFM — System Architecture

**Status:** Baseline Verified + Target Evolution Defined  
**Applies To:** LCI-SFM `v2.0.0-rc.1` and Roadmap Phases 1–10

---

## 1. Architectural Overview

LCI-SFM is a **local-first, cloud-independent Smart Facility Management platform** built around two strictly separated planes on an Ubuntu server:

```mermaid
flowchart TB
  subgraph Host["Ubuntu Host (Local Autonomous Site)"]
    subgraph MgmtPlane["Management Plane (Native systemd — Outside Docker)"]
      Agent["lci-sfm-agent.service (lci-mgmt, HTTPS :9443)"]
      Privd["lci-sfm-privd.socket / service (root allowlist IPC)"]
      MgmtDB[("mgmt.db (SQLite WAL)")]
      Artifacts["Local Release Cache & Backups (/var/lib/lci-sfm-agent)"]
      Agent <--> Privd
      Agent <--> MgmtDB
      Privd <--> Artifacts
    end

    subgraph AppPlane["Application Plane (Docker Compose Stack)"]
      Nginx["lci_frontend (nginx:1.27-alpine, :80/:443)"]
      Backend["lci_backend (Node.js 24 Express/WS, :3000)"]
      AppDB[("lci_sfm.db (SQLite WAL, Docker volume)")]
      MQTT["lci_mqtt_broker (Mosquitto 2.0, :1883)"]
      Nginx <--> Backend
      Backend <--> AppDB
      Backend <--> MQTT
    end

    Privd -. "Docker Compose / Health / Backup / UFW / TLS" .-> AppPlane
  end

  Admin["Administrator Browser (Local / Authorized LAN)"] -->|HTTPS :9443| Agent
  Operator["Facility Operator Browser (Local / LAN)"] -->|HTTPS :443| Nginx
  Nodes["Facility End Nodes (ESP32 / Linux / Sensors / Access)"] <-->|Authenticated MQTT :1883| MQTT
```

---

## 2. Plane Separation & Independence

| Property | Management Plane (`lci-sfm-agent`) | Application Plane (Docker Stack) |
|---|---|---|
| **Runtime** | Native Ubuntu `systemd` + Node.js 22+ | Docker Compose (`nginx`, `node:24`, `mosquitto:2.0`) |
| **Failure Independence** | Must remain reachable when Docker/Backend/MQTT fail | Can be stopped, backed up, updated, or rebuilt by Management Plane |
| **Database** | `/var/lib/lci-sfm-agent/mgmt.db` | Docker volume `lci-sfm_sqlite_data` (`/app/data/lci_sfm.db`) |
| **Privileged Boundary** | `lci-mgmt` → Unix socket → `privd` allowlist | Non-root container processes; zero host root access |
| **External Dependencies** | Zero npm dependencies; zero CDN calls | Offline bundled Vite assets; zero cloud dependencies |

---

## 3. Local Autonomy & Network Model

- **Zero Cloud Dependency:** All UI assets, databases, authentication, MQTT telemetry, backups, and cached release artifacts reside locally. GitHub is an optional upstream release distribution source only.
- **Network Zones:**
  - **Loopback (`127.0.0.1`):** Default management access (`LOCAL_ONLY`), internal MQTT default, and emergency recovery fallback.
  - **Authorized Management/Operator LAN (`192.168.204.0/24`):** Explicitly enabled via transactional network change with UFW + CIDR allowlist enforcement.
  - **Docker Internal Bridge (`br-*`):** Private container-to-container traffic (`lci_frontend` → `lci_backend:3000` → `lci_mqtt_broker:1883`).
  - **Public Internet:** Not exposed.

---

## 4. Current Architecture vs. Target Architecture

| Capability | Current (`VERIFIED`) | Target (Phases 2–10) |
|---|---|---|
| Management GUI | 8-section dark-industrial SPA | 13-section operational control center with RBAC, job telemetry, deployment profiles, update planner, node lifecycle |
| Deployment Engine | Synchronous 5-step install wizard | Persistent multi-stage Job Orchestrator with backup, staging, verification, and rollback |
| Configuration | Access mode, ports, `.env` editor | Full Server Configuration Manager (hostname, NIC, DHCP/static Netplan, DNS/gateway, MQTT, TLS) |
| Updates & Releases | CLI `update.sh` / `update-offline.sh` | Signed Release Manifests, Component Registry, Dependency-Aware Update Planner, Local Artifact Cache, Agent Self-Updater |
| End Nodes | Main app MQTT ingestion + pending list | Hardware-independent Node Registry + Device Adapter interface + capability-aware firmware lifecycle |
| Multi-Site | Single local server | Local-autonomous sites with `organization_id`, `site_id`, `server_id` extension points |

---

## 5. Future Multi-Server & Multi-Site Readiness (Phase 10 Extension Points)

All new Management Plane entities include nullable/defaulted scoping columns (`organization_id`, `site_id`, `server_id`) so a future central fleet coordinator can aggregate inventory, health, and signed release distribution without ever making local facility operations dependent on upstream connectivity.
