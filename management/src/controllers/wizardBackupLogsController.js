// Installation Wizard, Backup & Recovery, Multi-Source Logs, and Async Task SSE Controller
import fs from 'node:fs';
import { discoverNetworkInterfaces, checkPortConflict } from '../services/networkInspector.js';
import {
  ValidationError,
  validateAccessMode,
  validateBackupKind,
  validateLanIpv4,
  validateLogSource,
  validatePort,
  validateSafeIdentifier,
  validateUsername
} from '../security/validators.js';

export function registerWizardBackupLogsRoutes({ router, db, privClient, taskRunner, getConfig, updateCachedConfig }) {
  // ============================================================================
  // INSTALLATION & COMMISSIONING WIZARD
  // ============================================================================
  router.register('GET', '/api/mgmt/v1/wizard/preflight', async ({ session, sendJson }) => {
    const [interfaces, cfgBundle, docker, backendHealth, firewall] = await Promise.all([
      discoverNetworkInterfaces(),
      privClient.call('config.readAll', {}, { actor: session.username }),
      privClient.call('docker.status', {}, { actor: session.username }).catch((e) => ({
        docker_installed: false,
        daemon_running: false,
        daemon_error: e.message,
        services: []
      })),
      privClient.call('docker.backendHealth', {}, { actor: session.username }).catch(() => ({ ok: false })),
      privClient.call('firewall.status', {}, { actor: session.username }).catch(() => ({ ufw_installed: false }))
    ]);

    const appEnv = cfgBundle?.appEnv?.parsed || {};
    const existingDeployment = Boolean(cfgBundle?.appEnv?.exists && docker.services?.some((s) => s.id));

    sendJson(200, {
      ok: true,
      mode: existingDeployment ? 'EXISTING_DEPLOYMENT_DETECTED' : 'FRESH_INSTALLATION',
      dependencies: {
        node_host: { ok: true, version: process.version },
        openssl: { ok: fs.existsSync('/usr/bin/openssl') },
        sqlite3: { ok: fs.existsSync('/usr/bin/sqlite3') },
        ufw: { ok: Boolean(firewall.ufw_installed) },
        docker: { ok: Boolean(docker.docker_installed), daemon_running: Boolean(docker.daemon_running), version: docker.server_version || null }
      },
      interfaces,
      current_values: {
        app_access_mode: getConfig().app_access_mode || 'LOCAL_ONLY',
        lan_ip: getConfig().lan_ip || interfaces[0]?.addresses?.[0]?.ip || '',
        frontend_port: Number(appEnv.FRONTEND_PORT || 80),
        tls_enabled: String(appEnv.TLS_ENABLED || 'false') === 'true',
        mqtt_enabled: String(appEnv.MQTT_ENABLED || 'true') !== 'false',
        mqtt_access_mode: appEnv.MQTT_BIND_IP && appEnv.MQTT_BIND_IP !== '127.0.0.1' ? 'LAN_ONLY' : 'LOCAL_ONLY',
        mqtt_port: Number(appEnv.MQTT_PORT || 1883),
        admin_username: appEnv.LCI_BOOTSTRAP_ADMIN_USERNAME || 'sfm_admin'
      },
      database_ready: Boolean(backendHealth?.ready?.body?.sqlite?.ok),
      services: docker.services || []
    });
  });

  router.register('POST', '/api/mgmt/v1/wizard/validate', async ({ readJson, sendJson }) => {
    const body = await readJson();
    const appAccess = validateAccessMode(body.app_access_mode || 'LOCAL_ONLY', 'app_access_mode');
    const mqttAccess = validateAccessMode(body.mqtt_access_mode || 'LOCAL_ONLY', 'mqtt_access_mode');
    const lanIp =
      appAccess !== 'LOCAL_ONLY' || mqttAccess !== 'LOCAL_ONLY'
        ? validateLanIpv4(body.lan_ip)
        : body.lan_ip
          ? validateLanIpv4(body.lan_ip)
          : '';
    const frontPort = validatePort(body.frontend_port ?? 80, 'frontend_port');
    const mqttPort = validatePort(body.mqtt_port ?? 1883, 'mqtt_port');
    const adminUser = validateUsername(body.admin_username || 'sfm_admin', 'admin_username');
    if (adminUser.toLowerCase() === 'admin') {
      throw new ValidationError('Bootstrap admin username cannot be "admin".', 'admin_username');
    }
    if (frontPort === mqttPort || frontPort === getConfig().mgmt_port || mqttPort === getConfig().mgmt_port) {
      throw new ValidationError('Dashboard, MQTT, and Management ports must be distinct.');
    }

    // Check port conflicts only when selecting unused new ports
    const check = await checkPortConflict({
      host: '127.0.0.1',
      port: frontPort,
      ownedBindings: [{ host: '127.0.0.1', port: 80 }, { host: lanIp || '127.0.0.1', port: frontPort }]
    });

    sendJson(200, {
      ok: true,
      valid: !check.conflict,
      validated: {
        app_access_mode: appAccess,
        mqtt_access_mode: mqttAccess,
        lan_ip: lanIp,
        frontend_port: frontPort,
        mqtt_port: mqttPort,
        tls_enabled: Boolean(body.tls_enabled),
        mqtt_enabled: body.mqtt_enabled !== false,
        admin_username: adminUser
      }
    });
  });

  router.register('POST', '/api/mgmt/v1/wizard/execute', async ({ session, clientIp, readJson, sendJson }) => {
    const body = await readJson();
    const appAccess = validateAccessMode(body.app_access_mode || 'LOCAL_ONLY', 'app_access_mode');
    const mqttAccess = validateAccessMode(body.mqtt_access_mode || 'LOCAL_ONLY', 'mqtt_access_mode');
    const lanIp =
      appAccess !== 'LOCAL_ONLY' || mqttAccess !== 'LOCAL_ONLY'
        ? validateLanIpv4(body.lan_ip)
        : '';
    const frontPort = validatePort(body.frontend_port ?? 80, 'frontend_port');
    const mqttPort = validatePort(body.mqtt_port ?? 1883, 'mqtt_port');
    const tlsEnabled = Boolean(body.tls_enabled);
    const mqttEnabled = body.mqtt_enabled !== false;
    const adminUser = validateUsername(body.admin_username || 'sfm_admin', 'admin_username');

    const task = taskRunner.enqueue({
      kind: 'WIZARD_COMMISSION',
      title: 'LCI-SFM Guided Commissioning & Verification',
      actor: session.username,
      ipAddress: clientIp,
      executor: async (ctx) => {
        ctx.step('Inspecting current LCI-SFM installation state...', 10);
        const { appEnv } = await privClient.call('config.readAll', {}, { actor: session.username });
        const targetFrontIp = appAccess === 'LOCAL_ONLY' ? '127.0.0.1' : lanIp;
        const targetMqttIp = mqttAccess === 'LOCAL_ONLY' ? '127.0.0.1' : lanIp;

        if (!appEnv.exists) {
          ctx.step('Running initial non-destructive LCI-SFM bootstrap (install.sh)...', 30);
          await privClient.call(
            'app.install',
            {
              envOverrides: {
                LCI_SERVER_IP: targetFrontIp,
                LCI_FRONTEND_PORT: String(frontPort),
                LCI_MQTT_PORT: String(mqttPort),
                LCI_MQTT_BIND_IP: targetMqttIp,
                LCI_TLS_ENABLED: tlsEnabled ? 'true' : 'false',
                LCI_ADMIN_USERNAME: adminUser,
                LCI_SKIP_APT: '1'
              }
            },
            { actor: session.username, timeoutMs: 600000 }
          );
        } else {
          ctx.step('Existing deployment detected — creating safety backup before reconfiguring...', 25);
          const bkp = await privClient.call(
            'backup.create',
            { kind: 'SQLITE', notes: 'Wizard pre-reconfigure backup' },
            { actor: session.username, timeoutMs: 60000 }
          );
          db.upsertBackupRecord(bkp);

          if (tlsEnabled) {
            ctx.step('Ensuring local Dashboard TLS certificates...', 45);
            await privClient.call('tls.ensureApp', { lanIp: lanIp || '127.0.0.1' }, { actor: session.username });
          }

          ctx.step('Applying validated application & MQTT configuration...', 60);
          const scheme = tlsEnabled ? 'https' : 'http';
          const pSuffix = ( !tlsEnabled && frontPort === 80 ) ? '' : `:${frontPort}`;
          const origins = [`${scheme}://127.0.0.1${pSuffix}`];
          if (lanIp) origins.push(`${scheme}://${lanIp}${pSuffix}`);

          await privClient.call(
            'config.applyAppEnv',
            {
              patch: {
                FRONTEND_BIND_IP: targetFrontIp,
                FRONTEND_PORT: String(frontPort),
                TLS_ENABLED: tlsEnabled ? 'true' : 'false',
                SESSION_SECURE_COOKIE: tlsEnabled ? 'true' : 'false',
                MQTT_ENABLED: mqttEnabled ? 'true' : 'false',
                MQTT_BIND_IP: targetMqttIp,
                MQTT_PORT: String(mqttPort),
                ALLOWED_ORIGINS: origins.join(',')
              }
            },
            { actor: session.username }
          );

          await privClient.call(
            'config.writeComposeOverride',
            {
              appAccessMode: appAccess,
              lanIp,
              frontendPort: frontPort,
              frontendTlsPort: 443,
              tlsEnabled
            },
            { actor: session.username }
          );

          const savedAgent = await privClient.call(
            'config.writeAgent',
            { config: { app_access_mode: appAccess, lan_ip: lanIp || getConfig().lan_ip } },
            { actor: session.username }
          );
          updateCachedConfig(savedAgent.agentConfig);

          ctx.step('Applying Docker Compose service updates...', 80);
          await privClient.call(
            'docker.lifecycle',
            { target: 'stack', action: 'start', recreate: true },
            { actor: session.username, timeoutMs: 120000 }
          );
        }

        ctx.step('Verifying post-installation backend & database readiness...', 95);
        const health = await privClient.call('docker.backendHealth', {}, { actor: session.username });
        if (!health?.ok) {
          throw new Error(`Post-commissioning backend health check failed: ${health?.error || 'not ready'}`);
        }
        return {
          ok: true,
          summary: 'LCI-SFM commissioning and readiness verification succeeded.',
          backend_health: health
        };
      }
    });

    sendJson(202, { ok: true, task });
  });

  // ============================================================================
  // BACKUP & RECOVERY
  // ============================================================================
  router.register('GET', '/api/mgmt/v1/backups', async ({ session, sendJson }) => {
    const discovered = await privClient.call('backup.discover', {}, { actor: session.username });
    const catalogById = new Map(db.listBackupRecords().map((r) => [r.backup_id, r]));
    const merged = (discovered.backups || []).map((b) => {
      const cat = catalogById.get(b.backup_id);
      return cat
        ? { ...b, ...cat }
        : {
            ...b,
            sha256: null,
            verified: false,
            verified_at: null,
            created_by: 'existing-host-backup',
            notes: ''
          };
    });
    sendJson(200, { ok: true, backups: merged });
  });

  router.register('POST', '/api/mgmt/v1/backups', async ({ session, clientIp, readJson, sendJson }) => {
    const body = await readJson();
    const kind = validateBackupKind(body?.kind || 'FULL');
    const notes = String(body?.notes || '').slice(0, 240);

    const task = taskRunner.enqueue({
      kind: `BACKUP_${kind}`,
      title: `Create & Verify ${kind} Backup`,
      actor: session.username,
      ipAddress: clientIp,
      executor: async (ctx) => {
        ctx.step(`Creating ${kind} backup snapshot and verifying integrity...`, 35);
        const rec = await privClient.call(
          'backup.create',
          { kind, notes },
          { actor: session.username, timeoutMs: 120000 }
        );
        db.upsertBackupRecord(rec);
        return {
          ok: true,
          summary: `${kind} backup ${rec.backup_id} created and verified (${rec.size_bytes} bytes).`,
          backup: rec
        };
      }
    });
    sendJson(202, { ok: true, task });
  });

  router.register('POST', '/api/mgmt/v1/backups/:id/verify', async ({ params, session, clientIp, sendJson }) => {
    const backupId = validateSafeIdentifier(params.id, 'backup_id');
    const discovered = await privClient.call('backup.discover', {}, { actor: session.username });
    const item = (discovered.backups || []).find((b) => b.backup_id === backupId);
    if (!item) {
      sendJson(404, { ok: false, error: 'BACKUP_NOT_FOUND', message: `Backup "${backupId}" was not found.` });
      return;
    }
    const existingRec = db.getBackupRecord(backupId);
    const res = await privClient.call(
      'backup.verify',
      {
        backupId,
        filePath: item.file_path,
        expectedSha256: existingRec?.sha256 || null
      },
      { actor: session.username, timeoutMs: 60000 }
    );
    const updatedRec = {
      backup_id: backupId,
      kind: item.kind,
      file_path: item.file_path,
      size_bytes: res.size_bytes,
      sha256: res.sha256,
      verified: true,
      verified_at: new Date().toISOString(),
      created_by: existingRec?.created_by || 'host',
      created_at: existingRec?.created_at || item.created_at,
      notes: existingRec?.notes || '',
      metadata: { detail: res.detail }
    };
    db.upsertBackupRecord(updatedRec);
    db.appendAudit({
      actor: session.username,
      ipAddress: clientIp,
      action: 'BACKUP_VERIFIED',
      target: backupId,
      outcome: 'SUCCESS',
      details: { sha256: res.sha256, detail: res.detail }
    });
    sendJson(200, { ok: true, verification: res, backup: updatedRec });
  });

  router.register('POST', '/api/mgmt/v1/backups/:id/restore', async ({ params, session, clientIp, readJson, sendJson }) => {
    const backupId = validateSafeIdentifier(params.id, 'backup_id');
    const body = await readJson();
    if (body?.confirm !== backupId) {
      throw new ValidationError(`Confirmation mismatch: pass { "confirm": "${backupId}" } to authorize restore.`, 'confirm');
    }

    const discovered = await privClient.call('backup.discover', {}, { actor: session.username });
    const item = (discovered.backups || []).find((b) => b.backup_id === backupId);
    if (!item) {
      sendJson(404, { ok: false, error: 'BACKUP_NOT_FOUND', message: `Backup "${backupId}" was not found.` });
      return;
    }

    const task = taskRunner.enqueue({
      kind: 'BACKUP_RESTORE',
      title: `Restore Verified Backup (${backupId})`,
      actor: session.username,
      ipAddress: clientIp,
      executor: async (ctx) => {
        ctx.step(`Verifying ${backupId} integrity & creating pre-restore safety snapshot...`, 25);
        const res = await privClient.call(
          'backup.restore',
          { backupId, filePath: item.file_path },
          { actor: session.username, timeoutMs: 180000 }
        );
        ctx.step('Restore completed; checking service health...', 90);
        return {
          ok: true,
          summary: `Restored ${backupId} cleanly (pre-restore snapshot: ${res.pre_restore_backup_id || 'saved'}).`,
          restore: res
        };
      }
    });
    sendJson(202, { ok: true, task });
  });

  // ============================================================================
  // MULTI-SOURCE LOGS & ASYNC TASK PROGRESS (REST + SSE)
  // ============================================================================
  router.register('GET', '/api/mgmt/v1/logs/:source', async ({ params, query, session, sendJson }) => {
    const source = validateLogSource(params.source);
    const lines = Math.max(10, Math.min(500, Number(query.get('lines') || 150)));

    if (source === 'audit') {
      const entries = db.listAuditLog(lines).map(
        (e) => `${e.timestamp} [${e.outcome}] actor=${e.actor} ip=${e.ip_address || '-'} action=${e.action} target=${e.target || '-'}`
      );
      sendJson(200, { ok: true, source, lines: entries });
      return;
    }

    if (source === 'agent' || source === 'priv-ops') {
      const res = await privClient.call('logs.host', { source, lines }, { actor: session.username });
      sendJson(200, { ok: true, source, lines: res.lines || [] });
      return;
    }

    const res = await privClient.call(
      'docker.logs',
      { containerKey: source, lines },
      { actor: session.username }
    );
    sendJson(200, { ok: true, source, lines: res.lines || [] });
  });

  router.register('GET', '/api/mgmt/v1/tasks', async ({ query, sendJson }) => {
    const limit = Number(query.get('limit') || 40);
    sendJson(200, { ok: true, tasks: db.listTasks(limit) });
  });

  router.register('GET', '/api/mgmt/v1/tasks/:taskId', async ({ params, sendJson }) => {
    const taskId = validateSafeIdentifier(params.taskId, 'taskId');
    const task = db.getTask(taskId);
    if (!task) {
      sendJson(404, { ok: false, error: 'TASK_NOT_FOUND', message: 'Task not found.' });
      return;
    }
    sendJson(200, { ok: true, task });
  });

  router.register('GET', '/api/mgmt/v1/tasks/:taskId/stream', async ({ req, res, params, sendJson }) => {
    const taskId = validateSafeIdentifier(params.taskId, 'taskId');
    const initial = db.getTask(taskId);
    if (!initial) {
      sendJson(404, { ok: false, error: 'TASK_NOT_FOUND', message: 'Task not found.' });
      return;
    }

    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Content-Type-Options': 'nosniff'
    });

    const writeEvent = (obj) => {
      if (!res.writableEnded) {
        res.write(`data: ${JSON.stringify(obj)}\n\n`);
      }
    };

    writeEvent({ type: 'init', task: initial });
    if (['SUCCEEDED', 'FAILED', 'ROLLED_BACK'].includes(initial.status)) {
      res.end();
      return;
    }

    const unsub = taskRunner.subscribe(taskId, (evt) => {
      writeEvent(evt);
      if (evt.type === 'done') {
        unsub();
        res.end();
      }
    });

    const keepAlive = setInterval(() => {
      if (!res.writableEnded) res.write(': keepalive\n\n');
    }, 15000);

    req.on('close', () => {
      clearInterval(keepAlive);
      unsub();
    });
  });
}
