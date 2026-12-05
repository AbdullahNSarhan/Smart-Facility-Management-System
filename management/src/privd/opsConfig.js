// Atomic Configuration, Snapshot, Compose Access Override & Mosquitto Password Controller
import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_ALLOWED_LAN_CIDRS, isValidIpv4 } from '../security/cidrGuard.js';
import {
  applyPatchToEnvText,
  determineAffectedServices,
  parseEnvText,
  validateEnvPatch
} from '../services/envFileCodec.js';
import { validateAccessMode, validatePort } from '../security/validators.js';
import { execSafe } from './execSafe.js';

function resolveGroupGid(groupName) {
  try {
    for (const line of fs.readFileSync('/etc/group', 'utf8').split(/\r?\n/)) {
      const [name, , gidStr] = line.split(':');
      if (name === groupName && /^\d+$/.test(gidStr)) return Number(gidStr);
    }
  } catch {
    // ignore
  }
  return null;
}

function atomicWriteFile(targetPath, content, { mode = 0o600, uid = null, gid = null } = {}) {
  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o750 });
  const tmpPath = `${targetPath}.tmp.${process.pid}.${Date.now()}`;
  const fd = fs.openSync(tmpPath, 'w', mode);
  try {
    fs.writeFileSync(fd, content, 'utf8');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.chmodSync(tmpPath, mode);
  if (uid !== null && gid !== null && process.getuid && process.getuid() === 0) {
    try {
      fs.chownSync(tmpPath, uid, gid);
    } catch {
      // ignore in unprivileged test sandboxes
    }
  }
  fs.renameSync(tmpPath, targetPath);
}

export function defaultAgentConfig(projectDir = '/opt/lci-sfm') {
  return {
    version: 1,
    project_dir: projectDir,
    access_mode: 'LOCAL_ONLY',
    mgmt_port: 9443,
    lan_interface: '',
    lan_ip: '',
    allowed_cidrs: [...DEFAULT_ALLOWED_LAN_CIDRS],
    firewall_enabled: false,
    ufw_manage_daemon: false,
    app_access_mode: 'LOCAL_ONLY',
    backend_host_port_enabled: false,
    backend_host_port: 3000,
    backend_host_bind_ip: '127.0.0.1',
    session_idle_ttl_ms: 30 * 60 * 1000,
    session_absolute_ttl_ms: 8 * 60 * 60 * 1000,
    updated_at: new Date().toISOString()
  };
}

export function readAgentConfig(etcDir = process.env.LCI_AGENT_ETC_DIR || '/etc/lci-sfm-agent', projectDir = '/opt/lci-sfm') {
  const cfgPath = path.join(etcDir, 'agent.json');
  const defaults = defaultAgentConfig(projectDir);
  if (!fs.existsSync(cfgPath)) return defaults;
  try {
    const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    return { ...defaults, ...parsed };
  } catch {
    return defaults;
  }
}

export function writeAgentConfig(newCfg, etcDir = process.env.LCI_AGENT_ETC_DIR || '/etc/lci-sfm-agent') {
  const cfgPath = path.join(etcDir, 'agent.json');
  const historyDir = path.join(etcDir, 'config-history');
  fs.mkdirSync(historyDir, { recursive: true, mode: 0o700 });
  if (fs.existsSync(cfgPath)) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const snap = path.join(historyDir, `agent-${stamp}.json`);
    fs.copyFileSync(cfgPath, snap);
    fs.chmodSync(snap, 0o600);
  }
  const mgmtGid = resolveGroupGid('lci-mgmt');
  const payload = JSON.stringify({ ...newCfg, updated_at: new Date().toISOString() }, null, 2) + '\n';
  atomicWriteFile(cfgPath, payload, {
    mode: mgmtGid !== null ? 0o640 : 0o600,
    uid: 0,
    gid: mgmtGid ?? 0
  });
  return cfgPath;
}

export function readAppEnv(projectDir = process.env.LCI_PROJECT_DIR || '/opt/lci-sfm') {
  const envPath = path.join(projectDir, '.env');
  const fallbackPath = path.join(projectDir, '.env.example');
  const sourcePath = fs.existsSync(envPath) ? envPath : fallbackPath;
  if (!fs.existsSync(sourcePath)) {
    return { exists: false, rawText: '', parsed: {} };
  }
  const rawText = fs.readFileSync(sourcePath, 'utf8');
  return {
    exists: fs.existsSync(envPath),
    rawText,
    parsed: parseEnvText(rawText)
  };
}

export function buildComposeAccessOverride({
  appAccessMode = 'LOCAL_ONLY',
  lanIp = '',
  frontendPort = 80,
  frontendTlsPort = 443,
  tlsEnabled = false,
  backendHostPortEnabled = false,
  backendHostBindIp = '127.0.0.1',
  backendHostPort = 3000
}) {
  const mode = validateAccessMode(appAccessMode, 'app_access_mode');
  const fPort = validatePort(frontendPort, 'FRONTEND_PORT');
  const fTlsPort = validatePort(frontendTlsPort, 'FRONTEND_TLS_PORT');
  const ports = [];

  if (mode === 'LOCAL_ONLY') {
    ports.push(`      - "127.0.0.1:${fPort}:80"`);
    if (tlsEnabled) ports.push(`      - "127.0.0.1:${fTlsPort}:443"`);
  } else if (mode === 'LAN_ONLY') {
    const ip = isValidIpv4(lanIp) && lanIp !== '127.0.0.1' ? lanIp : '127.0.0.1';
    ports.push(`      - "${ip}:${fPort}:80"`);
    if (tlsEnabled) ports.push(`      - "${ip}:${fTlsPort}:443"`);
  } else if (mode === 'BOTH') {
    ports.push(`      - "127.0.0.1:${fPort}:80"`);
    if (tlsEnabled) ports.push(`      - "127.0.0.1:${fTlsPort}:443"`);
    if (isValidIpv4(lanIp) && lanIp !== '127.0.0.1') {
      ports.push(`      - "${lanIp}:${fPort}:80"`);
      if (tlsEnabled) ports.push(`      - "${lanIp}:${fTlsPort}:443"`);
    }
  }

  const lines = [
    '# Auto-generated by LCI-SFM Host Management Agent (/etc/lci-sfm-agent/compose.access.override.yml)',
    '# Kept outside /opt/lci-sfm so the Git working tree remains clean.',
    'services:',
    '  frontend_dashboard:',
    '    ports: !override',
    ...ports
  ];

  if (backendHostPortEnabled) {
    const bPort = validatePort(backendHostPort, 'backend_host_port', { min: 1024, max: 65535 });
    const bIp = isValidIpv4(backendHostBindIp) ? backendHostBindIp : '127.0.0.1';
    lines.push('  backend:', '    ports:', `      - "${bIp}:${bPort}:3000"`);
  }

  return `${lines.join('\n')}\n`;
}

export function writeComposeAccessOverride(overrideOpts, etcDir = process.env.LCI_AGENT_ETC_DIR || '/etc/lci-sfm-agent') {
  const overridePath = path.join(etcDir, 'compose.access.override.yml');
  const mgmtGid = resolveGroupGid('lci-mgmt');
  const yaml = buildComposeAccessOverride(overrideOpts);
  atomicWriteFile(overridePath, yaml, {
    mode: mgmtGid !== null ? 0o640 : 0o600,
    uid: 0,
    gid: mgmtGid ?? 0
  });
  return overridePath;
}

export async function applyAppEnvPatch({
  projectDir = process.env.LCI_PROJECT_DIR || '/opt/lci-sfm',
  etcDir = process.env.LCI_AGENT_ETC_DIR || '/etc/lci-sfm-agent',
  patch,
  actor = 'system'
}) {
  const current = readAppEnv(projectDir);
  const normalizedPatch = validateEnvPatch(current.parsed, patch);
  const nextParsed = { ...current.parsed, ...normalizedPatch };
  const impact = determineAffectedServices(current.parsed, nextParsed);

  if (impact.changedKeys.length === 0) {
    return { updated: false, changedKeys: [], servicesToRecreate: [], snapshotPath: null };
  }

  const envPath = path.join(projectDir, '.env');
  const historyDir = path.join(etcDir, 'config-history');
  fs.mkdirSync(historyDir, { recursive: true, mode: 0o700 });

  let snapshotPath = null;
  if (fs.existsSync(envPath)) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    snapshotPath = path.join(historyDir, `app-env-${stamp}.bak`);
    fs.copyFileSync(envPath, snapshotPath);
    fs.chmodSync(snapshotPath, 0o600);
  }

  let repoUid = 0;
  let repoGid = 0;
  try {
    const st = fs.statSync(projectDir);
    repoUid = st.uid;
    repoGid = st.gid;
  } catch {
    // ignore
  }

  const nextText = applyPatchToEnvText(current.rawText, normalizedPatch);
  atomicWriteFile(envPath, nextText, { mode: 0o600, uid: repoUid, gid: repoGid });

  if (impact.rotateMosquittoPasswd && normalizedPatch.MQTT_PASSWORD) {
    const mosqDir = path.join(projectDir, 'mosquitto');
    const mqttUser = nextParsed.MQTT_USERNAME || 'lci_backend';
    await execSafe(
      '/usr/bin/docker',
      [
        'run',
        '--rm',
        '--user',
        '0:0',
        '--entrypoint',
        'mosquitto_passwd',
        '-v',
        `${mosqDir}:/mosquitto/config`,
        'eclipse-mosquitto:2.0',
        '-b',
        '/mosquitto/config/passwd',
        mqttUser,
        normalizedPatch.MQTT_PASSWORD
      ],
      { cwd: projectDir, useDeployLock: true, actor, timeoutMs: 25000 }
    );
    const passwdPath = path.join(mosqDir, 'passwd');
    if (fs.existsSync(passwdPath) && process.getuid && process.getuid() === 0) {
      fs.chownSync(passwdPath, repoUid, 1883);
      fs.chmodSync(passwdPath, 0o640);
    }
  }

  return {
    updated: true,
    changedKeys: impact.changedKeys,
    servicesToRecreate: impact.servicesToRecreate,
    snapshotPath
  };
}

export function restoreFileSnapshot(snapshotPath, targetPath, { mode = 0o600, uid = null, gid = null } = {}) {
  if (!snapshotPath || !fs.existsSync(snapshotPath)) {
    throw new Error('Snapshot file not found for rollback.');
  }
  const content = fs.readFileSync(snapshotPath, 'utf8');
  atomicWriteFile(targetPath, content, { mode, uid, gid });
}
