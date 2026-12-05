import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { MgmtDatabase } from '../src/db/mgmtDatabase.js';
import { DeploymentPlanner } from '../src/services/deploymentPlanner.js';
import { JobOrchestrator } from '../src/services/jobOrchestrator.js';
import {
  InvalidStateTransitionError,
  JOB_STATES,
  JobRepository,
  ResourceLockError
} from '../src/services/jobRepository.js';

function createTestHarness(dbPath) {
  const db = new MgmtDatabase(dbPath);
  const jobRepo = new JobRepository(db);
  const privClient = {
    call: async (action) => {
      if (action === 'docker.status') {
        return { docker_installed: true, daemon_running: true, services: [] };
      }
      if (action === 'docker.backendHealth') {
        return { ok: true };
      }
      return { ok: true };
    }
  };
  const planner = new DeploymentPlanner({
    db,
    jobRepo,
    privClient,
    getConfig: () => ({ access_mode: 'LOCAL_ONLY', mgmt_port: 9443 }),
    projectDir: path.dirname(dbPath),
    systemInspector: async () => ({
      docker_installed: true,
      docker_daemon_running: true,
      docker_services: [],
      interfaces: [],
      listening_ports: [],
      free_disk_gb: 25,
      free_mem_mb: 2048,
      total_mem_mb: 4096,
      backups_count: 1,
      mgmt_db_ok: true
    })
  });
  const orchestrator = new JobOrchestrator({
    db,
    jobRepo,
    deploymentPlanner: planner,
    privClient,
    maxConcurrent: 1,
    stepTimeoutMs: 5000
  });
  return { db, jobRepo, planner, orchestrator };
}

test('JobRepository: enforces legal transitions, rejects illegal transitions, deduplicates idempotency keys, and enforces resource locks', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lci-job-repo-'));
  const dbPath = path.join(root, 'mgmt.db');
  const { db, jobRepo } = createTestHarness(dbPath);
  try {
    const first = jobRepo.createJob({
      kind: 'deployment',
      operation: 'deployment.execute',
      title: 'Test Job',
      actor: 'mgmt_admin',
      idempotencyKey: 'idem-001',
      resourceKey: 'stack:lci-sfm'
    });
    assert.equal(first.deduplicated, false);

    // Duplicate idempotency key returns same job without creating a second row
    const dup = jobRepo.createJob({
      kind: 'deployment',
      operation: 'deployment.execute',
      title: 'Test Job Duplicate',
      actor: 'mgmt_admin',
      idempotencyKey: 'idem-001',
      resourceKey: 'stack:lci-sfm'
    });
    assert.equal(dup.deduplicated, true);
    assert.equal(dup.job.job_id, first.job.job_id);

    // Illegal jump PENDING -> COMPLETED must be rejected
    assert.throws(
      () => jobRepo.transitionState(first.job.job_id, JOB_STATES.COMPLETED),
      InvalidStateTransitionError
    );

    // Resource lock prevents second job from locking same resource
    const second = jobRepo.createJob({
      kind: 'deployment',
      operation: 'deployment.execute',
      title: 'Second Job',
      actor: 'mgmt_admin',
      resourceKey: 'stack:lci-sfm'
    });
    jobRepo.acquireLock('stack:lci-sfm', first.job.job_id);
    assert.throws(
      () => jobRepo.acquireLock('stack:lci-sfm', second.job.job_id),
      ResourceLockError
    );
    jobRepo.releaseLocksForJob(first.job.job_id);
    assert.equal(jobRepo.acquireLock('stack:lci-sfm', second.job.job_id), true);
  } finally {
    db.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('JobOrchestrator: approval gate, safe cancellation, rollback on failure, and retry limit enforcement', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lci-job-orch-'));
  const dbPath = path.join(root, 'mgmt.db');
  const { db, orchestrator } = createTestHarness(dbPath);
  try {
    // 1. Sensitive deployment job stops at APPROVAL_REQUIRED, then approves & completes
    const { job: depJob } = await orchestrator.submitJob({
      operation: 'deployment.execute',
      actor: 'mgmt_admin',
      payload: { profile_id: 'standard-sfm' }
    });
    assert.equal(depJob.status, JOB_STATES.APPROVAL_REQUIRED);

    orchestrator.approveJob(depJob.job_id, { actor: 'mgmt_admin' });
    const done = await orchestrator.waitForJob(depJob.job_id);
    assert.equal(done.status, JOB_STATES.COMPLETED);
    assert.equal(done.progress_pct, 100);
    assert.equal(done.steps.length, 4);

    // 2. Safe cancellation at APPROVAL_REQUIRED
    const { job: cancelMe } = await orchestrator.submitJob({
      operation: 'deployment.execute',
      actor: 'mgmt_admin',
      payload: { profile_id: 'minimal-mgmt' }
    });
    const cancelled = orchestrator.cancelJob(cancelMe.job_id, { actor: 'mgmt_admin' });
    assert.equal(cancelled.status, JOB_STATES.CANCELLED);

    // 3. Failure with automatic rollback -> ROLLED_BACK
    orchestrator.registerHandler('test.fail_rollback', {
      requiresApproval: false,
      rollbackSupported: true,
      steps: [
        {
          stage: JOB_STATES.APPLYING,
          title: 'Simulated failure',
          run: async () => {
            throw new Error('Simulated apply failure');
          }
        }
      ],
      rollback: async () => ({ restored: true })
    });
    const { job: failRb } = await orchestrator.submitJob({
      operation: 'test.fail_rollback',
      actor: 'mgmt_admin'
    });
    const rbResult = await orchestrator.waitForJob(failRb.job_id);
    assert.equal(rbResult.status, JOB_STATES.ROLLED_BACK);

    // 4. Failure without rollback -> RECOVERY_PENDING -> retry until maxRetries exceeded
    let attempts = 0;
    orchestrator.registerHandler('test.retry_limit', {
      requiresApproval: false,
      rollbackSupported: false,
      steps: [
        {
          stage: JOB_STATES.VALIDATING,
          title: 'Flaky validation',
          run: async () => {
            attempts += 1;
            throw new Error(`Transient error #${attempts}`);
          }
        }
      ]
    });
    const { job: flaky } = await orchestrator.submitJob({
      operation: 'test.retry_limit',
      actor: 'mgmt_admin',
      maxRetries: 1
    });
    const paused = await orchestrator.waitForJob(flaky.job_id);
    assert.equal(paused.status, JOB_STATES.RECOVERY_PENDING);

    orchestrator.retryJob(flaky.job_id, { actor: 'mgmt_admin' });
    const pausedAgain = await orchestrator.waitForJob(flaky.job_id);
    assert.equal(pausedAgain.status, JOB_STATES.RECOVERY_PENDING);
    assert.equal(pausedAgain.retry_count, 1);

    assert.throws(
      () => orchestrator.retryJob(flaky.job_id, { actor: 'mgmt_admin' }),
      /maximum retry limit/
    );
  } finally {
    await orchestrator.shutdown();
    db.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('JobOrchestrator: startup crash recovery auto-resumes safe jobs and halts ambiguous APPLYING jobs in RECOVERY_PENDING', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lci-job-recover-'));
  const dbPath = path.join(root, 'mgmt.db');

  // Phase 1: Simulate two unfinished jobs persisted before an abrupt process crash
  const h1 = createTestHarness(dbPath);
  const safeJob = h1.jobRepo.createJob({
    kind: 'maintenance',
    operation: 'maintenance.verify',
    title: 'Interrupted safe verification',
    actor: 'mgmt_admin'
  }).job;
  h1.jobRepo.transitionState(safeJob.job_id, JOB_STATES.VALIDATING, { progress_pct: 10 });

  const ambiguousJob = h1.jobRepo.createJob({
    kind: 'deployment',
    operation: 'deployment.execute',
    title: 'Interrupted mid-apply deployment',
    actor: 'mgmt_admin',
    resourceKey: 'stack:lci-sfm'
  }).job;
  h1.jobRepo.transitionState(ambiguousJob.job_id, JOB_STATES.VALIDATING);
  h1.jobRepo.transitionState(ambiguousJob.job_id, JOB_STATES.APPLYING, { progress_pct: 60 });
  h1.jobRepo.acquireLock('stack:lci-sfm', ambiguousJob.job_id);

  const approvalJob = h1.jobRepo.createJob({
    kind: 'deployment',
    operation: 'deployment.execute',
    title: 'Pending admin approval',
    actor: 'mgmt_admin'
  }).job;
  h1.jobRepo.transitionState(approvalJob.job_id, JOB_STATES.VALIDATING);
  h1.jobRepo.transitionState(approvalJob.job_id, JOB_STATES.PLANNING);
  h1.jobRepo.transitionState(approvalJob.job_id, JOB_STATES.APPROVAL_REQUIRED);

  // Close DB simulating abrupt restart
  h1.db.close();

  // Phase 2: Boot fresh Management Agent instance and invoke startup recovery
  const h2 = createTestHarness(dbPath);
  try {
    const recovery = h2.orchestrator.recoverOnStartup();
    assert.ok(recovery.auto_resumed.includes(safeJob.job_id));
    assert.ok(recovery.manual_recovery.includes(ambiguousJob.job_id));
    assert.ok(recovery.untouched_approval.includes(approvalJob.job_id));

    const resumedDone = await h2.orchestrator.waitForJob(safeJob.job_id);
    assert.equal(resumedDone.status, JOB_STATES.COMPLETED);

    const halted = h2.jobRepo.getJob(ambiguousJob.job_id);
    assert.equal(halted.status, JOB_STATES.RECOVERY_PENDING);
    assert.equal(halted.recovery_state, 'MANUAL_RECOVERY_REQUIRED');
    assert.match(halted.recovery_reason, /non-idempotent stage/i);

    const stillWaiting = h2.jobRepo.getJob(approvalJob.job_id);
    assert.equal(stillWaiting.status, JOB_STATES.APPROVAL_REQUIRED);
  } finally {
    await h2.orchestrator.shutdown();
    h2.db.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
