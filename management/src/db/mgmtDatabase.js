import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { redactObject } from '../security/redactor.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_MIGRATIONS_DIR = path.join(__dirname, 'migrations');
const GENESIS_HASH = '0'.repeat(64);

function computeAuditEntryHash({ prevHash, timestamp, actor, ipAddress, action, target, outcome, detailsJson }) {
  return crypto
    .createHash('sha256')
    .update(`${prevHash}|${timestamp}|${actor}|${ipAddress}|${action}|${target}|${outcome}|${detailsJson}`)
    .digest('hex');
}

export class MgmtDatabase {
  constructor(dbPath, { migrationsDir = DEFAULT_MIGRATIONS_DIR } = {}) {
    this.dbPath = dbPath;
    if (dbPath !== ':memory:') {
      const dir = path.dirname(path.resolve(dbPath));
      fs.mkdirSync(dir, { recursive: true, mode: 0o750 });
    }
    this.db = new DatabaseSync(dbPath);
    this.isOpen = true;
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.db.exec('PRAGMA busy_timeout = 5000;');
    if (dbPath !== ':memory:') {
      this.db.exec('PRAGMA journal_mode = WAL;');
      this.db.exec('PRAGMA synchronous = NORMAL;');
      try {
        fs.chmodSync(dbPath, 0o600);
      } catch {
        // ignore chmod on virtual filesystems
      }
    }
    this.runMigrations(migrationsDir);
  }

  transaction(fn) {
    return (...args) => {
      this.db.exec('BEGIN IMMEDIATE;');
      try {
        const res = fn(...args);
        this.db.exec('COMMIT;');
        return res;
      } catch (err) {
        try {
          this.db.exec('ROLLBACK;');
        } catch {
          // ignore rollback error
        }
        throw err;
      }
    };
  }

  runMigrations(migrationsDir = DEFAULT_MIGRATIONS_DIR) {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS mgmt_schema_migrations (
        version TEXT PRIMARY KEY,
        applied_at TEXT NOT NULL
      );
    `);
    const files = fs
      .readdirSync(migrationsDir)
      .filter((f) => f.endsWith('.sql'))
      .sort();
    const check = this.db.prepare('SELECT version FROM mgmt_schema_migrations WHERE version = ?');
    const record = this.db.prepare('INSERT INTO mgmt_schema_migrations (version, applied_at) VALUES (?, ?)');
    for (const file of files) {
      if (check.get(file)) continue;
      const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
      this.transaction(() => {
        this.db.exec(sql);
        record.run(file, new Date().toISOString());
      })();
    }
  }

  healthCheck() {
    try {
      if (!this.isOpen) return { ok: false, error: 'closed' };
      const row = this.db.prepare('SELECT 1 AS ok').get();
      const jm = this.db.prepare('PRAGMA journal_mode;').get();
      return {
        ok: row?.ok === 1,
        journal_mode: String(jm?.journal_mode || 'unknown').toLowerCase()
      };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }

  ensureBootstrapAdmin({ username, passwordHash, mustChangePassword = true }) {
    const countRow = this.db.prepare('SELECT COUNT(*) AS cnt FROM mgmt_admins WHERE enabled = 1').get();
    if (Number(countRow?.cnt || 0) > 0) {
      return { created: false };
    }
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO mgmt_admins (username, password_hash, must_change_password, enabled, created_at, updated_at)
         VALUES (?, ?, ?, 1, ?, ?)`
      )
      .run(username, passwordHash, mustChangePassword ? 1 : 0, now, now);
    this.appendAudit({
      actor: 'system',
      ipAddress: '127.0.0.1',
      action: 'MGMT_ADMIN_BOOTSTRAPPED',
      target: username,
      outcome: 'SUCCESS',
      details: { must_change_password: Boolean(mustChangePassword) }
    });
    return { created: true, username };
  }

  getAdminByUsername(username) {
    return this.db.prepare('SELECT * FROM mgmt_admins WHERE username = ?').get(String(username || '').trim());
  }

  getAdminById(id) {
    return this.db.prepare('SELECT * FROM mgmt_admins WHERE id = ?').get(Number(id));
  }

  updateAdminCredentials(adminId, { newUsername, newPasswordHash, mustChangePassword = false }) {
    const now = new Date().toISOString();
    const current = this.getAdminById(adminId);
    if (!current) throw new Error('Management administrator not found');
    const targetUser = newUsername ? String(newUsername).trim() : current.username;
    this.db
      .prepare(
        `UPDATE mgmt_admins
         SET username = ?, password_hash = ?, must_change_password = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(targetUser, newPasswordHash, mustChangePassword ? 1 : 0, now, Number(adminId));
    return this.getAdminById(adminId);
  }

  recordLoginEvent({ username, ipAddress, outcome, reason = '', userAgent = '' }) {
    this.db
      .prepare(
        `INSERT INTO mgmt_login_events (timestamp_ms, username, ip_address, outcome, reason, user_agent)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(Date.now(), String(username || ''), String(ipAddress || ''), outcome, String(reason || ''), String(userAgent || '').slice(0, 256));
  }

  countRecentFailedLogins({ username, ipAddress, windowMs = 10 * 60 * 1000 }) {
    const since = Date.now() - windowMs;
    const byIp = this.db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM mgmt_login_events
         WHERE ip_address = ? AND timestamp_ms >= ? AND outcome IN ('FAILED', 'LOCKED_OUT')`
      )
      .get(String(ipAddress || ''), since);
    const byUser = username
      ? this.db
          .prepare(
            `SELECT COUNT(*) AS cnt FROM mgmt_login_events
             WHERE username = ? AND ip_address = ? AND timestamp_ms >= ? AND outcome IN ('FAILED', 'LOCKED_OUT')`
          )
          .get(String(username), String(ipAddress || ''), since)
      : { cnt: 0 };
    return {
      ipFailures: Number(byIp?.cnt || 0),
      userIpFailures: Number(byUser?.cnt || 0)
    };
  }

  listLoginEvents(limit = 100) {
    const safeLimit = Math.max(1, Math.min(500, Number(limit) || 100));
    return this.db
      .prepare('SELECT * FROM mgmt_login_events ORDER BY timestamp_ms DESC, id DESC LIMIT ?')
      .all(safeLimit);
  }

  createSession({ sessionId, adminId, tokenVerifier, csrfToken, ipAddress, userAgent, idleTtlMs, absTtlMs }) {
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO mgmt_sessions
         (session_id, admin_id, token_verifier, csrf_token, ip_address, user_agent, created_at_ms, last_seen_at_ms, idle_expires_at_ms, abs_expires_at_ms, revoked_at_ms)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`
      )
      .run(
        sessionId,
        Number(adminId),
        tokenVerifier,
        csrfToken,
        String(ipAddress || ''),
        String(userAgent || '').slice(0, 256),
        now,
        now,
        now + Number(idleTtlMs),
        now + Number(absTtlMs)
      );
  }

  getActiveSessionByVerifier(tokenVerifier, idleTtlMs) {
    const now = Date.now();
    const row = this.db
      .prepare(
        `SELECT s.*, a.username, a.enabled, a.must_change_password, COALESCE(a.role, 'admin') AS role
         FROM mgmt_sessions s
         JOIN mgmt_admins a ON a.id = s.admin_id
         WHERE s.token_verifier = ? AND s.revoked_at_ms IS NULL`
      )
      .get(tokenVerifier);
    if (!row) return null;
    if (!row.enabled || now >= row.idle_expires_at_ms || now >= row.abs_expires_at_ms) {
      this.revokeSessionById(row.session_id);
      return null;
    }
    const nextIdle = Math.min(row.abs_expires_at_ms, now + Number(idleTtlMs));
    this.db
      .prepare('UPDATE mgmt_sessions SET last_seen_at_ms = ?, idle_expires_at_ms = ? WHERE session_id = ?')
      .run(now, nextIdle, row.session_id);
    return { ...row, last_seen_at_ms: now, idle_expires_at_ms: nextIdle };
  }

  revokeSessionById(sessionId) {
    const res = this.db
      .prepare('UPDATE mgmt_sessions SET revoked_at_ms = ? WHERE session_id = ? AND revoked_at_ms IS NULL')
      .run(Date.now(), String(sessionId));
    return Number(res?.changes || 0) > 0;
  }

  revokeAllAdminSessions(adminId, { exceptSessionId = null } = {}) {
    if (exceptSessionId) {
      const res = this.db
        .prepare(
          'UPDATE mgmt_sessions SET revoked_at_ms = ? WHERE admin_id = ? AND session_id != ? AND revoked_at_ms IS NULL'
        )
        .run(Date.now(), Number(adminId), String(exceptSessionId));
      return Number(res?.changes || 0);
    }
    const res = this.db
      .prepare('UPDATE mgmt_sessions SET revoked_at_ms = ? WHERE admin_id = ? AND revoked_at_ms IS NULL')
      .run(Date.now(), Number(adminId));
    return Number(res?.changes || 0);
  }

  listActiveSessions() {
    const now = Date.now();
    return this.db
      .prepare(
        `SELECT s.session_id, s.admin_id, a.username, s.ip_address, s.user_agent,
                s.created_at_ms, s.last_seen_at_ms, s.idle_expires_at_ms, s.abs_expires_at_ms
         FROM mgmt_sessions s
         JOIN mgmt_admins a ON a.id = s.admin_id
         WHERE s.revoked_at_ms IS NULL AND s.idle_expires_at_ms > ? AND s.abs_expires_at_ms > ?
         ORDER BY s.last_seen_at_ms DESC`
      )
      .all(now, now);
  }

  appendAudit({ actor, ipAddress = '', action, target = '', outcome = 'SUCCESS', details = {} }) {
    return this.transaction(() => {
      const prevRow = this.db.prepare('SELECT entry_hash FROM mgmt_audit_log ORDER BY id DESC LIMIT 1').get();
      const prevHash = prevRow?.entry_hash || GENESIS_HASH;
      const timestamp = new Date().toISOString();
      const safeDetails = redactObject(details || {});
      const detailsJson = JSON.stringify(safeDetails);
      const entryHash = computeAuditEntryHash({
        prevHash,
        timestamp,
        actor: String(actor || 'unknown'),
        ipAddress: String(ipAddress || ''),
        action: String(action || ''),
        target: String(target || ''),
        outcome: String(outcome || 'SUCCESS'),
        detailsJson
      });
      const res = this.db
        .prepare(
          `INSERT INTO mgmt_audit_log
           (timestamp, actor, ip_address, action, target, outcome, details_json, prev_hash, entry_hash)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          timestamp,
          String(actor || 'unknown'),
          String(ipAddress || ''),
          String(action || ''),
          String(target || ''),
          String(outcome || 'SUCCESS'),
          detailsJson,
          prevHash,
          entryHash
        );
      return Number(res?.lastInsertRowid || 0);
    })();
  }

  listAuditLog(limit = 100) {
    const safeLimit = Math.max(1, Math.min(500, Number(limit) || 100));
    const rows = this.db.prepare('SELECT * FROM mgmt_audit_log ORDER BY id DESC LIMIT ?').all(safeLimit);
    return rows.map((r) => ({
      ...r,
      details: (() => {
        try {
          return JSON.parse(r.details_json || '{}');
        } catch {
          return {};
        }
      })()
    }));
  }

  verifyAuditChain() {
    const rows = this.db.prepare('SELECT * FROM mgmt_audit_log ORDER BY id ASC').all();
    let expectedPrev = GENESIS_HASH;
    for (const row of rows) {
      if (row.prev_hash !== expectedPrev) {
        return { ok: false, checked: rows.length, brokenAtId: row.id, reason: 'prev_hash_mismatch' };
      }
      const computed = computeAuditEntryHash({
        prevHash: row.prev_hash,
        timestamp: row.timestamp,
        actor: row.actor,
        ipAddress: row.ip_address,
        action: row.action,
        target: row.target,
        outcome: row.outcome,
        detailsJson: row.details_json
      });
      if (computed !== row.entry_hash) {
        return { ok: false, checked: rows.length, brokenAtId: row.id, reason: 'entry_hash_mismatch' };
      }
      expectedPrev = row.entry_hash;
    }
    return { ok: true, checked: rows.length, headHash: expectedPrev };
  }

  upsertTask(task) {
    this.db
      .prepare(
        `INSERT INTO mgmt_tasks
         (task_id, kind, title, status, actor, created_at, started_at, finished_at, progress_pct, summary, error_message, steps_json, result_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(task_id) DO UPDATE SET
           status = excluded.status,
           started_at = excluded.started_at,
           finished_at = excluded.finished_at,
           progress_pct = excluded.progress_pct,
           summary = excluded.summary,
           error_message = excluded.error_message,
           steps_json = excluded.steps_json,
           result_json = excluded.result_json`
      )
      .run(
        task.task_id,
        task.kind,
        task.title,
        task.status,
        task.actor,
        task.created_at,
        task.started_at || null,
        task.finished_at || null,
        Number(task.progress_pct || 0),
        String(task.summary || ''),
        task.error_message ? String(task.error_message) : null,
        JSON.stringify(task.steps || []),
        task.result !== undefined ? JSON.stringify(redactObject(task.result)) : null
      );
  }

  getTask(taskId) {
    const row = this.db.prepare('SELECT * FROM mgmt_tasks WHERE task_id = ?').get(String(taskId));
    return row ? this._inflateTask(row) : null;
  }

  listTasks(limit = 50) {
    const safeLimit = Math.max(1, Math.min(200, Number(limit) || 50));
    return this.db
      .prepare('SELECT * FROM mgmt_tasks ORDER BY created_at DESC LIMIT ?')
      .all(safeLimit)
      .map((r) => this._inflateTask(r));
  }

  _inflateTask(row) {
    let steps = [];
    let result = null;
    try {
      steps = JSON.parse(row.steps_json || '[]');
    } catch {
      steps = [];
    }
    try {
      result = row.result_json ? JSON.parse(row.result_json) : null;
    } catch {
      result = null;
    }
    return {
      task_id: row.task_id,
      kind: row.kind,
      title: row.title,
      status: row.status,
      actor: row.actor,
      created_at: row.created_at,
      started_at: row.started_at,
      finished_at: row.finished_at,
      progress_pct: row.progress_pct,
      summary: row.summary,
      error_message: row.error_message,
      steps,
      result
    };
  }

  upsertBackupRecord(rec) {
    this.db
      .prepare(
        `INSERT INTO mgmt_backups
         (backup_id, kind, file_path, size_bytes, sha256, verified, verified_at, created_by, created_at, notes, metadata_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(backup_id) DO UPDATE SET
           size_bytes = excluded.size_bytes,
           sha256 = excluded.sha256,
           verified = excluded.verified,
           verified_at = excluded.verified_at,
           notes = excluded.notes,
           metadata_json = excluded.metadata_json`
      )
      .run(
        rec.backup_id,
        rec.kind,
        rec.file_path,
        Number(rec.size_bytes || 0),
        rec.sha256,
        rec.verified ? 1 : 0,
        rec.verified_at || null,
        rec.created_by || 'system',
        rec.created_at || new Date().toISOString(),
        rec.notes || '',
        JSON.stringify(rec.metadata || {})
      );
  }

  getBackupRecord(backupId) {
    const r = this.db.prepare('SELECT * FROM mgmt_backups WHERE backup_id = ?').get(String(backupId));
    return r ? this._inflateBackup(r) : null;
  }

  listBackupRecords() {
    return this.db
      .prepare('SELECT * FROM mgmt_backups ORDER BY created_at DESC')
      .all()
      .map((r) => this._inflateBackup(r));
  }

  _inflateBackup(r) {
    let metadata = {};
    try {
      metadata = JSON.parse(r.metadata_json || '{}');
    } catch {
      metadata = {};
    }
    return {
      backup_id: r.backup_id,
      kind: r.kind,
      file_path: r.file_path,
      size_bytes: r.size_bytes,
      sha256: r.sha256,
      verified: Boolean(r.verified),
      verified_at: r.verified_at,
      created_by: r.created_by,
      created_at: r.created_at,
      notes: r.notes,
      metadata
    };
  }

  listDeploymentProfiles() {
    return this.db
      .prepare('SELECT * FROM mgmt_deployment_profiles ORDER BY is_builtin DESC, profile_id ASC')
      .all()
      .map((r) => ({
        profile_id: r.profile_id,
        name: r.name,
        description: r.description,
        is_builtin: Boolean(r.is_builtin),
        components: (() => {
          try {
            return JSON.parse(r.components_json || '[]');
          } catch {
            return [];
          }
        })(),
        requirements: (() => {
          try {
            return JSON.parse(r.requirements_json || '{}');
          } catch {
            return {};
          }
        })(),
        created_at: r.created_at,
        updated_at: r.updated_at
      }));
  }

  listJobs(limit = 50) {
    const safeLimit = Math.max(1, Math.min(200, Number(limit) || 50));
    const jobs = this.db
      .prepare('SELECT * FROM mgmt_jobs ORDER BY created_at DESC LIMIT ?')
      .all(safeLimit)
      .map((j) => ({
        ...j,
        rollback_available: Boolean(j.rollback_available),
        source: 'job_orchestrator',
        steps: this.db
          .prepare('SELECT * FROM mgmt_job_steps WHERE job_id = ? ORDER BY step_index ASC')
          .all(j.job_id)
      }));
    const legacyTasks = this.listTasks(safeLimit).map((t) => ({
      job_id: t.task_id,
      kind: t.kind,
      title: t.title,
      status: t.status,
      actor: t.actor,
      progress_pct: t.progress_pct,
      summary: t.summary,
      error_message: t.error_message,
      rollback_available: false,
      created_at: t.created_at,
      started_at: t.started_at,
      finished_at: t.finished_at,
      updated_at: t.finished_at || t.started_at || t.created_at,
      source: 'task_runner',
      steps: t.steps || []
    }));
    return [...jobs, ...legacyTasks]
      .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')))
      .slice(0, safeLimit);
  }

  getJob(jobId) {
    const id = String(jobId || '');
    const row = this.db.prepare('SELECT * FROM mgmt_jobs WHERE job_id = ?').get(id);
    if (row) {
      return {
        ...row,
        rollback_available: Boolean(row.rollback_available),
        source: 'job_orchestrator',
        steps: this.db.prepare('SELECT * FROM mgmt_job_steps WHERE job_id = ? ORDER BY step_index ASC').all(id)
      };
    }
    const legacy = this.getTask(id);
    return legacy ? { ...legacy, job_id: legacy.task_id, source: 'task_runner' } : null;
  }

  listReleases() {
    return this.db
      .prepare('SELECT * FROM mgmt_releases ORDER BY release_date DESC, cached_at DESC')
      .all()
      .map((r) => ({
        release_id: r.release_id,
        release_version: r.release_version,
        release_date: r.release_date,
        source: r.source,
        min_agent_version: r.min_agent_version,
        sha256_verified: Boolean(r.sha256_verified),
        signature_verified: Boolean(r.signature_verified),
        artifact_path: r.artifact_path,
        cached_at: r.cached_at
      }));
  }

  listNodes() {
    return this.db
      .prepare('SELECT * FROM mgmt_nodes ORDER BY updated_at DESC, node_id ASC')
      .all()
      .map((n) => ({
        ...n,
        capabilities: (() => {
          try {
            return JSON.parse(n.capabilities_json || '{}');
          } catch {
            return {};
          }
        })()
      }));
  }

  checkIntegrity() {
    try {
      const row = this.db.prepare('PRAGMA integrity_check;').get();
      const jm = this.db.prepare('PRAGMA journal_mode;').get();
      const result = String(row?.integrity_check || 'unknown');
      return {
        ok: result === 'ok',
        integrity: result,
        journal_mode: String(jm?.journal_mode || 'unknown').toLowerCase()
      };
    } catch (err) {
      return { ok: false, integrity: err.message, journal_mode: 'unknown' };
    }
  }

  close() {
    if (this.isOpen) {
      this.db.close();
      this.isOpen = false;
    }
  }
}
