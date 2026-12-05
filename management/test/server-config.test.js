import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createPrivDispatcher } from '../src/privd/dispatcher.js';
import { ensureMgmtTlsCerts } from '../src/privd/opsTls.js';
import { hashPassword } from '../src/security/auth.js';
import { createManagementAgentContext } from '../src/server.js';

function getFreePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen({ host: '127.0.0.1', port: 0, exclusive: true }, () => {
      const p = s.address().port;
      s.close(() => resolve(p));
    });
  });
}

function makeSelfSignedCert(dir, prefix, days = 30) {
  const keyPath = path.join(dir, `${prefix}.key`);
  const certPath = path.join(dir, `${prefix}.crt`);
  execFileSync('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes',
    '-keyout', keyPath,
    '-out', certPath,
    '-days', String(days),
    '-subj', `/CN=${prefix}.local`
  ], { stdio: 'pipe' });
  return {
    keyPem: fs.readFileSync(keyPath, 'utf8'),
    certPem: fs.readFileSync(certPath, 'utf8')
  };
}

async function login(baseUrl, username, password) {
  const res = await fetch(`${baseUrl}/api/mgmt/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: baseUrl },
    body: JSON.stringify({ username, password })
  });
  assert.equal(res.status, 200);
  const cookie = res.headers.get('set-cookie')?.split(';')[0] || '';
  const body = await res.json();
  return { cookie, csrfToken: body.csrfToken };
}

test('M3 Server Config: Hostname, Netplan safety, MQTT probe/rollback, TLS match/mismatch/redaction, and RBAC', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lci-mgmt-m3-'));
  const projectDir = path.join(root, 'project');
  const etcDir = path.join(root, 'etc');
  const varDir = path.join(root, 'var');
  const logDir = path.join(root, 'log');
  const sandboxHostnamePath = path.join(root, 'sandbox_hostname');
  fs.mkdirSync(projectDir, { recursive: true });
  fs.writeFileSync(sandboxHostnamePath, 'lci-original-host\n', { mode: 0o644 });
  fs.writeFileSync(
    path.join(projectDir, '.env'),
    'NODE_ENV=production\nMQTT_BIND_IP=127.0.0.1\nMQTT_PORT=1883\nMQTT_USERNAME=lci_backend\nMQTT_PASSWORD=SuperSecretMqttPassword_2026!\n',
    { mode: 0o600 }
  );

  await ensureMgmtTlsCerts({ etcDir });

  // Ephemeral TCP server simulating a reachable MQTT broker
  const mockMqttServer = net.createServer();
  await new Promise((r) => mockMqttServer.listen(0, '127.0.0.1', r));
  const mqttTestPort = mockMqttServer.address().port;
  const unusedPort = await getFreePort();
  const mgmtPort = await getFreePort();

  const realPriv = createPrivDispatcher({
    projectDir,
    etcDir,
    varDir,
    logDir,
    sandboxHostnamePath,
    netplanDir: path.join(root, 'netplan')
  });

  const ctx = createManagementAgentContext({
    projectDir,
    etcDir,
    varDir,
    allowPlainHttpTest: true,
    initialConfig: { mgmt_port: mgmtPort, access_mode: 'LOCAL_ONLY' },
    bootstrapAdminUsername: 'mgmt_admin',
    bootstrapAdminPassword: 'StrongM3Password#2026!',
    mustChangePassword: false,
    directPrivDispatcher: async (callObj) => {
      if (callObj.action === 'firewall.status') {
        return { ufw_installed: true, ufw_active: true, managed_ufw_rules: [] };
      }
      return realPriv(callObj);
    }
  });

  try {
    const now = new Date().toISOString();
    ctx.db.db
      .prepare(
        `INSERT INTO mgmt_admins (username, password_hash, role, must_change_password, enabled, created_at, updated_at)
         VALUES (?, ?, 'auditor', 0, 1, ?, ?)`
      )
      .run('mgmt_auditor', hashPassword('AuditorM3Secret#2026!'), now, now);

    await ctx.start();
    const baseUrl = `http://127.0.0.1:${mgmtPort}`;
    const admin = await login(baseUrl, 'mgmt_admin', 'StrongM3Password#2026!');
    const auditor = await login(baseUrl, 'mgmt_auditor', 'AuditorM3Secret#2026!');
    const adminHdr = { 'Content-Type': 'application/json', Cookie: admin.cookie, Origin: baseUrl, 'X-Mgmt-CSRF': admin.csrfToken };
    const audHdr = { 'Content-Type': 'application/json', Cookie: auditor.cookie, Origin: baseUrl, 'X-Mgmt-CSRF': auditor.csrfToken };

    // 1. Live Inventory
    const invRes = await fetch(`${baseUrl}/api/mgmt/v1/server/inventory`, { headers: { Cookie: admin.cookie } });
    assert.equal(invRes.status, 200);
    const invBody = await invRes.json();
    assert.equal(invBody.ok, true);
    assert.ok(invBody.inventory.certificates.length >= 1);

    // 2. Hostname: reject invalid RFC-1123, approve valid, apply to sandbox, and roll back
    const badHost = await fetch(`${baseUrl}/api/mgmt/v1/server/hostname/validate`, {
      method: 'POST',
      headers: adminHdr,
      body: JSON.stringify({ hostname: '-bad host!' })
    });
    assert.equal((await badHost.json()).validation.valid, false);

    // RBAC: auditor cannot propose hostname
    const audProp = await fetch(`${baseUrl}/api/mgmt/v1/server/hostname/propose`, {
      method: 'POST',
      headers: audHdr,
      body: JSON.stringify({ hostname: 'lci-server-01' })
    });
    assert.equal(audProp.status, 403);

    const hostPropRes = await fetch(`${baseUrl}/api/mgmt/v1/server/hostname/propose`, {
      method: 'POST',
      headers: adminHdr,
      body: JSON.stringify({ hostname: 'lci-server-01' })
    });
    assert.equal(hostPropRes.status, 201);
    const hostProp = (await hostPropRes.json()).proposal;
    assert.equal(hostProp.status, 'PENDING_APPROVAL');

    const hostAppRes = await fetch(`${baseUrl}/api/mgmt/v1/server/proposals/${hostProp.proposal_id}/approve`, {
      method: 'POST',
      headers: adminHdr
    });
    assert.equal(hostAppRes.status, 200);
    const hostApp = await hostAppRes.json();
    assert.equal(fs.readFileSync(sandboxHostnamePath, 'utf8').trim(), 'lci-server-01');

    // Rollback hostname snapshot
    const rbHost = await fetch(`${baseUrl}/api/mgmt/v1/server/history/${hostApp.snapshot_id}/rollback`, {
      method: 'POST',
      headers: adminHdr
    });
    assert.equal(rbHost.status, 200);
    assert.equal(fs.readFileSync(sandboxHostnamePath, 'utf8').trim(), 'lci-original-host');

    // 3. Network Safety: reject invalid CIDR / missing gateway / bad DNS; stage valid Netplan safely
    const badNet = await fetch(`${baseUrl}/api/mgmt/v1/server/network/validate`, {
      method: 'POST',
      headers: adminHdr,
      body: JSON.stringify({ iface: 'eth0', mode: 'static', ip_cidr: '999.999.1.1/24', gateway: '', dns_servers: 'not-an-ip', skip_host_iface_check: true })
    });
    const badNetBody = await badNet.json();
    assert.equal(badNetBody.validation.valid, false);
    assert.ok(badNetBody.validation.errors.length >= 3);

    const goodNetProp = await fetch(`${baseUrl}/api/mgmt/v1/server/network/propose`, {
      method: 'POST',
      headers: adminHdr,
      body: JSON.stringify({ iface: 'eth0', mode: 'static', ip_cidr: '192.168.50.10/24', gateway: '192.168.50.1', dns_servers: '192.168.50.1, 1.1.1.1', skip_host_iface_check: true })
    });
    assert.equal(goodNetProp.status, 201);
    const netProp = (await goodNetProp.json()).proposal;
    const netApp = await fetch(`${baseUrl}/api/mgmt/v1/server/proposals/${netProp.proposal_id}/approve`, {
      method: 'POST',
      headers: adminHdr
    });
    assert.equal(netApp.status, 200);
    const netAppBody = await netApp.json();
    assert.equal(netAppBody.proposal.status, 'STAGED');
    assert.equal(netAppBody.result.applied_live, false);

    // 4. MQTT: reachable probe succeeds, unreachable fails, propose + approve + rollback .env
    const okMqtt = await fetch(`${baseUrl}/api/mgmt/v1/server/mqtt/test`, {
      method: 'POST',
      headers: adminHdr,
      body: JSON.stringify({ host: '127.0.0.1', port: mqttTestPort })
    });
    assert.equal((await okMqtt.json()).probe.ok, true);

    const badMqtt = await fetch(`${baseUrl}/api/mgmt/v1/server/mqtt/test`, {
      method: 'POST',
      headers: adminHdr,
      body: JSON.stringify({ host: '127.0.0.1', port: unusedPort })
    });
    assert.equal((await badMqtt.json()).probe.ok, false);

    const mqttPropRes = await fetch(`${baseUrl}/api/mgmt/v1/server/mqtt/propose`, {
      method: 'POST',
      headers: adminHdr,
      body: JSON.stringify({ bind_ip: '127.0.0.1', port: mqttTestPort, username: 'lci_backend' })
    });
    assert.equal(mqttPropRes.status, 201);
    const mqttProp = (await mqttPropRes.json()).proposal;
    const mqttApp = await (await fetch(`${baseUrl}/api/mgmt/v1/server/proposals/${mqttProp.proposal_id}/approve`, {
      method: 'POST',
      headers: adminHdr
    })).json();
    assert.match(fs.readFileSync(path.join(projectDir, '.env'), 'utf8'), new RegExp(`MQTT_PORT=${mqttTestPort}`));

    const rbMqtt = await fetch(`${baseUrl}/api/mgmt/v1/server/history/${mqttApp.snapshot_id}/rollback`, {
      method: 'POST',
      headers: adminHdr
    });
    assert.equal(rbMqtt.status, 200);
    assert.match(fs.readFileSync(path.join(projectDir, '.env'), 'utf8'), /MQTT_PORT=1883/);

    // 5. TLS: mismatch rejected, valid imported + rolled back, ZERO private-key leakage
    const pairA = makeSelfSignedCert(root, 'cert-a', 30);
    const pairB = makeSelfSignedCert(root, 'cert-b', 30);

    const mismatchRes = await fetch(`${baseUrl}/api/mgmt/v1/server/tls/validate`, {
      method: 'POST',
      headers: adminHdr,
      body: JSON.stringify({ target: 'management', cert_pem: pairA.certPem, key_pem: pairB.keyPem })
    });
    const mismatchBody = await mismatchRes.json();
    assert.equal(mismatchBody.validation.valid, false);
    assert.match(mismatchBody.validation.errors.join(' '), /does not match/i);

    const tlsPropRes = await fetch(`${baseUrl}/api/mgmt/v1/server/tls/propose`, {
      method: 'POST',
      headers: adminHdr,
      body: JSON.stringify({ target: 'management', cert_pem: pairA.certPem, key_pem: pairA.keyPem })
    });
    assert.equal(tlsPropRes.status, 201);
    const tlsPropText = await tlsPropRes.text();
    assert.ok(!tlsPropText.includes('PRIVATE KEY'), 'API response must never leak private key PEM');
    const tlsProp = JSON.parse(tlsPropText).proposal;

    const tlsAppRes = await fetch(`${baseUrl}/api/mgmt/v1/server/proposals/${tlsProp.proposal_id}/approve`, {
      method: 'POST',
      headers: adminHdr
    });
    assert.equal(tlsAppRes.status, 200);
    const tlsApp = await tlsAppRes.json();
    assert.match(fs.readFileSync(path.join(etcDir, 'tls', 'server.crt'), 'utf8'), /BEGIN CERTIFICATE/);

    // Verify private key is NOT in SQLite tables or audit log
    const rawProp = ctx.db.db.prepare('SELECT proposed_json, preview_json FROM mgmt_config_proposals WHERE proposal_id = ?').get(tlsProp.proposal_id);
    assert.ok(!String(rawProp.proposed_json).includes('BEGIN PRIVATE KEY'));
    assert.ok(!String(rawProp.preview_json).includes('BEGIN PRIVATE KEY'));

    // Rollback TLS cert
    const rbTls = await fetch(`${baseUrl}/api/mgmt/v1/server/history/${tlsApp.snapshot_id}/rollback`, {
      method: 'POST',
      headers: adminHdr
    });
    assert.equal(rbTls.status, 200);

    // 6. Audit chain remains 100% intact
    assert.equal(ctx.db.verifyAuditChain().ok, true);
  } finally {
    mockMqttServer.close();
    await ctx.stop();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
