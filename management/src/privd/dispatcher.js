// Allowlisted Action Dispatcher for lci-sfm-privd
// Every privileged action is explicitly enumerated and validated; unknown actions or shell strings are rejected.

import fs from 'node:fs';
import path from 'node:path';
import { redactText } from '../security/redactor.js';
import { ValidationError } from '../security/validators.js';
import {
  createManagedBackup,
  discoverExistingBackups,
  restoreManagedBackup,
  verifyManagedBackup
} from './opsBackup.js';
import {
  applyAppEnvPatch,
  readAgentConfig,
  readAppEnv,
  restoreFileSnapshot,
  writeAgentConfig,
  writeComposeAccessOverride
} from './opsConfig.js';
import {
  getContainerLogs,
  getDockerAndServicesStatus,
  probeBackendInternalHealth,
  runGuardedRepoInstall,
  runGuardedRepoUpdate,
  runServiceLifecycle
} from './opsDocker.js';
import { execSafe } from './execSafe.js';
import { applyFirewallPolicy, getFirewallStatus } from './opsFirewall.js';
import {
  applyHostnameChange,
  importTlsBundle,
  inspectServerConfiguration,
  restoreTlsBundle,
  stageNetplanConfig,
  testMqttConnectivity
} from './opsServerConfig.js';
import { ensureAppTlsCerts, ensureMgmtTlsCerts } from './opsTls.js';

export function createPrivDispatcher(envPaths = {}) {
  const projectDir = envPaths.projectDir || process.env.LCI_PROJECT_DIR || '/opt/lci-sfm';
  const etcDir = envPaths.etcDir || process.env.LCI_AGENT_ETC_DIR || '/etc/lci-sfm-agent';
  const varDir = envPaths.varDir || process.env.LCI_AGENT_VAR_DIR || '/var/lib/lci-sfm-agent';
  const logDir = envPaths.logDir || process.env.LCI_AGENT_LOG_DIR || '/var/log/lci-sfm-agent';

  const handlers = {
    'health.ping': async () => ({ ok: true, pid: process.pid }),

    'config.readAll': async () => ({
      agentConfig: readAgentConfig(etcDir, projectDir),
      appEnv: readAppEnv(projectDir)
    }),

    'config.writeAgent': async ({ params }) => {
      if (!params?.config || typeof params.config !== 'object') {
        throw new ValidationError('Missing config object.');
      }
      const current = readAgentConfig(etcDir, projectDir);
      const merged = { ...current, ...params.config };
      const savedPath = writeAgentConfig(merged, etcDir);
      return { savedPath, agentConfig: readAgentConfig(etcDir, projectDir) };
    },

    'config.writeComposeOverride': async ({ params }) => {
      const overridePath = writeComposeAccessOverride(params || {}, etcDir);
      return { overridePath };
    },

    'config.applyAppEnv': async ({ params, actor }) =>
      applyAppEnvPatch({ projectDir, etcDir, patch: params?.patch || {}, actor }),

    'config.restoreEnvSnapshot': async ({ params }) => {
      const snap = String(params?.snapshotPath || '');
      const histRoot = path.resolve(etcDir, 'config-history');
      const resolvedSnap = path.resolve(snap);
      if (!resolvedSnap.startsWith(`${histRoot}${path.sep}`)) {
        throw new ValidationError('Invalid snapshot path.');
      }
      let repoUid = 0;
      let repoGid = 0;
      try {
        const st = fs.statSync(projectDir);
        repoUid = st.uid;
        repoGid = st.gid;
      } catch {
        // ignore
      }
      restoreFileSnapshot(resolvedSnap, path.join(projectDir, '.env'), {
        mode: 0o600,
        uid: repoUid,
        gid: repoGid
      });
      return { ok: true };
    },

    'tls.ensureMgmt': async ({ params, actor }) =>
      ensureMgmtTlsCerts({
        etcDir,
        lanIp: params?.lanIp || '',
        hostnameSan: params?.hostnameSan || 'lci-sfm-mgmt.local',
        forceRegenerateServer: Boolean(params?.forceRegenerateServer),
        actor
      }),

    'tls.ensureApp': async ({ params, actor }) =>
      ensureAppTlsCerts({ projectDir, lanIp: params?.lanIp || '127.0.0.1', actor }),

    'firewall.status': async ({ actor }) => getFirewallStatus({ actor }),

    'firewall.apply': async ({ params, actor }) =>
      applyFirewallPolicy({ ...(params || {}), actor }),

    'server.inspect': async () =>
      inspectServerConfiguration({
        projectDir,
        etcDir,
        netplanDir: envPaths.netplanDir || '/etc/netplan'
      }),

    'server.hostnameApply': async ({ params, actor }) =>
      applyHostnameChange({
        hostname: params?.hostname,
        etcDir,
        sandboxHostnamePath: envPaths.sandboxHostnamePath || null,
        actor
      }),

    'server.netplanStage': async ({ params }) =>
      stageNetplanConfig({ yaml: String(params?.yaml || ''), etcDir }),

    'server.mqttTest': async ({ params }) =>
      testMqttConnectivity({
        host: params?.host,
        port: params?.port,
        timeoutMs: params?.timeoutMs || 2500
      }),

    'server.tlsImport': async ({ params }) =>
      importTlsBundle({
        target: params?.target || 'management',
        certPem: params?.certPem,
        keyPem: params?.keyPem,
        chainPem: params?.chainPem || '',
        etcDir,
        projectDir
      }),

    'server.tlsRestore': async ({ params }) =>
      restoreTlsBundle({
        target: params?.target || 'management',
        backupDir: params?.backupDir,
        etcDir,
        projectDir
      }),

    'docker.status': async ({ actor }) =>
      getDockerAndServicesStatus({ projectDir, actor }),

    'docker.backendHealth': async ({ actor }) =>
      probeBackendInternalHealth({ actor }),

    'docker.lifecycle': async ({ params, actor }) =>
      runServiceLifecycle({
        projectDir,
        etcDir,
        target: params?.target,
        action: params?.action,
        recreate: Boolean(params?.recreate),
        actor
      }),

    'docker.logs': async ({ params, actor }) => ({
      lines: await getContainerLogs({
        containerKey: params?.containerKey,
        lines: params?.lines,
        actor
      })
    }),

    'app.update': async ({ actor }) =>
      runGuardedRepoUpdate({ projectDir, actor }),

    'app.install': async ({ params, actor }) =>
      runGuardedRepoInstall({
        projectDir,
        envOverrides: params?.envOverrides || {},
        offline: Boolean(params?.offline),
        actor
      }),

    'backup.discover': async () => ({
      backups: discoverExistingBackups({ varDir, projectDir })
    }),

    'backup.create': async ({ params, actor }) =>
      createManagedBackup({
        kind: params?.kind,
        notes: params?.notes,
        varDir,
        etcDir,
        projectDir,
        directSourceDbPath: envPaths.directSourceDbPath || null,
        actor
      }),

    'backup.verify': async ({ params, actor }) =>
      verifyManagedBackup({
        backupId: params?.backupId,
        filePath: params?.filePath,
        expectedSha256: params?.expectedSha256 || null,
        varDir,
        projectDir,
        actor
      }),

    'backup.restore': async ({ params, actor }) =>
      restoreManagedBackup({
        backupId: params?.backupId,
        filePath: params?.filePath,
        varDir,
        etcDir,
        projectDir,
        directTargetDbPath: envPaths.directTargetDbPath || null,
        skipContainers: Boolean(envPaths.skipContainers),
        actor
      }),

    'logs.host': async ({ params, actor }) => {
      const source = String(params?.source || 'agent');
      const maxLines = Math.max(10, Math.min(500, Number(params?.lines) || 150));
      if (source === 'priv-ops') {
        const p = path.join(logDir, 'priv-ops.log');
        if (!fs.existsSync(p)) return { lines: [] };
        const all = fs.readFileSync(p, 'utf8').split(/\r?\n/).filter(Boolean);
        return { lines: all.slice(-maxLines).map((l) => redactText(l)) };
      }
      if (source === 'agent' && fs.existsSync('/usr/bin/journalctl')) {
        try {
          const { stdout } = await execSafe(
            '/usr/bin/journalctl',
            ['-u', 'lci-sfm-agent.service', '-n', String(maxLines), '--no-pager', '-o', 'short-iso'],
            { timeoutMs: 6000, actor }
          );
          return { lines: redactText(stdout).split(/\r?\n/).filter(Boolean) };
        } catch {
          return { lines: [] };
        }
      }
      throw new ValidationError(`Unsupported host log source: ${source}`);
    }
  };

  return async function dispatch({ action, params = {}, actor = 'system' }) {
    if (!Object.prototype.hasOwnProperty.call(handlers, action)) {
      const err = new ValidationError(`Forbidden or unknown privileged operation "${action}".`, 'action');
      err.statusCode = 403;
      throw err;
    }
    return handlers[action]({ params, actor });
  };
}
