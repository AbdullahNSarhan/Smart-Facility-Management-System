# LCI-SFM — Emergency Recovery & Maintenance Procedures

## 1. Management Console Lockout / Bad Network Change
- **Automatic Recovery:** Unconfirmed LAN/firewall changes automatically roll back after **60 seconds**.
- **Manual Host Recovery (Loopback Only):**
  ```bash
  sudo /usr/local/sbin/lci-sfm-agent-ctl emergency-local
  ```
  Restores `LOCAL_ONLY` (`127.0.0.1:9443`) and restarts `lci-sfm-agent.service`.

## 2. Management Agent Service Failure
```bash
sudo systemctl status lci-sfm-agent.service lci-sfm-privd.socket
sudo journalctl -u lci-sfm-agent.service -u lci-sfm-privd.service -n 100 --no-pager
sudo systemctl restart lci-sfm-privd.socket lci-sfm-agent.service
```

## 3. Application Stack Recovery (Docker Compose)
If the Management Console is reachable, use **Component Management** (`/components`) to inspect and restart `lci_frontend`, `lci_backend`, or `lci_mqtt_broker`. From CLI:
```bash
cd /opt/lci-sfm
sudo docker compose -f docker-compose.yml -f docker-compose.tls.yml -f /etc/lci-sfm-agent/compose.access.override.yml up -d
```

## 4. Database Recovery (SQLite)
1. Verify backup integrity before restoring:
   ```bash
   sqlite3 /opt/lci-sfm/backups/<backup>.db "PRAGMA integrity_check;"
   ```
2. **Management DB:** Stop `lci-sfm-agent.service`, copy verified backup to `/var/lib/lci-sfm-agent/mgmt.db` (`chown lci-mgmt:lci-mgmt`, `chmod 0600`), start `lci-sfm-agent.service`.
3. **Application DB:** Stop `lci_backend`, restore verified backup into the `lci-sfm_sqlite_data` volume (`/app/data/lci_sfm.db`), start `lci_backend`, verify `https://127.0.0.1/api/health/ready`.

## 5. Audit Chain Verification
```bash
sudo /usr/local/sbin/lci-sfm-agent-ctl verify-audit
```

## 6. Server Reboot Recovery Checklist
After a host power cycle, verify:
1. `systemctl is-active lci-sfm-agent.service lci-sfm-privd.socket`
2. `sudo ufw status verbose`
3. `sudo docker ps` (`lci_frontend`, `lci_backend` healthy, `lci_mqtt_broker`)
4. `curl -kfsS https://127.0.0.1:9443/api/mgmt/v1/health` and `curl -kfsS https://127.0.0.1/api/health/ready`
