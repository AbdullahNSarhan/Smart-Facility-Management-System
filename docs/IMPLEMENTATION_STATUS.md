# LCI-SFM — Master Implementation Status Tracker

**Last Updated:** `2026-12-05`  
**Active Milestone:** `M2` (Phase 3 — GUI-First Bootstrap & Persistent Deployment Engine)

| Phase | Name | Status | Dependencies | Test Status | Evidence / Notes | Next Actions |
|---|---|---|---|---|---|---|
| **Phase 0** | Environment Discovery & System Audit | `COMPLETED` | None | `PASS` (live host + `PRAGMA ok` backups) | [PHASE_0_BASELINE_AUDIT.md](file:///opt/lci-sfm/docs/roadmap/PHASE_0_BASELINE_AUDIT.md); backups `lci_sfm_pre_roadmap_20261205T005234Z.db` & `mgmt_pre_roadmap_20261205T005234Z.db` | Maintain backups before each schema/deploy change |
| **Phase 1** | Complete System Architecture & Design Docs | `COMPLETED` | Phase 0 | `PASS` (verified against live codebase) | 12 architecture/spec docs + 7 tracking/ops docs under `docs/` | Keep updated as each milestone lands |
| **Phase 2** | Management GUI Foundation (13 Sections + Control-Plane APIs/DB) | `COMPLETED` | Phase 1 | `PASS` (`7/7` unit/RBAC + `13/13` Playwright routes desktop/mobile, `0` external reqs) | Deployed `002_control_plane_foundation.sql`, `controlPlaneController.js`, RBAC `roles` router guard, and 13-section Management GUI (`controlPlanePages.js`) | Proceed to Milestone M2 (Phase 3) |
| **Phase 3** | GUI-First Bootstrap & Persistent Deployment Engine | `NOT_STARTED` | Phase 2 | Not run | Target: 14-stage wizard + resumable `JobOrchestrator` + deployment profiles | Start as Milestone M2 after M1 passes |
| **Phase 4** | Server Configuration & Access Management | `NOT_STARTED` | Phase 2, 3 | Partial (`network` transactional rollback already verified) | Target: hostname, Netplan DHCP/static, gateway/DNS, MQTT config, custom TLS | Start as Milestone M3 |
| **Phase 5** | Component Registry & Selective Update System | `NOT_STARTED` | Phase 3 | Not run | Target: signed manifests, SHA-256 + Ed25519, Update Planner, 9-stage pipeline, self-updater | Start as Milestone M4 |
| **Phase 6** | End Node Registry & Lifecycle Management | `NOT_STARTED` | Phase 2, 3 | Not run | Target: Node Registry, lifecycle state machine, Device Adapter interface | Start as Milestone M5 |
| **Phase 7** | Firmware & Device Update Management | `BLOCKED` (awaiting hardware specs for real OTA) | Phase 5, 6 | Not run | Architecture & capability tiers documented; hardware-independent contract ready | Unblock once target End Node hardware/bootloader specs are confirmed |
| **Phase 8** | Backup, Recovery & Operational Resilience | `NOT_STARTED` | Phase 3 | Partial (manual backup & `PRAGMA` verified) | Target: scheduled backups, retention, restore preview & sandbox restore test | Start as Milestone M7 |
| **Phase 9** | Security Hardening & Audit | `NOT_STARTED` | Phase 2–8 | Partial (auth, CSRF, `privd`, hash-chain verified) | Target: granular RBAC enforcement + dedicated `security.test.js` suite | Start as Milestone M8 |
| **Phase 10** | Future Multi-Server & Multi-Site Readiness | `NOT_STARTED` | Phase 2–9 | Schema scoping columns added in M1 (`002`) | `organization_id`, `site_id`, `server_id` baked into new control-plane tables | Verify full extension contract in Milestone M9 |
