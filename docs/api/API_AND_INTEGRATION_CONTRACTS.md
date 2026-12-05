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

### New Control-Plane Endpoints (Phase 2 Milestone M1 → Phase 6)
- `GET /api/mgmt/v1/server/config` — Hostname, OS, NICs, gateway, DNS, timezone, `.env` metadata, TLS cert metadata.
- `GET /api/mgmt/v1/profiles` — Deployment profiles (`minimal-mgmt`, `standard-sfm`, `full-facility`, `custom`).
- `GET /api/mgmt/v1/components` — Live component registry (installed version, container/systemd state, health, rollback capability).
- `GET /api/mgmt/v1/jobs`, `GET /api/mgmt/v1/jobs/:id` — Persistent job list and step-level execution history.
- `GET /api/mgmt/v1/nodes`, `GET /api/mgmt/v1/adapters` — End Node registry & declared adapter capability inventory.
- `GET /api/mgmt/v1/releases` — Cached verified releases and update readiness status.
- `GET /api/mgmt/v1/maintenance/health` — Live host resource metrics (CPU/RAM/disk), SQLite integrity status, audit chain status, TLS expiry countdown, UFW status.

---

## 2. Privileged Helper IPC (`/run/lci-sfm-agent/privd.sock`)

Line-delimited JSON request `{ "id": "<uuid>", "action": "<allowlisted_action>", "params": {...} }` → response `{ "id": "<uuid>", "ok": true|false, "result"|"error": ... }`.  
Allowed action families: `config.*`, `docker.*`, `firewall.*`, `tls.*`, `backup.*`, `logs.*`.

---

## 3. Application Plane APIs & MQTT Contracts

- **Main App HTTP/WS (`/api/*`, `/api/v1/*`, `/ws/live`):** Documented in [API_AND_INTEGRATION_MAP.md](file:///opt/lci-sfm/project-knowledge/API_AND_INTEGRATION_MAP.md).
- **MQTT Protocols:** `MQTT_V1` (`lci/v1/d/<device_id>/{announce,status,telemetry,event,ack,cmd,enroll/*}`) and `LEGACY_V1` (`lecf/...`).
