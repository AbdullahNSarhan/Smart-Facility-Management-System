import assert from 'node:assert/strict';
import fs from 'node:fs';
import https from 'node:https';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createManagementAgentContext } from '../src/server.js';
import { createPrivDispatcher } from '../src/privd/dispatcher.js';
import { ensureMgmtTlsCerts } from '../src/privd/opsTls.js';
import { evaluateClientAccess } from '../src/security/cidrGuard.js';
import { discoverNetworkInterfaces } from '../src/services/networkInspector.js';

function httpsJson(url, { method = 'GET', headers = {}, body = undefined } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const payload = body !== undefined ? JSON.stringify(body) : null;
    const req = https.request(
      {
        hostname: u.hostname,
        port: u.port,
        path: u.pathname + u.search,
        method,
        agent: false,
        rejectUnauthorized: false,
        headers: {
          Host: u.host,
          Connection: 'close',
          ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
          ...headers
        }
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = {};
          try {
            json = JSON.parse(text);
          } catch {
            json = { raw: text };
          }
          resolve({ status: res.statusCode, headers: res.headers, body: json });
        });
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function getFreePort(host = '127.0.0.1') {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen({ host, port: 0, exclusive: true }, () => {
      const p = srv.address().port;
      srv.close(() => resolve(p));
    });
  });
}

test('HTTPS Access Modes (LOCAL_ONLY, BOTH, LAN_ONLY), Port Conflicts, Invalid IPs, CIDR Policy & Automatic Rollback', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lci-mgmt-net-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const projectDir = path.join(root, 'project');
  const etcDir = path.join(root, 'etc');
  const varDir = path.join(root, 'var');
  fs.mkdirSync(projectDir, { recursive: true });

  // 1. Test CIDR & Firewall Source Guard logic directly
  assert.equal(evaluateClientAccess('8.8.8.8', { accessMode: 'BOTH' }).allowed, false, 'Public Internet IP must always be rejected');
  assert.equal(
    evaluateClientAccess('10.50.1.9', { accessMode: 'BOTH', allowedCidrs: ['192.168.204.0/24'] }).allowed,
    false,
    'Private IP outside allowed_cidrs must be rejected'
  );
  assert.equal(
    evaluateClientAccess('192.168.204.25', { accessMode: 'BOTH', allowedCidrs: ['192.168.204.0/24'] }).allowed,
    true
  );
  assert.equal(
    evaluateClientAccess('192.168.204.25', { accessMode: 'LOCAL_ONLY', allowedCidrs: ['192.168.204.0/24'] }).allowed,
    false,
    'LAN IP must be rejected when accessMode is LOCAL_ONLY'
  );

  // 2. Generate real Management Root CA & SAN TLS certificate
  const interfaces = await discoverNetworkInterfaces();
  const hostLanNic = interfaces.find((n) => n.active && n.addresses.some((a) => a.private_lan));
  const hostLanIp = hostLanNic?.addresses.find((a) => a.private_lan)?.ip || '';

  await ensureMgmtTlsCerts({ etcDir, lanIp: hostLanIp });

  const initialPort = await getFreePort('127.0.0.1');
  const basePriv = createPrivDispatcher({ projectDir, etcDir, varDir });
  // Intercept firewall.apply in unprivileged test process while keeping real TLS & config operations
  const testPriv = async (callObj) => {
    if (callObj.action === 'firewall.apply' || callObj.action === 'firewall.status') {
      return { ufw_installed: true, ufw_active: false, managed_ufw_rules: [], docker_user_chain_active: false };
    }
    return basePriv(callObj);
  };

  const ctx = createManagementAgentContext({
    projectDir,
    etcDir,
    varDir,
    initialConfig: { mgmt_port: initialPort, access_mode: 'LOCAL_ONLY' },
    bootstrapAdminUsername: 'net_admin',
    bootstrapAdminPassword: 'StrongNetAdminPass#2026!',
    mustChangePassword: false,
    directPrivDispatcher: testPriv,
    defaultRollbackTimeoutMs: 900
  });

  const started = await ctx.start();
  t.after(() => ctx.stop());
  const localUrl = `https://127.0.0.1:${initialPort}`;
  assert.equal(started.access_mode, 'LOCAL_ONLY');

  // 3. Verify plain HTTP visit to HTTPS port returns friendly 308 redirect to https://
  const plainRedirect = await fetch(`http://127.0.0.1:${initialPort}/overview`, { redirect: 'manual' });
  assert.equal(plainRedirect.status, 308);
  assert.match(plainRedirect.headers.get('location') || '', /^https:\/\//);

  // Authenticate over HTTPS
  const login = await httpsJson(`${localUrl}/api/mgmt/v1/auth/login`, {
    method: 'POST',
    body: { username: 'net_admin', password: 'StrongNetAdminPass#2026!' }
  });
  assert.equal(login.status, 200);
  const cookie = login.headers['set-cookie'][0].split(';')[0];
  const csrf = login.body.csrfToken;
  const authHeaders = { Cookie: cookie, 'X-Mgmt-CSRF': csrf };

  // 4. Reject invalid, wildcard, and public Internet IPv4 selections
  for (const badIp of ['999.1.1.1', '0.0.0.0', '8.8.8.8', '192.168.253.252']) {
    const res = await httpsJson(`${localUrl}/api/mgmt/v1/network/validate`, {
      method: 'POST',
      headers: authHeaders,
      body: { access_mode: 'BOTH', lan_ip: badIp, mgmt_port: initialPort }
    });
    assert.equal(res.status, 400, `Expected 400 for invalid/unowned IP ${badIp}`);
  }

  // 5. Detect real TCP port conflict
  const occupiedSrv = net.createServer();
  const occupiedPort = await new Promise((resolve) => {
    occupiedSrv.listen({ host: '127.0.0.1', port: 0, exclusive: true }, () => resolve(occupiedSrv.address().port));
  });
  t.after(() => occupiedSrv.close());

  const conflictRes = await httpsJson(`${localUrl}/api/mgmt/v1/network/validate`, {
    method: 'POST',
    headers: authHeaders,
    body: { access_mode: 'LOCAL_ONLY', mgmt_port: occupiedPort }
  });
  assert.equal(conflictRes.status, 400);
  assert.match(conflictRes.body.message, /conflict|in use|bound/i);

  // 6. Test live switching to BOTH and LAN_ONLY when host has an active private LAN IPv4
  if (hostLanIp && hostLanNic) {
    const applyBoth = await httpsJson(`${localUrl}/api/mgmt/v1/network/apply`, {
      method: 'POST',
      headers: authHeaders,
      body: {
        access_mode: 'BOTH',
        lan_interface: hostLanNic.name,
        lan_ip: hostLanIp,
        mgmt_port: initialPort,
        rollback_timeout_ms: 5000
      }
    });
    assert.equal(applyBoth.status, 202);
    assert.equal(applyBoth.body.management.listeners.length, 2);

    // Reachable on BOTH 127.0.0.1 AND LAN IP simultaneously!
    const hLocal = await httpsJson(`https://127.0.0.1:${initialPort}/api/mgmt/v1/health`);
    const hLan = await httpsJson(`https://${hostLanIp}:${initialPort}/api/mgmt/v1/health`);
    assert.equal(hLocal.status, 200);
    assert.equal(hLan.status, 200);

    const confirmBoth = await httpsJson(`${localUrl}/api/mgmt/v1/network/confirm`, {
      method: 'POST',
      headers: authHeaders
    });
    assert.equal(confirmBoth.status, 200);

    // Switch to LAN_ONLY -> reachable on LAN IP, loopback unbound -> confirm from LAN IP -> switch back to LOCAL_ONLY
    const applyLanOnly = await httpsJson(`https://${hostLanIp}:${initialPort}/api/mgmt/v1/network/apply`, {
      method: 'POST',
      headers: authHeaders,
      body: {
        access_mode: 'LAN_ONLY',
        lan_interface: hostLanNic.name,
        lan_ip: hostLanIp,
        mgmt_port: initialPort,
        rollback_timeout_ms: 5000
      }
    });
    assert.equal(applyLanOnly.status, 202);
    assert.equal(applyLanOnly.body.management.listeners.length, 1);
    assert.equal(applyLanOnly.body.management.listeners[0].host, hostLanIp);

    const confirmLan = await httpsJson(`https://${hostLanIp}:${initialPort}/api/mgmt/v1/network/confirm`, {
      method: 'POST',
      headers: authHeaders
    });
    assert.equal(confirmLan.status, 200);

    // Switch back to LOCAL_ONLY and confirm
    const backLocal = await httpsJson(`https://${hostLanIp}:${initialPort}/api/mgmt/v1/network/apply`, {
      method: 'POST',
      headers: authHeaders,
      body: { access_mode: 'LOCAL_ONLY', mgmt_port: initialPort, rollback_timeout_ms: 5000 }
    });
    assert.equal(backLocal.status, 202);
    const confirmLocal = await httpsJson(`${localUrl}/api/mgmt/v1/network/confirm`, {
      method: 'POST',
      headers: authHeaders
    });
    assert.equal(confirmLocal.status, 200);
  }

  // 7. Test unconfirmed network port change -> automatic Dead-Man Rollback restores original port!
  const tempNewPort = await getFreePort('127.0.0.1');
  const unconfirmedApply = await httpsJson(`${localUrl}/api/mgmt/v1/network/apply`, {
    method: 'POST',
    headers: authHeaders,
    body: { access_mode: 'LOCAL_ONLY', mgmt_port: tempNewPort, rollback_timeout_ms: 700 }
  });
  assert.equal(unconfirmedApply.status, 202);
  // New port works during confirmation window
  const duringWindow = await httpsJson(`https://127.0.0.1:${tempNewPort}/api/mgmt/v1/health`);
  assert.equal(duringWindow.status, 200);

  // Do NOT confirm -> wait for watchdog expiry
  await new Promise((r) => setTimeout(r, 1100));

  // Original port is automatically restored!
  const restoredHealth = await httpsJson(`${localUrl}/api/mgmt/v1/health`);
  assert.equal(restoredHealth.status, 200);
  assert.equal(restoredHealth.body.access_mode, 'LOCAL_ONLY');
});

test('Safe Recovery Mode after Reboot when configured LAN IP is absent (EADDRNOTAVAIL)', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lci-mgmt-reboot-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const etcDir = path.join(root, 'etc');
  const varDir = path.join(root, 'var');
  const projectDir = path.join(root, 'project');
  fs.mkdirSync(projectDir, { recursive: true });
  await ensureMgmtTlsCerts({ etcDir });

  const port = await getFreePort('127.0.0.1');
  const ctx = createManagementAgentContext({
    projectDir,
    etcDir,
    varDir,
    // Simulate reboot where DHCP changed and saved LAN IP 192.168.253.251 no longer exists on host
    initialConfig: { access_mode: 'LAN_ONLY', lan_ip: '192.168.253.251', mgmt_port: port },
    bootstrapAdminUsername: 'rec_admin',
    bootstrapAdminPassword: 'RecoveryAdminPassword#2026!',
    directPrivDispatcher: createPrivDispatcher({ projectDir, etcDir, varDir })
  });

  const bootStatus = await ctx.start();
  t.after(() => ctx.stop());

  assert.equal(bootStatus.degraded_recovery, true, 'Agent must enter Safe Recovery Mode instead of crashing');
  assert.equal(bootStatus.listeners[0].host, '127.0.0.1');
  const health = await httpsJson(`https://127.0.0.1:${port}/api/mgmt/v1/health`);
  assert.equal(health.status, 200);
  assert.equal(health.body.degraded_recovery, true);
});
