import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createManagementAgentContext } from '../src/server.js';
import { createPrivDispatcher } from '../src/privd/dispatcher.js';
import { defaultAgentConfig } from '../src/privd/opsConfig.js';

function createSandbox() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lci-mgmt-unit-'));
  const projectDir = path.join(root, 'project');
  const etcDir = path.join(root, 'etc');
  const varDir = path.join(root, 'var');
  const logDir = path.join(root, 'log');
  fs.mkdirSync(path.join(projectDir, 'mosquitto'), { recursive: true });
  fs.writeFileSync(
    path.join(projectDir, '.env'),
    'NODE_ENV=production\nFRONTEND_BIND_IP=127.0.0.1\nFRONTEND_PORT=80\nMQTT_BIND_IP=127.0.0.1\nMQTT_PORT=1883\nLCI_BOOTSTRAP_ADMIN_USERNAME=sfm_admin\nLCI_BOOTSTRAP_ADMIN_PASSWORD=VeryStrongBootstrapSecret_2026_Abc!\nMQTT_PASSWORD=VeryStrongMqttSecretValue_2026_Xyz!\n',
    { mode: 0o600 }
  );
  return { root, projectDir, etcDir, varDir, logDir };
}

test('Management Agent Auth, Session Security, CSRF, Lockout & Tamper-Evident Audit Chain', async (t) => {
  const sb = createSandbox();
  t.after(() => fs.rmSync(sb.root, { recursive: true, force: true }));

  // Verify LOCAL_ONLY initial default
  assert.equal(defaultAgentConfig(sb.projectDir).access_mode, 'LOCAL_ONLY');

  const directPriv = createPrivDispatcher(sb);
  const ctx = createManagementAgentContext({
    projectDir: sb.projectDir,
    etcDir: sb.etcDir,
    varDir: sb.varDir,
    allowPlainHttpTest: true,
    initialConfig: { mgmt_port: 0, access_mode: 'LOCAL_ONLY' },
    bootstrapAdminUsername: 'mgmt_admin',
    bootstrapAdminPassword: 'InitialBootstrapPass#2026',
    mustChangePassword: true,
    directPrivDispatcher: directPriv
  });

  const status = await ctx.start();
  t.after(() => ctx.stop());
  const baseUrl = status.urls[0];
  assert.equal(status.access_mode, 'LOCAL_ONLY');
  assert.equal(status.listeners.length, 1);
  assert.equal(status.listeners[0].host, '127.0.0.1');

  // 1. Unauthorized administrative requests rejected with 401
  const unauthRes = await fetch(`${baseUrl}/api/mgmt/v1/overview`);
  assert.equal(unauthRes.status, 401);

  const unauthMut = await fetch(`${baseUrl}/api/mgmt/v1/services/backend/restart`, { method: 'POST' });
  assert.equal(unauthMut.status, 401);

  // 2. Sign in with bootstrap credentials -> verify HttpOnly + SameSite=Strict cookie & must_change_password gate
  const loginRes = await fetch(`${baseUrl}/api/mgmt/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'mgmt_admin', password: 'InitialBootstrapPass#2026' })
  });
  assert.equal(loginRes.status, 200);
  const setCookie = loginRes.headers.get('set-cookie') || '';
  assert.match(setCookie, /HttpOnly/i);
  assert.match(setCookie, /SameSite=Strict/i);
  const cookiePair = setCookie.split(';')[0];
  const loginBody = await loginRes.json();
  assert.equal(loginBody.user.must_change_password, true);
  const csrf = loginBody.csrfToken;

  // 3. Missing CSRF rejected (403)
  const noCsrfRes = await fetch(`${baseUrl}/api/mgmt/v1/auth/password`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookiePair },
    body: JSON.stringify({ currentPassword: 'InitialBootstrapPass#2026', newPassword: 'RotatedStrongPassword#2026!' })
  });
  assert.equal(noCsrfRes.status, 403);

  // 4. Cross-origin Origin header rejected (403)
  const badOriginRes = await fetch(`${baseUrl}/api/mgmt/v1/auth/password`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Cookie: cookiePair,
      'X-Mgmt-CSRF': csrf,
      Origin: 'https://evil.example.com'
    },
    body: JSON.stringify({ currentPassword: 'InitialBootstrapPass#2026', newPassword: 'RotatedStrongPassword#2026!' })
  });
  assert.equal(badOriginRes.status, 403);

  // 5. Administrative mutation blocked while must_change_password === true
  const blockedMut = await fetch(`${baseUrl}/api/mgmt/v1/security/policy`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Cookie: cookiePair, 'X-Mgmt-CSRF': csrf },
    body: JSON.stringify({ allowed_cidrs: ['192.168.0.0/16'] })
  });
  assert.equal(blockedMut.status, 403);
  assert.equal((await blockedMut.json()).error, 'PASSWORD_CHANGE_REQUIRED');

  // 6. Rotate password cleanly & verify secrets are redacted in /api/mgmt/v1/settings
  const rotRes = await fetch(`${baseUrl}/api/mgmt/v1/auth/password`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookiePair, 'X-Mgmt-CSRF': csrf },
    body: JSON.stringify({ currentPassword: 'InitialBootstrapPass#2026', newPassword: 'RotatedStrongPassword#2026!' })
  });
  assert.equal(rotRes.status, 200);

  const settingsRes = await fetch(`${baseUrl}/api/mgmt/v1/settings`, {
    headers: { Cookie: cookiePair }
  });
  assert.equal(settingsRes.status, 200);
  const settingsRawText = await settingsRes.text();
  assert.equal(settingsRawText.includes('VeryStrongBootstrapSecret_2026_Abc!'), false, 'Plaintext bootstrap secret must never be returned');
  assert.equal(settingsRawText.includes('VeryStrongMqttSecretValue_2026_Xyz!'), false, 'Plaintext MQTT password must never be returned');

  // 7. Verify SHA-256 tamper-evident audit chain
  const auditRes = await fetch(`${baseUrl}/api/mgmt/v1/security/audit`, { headers: { Cookie: cookiePair } });
  const auditJson = await auditRes.json();
  assert.equal(auditJson.chain_integrity.ok, true);
  assert.ok(auditJson.chain_integrity.checked >= 3);

  // 8. Verify brute-force lockout after 5 failed login attempts
  for (let i = 0; i < 5; i += 1) {
    const r = await fetch(`${baseUrl}/api/mgmt/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'mgmt_admin', password: 'WrongPassword123!' })
    });
    assert.equal(r.status, 401);
  }
  const lockedRes = await fetch(`${baseUrl}/api/mgmt/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'mgmt_admin', password: 'RotatedStrongPassword#2026!' })
  });
  assert.equal(lockedRes.status, 429);

  // 9. Logout revokes session immediately
  const logoutRes = await fetch(`${baseUrl}/api/mgmt/v1/auth/logout`, {
    method: 'POST',
    headers: { Cookie: cookiePair, 'X-Mgmt-CSRF': csrf }
  });
  assert.equal(logoutRes.status, 200);
  const postLogout = await fetch(`${baseUrl}/api/mgmt/v1/auth/session`, { headers: { Cookie: cookiePair } });
  assert.equal(postLogout.status, 401);

  // 10. Tampering with an audit row breaks verifyAuditChain()
  ctx.db.db.prepare("UPDATE mgmt_audit_log SET actor = 'tampered' WHERE id = 1").run();
  const broken = ctx.db.verifyAuditChain();
  assert.equal(broken.ok, false);
  assert.equal(broken.brokenAtId, 1);
});
