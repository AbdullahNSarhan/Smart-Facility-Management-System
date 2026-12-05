// Controlled Server Configuration & Access Management Service (Milestone M3)
// Lifecycle: Inspect -> Validate -> Preview -> Backup -> Approve -> Stage -> Apply -> Verify -> Commit or Rollback
// Never persists or returns plaintext private keys or passwords.

import crypto from 'node:crypto';
import os from 'node:os';
import { isValidIpv4 } from '../security/cidrGuard.js';
import { redactObject } from '../security/redactor.js';
import { ValidationError } from '../security/validators.js';
import {
  buildAndValidateNetplan,
  validateHostnameValue,
  validateTlsBundle
} from '../privd/opsServerConfig.js';
import { discoverNetworkInterfaces } from './networkInspector.js';

function safeJson(text, fallback) {
  try {
    return text ? JSON.parse(text) : fallback;
  } catch {
    return fallback;
  }
}

export class ServerConfigService {
  constructor({ db, privClient, listenerManager, getConfig, projectDir }) {
    this.db = db;
    this.privClient = privClient;
    this.listenerManager = listenerManager;
    this.getConfig = getConfig;
    this.projectDir = projectDir;
    // Ephemeral in-memory staging for TLS private keys until proposal approval/rejection (never persisted to SQLite)
    this._stagedSecrets = new Map();
  }

  async getFullInventory() {
    const cfg = this.getConfig();
    const [privInspect, interfaces, fwStatus] = await Promise.all([
      this.privClient.call('server.inspect', {}).catch(() => ({
        hostname: os.hostname(),
        dns_servers: [],
        netplan_files: [],
        mqtt: { bind_ip: '127.0.0.1', port: 1883, username: 'lci_backend', password_configured: false, tls_enabled: false },
        certificates: []
      })),
      discoverNetworkInterfaces().catch(() => []),
      this.privClient.call('firewall.status', {}).catch(() => ({
        ufw_installed: false,
        ufw_active: false,
        managed_ufw_rules: []
      }))
    ]);

    const mqttProbe = await this.privClient
      .call('server.mqttTest', {
        host: privInspect.mqtt?.bind_ip || '127.0.0.1',
        port: privInspect.mqtt?.port || 1883,
        timeoutMs: 1800
      })
      .catch((err) => ({ ok: false, error: err.message }));

    const listenerStatus = this.listenerManager.getStatus();
    const accessMode = cfg.access_mode || 'LOCAL_ONLY';
    const exposureWarnings = [];
    if (accessMode !== 'LOCAL_ONLY' && !fwStatus?.ufw_active) {
      exposureWarnings.push('Management Agent is LAN-accessible while UFW host firewall is inactive.');
    }
    if ((cfg.allowed_cidrs || []).includes('0.0.0.0/0')) {
      exposureWarnings.push('CRITICAL: 0.0.0.0/0 is present in allowed_cidrs (public exposure risk).');
    }
    if (privInspect.mqtt?.bind_ip && privInspect.mqtt.bind_ip !== '127.0.0.1' && !privInspect.mqtt.tls_enabled) {
      exposureWarnings.push('MQTT broker is bound beyond loopback without TLS enabled.');
    }

    return {
      hostname: privInspect.hostname || os.hostname(),
      platform: os.platform(),
      arch: os.arch(),
      kernel: os.release(),
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
      cpu_count: os.cpus().length,
      memory_total_mb: Math.round(os.totalmem() / 1024 ** 2),
      memory_free_mb: Math.round(os.freemem() / 1024 ** 2),
      interfaces,
      dns_servers: privInspect.dns_servers || [],
      netplan_files: privInspect.netplan_files || [],
      mqtt: {
        ...privInspect.mqtt,
        probe: mqttProbe
      },
      certificates: privInspect.certificates || [],
      access: {
        access_mode: accessMode,
        mgmt_port: cfg.mgmt_port || 9443,
        lan_interface: cfg.lan_interface || '',
        lan_ip: cfg.lan_ip || '',
        allowed_cidrs: cfg.allowed_cidrs || [],
        listeners: listenerStatus.listeners || [],
        urls: listenerStatus.urls || [],
        firewall: fwStatus,
        exposure_warnings: exposureWarnings
      }
    };
  }

  validateHostname(hostname) {
    const check = validateHostnameValue(hostname);
    return {
      domain: 'hostname',
      valid: check.valid,
      status: check.valid ? 'VALID' : 'BLOCKED',
      errors: check.errors,
      warnings: check.valid
        ? ['Changing hostname may require regenerating TLS SAN certificates if hostname SAN is used.']
        : [],
      preview: {
        current_hostname: os.hostname(),
        proposed_hostname: check.value
      }
    };
  }

  async validateNetwork(input = {}) {
    const interfaces = await discoverNetworkInterfaces().catch(() => []);
    const knownInterfaces = interfaces.map((i) => i.name);
    const existingIps = [];
    for (const nic of interfaces) {
      for (const addr of nic.addresses || []) {
        existingIps.push({ iface: nic.name, ip: addr.ip });
      }
    }
    const res = buildAndValidateNetplan({
      iface: input.iface,
      mode: input.mode,
      ipCidr: input.ip_cidr,
      gateway: input.gateway,
      dnsServers: input.dns_servers,
      knownInterfaces: input.skip_host_iface_check ? [] : knownInterfaces,
      existingIps
    });
    return {
      domain: 'network',
      valid: res.valid,
      status: res.valid ? 'VALID_WITH_WARNINGS' : 'BLOCKED',
      errors: res.errors,
      warnings: res.warnings,
      preview: {
        parsed: res.parsed,
        netplan_yaml: res.preview_yaml
      }
    };
  }

  async validateMqtt(input = {}) {
    const errors = [];
    const warnings = [];
    const bindIp = String(input.bind_ip || '127.0.0.1').trim();
    const port = Number(input.port || 1883);
    const username = String(input.username || 'lci_backend').trim();
    const tlsEnabled = Boolean(input.tls_enabled);

    if (!isValidIpv4(bindIp) && bindIp !== '0.0.0.0') {
      errors.push(`Invalid MQTT bind IPv4 address '${bindIp}'.`);
    }
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      errors.push(`Invalid MQTT port '${port}'.`);
    }
    if (!username || username.length > 64 || !/^[a-zA-Z0-9._-]+$/.test(username)) {
      errors.push('MQTT username must be 1-64 alphanumeric/._- characters.');
    }
    if (bindIp !== '127.0.0.1' && !tlsEnabled) {
      warnings.push('Binding MQTT beyond loopback without TLS exposes facility telemetry on the LAN.');
    }

    const probe = errors.length === 0 && input.test_connection !== false
      ? await this.privClient.call('server.mqttTest', { host: bindIp === '0.0.0.0' ? '127.0.0.1' : bindIp, port, timeoutMs: 2000 }).catch((e) => ({ ok: false, error: e.message }))
      : null;

    if (probe && !probe.ok && input.require_reachable) {
      errors.push(`MQTT broker at ${bindIp}:${port} is unreachable (${probe.error}).`);
    } else if (probe && !probe.ok) {
      warnings.push(`Live probe to ${bindIp}:${port} did not connect (${probe.error}); verify broker binding before switching.`);
    }

    return {
      domain: 'mqtt',
      valid: errors.length === 0,
      status: errors.length > 0 ? 'BLOCKED' : warnings.length > 0 ? 'VALID_WITH_WARNINGS' : 'VALID',
      errors,
      warnings,
      probe,
      preview: {
        MQTT_BIND_IP: bindIp,
        MQTT_PORT: String(port),
        MQTT_USERNAME: username,
        MQTT_TLS_ENABLED: tlsEnabled ? 'true' : 'false'
      }
    };
  }

  validateTls(input = {}) {
    const target = input.target === 'dashboard' ? 'dashboard' : 'management';
    const check = validateTlsBundle({
      certPem: input.cert_pem,
      keyPem: input.key_pem,
      chainPem: input.chain_pem || ''
    });
    return {
      domain: 'tls',
      valid: check.valid,
      status: check.valid ? (check.warnings.length ? 'VALID_WITH_WARNINGS' : 'VALID') : 'BLOCKED',
      errors: check.errors,
      warnings: check.warnings,
      preview: {
        target,
        cert_info: check.cert_info,
        private_key_provided: Boolean(input.key_pem),
        chain_provided: Boolean(input.chain_pem && String(input.chain_pem).trim())
      }
    };
  }

  async createProposal({ domain, input, actor, clientIp = '127.0.0.1' }) {
    let validation;
    let title;
    if (domain === 'hostname') {
      validation = this.validateHostname(input.hostname);
      title = `Change hostname to ${validation.preview.proposed_hostname || 'invalid'}`;
    } else if (domain === 'network') {
      validation = await this.validateNetwork(input);
      title = `Stage Netplan config for ${input.iface || 'NIC'} (${input.mode || 'dhcp'})`;
    } else if (domain === 'mqtt') {
      validation = await this.validateMqtt(input);
      title = `Update MQTT config (${input.bind_ip || '127.0.0.1'}:${input.port || 1883})`;
    } else if (domain === 'tls') {
      validation = this.validateTls(input);
      title = `Import ${input.target === 'dashboard' ? 'Dashboard' : 'Management'} TLS certificate`;
    } else {
      throw new ValidationError(`Unsupported configuration domain '${domain}'.`, 'domain');
    }

    if (!validation.valid) {
      const err = new ValidationError(validation.errors.join(' '), domain);
      err.validation = validation;
      throw err;
    }

    const now = new Date().toISOString();
    const proposalId = `cfg_${domain}_${crypto.randomBytes(4).toString('hex')}`;

    // Strip any secret fields before persisting to SQLite
    const sanitizedProposed = redactObject({
      ...input,
      key_pem: input.key_pem ? '[STAGED_IN_MEMORY_REDACTED]' : undefined,
      password: input.password ? '[REDACTED]' : undefined
    });

    if (domain === 'tls') {
      this._stagedSecrets.set(proposalId, {
        certPem: input.cert_pem,
        keyPem: input.key_pem,
        chainPem: input.chain_pem || '',
        target: input.target === 'dashboard' ? 'dashboard' : 'management'
      });
    }

    this.db.db
      .prepare(
        `INSERT INTO mgmt_config_proposals
         (proposal_id, domain, title, status, validation_status, proposed_json, preview_json, validation_json, created_by, created_at, updated_at)
         VALUES (?, ?, ?, 'PENDING_APPROVAL', ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        proposalId,
        domain,
        title,
        validation.status,
        JSON.stringify(sanitizedProposed),
        JSON.stringify(redactObject(validation.preview || {})),
        JSON.stringify({ errors: validation.errors, warnings: validation.warnings }),
        String(actor || 'system'),
        now,
        now
      );

    this.db.appendAudit({
      actor,
      ipAddress: clientIp,
      action: 'SERVER_CONFIG_PROPOSED',
      target: proposalId,
      outcome: 'SUCCESS',
      details: { domain, title, validation_status: validation.status }
    });

    return this.getProposal(proposalId);
  }

  _inflateProposal(row) {
    if (!row) return null;
    return {
      proposal_id: row.proposal_id,
      domain: row.domain,
      title: row.title,
      status: row.status,
      validation_status: row.validation_status,
      proposed: safeJson(row.proposed_json, {}),
      preview: safeJson(row.preview_json, {}),
      validation: safeJson(row.validation_json, {}),
      backup_ref: row.backup_ref || null,
      job_id: row.job_id || null,
      created_by: row.created_by,
      approved_by: row.approved_by || null,
      approved_at: row.approved_at || null,
      rejected_by: row.rejected_by || null,
      rejected_at: row.rejected_at || null,
      rejection_reason: row.rejection_reason || null,
      error_message: row.error_message || null,
      created_at: row.created_at,
      updated_at: row.updated_at
    };
  }

  getProposal(proposalId) {
    const row = this.db.db
      .prepare('SELECT * FROM mgmt_config_proposals WHERE proposal_id = ?')
      .get(String(proposalId || ''));
    return this._inflateProposal(row);
  }

  listProposals(limit = 50) {
    const safeLimit = Math.max(1, Math.min(200, Number(limit) || 50));
    return this.db.db
      .prepare('SELECT * FROM mgmt_config_proposals ORDER BY created_at DESC LIMIT ?')
      .all(safeLimit)
      .map((r) => this._inflateProposal(r));
  }

  listHistory(limit = 50) {
    const safeLimit = Math.max(1, Math.min(200, Number(limit) || 50));
    return this.db.db
      .prepare('SELECT * FROM mgmt_config_history ORDER BY created_at DESC LIMIT ?')
      .all(safeLimit)
      .map((r) => ({
        snapshot_id: r.snapshot_id,
        domain: r.domain,
        proposal_id: r.proposal_id,
        job_id: r.job_id,
        actor: r.actor,
        action: r.action,
        summary: r.summary,
        before: safeJson(r.before_json, {}),
        after: safeJson(r.after_json, {}),
        backup_ref: r.backup_ref,
        rollback_supported: Boolean(r.rollback_supported),
        rolled_back_at: r.rolled_back_at || null,
        created_at: r.created_at
      }));
  }

  _recordHistory({ domain, proposalId, actor, action, summary, before = {}, after = {}, backupRef = null, rollbackSupported = true }) {
    const now = new Date().toISOString();
    const snapshotId = `snap_${domain}_${crypto.randomBytes(4).toString('hex')}`;
    this.db.db
      .prepare(
        `INSERT INTO mgmt_config_history
         (snapshot_id, domain, proposal_id, actor, action, summary, before_json, after_json, backup_ref, rollback_supported, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        snapshotId,
        domain,
        proposalId || null,
        String(actor || 'system'),
        action,
        summary,
        JSON.stringify(redactObject(before)),
        JSON.stringify(redactObject(after)),
        backupRef || null,
        rollbackSupported ? 1 : 0,
        now
      );
    return snapshotId;
  }

  async approveProposal(proposalId, { actor, clientIp = '127.0.0.1' }) {
    const prop = this.getProposal(proposalId);
    if (!prop) {
      const err = new Error(`Configuration proposal ${proposalId} not found.`);
      err.statusCode = 404;
      throw err;
    }
    if (prop.status !== 'PENDING_APPROVAL') {
      const err = new Error(`Proposal ${proposalId} is in state ${prop.status} and cannot be approved.`);
      err.statusCode = 409;
      throw err;
    }

    const now = new Date().toISOString();
    try {
      let applyResult = {};
      let backupRef = null;
      let beforeState = {};
      let afterState = prop.preview || {};

      if (prop.domain === 'hostname') {
        applyResult = await this.privClient.call('server.hostnameApply', {
          hostname: prop.preview?.proposed_hostname
        });
        beforeState = { hostname: applyResult.previous_hostname || prop.preview?.current_hostname || os.hostname() };
        backupRef = applyResult.backup_ref || null;
        afterState = { hostname: applyResult.hostname };
      } else if (prop.domain === 'network') {
        // Safe staging only — never silently replace live Netplan remotely without maintenance window
        applyResult = await this.privClient.call('server.netplanStage', {
          yaml: prop.preview?.netplan_yaml || ''
        });
        backupRef = applyResult.staged_path || null;
        afterState = {
          ...prop.preview?.parsed,
          staged_path: applyResult.staged_path,
          applied_live: false
        };
      } else if (prop.domain === 'mqtt') {
        const beforeAll = await this.privClient.call('config.readAll', {}).catch(() => ({ appEnv: {} }));
        beforeState = {
          MQTT_BIND_IP: beforeAll.appEnv?.MQTT_BIND_IP || '127.0.0.1',
          MQTT_PORT: beforeAll.appEnv?.MQTT_PORT || '1883'
        };
        const patch = {
          MQTT_BIND_IP: prop.preview?.MQTT_BIND_IP,
          MQTT_PORT: prop.preview?.MQTT_PORT
        };
        applyResult = await this.privClient.call('config.applyAppEnv', { patch });
        backupRef = applyResult.backupPath || applyResult.snapshotPath || null;
        afterState = patch;
      } else if (prop.domain === 'tls') {
        const staged = this._stagedSecrets.get(proposalId);
        if (!staged) {
          throw new Error('Staged TLS private key is no longer in memory (re-submit proposal to import).');
        }
        try {
          applyResult = await this.privClient.call('server.tlsImport', staged);
          backupRef = applyResult.backup_ref || null;
          afterState = { target: staged.target, cert_info: applyResult.cert_info };
        } finally {
          this._stagedSecrets.delete(proposalId);
        }
      }

      const finalStatus = prop.domain === 'network' ? 'STAGED' : 'APPLIED';
      this.db.db
        .prepare(
          `UPDATE mgmt_config_proposals
           SET status = ?, approved_by = ?, approved_at = ?, backup_ref = ?, updated_at = ?
           WHERE proposal_id = ?`
        )
        .run(finalStatus, String(actor), now, backupRef, now, proposalId);

      const snapshotId = this._recordHistory({
        domain: prop.domain,
        proposalId,
        actor,
        action: finalStatus,
        summary: prop.title,
        before: beforeState,
        after: afterState,
        backupRef,
        rollbackSupported: Boolean(backupRef || prop.domain === 'hostname')
      });

      this.db.appendAudit({
        actor,
        ipAddress: clientIp,
        action: 'SERVER_CONFIG_APPLIED',
        target: proposalId,
        outcome: 'SUCCESS',
        details: { domain: prop.domain, status: finalStatus, snapshot_id: snapshotId }
      });

      return { proposal: this.getProposal(proposalId), snapshot_id: snapshotId, result: redactObject(applyResult) };
    } catch (err) {
      this._stagedSecrets.delete(proposalId);
      this.db.db
        .prepare(
          `UPDATE mgmt_config_proposals
           SET status = 'FAILED', error_message = ?, updated_at = ?
           WHERE proposal_id = ?`
        )
        .run(err.message, now, proposalId);
      this.db.appendAudit({
        actor,
        ipAddress: clientIp,
        action: 'SERVER_CONFIG_APPLY_FAILED',
        target: proposalId,
        outcome: 'FAILURE',
        details: { domain: prop.domain, error: err.message }
      });
      throw err;
    }
  }

  rejectProposal(proposalId, { actor, reason = 'Rejected by administrator', clientIp = '127.0.0.1' }) {
    const prop = this.getProposal(proposalId);
    if (!prop) {
      const err = new Error(`Configuration proposal ${proposalId} not found.`);
      err.statusCode = 404;
      throw err;
    }
    if (prop.status !== 'PENDING_APPROVAL') {
      const err = new Error(`Proposal ${proposalId} is in state ${prop.status} and cannot be rejected.`);
      err.statusCode = 409;
      throw err;
    }
    this._stagedSecrets.delete(proposalId);
    const now = new Date().toISOString();
    this.db.db
      .prepare(
        `UPDATE mgmt_config_proposals
         SET status = 'REJECTED', rejected_by = ?, rejected_at = ?, rejection_reason = ?, updated_at = ?
         WHERE proposal_id = ?`
      )
      .run(String(actor), now, String(reason), now, proposalId);

    this.db.appendAudit({
      actor,
      ipAddress: clientIp,
      action: 'SERVER_CONFIG_REJECTED',
      target: proposalId,
      outcome: 'SUCCESS',
      details: { domain: prop.domain, reason }
    });
    return this.getProposal(proposalId);
  }

  async rollbackHistorySnapshot(snapshotId, { actor, clientIp = '127.0.0.1' }) {
    const row = this.db.db
      .prepare('SELECT * FROM mgmt_config_history WHERE snapshot_id = ?')
      .get(String(snapshotId || ''));
    if (!row) {
      const err = new Error(`Configuration snapshot ${snapshotId} not found.`);
      err.statusCode = 404;
      throw err;
    }
    if (!row.rollback_supported) {
      const err = new Error(`Snapshot ${snapshotId} does not support automated rollback.`);
      err.statusCode = 409;
      throw err;
    }

    const before = safeJson(row.before_json, {});
    const after = safeJson(row.after_json, {});
    if (row.domain === 'hostname' && before.hostname) {
      await this.privClient.call('server.hostnameApply', { hostname: before.hostname });
    } else if (row.domain === 'mqtt' && row.backup_ref) {
      await this.privClient.call('config.restoreEnvSnapshot', { snapshotPath: row.backup_ref });
    } else if (row.domain === 'tls' && row.backup_ref) {
      await this.privClient.call('server.tlsRestore', {
        target: after.target || 'management',
        backupDir: row.backup_ref
      });
    } else {
      throw new Error(`No restorable backup artifact available for snapshot ${snapshotId}.`);
    }

    const now = new Date().toISOString();
    this.db.db
      .prepare('UPDATE mgmt_config_history SET rolled_back_at = ? WHERE snapshot_id = ?')
      .run(now, snapshotId);

    this._recordHistory({
      domain: row.domain,
      proposalId: row.proposal_id,
      actor,
      action: 'ROLLED_BACK',
      summary: `Rolled back snapshot ${snapshotId}`,
      before: after,
      after: before,
      backupRef: null,
      rollbackSupported: false
    });

    this.db.appendAudit({
      actor,
      ipAddress: clientIp,
      action: 'SERVER_CONFIG_ROLLED_BACK',
      target: snapshotId,
      outcome: 'SUCCESS',
      details: { domain: row.domain }
    });
    return { ok: true, snapshot_id: snapshotId, domain: row.domain, rolled_back_at: now };
  }
}
