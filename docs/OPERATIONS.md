# LCI-SFM — Day-to-Day Operations Guide

## Primary Interface
- **Management Console (Host Administration):** `https://127.0.0.1:9443/` (or `https://192.168.204.139:9443/` once `BOTH` mode is confirmed).
- **Facility Dashboard (Operations):** `https://127.0.0.1/` and `https://192.168.204.139/`.

## Routine Operational Tasks
- **Health & Maintenance:** Review `/overview` and `/maintenance` in the Management Console (disk, RAM, SQLite integrity, TLS expiry, Docker health, audit chain).
- **Backups:** Trigger verified backups from `/backups` before any configuration or application upgrade.
- **Service Restarts:** Use `/components` (or `/services`) to restart individual containers cleanly with audit logging.
- **Updates:** Use `/updates` (or `sudo ./update.sh` / `sudo ./update-offline.sh` until Phase 5 GUI execution is complete).
- **Audit Review:** Periodically run **Verify Audit Chain** in `/security` or `/maintenance`.
