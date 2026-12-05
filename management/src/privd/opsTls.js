// Local CA & Server SAN TLS Certificate Controller for Management Agent and Dashboard
import fs from 'node:fs';
import path from 'node:path';
import { isValidIpv4 } from '../security/cidrGuard.js';
import { execSafe } from './execSafe.js';

function resolveGroupGid(groupName) {
  try {
    const groupText = fs.readFileSync('/etc/group', 'utf8');
    for (const line of groupText.split(/\r?\n/)) {
      const [name, , gidStr] = line.split(':');
      if (name === groupName && /^\d+$/.test(gidStr)) {
        return Number(gidStr);
      }
    }
  } catch {
    // fallback
  }
  return null;
}

export async function ensureMgmtTlsCerts({
  etcDir = process.env.LCI_AGENT_ETC_DIR || '/etc/lci-sfm-agent',
  lanIp = '',
  hostnameSan = 'lci-sfm-mgmt.local',
  forceRegenerateServer = false,
  actor = 'system'
} = {}) {
  const tlsDir = path.join(etcDir, 'tls');
  fs.mkdirSync(tlsDir, { recursive: true, mode: 0o750 });
  const mgmtGid = resolveGroupGid('lci-mgmt');
  if (mgmtGid !== null && process.getuid && process.getuid() === 0) {
    try {
      fs.chownSync(tlsDir, 0, mgmtGid);
      fs.chmodSync(tlsDir, 0o750);
    } catch {
      // ignore in unprivileged test sandboxes
    }
  }

  const caKey = path.join(tlsDir, 'ca.key');
  const caCrt = path.join(tlsDir, 'ca.crt');
  const srvKey = path.join(tlsDir, 'server.key');
  const srvCsr = path.join(tlsDir, 'server.csr');
  const srvCrt = path.join(tlsDir, 'server.crt');
  const extFile = path.join(tlsDir, 'server-san.ext');
  const metaFile = path.join(tlsDir, 'san-meta.json');

  if (!fs.existsSync(caKey) || !fs.existsSync(caCrt)) {
    await execSafe('/usr/bin/openssl', ['genrsa', '-out', caKey, '4096'], { cwd: tlsDir, actor });
    fs.chmodSync(caKey, 0o600);
    await execSafe(
      '/usr/bin/openssl',
      [
        'req',
        '-x509',
        '-new',
        '-nodes',
        '-key',
        caKey,
        '-sha256',
        '-days',
        '3650',
        '-subj',
        '/CN=LCI-SFM Management Root CA/O=LCI-SFM Host Management',
        '-out',
        caCrt
      ],
      { cwd: tlsDir, actor }
    );
    fs.chmodSync(caCrt, 0o644);
  }

  const cleanLanIp = lanIp && isValidIpv4(lanIp) && lanIp !== '127.0.0.1' ? lanIp.trim() : '';
  let currentMeta = {};
  try {
    currentMeta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
  } catch {
    currentMeta = {};
  }

  const needsServerCert =
    forceRegenerateServer ||
    !fs.existsSync(srvKey) ||
    !fs.existsSync(srvCrt) ||
    (cleanLanIp && currentMeta.lanIp !== cleanLanIp);

  if (needsServerCert) {
    await execSafe('/usr/bin/openssl', ['genrsa', '-out', srvKey, '2048'], { cwd: tlsDir, actor });
    fs.chmodSync(srvKey, mgmtGid !== null ? 0o640 : 0o600);
    if (mgmtGid !== null && process.getuid && process.getuid() === 0) {
      try {
        fs.chownSync(srvKey, 0, mgmtGid);
      } catch {
        // ignore
      }
    }

    const safeHost = /^[a-zA-Z0-9.-]{1,64}$/.test(hostnameSan) ? hostnameSan : 'lci-sfm-mgmt.local';
    await execSafe(
      '/usr/bin/openssl',
      ['req', '-new', '-key', srvKey, '-subj', `/CN=${safeHost}/O=LCI-SFM Management Console`, '-out', srvCsr],
      { cwd: tlsDir, actor }
    );

    const altLines = ['IP.1 = 127.0.0.1'];
    if (cleanLanIp) altLines.push(`IP.2 = ${cleanLanIp}`);
    altLines.push(`DNS.1 = ${safeHost}`, 'DNS.2 = localhost');

    const extContent = [
      'authorityKeyIdentifier=keyid,issuer',
      'basicConstraints=CA:FALSE',
      'keyUsage = digitalSignature, keyEncipherment',
      'extendedKeyUsage = serverAuth',
      'subjectAltName = @alt_names',
      '',
      '[alt_names]',
      ...altLines,
      ''
    ].join('\n');
    fs.writeFileSync(extFile, extContent, { mode: 0o600 });

    await execSafe(
      '/usr/bin/openssl',
      [
        'x509',
        '-req',
        '-in',
        srvCsr,
        '-CA',
        caCrt,
        '-CAkey',
        caKey,
        '-CAcreateserial',
        '-out',
        srvCrt,
        '-days',
        '825',
        '-sha256',
        '-extfile',
        extFile
      ],
      { cwd: tlsDir, actor }
    );
    fs.chmodSync(srvCrt, 0o644);
    fs.writeFileSync(
      metaFile,
      JSON.stringify({ lanIp: cleanLanIp, hostnameSan: safeHost, generatedAt: new Date().toISOString() }, null, 2),
      { mode: 0o644 }
    );
    for (const tmp of [srvCsr, extFile, path.join(tlsDir, 'ca.srl')]) {
      try {
        if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
      } catch {
        // ignore
      }
    }
  }

  return {
    caCrtPath: caCrt,
    serverCrtPath: srvCrt,
    serverKeyPath: srvKey,
    lanIp: cleanLanIp
  };
}

export async function ensureAppTlsCerts({ projectDir = '/opt/lci-sfm', lanIp, actor = 'system' }) {
  const safeIp = isValidIpv4(lanIp) ? lanIp.trim() : '127.0.0.1';
  const scriptPath = path.join(projectDir, 'scripts', 'setup-local-tls.sh');
  await execSafe('/usr/bin/bash', [scriptPath, safeIp, 'lci-sfm.local'], {
    cwd: projectDir,
    timeoutMs: 20000,
    actor
  });
  return { ok: true, lanIp: safeIp };
}
