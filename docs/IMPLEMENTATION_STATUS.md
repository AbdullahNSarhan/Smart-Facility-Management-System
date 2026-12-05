# LCI-SFM — Master Implementation Status Tracker

**Last Updated:** `2026-12-05`  
**Active Milestone:** `M4` (Phase 5 — Component Registry & Selective Update System — not yet started)

| Phase | Name | Status | Dependencies | Test Status | Evidence / Notes | Next Actions |
|---|---|---|---|---|---|---|
| **Phase 0** | Environment Discovery & System Audit | `COMPLETED` | None | `PASS` (live host + `PRAGMA ok` backups) | [PHASE_0_BASELINE_AUDIT.md](file:///opt/lci-sfm/docs/roadmap/PHASE_0_BASELINE_AUDIT.md); pre-program backups verified | Maintained |
| **Phase 1** | Complete System Architecture & Design Docs | `COMPLETED` | Phase 0 | `PASS` (verified against live codebase) | 12 architecture/spec docs + 7 tracking/ops docs under `docs/` | Maintained |
| **Phase 2** | Management GUI Foundation (M1) | `COMPLETED` | Phase 1 | `PASS` (`7/7` unit + `13/13` Playwright) | Local commit `1c079d4`; migration `002` | Maintained |
| **Phase 3** | Persistent Job Orchestrator & 14-Stage Wizard (M2) | `COMPLETED` | Phase 2 | `PASS` (`11/11` unit/recovery + `13/13` Playwright) | Local commit `451da99`; migration `003` | Maintained |
| **Phase 4** | Controlled Server Configuration & Access Management (M3) | `COMPLETED` | Phase 2, 3 | `PASS` (`12/12` unit/safety/TLS/MQTT/RBAC + `13/13` Playwright) | Deployed migration `004`, `opsServerConfig.js`, `serverConfigService.js`, `serverConfigController.js`, `serverConfigPage.js` | Await explicit authorization before starting M4 |
| **Phase 5** | Component Registry & Selective Update System | `NOT_STARTED` | Phase 3 | Not run | Target: signed manifests, SHA-256 + Ed25519, Update Planner, 9-stage pipeline, self-updater | Start as Milestone M4 |
| **Phase 6** | End Node Registry & Lifecycle Management | `NOT_STARTED` | Phase 2, 3 | Not run | Target: Node Registry, lifecycle state machine, Device Adapter interface | Start as Milestone M5 |
| **Phase 7** | Firmware & Device Update Management | `BLOCKED` (awaiting hardware specs for real OTA) | Phase 5, 6 | Not run | Architecture & capability tiers documented; hardware-independent contract ready | Unblock once target End Node hardware/bootloader specs are confirmed |
| **Phase 8** | Backup, Recovery & Operational Resilience | `NOT_STARTED` | Phase 3 | Partial (manual backup & `PRAGMA` verified) | Target: scheduled backups, retention, restore preview & sandbox restore test | Start as Milestone M7 |
| **Phase 9** | Security Hardening & Audit | `NOT_STARTED` | Phase 2–8 | Partial (auth, CSRF, `privd`, hash-chain verified) | Target: granular RBAC enforcement + dedicated `security.test.js` suite | Start as Milestone M8 |
| **Phase 10** | Future Multi-Server & Multi-Site Readiness | `NOT_STARTED` | Phase 2–9 | Schema scoping columns added in M1 (`002`) | `organization_id`, `site_id`, `server_id` baked into new control-plane tables | Verify full extension contract in Milestone M9 |
