# LCI-SFM Independent Host Management Agent (`management/`)

Native Ubuntu `systemd` administration plane for installing, configuring, operating, backing up, and recovering an on-premises LCI-SFM deployment independently of Docker and the main Facility Dashboard.

## Quick Reference

- **Install / Update Agent:** `sudo /opt/lci-sfm/management/scripts/install-agent.sh`
- **Uninstall / Rollback Agent:** `sudo /opt/lci-sfm/management/scripts/install-agent.sh --uninstall`
- **Default Console URL:** `https://127.0.0.1:9443/` (`LOCAL_ONLY`)
- **Initial Bootstrap Secret:** `/etc/lci-sfm-agent/INITIAL-MGMT-CREDENTIALS.txt` (`0600 root:root`, rotation enforced on first login)
- **Emergency Loopback Recovery:** `sudo lci-sfm-agent-ctl emergency-local`
- **Verify Tamper-Evident Audit Chain:** `sudo lci-sfm-agent-ctl verify-audit`

See [MANAGEMENT_AGENT.md](file:///opt/lci-sfm/docs/MANAGEMENT_AGENT.md) for the complete architecture, security boundary, transactional network model, and recovery documentation.
