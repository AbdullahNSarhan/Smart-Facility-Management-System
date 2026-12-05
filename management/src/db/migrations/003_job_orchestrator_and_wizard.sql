-- LCI-SFM Management Agent Schema Migration 003
-- Milestone M2: Persistent Job Orchestrator, Resource Locks, Deployment Plans & 14-Stage Wizard State.

ALTER TABLE mgmt_jobs ADD COLUMN operation TEXT NOT NULL DEFAULT '';
ALTER TABLE mgmt_jobs ADD COLUMN current_step TEXT;
ALTER TABLE mgmt_jobs ADD COLUMN idempotency_key TEXT;
ALTER TABLE mgmt_jobs ADD COLUMN resource_key TEXT;
ALTER TABLE mgmt_jobs ADD COLUMN cancel_requested INTEGER NOT NULL DEFAULT 0;
ALTER TABLE mgmt_jobs ADD COLUMN cancellable INTEGER NOT NULL DEFAULT 1;
ALTER TABLE mgmt_jobs ADD COLUMN retry_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE mgmt_jobs ADD COLUMN max_retries INTEGER NOT NULL DEFAULT 2;
ALTER TABLE mgmt_jobs ADD COLUMN recovery_state TEXT;
ALTER TABLE mgmt_jobs ADD COLUMN recovery_reason TEXT;
ALTER TABLE mgmt_jobs ADD COLUMN plan_json TEXT;
ALTER TABLE mgmt_jobs ADD COLUMN rejected_by TEXT;
ALTER TABLE mgmt_jobs ADD COLUMN rejected_at TEXT;
ALTER TABLE mgmt_jobs ADD COLUMN rejection_reason TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_mgmt_jobs_idempotency
  ON mgmt_jobs(idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_mgmt_jobs_resource
  ON mgmt_jobs(resource_key, status);

CREATE TABLE IF NOT EXISTS mgmt_resource_locks (
  resource_key TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES mgmt_jobs(job_id) ON DELETE CASCADE,
  acquired_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS mgmt_deployment_plans (
  plan_id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL DEFAULT 'default',
  site_id TEXT NOT NULL DEFAULT 'local-site',
  server_id TEXT NOT NULL DEFAULT 'local-server',
  profile_id TEXT NOT NULL,
  status TEXT NOT NULL,
  selected_components_json TEXT NOT NULL,
  resolved_components_json TEXT NOT NULL,
  plan_json TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_mgmt_plans_created ON mgmt_deployment_plans(created_at DESC);

CREATE TABLE IF NOT EXISTS mgmt_wizard_state (
  singleton_id INTEGER PRIMARY KEY CHECK (singleton_id = 1),
  current_stage INTEGER NOT NULL DEFAULT 1,
  state_json TEXT NOT NULL DEFAULT '{}',
  active_job_id TEXT,
  active_plan_id TEXT,
  updated_by TEXT,
  updated_at TEXT NOT NULL
);
