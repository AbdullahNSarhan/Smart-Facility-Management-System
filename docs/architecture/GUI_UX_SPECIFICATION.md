# LCI-SFM — Management GUI/UX Specification

**Status:** 8 Sections Live; Expanding to 13 Full Control-Plane Sections in Phase 2 (Milestone M1)  
**Design Language:** Offline Zero-Dependency Dark-Industrial Control Center (`management/ui/`)

---

## 1. Navigation & 13 Required Sections

| # | Route | Section Title | Status | Min Role | Primary API Endpoints |
|---|---|---|---|---|---|
| 1 | `/overview` | **Overview** | `LIVE` → `ENHANCE` | `auditor` | `GET /api/mgmt/v1/overview`, `GET /api/mgmt/v1/jobs` |
| 2 | `/install` | **Installation Wizard** | `LIVE` → `EXPAND` (Phase 3) | `admin` | `GET/POST /api/mgmt/v1/wizard/*`, `GET /api/mgmt/v1/profiles` |
| 3 | `/server-config` | **Server Configuration** | `NEW` (Phase 2/4) | `operator` (read), `admin` (write) | `GET /api/mgmt/v1/server/config`, `GET/PUT /api/mgmt/v1/settings` |
| 4 | `/network` | **Network & Access** | `LIVE` | `operator` (read), `admin` (write) | `GET /api/mgmt/v1/network`, `POST /api/mgmt/v1/network/apply`, `/confirm` |
| 5 | `/security` | **Credentials & Security** | `LIVE` → `ENHANCE` | `auditor` (read), `admin` (write) | `GET /api/mgmt/v1/security/*`, `POST /api/mgmt/v1/auth/rotate-password` |
| 6 | `/deployments` | **Deployment Center** | `NEW` (Phase 2/3) | `operator` (read), `admin` (execute) | `GET /api/mgmt/v1/jobs`, `POST /api/mgmt/v1/deployments/plan` |
| 7 | `/profiles` | **Deployment Profiles** | `NEW` (Phase 2/3) | `auditor` (read), `admin` (edit) | `GET /api/mgmt/v1/profiles` |
| 8 | `/components` | **Component Management** | `NEW` (Phase 2/5) | `operator` (read/restart), `admin` (manage) | `GET /api/mgmt/v1/components`, `POST /api/mgmt/v1/services/:name/:action` |
| 9 | `/nodes` | **End Node Management** | `NEW` (Phase 2/6) | `operator` (read), `admin` (provision) | `GET /api/mgmt/v1/nodes`, `GET /api/mgmt/v1/adapters` |
| 10 | `/updates` | **Update Center** | `NEW` (Phase 2/5) | `operator` (read), `admin` (plan/apply) | `GET /api/mgmt/v1/releases`, `POST /api/mgmt/v1/updates/plan` |
| 11 | `/backups` | **Backup & Recovery** | `LIVE` → `ENHANCE` (Phase 8) | `operator` (create), `admin` (restore) | `GET/POST /api/mgmt/v1/backups`, `GET /api/mgmt/v1/backups/:id/download` |
| 12 | `/logs` | **Logs & Audit** | `LIVE` → `ENHANCE` | `auditor` | `GET /api/mgmt/v1/logs`, `GET /api/mgmt/v1/security/audit` |
| 13 | `/maintenance` | **Maintenance & Health** | `NEW` (Phase 2) | `auditor` (read), `operator` (checks) | `GET /api/mgmt/v1/maintenance/health`, `POST /api/mgmt/v1/maintenance/verify-audit` |

*(Legacy routes `/services` and `/settings` remain supported as aliases/redirects to `/components` and `/server-config` for backward compatibility.)*

---

## 2. Mandatory UI/UX Invariants

1. **Zero Fabricated Status:** Every badge, metric, component version, and health indicator is populated exclusively from live backend responses; if a probe fails, render an explicit `ERROR` / `UNREACHABLE` state with actionable diagnostics.
2. **Explicit Confirmation Dialogs:** Destructive or access-affecting mutations (network apply, service restart, backup restore, password rotation, update execution) require an inline or modal confirmation dialog before dispatch.
3. **RBAC-Aware Controls:** Buttons/forms requiring elevated roles are disabled or hidden for lower-privilege sessions (and strictly enforced server-side with `403 Forbidden`).
4. **Loading, Empty, & Error States:** Every page renders an accessible loading skeleton/spinner, clear empty-state guidance, and readable error banners without leaking stack traces or secrets.
5. **Accessibility & Responsiveness:** Keyboard-navigable sidebar, `aria-current="page"` on active nav items, `<main>` landmark, semantic `<label for>` bindings, and collapsible sidebar below `960px` viewport width.
