// Transactional Network & Access Controller (LOCAL_ONLY, LAN_ONLY, BOTH)
// Implements 7-step validated network apply + 60-second automatic anti-lockout rollback watchdog.

import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import {
  buildAccessUrls,
  checkPortConflict,
  discoverNetworkInterfaces
} from '../services/networkInspector.js';
import {
  ValidationError,
  validateAccessMode,
  validateAllowedCidrs,
  validateInterfaceName,
  validateLanIpv4,
  validateMgmtPort,
  validatePort
} from '../security/validators.js';

export function registerNetworkRoutes({
  router,
  db,
  privClient,
  listenerManager,
  getConfig,
  updateCachedConfig,
  etcDir = process.env.LCI_AGENT_ETC_DIR || '/etc/lci-sfm-agent',
  defaultRollbackTimeoutMs = 60000
}) {
  let pendingTx = null;

  async function validateProposedNetworkConfig(body, actor) {
    const currentCfg = getConfig();
    const { appEnv } = await privClient.call('config.readAll', {}, { actor });
    const envParsed = appEnv?.parsed || {};
    const interfaces = await discoverNetworkInterfaces();

    const accessMode = body.access_mode !== undefined ? validateAccessMode(body.access_mode, 'access_mode') : currentCfg.access_mode;
    const mgmtPort = body.mgmt_port !== undefined ? validateMgmtPort(body.mgmt_port) : currentCfg.mgmt_port;
    const lanInterface =
      body.lan_interface !== undefined
        ? validateInterfaceName(body.lan_interface, { allowEmpty: accessMode === 'LOCAL_ONLY' })
        : currentCfg.lan_interface;
    const lanIp =
      body.lan_ip !== undefined
        ? validateLanIpv4(body.lan_ip, { allowEmpty: accessMode === 'LOCAL_ONLY' })
        : currentCfg.lan_ip;

    const allowedCidrs =
      body.allowed_cidrs !== undefined ? validateAllowedCidrs(body.allowed_cidrs) : currentCfg.allowed_cidrs;

    const appAccessMode =
      body.app_access_mode !== undefined
        ? validateAccessMode(body.app_access_mode, 'app_access_mode')
        : currentCfg.app_access_mode || 'LOCAL_ONLY';

    const frontendPort =
      body.frontend_port !== undefined
        ? validatePort(body.frontend_port, 'frontend_port')
        : Number(envParsed.FRONTEND_PORT || 80);
    const frontendTlsPort =
      body.frontend_tls_port !== undefined
        ? validatePort(body.frontend_tls_port, 'frontend_tls_port')
        : Number(envParsed.FRONTEND_TLS_PORT || 443);
    const mqttPort =
      body.mqtt_port !== undefined
        ? validatePort(body.mqtt_port, 'mqtt_port')
        : Number(envParsed.MQTT_PORT || 1883);
    const mqttAccessMode =
      body.mqtt_access_mode !== undefined
        ? validateAccessMode(body.mqtt_access_mode, 'mqtt_access_mode')
        : envParsed.MQTT_BIND_IP && envParsed.MQTT_BIND_IP !== '127.0.0.1'
          ? 'LAN_ONLY'
          : 'LOCAL_ONLY';
    const backendHostPortEnabled =
      body.backend_host_port_enabled !== undefined
        ? Boolean(body.backend_host_port_enabled)
        : Boolean(currentCfg.backend_host_port_enabled);
    const backendHostPort =
      body.backend_host_port !== undefined
        ? validatePort(body.backend_host_port, 'backend_host_port', { min: 1024, max: 65535 })
        : Number(currentCfg.backend_host_port || 3000);
    const firewallEnabled =
      body.firewall_enabled !== undefined ? Boolean(body.firewall_enabled) : Boolean(currentCfg.firewall_enabled);

    const warnings = [];
    const needsLan = accessMode !== 'LOCAL_ONLY' || appAccessMode !== 'LOCAL_ONLY' || mqttAccessMode !== 'LOCAL_ONLY';

    if (needsLan) {
      if (!lanIp) {
        throw new ValidationError('A valid private LAN IPv4 address must be selected when LAN or BOTH access is enabled.', 'lan_ip');
      }
      // Verify selected LAN IP actually belongs to a discovered host interface (unless skipped in unit test mock)
      if (interfaces.length > 0) {
        const matchedNic = interfaces.find((nic) =>
          (!lanInterface || nic.name === lanInterface) && nic.addresses.some((a) => a.ip === lanIp)
        );
        if (!matchedNic) {
          throw new ValidationError(
            `Selected IPv4 "${lanIp}" is not assigned to host interface "${lanInterface || 'any'}". Host network configuration is never altered automatically.`,
            'lan_ip'
          );
        }
        if (!matchedNic.active) {
          throw new ValidationError(`Interface "${matchedNic.name}" is currently down (${matchedNic.operstate}).`, 'lan_interface');
        }
        const addrObj = matchedNic.addresses.find((a) => a.ip === lanIp);
        if (addrObj?.assignment === 'DHCP') {
          warnings.push(
            `Interface ${matchedNic.name} (${lanIp}) is DHCP-assigned. If the DHCP lease changes, LAN URLs will change; Safe Recovery loopback access remains protected.`
          );
        }
      }
    }

    // Distinct port collision check within requested LCI-SFM ports
    const distinctSet = new Set([mgmtPort, frontendPort, mqttPort]);
    if (distinctSet.size < 3) {
      throw new ValidationError(
        'Management Port, Dashboard Port, and MQTT Port must not collide with each other.',
        'mgmt_port'
      );
    }
    if (backendHostPortEnabled && distinctSet.has(backendHostPort)) {
      throw new ValidationError('Backend host port collides with Management, Dashboard, or MQTT port.', 'backend_host_port');
    }

    // Host socket conflict checks for Management listener(s)
    const statusNow = listenerManager.getStatus();
    const selfListeners = [
      ...statusNow.listeners.map((l) => ({ host: l.host, port: l.port })),
      ...(statusNow.retiring_listeners || []).map((l) => ({ host: l.host, port: l.port }))
    ];
    const mgmtHosts =
      accessMode === 'LOCAL_ONLY' ? ['127.0.0.1'] : accessMode === 'LAN_ONLY' ? [lanIp] : ['127.0.0.1', lanIp];
    for (const h of mgmtHosts) {
      const check = await checkPortConflict({ host: h, port: mgmtPort, ownedBindings: selfListeners });
      if (check.conflict) {
        throw new ValidationError(`Management port conflict on ${h}:${mgmtPort} — ${check.reason}`, 'mgmt_port');
      }
    }

    // Host socket conflict check for Dashboard port if changing port
    const currentFrontPort = Number(envParsed.FRONTEND_PORT || 80);
    if (frontendPort !== currentFrontPort) {
      const dashHosts =
        appAccessMode === 'LOCAL_ONLY' ? ['127.0.0.1'] : appAccessMode === 'LAN_ONLY' ? [lanIp] : ['127.0.0.1', lanIp];
      for (const h of dashHosts) {
        const check = await checkPortConflict({ host: h, port: frontendPort, ownedBindings: [] });
        if (check.conflict) {
          throw new ValidationError(`Dashboard port conflict on ${h}:${frontendPort} — ${check.reason}`, 'frontend_port');
        }
      }
    }

    return {
      validated: {
        access_mode: accessMode,
        mgmt_port: mgmtPort,
        lan_interface: lanInterface,
        lan_ip: lanIp,
        allowed_cidrs: allowedCidrs,
        firewall_enabled: firewallEnabled,
        app_access_mode: appAccessMode,
        frontend_port: frontendPort,
        frontend_tls_port: frontendTlsPort,
        mqtt_access_mode: mqttAccessMode,
        mqtt_port: mqttPort,
        backend_host_port_enabled: backendHostPortEnabled,
        backend_host_port: backendHostPort
      },
      warnings
    };
  }

  async function executeRollback(tx, reason = 'timeout_expired') {
    if (!tx || tx.settled) return;
    tx.settled = true;
    if (tx.timer) clearTimeout(tx.timer);
    pendingTx = null;

    try {
      await privClient.call('config.writeAgent', { config: tx.prevAgentConfig }, { actor: 'rollback-watchdog' });
      updateCachedConfig(tx.prevAgentConfig);
      if (tx.envSnapshotPath) {
        await privClient.call('config.restoreEnvSnapshot', { snapshotPath: tx.envSnapshotPath }, { actor: 'rollback-watchdog' });
      }
      if (tx.appChanged) {
        await privClient.call(
          'config.writeComposeOverride',
          {
            appAccessMode: tx.prevAgentConfig.app_access_mode || 'LOCAL_ONLY',
            lanIp: tx.prevAgentConfig.lan_ip || '',
            frontendPort: Number(tx.prevEnv.FRONTEND_PORT || 80),
            frontendTlsPort: Number(tx.prevEnv.FRONTEND_TLS_PORT || 443),
            tlsEnabled: String(tx.prevEnv.TLS_ENABLED || 'false') === 'true',
            backendHostPortEnabled: Boolean(tx.prevAgentConfig.backend_host_port_enabled),
            backendHostPort: Number(tx.prevAgentConfig.backend_host_port || 3000)
          },
          { actor: 'rollback-watchdog' }
        );
        await privClient
          .call('docker.lifecycle', { target: 'frontend_dashboard', action: 'start', recreate: true }, { actor: 'rollback-watchdog' })
          .catch(() => {});
      }
      await privClient
        .call(
          'firewall.apply',
          {
            firewallEnabled: Boolean(tx.prevAgentConfig.firewall_enabled),
            accessMode: tx.prevAgentConfig.access_mode,
            mgmtPort: tx.prevAgentConfig.mgmt_port,
            allowedCidrs: tx.prevAgentConfig.allowed_cidrs,
            protectedContainerPorts: []
          },
          { actor: 'rollback-watchdog' }
        )
        .catch(() => {});

      await listenerManager.reconfigure({
        accessMode: tx.prevAgentConfig.access_mode,
        port: tx.prevAgentConfig.mgmt_port,
        lanIp: tx.prevAgentConfig.lan_ip || '',
        deferRetire: reason.startsWith('apply_failed:')
      });

      db.appendAudit({
        actor: tx.actor,
        ipAddress: tx.clientIp,
        action: 'NETWORK_CONFIG_ROLLED_BACK',
        target: `${tx.prevAgentConfig.access_mode}:${tx.prevAgentConfig.mgmt_port}`,
        outcome: 'ROLLBACK',
        details: { reason }
      });
    } catch (err) {
      db.appendAudit({
        actor: 'rollback-watchdog',
        action: 'NETWORK_ROLLBACK_ERROR',
        outcome: 'FAILURE',
        details: { error: err.message }
      });
    }
  }

  // GET /api/mgmt/v1/network/state
  router.register('GET', '/api/mgmt/v1/network/state', async ({ session, sendJson }) => {
    const cfg = getConfig();
    const [interfaces, cfgBundle, firewall] = await Promise.all([
      discoverNetworkInterfaces(),
      privClient.call('config.readAll', {}, { actor: session.username }).catch(() => ({ appEnv: { parsed: {} } })),
      privClient.call('firewall.status', {}, { actor: session.username }).catch(() => ({
        ufw_installed: false,
        ufw_active: false,
        managed_ufw_rules: [],
        docker_user_chain_active: false
      }))
    ]);
    const appEnv = cfgBundle?.appEnv?.parsed || {};
    const mgmtStatus = listenerManager.getStatus();
    const urls = buildAccessUrls({ mgmtStatus, appEnv, appAccessMode: cfg.app_access_mode });

    sendJson(200, {
      ok: true,
      interfaces,
      management: {
        ...mgmtStatus,
        lan_interface: cfg.lan_interface || '',
        lan_ip: cfg.lan_ip || '',
        allowed_cidrs: cfg.allowed_cidrs
      },
      application: {
        app_access_mode: cfg.app_access_mode || 'LOCAL_ONLY',
        frontend_bind_ip: appEnv.FRONTEND_BIND_IP || '127.0.0.1',
        frontend_port: Number(appEnv.FRONTEND_PORT || 80),
        frontend_tls_port: Number(appEnv.FRONTEND_TLS_PORT || 443),
        tls_enabled: String(appEnv.TLS_ENABLED || 'false') === 'true',
        mqtt_bind_ip: appEnv.MQTT_BIND_IP || '127.0.0.1',
        mqtt_port: Number(appEnv.MQTT_PORT || 1883),
        backend_host_port_enabled: Boolean(cfg.backend_host_port_enabled),
        backend_host_port: Number(cfg.backend_host_port || 3000)
      },
      firewall: {
        enabled_in_agent: Boolean(cfg.firewall_enabled),
        ...firewall
      },
      urls,
      pending_confirmation: pendingTx
        ? {
            tx_id: pendingTx.txId,
            expires_at_ms: pendingTx.expiresAtMs,
            remaining_seconds: Math.max(0, Math.ceil((pendingTx.expiresAtMs - Date.now()) / 1000)),
            proposed: pendingTx.proposed
          }
        : null
    });
  });

  // POST /api/mgmt/v1/network/validate
  router.register('POST', '/api/mgmt/v1/network/validate', async ({ session, readJson, sendJson }) => {
    const body = await readJson();
    const { validated, warnings } = await validateProposedNetworkConfig(body, session.username);
    sendJson(200, { ok: true, valid: true, validated, warnings });
  });

  // POST /api/mgmt/v1/network/apply
  router.register('POST', '/api/mgmt/v1/network/apply', async ({ res, session, clientIp, readJson, sendJson }) => {
    if (pendingTx && !pendingTx.settled) {
      throw new ValidationError('Another network configuration change is awaiting confirmation or rollback.');
    }
    const body = await readJson();
    const { validated, warnings } = await validateProposedNetworkConfig(body, session.username);

    const prevCfgBundle = await privClient.call('config.readAll', {}, { actor: session.username });
    const prevAgentConfig = { ...getConfig() };
    const prevEnv = { ...(prevCfgBundle?.appEnv?.parsed || {}) };

    const tx = {
      txId: `nettx_${Date.now()}`,
      actor: session.username,
      clientIp,
      prevAgentConfig,
      prevEnv,
      envSnapshotPath: null,
      appChanged: false,
      proposed: validated,
      settled: false,
      expiresAtMs: 0,
      timer: null
    };

    try {
      // 1. Ensure TLS SAN certificate covers 127.0.0.1 + selected LAN IP when TLS active
      let newTlsOptions = null;
      if (!listenerManager.allowPlainHttpTest) {
        const tlsRes = await privClient.call(
          'tls.ensureMgmt',
          { lanIp: validated.lan_ip || '' },
          { actor: session.username }
        );
        newTlsOptions = {
          cert: fs.readFileSync(tlsRes.serverCrtPath),
          key: fs.readFileSync(tlsRes.serverKeyPath)
        };
      }

      // 2. Save new agent config
      const nextAgentCfg = {
        ...prevAgentConfig,
        access_mode: validated.access_mode,
        mgmt_port: validated.mgmt_port,
        lan_interface: validated.lan_interface,
        lan_ip: validated.lan_ip,
        allowed_cidrs: validated.allowed_cidrs,
        firewall_enabled: validated.firewall_enabled,
        app_access_mode: validated.app_access_mode,
        backend_host_port_enabled: validated.backend_host_port_enabled,
        backend_host_port: validated.backend_host_port
      };
      const savedAgent = await privClient.call('config.writeAgent', { config: nextAgentCfg }, { actor: session.username });
      updateCachedConfig(savedAgent.agentConfig);

      // 3. Apply scoped firewall rules
      const containerPorts = [];
      if (validated.app_access_mode !== 'LOCAL_ONLY') containerPorts.push(validated.frontend_port);
      if (validated.mqtt_access_mode !== 'LOCAL_ONLY') containerPorts.push(validated.mqtt_port);
      await privClient.call(
        'firewall.apply',
        {
          firewallEnabled: validated.firewall_enabled,
          enableUfwDaemon: false,
          accessMode: validated.access_mode,
          mgmtPort: validated.mgmt_port,
          allowedCidrs: validated.allowed_cidrs,
          protectedContainerPorts: containerPorts
        },
        { actor: session.username }
      );

      // 4. Reconfigure Management Agent listeners & self-probe health
      await listenerManager.reconfigure({
        accessMode: validated.access_mode,
        port: validated.mgmt_port,
        lanIp: validated.lan_ip,
        tlsOptions: newTlsOptions,
        deferRetire: true
      });
      const probe = await listenerManager.selfProbeHealth();
      if (!probe.ok) {
        throw new Error(`Management API self-probe failed on new listener(s): ${JSON.stringify(probe.endpoints)}`);
      }

      // 5. Update Application Dashboard / MQTT / Backend port & access binding only if modified
      const targetFrontBind =
        validated.app_access_mode === 'LOCAL_ONLY' ? '127.0.0.1' : validated.lan_ip || '127.0.0.1';
      const targetMqttBind =
        validated.mqtt_access_mode === 'LOCAL_ONLY' ? '127.0.0.1' : validated.lan_ip || '127.0.0.1';

      const appChanged =
        validated.app_access_mode !== (prevAgentConfig.app_access_mode || 'LOCAL_ONLY') ||
        String(validated.frontend_port) !== String(prevEnv.FRONTEND_PORT || '80') ||
        targetMqttBind !== String(prevEnv.MQTT_BIND_IP || '127.0.0.1') ||
        String(validated.mqtt_port) !== String(prevEnv.MQTT_PORT || '1883') ||
        validated.backend_host_port_enabled !== Boolean(prevAgentConfig.backend_host_port_enabled) ||
        validated.backend_host_port !== Number(prevAgentConfig.backend_host_port || 3000);

      if (appChanged && prevCfgBundle?.appEnv?.exists) {
        tx.appChanged = true;
        const origins = new Set(
          String(prevEnv.ALLOWED_ORIGINS || 'http://127.0.0.1')
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
        );
        const scheme = String(prevEnv.TLS_ENABLED || 'false') === 'true' ? 'https' : 'http';
        const pSuffix =
          (scheme === 'http' && validated.frontend_port === 80) ||
          (scheme === 'https' && validated.frontend_tls_port === 443)
            ? ''
            : `:${scheme === 'https' ? validated.frontend_tls_port : validated.frontend_port}`;
        origins.add(`${scheme}://127.0.0.1${pSuffix}`);
        if (validated.lan_ip) origins.add(`${scheme}://${validated.lan_ip}${pSuffix}`);

        const envRes = await privClient.call(
          'config.applyAppEnv',
          {
            patch: {
              FRONTEND_BIND_IP: targetFrontBind,
              FRONTEND_PORT: String(validated.frontend_port),
              FRONTEND_TLS_PORT: String(validated.frontend_tls_port),
              MQTT_BIND_IP: targetMqttBind,
              MQTT_PORT: String(validated.mqtt_port),
              ALLOWED_ORIGINS: Array.from(origins).join(',')
            }
          },
          { actor: session.username }
        );
        tx.envSnapshotPath = envRes.snapshotPath;

        await privClient.call(
          'config.writeComposeOverride',
          {
            appAccessMode: validated.app_access_mode,
            lanIp: validated.lan_ip,
            frontendPort: validated.frontend_port,
            frontendTlsPort: validated.frontend_tls_port,
            tlsEnabled: String(prevEnv.TLS_ENABLED || 'false') === 'true',
            backendHostPortEnabled: validated.backend_host_port_enabled,
            backendHostPort: validated.backend_host_port
          },
          { actor: session.username }
        );

        await privClient.call(
          'docker.lifecycle',
          { target: 'frontend_dashboard', action: 'start', recreate: true },
          { actor: session.username, timeoutMs: 60000 }
        );
        if (
          targetMqttBind !== String(prevEnv.MQTT_BIND_IP || '127.0.0.1') ||
          String(validated.mqtt_port) !== String(prevEnv.MQTT_PORT || '1883')
        ) {
          await privClient.call(
            'docker.lifecycle',
            { target: 'mqtt-service', action: 'start', recreate: true },
            { actor: session.username, timeoutMs: 60000 }
          );
        }
      }

      // 6. Arm Dead-Man Rollback Watchdog Timer
      const timeoutMs =
        typeof body.rollback_timeout_ms === 'number' &&
        body.rollback_timeout_ms >= 500 &&
        body.rollback_timeout_ms <= 180000
          ? body.rollback_timeout_ms
          : defaultRollbackTimeoutMs;

      tx.expiresAtMs = Date.now() + timeoutMs;
      tx.timer = setTimeout(() => {
        executeRollback(tx, 'confirmation_timeout');
      }, timeoutMs);
      if (typeof tx.timer.unref === 'function') tx.timer.unref();
      pendingTx = tx;

      const mgmtStatus = listenerManager.getStatus();
      const updatedEnv = (await privClient.call('config.readAll', {}, { actor: session.username }))?.appEnv?.parsed || {};
      const urls = buildAccessUrls({ mgmtStatus, appEnv: updatedEnv, appAccessMode: validated.app_access_mode });

      db.appendAudit({
        actor: session.username,
        ipAddress: clientIp,
        action: 'NETWORK_CONFIG_APPLIED_PENDING_CONFIRM',
        target: `${validated.access_mode}:${validated.mgmt_port}`,
        outcome: 'SUCCESS',
        details: { tx_id: tx.txId, timeout_ms: timeoutMs, urls }
      });

      res.once('finish', () => {
        listenerManager.flushRetiringListeners(80);
      });

      sendJson(202, {
        ok: true,
        pending_confirmation: true,
        tx_id: tx.txId,
        rollback_in_seconds: Math.ceil(timeoutMs / 1000),
        warnings,
        management: mgmtStatus,
        urls
      });
    } catch (applyErr) {
      await executeRollback(tx, `apply_failed:${applyErr.message}`);
      res.once('finish', () => {
        listenerManager.flushRetiringListeners(120);
      });
      sendJson(409, {
        ok: false,
        error: 'NETWORK_APPLY_ROLLED_BACK',
        rolled_back: true,
        message: `Network change failed and was automatically rolled back: ${applyErr.message}`
      });
    }
  });

  // POST /api/mgmt/v1/network/confirm
  router.register('POST', '/api/mgmt/v1/network/confirm', async ({ session, clientIp, sendJson }) => {
    if (!pendingTx || pendingTx.settled) {
      sendJson(200, { ok: true, already_confirmed: true });
      return;
    }
    const tx = pendingTx;
    tx.settled = true;
    if (tx.timer) clearTimeout(tx.timer);
    pendingTx = null;

    db.appendAudit({
      actor: session.username,
      ipAddress: clientIp,
      action: 'NETWORK_CONFIG_CONFIRMED',
      target: `${tx.proposed.access_mode}:${tx.proposed.mgmt_port}`,
      outcome: 'SUCCESS',
      details: { tx_id: tx.txId }
    });

    sendJson(200, {
      ok: true,
      confirmed: true,
      tx_id: tx.txId,
      management: listenerManager.getStatus()
    });
  });

  // POST /api/mgmt/v1/network/rollback
  router.register('POST', '/api/mgmt/v1/network/rollback', async ({ session, sendJson }) => {
    if (!pendingTx || pendingTx.settled) {
      throw new ValidationError('No pending network transaction to roll back.');
    }
    const txId = pendingTx.txId;
    await executeRollback(pendingTx, `manual_rollback_by_${session.username}`);
    sendJson(200, {
      ok: true,
      rolled_back: true,
      tx_id: txId,
      management: listenerManager.getStatus()
    });
  });

  // POST /api/mgmt/v1/network/test
  router.register('POST', '/api/mgmt/v1/network/test', async ({ session, sendJson }) => {
    const cfg = getConfig();
    const mgmtProbe = await listenerManager.selfProbeHealth();
    const { appEnv } = await privClient.call('config.readAll', {}, { actor: session.username });
    const urls = buildAccessUrls({
      mgmtStatus: listenerManager.getStatus(),
      appEnv: appEnv?.parsed || {},
      appAccessMode: cfg.app_access_mode
    });

    const dashChecks = [];
    for (const u of urls.dashboard) {
      const checkRes = await new Promise((resolve) => {
        let parsed;
        try {
          parsed = new URL(`${u.replace(/\/$/, '')}/api/health/live`);
        } catch (err) {
          resolve({ url: u, ok: false, error: err.message });
          return;
        }
        const isHttps = parsed.protocol === 'https:';
        const reqFn = isHttps ? https.request : http.request;
        const req = reqFn(
          {
            hostname: parsed.hostname,
            port: parsed.port || (isHttps ? 443 : 80),
            path: parsed.pathname,
            method: 'GET',
            agent: false,
            rejectUnauthorized: false,
            timeout: 3000
          },
          (r) => {
            r.resume();
            resolve({ url: u, ok: r.statusCode >= 200 && r.statusCode < 400, status: r.statusCode });
          }
        );
        req.on('timeout', () => {
          req.destroy();
          resolve({ url: u, ok: false, error: 'timeout' });
        });
        req.on('error', (err) => resolve({ url: u, ok: false, error: err.message }));
        req.end();
      });
      dashChecks.push(checkRes);
    }

    sendJson(200, {
      ok: true,
      management_probe: mgmtProbe,
      dashboard_probes: dashChecks
    });
  });

  // GET /api/mgmt/v1/network/ca.crt
  router.register('GET', '/api/mgmt/v1/network/ca.crt', async ({ res, sendJson }) => {
    const caPath = path.join(etcDir, 'tls', 'ca.crt');
    if (!fs.existsSync(caPath)) {
      sendJson(404, { ok: false, error: 'CA_CERT_NOT_FOUND', message: 'Local Management CA certificate not generated.' });
      return;
    }
    const pem = fs.readFileSync(caPath);
    res.writeHead(200, {
      'Content-Type': 'application/x-x509-ca-cert',
      'Content-Disposition': 'attachment; filename="lci-sfm-management-ca.crt"',
      'Cache-Control': 'no-store'
    });
    res.end(pem);
  });
}
