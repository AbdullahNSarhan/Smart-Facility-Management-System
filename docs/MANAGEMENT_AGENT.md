# LCI-SFM — Independent Host Management Agent Documentation

## 1. Overview & Architectural Independence

The **LCI-SFM Host Management Agent** is a standalone, zero-npm-dependency Node.js (`>= 22.5`) administration service managed directly by Ubuntu `systemd` outside Docker Compose.

- **Fault Isolation:** Continues operating even when `lci_frontend`, `lci_backend`, `lci_mqtt_broker`, or `docker.service` are stopped or degraded.
- **Zero External Runtime Dependencies:** Uses built-in Node.js modules (`node:https`, `node:sqlite`, `node:crypto`, `node:net`) and 100% local vanilla ES-module UI assets (`default-src 'self'`).
- **Out-of-Tree State:** Stores configuration in `/etc/lci-sfm-agent/`, database & backups in `/var/lib/lci-sfm-agent/`, and logs in `/var/log/lci-sfm-agent/`, keeping `/opt/lci-sfm` Git-clean for `update.sh`.

---

## 2. Privilege Boundary (`lci-sfm-agent` + `lci-sfm-privd`)

1. **`lci-sfm-agent.service` (Unprivileged HTTPS Web & API Server):**
   - Runs as dedicated system user `lci-mgmt` (`NoNewPrivileges=yes`, `ProtectSystem=strict`, `ProtectHome=yes`, `PrivateTmp=yes`).
   - Not a member of `sudo` or `docker`. Cannot read `/opt/lci-sfm/.env` directly or invoke arbitrary host binaries.
2. **`lci-sfm-privd.socket` + `lci-sfm-privd.service` (Restricted Root Helper):**
   - Listens only on `/run/lci-sfm-agent/privd.sock` (`0660 root:lci-mgmt`).
   - Accepts strictly allowlisted JSON-RPC actions (`docker.lifecycle`, `config.applyAppEnv`, `firewall.apply`, `tls.ensureMgmt`, `backup.create`, `backup.verify`, `backup.restore`, `app.update`, `app.install`).
   - Executes fixed system binaries exclusively via `execFile()` (`shell: false`), coordinates mutations with `/var/lock/lci-sfm-deploy.lock`, and logs every invocation to `/var/log/lci-sfm-agent/priv-ops.log` (`0600`).

---

## 3. Network Access Modes & Transactional Anti-Lockout

- **`LOCAL_ONLY` (Initial Default):** Binds `127.0.0.1:9443` only.
- **`LAN_ONLY`:** Binds `<selected_private_lan_ip>:9443` only.
- **`BOTH`:** Binds both `127.0.0.1:9443` and `<selected_private_lan_ip>:9443`.
- **Never Wildcard or Public Internet:** `0.0.0.0` and public Internet IPv4 addresses are rejected at both configuration validation and socket-level `cidrGuard` checks.
- **Host Network Safety:** Host Netplan, NetworkManager, and DHCP settings are strictly read-only and never modified automatically.
- **2-Phase Commit & 60s Automatic Rollback:** Every network change snapshots the prior configuration, updates SAN certificates and scoped UFW/`DOCKER-USER` rules, self-probes `/api/mgmt/v1/health`, and arms a **60-second confirmation timer**. If unconfirmed, the previous listeners, config, and firewall rules are restored automatically.
- **Emergency Local Recovery:**
  - Run `sudo lci-sfm-agent-ctl emergency-local` on the server console at any time to restore `LOCAL_ONLY` (`https://127.0.0.1:9443/`).
  - If a configured DHCP LAN IP is unavailable on reboot (`EADDRNOTAVAIL`), the agent automatically enters **Safe Recovery Mode** on `127.0.0.1:9443` while retrying the LAN bind in the background.

---

## 4. Installation, Operations & Rollback

```bash
# Install or update the native Management Agent (zero disruption to running Docker stack)
sudo /opt/lci-sfm/management/scripts/install-agent.sh

# Inspect agent configuration and database state
sudo lci-sfm-agent-ctl status

# Verify SHA-256 hash-chained administrative audit ledger
sudo lci-sfm-agent-ctl verify-audit

# Reset forgotten Management Console password (writes temporary secret to /etc/lci-sfm-agent/INITIAL-MGMT-CREDENTIALS.txt)
sudo lci-sfm-agent-ctl reset-password mgmt_admin

# Uninstall Management Agent cleanly while preserving backups and running application containers
sudo /opt/lci-sfm/management/scripts/install-agent.sh --uninstall
```
