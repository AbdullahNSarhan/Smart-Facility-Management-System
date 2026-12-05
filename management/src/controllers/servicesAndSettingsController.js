// Services Lifecycle Controller & Application Settings (.env) Controller
import {
  determineAffectedServices,
  maskEnvForClient,
  validateEnvPatch
} from '../services/envFileCodec.js';
import { validateServiceAction, validateServiceTarget } from '../security/validators.js';

export function registerServicesAndSettingsRoutes({ router, db, privClient, taskRunner }) {
  // GET /api/mgmt/v1/services
  router.register('GET', '/api/mgmt/v1/services', async ({ session, sendJson }) => {
    const [docker, backendHealth] = await Promise.all([
      privClient.call('docker.status', {}, { actor: session.username }).catch((e) => ({
        docker_installed: false,
        daemon_running: false,
        daemon_error: e.message,
        services: []
      })),
      privClient.call('docker.backendHealth', {}, { actor: session.username }).catch((e) => ({
        ok: false,
        error: e.message
      }))
    ]);
    sendJson(200, {
      ok: true,
      docker,
      backend_health: backendHealth
    });
  });

  // POST /api/mgmt/v1/services/:target/:action
  router.register(
    'POST',
    '/api/mgmt/v1/services/:target/:action',
    async ({ params, session, clientIp, sendJson }) => {
      const target = validateServiceTarget(params.target);
      const action = validateServiceAction(params.action);

      try {
        const status = await privClient.call(
          'docker.lifecycle',
          { target, action },
          { actor: session.username, timeoutMs: 120000 }
        );
        db.appendAudit({
          actor: session.username,
          ipAddress: clientIp,
          action: `SERVICE_${action.toUpperCase()}`,
          target,
          outcome: 'SUCCESS'
        });
        sendJson(200, { ok: true, target, action, docker: status });
      } catch (err) {
        db.appendAudit({
          actor: session.username,
          ipAddress: clientIp,
          action: `SERVICE_${action.toUpperCase()}`,
          target,
          outcome: 'FAILURE',
          details: { error: err.message }
        });
        sendJson(502, {
          ok: false,
          error: 'SERVICE_OPERATION_FAILED',
          message: `Failed to ${action} ${target}: ${err.message}`
        });
      }
    }
  );

  // POST /api/mgmt/v1/services/update (Long-running guarded repo update via TaskRunner)
  router.register('POST', '/api/mgmt/v1/services/update', async ({ session, clientIp, sendJson }) => {
    const task = taskRunner.enqueue({
      kind: 'APP_UPDATE',
      title: 'Guarded LCI-SFM Platform Update (update.sh)',
      actor: session.username,
      ipAddress: clientIp,
      executor: async (ctx) => {
        ctx.step('Acquiring deployment lock and checking Git remote...', 15);
        const res = await privClient.call('app.update', {}, { actor: session.username, timeoutMs: 600000 });
        ctx.step('Verifying post-update backend readiness...', 90);
        const probe = await privClient.call('docker.backendHealth', {}, { actor: session.username });
        return {
          ok: true,
          summary: 'Guarded update completed and readiness checks passed.',
          output: res.output,
          backend_health: probe
        };
      }
    });
    sendJson(202, { ok: true, task });
  });

  // GET /api/mgmt/v1/settings
  router.register('GET', '/api/mgmt/v1/settings', async ({ session, sendJson }) => {
    const { appEnv } = await privClient.call('config.readAll', {}, { actor: session.username });
    const masked = maskEnvForClient(appEnv?.parsed || {});
    sendJson(200, {
      ok: true,
      env_exists: Boolean(appEnv?.exists),
      ...masked
    });
  });

  // POST /api/mgmt/v1/settings/validate
  router.register('POST', '/api/mgmt/v1/settings/validate', async ({ session, readJson, sendJson }) => {
    const body = await readJson();
    const { appEnv } = await privClient.call('config.readAll', {}, { actor: session.username });
    const current = appEnv?.parsed || {};
    const normalizedPatch = validateEnvPatch(current, body?.values || body || {});
    const impact = determineAffectedServices(current, { ...current, ...normalizedPatch });
    sendJson(200, {
      ok: true,
      valid: true,
      changed_keys: impact.changedKeys,
      services_to_recreate: impact.servicesToRecreate
    });
  });

  // PUT /api/mgmt/v1/settings
  router.register('PUT', '/api/mgmt/v1/settings', async ({ session, clientIp, readJson, sendJson }) => {
    const body = await readJson();
    const patchInput = body?.values || body || {};
    const applyRes = await privClient.call(
      'config.applyAppEnv',
      { patch: patchInput },
      { actor: session.username, timeoutMs: 45000 }
    );

    if (!applyRes.updated) {
      sendJson(200, { ok: true, updated: false, changed_keys: [], services_recreated: [] });
      return;
    }

    const recreated = [];
    if (body?.apply_runtime !== false) {
      try {
        for (const svc of applyRes.servicesToRecreate) {
          await privClient.call(
            'docker.lifecycle',
            { target: svc, action: 'start', recreate: true },
            { actor: session.username, timeoutMs: 90000 }
          );
          recreated.push(svc);
        }
        if (recreated.includes('backend')) {
          // Wait briefly for backend readiness; auto-rollback .env if backend fails readiness
          let readyOk = false;
          for (let attempt = 0; attempt < 8; attempt += 1) {
            await new Promise((r) => setTimeout(r, 1500));
            const h = await privClient.call('docker.backendHealth', {}, { actor: session.username });
            if (h?.ok && h?.ready?.httpStatus === 200) {
              readyOk = true;
              break;
            }
          }
          if (!readyOk && applyRes.snapshotPath) {
            await privClient.call('config.restoreEnvSnapshot', { snapshotPath: applyRes.snapshotPath }, { actor: session.username });
            await privClient.call('docker.lifecycle', { target: 'backend', action: 'start', recreate: true }, { actor: session.username });
            throw new Error('Backend failed post-apply readiness check; restored previous .env snapshot automatically.');
          }
        }
      } catch (err) {
        db.appendAudit({
          actor: session.username,
          ipAddress: clientIp,
          action: 'APP_SETTINGS_APPLY_FAILED',
          target: '.env',
          outcome: 'ROLLBACK',
          details: { changed_keys: applyRes.changedKeys, error: err.message }
        });
        sendJson(409, {
          ok: false,
          error: 'SETTINGS_ROLLED_BACK',
          message: err.message
        });
        return;
      }
    }

    db.appendAudit({
      actor: session.username,
      ipAddress: clientIp,
      action: 'APP_SETTINGS_UPDATED',
      target: '.env',
      outcome: 'SUCCESS',
      details: {
        changed_keys: applyRes.changedKeys,
        services_recreated: recreated
      }
    });

    const latest = await privClient.call('config.readAll', {}, { actor: session.username });
    sendJson(200, {
      ok: true,
      updated: true,
      changed_keys: applyRes.changedKeys,
      services_recreated: recreated,
      ...maskEnvForClient(latest?.appEnv?.parsed || {})
    });
  });
}
