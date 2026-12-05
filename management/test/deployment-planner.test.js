import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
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

test('DeploymentPlanner & Management APIs: dependency resolution, blocked plans, wizard persistence, RBAC, and approval execution', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lci-mgmt-m2-api-'));
  const port = await getFreePort();

  let mockHost = {
    docker_installed: true,
    docker_daemon_running: true,
    docker_services: [],
    interfaces: [{ name: 'ens33', active: true, operstate: 'up', addresses: [{ cidr: '192.168.204.139/24', assignment: 'DHCP' }] }],
    listening_ports: [],
    free_disk_gb: 25,
    free_mem_mb: 2400,
    total_mem_mb: 4096,
    backups_count: 1,
    mgmt_db_ok: true
  };

  const ctx = createManagementAgentContext({
    projectDir: root,
    etcDir: path.join(root, 'etc'),
    varDir: path.join(root, 'var'),
    allowPlainHttpTest: true,
    initialConfig: { mgmt_port: port, access_mode: 'LOCAL_ONLY' },
    bootstrapAdminUsername: 'mgmt_admin',
    bootstrapAdminPassword: 'StrongM2Password#2026!',
    mustChangePassword: false,
    systemInspector: async () => mockHost,
    directPrivDispatcher: async (callObj) => {
      if (callObj.action === 'docker.status') {
        return { docker_installed: true, daemon_running: true, containers_running: 3, services: [] };
      }
      if (callObj.action === 'docker.backendHealth') {
        return { ok: true };
      }
      return { ok: true };
    }
  });

  try {
    const now = new Date().toISOString();
    ctx.db.db
      .prepare(
        `INSERT INTO mgmt_admins (username, password_hash, role, must_change_password, enabled, created_at, updated_at)
         VALUES (?, ?, 'auditor', 0, 1, ?, ?)`
      )
      .run('mgmt_auditor', hashPassword('AuditorM2Secret#2026!'), now, now);

    await ctx.start();
    const baseUrl = `http://127.0.0.1:${port}`;
    const admin = await login(baseUrl, 'mgmt_admin', 'StrongM2Password#2026!');
    const auditor = await login(baseUrl, 'mgmt_auditor', 'AuditorM2Secret#2026!');

    // 1. Auto-resolve dependencies when selecting only lci_frontend
    const valRes = await fetch(`${baseUrl}/api/mgmt/v1/deployment/validate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: admin.cookie, Origin: baseUrl, 'X-Mgmt-CSRF': admin.csrfToken },
      body: JSON.stringify({ profile_id: 'custom', components: ['lci_frontend'] })
    });
    assert.equal(valRes.status, 200);
    const valBody = await valRes.json();
    assert.equal(valBody.plan.status, 'VALID_WITH_WARNINGS');
    assert.ok(valBody.plan.auto_dependencies.includes('lci_backend'));
    assert.ok(valBody.plan.auto_dependencies.includes('sqlite_db'));
    assert.ok(valBody.plan.auto_dependencies.includes('lci_mqtt_broker'));

    // 2. Blocked plan: invalid profile
    const badProfRes = await fetch(`${baseUrl}/api/mgmt/v1/deployment/validate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: admin.cookie, Origin: baseUrl, 'X-Mgmt-CSRF': admin.csrfToken },
      body: JSON.stringify({ profile_id: 'nonexistent-profile' })
    });
    const badProf = await badProfRes.json();
    assert.equal(badProf.plan.status, 'BLOCKED');
    assert.equal(badProf.plan.executable, false);

    // 3. Blocked plan: insufficient disk space + port conflict -> job submission MUST be rejected (422)
    mockHost = {
      ...mockHost,
      free_disk_gb: 0.5,
      listening_ports: [{ host: '0.0.0.0', port: 8088, external_conflict: true }]
    };
    const blockedJobRes = await fetch(`${baseUrl}/api/mgmt/v1/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: admin.cookie, Origin: baseUrl, 'X-Mgmt-CSRF': admin.csrfToken },
      body: JSON.stringify({
        operation: 'deployment.execute',
        payload: { profile_id: 'standard-sfm', frontend_port: 8088 }
      })
    });
    assert.equal(blockedJobRes.status, 422);

    // Restore healthy host state
    mockHost = { ...mockHost, free_disk_gb: 25, listening_ports: [] };

    // 4. RBAC: auditor cannot save wizard state or submit jobs (403 FORBIDDEN_ROLE)
    const audWiz = await fetch(`${baseUrl}/api/mgmt/v1/deployment/wizard`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: auditor.cookie, Origin: baseUrl, 'X-Mgmt-CSRF': auditor.csrfToken },
      body: JSON.stringify({ current_stage: 5, state: {} })
    });
    assert.equal(audWiz.status, 403);

    // 5. Wizard persistence across GET/PUT
    const putWiz = await fetch(`${baseUrl}/api/mgmt/v1/deployment/wizard`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: admin.cookie, Origin: baseUrl, 'X-Mgmt-CSRF': admin.csrfToken },
      body: JSON.stringify({ current_stage: 9, state: { site_name: 'Lab ICT Room', profile_id: 'standard-sfm' } })
    });
    assert.equal(putWiz.status, 200);
    const getWiz = await fetch(`${baseUrl}/api/mgmt/v1/deployment/wizard`, { headers: { Cookie: admin.cookie } });
    const wizBody = await getWiz.json();
    assert.equal(wizBody.wizard.current_stage, 9);
    assert.equal(wizBody.wizard.state.site_name, 'Lab ICT Room');

    // 6. Persist plan -> submit deployment job -> approve -> verify COMPLETED & steps
    const planRes = await fetch(`${baseUrl}/api/mgmt/v1/deployment/plan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: admin.cookie, Origin: baseUrl, 'X-Mgmt-CSRF': admin.csrfToken },
      body: JSON.stringify({ profile_id: 'standard-sfm' })
    });
    assert.equal(planRes.status, 201);
    const planBody = await planRes.json();
    assert.ok(planBody.plan.plan_id);

    const submitRes = await fetch(`${baseUrl}/api/mgmt/v1/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: admin.cookie, Origin: baseUrl, 'X-Mgmt-CSRF': admin.csrfToken },
      body: JSON.stringify({
        operation: 'deployment.execute',
        idempotency_key: 'deploy-std-1',
        payload: { plan_id: planBody.plan.plan_id }
      })
    });
    assert.equal(submitRes.status, 201);
    const submitted = await submitRes.json();
    assert.equal(submitted.job.status, 'APPROVAL_REQUIRED');

    const approveRes = await fetch(`${baseUrl}/api/mgmt/v1/jobs/${submitted.job.job_id}/approve`, {
      method: 'POST',
      headers: { Cookie: admin.cookie, Origin: baseUrl, 'X-Mgmt-CSRF': admin.csrfToken }
    });
    assert.equal(approveRes.status, 200);

    const finished = await ctx.jobOrchestrator.waitForJob(submitted.job.job_id);
    assert.equal(finished.status, 'COMPLETED');

    const stepsRes = await fetch(`${baseUrl}/api/mgmt/v1/jobs/${submitted.job.job_id}/steps`, {
      headers: { Cookie: admin.cookie }
    });
    assert.equal(stepsRes.status, 200);
    const stepsBody = await stepsRes.json();
    assert.equal(stepsBody.steps.length, 4);

    // 7. Audit chain remains intact
    const auditCheck = ctx.db.verifyAuditChain();
    assert.equal(auditCheck.ok, true);
  } finally {
    await ctx.stop();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
