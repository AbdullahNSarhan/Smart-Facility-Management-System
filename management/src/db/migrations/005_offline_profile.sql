-- LCI-SFM Management Agent Schema Migration 005
-- Adds Offline / Air-Gapped Deployment Profile for unified GUI deployment selection.

INSERT OR IGNORE INTO mgmt_deployment_profiles
  (profile_id, name, description, is_builtin, components_json, requirements_json, created_at, updated_at)
VALUES
  (
    'offline-airgap',
    'Offline / Air-Gapped Deployment',
    'Complete LCI-SFM stack deployed from a locally staged offline bundle without internet connectivity (requires pre-loaded Docker images and bundle checksum verification).',
    1,
    '["lci-sfm-agent","lci-sfm-privd","lci_frontend","lci_backend","lci_mqtt_broker","sqlite_db"]',
    '{"min_ram_mb":2048,"min_disk_gb":10,"requires_docker":true,"offline_bundle":true}',
    '2026-12-05T00:00:00Z',
    '2026-12-05T00:00:00Z'
  );
