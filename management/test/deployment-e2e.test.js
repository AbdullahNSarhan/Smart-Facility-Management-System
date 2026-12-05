import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { MgmtDatabase } from '../src/db/mgmtDatabase.js';
import { verifyDeploymentArtifacts } from '../src/privd/opsDocker.js';
import { DeploymentPlanner } from '../src/services/deploymentPlanner.js';
import { JobOrchestrator } from '../src/services/jobOrchestrator.js';
import { JOB_STATES, JobRepository } from '../src/services/jobRepository.js';

function createDeployHarness(root, { stackRunning = false, backendHealthy = true } = {}) {
  const db = new MgmtDatabase(path.join(root, 'mgmt.db'));
  const jobRepo = new JobRepository(db);
  const calls = [];
  let installedNow = stackRunning;

  const privClient = {
    call: async (action, params) => {
      calls.push({ action, params });
      if (action === 'docker.status') {
        const services = installedNow
          ? [
              { service: 'frontend_dashboard', container_name: 'lci_frontend', running: true },
              { service: 'backend', container_name: 'lci_backend', running: true, health: 'healthy' },
              { service: 'mqtt-service', container_name: 'lci_mqtt_broker', running: true }
            ]
          : [];
        return { docker_installed: true, daemon_running: true, services };
      }
      if (action === 'app.install') {
        installedNow = true;
        return { ok: true, offline: Boolean(params?.offline), output: 'Installed cleanly' };
      }
      if (action === 'tls.ensureApp') {
        return { ok: true };
      }
      if (action === 'backup.create') {
        return { ok: true, backup_id: 'bk_test_1', file_path: path.join(root, 'bk.tar.gz') };
      }
      if (action === 'docker.backendHealth') {
        return backendHealthy
          ? { ok: true, ready: { httpStatus: 200, body: { sqlite: { ok: true }, mqtt: { connected: true } } } }
          : { ok: false, error: 'Backend readiness probe failed' };
      }
      return { ok: true };
    }
  };

  const planner = new DeploymentPlanner({
    db,
    jobRepo,
    privClient,
    getConfig: () => ({ access_mode: 'LOCAL_ONLY', mgmt_port: 9443 }),
    projectDir: root,
    systemInspector: async () => ({
      docker_installed: true,
      docker_daemon_running: true,
      docker_services: stackRunning
        ? [
            { service: 'frontend_dashboard', container_name: 'lci_frontend', running: true },
            { service: 'backend', container_name: 'lci_backend', running: true },
            { service: 'mqtt-service', container_name: 'lci_mqtt_broker', running: true }
          ]
        : [],
      interfaces: [],
      listening_ports: [],
      free_disk_gb: 25,
      free_mem_mb: 2400,
      total_mem_mb: 5120,
      backups_count: 1,
      mgmt_db_ok: true
    })
  });

  const orchestrator = new JobOrchestrator({ db, jobRepo, deploymentPlanner: planner, privClient });
  return { db, jobRepo, orchestrator, calls };
}

test('Full GUI Deployment: fresh host invokes app.install + tls.ensureApp and verifies APP_READY', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lci-deploy-fresh-'));
  const { db, orchestrator, calls } = createDeployHarness(root, { stackRunning: false, backendHealthy: true });
  try {
    const { job } = await orchestrator.submitJob({
      operation: 'deployment.execute',
      actor: 'mgmt_admin',
      payload: { profile_id: 'full-facility' }
    });
    assert.equal(job.status, JOB_STATES.APPROVAL_REQUIRED);
    orchestrator.approveJob(job.job_id, { actor: 'mgmt_admin' });
    const done = await orchestrator.waitForJob(job.job_id);
    assert.equal(done.status, JOB_STATES.COMPLETED);
    assert.equal(done.result.APPLYING.mode, 'installed_online_stack');
    assert.equal(done.result.VERIFYING.app_ready, true);
    assert.ok(calls.some((c) => c.action === 'app.install' && c.params.offline === false));
    assert.ok(calls.some((c) => c.action === 'tls.ensureApp'));
  } finally {
    await orchestrator.shutdown();
    db.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Full GUI Deployment: offline-airgap profile invokes offline installer without internet dependency', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lci-deploy-offline-'));
  const { db, orchestrator, calls } = createDeployHarness(root, { stackRunning: false, backendHealthy: true });
  try {
    const { job } = await orchestrator.submitJob({
      operation: 'deployment.execute',
      actor: 'mgmt_admin',
      payload: { profile_id: 'offline-airgap' }
    });
    orchestrator.approveJob(job.job_id, { actor: 'mgmt_admin' });
    const done = await orchestrator.waitForJob(job.job_id);
    assert.equal(done.status, JOB_STATES.COMPLETED);
    assert.equal(done.result.APPLYING.mode, 'installed_offline_bundle');
    assert.ok(calls.some((c) => c.action === 'app.install' && c.params.offline === true));
  } finally {
    await orchestrator.shutdown();
    db.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Full GUI Deployment: existing healthy installation is preserved without destructive reinstallation', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lci-deploy-preserve-'));
  const { db, orchestrator, calls } = createDeployHarness(root, { stackRunning: true, backendHealthy: true });
  try {
    const { job } = await orchestrator.submitJob({
      operation: 'deployment.execute',
      actor: 'mgmt_admin',
      payload: { profile_id: 'standard-sfm' }
    });
    orchestrator.approveJob(job.job_id, { actor: 'mgmt_admin' });
    const done = await orchestrator.waitForJob(job.job_id);
    assert.equal(done.status, JOB_STATES.COMPLETED);
    assert.equal(done.result.APPLYING.mode, 'preserved_existing_stack');
    assert.equal(calls.some((c) => c.action === 'app.install'), false);
  } finally {
    await orchestrator.shutdown();
    db.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Full GUI Deployment: failed APP_READY verification triggers safe rollback', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lci-deploy-rollback-'));
  const { db, orchestrator } = createDeployHarness(root, { stackRunning: false, backendHealthy: false });
  try {
    const { job } = await orchestrator.submitJob({
      operation: 'deployment.execute',
      actor: 'mgmt_admin',
      payload: { profile_id: 'standard-sfm' }
    });
    orchestrator.approveJob(job.job_id, { actor: 'mgmt_admin' });
    const done = await orchestrator.waitForJob(job.job_id);
    assert.equal(done.status, JOB_STATES.ROLLED_BACK);
    assert.match(done.error_message, /Post-deployment verification failed/i);
  } finally {
    await orchestrator.shutdown();
    db.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Deployment Artifact Integrity: validates valid offline SHA256SUMS and rejects corrupted/missing bundles', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lci-bundle-verify-'));
  try {
    // 1. Missing required files -> rejected
    const missing = verifyDeploymentArtifacts({ projectDir: root, offline: true, bundleDir: root });
    assert.equal(missing.ok, false);
    assert.ok(missing.errors.some((e) => /SHA256SUMS/.test(e)));

    // 2. Valid offline bundle with matching SHA-256 checksums -> accepted
    const inst = '#!/usr/bin/env bash\necho ok\n';
    const comp = 'services:\n  backend: {}\n';
    fs.writeFileSync(path.join(root, 'install-offline.sh'), inst);
    fs.writeFileSync(path.join(root, 'docker-compose.yml'), comp);
    fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ version: '2.0.0-rc.1' }));
    const h1 = crypto.createHash('sha256').update(inst).digest('hex');
    const h2 = crypto.createHash('sha256').update(comp).digest('hex');
    fs.writeFileSync(path.join(root, 'SHA256SUMS'), `${h1}  install-offline.sh\n${h2}  docker-compose.yml\n`);

    const valid = verifyDeploymentArtifacts({ projectDir: root, offline: true, bundleDir: root });
    assert.equal(valid.ok, true);
    assert.equal(valid.pinned_version, '2.0.0-rc.1');
    assert.equal(valid.checksums_checked, 2);

    // 3. Tamper with install-offline.sh -> SHA-256 mismatch rejected before execution
    fs.writeFileSync(path.join(root, 'install-offline.sh'), '#!/usr/bin/env bash\necho tampered\n');
    const tampered = verifyDeploymentArtifacts({ projectDir: root, offline: true, bundleDir: root });
    assert.equal(tampered.ok, false);
    assert.ok(tampered.errors.some((e) => /SHA-256 mismatch/.test(e)));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
