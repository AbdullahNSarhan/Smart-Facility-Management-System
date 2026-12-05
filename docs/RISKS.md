# LCI-SFM — Active Risks & Mitigation Register

| ID | Severity | Risk | Mitigation / Status |
|---|---|---|---|
| **RISK-01** | Medium | `ens33` IP (`192.168.204.139/24`) is DHCP-assigned (`dynamic`) | Configure static DHCP reservation or static Netplan IP during a maintenance window; never alter Netplan without 60s rollback. |
| **RISK-02** | Medium | Host power-cycle reboot persistence not yet live-tested | Schedule maintenance-window reboot and execute `docs/RECOVERY.md` Section 6 checklist. |
| **RISK-03** | Low | Management Agent `BOTH` LAN mode not yet confirmed on host (`LOCAL_ONLY` active) | Operator activates via `https://127.0.0.1:9443/network` with 60s confirmation and tests from Windows. |
| **RISK-04** | Low | Physical End Node hardware models & OTA bootloader capabilities are currently unknown | Phase 6 uses hardware-independent Device Adapter interface; Phase 7 OTA execution remains gated on verified hardware specs. |
| **RISK-05** | Low | `TD-06` SQLite polling overhead in `ReleaseOperationsService.tick()` at 100+ devices | Tracked for targeted batch-query optimization when scaling beyond small server rooms. |
