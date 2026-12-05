import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createManagementAgentContext } from '../src/server.js';
import { createPrivDispatcher } from '../src/privd/dispatcher.js';
import { execSafe } from '../src/privd/execSafe.js';
import { PrivClient } from '../src/services/privClient.js';

test('Restricted Privileged Helper (privd) Rejects Arbitrary Actions, Bad Paths, and Injection Arguments', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lci-mgmt-privd-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const sockPath = path.join(root, 'privd.sock');
  const dispatch = createPrivDispatcher({
    projectDir: root,
    etcDir: path.join(root, 'etc'),
    varDir: path.join(root, 'var'),
    logDir: path.join(root, 'log')
  });

  const srv = net.createServer((conn) => {
    let buf = '';
    conn.on('data', async (chunk) => {
      buf += chunk.toString('utf8');
      const nl = buf.indexOf('\n');
      if (nl === -1) return;
      const msg = JSON.parse(buf.slice(0, nl));
      try {
        const data = await dispatch({ action: msg.action, params: msg.params || {}, actor: 'test' });
        conn.end(JSON.stringify({ id: msg.id, ok: true, data }) + '\n');
      } catch (err) {
        conn.end(JSON.stringify({ id: msg.id, ok: false, statusCode: err.statusCode || 500, error: err.message }) + '\n');
      }
    });
  });

  await new Promise((r) => srv.listen(sockPath, r));
  t.after(() => srv.close());

  const client = new PrivClient({ socketPath: sockPath });

  // 1. Ping succeeds
  const ping = await client.call('health.ping');
  assert.equal(ping.ok, true);

  // 2. Arbitrary / unapproved actions are blocked
  await assert.rejects(() => client.call('shell.exec', { cmd: 'id' }), /Forbidden or unknown privileged operation/i);

  // 3. Invalid service targets / metacharacters blocked
  await assert.rejects(
    () => client.call('docker.lifecycle', { target: 'backend; whoami', action: 'restart' }),
    /Unsupported service target/i
  );
  await assert.rejects(
    () => client.call('docker.lifecycle', { target: 'backend', action: 'rm -rf' }),
    /Unsupported service action/i
  );

  // 4. Path traversal in backup ID or snapshot path blocked
  await assert.rejects(
    () => client.call('backup.verify', { backupId: '../../etc/passwd', filePath: '/etc/passwd' }),
    /Invalid backup_id/i
  );
  await assert.rejects(
    () => client.call('config.restoreEnvSnapshot', { snapshotPath: '/etc/passwd' }),
    /Invalid snapshot path/i
  );

  // 5. Non-allowlisted executable path blocked in execSafe
  await assert.rejects(() => execSafe('/tmp/untrusted-binary', []), /Blocked non-allowlisted executable path/i);
});

test('Management Agent Resilience When Backend, Frontend, or Docker Daemon Fails', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lci-mgmt-fault-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  let simulatedMode = 'DOCKER_DOWN';

  const faultDispatcher = async ({ action }) => {
    if (action === 'config.readAll') {
      return {
        agentConfig: { access_mode: 'LOCAL_ONLY', mgmt_port: 0, app_access_mode: 'LOCAL_ONLY' },
        appEnv: { exists: true, parsed: { FRONTEND_BIND_IP: '127.0.0.1', FRONTEND_PORT: '59999' } }
      };
    }
    if (action === 'docker.status') {
      if (simulatedMode === 'DOCKER_DOWN') {
        return {
          docker_installed: true,
          daemon_running: false,
          daemon_error: 'Cannot connect to the Docker daemon at unix:///var/run/docker.sock',
          services: []
        };
      }
      return {
        docker_installed: true,
        daemon_running: true,
        containers_running: 1,
        services: [
          { service: 'frontend_dashboard', container_name: 'lci_frontend', state: 'exited', running: false, health: 'stopped', ports: [] },
          { service: 'backend', container_name: 'lci_backend', state: 'exited', running: false, health: 'unhealthy', ports: [] },
          { service: 'mqtt-service', container_name: 'lci_mqtt_broker', state: 'running', running: true, health: 'running', ports: [] }
        ]
      };
    }
    if (action === 'docker.backendHealth') {
      return { ok: false, error: 'Container lci_backend is not running' };
    }
    if (action === 'docker.lifecycle') {
      throw new Error('Simulated docker compose restart failure: image pull/mount error');
    }
    return { ok: true };
  };

  const ctx = createManagementAgentContext({
    projectDir: root,
    etcDir: path.join(root, 'etc'),
    varDir: path.join(root, 'var'),
    allowPlainHttpTest: true,
    initialConfig: { mgmt_port: 0, access_mode: 'LOCAL_ONLY' },
    bootstrapAdminUsername: 'ops_admin',
    bootstrapAdminPassword: 'StrongOpsPassword#2026!',
    mustChangePassword: false,
    directPrivDispatcher: faultDispatcher
  });

  const st = await ctx.start();
  t.after(() => ctx.stop());
  const baseUrl = st.urls[0];

  const login = await fetch(`${baseUrl}/api/mgmt/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'ops_admin', password: 'StrongOpsPassword#2026!' })
  });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const { csrfToken } = await login.json();

  // Case A: Docker daemon unavailable -> Management Agent stays 200 OK and reports DOCKER_UNAVAILABLE
  const ovDockerDown = await fetch(`${baseUrl}/api/mgmt/v1/overview`, { headers: { Cookie: cookie } });
  assert.equal(ovDockerDown.status, 200);
  const ovDockerBody = await ovDockerDown.json();
  assert.equal(ovDockerBody.application.overall_state, 'DOCKER_UNAVAILABLE');

  // Case B: Docker up, but Application Backend & Frontend unavailable -> reports DEGRADED cleanly
  simulatedMode = 'APP_DOWN';
  const ovAppDown = await fetch(`${baseUrl}/api/mgmt/v1/overview`, { headers: { Cookie: cookie } });
  assert.equal(ovAppDown.status, 200);
  const ovAppBody = await ovAppDown.json();
  assert.equal(ovAppBody.application.overall_state, 'DEGRADED');
  assert.equal(ovAppBody.application.frontend_probe.reachable, false);
  assert.equal(ovAppBody.application.backend_probe.ok, false);

  // Case C: Service restart failure -> returns structured 502 error and audits failure without crashing agent
  const restartFail = await fetch(`${baseUrl}/api/mgmt/v1/services/backend/restart`, {
    method: 'POST',
    headers: { Cookie: cookie, 'X-Mgmt-CSRF': csrfToken }
  });
  assert.equal(restartFail.status, 502);
  const restartBody = await restartFail.json();
  assert.equal(restartBody.error, 'SERVICE_OPERATION_FAILED');

  // Agent remains healthy after service restart failure
  const healthAfter = await fetch(`${baseUrl}/api/mgmt/v1/health`);
  assert.equal(healthAfter.status, 200);
});
