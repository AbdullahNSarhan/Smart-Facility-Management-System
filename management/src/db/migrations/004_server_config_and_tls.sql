-- LCI-SFM Management Agent Schema Migration 004
-- Milestone M3: Controlled Server Configuration Proposals & Versioned Configuration History.
-- Never stores plaintext private keys or passwords (always redacted before persistence).

CREATE TABLE IF NOT EXISTS mgmt_config_proposals (
  proposal_id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL DEFAULT 'default',
  site_id TEXT NOT NULL DEFAULT 'local-site',
  server_id TEXT NOT NULL DEFAULT 'local-server',
  domain TEXT NOT NULL,
  title TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'PENDING_APPROVAL',
  validation_status TEXT NOT NULL,
  proposed_json TEXT NOT NULL,
  preview_json TEXT NOT NULL,
  validation_json TEXT NOT NULL,
  backup_ref TEXT,
  job_id TEXT,
  created_by TEXT NOT NULL,
  approved_by TEXT,
  approved_at TEXT,
  rejected_by TEXT,
  rejected_at TEXT,
  rejection_reason TEXT,
  error_message TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_mgmt_config_proposals_status
  ON mgmt_config_proposals(status, created_at DESC);

CREATE TABLE IF NOT EXISTS mgmt_config_history (
  snapshot_id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL DEFAULT 'default',
  site_id TEXT NOT NULL DEFAULT 'local-site',
  server_id TEXT NOT NULL DEFAULT 'local-server',
  domain TEXT NOT NULL,
  proposal_id TEXT,
  job_id TEXT,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  summary TEXT NOT NULL,
  before_json TEXT NOT NULL DEFAULT '{}',
  after_json TEXT NOT NULL DEFAULT '{}',
  backup_ref TEXT,
  rollback_supported INTEGER NOT NULL DEFAULT 1,
  rolled_back_at TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_mgmt_config_history_domain
  ON mgmt_config_history(domain, created_at DESC);
