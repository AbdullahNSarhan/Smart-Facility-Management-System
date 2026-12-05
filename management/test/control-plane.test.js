import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createManagementAgentContext } from '../src/server.js';
import { hashPassword } from '../src/security/auth.js';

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

async function loginSession(baseUrl, username, password) {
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

test('Control Plane M1: migration 002, live control-plane APIs, and RBAC role enforcement', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lci-mgmt-cp-'));
  const port = await getFreePort();
  const ctx = createManagementAgentContext({
    projectDir: root,
    etcDir: path.join(root, 'etc'),
    varDir: path.join(root, 'var'),
    allowPlainHttpTest: true,
    initialConfig: { mgmt_port: port, access_mode: 'LOCAL_ONLY' },
    bootstrapAdminUsername: 'mgmt_admin',
    bootstrapAdminPassword: 'ControlPlaneSecret#2026!',
    mustChangePassword: false,
    directPrivDispatcher: async (callObj) => {
      if (callObj.action === 'docker.status') {
        return {
          docker_installed: true,
          daemon_running: true,
          containers_running: 3,
          services: [
            { service: 'frontend_dashboard', container_name: 'lci_frontend', image: 'nginx:1.27-alpine', running: true, health: 'running', ports: ['127.0.0.1:80->80/tcp'] },
            { service: 'backend', container_name: 'lci_backend', image: 'lci-sfm-backend:2.0.0-rc.1', running: true, health: 'healthy', ports: [] },
            { service: 'mqtt-service', container_name: 'lci_mqtt_broker', image: 'eclipse-mosquitto:2.0', running: true, health: 'running', ports: ['127.0.0.1:1883->1883/tcp'] }
          ]
        };
      }
      if (callObj.action === 'docker.backendHealth') {
        return { ok: true, ready: { httpStatus: 200, body: { sqlite: { ok: true } } } };
      }
      if (callObj.action === 'firewall.status') {
        return { ufw_installed: true, ufw_active: true, managed_ufw_rules: [] };
      }
      return { ok: true };
    }
  });

  try {
    // Seed a read-only auditor account directly to test RBAC enforcement
    const now = new Date().toISOString();
    ctx.db.db
      .prepare(
        `INSERT INTO mgmt_admins (username, password_hash, role, must_change_password, enabled, created_at, updated_at)
         VALUES (?, ?, 'auditor', 0, 1, ?, ?)`
      )
      .run('mgmt_auditor', hashPassword('AuditorSecret#2026!'), now, now);

    await ctx.start();
    const baseUrl = `http://127.0.0.1:${port}`;
    const admin = await loginSession(baseUrl, 'mgmt_admin', 'ControlPlaneSecret#2026!');
    const auditor = await loginSession(baseUrl, 'mgmt_auditor', 'AuditorSecret#2026!');

    // 1. Deployment Profiles (5 seeded built-in profiles including offline-airgap)
    const profRes = await fetch(`${baseUrl}/api/mgmt/v1/profiles`, { headers: { Cookie: admin.cookie } });
    assert.equal(profRes.status, 200);
    const profBody = await profRes.json();
    assert.equal(profBody.ok, true);
    assert.equal(profBody.profiles.length, 5);
    assert.ok(profBody.profiles.some((p) => p.profile_id === 'standard-sfm'));
    assert.ok(profBody.profiles.some((p) => p.profile_id === 'offline-airgap'));

    // 2. Server Configuration
    const srvRes = await fetch(`${baseUrl}/api/mgmt/v1/server/config`, { headers: { Cookie: admin.cookie } });
    assert.equal(srvRes.status, 200);
    const srvBody = await srvRes.json();
    assert.ok(srvBody.server.hostname);
    assert.ok(srvBody.server.cpu_count >= 1);

    // 3. Components (2 native + 3 docker + 1 sqlite = 6)
    const compRes = await fetch(`${baseUrl}/api/mgmt/v1/components`, { headers: { Cookie: admin.cookie } });
    assert.equal(compRes.status, 200);
    const compBody = await compRes.json();
    assert.equal(compBody.components.length, 6);
    assert.equal(compBody.docker_daemon_running, true);

    // 4. Jobs, Nodes, Adapters, Releases, Maintenance Health
    for (const ep of ['/api/mgmt/v1/jobs', '/api/mgmt/v1/nodes', '/api/mgmt/v1/adapters', '/api/mgmt/v1/releases', '/api/mgmt/v1/maintenance/health']) {
      const r = await fetch(`${baseUrl}${ep}`, { headers: { Cookie: admin.cookie } });
      assert.equal(r.status, 200, `Expected 200 for ${ep}`);
      const j = await r.json();
      assert.equal(j.ok, true);
    }

    // 5. RBAC Enforcement: auditor blocked from POST /api/mgmt/v1/maintenance/verify-audit (403 FORBIDDEN_ROLE)
    const forbiddenRes = await fetch(`${baseUrl}/api/mgmt/v1/maintenance/verify-audit`, {
      method: 'POST',
      headers: {
        Cookie: auditor.cookie,
        Origin: baseUrl,
        'X-Mgmt-CSRF': auditor.csrfToken
      }
    });
    assert.equal(forbiddenRes.status, 403);
    const forbiddenBody = await forbiddenRes.json();
    assert.equal(forbiddenBody.error, 'FORBIDDEN_ROLE');

    // 6. Admin succeeds on POST /api/mgmt/v1/maintenance/verify-audit
    const okRes = await fetch(`${baseUrl}/api/mgmt/v1/maintenance/verify-audit`, {
      method: 'POST',
      headers: {
        Cookie: admin.cookie,
        Origin: baseUrl,
        'X-Mgmt-CSRF': admin.csrfToken
      }
    });
    assert.equal(okRes.status, 200);
    const okBody = await okRes.json();
    assert.equal(okBody.audit.ok, true);
  } finally {
    await ctx.stop();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
