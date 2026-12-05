-- LCI-SFM Management Agent Schema Migration 002
-- Control Plane Foundation: RBAC role column, Deployment Profiles, Persistent Jobs,
-- Component Registry, Local Release Cache, and End Node Registry.
-- Includes organization_id / site_id / server_id scoping columns for Phase 10 multi-site readiness.

ALTER TABLE mgmt_admins ADD COLUMN role TEXT NOT NULL DEFAULT 'admin';

CREATE TABLE IF NOT EXISTS mgmt_deployment_profiles (
  profile_id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL DEFAULT 'default',
  site_id TEXT NOT NULL DEFAULT 'local-site',
  server_id TEXT NOT NULL DEFAULT 'local-server',
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  is_builtin INTEGER NOT NULL DEFAULT 1,
  components_json TEXT NOT NULL,
  requirements_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS mgmt_jobs (
  job_id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL DEFAULT 'default',
  site_id TEXT NOT NULL DEFAULT 'local-site',
  server_id TEXT NOT NULL DEFAULT 'local-server',
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  status TEXT NOT NULL,
  actor TEXT NOT NULL,
  approved_by TEXT,
  approved_at TEXT,
  progress_pct INTEGER NOT NULL DEFAULT 0,
  summary TEXT NOT NULL DEFAULT '',
  error_message TEXT,
  payload_json TEXT NOT NULL DEFAULT '{}',
  result_json TEXT,
  rollback_available INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  started_at TEXT,
  finished_at TEXT,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_mgmt_jobs_created_at ON mgmt_jobs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_mgmt_jobs_status ON mgmt_jobs(status);

CREATE TABLE IF NOT EXISTS mgmt_job_steps (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id TEXT NOT NULL REFERENCES mgmt_jobs(job_id) ON DELETE CASCADE,
  step_index INTEGER NOT NULL,
  stage TEXT NOT NULL,
  title TEXT NOT NULL,
  status TEXT NOT NULL,
  message TEXT NOT NULL DEFAULT '',
  started_at TEXT,
  finished_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_mgmt_job_steps_job_id ON mgmt_job_steps(job_id, step_index);

CREATE TABLE IF NOT EXISTS mgmt_releases (
  release_id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL DEFAULT 'default',
  site_id TEXT NOT NULL DEFAULT 'local-site',
  server_id TEXT NOT NULL DEFAULT 'local-server',
  release_version TEXT NOT NULL,
  release_date TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'local-offline',
  min_agent_version TEXT NOT NULL DEFAULT '2.0.0',
  manifest_json TEXT NOT NULL,
  sha256_verified INTEGER NOT NULL DEFAULT 0,
  signature_verified INTEGER NOT NULL DEFAULT 0,
  artifact_path TEXT,
  cached_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS mgmt_nodes (
  node_id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL DEFAULT 'default',
  site_id TEXT NOT NULL DEFAULT 'local-site',
  server_id TEXT NOT NULL DEFAULT 'local-server',
  display_name TEXT NOT NULL,
  device_type TEXT NOT NULL,
  adapter_id TEXT NOT NULL,
  lifecycle_state TEXT NOT NULL DEFAULT 'DISCOVERED',
  hardware_model TEXT,
  mac_address TEXT,
  ip_address TEXT,
  firmware_version TEXT,
  software_version TEXT,
  capabilities_json TEXT NOT NULL DEFAULT '{}',
  last_heartbeat_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_mgmt_nodes_state ON mgmt_nodes(lifecycle_state);

-- Seed built-in Deployment Profiles (idempotent)
INSERT OR IGNORE INTO mgmt_deployment_profiles
  (profile_id, name, description, is_builtin, components_json, requirements_json, created_at, updated_at)
VALUES
  (
    'minimal-mgmt',
    'Minimal Management Installation',
    'Host-level Management Agent and privileged helper only. Ideal for preparing an Ubuntu server prior to application stack deployment.',
    1,
    '["lci-sfm-agent","lci-sfm-privd"]',
    '{"min_ram_mb":512,"min_disk_gb":2,"requires_docker":false}',
    '2026-12-05T00:00:00Z',
    '2026-12-05T00:00:00Z'
  ),
  (
    'standard-sfm',
    'Standard LCI-SFM Deployment',
    'Core local-first facility monitoring and control stack: Management Agent, Frontend SPA, Backend API/WS, SQLite database, and authenticated Mosquitto MQTT broker.',
    1,
    '["lci-sfm-agent","lci-sfm-privd","lci_frontend","lci_backend","lci_mqtt_broker","sqlite_db"]',
    '{"min_ram_mb":2048,"min_disk_gb":10,"requires_docker":true}',
    '2026-12-05T00:00:00Z',
    '2026-12-05T00:00:00Z'
  ),
  (
    'full-facility',
    'Full Smart Facility Deployment',
    'Production ICT/server-room deployment including Standard stack, local CA HTTPS termination, UFW LAN CIDR policy, automated backup posture, and End Node provisioning readiness.',
    1,
    '["lci-sfm-agent","lci-sfm-privd","lci_frontend","lci_backend","lci_mqtt_broker","sqlite_db","tls_local_ca","ufw_lan_policy"]',
    '{"min_ram_mb":4096,"min_disk_gb":20,"requires_docker":true}',
    '2026-12-05T00:00:00Z',
    '2026-12-05T00:00:00Z'
  ),
  (
    'custom',
    'Custom Deployment',
    'Administrator-selected component set validated by the dependency and port conflict checker before staging.',
    1,
    '["lci-sfm-agent","lci-sfm-privd"]',
    '{"min_ram_mb":1024,"min_disk_gb":5,"requires_docker":false}',
    '2026-12-05T00:00:00Z',
    '2026-12-05T00:00:00Z'
  );
