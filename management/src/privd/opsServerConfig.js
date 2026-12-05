// Restricted Privileged Operations for Controlled Server Configuration (Milestone M3)
// Covers Hostname, Netplan/NIC inspection & staging, MQTT connectivity/config, and TLS certificate validation/import.
// Zero shell execution (execFile only); never exposes private keys or credentials.

import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { isValidIpv4 } from '../security/cidrGuard.js';
import { ValidationError } from '../security/validators.js';
import { execSafe } from './execSafe.js';
import { readAppEnv } from './opsConfig.js';

function isValidCidr(raw) {
  const parts = String(raw || '').trim().split('/');
  if (parts.length !== 2) return false;
  const prefix = Number(parts[1]);
  return isValidIpv4(parts[0]) && Number.isInteger(prefix) && prefix >= 1 && prefix <= 32;
}

const HOSTNAME_RE = /^[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(\.[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/;
const IFACE_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,31}$/;

export function validateHostnameValue(raw) {
  const value = String(raw || '').trim();
  const errors = [];
  if (!value) errors.push('Hostname is required.');
  else if (value.length > 63) errors.push('Hostname must be 63 characters or fewer.');
  else if (!HOSTNAME_RE.test(value)) errors.push('Hostname must follow RFC-1123 (letters, digits, hyphens; no leading/trailing hyphen).');
  return { valid: errors.length === 0, value, errors };
}

export function inspectCertificatePem(pemText, { label = 'certificate', filePath = null } = {}) {
  try {
    const x509 = new crypto.X509Certificate(pemText);
    const validFromMs = Date.parse(x509.validFrom);
    const validToMs = Date.parse(x509.validTo);
    const now = Date.now();
    const daysRemaining = Number.isFinite(validToMs) ? Math.floor((validToMs - now) / (1000 * 60 * 60 * 24)) : null;
    const expired = Number.isFinite(validToMs) ? validToMs <= now : false;
    const notYetValid = Number.isFinite(validFromMs) ? validFromMs > now : false;
    return {
      ok: true,
      label,
      path: filePath,
      subject: x509.subject,
      issuer: x509.issuer,
      subject_alt_name: x509.subjectAltName || '',
      serial_number: x509.serialNumber,
      valid_from: x509.validFrom,
      valid_to: x509.validTo,
      days_remaining: daysRemaining,
      expired,
      not_yet_valid: notYetValid,
      fingerprint256: x509.fingerprint256
    };
  } catch (err) {
    return { ok: false, label, path: filePath, error: err.message };
  }
}

export function inspectCertificateFile(filePath, label) {
  if (!fs.existsSync(filePath)) {
    return { ok: false, exists: false, label, path: filePath, error: 'Certificate file not found' };
  }
  const pem = fs.readFileSync(filePath, 'utf8');
  return { exists: true, ...inspectCertificatePem(pem, { label, filePath }) };
}

export function readDnsServers(resolvPath = '/etc/resolv.conf') {
  try {
    if (!fs.existsSync(resolvPath)) return [];
    const lines = fs.readFileSync(resolvPath, 'utf8').split(/\r?\n/);
    const out = [];
    for (const line of lines) {
      const m = line.trim().match(/^nameserver\s+(\S+)/);
      if (m && m[1]) out.push(m[1]);
    }
    return out;
  } catch {
    return [];
  }
}

export function inspectNetplanFiles(netplanDir = '/etc/netplan') {
  try {
    if (!fs.existsSync(netplanDir)) return [];
    return fs
      .readdirSync(netplanDir)
      .filter((f) => f.endsWith('.yaml') || f.endsWith('.yml'))
      .sort()
      .map((name) => {
        const full = path.join(netplanDir, name);
        const st = fs.statSync(full);
        return {
          name,
          size_bytes: st.size,
          modified_at: st.mtime.toISOString()
        };
      });
  } catch {
    return [];
  }
}

export function inspectServerConfiguration({ projectDir, etcDir, netplanDir = '/etc/netplan' }) {
  const appEnv = readAppEnv(projectDir);
  const mgmtCert = inspectCertificateFile(path.join(etcDir, 'tls', 'server.crt'), 'management_https');
  const mgmtCa = inspectCertificateFile(path.join(etcDir, 'tls', 'ca.crt'), 'management_local_ca');
  const appCert = inspectCertificateFile(path.join(projectDir, 'nginx', 'certs', 'server.crt'), 'dashboard_https');

  return {
    hostname: os.hostname(),
    dns_servers: readDnsServers(),
    netplan_files: inspectNetplanFiles(netplanDir),
    mqtt: {
      bind_ip: appEnv.MQTT_BIND_IP || '127.0.0.1',
      port: Number(appEnv.MQTT_PORT || 1883),
      username: appEnv.MQTT_USERNAME || 'lci_backend',
      password_configured: Boolean(appEnv.MQTT_PASSWORD),
      tls_enabled: String(appEnv.MQTT_TLS_ENABLED || 'false') === 'true'
    },
    certificates: [mgmtCert, mgmtCa, appCert].filter((c) => c.exists || c.label === 'management_https')
  };
}

export async function applyHostnameChange({ hostname, etcDir, sandboxHostnamePath = null, actor = 'system' }) {
  const check = validateHostnameValue(hostname);
  if (!check.valid) {
    throw new ValidationError(check.errors.join(' '), 'hostname');
  }
  const previousHostname = sandboxHostnamePath && fs.existsSync(sandboxHostnamePath)
    ? fs.readFileSync(sandboxHostnamePath, 'utf8').trim()
    : os.hostname();

  const histDir = path.join(etcDir, 'config-history');
  fs.mkdirSync(histDir, { recursive: true, mode: 0o700 });
  const backupRef = path.join(histDir, `hostname_${Date.now()}.txt`);
  fs.writeFileSync(backupRef, `${previousHostname}\n`, { mode: 0o600 });

  if (sandboxHostnamePath) {
    fs.writeFileSync(sandboxHostnamePath, `${check.value}\n`, { mode: 0o644 });
    const verified = fs.readFileSync(sandboxHostnamePath, 'utf8').trim();
    if (verified !== check.value) {
      fs.writeFileSync(sandboxHostnamePath, `${previousHostname}\n`, { mode: 0o644 });
      throw new Error('Hostname verification failed; restored previous hostname.');
    }
    return { ok: true, previous_hostname: previousHostname, hostname: verified, backup_ref: backupRef };
  }

  try {
    await execSafe('/usr/bin/hostnamectl', ['set-hostname', check.value], { timeoutMs: 8000, actor });
    const verified = os.hostname();
    return { ok: true, previous_hostname: previousHostname, hostname: verified, backup_ref: backupRef };
  } catch (err) {
    await execSafe('/usr/bin/hostnamectl', ['set-hostname', previousHostname], { timeoutMs: 8000, actor }).catch(() => {});
    throw new Error(`Hostname apply failed and rolled back: ${err.message}`);
  }
}

export function buildAndValidateNetplan({
  iface,
  mode = 'dhcp',
  ipCidr = '',
  gateway = '',
  dnsServers = [],
  knownInterfaces = [],
  existingIps = []
}) {
  const errors = [];
  const warnings = [];
  const ifaceName = String(iface || '').trim();
  const normMode = String(mode || 'dhcp').toLowerCase();

  if (!ifaceName || !IFACE_RE.test(ifaceName)) {
    errors.push('Invalid network interface name.');
  } else if (knownInterfaces.length > 0 && !knownInterfaces.includes(ifaceName)) {
    errors.push(`Interface '${ifaceName}' was not found on this host (available: ${knownInterfaces.join(', ')}).`);
  }

  if (normMode !== 'dhcp' && normMode !== 'static') {
    errors.push("Addressing mode must be 'dhcp' or 'static'.");
  }

  const cleanDns = (Array.isArray(dnsServers) ? dnsServers : String(dnsServers || '').split(/[,\s]+/))
    .map((s) => String(s || '').trim())
    .filter(Boolean);

  for (const d of cleanDns) {
    if (!isValidIpv4(d)) {
      errors.push(`Invalid DNS IPv4 address '${d}'.`);
    }
  }

  if (normMode === 'static') {
    if (!isValidCidr(ipCidr)) {
      errors.push(`Static IPv4/CIDR '${ipCidr}' is invalid (expected e.g. 192.168.204.139/24).`);
    } else {
      const targetIp = ipCidr.split('/')[0];
      if (existingIps.some((entry) => entry.ip === targetIp && entry.iface !== ifaceName)) {
        errors.push(`IP address ${targetIp} conflicts with another active interface on this host.`);
      }
    }
    if (!gateway || !isValidIpv4(gateway)) {
      errors.push('A valid IPv4 default gateway is required for static addressing.');
    }
    if (cleanDns.length === 0) {
      warnings.push('No DNS servers specified; local hostname/upstream resolution may fail.');
    }
  }

  const lines = [
    'network:',
    '  version: 2',
    '  ethernets:',
    `    ${ifaceName || 'eth0'}:`,
    `      dhcp4: ${normMode === 'dhcp' ? 'true' : 'false'}`
  ];
  if (normMode === 'static') {
    lines.push('      addresses:');
    lines.push(`        - ${ipCidr}`);
    lines.push('      routes:');
    lines.push('        - to: default');
    lines.push(`          via: ${gateway}`);
    if (cleanDns.length > 0) {
      lines.push('      nameservers:');
      lines.push(`        addresses: [${cleanDns.join(', ')}]`);
    }
  } else if (cleanDns.length > 0) {
    lines.push('      nameservers:');
    lines.push(`        addresses: [${cleanDns.join(', ')}]`);
  }

  const yaml = `${lines.join('\n')}\n`;
  warnings.push('Live Netplan replacement requires local confirmation or a maintenance window to prevent remote SSH/LAN lockout.');

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    preview_yaml: yaml,
    parsed: { iface: ifaceName, mode: normMode, ip_cidr: ipCidr, gateway, dns_servers: cleanDns }
  };
}

export function stageNetplanConfig({ yaml, etcDir }) {
  const histDir = path.join(etcDir, 'config-history');
  fs.mkdirSync(histDir, { recursive: true, mode: 0o700 });
  const stagedPath = path.join(histDir, `staged_netplan_${Date.now()}.yaml`);
  fs.writeFileSync(stagedPath, yaml, { mode: 0o600 });
  return { staged_path: stagedPath, applied_live: false, requires_maintenance_confirmation: true };
}

export function testMqttConnectivity({ host = '127.0.0.1', port = 1883, timeoutMs = 2500 } = {}) {
  return new Promise((resolve) => {
    const cleanHost = String(host || '127.0.0.1').trim();
    const cleanPort = Number(port);
    if (!cleanHost || !Number.isInteger(cleanPort) || cleanPort < 1 || cleanPort > 65535) {
      resolve({ ok: false, host: cleanHost, port: cleanPort, error: 'Invalid MQTT host or port.' });
      return;
    }
    const started = Date.now();
    const sock = net.createConnection({ host: cleanHost, port: cleanPort });
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      try {
        sock.destroy();
      } catch {
        // ignore
      }
      resolve(result);
    };
    sock.setTimeout(timeoutMs);
    sock.once('connect', () => {
      finish({ ok: true, host: cleanHost, port: cleanPort, latency_ms: Date.now() - started });
    });
    sock.once('timeout', () => {
      finish({ ok: false, host: cleanHost, port: cleanPort, error: `Connection timed out after ${timeoutMs}ms.` });
    });
    sock.once('error', (err) => {
      finish({ ok: false, host: cleanHost, port: cleanPort, error: err.message });
    });
  });
}

export function validateTlsBundle({ certPem, keyPem, chainPem = '' }) {
  const errors = [];
  const warnings = [];
  if (!String(certPem || '').includes('BEGIN CERTIFICATE')) {
    errors.push('Certificate must be a valid PEM-encoded X.509 certificate.');
  }
  if (!String(keyPem || '').includes('PRIVATE KEY')) {
    errors.push('Private key must be a valid PEM-encoded private key.');
  }
  if (errors.length > 0) {
    return { valid: false, errors, warnings, cert_info: null };
  }

  let cert;
  let privKey;
  try {
    cert = new crypto.X509Certificate(certPem);
  } catch (err) {
    return { valid: false, errors: [`Invalid X.509 certificate: ${err.message}`], warnings, cert_info: null };
  }
  try {
    privKey = crypto.createPrivateKey(keyPem);
  } catch (err) {
    return { valid: false, errors: [`Invalid private key: ${err.message}`], warnings, cert_info: null };
  }

  // Verify cryptographic public-key match between cert and private key
  try {
    const certSpki = cert.publicKey.export({ type: 'spki', format: 'der' });
    const keySpki = crypto.createPublicKey(privKey).export({ type: 'spki', format: 'der' });
    if (!certSpki.equals(keySpki)) {
      errors.push('Certificate public key does not match the provided private key.');
    }
  } catch (err) {
    errors.push(`Unable to verify certificate/key match: ${err.message}`);
  }

  const certInfo = inspectCertificatePem(certPem, { label: 'candidate_certificate' });
  if (certInfo.expired) {
    errors.push(`Certificate is expired (valid_to: ${certInfo.valid_to}).`);
  }
  if (certInfo.not_yet_valid) {
    errors.push(`Certificate is not yet valid (valid_from: ${certInfo.valid_from}).`);
  }
  if (typeof certInfo.days_remaining === 'number' && certInfo.days_remaining >= 0 && certInfo.days_remaining < 30) {
    warnings.push(`Certificate expires soon (${certInfo.days_remaining} days remaining).`);
  }

  if (chainPem && String(chainPem).trim()) {
    try {
      const caCert = new crypto.X509Certificate(chainPem);
      if (!cert.verify(caCert.publicKey)) {
        errors.push('Certificate signature could not be verified against the supplied CA/chain certificate.');
      }
    } catch (err) {
      errors.push(`Invalid certificate chain PEM: ${err.message}`);
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    cert_info: certInfo
  };
}

export function importTlsBundle({ target = 'management', certPem, keyPem, chainPem = '', etcDir, projectDir }) {
  const check = validateTlsBundle({ certPem, keyPem, chainPem });
  if (!check.valid) {
    throw new ValidationError(check.errors.join(' '), 'tls');
  }
  const destDir = target === 'dashboard' ? path.join(projectDir, 'nginx', 'certs') : path.join(etcDir, 'tls');
  fs.mkdirSync(destDir, { recursive: true, mode: 0o750 });

  const crtPath = path.join(destDir, 'server.crt');
  const keyPath = path.join(destDir, 'server.key');
  const backupDir = path.join(etcDir, 'config-history', `tls_${target}_${Date.now()}`);
  fs.mkdirSync(backupDir, { recursive: true, mode: 0o700 });

  const hadPrevious = fs.existsSync(crtPath) && fs.existsSync(keyPath);
  if (hadPrevious) {
    fs.copyFileSync(crtPath, path.join(backupDir, 'server.crt'));
    fs.copyFileSync(keyPath, path.join(backupDir, 'server.key'));
    fs.chmodSync(path.join(backupDir, 'server.key'), 0o600);
  }

  const tmpCrt = `${crtPath}.tmp.${process.pid}`;
  const tmpKey = `${keyPath}.tmp.${process.pid}`;
  try {
    const fullCert = chainPem && String(chainPem).trim() ? `${certPem.trim()}\n${chainPem.trim()}\n` : `${certPem.trim()}\n`;
    fs.writeFileSync(tmpCrt, fullCert, { mode: 0o644 });
    fs.writeFileSync(tmpKey, `${keyPem.trim()}\n`, { mode: 0o640 });
    fs.renameSync(tmpCrt, crtPath);
    fs.renameSync(tmpKey, keyPath);
    return {
      ok: true,
      target,
      backup_ref: hadPrevious ? backupDir : null,
      cert_info: inspectCertificateFile(crtPath, `${target}_https`)
    };
  } catch (err) {
    try { fs.rmSync(tmpCrt, { force: true }); } catch {}
    try { fs.rmSync(tmpKey, { force: true }); } catch {}
    if (hadPrevious) {
      fs.copyFileSync(path.join(backupDir, 'server.crt'), crtPath);
      fs.copyFileSync(path.join(backupDir, 'server.key'), keyPath);
    }
    throw new Error(`TLS import failed and rolled back: ${err.message}`);
  }
}

export function restoreTlsBundle({ target = 'management', backupDir, etcDir, projectDir }) {
  const histRoot = path.resolve(etcDir, 'config-history');
  const resolved = path.resolve(String(backupDir || ''));
  if (!resolved.startsWith(`${histRoot}${path.sep}`) || !fs.existsSync(path.join(resolved, 'server.crt'))) {
    throw new ValidationError('Invalid TLS backup reference.', 'backupDir');
  }
  const destDir = target === 'dashboard' ? path.join(projectDir, 'nginx', 'certs') : path.join(etcDir, 'tls');
  fs.copyFileSync(path.join(resolved, 'server.crt'), path.join(destDir, 'server.crt'));
  fs.copyFileSync(path.join(resolved, 'server.key'), path.join(destDir, 'server.key'));
  fs.chmodSync(path.join(destDir, 'server.key'), 0o640);
  return { ok: true, target, cert_info: inspectCertificateFile(path.join(destDir, 'server.crt'), `${target}_https`) };
}
