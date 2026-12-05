# LCI-SFM — Changelog

## Unreleased (Master Engineering Program — Phase 0, Phase 1, Phase 2 M1)
- **Phase 0:** Completed live Ubuntu host, Docker Compose, Management Agent, database, security, and test audit (`docs/roadmap/PHASE_0_BASELINE_AUDIT.md`); created verified pre-program hot backups.
- **Phase 1:** Established full `docs/` architecture, deployment, configuration, release/update, end-node, security, database, GUI/UX, API, roadmap, operations, testing, recovery, ADR, risk, and status tracker documentation.
- **Phase 2 (M1 — Completed):** Added `002_control_plane_foundation.sql` (RBAC `role`, `mgmt_deployment_profiles`, `mgmt_jobs`, `mgmt_job_steps`, `mgmt_releases`, `mgmt_nodes`), RBAC route enforcement in `router.js`, 7 real-data control-plane APIs in `controlPlaneController.js`, and expanded the Management Console to all 13 sections (`7/7` unit tests + `13/13` Playwright E2E routes passing).

## `c5dfe57` (2026-12-04) — Visual Identity, Offline Assets & Interactive GUI Upgrade
- Completed LCI-SFM frontend visual identity upgrade, offline SVG device illustrations, P0/Batch 1/Batch 2A/2B fixes, WebSocket sync hotfix, and `71/71` passing test suite.
