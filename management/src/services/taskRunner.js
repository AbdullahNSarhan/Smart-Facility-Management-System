// Asynchronous Background Task Queue & Live SSE Progress Emitter
// Provides non-blocking task IDs, step-by-step logs, and real-time event streaming for long-running operations.

import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { redactText, redactObject } from '../security/redactor.js';

export class TaskRunner {
  constructor(mgmtDb) {
    this.db = mgmtDb;
    this.emitter = new EventEmitter();
    this.emitter.setMaxListeners(100);
    this.activeCount = 0;
  }

  enqueue({ kind, title, actor = 'admin', ipAddress = '', executor }) {
    const taskId = `task_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    const createdAt = new Date().toISOString();
    const task = {
      task_id: taskId,
      kind,
      title,
      status: 'QUEUED',
      actor,
      created_at: createdAt,
      started_at: null,
      finished_at: null,
      progress_pct: 0,
      summary: 'Queued for execution',
      error_message: null,
      steps: [],
      result: null
    };
    this.db.upsertTask(task);
    this._emit(taskId, { type: 'status', task });

    setImmediate(async () => {
      this.activeCount += 1;
      task.status = 'RUNNING';
      task.started_at = new Date().toISOString();
      task.summary = 'In progress';
      this.db.upsertTask(task);
      this._emit(taskId, { type: 'status', task });

      const ctx = {
        taskId,
        step: (message, progressPct = null) => {
          const entry = {
            ts: new Date().toISOString(),
            message: redactText(String(message || ''))
          };
          task.steps.push(entry);
          if (typeof progressPct === 'number' && Number.isFinite(progressPct)) {
            task.progress_pct = Math.max(0, Math.min(99, Math.round(progressPct)));
          }
          task.summary = entry.message;
          this.db.upsertTask(task);
          this._emit(taskId, { type: 'step', entry, progress_pct: task.progress_pct, status: task.status });
        }
      };

      try {
        const result = await executor(ctx);
        task.status = result?.rolledBack ? 'ROLLED_BACK' : 'SUCCEEDED';
        task.progress_pct = 100;
        task.finished_at = new Date().toISOString();
        task.summary = redactText(String(result?.summary || 'Completed successfully'));
        task.result = redactObject(result ?? { ok: true });
        this.db.upsertTask(task);
        this.db.appendAudit({
          actor,
          ipAddress,
          action: `TASK_${kind}_COMPLETE`,
          target: taskId,
          outcome: task.status === 'ROLLED_BACK' ? 'ROLLBACK' : 'SUCCESS',
          details: { title, summary: task.summary }
        });
        this._emit(taskId, { type: 'done', task });
      } catch (err) {
        task.status = 'FAILED';
        task.finished_at = new Date().toISOString();
        task.error_message = redactText(String(err?.message || err));
        task.summary = `Failed: ${task.error_message}`;
        task.steps.push({ ts: task.finished_at, message: `ERROR: ${task.error_message}` });
        this.db.upsertTask(task);
        this.db.appendAudit({
          actor,
          ipAddress,
          action: `TASK_${kind}_FAILED`,
          target: taskId,
          outcome: 'FAILURE',
          details: { title, error: task.error_message }
        });
        this._emit(taskId, { type: 'done', task });
      } finally {
        this.activeCount = Math.max(0, this.activeCount - 1);
      }
    });

    return task;
  }

  subscribe(taskId, handler) {
    const channel = `task:${taskId}`;
    this.emitter.on(channel, handler);
    return () => this.emitter.off(channel, handler);
  }

  _emit(taskId, payload) {
    this.emitter.emit(`task:${taskId}`, payload);
  }
}
