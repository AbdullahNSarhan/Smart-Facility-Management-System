// Persistent Job Repository, Explicit State Machine & Resource Locking (Milestone M2)
import crypto from 'node:crypto';
import { redactObject } from '../security/redactor.js';

export const JOB_STATES = Object.freeze({
  PENDING: 'PENDING',
  VALIDATING: 'VALIDATING',
  PLANNING: 'PLANNING',
  APPROVAL_REQUIRED: 'APPROVAL_REQUIRED',
  BACKUP: 'BACKUP',
  STAGING: 'STAGING',
  APPLYING: 'APPLYING',
  VERIFYING: 'VERIFYING',
  COMPLETED: 'COMPLETED',
  FAILED: 'FAILED',
  RECOVERY_PENDING: 'RECOVERY_PENDING',
  RESUMING: 'RESUMING',
  ROLLING_BACK: 'ROLLING_BACK',
  ROLLED_BACK: 'ROLLED_BACK',
  CANCELLED: 'CANCELLED',
  REJECTED: 'REJECTED'
});

export const TERMINAL_JOB_STATES = new Set([
  JOB_STATES.COMPLETED,
  JOB_STATES.ROLLED_BACK,
  JOB_STATES.CANCELLED,
  JOB_STATES.REJECTED
]);

export const SAFE_CANCEL_STATES = new Set([
  JOB_STATES.PENDING,
  JOB_STATES.VALIDATING,
  JOB_STATES.PLANNING,
  JOB_STATES.APPROVAL_REQUIRED,
  JOB_STATES.RECOVERY_PENDING
]);

export const LEGAL_TRANSITIONS = Object.freeze({
  [JOB_STATES.PENDING]: new Set([JOB_STATES.VALIDATING, JOB_STATES.CANCELLED, JOB_STATES.FAILED]),
  [JOB_STATES.VALIDATING]: new Set([
    JOB_STATES.PLANNING,
    JOB_STATES.BACKUP,
    JOB_STATES.APPLYING,
    JOB_STATES.FAILED,
    JOB_STATES.CANCELLED
  ]),
  [JOB_STATES.PLANNING]: new Set([
    JOB_STATES.APPROVAL_REQUIRED,
    JOB_STATES.BACKUP,
    JOB_STATES.APPLYING,
    JOB_STATES.FAILED,
    JOB_STATES.CANCELLED
  ]),
  [JOB_STATES.APPROVAL_REQUIRED]: new Set([
    JOB_STATES.BACKUP,
    JOB_STATES.STAGING,
    JOB_STATES.APPLYING,
    JOB_STATES.REJECTED,
    JOB_STATES.CANCELLED
  ]),
  [JOB_STATES.BACKUP]: new Set([JOB_STATES.STAGING, JOB_STATES.APPLYING, JOB_STATES.FAILED, JOB_STATES.RECOVERY_PENDING]),
  [JOB_STATES.STAGING]: new Set([JOB_STATES.APPLYING, JOB_STATES.FAILED, JOB_STATES.RECOVERY_PENDING]),
  [JOB_STATES.APPLYING]: new Set([JOB_STATES.VERIFYING, JOB_STATES.FAILED, JOB_STATES.RECOVERY_PENDING]),
  [JOB_STATES.VERIFYING]: new Set([JOB_STATES.COMPLETED, JOB_STATES.FAILED, JOB_STATES.RECOVERY_PENDING]),
  [JOB_STATES.FAILED]: new Set([JOB_STATES.RECOVERY_PENDING, JOB_STATES.ROLLING_BACK]),
  [JOB_STATES.RECOVERY_PENDING]: new Set([
    JOB_STATES.RESUMING,
    JOB_STATES.ROLLING_BACK,
    JOB_STATES.CANCELLED,
    JOB_STATES.PENDING
  ]),
  [JOB_STATES.RESUMING]: new Set([
    JOB_STATES.VALIDATING,
    JOB_STATES.PLANNING,
    JOB_STATES.BACKUP,
    JOB_STATES.STAGING,
    JOB_STATES.APPLYING,
    JOB_STATES.VERIFYING,
    JOB_STATES.COMPLETED,
    JOB_STATES.FAILED,
    JOB_STATES.RECOVERY_PENDING
  ]),
  [JOB_STATES.ROLLING_BACK]: new Set([JOB_STATES.ROLLED_BACK, JOB_STATES.FAILED, JOB_STATES.RECOVERY_PENDING]),
  [JOB_STATES.COMPLETED]: new Set(),
  [JOB_STATES.ROLLED_BACK]: new Set(),
  [JOB_STATES.CANCELLED]: new Set(),
  [JOB_STATES.REJECTED]: new Set()
});

export class InvalidStateTransitionError extends Error {
  constructor(fromState, toState) {
    super(`Illegal job state transition from ${fromState} to ${toState}.`);
    this.name = 'InvalidStateTransitionError';
    this.statusCode = 409;
    this.code = 'INVALID_STATE_TRANSITION';
  }
}

export class ResourceLockError extends Error {
  constructor(resourceKey, holderJobId) {
    super(`Resource '${resourceKey}' is currently locked by active job ${holderJobId}.`);
    this.name = 'ResourceLockError';
    this.statusCode = 409;
    this.code = 'RESOURCE_LOCKED';
    this.holderJobId = holderJobId;
  }
}

export function isLegalTransition(fromState, toState) {
  const allowed = LEGAL_TRANSITIONS[fromState];
  return Boolean(allowed && allowed.has(toState));
}

function safeParseJson(text, fallback) {
  if (!text) return fallback;
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

export class JobRepository {
  constructor(mgmtDb) {
    this.mgmtDb = mgmtDb;
    this.db = mgmtDb.db;
  }

  _inflateJob(row) {
    if (!row) return null;
    const steps = this.listSteps(row.job_id);
    return {
      job_id: row.job_id,
      kind: row.kind,
      operation: row.operation || row.kind,
      title: row.title,
      status: row.status,
      actor: row.actor,
      approved_by: row.approved_by || null,
      approved_at: row.approved_at || null,
      rejected_by: row.rejected_by || null,
      rejected_at: row.rejected_at || null,
      rejection_reason: row.rejection_reason || null,
      progress_pct: Number(row.progress_pct || 0),
      current_step: row.current_step || null,
      summary: row.summary || '',
      error_message: row.error_message || null,
      payload: safeParseJson(row.payload_json, {}),
      plan: safeParseJson(row.plan_json, null),
      result: safeParseJson(row.result_json, null),
      rollback_available: Boolean(row.rollback_available),
      idempotency_key: row.idempotency_key || null,
      resource_key: row.resource_key || null,
      cancel_requested: Boolean(row.cancel_requested),
      cancellable: Boolean(row.cancellable) && SAFE_CANCEL_STATES.has(row.status),
      retry_count: Number(row.retry_count || 0),
      max_retries: Number(row.max_retries ?? 2),
      recovery_state: row.recovery_state || null,
      recovery_reason: row.recovery_reason || null,
      created_at: row.created_at,
      started_at: row.started_at || null,
      finished_at: row.finished_at || null,
      updated_at: row.updated_at,
      source: 'job_orchestrator',
      steps
    };
  }

  getByIdempotencyKey(key) {
    if (!key) return null;
    const row = this.db.prepare('SELECT * FROM mgmt_jobs WHERE idempotency_key = ?').get(String(key));
    return this._inflateJob(row);
  }

  getJob(jobId) {
    const row = this.db.prepare('SELECT * FROM mgmt_jobs WHERE job_id = ?').get(String(jobId || ''));
    return this._inflateJob(row);
  }

  listJobs({ limit = 50, status = null } = {}) {
    const safeLimit = Math.max(1, Math.min(200, Number(limit) || 50));
    const rows = status
      ? this.db
          .prepare('SELECT * FROM mgmt_jobs WHERE status = ? ORDER BY created_at DESC LIMIT ?')
          .all(String(status), safeLimit)
      : this.db.prepare('SELECT * FROM mgmt_jobs ORDER BY created_at DESC LIMIT ?').all(safeLimit);
    return rows.map((r) => this._inflateJob(r));
  }

  listUnfinishedJobs() {
    const terminal = Array.from(TERMINAL_JOB_STATES);
    const placeholders = terminal.map(() => '?').join(', ');
    const rows = this.db
      .prepare(`SELECT * FROM mgmt_jobs WHERE status NOT IN (${placeholders}) ORDER BY created_at ASC`)
      .all(...terminal);
    return rows.map((r) => this._inflateJob(r));
  }

  createJob({
    kind,
    operation,
    title,
    actor,
    payload = {},
    plan = null,
    idempotencyKey = null,
    resourceKey = null,
    rollbackAvailable = false,
    maxRetries = 2
  }) {
    return this.mgmtDb.transaction(() => {
      if (idempotencyKey) {
        const existing = this.db
          .prepare('SELECT * FROM mgmt_jobs WHERE idempotency_key = ?')
          .get(String(idempotencyKey));
        if (existing) {
          return { job: this._inflateJob(existing), deduplicated: true };
        }
      }

      const now = new Date().toISOString();
      const jobId = `job_${now.slice(0, 10).replace(/-/g, '')}_${crypto.randomBytes(4).toString('hex')}`;
      this.db
        .prepare(
          `INSERT INTO mgmt_jobs (
            job_id, kind, operation, title, status, actor, progress_pct, summary,
            payload_json, plan_json, rollback_available, idempotency_key, resource_key,
            cancellable, max_retries, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`
        )
        .run(
          jobId,
          String(kind),
          String(operation || kind),
          String(title),
          JOB_STATES.PENDING,
          String(actor || 'system'),
          'Queued for validation',
          JSON.stringify(redactObject(payload || {})),
          plan ? JSON.stringify(redactObject(plan)) : null,
          rollbackAvailable ? 1 : 0,
          idempotencyKey ? String(idempotencyKey) : null,
          resourceKey ? String(resourceKey) : null,
          Number(maxRetries ?? 2),
          now,
          now
        );
      return { job: this.getJob(jobId), deduplicated: false };
    })();
  }

  transitionState(jobId, nextState, patch = {}) {
    return this.mgmtDb.transaction(() => {
      const row = this.db.prepare('SELECT * FROM mgmt_jobs WHERE job_id = ?').get(String(jobId));
      if (!row) {
        const err = new Error(`Job ${jobId} not found.`);
        err.statusCode = 404;
        throw err;
      }
      if (!isLegalTransition(row.status, nextState)) {
        throw new InvalidStateTransitionError(row.status, nextState);
      }

      const now = new Date().toISOString();
      const startedAt =
        row.started_at || (nextState !== JOB_STATES.PENDING && nextState !== JOB_STATES.CANCELLED ? now : null);
      const finishedAt = TERMINAL_JOB_STATES.has(nextState) ? now : row.finished_at;

      const summary = patch.summary !== undefined ? String(patch.summary) : row.summary;
      const progressPct = patch.progress_pct !== undefined ? Number(patch.progress_pct) : row.progress_pct;
      const currentStep = patch.current_step !== undefined ? patch.current_step : row.current_step;
      const errorMessage = patch.error_message !== undefined ? patch.error_message : row.error_message;
      const planJson = patch.plan !== undefined ? JSON.stringify(redactObject(patch.plan)) : row.plan_json;
      const resultJson = patch.result !== undefined ? JSON.stringify(redactObject(patch.result)) : row.result_json;
      const approvedBy = patch.approved_by !== undefined ? patch.approved_by : row.approved_by;
      const approvedAt = patch.approved_at !== undefined ? patch.approved_at : row.approved_at;
      const rejectedBy = patch.rejected_by !== undefined ? patch.rejected_by : row.rejected_by;
      const rejectedAt = patch.rejected_at !== undefined ? patch.rejected_at : row.rejected_at;
      const rejectionReason = patch.rejection_reason !== undefined ? patch.rejection_reason : row.rejection_reason;
      const recoveryState = patch.recovery_state !== undefined ? patch.recovery_state : row.recovery_state;
      const recoveryReason = patch.recovery_reason !== undefined ? patch.recovery_reason : row.recovery_reason;
      const retryCount = patch.retry_count !== undefined ? Number(patch.retry_count) : row.retry_count;
      const cancellable = SAFE_CANCEL_STATES.has(nextState) ? 1 : 0;

      this.db
        .prepare(
          `UPDATE mgmt_jobs SET
            status = ?, summary = ?, progress_pct = ?, current_step = ?,
            error_message = ?, plan_json = ?, result_json = ?,
            approved_by = ?, approved_at = ?, rejected_by = ?, rejected_at = ?, rejection_reason = ?,
            recovery_state = ?, recovery_reason = ?, retry_count = ?, cancellable = ?,
            started_at = ?, finished_at = ?, updated_at = ?
          WHERE job_id = ?`
        )
        .run(
          nextState,
          summary,
          progressPct,
          currentStep,
          errorMessage,
          planJson,
          resultJson,
          approvedBy,
          approvedAt,
          rejectedBy,
          rejectedAt,
          rejectionReason,
          recoveryState,
          recoveryReason,
          retryCount,
          cancellable,
          startedAt,
          finishedAt,
          now,
          String(jobId)
        );
      return this.getJob(jobId);
    })();
  }

  markCancelRequested(jobId) {
    const now = new Date().toISOString();
    this.db
      .prepare('UPDATE mgmt_jobs SET cancel_requested = 1, updated_at = ? WHERE job_id = ?')
      .run(now, String(jobId));
    return this.getJob(jobId);
  }

  recordStep(jobId, { stepIndex, stage, title, status, message = '' }) {
    const now = new Date().toISOString();
    const existing = this.db
      .prepare('SELECT id, started_at FROM mgmt_job_steps WHERE job_id = ? AND step_index = ?')
      .get(String(jobId), Number(stepIndex));
    if (existing) {
      const finishedAt = ['COMPLETED', 'FAILED', 'SKIPPED', 'ROLLED_BACK'].includes(status) ? now : null;
      this.db
        .prepare(
          `UPDATE mgmt_job_steps
           SET stage = ?, title = ?, status = ?, message = ?, finished_at = COALESCE(?, finished_at)
           WHERE id = ?`
        )
        .run(String(stage), String(title), String(status), String(message), finishedAt, existing.id);
    } else {
      const finishedAt = ['COMPLETED', 'FAILED', 'SKIPPED', 'ROLLED_BACK'].includes(status) ? now : null;
      this.db
        .prepare(
          `INSERT INTO mgmt_job_steps (job_id, step_index, stage, title, status, message, started_at, finished_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(String(jobId), Number(stepIndex), String(stage), String(title), String(status), String(message), now, finishedAt);
    }
    this.db
      .prepare('UPDATE mgmt_jobs SET current_step = ?, updated_at = ? WHERE job_id = ?')
      .run(`${stage}: ${title}`, now, String(jobId));
  }

  listSteps(jobId) {
    return this.db
      .prepare('SELECT * FROM mgmt_job_steps WHERE job_id = ? ORDER BY step_index ASC, id ASC')
      .all(String(jobId || ''));
  }

  acquireLock(resourceKey, jobId, ttlMs = 15 * 60 * 1000) {
    if (!resourceKey) return true;
    return this.mgmtDb.transaction(() => {
      const nowIso = new Date().toISOString();
      this.db.prepare('DELETE FROM mgmt_resource_locks WHERE expires_at <= ?').run(nowIso);
      const existing = this.db
        .prepare('SELECT * FROM mgmt_resource_locks WHERE resource_key = ?')
        .get(String(resourceKey));
      if (existing && existing.job_id !== String(jobId)) {
        throw new ResourceLockError(resourceKey, existing.job_id);
      }
      const expiresIso = new Date(Date.now() + Number(ttlMs)).toISOString();
      this.db
        .prepare(
          `INSERT INTO mgmt_resource_locks (resource_key, job_id, acquired_at, expires_at)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(resource_key) DO UPDATE SET job_id = excluded.job_id, expires_at = excluded.expires_at`
        )
        .run(String(resourceKey), String(jobId), nowIso, expiresIso);
      return true;
    })();
  }

  releaseLocksForJob(jobId) {
    this.db.prepare('DELETE FROM mgmt_resource_locks WHERE job_id = ?').run(String(jobId));
  }

  clearAllLocks() {
    this.db.prepare('DELETE FROM mgmt_resource_locks').run();
  }

  savePlan(plan, createdBy = 'system') {
    const now = new Date().toISOString();
    const planId = plan.plan_id || `plan_${now.slice(0, 10).replace(/-/g, '')}_${crypto.randomBytes(4).toString('hex')}`;
    const full = { ...plan, plan_id: planId, created_by: createdBy, created_at: now };
    this.db
      .prepare(
        `INSERT INTO mgmt_deployment_plans
         (plan_id, profile_id, status, selected_components_json, resolved_components_json, plan_json, created_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        planId,
        String(plan.profile_id || 'custom'),
        String(plan.status || 'BLOCKED'),
        JSON.stringify(plan.selected_components || []),
        JSON.stringify(plan.execution_order || []),
        JSON.stringify(redactObject(full)),
        String(createdBy),
        now
      );
    return full;
  }

  getLatestPlan() {
    const row = this.db.prepare('SELECT * FROM mgmt_deployment_plans ORDER BY created_at DESC LIMIT 1').get();
    return row ? safeParseJson(row.plan_json, null) : null;
  }

  getPlan(planId) {
    const row = this.db.prepare('SELECT * FROM mgmt_deployment_plans WHERE plan_id = ?').get(String(planId || ''));
    return row ? safeParseJson(row.plan_json, null) : null;
  }

  getWizardState() {
    const row = this.db.prepare('SELECT * FROM mgmt_wizard_state WHERE singleton_id = 1').get();
    if (!row) {
      return {
        current_stage: 1,
        state: {},
        active_job_id: null,
        active_plan_id: null,
        updated_by: null,
        updated_at: null
      };
    }
    return {
      current_stage: Number(row.current_stage || 1),
      state: safeParseJson(row.state_json, {}),
      active_job_id: row.active_job_id || null,
      active_plan_id: row.active_plan_id || null,
      updated_by: row.updated_by || null,
      updated_at: row.updated_at || null
    };
  }

  saveWizardState({ currentStage, state, activeJobId = null, activePlanId = null, updatedBy = 'system' }) {
    const now = new Date().toISOString();
    const safeStage = Math.max(1, Math.min(14, Number(currentStage) || 1));
    const safeState = redactObject(state || {});
    this.db
      .prepare(
        `INSERT INTO mgmt_wizard_state (singleton_id, current_stage, state_json, active_job_id, active_plan_id, updated_by, updated_at)
         VALUES (1, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(singleton_id) DO UPDATE SET
           current_stage = excluded.current_stage,
           state_json = excluded.state_json,
           active_job_id = COALESCE(excluded.active_job_id, mgmt_wizard_state.active_job_id),
           active_plan_id = COALESCE(excluded.active_plan_id, mgmt_wizard_state.active_plan_id),
           updated_by = excluded.updated_by,
           updated_at = excluded.updated_at`
      )
      .run(safeStage, JSON.stringify(safeState), activeJobId, activePlanId, String(updatedBy), now);
    return this.getWizardState();
  }
}
