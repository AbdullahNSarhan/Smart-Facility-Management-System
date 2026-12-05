# LCI-SFM — Testing & Verification Guide

## 1. Main Application Suite (Docker Validator `lci-sfm-validator:node24`)
```bash
sudo docker run --rm -v /opt/lci-sfm:/workspace:ro --mount type=tmpfs,destination=/workspace/data,tmpfs-mode=1777 -w /workspace lci-sfm-validator:node24 sh -lc 'npm run lint && npm test'
```
- Expected: `57 / 57` modules linted, `71 / 71` backend/management/operations/multiroom tests passing.

## 2. Management Agent Unit & Resilience Tests (Host Native Node.js `v22+`)
```bash
node --test /opt/lci-sfm/management/test/*.test.js
```

## 3. Management Console Playwright End-to-End Smoke Suite
```bash
node /opt/lci-sfm/management/test/mgmt-ui-smoke.mjs
```
- Verifies login, CSRF, route rendering across all Management Console pages, zero external network requests, and zero console/page errors.

## 4. Shell Installer & Updater Syntax Validation
```bash
bash -n /opt/lci-sfm/install.sh /opt/lci-sfm/update.sh /opt/lci-sfm/install-offline.sh /opt/lci-sfm/update-offline.sh /opt/lci-sfm/scripts/build-offline-bundle.sh /opt/lci-sfm/management/scripts/install-agent.sh
```

## 5. Live Host Integrity Checks
```bash
sudo /usr/local/sbin/lci-sfm-agent-ctl verify-audit
curl -kfsS https://127.0.0.1:9443/api/mgmt/v1/health
curl -kfsS https://127.0.0.1/api/health/ready
```
