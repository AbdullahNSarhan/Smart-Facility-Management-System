# LCI-SFM — API and Integration Contracts

**Status:** Core Management API & Main App API Verified; Control-Plane Expansion Routes Defined for Phases 2–7

---

## 1. Management Agent REST API (`/api/mgmt/v1/*`, HTTPS `:9443`)

- **Authentication:** `HttpOnly`, `SameSite=Strict`, `Secure` session cookie (`lci_mgmt_session`).
- **CSRF Protection:** All `POST`, `PUT`, `PATCH`, `DELETE` routes (except `/auth/login`) require `X-CSRF-Token` matching the session's CSRF secret.
- **Error Envelope:** `{ "error": "<human_readable_message>", "code": "<ERROR_CODE>" }` with standard HTTP status (`400`, `401`, `403`, `404`, `409`, `422`, `500`).

### Existing Verified Endpoints
- `GET /api/mgmt/v1/health` (unauthenticated health probe)
- `POST /api/mgmt/v1/auth/login`, `POST /api/mgmt/v1/auth/logout`, `GET /api/mgmt/v1/auth/me`, `POST /api/mgmt/v1/auth/rotate-password`
- `GET /api/mgmt/v1/overview`
- `GET /api/mgmt/v1/network`, `POST /api/mgmt/v1/network/apply`, `POST /api/mgmt/v1/network/confirm`, `POST /api/mgmt/v1/network/cancel`
- `GET /api/mgmt/v1/services`, `POST /api/mgmt/v1/services/:name/:action`
- `GET /api/mgmt/v1/settings`, `PUT /api/mgmt/v1/settings`
- `GET /api/mgmt/v1/security/audit`, `GET /api/mgmt/v1/security/policy`, `PUT /api/mgmt/v1/security/policy`, `POST /api/mgmt/v1/security/verify-audit`
- `GET /api/mgmt/v1/backups`, `POST /api/mgmt/v1/backups`, `GET /api/mgmt/v1/backups/:id/download`
- `GET /api/mgmt/v1/logs`
- `GET /api/mgmt/v1/wizard/status`, `POST /api/mgmt/v1/wizard/apply`

### Control-Plane & Orchestrator Endpoints (`VERIFIED` in M1 & M2)
- `GET /api/mgmt/v1/server/config` — Hostname, OS, NICs, gateway, DNS, timezone, TLS metadata, UFW status.
- `GET /api/mgmt/v1/profiles`, `GET /api/mgmt/v1/deployment/profiles` — Deployment profiles (`minimal-mgmt`, `standard-sfm`, `full-facility`, `custom`).
- `GET /api/mgmt/v1/components` — Live component registry (installed version, container/systemd state, health, rollback capability).
- `GET /api/mgmt/v1/jobs`, `POST /api/mgmt/v1/jobs`, `GET /api/mgmt/v1/jobs/:id`, `GET /api/mgmt/v1/jobs/:id/steps` — Persistent Job Orchestrator submission (with `idempotency_key`), live state, and step history.
- `POST /api/mgmt/v1/jobs/:id/approve`, `POST /api/mgmt/v1/jobs/:id/reject`, `POST /api/mgmt/v1/jobs/:id/cancel`, `POST /api/mgmt/v1/jobs/:id/retry` — RBAC-guarded approval, rejection, safe-checkpoint cancellation, and bounded retry controls.
- `POST /api/mgmt/v1/deployment/validate`, `GET /api/mgmt/v1/deployment/plan`, `POST /api/mgmt/v1/deployment/plan` — Real-state host validation (`VALID` / `VALID_WITH_WARNINGS` / `BLOCKED`) and persisted dependency-aware plans.
- `GET /api/mgmt/v1/deployment/wizard`, `PUT /api/mgmt/v1/deployment/wizard` — Refresh-safe 14-stage Installation Wizard state persistence.
- `GET /api/mgmt/v1/nodes`, `GET /api/mgmt/v1/adapters` — End Node registry & declared adapter capability inventory.
- `GET /api/mgmt/v1/releases` — Cached verified releases and update readiness status.
- `GET /api/mgmt/v1/maintenance/health`, `POST /api/mgmt/v1/maintenance/verify-audit` — Live host resource metrics (CPU/RAM/disk), SQLite integrity status, audit chain verification, Docker health.
- **M3 Server Configuration & Access APIs (`VERIFIED`):**
  - `GET /api/mgmt/v1/server/inventory` — Live hostname, NICs, Netplan files, DNS, MQTT status + TCP probe, HTTPS certificate inventory (no private keys), access mode, UFW & exposure warnings.
  - `POST /api/mgmt/v1/server/hostname/validate`, `POST /api/mgmt/v1/server/hostname/propose`
  - `POST /api/mgmt/v1/server/network/validate`, `POST /api/mgmt/v1/server/network/propose`
  - `POST /api/mgmt/v1/server/mqtt/test`, `POST /api/mgmt/v1/server/mqtt/validate`, `POST /api/mgmt/v1/server/mqtt/propose`
  - `POST /api/mgmt/v1/server/tls/validate`, `POST /api/mgmt/v1/server/tls/propose`
  - `GET /api/mgmt/v1/server/proposals`, `POST /api/mgmt/v1/server/proposals/:id/approve`, `POST /api/mgmt/v1/server/proposals/:id/reject`
  - `GET /api/mgmt/v1/server/history`, `POST /api/mgmt/v1/server/history/:id/rollback`

---

## 2. Privileged Helper IPC (`/run/lci-sfm-agent/privd.sock`)

Line-delimited JSON request `{ "id": "<uuid>", "action": "<allowlisted_action>", "params": {...} }` → response `{ "id": "<uuid>", "ok": true|false, "result"|"error": ... }`.  
Allowed action families: `config.*`, `docker.*`, `firewall.*`, `tls.*`, `backup.*`, `logs.*`.

---

## 3. Application Plane APIs & MQTT Contracts

- **Main App HTTP/WS (`/api/*`, `/api/v1/*`, `/ws/live`):** Documented in [API_AND_INTEGRATION_MAP.md](file:///opt/lci-sfm/project-knowledge/API_AND_INTEGRATION_MAP.md).
- **MQTT Protocols:** `MQTT_V1` (`lci/v1/d/<device_id>/{announce,status,telemetry,event,ack,cmd,enroll/*}`) and `LEGACY_V1` (`lecf/...`).
