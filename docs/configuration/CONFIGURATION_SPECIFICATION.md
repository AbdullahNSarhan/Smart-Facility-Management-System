# LCI-SFM — Configuration Specification

**Status:** Implemented & Verified (Milestone M3): Hostname, Netplan Validation/Staging, MQTT Probe/Config/Rollback, TLS Certificate Inventory/Validation/Import/Rollback, Access Exposure & Configuration Version History.

---

## 1. Managed Configuration Domains

| Domain | Storage / Source | Current Status | Safety Mechanism |
|---|---|---|---|
| **Hostname & Site Identity** | `/etc/hostname`, `hostnamectl`, `agent.json` | `PLANNED` (Phase 4) | Validation regex (RFC 1123), TLS SAN awareness |
| **Network Interfaces & Addressing** | `ip`, Netplan (`/etc/netplan/*.yaml`) | `READ-ONLY` now → `CONTROLLED` (Phase 4) | Dry-run validation, conflict check, `netplan try` / 60s rollback, SSH preservation |
| **Gateway & DNS** | Netplan / `systemd-resolved` | `READ-ONLY` now → `CONTROLLED` (Phase 4) | Reachability probe + rollback |
| **Management Access Mode** | `/etc/lci-sfm-agent/agent.json`, UFW | `IMPLEMENTED` | 60s transactional rollback + `lci-sfm-agent-ctl emergency-local` |
| **Dashboard & Backend Ports** | `/etc/lci-sfm-agent/compose.access.override.yml`, `.env` | `IMPLEMENTED` | Port-range & collision validation |
| **MQTT Settings** | `mosquitto/mosquitto.conf`, `mosquitto/acl`, `.env` | `PARTIAL` → `EXPAND` (Phase 4) | Authenticated-only policy, UID `1883` permission check |
| **TLS Certificates** | `/etc/lci-sfm-agent/tls/`, `nginx/certs/` | `IMPLEMENTED` (local CA) → `EXPAND` (custom cert upload) | Key/cert modulus verification before swap, never overwrite private keys silently |
| **Secrets & Credentials** | `.env` (`0600`), `mgmt.db` (`scrypt`) | `IMPLEMENTED` | Masked in API/UI/logs; redacted in audit trail |

---

## 2. Mandatory Network Change Safety Protocol

Every host or access network change MUST follow all 7 gates:
1. Validate schema, IP/CIDR syntax, port availability, and interface existence.
2. Check for IP/port conflicts and verify SSH (`22/tcp`) rule remains preserved.
3. Snapshot previous config to `/etc/lci-sfm-agent/config-history/` (`0600`).
4. Arm a 60-second automatic rollback timer before applying the new binding/firewall state.
5. Apply change through `privd` allowlisted handler.
6. Self-probe health endpoint over the new binding (`agent: false`, `Connection: close`).
7. Require explicit operator confirmation before disarming rollback; otherwise restore snapshot automatically.

---

## 3. Configuration Backup & Restore

- Every config mutation creates an immutable timestamped JSON snapshot in `/etc/lci-sfm-agent/config-history/`.
- Full backups include `agent.json`, `compose.access.override.yml`, and `.env` (encrypted or restricted `0600`, never exposed in unauthenticated or ordinary diagnostic downloads).
