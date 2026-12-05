# LCI-SFM — Security Architecture & Threat Model

**Status:** Core Controls Verified; Granular RBAC, Signed Releases & Expanded Security Suite Planned (Phases 2, 5, 9)

---

## 1. Trust Boundaries

1. **Untrusted Network / Browser Boundary:** All requests to `:9443` (Management) and `:443` (Dashboard) pass TLS 1.2+, UFW CIDR rules (`192.168.204.0/24`), application CIDR guard, session authentication, and timing-safe CSRF token verification.
2. **Unprivileged-to-Privileged Host Boundary:** `lci-sfm-agent.service` (`lci-mgmt`) cannot execute root commands directly. It sends strictly typed JSON payloads over `/run/lci-sfm-agent/privd.sock` (`0660 root:lci-mgmt`) to `lci-sfm-privd`, which validates arguments and invokes `execFile(..., { shell: false })`.
3. **Management-to-Application Boundary:** Application containers (`lci_frontend`, `lci_backend`, `lci_mqtt_broker`) have zero access to `/etc/lci-sfm-agent`, `/var/lib/lci-sfm-agent`, or `privd.sock`.
4. **End Node Boundary:** Each End Node authenticates to Mosquitto with unique credentials and topic-scoped ACLs (`lci/v1/d/<device_id>/#`).

---

## 2. Threat Model Summary

| Threat | Mitigation | Status |
|---|---|---|
| Unauthorized Management Access | Default `LOCAL_ONLY`, UFW CIDR allowlist, `scrypt` auth, `HttpOnly`/`SameSite=Strict` cookies, forced bootstrap password rotation | `VERIFIED` |
| Command Injection via GUI | Zero shell execution API; `privd` strict action allowlist + `execFile` argument arrays + Zod/validator checks | `VERIFIED` |
| Secret Leakage (Logs/API/Git) | `redactor.js` strips tokens/passwords/keys; `.gitignore` & `.dockerignore` exclude `.env`, certs, creds, DBs | `VERIFIED` |
| Audit Log Tampering | SHA-256 hash-chained `mgmt_audit_log` verified by `lci-sfm-agent-ctl verify-audit` | `VERIFIED` |
| Lockout from Bad Network Change | 60-second transactional rollback + `lci-sfm-agent-ctl emergency-local` + SSH (`22/tcp`) preservation | `VERIFIED` |
| Privilege Escalation Within Console | Granular RBAC (`SuperAdmin`, `Operator`, `Auditor`) with per-route permission enforcement | `PLANNED` (Phase 2/9) |
| Malicious / Corrupted Update | Mandatory SHA-256 + Ed25519 signature verification before staging/execution | `PLANNED` (Phase 5) |
| Rogue End Node Impersonation | Pending approval gate, per-node MQTT credentials, revocation workflow | `PARTIAL` → `EXPAND` (Phase 6) |

---

## 3. Target Role-Based Access Control (RBAC)

| Role | Read Status/Logs/Audit | Restart Services / Manage Nodes | Deploy / Update / Backup | Security / Network / Users / Restore |
|---|---|---|---|---|
| `auditor` | Yes | No | No | No |
| `operator` | Yes | Yes | Trigger backups & view plans | No |
| `admin` / `super_admin` | Yes | Yes | Yes (full approval & execute) | Yes |

---

## 4. Mandatory Audited Actions

All of the following are recorded in `mgmt_audit_log` (redacted, never containing secrets): login/logout, failed auth, password/session policy changes, network/firewall/configuration changes, deployment & update approvals/executions/rollbacks, node registration/credential revocation, firmware actions, backup/restore, and every `privd` privileged operation.
