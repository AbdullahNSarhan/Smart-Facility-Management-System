# LCI-SFM — Deployment Specification

**Status:** Bootstrap, 14-Stage Persistent Wizard, Deployment Profiles & Persistent Job Orchestrator Implemented & Verified (M2); Clean Disposable VM Bootstrap Test Pending

---

## 1. Target Installation Model

**Minimal terminal bootstrap → Management GUI → Complete system deployment.**

### Bootstrap Responsibilities (`management/scripts/install-agent.sh` / `install.sh --with-agent`)
1. Validate Ubuntu LTS (`22.04`/`24.04`/`26.04`), architecture (`x86_64`/`arm64`), RAM, and free disk space (`>= 2 GiB`).
2. Install required OS packages (`nodejs >= 22`, `sqlite3`, `openssl`, `ufw`) idempotently.
3. Create restricted `lci-mgmt` system account/group (no interactive shell).
4. Deploy Management Agent to `/usr/lib/lci-sfm-agent/` and install `lci-sfm-agent.service` + `lci-sfm-privd.socket`/`service`.
5. Generate local CA & server TLS cert under `/etc/lci-sfm-agent/tls/` if absent (never overwriting existing valid certs).
6. Initialize `/var/lib/lci-sfm-agent/mgmt.db` and create bootstrap admin credentials (`0600`) only on fresh install.
7. Start `lci-sfm-agent.service` on `127.0.0.1:9443` and verify `/api/mgmt/v1/health` returns `200 OK`.

---

## 2. 14-Stage GUI Installation Wizard (Target Phase 3)

1. Welcome & prerequisites check (OS, Docker, disk, RAM, ports).
2. Server identification (hostname, site name, timezone).
3. Network configuration (NIC selection, DHCP/static inspection).
4. Management access configuration (`LOCAL_ONLY`, `BOTH`, `LAN_ONLY`, CIDR allowlist).
5. Security & TLS (local CA SAN generation or custom cert verification).
6. Administrator verification (forced password rotation check).
7. Deployment profile selection.
8. Component selection (override optional modules).
9. Dependency & port conflict validation.
10. Installation plan review (explicit summary + approval gate).
11. Pre-deployment backup & staging.
12. Deployment execution (persistent Job Orchestrator).
13. Post-deployment health validation (`/api/health/ready`, MQTT, SQLite `PRAGMA`).
14. Final report & handover links.

---

## 3. Deployment Profiles

| Profile ID | Name | Included Components | Use Case |
|---|---|---|---|
| `minimal-mgmt` | Minimal Management Installation | `lci-sfm-agent`, `lci-sfm-privd` | Host prep / staging before app deploy |
| `standard-sfm` | Standard LCI-SFM Deployment | `lci-sfm-agent`, `lci_frontend`, `lci_backend`, `lci_mqtt_broker`, `sqlite_db` | Core server-room monitoring & control |
| `full-facility` | Full Smart Facility Deployment | Standard + HTTPS TLS termination + LAN firewall policy + End Node provisioning | Production ICT/server room |
| `custom` | Custom Deployment | Administrator-selected compatible subset validated by dependency solver | Specialized site topologies |

---

## 4. Persistent Job Lifecycle

```mermaid
stateDiagram-v2
  [*] --> PENDING
  PENDING --> VALIDATING
  VALIDATING --> PLANNING
  PLANNING --> APPROVAL_REQUIRED
  APPROVAL_REQUIRED --> BACKUP
  BACKUP --> STAGING
  STAGING --> APPLYING
  APPLYING --> VERIFYING
  VERIFYING --> COMPLETED
  VALIDATING --> FAILED
  STAGING --> FAILED
  APPLYING --> FAILED
  VERIFYING --> FAILED
  FAILED --> ROLLBACK_PENDING
  ROLLBACK_PENDING --> ROLLING_BACK
  ROLLING_BACK --> ROLLED_BACK
```

Jobs and per-step logs are persisted in `mgmt_jobs` and `mgmt_job_steps` (`mgmt.db`). Browser refresh or disconnect never cancels an active job; on Management Agent restart, any `APPLYING`/`STAGING` job is marked `INTERRUPTED` for safe operator recovery or rollback.
