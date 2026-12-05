-- ============================================================================
-- LCI-SFM Independent Management Agent Core Schema (001_mgmt_core.sql)
-- Stored in /var/lib/lci-sfm-agent/mgmt.db (completely separate from app DB)
-- ============================================================================

CREATE TABLE IF NOT EXISTS mgmt_admins (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  must_change_password INTEGER NOT NULL DEFAULT 1,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS mgmt_sessions (
  session_id TEXT PRIMARY KEY,
  admin_id INTEGER NOT NULL REFERENCES mgmt_admins(id) ON DELETE CASCADE,
  token_verifier TEXT NOT NULL UNIQUE,
  csrf_token TEXT NOT NULL,
  ip_address TEXT NOT NULL,
  user_agent TEXT NOT NULL DEFAULT '',
  created_at_ms INTEGER NOT NULL,
  last_seen_at_ms INTEGER NOT NULL,
  idle_expires_at_ms INTEGER NOT NULL,
  abs_expires_at_ms INTEGER NOT NULL,
  revoked_at_ms INTEGER
);

CREATE INDEX IF NOT EXISTS idx_mgmt_sessions_verifier ON mgmt_sessions(token_verifier);
CREATE INDEX IF NOT EXISTS idx_mgmt_sessions_admin ON mgmt_sessions(admin_id);

CREATE TABLE IF NOT EXISTS mgmt_login_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  timestamp_ms INTEGER NOT NULL,
  username TEXT NOT NULL,
  ip_address TEXT NOT NULL,
  outcome TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  user_agent TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_mgmt_login_ip_ts ON mgmt_login_events(ip_address, timestamp_ms DESC);
CREATE INDEX IF NOT EXISTS idx_mgmt_login_user_ts ON mgmt_login_events(username, timestamp_ms DESC);

CREATE TABLE IF NOT EXISTS mgmt_tasks (
  task_id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  status TEXT NOT NULL,
  actor TEXT NOT NULL,
  created_at TEXT NOT NULL,
  started_at TEXT,
  finished_at TEXT,
  progress_pct INTEGER NOT NULL DEFAULT 0,
  summary TEXT NOT NULL DEFAULT '',
  error_message TEXT,
  steps_json TEXT NOT NULL DEFAULT '[]',
  result_json TEXT
);

CREATE INDEX IF NOT EXISTS idx_mgmt_tasks_created ON mgmt_tasks(created_at DESC);

CREATE TABLE IF NOT EXISTS mgmt_backups (
  backup_id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  file_path TEXT NOT NULL UNIQUE,
  size_bytes INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  verified INTEGER NOT NULL DEFAULT 0,
  verified_at TEXT,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  metadata_json TEXT NOT NULL DEFAULT '{}'
);

CREATE INDEX IF NOT EXISTS idx_mgmt_backups_created ON mgmt_backups(created_at DESC);

CREATE TABLE IF NOT EXISTS mgmt_audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  timestamp TEXT NOT NULL,
  actor TEXT NOT NULL,
  ip_address TEXT NOT NULL DEFAULT '',
  action TEXT NOT NULL,
  target TEXT NOT NULL DEFAULT '',
  outcome TEXT NOT NULL,
  details_json TEXT NOT NULL DEFAULT '{}',
  prev_hash TEXT NOT NULL,
  entry_hash TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_mgmt_audit_ts ON mgmt_audit_log(id DESC);
