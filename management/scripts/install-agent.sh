#!/usr/bin/env bash
# ==============================================================================
# LCI-SFM Independent Host Management Agent Installer & Uninstaller
# Deploys lci-sfm-agent.service + lci-sfm-privd.socket natively on Ubuntu systemd
# Default access mode: LOCAL_ONLY (https://127.0.0.1:9443)
# Never restarts or disturbs running LCI-SFM Docker Compose containers.
#
# Usage:
#   sudo /opt/lci-sfm/management/scripts/install-agent.sh
#   sudo /opt/lci-sfm/management/scripts/install-agent.sh --uninstall
# ==============================================================================
set -Eeuo pipefail
umask 077

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
MGMT_SRC_DIR="$(cd -- "$SCRIPT_DIR/.." && pwd -P)"
PROJECT_DIR="$(cd -- "$MGMT_SRC_DIR/.." && pwd -P)"

INSTALL_LIB_DIR="/usr/lib/lci-sfm-agent"
ETC_DIR="/etc/lci-sfm-agent"
VAR_DIR="/var/lib/lci-sfm-agent"
LOG_DIR="/var/log/lci-sfm-agent"
CTL_BIN="/usr/local/sbin/lci-sfm-agent-ctl"
MGMT_USER="lci-mgmt"
MGMT_GROUP="lci-mgmt"
UNINSTALL=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --uninstall) UNINSTALL=1; shift ;;
    -h|--help) sed -n '2,12p' "$0"; exit 0 ;;
    *) printf 'ERROR: Unknown argument: %s\n' "$1" >&2; exit 1 ;;
  esac
done

die() { printf '[LCI-MGMT] ERROR: %s\n' "$*" >&2; exit 1; }
log() { printf '[LCI-MGMT] %s\n' "$*"; }

[[ $EUID -eq 0 ]] || die "Run this script with sudo."

# 0. Validate OS, CPU architecture, systemd, and minimum free disk space (>= 1 GiB)
if [[ "$UNINSTALL" -eq 0 ]]; then
  ARCH="$(uname -m)"
  case "$ARCH" in
    x86_64|aarch64|arm64) ;;
    *) die "Unsupported CPU architecture: ${ARCH} (supported: x86_64, aarch64)." ;;
  esac
  if [[ -r /etc/os-release ]]; then
    # shellcheck disable=SC1091
    . /etc/os-release
    if [[ "${ID:-}" != "ubuntu" && "${ID_LIKE:-}" != *ubuntu* && "${ID_LIKE:-}" != *debian* ]]; then
      die "Unsupported OS '${PRETTY_NAME:-unknown}'. Ubuntu LTS with systemd is required."
    fi
  fi
  command -v systemctl >/dev/null 2>&1 || die "systemd (systemctl) is required to run the Management Agent."
  AVAIL_KB="$(df -Pk /var/lib 2>/dev/null | awk 'NR==2 {print $4}' || echo 0)"
  if (( AVAIL_KB < 1048576 )); then
    die "Insufficient disk space under /var/lib (at least 1 GiB free is required)."
  fi
fi

if [[ "$UNINSTALL" -eq 1 ]]; then
  log "Stopping and disabling Management Agent systemd units..."
  systemctl stop lci-sfm-agent.service lci-sfm-privd.service lci-sfm-privd.socket 2>/dev/null || true
  systemctl disable lci-sfm-agent.service lci-sfm-privd.socket 2>/dev/null || true
  rm -f /etc/systemd/system/lci-sfm-agent.service \
        /etc/systemd/system/lci-sfm-privd.service \
        /etc/systemd/system/lci-sfm-privd.socket \
        "$CTL_BIN" \
        "$ETC_DIR/compose.access.override.yml"
  systemctl daemon-reload

  # Clean managed firewall rules if present
  if command -v iptables >/dev/null 2>&1; then
    iptables -D DOCKER-USER -j LCI-SFM-MGMT 2>/dev/null || true
    iptables -F LCI-SFM-MGMT 2>/dev/null || true
    iptables -X LCI-SFM-MGMT 2>/dev/null || true
  fi
  rm -rf "$INSTALL_LIB_DIR"
  log "Management Agent uninstalled cleanly. Preserved backups in $VAR_DIR/backups and left LCI-SFM Docker services untouched."
  exit 0
fi

# 1. Ensure host Node.js >= 22.5, sqlite3, curl, and openssl
if ! command -v node >/dev/null 2>&1; then
  if [[ "${LCI_SKIP_APT:-0}" != "1" ]]; then
    log "Installing Ubuntu host nodejs and sqlite3 packages..."
    export DEBIAN_FRONTEND=noninteractive
    apt-get update -qq
    apt-get install -y -qq nodejs sqlite3 openssl curl
  else
    die "Host /usr/bin/node is missing and LCI_SKIP_APT=1."
  fi
fi

NODE_MAJOR="$(/usr/bin/node -p "process.versions.node.split('.')[0]")"
(( NODE_MAJOR >= 22 )) || die "Node.js >= 22.5 is required on the host (detected $(/usr/bin/node --version))."

# 2. Ensure dedicated unprivileged user & group (never added to docker or sudo groups)
if ! getent group "$MGMT_GROUP" >/dev/null 2>&1; then
  groupadd --system "$MGMT_GROUP"
fi
if ! id -u "$MGMT_USER" >/dev/null 2>&1; then
  useradd --system --no-create-home --home-dir "$VAR_DIR" --shell /usr/sbin/nologin --gid "$MGMT_GROUP" "$MGMT_USER"
fi

# 3. Sync Management Agent runtime code to /usr/lib/lci-sfm-agent (preserving 0700 on /opt/lci-sfm)
log "Syncing Management Agent code to $INSTALL_LIB_DIR..."
rm -rf "${INSTALL_LIB_DIR}.new"
mkdir -p "${INSTALL_LIB_DIR}.new"
cp -a "$MGMT_SRC_DIR/package.json" "$MGMT_SRC_DIR/bin" "$MGMT_SRC_DIR/src" "$MGMT_SRC_DIR/ui" "${INSTALL_LIB_DIR}.new/"
chown -R root:root "${INSTALL_LIB_DIR}.new"
find "${INSTALL_LIB_DIR}.new" -type d -exec chmod 0755 {} +
find "${INSTALL_LIB_DIR}.new" -type f -exec chmod 0644 {} +
chmod 0755 "${INSTALL_LIB_DIR}.new/bin"/*.js
rm -rf "$INSTALL_LIB_DIR"
mv "${INSTALL_LIB_DIR}.new" "$INSTALL_LIB_DIR"
ln -sf "$INSTALL_LIB_DIR/bin/lci-sfm-agent-ctl.js" "$CTL_BIN"

# 4. Prepare /etc/lci-sfm-agent, /var/lib/lci-sfm-agent, and /var/log/lci-sfm-agent
mkdir -p "$ETC_DIR/tls" "$ETC_DIR/config-history" "$VAR_DIR/backups" "$LOG_DIR"
chown root:"$MGMT_GROUP" "$ETC_DIR" "$ETC_DIR/tls"
chmod 0750 "$ETC_DIR" "$ETC_DIR/tls"
chown root:root "$ETC_DIR/config-history"
chmod 0700 "$ETC_DIR/config-history"
chown -R "$MGMT_USER:$MGMT_GROUP" "$VAR_DIR"
chmod 0750 "$VAR_DIR"
chmod 0700 "$VAR_DIR/backups"
chown "$MGMT_USER:adm" "$LOG_DIR" 2>/dev/null || chown "$MGMT_USER:$MGMT_GROUP" "$LOG_DIR"
chmod 0750 "$LOG_DIR"

# 5. Initialize agent.json (LOCAL_ONLY default on 9443) if absent
if [[ ! -f "$ETC_DIR/agent.json" ]]; then
  log "Initializing $ETC_DIR/agent.json in LOCAL_ONLY mode (127.0.0.1:9443)..."
  /usr/bin/node --no-warnings=ExperimentalWarning -e "
    import('$INSTALL_LIB_DIR/src/privd/opsConfig.js').then(({ defaultAgentConfig, writeAgentConfig }) => {
      const cfg = defaultAgentConfig('$PROJECT_DIR');
      writeAgentConfig(cfg, '$ETC_DIR');
    });
  "
fi

# 6. Ensure dedicated Management Local CA & SAN TLS certificate
log "Ensuring dedicated Management HTTPS certificate in $ETC_DIR/tls..."
/usr/bin/node --no-warnings=ExperimentalWarning -e "
  import('$INSTALL_LIB_DIR/src/privd/opsTls.js').then(async ({ ensureMgmtTlsCerts }) => {
    const { readAgentConfig } = await import('$INSTALL_LIB_DIR/src/privd/opsConfig.js');
    const cfg = readAgentConfig('$ETC_DIR', '$PROJECT_DIR');
    await ensureMgmtTlsCerts({ etcDir: '$ETC_DIR', lanIp: cfg.lan_ip || '' });
  });
"

# 7. Bootstrap initial Management administrator account (one-time)
"$CTL_BIN" bootstrap-init "${LCI_MGMT_ADMIN_USER:-mgmt_admin}"
chown -R "$MGMT_USER:$MGMT_GROUP" "$VAR_DIR"
[[ -f "$VAR_DIR/mgmt.db" ]] && chmod 0600 "$VAR_DIR/mgmt.db"

# 8. Install & enable systemd socket + services
log "Installing and enabling systemd units..."
install -m 0644 "$MGMT_SRC_DIR/systemd/lci-sfm-privd.socket" /etc/systemd/system/lci-sfm-privd.socket
install -m 0644 "$MGMT_SRC_DIR/systemd/lci-sfm-privd.service" /etc/systemd/system/lci-sfm-privd.service
install -m 0644 "$MGMT_SRC_DIR/systemd/lci-sfm-agent.service" /etc/systemd/system/lci-sfm-agent.service

systemctl daemon-reload
systemctl stop lci-sfm-privd.service lci-sfm-privd.socket 2>/dev/null || true
systemctl enable --now lci-sfm-privd.socket
[[ -d /run/lci-sfm-agent ]] && chmod 0755 /run/lci-sfm-agent
systemctl enable lci-sfm-agent.service
systemctl restart lci-sfm-agent.service

# 9. Verify local HTTPS health endpoint
MGMT_PORT="$(/usr/bin/node --no-warnings=ExperimentalWarning -e "import('$INSTALL_LIB_DIR/src/privd/opsConfig.js').then(m => console.log(m.readAgentConfig('$ETC_DIR', '$PROJECT_DIR').mgmt_port || 9443))")"
READY=0
for _ in $(seq 1 15); do
  if curl --connect-timeout 2 --max-time 4 -kfsS "https://127.0.0.1:${MGMT_PORT}/api/mgmt/v1/health" >/dev/null 2>&1; then
    READY=1
    break
  fi
  sleep 1
done
[[ "$READY" -eq 1 ]] || { journalctl -u lci-sfm-agent.service -n 50 --no-pager >&2 || true; die "Management Agent failed health check on https://127.0.0.1:${MGMT_PORT}/api/mgmt/v1/health"; }

cat <<EOF

============================================================
LCI-SFM Host Management Agent Installed & Active
============================================================
Local URL    : https://127.0.0.1:${MGMT_PORT}/
Default Mode : LOCAL_ONLY (loopback bound)
Credentials  : ${ETC_DIR}/INITIAL-MGMT-CREDENTIALS.txt (mode 0600)
Recovery CLI : sudo lci-sfm-agent-ctl emergency-local
Uninstall    : sudo ${PROJECT_DIR}/management/scripts/install-agent.sh --uninstall
============================================================
EOF
