// Host Health, Docker Status, Application Readiness & Access URL Overview Controller
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import { buildAccessUrls, discoverNetworkInterfaces } from '../services/networkInspector.js';

function readOsRelease() {
  try {
    const text = fs.readFileSync('/etc/os-release', 'utf8');
    const match = text.match(/^PRETTY_NAME="?([^"\r\n]+)"?/m);
    return match ? match[1] : `${os.type()} ${os.release()}`;
  } catch {
    return `${os.type()} ${os.release()}`;
  }
}

function getDiskUsage(mountPath = '/') {
  try {
    const st = fs.statfsSync(mountPath);
    const totalBytes = st.blocks * st.bsize;
    const availBytes = st.bavail * st.bsize;
    const usedBytes = Math.max(0, totalBytes - st.bfree * st.bsize);
    const usedPct = totalBytes > 0 ? Math.round((usedBytes / totalBytes) * 1000) / 10 : 0;
    return {
      mount: mountPath,
      total_bytes: totalBytes,
      used_bytes: usedBytes,
      available_bytes: availBytes,
      used_pct: usedPct
    };
  } catch {
    return null;
  }
}

function probeDashboardUrl(url) {
  return new Promise((resolve) => {
    let parsed;
    try {
      parsed = new URL(url);
    } catch (err) {
      resolve({ reachable: false, http_status: null, url, error: err.message });
      return;
    }
    const isHttps = parsed.protocol === 'https:';
    const reqFn = isHttps ? https.request : http.request;
    const req = reqFn(
      {
        hostname: parsed.hostname,
        port: parsed.port || (isHttps ? 443 : 80),
        path: parsed.pathname || '/',
        method: 'GET',
        agent: false,
        rejectUnauthorized: false,
        timeout: 3000
      },
      (res) => {
        res.resume();
        resolve({ reachable: res.statusCode >= 200 && res.statusCode < 500, http_status: res.statusCode, url });
      }
    );
    req.on('timeout', () => {
      req.destroy();
      resolve({ reachable: false, http_status: null, url, error: 'timeout' });
    });
    req.on('error', (err) => {
      resolve({ reachable: false, http_status: null, url, error: err.message });
    });
    req.end();
  });
}

export function registerOverviewRoutes({ router, db, privClient, listenerManager, getConfig, startedAt }) {
  // Unauthenticated lightweight Management Agent health probe
  router.register(
    'GET',
    '/api/mgmt/v1/health',
    async ({ sendJson }) => {
      const dbHealth = db.healthCheck();
      const lStatus = listenerManager.getStatus();
      sendJson(dbHealth.ok ? 200 : 503, {
        ok: dbHealth.ok,
        service: 'lci-sfm-management-agent',
        status: dbHealth.ok ? 'ready' : 'degraded',
        access_mode: lStatus.access_mode,
        degraded_recovery: lStatus.degraded_recovery,
        uptime_seconds: Math.floor((Date.now() - startedAt) / 1000)
      });
    },
    { auth: false }
  );

  // Authenticated comprehensive Overview
  router.register('GET', '/api/mgmt/v1/overview', async ({ session, sendJson }) => {
    const cfg = getConfig();
    const cpus = os.cpus();
    const totalMem = os.totalmem();
    const freeMem = os.freemem();
    const usedMem = Math.max(0, totalMem - freeMem);
    const [load1, load5, load15] = os.loadavg();

    const [interfaces, cfgBundle, dockerStatus, backendProbe] = await Promise.all([
      discoverNetworkInterfaces(),
      privClient.call('config.readAll', {}, { actor: session.username }).catch(() => ({ appEnv: { parsed: {} } })),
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

    const appEnv = cfgBundle?.appEnv?.parsed || {};
    const mgmtStatus = listenerManager.getStatus();
    const urls = buildAccessUrls({
      mgmtStatus,
      appEnv,
      appAccessMode: cfg.app_access_mode
    });

    const primaryDashUrl = urls.dashboard[0] || 'http://127.0.0.1/';
    const frontendProbe = await probeDashboardUrl(primaryDashUrl);

    sendJson(200, {
      ok: true,
      host: {
        hostname: os.hostname(),
        os_distro: readOsRelease(),
        kernel: `${os.type()} ${os.release()} (${os.arch()})`,
        node_version: process.version,
        uptime_seconds: Math.floor(os.uptime()),
        cpu: {
          model: cpus[0]?.model || 'x86_64 CPU',
          cores: cpus.length,
          load_1m: Math.round(load1 * 100) / 100,
          load_5m: Math.round(load5 * 100) / 100,
          load_15m: Math.round(load15 * 100) / 100
        },
        memory: {
          total_bytes: totalMem,
          used_bytes: usedMem,
          free_bytes: freeMem,
          used_pct: totalMem > 0 ? Math.round((usedMem / totalMem) * 1000) / 10 : 0
        },
        disks: [getDiskUsage('/'), getDiskUsage('/opt')].filter(Boolean)
      },
      agent: {
        pid: process.pid,
        uptime_seconds: Math.floor((Date.now() - startedAt) / 1000),
        db: db.healthCheck(),
        ...mgmtStatus,
        firewall_enabled: Boolean(cfg.firewall_enabled)
      },
      docker: dockerStatus,
      application: {
        env_configured: Boolean(cfgBundle?.appEnv?.exists),
        frontend_probe: frontendProbe,
        backend_probe: backendProbe,
        overall_state:
          !dockerStatus.daemon_running
            ? 'DOCKER_UNAVAILABLE'
            : backendProbe?.ok && backendProbe?.ready?.httpStatus === 200 && frontendProbe?.reachable
              ? 'HEALTHY'
              : dockerStatus.services?.some((s) => s.running)
                ? 'DEGRADED'
                : 'STOPPED'
      },
      network: {
        interfaces,
        urls
      }
    });
  });
}
