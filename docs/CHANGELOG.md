# LCI-SFM — Changelog

## Unreleased (Milestone M3 — Phase 4 Controlled Server Configuration & Access Management)
- **Phase 4 (M3 — Completed):** Added migration `004_server_config_and_tls.sql` (`mgmt_config_proposals`, `mgmt_config_history`), allowlisted `privd` handlers in `opsServerConfig.js` (`server.inspect`, `server.hostnameApply`, `server.netplanStage`, `server.mqttTest`, `server.tlsImport`, `server.tlsRestore`), `serverConfigService.js` (Inspect → Validate → Preview → Backup → Approve → Stage/Apply → Verify → Rollback with zero private-key persistence), `serverConfigController.js` (14 RBAC-guarded APIs), and 6-tab `serverConfigPage.js` GUI. Verified with `12/12` backend/safety/TLS/MQTT/RBAC tests and `13/13` Playwright E2E routes.

## `451da99` (2026-12-05) — Persistent Job Orchestrator, Deployment Planner & 14-Stage Wizard (Phase 3 M2)
- **Phase 3 (M2 — Completed):** Added migration `003_job_orchestrator_and_wizard.sql`, `jobRepository.js` (explicit state machine, idempotency keys, resource locks, wizard & plan persistence), `deploymentPlanner.js` (real host inspection, topological dependency resolution, `VALID`/`VALID_WITH_WARNINGS`/`BLOCKED` gating), `jobOrchestrator.js` (concurrency limits, approval/rejection gates, safe cancellation, retry limits, automatic rollback, startup crash recovery), `jobAndDeploymentController.js` (14 Management API endpoints with RBAC & audit logging), `wizard14.js` (refresh-safe 14-stage Installation Wizard), and interactive Deployment Center job controls. Verified with `11/11` unit/recovery/planner tests and `13/13` Playwright E2E routes.

## `1c079d4` (2026-12-05) — Control-Plane Foundation & 13-Section Management Console (Phase 0, Phase 1, Phase 2 M1)
- **Phase 0:** Completed live Ubuntu host, Docker Compose, Management Agent, database, security, and test audit (`docs/roadmap/PHASE_0_BASELINE_AUDIT.md`); created verified pre-program hot backups.
- **Phase 1:** Established full `docs/` architecture, deployment, configuration, release/update, end-node, security, database, GUI/UX, API, roadmap, operations, testing, recovery, ADR, risk, and status tracker documentation.
- **Phase 2 (M1 — Completed):** Added `002_control_plane_foundation.sql` (RBAC `role`, `mgmt_deployment_profiles`, `mgmt_jobs`, `mgmt_job_steps`, `mgmt_releases`, `mgmt_nodes`), RBAC route enforcement in `router.js`, 7 real-data control-plane APIs in `controlPlaneController.js`, and expanded the Management Console to all 13 sections (`7/7` unit tests + `13/13` Playwright E2E routes passing).

## `c5dfe57` (2026-12-04) — Visual Identity, Offline Assets & Interactive GUI Upgrade
- Completed LCI-SFM frontend visual identity upgrade, offline SVG device illustrations, P0/Batch 1/Batch 2A/2B fixes, WebSocket sync hotfix, and `71/71` passing test suite.
