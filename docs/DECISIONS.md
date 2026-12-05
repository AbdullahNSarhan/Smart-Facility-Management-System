# LCI-SFM — Architectural Decision Record (ADR Log)

| ID | Date | Decision | Rationale |
|---|---|---|---|
| **ADR-001** | `2026-12-04` | Independent native `systemd` Management Agent (`lci-mgmt` + `privd` Unix socket) outside Docker | Ensures recovery & diagnostics remain available even if Docker, Nginx, Backend, or Mosquitto fail. |
| **ADR-002** | `2026-12-04` | Zero external npm dependencies in Management Agent (Node.js `v22+` built-in `node:https`, `node:sqlite`, `node:crypto`, `node:test`) | Eliminates supply-chain risk and simplifies offline/air-gapped installation. |
| **ADR-003** | `2026-12-05` | Modular Monolith for all 19 Management Agent logical modules | Preserves simplicity, transactional SQLite state, and testability without microservice overhead. |
| **ADR-004** | `2026-12-05` | Expand Management GUI from 8 to 13 sections while keeping `/services` and `/settings` as route aliases | Delivers full control-plane navigation without breaking existing bookmarks or scripts. |
| **ADR-005** | `2026-12-05` | Embed `organization_id`, `site_id`, `server_id` defaults in `002_control_plane_foundation.sql` | Enables Phase 10 multi-site readiness with zero runtime complexity or cloud dependency today. |
| **ADR-006** | `2026-12-05` | Conservative startup crash recovery in `JobOrchestrator`: auto-resume safe/idempotent stages (`PENDING`, `VALIDATING`, `PLANNING`, `VERIFYING`), halt ambiguous side-effect stages (`BACKUP`, `STAGING`, `APPLYING`, `ROLLING_BACK`) in `RECOVERY_PENDING` | Prevents blind re-execution of partial deployments after an unexpected host/service restart. |
| **ADR-007** | `2026-12-05` | Stage Netplan YAML safely (`applied_live: false`) and keep custom TLS private keys strictly in ephemeral in-memory staging until approval/rejection (never in SQLite, API responses, or audit logs) | Eliminates remote host network lockout risk and prevents plaintext private-key persistence in databases or logs. |
