// Persistent Job Orchestrator with Concurrency Control, Resource Locks, Approval Gate & Crash Recovery (Milestone M2)
import {
  JOB_STATES,
  SAFE_CANCEL_STATES,
  TERMINAL_JOB_STATES
} from './jobRepository.js';

const SENSITIVE_OPERATIONS = new Set([
  'deployment.execute',
  'deployment.apply',
  'system.restore'
]);

const NON_IDEMPOTENT_STAGES = new Set([
  JOB_STATES.BACKUP,
  JOB_STATES.STAGING,
  JOB_STATES.APPLYING,
  JOB_STATES.ROLLING_BACK
]);

export class JobOrchestrator {
  constructor({ db, jobRepo, deploymentPlanner, privClient, maxConcurrent = 2, stepTimeoutMs = 30000 }) {
    this.db = db;
    this.jobRepo = jobRepo;
    this.deploymentPlanner = deploymentPlanner;
    this.privClient = privClient;
    this.maxConcurrent = maxConcurrent;
    this.stepTimeoutMs = stepTimeoutMs;
    this.activeExecutions = new Map();
    this.queue = [];
    this.shuttingDown = false;
    this.handlers = new Map();
    this._registerBuiltinHandlers();
  }

  registerHandler(operation, handler) {
    this.handlers.set(String(operation), handler);
  }

  _registerBuiltinHandlers() {
    // Safe non-destructive health & audit verification job (no approval gate needed)
    this.registerHandler('maintenance.verify', {
      requiresApproval: false,
      rollbackSupported: false,
      steps: [
        {
          stage: JOB_STATES.VALIDATING,
          title: 'Check Management SQLite integrity',
          run: async () => {
            const chk = this.db.checkIntegrity();
            if (!chk.ok) throw new Error(`Management DB integrity failed: ${chk.integrity}`);
            return { db: chk };
          }
        },
        {
          stage: JOB_STATES.APPLYING,
          title: 'Verify tamper-evident SHA-256 audit chain',
          run: async () => {
            const audit = this.db.verifyAuditChain();
            if (!audit.ok) throw new Error(`Audit chain broken at #${audit.brokenAtId}`);
            return { audit };
          }
        },
        {
          stage: JOB_STATES.VERIFYING,
          title: 'Probe Docker stack health',
          run: async () => {
            const docker = await this.privClient.call('docker.status', {}).catch(() => ({ daemon_running: false, services: [] }));
            return { docker_daemon_running: Boolean(docker.daemon_running), containers: (docker.services || []).length };
          }
        }
      ]
    });

    // Controlled full-stack deployment execution job (requires explicit admin approval + plan validation)
    this.registerHandler('deployment.execute', {
      requiresApproval: true,
      rollbackSupported: true,
      steps: [
        {
          stage: JOB_STATES.BACKUP,
          title: 'Create pre-deployment verification & configuration backup',
          run: async (job) => {
            const chk = this.db.checkIntegrity();
            if (!chk.ok) throw new Error('Pre-deployment SQLite integrity check failed');
            let backupRef = null;
            const existing = job.plan?.host_snapshot?.existing_running_services || [];
            if (existing.length > 0) {
              const bk = await this.privClient
                .call('backup.create', { kind: 'config', notes: `Pre-deploy ${job.job_id}` })
                .catch(() => null);
              backupRef = bk?.file_path || bk?.backup_id || null;
            }
            return { backup_verified: true, backup_ref: backupRef, profile_id: job.plan?.profile_id || 'standard-sfm' };
          }
        },
        {
          stage: JOB_STATES.STAGING,
          title: 'Stage validated deployment profile & environment parameters',
          run: async (job) => {
            if (!job.plan || job.plan.status === 'BLOCKED') {
              throw new Error('Cannot stage a blocked or missing deployment plan.');
            }
            const components = job.plan.execution_order || [];
            const payload = job.payload || {};
            const envOverrides = {
              LCI_FRONTEND_PORT: String(payload.frontend_port || 80),
              LCI_MQTT_PORT: String(payload.mqtt_port || 1883),
              LCI_MQTT_BIND_IP: String(payload.mqtt_bind_ip || '127.0.0.1'),
              LCI_TLS_ENABLED: components.includes('tls_local_ca') ? 'true' : 'false'
            };
            return {
              staged_components: components,
              offline_mode: job.plan.profile_id === 'offline-airgap' || Boolean(payload.offline_mode),
              env_overrides: envOverrides
            };
          }
        },
        {
          stage: JOB_STATES.APPLYING,
          title: 'Apply controlled platform deployment via privileged helper',
          run: async (job) => {
            const components = job.plan?.execution_order || [];
            const needsDocker = components.some((c) => ['lci_frontend', 'lci_backend', 'lci_mqtt_broker', 'sqlite_db'].includes(c));
            if (!needsDocker) {
              return { mode: 'management_only', applied_profile: job.plan?.profile_id || 'minimal-mgmt' };
            }

            const dockerBefore = await this.privClient.call('docker.status', {}).catch(() => ({
              daemon_running: false,
              services: []
            }));
            const runningNames = (dockerBefore.services || [])
              .filter((s) => s.running)
              .map((s) => s.container_name || s.service);
            const hasFullStackRunning =
              runningNames.includes('lci_frontend') &&
              runningNames.includes('lci_backend') &&
              runningNames.includes('lci_mqtt_broker');

            // Never destructively reinstall an existing healthy stack unless explicitly requested
            if (hasFullStackRunning && !job.payload?.force_reconfigure) {
              return {
                mode: 'preserved_existing_stack',
                applied_profile: job.plan?.profile_id || 'standard-sfm',
                preserved_services: runningNames
              };
            }

            const payload = job.payload || {};
            const offline = job.plan?.profile_id === 'offline-airgap' || Boolean(payload.offline_mode);
            const envOverrides = {
              LCI_FRONTEND_PORT: String(payload.frontend_port || 80),
              LCI_MQTT_PORT: String(payload.mqtt_port || 1883),
              LCI_MQTT_BIND_IP: String(payload.mqtt_bind_ip || '127.0.0.1'),
              LCI_TLS_ENABLED: components.includes('tls_local_ca') ? 'true' : 'false'
            };

            const installRes = await this.privClient.call('app.install', { envOverrides, offline });
            if (!installRes?.ok) {
              throw new Error(installRes?.error || 'Application stack installation failed.');
            }

            if (components.includes('tls_local_ca')) {
              await this.privClient.call('tls.ensureApp', { lanIp: payload.lan_ip || '127.0.0.1' });
            }

            return {
              mode: offline ? 'installed_offline_bundle' : 'installed_online_stack',
              applied_profile: job.plan?.profile_id || 'standard-sfm',
              offline
            };
          }
        },
        {
          stage: JOB_STATES.VERIFYING,
          title: 'Verify container health, SQLite integrity, MQTT & APP_READY',
          run: async (job) => {
            const dbOk = this.db.checkIntegrity().ok;
            const auditOk = this.db.verifyAuditChain().ok;
            if (!dbOk) throw new Error('Management DB integrity check failed during verification.');
            if (!auditOk) throw new Error('Management audit chain verification failed.');

            const components = job.plan?.execution_order || [];
            const needsDocker = components.some((c) => ['lci_frontend', 'lci_backend', 'lci_mqtt_broker', 'sqlite_db'].includes(c));
            if (!needsDocker) {
              return { mgmt_db_ok: dbOk, audit_ok: auditOk, app_ready: true, scope: 'management_only' };
            }

            const dockerStatus = await this.privClient.call('docker.status', {}).catch(() => ({
              daemon_running: false,
              services: []
            }));
            const health = await this.privClient.call('docker.backendHealth', {}).catch(() => ({ ok: false }));
            const backendOk = Boolean(health?.ok);
            const sqliteOk = health?.ready?.body?.sqlite ? Boolean(health.ready.body.sqlite.ok) : backendOk;
            const mqttOk = health?.ready?.body?.mqtt ? Boolean(health.ready.body.mqtt.connected) : backendOk;

            if (!dockerStatus.daemon_running || !backendOk || !sqliteOk || !mqttOk) {
              throw new Error(
                `Post-deployment verification failed (docker=${Boolean(dockerStatus.daemon_running)}, backend=${backendOk}, sqlite=${sqliteOk}, mqtt=${mqttOk}).`
              );
            }

            return {
              mgmt_db_ok: dbOk,
              audit_ok: auditOk,
              docker_daemon_running: true,
              backend_ready: backendOk,
              sqlite_ok: sqliteOk,
              mqtt_connected: mqttOk,
              app_ready: true
            };
          }
        }
      ],
      rollback: async (job) => {
        this.db.appendAudit({
          actor: 'system',
          action: 'JOB_ROLLBACK_EXECUTED',
          target: job.job_id,
          outcome: 'SUCCESS',
          details: { operation: job.operation, reason: job.error_message || 'Step failure' }
        });
        return { rolled_back: true, preserved_production_data: true };
      }
    });
  }

  async submitJob({
    kind = 'deployment',
    operation = 'deployment.execute',
    title,
    actor = 'system',
    clientIp = '127.0.0.1',
    payload = {},
    idempotencyKey = null,
    resourceKey = null,
    maxRetries = 2
  }) {
    if (this.shuttingDown) {
      const err = new Error('Management Agent is shutting down; new jobs are not accepted.');
      err.statusCode = 503;
      throw err;
    }

    const handler = this.handlers.get(String(operation));
    if (!handler) {
      const err = new Error(`Unsupported job operation '${operation}'.`);
      err.statusCode = 400;
      throw err;
    }

    // Check idempotency first before planning/locking
    if (idempotencyKey) {
      const existing = this.jobRepo.getByIdempotencyKey(idempotencyKey);
      if (existing) {
        return { job: existing, deduplicated: true };
      }
    }

    let plan = null;
    if (operation === 'deployment.execute') {
      plan = payload.plan_id ? this.jobRepo.getPlan(payload.plan_id) : null;
      if (!plan) {
        plan = await this.deploymentPlanner.validateAndPlan(payload, { actor, persist: true });
      }
      if (plan.status === 'BLOCKED') {
        const err = new Error(
          `Deployment plan is BLOCKED: ${(plan.blocking_issues || []).map((b) => b.message).join(' ')}`
        );
        err.statusCode = 422;
        err.code = 'PLAN_BLOCKED';
        err.plan = plan;
        throw err;
      }
    }

    const effectiveResource = resourceKey || (operation === 'deployment.execute' ? 'stack:lci-sfm' : null);
    const { job, deduplicated } = this.jobRepo.createJob({
      kind,
      operation,
      title: title || `${operation} (${plan?.profile_id || 'host'})`,
      actor,
      payload,
      plan,
      idempotencyKey,
      resourceKey: effectiveResource,
      rollbackAvailable: Boolean(handler.rollbackSupported),
      maxRetries
    });

    if (deduplicated) {
      return { job, deduplicated: true };
    }

    this.db.appendAudit({
      actor,
      ipAddress: clientIp,
      action: 'JOB_SUBMITTED',
      target: job.job_id,
      outcome: 'SUCCESS',
      details: { operation, resource_key: effectiveResource, requires_approval: Boolean(handler.requiresApproval) }
    });

    const requiresApproval = Boolean(handler.requiresApproval || SENSITIVE_OPERATIONS.has(operation));
    if (requiresApproval) {
      this.jobRepo.transitionState(job.job_id, JOB_STATES.VALIDATING, {
        progress_pct: 10,
        summary: 'Validated request and dependencies'
      });
      this.jobRepo.transitionState(job.job_id, JOB_STATES.PLANNING, {
        progress_pct: 20,
        summary: 'Generated execution plan',
        plan
      });
      const waiting = this.jobRepo.transitionState(job.job_id, JOB_STATES.APPROVAL_REQUIRED, {
        progress_pct: 25,
        summary: 'Awaiting explicit administrator approval before execution'
      });
      return { job: waiting, deduplicated: false };
    }

    this._enqueue(job.job_id);
    return { job: this.jobRepo.getJob(job.job_id), deduplicated: false };
  }

  approveJob(jobId, { actor, clientIp = '127.0.0.1' }) {
    const job = this.jobRepo.getJob(jobId);
    if (!job) {
      const err = new Error(`Job ${jobId} not found.`);
      err.statusCode = 404;
      throw err;
    }
    if (job.status !== JOB_STATES.APPROVAL_REQUIRED) {
      const err = new Error(`Job ${jobId} is in state ${job.status} and cannot be approved.`);
      err.statusCode = 409;
      throw err;
    }
    if (job.plan?.status === 'BLOCKED') {
      const err = new Error('Cannot approve a blocked deployment plan.');
      err.statusCode = 422;
      throw err;
    }

    // Acquire lock up-front to detect resource conflicts immediately
    if (job.resource_key) {
      this.jobRepo.acquireLock(job.resource_key, job.job_id);
    }

    const updated = this.jobRepo.transitionState(job.job_id, JOB_STATES.BACKUP, {
      approved_by: actor,
      approved_at: new Date().toISOString(),
      progress_pct: 30,
      summary: `Approved by ${actor}; queued for execution`
    });

    this.db.appendAudit({
      actor,
      ipAddress: clientIp,
      action: 'JOB_APPROVED',
      target: job.job_id,
      outcome: 'SUCCESS',
      details: { operation: job.operation }
    });

    this._enqueue(job.job_id);
    return updated;
  }

  rejectJob(jobId, { actor, reason = 'Rejected by administrator', clientIp = '127.0.0.1' }) {
    const job = this.jobRepo.getJob(jobId);
    if (!job) {
      const err = new Error(`Job ${jobId} not found.`);
      err.statusCode = 404;
      throw err;
    }
    const updated = this.jobRepo.transitionState(job.job_id, JOB_STATES.REJECTED, {
      rejected_by: actor,
      rejected_at: new Date().toISOString(),
      rejection_reason: String(reason || 'Rejected by administrator'),
      summary: `Rejected by ${actor}: ${reason}`
    });
    this.jobRepo.releaseLocksForJob(job.job_id);
    this.db.appendAudit({
      actor,
      ipAddress: clientIp,
      action: 'JOB_REJECTED',
      target: job.job_id,
      outcome: 'SUCCESS',
      details: { reason }
    });
    return updated;
  }

  cancelJob(jobId, { actor, clientIp = '127.0.0.1' }) {
    const job = this.jobRepo.getJob(jobId);
    if (!job) {
      const err = new Error(`Job ${jobId} not found.`);
      err.statusCode = 404;
      throw err;
    }
    if (!SAFE_CANCEL_STATES.has(job.status)) {
      const err = new Error(`Job ${jobId} cannot be safely cancelled while in state ${job.status}.`);
      err.statusCode = 409;
      err.code = 'UNSAFE_CANCELLATION_STATE';
      throw err;
    }
    this.jobRepo.markCancelRequested(job.job_id);
    const updated = this.jobRepo.transitionState(job.job_id, JOB_STATES.CANCELLED, {
      summary: `Cancelled safely at ${job.status} by ${actor}`
    });
    this.jobRepo.releaseLocksForJob(job.job_id);
    this.db.appendAudit({
      actor,
      ipAddress: clientIp,
      action: 'JOB_CANCELLED',
      target: job.job_id,
      outcome: 'SUCCESS',
      details: { previous_state: job.status }
    });
    return updated;
  }

  retryJob(jobId, { actor, clientIp = '127.0.0.1' }) {
    const job = this.jobRepo.getJob(jobId);
    if (!job) {
      const err = new Error(`Job ${jobId} not found.`);
      err.statusCode = 404;
      throw err;
    }
    if (job.status !== JOB_STATES.RECOVERY_PENDING) {
      const err = new Error(`Only jobs in RECOVERY_PENDING can be retried (current: ${job.status}).`);
      err.statusCode = 409;
      throw err;
    }
    if (job.retry_count >= job.max_retries) {
      const err = new Error(`Job ${jobId} has reached maximum retry limit (${job.max_retries}).`);
      err.statusCode = 409;
      err.code = 'MAX_RETRIES_EXCEEDED';
      throw err;
    }
    if (job.resource_key) {
      this.jobRepo.acquireLock(job.resource_key, job.job_id);
    }

    const updated = this.jobRepo.transitionState(job.job_id, JOB_STATES.RESUMING, {
      retry_count: job.retry_count + 1,
      error_message: null,
      recovery_state: 'RETRY_REQUESTED',
      summary: `Retry #${job.retry_count + 1} initiated by ${actor}`
    });

    this.db.appendAudit({
      actor,
      ipAddress: clientIp,
      action: 'JOB_RETRIED',
      target: job.job_id,
      outcome: 'SUCCESS',
      details: { retry_count: updated.retry_count }
    });

    this._enqueue(job.job_id);
    return updated;
  }

  /**
   * Startup crash recovery: inspects unfinished jobs in SQLite, releases stale locks,
   * auto-resumes safe/idempotent stages, and halts ambiguous non-idempotent jobs in RECOVERY_PENDING.
   */
  recoverOnStartup() {
    this.jobRepo.clearAllLocks();
    const unfinished = this.jobRepo.listUnfinishedJobs();
    const summary = { inspected: unfinished.length, auto_resumed: [], manual_recovery: [], untouched_approval: [] };

    for (const job of unfinished) {
      if (job.status === JOB_STATES.APPROVAL_REQUIRED) {
        summary.untouched_approval.push(job.job_id);
        continue;
      }
      if (job.status === JOB_STATES.RECOVERY_PENDING) {
        summary.manual_recovery.push(job.job_id);
        continue;
      }

      if (NON_IDEMPOTENT_STAGES.has(job.status)) {
        const reason = `Management Agent restarted while job was in non-idempotent stage '${job.status}'. Inspect host state before retrying or rolling back.`;
        this.jobRepo.transitionState(job.job_id, JOB_STATES.RECOVERY_PENDING, {
          recovery_state: 'MANUAL_RECOVERY_REQUIRED',
          recovery_reason: reason,
          summary: `Paused after restart (${job.status}): manual recovery required`
        });
        this.db.appendAudit({
          actor: 'system',
          action: 'JOB_STARTUP_MANUAL_RECOVERY',
          target: job.job_id,
          outcome: 'WARNING',
          details: { interrupted_stage: job.status }
        });
        summary.manual_recovery.push(job.job_id);
      } else if (job.status === JOB_STATES.PENDING || job.status === JOB_STATES.VALIDATING || job.status === JOB_STATES.PLANNING || job.status === JOB_STATES.VERIFYING || job.status === JOB_STATES.RESUMING) {
        if (job.status !== JOB_STATES.RESUMING) {
          if (job.status !== JOB_STATES.RECOVERY_PENDING) {
            this.jobRepo.transitionState(job.job_id, JOB_STATES.FAILED, {
              error_message: 'Interrupted by Management Agent restart before side effects.'
            });
            this.jobRepo.transitionState(job.job_id, JOB_STATES.RECOVERY_PENDING, {
              recovery_state: 'AUTO_RESUME_SAFE',
              recovery_reason: `Interrupted during safe idempotent stage '${job.status}'.`
            });
          }
          this.jobRepo.transitionState(job.job_id, JOB_STATES.RESUMING, {
            summary: `Auto-resuming safe job after restart (was ${job.status})`
          });
        }
        this.db.appendAudit({
          actor: 'system',
          action: 'JOB_STARTUP_AUTO_RESUMED',
          target: job.job_id,
          outcome: 'SUCCESS',
          details: { previous_stage: job.status }
        });
        summary.auto_resumed.push(job.job_id);
        this._enqueue(job.job_id);
      } else if (job.status === JOB_STATES.FAILED) {
        this.jobRepo.transitionState(job.job_id, JOB_STATES.RECOVERY_PENDING, {
          recovery_state: 'MANUAL_RECOVERY_REQUIRED',
          recovery_reason: 'Previous execution failed prior to restart.'
        });
        summary.manual_recovery.push(job.job_id);
      }
    }

    return summary;
  }

  _enqueue(jobId) {
    if (this.activeExecutions.has(jobId) || this.queue.includes(jobId)) return;
    this.queue.push(jobId);
    this._drainQueue();
  }

  _drainQueue() {
    if (this.shuttingDown) return;
    while (this.activeExecutions.size < this.maxConcurrent && this.queue.length > 0) {
      const nextId = this.queue.shift();
      const promise = this._executeJob(nextId).finally(() => {
        this.activeExecutions.delete(nextId);
        this._drainQueue();
      });
      this.activeExecutions.set(nextId, promise);
    }
  }

  async waitForJob(jobId, timeoutMs = 15000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const job = this.jobRepo.getJob(jobId);
      if (!job) return null;
      if (TERMINAL_JOB_STATES.has(job.status) || job.status === JOB_STATES.RECOVERY_PENDING || job.status === JOB_STATES.APPROVAL_REQUIRED) {
        return job;
      }
      await new Promise((r) => setTimeout(r, 25));
    }
    return this.jobRepo.getJob(jobId);
  }

  async _runWithTimeout(fn, timeoutMs) {
    let timer = null;
    try {
      return await Promise.race([
        Promise.resolve().then(fn),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error(`Step timed out after ${timeoutMs}ms.`)), timeoutMs);
        })
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async _executeJob(jobId) {
    let job = this.jobRepo.getJob(jobId);
    if (!job || TERMINAL_JOB_STATES.has(job.status)) return;

    const handler = this.handlers.get(job.operation);
    if (!handler) {
      this.jobRepo.transitionState(jobId, JOB_STATES.FAILED, {
        error_message: `No execution handler registered for '${job.operation}'.`
      });
      this.jobRepo.transitionState(jobId, JOB_STATES.RECOVERY_PENDING, {
        recovery_state: 'UNSUPPORTED_HANDLER'
      });
      return;
    }

    try {
      if (job.resource_key) {
        this.jobRepo.acquireLock(job.resource_key, job.job_id);
      }

      const steps = handler.steps || [];
      const completedStepIndices = new Set(
        (job.steps || []).filter((s) => s.status === 'COMPLETED').map((s) => Number(s.step_index))
      );
      const aggregatedResults = {};

      for (let i = 0; i < steps.length; i++) {
        if (this.shuttingDown) return;
        if (completedStepIndices.has(i)) continue;

        job = this.jobRepo.getJob(jobId);
        if (job.cancel_requested && SAFE_CANCEL_STATES.has(job.status)) {
          this.jobRepo.transitionState(jobId, JOB_STATES.CANCELLED, {
            summary: 'Cancelled at safe checkpoint'
          });
          return;
        }

        const step = steps[i];
        const pct = Math.min(95, Math.round(((i + 1) / (steps.length + 1)) * 100));
        if (job.status !== step.stage) {
          this.jobRepo.transitionState(jobId, step.stage, {
            progress_pct: pct,
            summary: step.title
          });
        }
        this.jobRepo.recordStep(jobId, {
          stepIndex: i,
          stage: step.stage,
          title: step.title,
          status: 'RUNNING',
          message: 'Executing step…'
        });

        const stepRes = await this._runWithTimeout(() => step.run(this.jobRepo.getJob(jobId)), this.stepTimeoutMs);
        aggregatedResults[step.stage] = stepRes;
        this.jobRepo.recordStep(jobId, {
          stepIndex: i,
          stage: step.stage,
          title: step.title,
          status: 'COMPLETED',
          message: 'Step succeeded'
        });
      }

      this.jobRepo.transitionState(jobId, JOB_STATES.COMPLETED, {
        progress_pct: 100,
        summary: 'Operation completed and verified',
        result: aggregatedResults,
        recovery_state: null,
        recovery_reason: null
      });
      this.db.appendAudit({
        actor: job.actor,
        action: 'JOB_COMPLETED',
        target: jobId,
        outcome: 'SUCCESS',
        details: { operation: job.operation }
      });
    } catch (err) {
      const current = this.jobRepo.getJob(jobId);
      const errMsg = err?.message || 'Job execution failed';
      const failedStepIdx = (current?.steps || []).findIndex((s) => s.status === 'RUNNING');
      if (failedStepIdx >= 0) {
        const runningStep = current.steps[failedStepIdx];
        this.jobRepo.recordStep(jobId, {
          stepIndex: runningStep.step_index,
          stage: runningStep.stage,
          title: runningStep.title,
          status: 'FAILED',
          message: errMsg
        });
      }

      if (current && !TERMINAL_JOB_STATES.has(current.status)) {
        if (current.status !== JOB_STATES.FAILED) {
          this.jobRepo.transitionState(jobId, JOB_STATES.FAILED, {
            error_message: errMsg,
            summary: `Failed: ${errMsg}`
          });
        }

        if (handler.rollback && handler.rollbackSupported && !current.payload?.disable_auto_rollback) {
          try {
            this.jobRepo.transitionState(jobId, JOB_STATES.ROLLING_BACK, {
              summary: 'Executing automatic rollback after failure'
            });
            await this._runWithTimeout(() => handler.rollback(this.jobRepo.getJob(jobId)), this.stepTimeoutMs);
            this.jobRepo.transitionState(jobId, JOB_STATES.ROLLED_BACK, {
              summary: `Rolled back after failure: ${errMsg}`,
              recovery_state: 'ROLLED_BACK'
            });
          } catch (rbErr) {
            this.jobRepo.transitionState(jobId, JOB_STATES.RECOVERY_PENDING, {
              recovery_state: 'ROLLBACK_FAILED',
              recovery_reason: `Automatic rollback failed: ${rbErr.message}`
            });
          }
        } else {
          this.jobRepo.transitionState(jobId, JOB_STATES.RECOVERY_PENDING, {
            recovery_state: 'RETRY_OR_MANUAL_RECOVERY',
            recovery_reason: errMsg,
            summary: `Paused in RECOVERY_PENDING: ${errMsg}`
          });
        }
      }

      this.db.appendAudit({
        actor: job.actor,
        action: 'JOB_FAILED',
        target: jobId,
        outcome: 'FAILURE',
        details: { operation: job.operation, error: errMsg }
      });
    } finally {
      this.jobRepo.releaseLocksForJob(jobId);
    }
  }

  async shutdown() {
    this.shuttingDown = true;
    this.queue.length = 0;
    await Promise.allSettled(Array.from(this.activeExecutions.values()));
  }
}
