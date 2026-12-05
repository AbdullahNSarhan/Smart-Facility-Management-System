// LCI-SFM Control-Plane API Controller (Phase 2 Milestone M1)
// Exposes real-data endpoints for Server Configuration, Deployment Profiles,
// Component Management, Persistent Jobs, End Node & Adapter Registry, Releases,
// and Maintenance & Health. Zero fabricated statuses.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { discoverNetworkInterfaces } from '../services/networkInspector.js';

const PLATFORM_VERSION = '2.0.0-rc.1';

const DEVICE_ADAPTER_CATALOG = [
  {
    adapter_id: 'esp32-mqtt-v1',
    display_name: 'ESP32 MQTT v1 Adapter',
    category: 'Microcontroller / IoT Node',
    protocol: 'MQTT_V1 (lci/v1/d/<id>/*)',
    status: 'CONTRACT_READY',
    capabilities: {
      discovery: true,
      registration: true,
      authentication: true,
      configuration: true,
      telemetry: true,
      health_monitoring: true,
      firmware_update: 'ota_conditional',
      software_update: false,
      reboot: true,
      diagnostics: true
    }
  },
  {
    adapter_id: 'linux-node-agent',
    display_name: 'Linux Edge Node Adapter',
    category: 'Embedded Linux / SBC',
    protocol: 'MQTT_V1 + Local Agent',
    status: 'CONTRACT_READY',
    capabilities: {
      discovery: true,
      registration: true,
      authentication: true,
      configuration: true,
      telemetry: true,
      health_monitoring: true,
      firmware_update: 'manual_only',
      software_update: true,
      reboot: true,
      diagnostics: true
    }
  },
  {
    adapter_id: 'generic-sensor',
    display_name: 'Simple Sensor / Protocol Adapter',
    category: 'Fixed-Function Sensor / Gateway',
    protocol: 'MQTT_V1 / LEGACY_V1',
    status: 'CONTRACT_READY',
    capabilities: {
      discovery: true,
      registration: true,
      authentication: true,
      configuration: true,
      telemetry: true,
      health_monitoring: true,
      firmware_update: 'none',
      software_update: false,
      reboot: false,
      diagnostics: false
    }
  },
  {
    adapter_id: 'camera-access',
    display_name: 'Camera & Access Device Adapter',
    category: 'IP Camera / RFID Access Controller',
    protocol: 'HTTP Snapshot Proxy + MQTT_V1',
    status: 'CONTRACT_READY',
    capabilities: {
      discovery: false,
      registration: true,
      authentication: true,
      configuration: true,
      telemetry: false,
      health_monitoring: true,
      firmware_update: 'manual_only',
      software_update: false,
      reboot: false,
      diagnostics: true
    }
  }
];

function readDiskStats(targetPath) {
  try {
    const stat = fs.statfsSync(targetPath);
    const totalBytes = Number(stat.blocks) * Number(stat.bsize);
    const freeBytes = Number(stat.bavail) * Number(stat.bsize);
    const usedBytes = Math.max(0, totalBytes - freeBytes);
    const usedPct = totalBytes > 0 ? Math.round((usedBytes / totalBytes) * 100) : 0;
    return {
      path: targetPath,
      total_gb: Number((totalBytes / 1024 ** 3).toFixed(2)),
      free_gb: Number((freeBytes / 1024 ** 3).toFixed(2)),
      used_gb: Number((usedBytes / 1024 ** 3).toFixed(2)),
      used_pct: usedPct
    };
  } catch {
    return null;
  }
}

export function registerControlPlaneRoutes({
  router,
  db,
  privClient,
  listenerManager,
  getConfig,
  startedAt,
  projectDir,
  etcDir
}) {
  // 1. Server Configuration (Host + OS + NICs + Config Posture)
  router.register('GET', '/api/mgmt/v1/server/config', async ({ sendJson }) => {
    const cfg = getConfig();
    const interfaces = await discoverNetworkInterfaces().catch(() => []);
    const fwStatus = await privClient.call('firewall.status', {}).catch(() => null);
    const tlsMetaPath = path.join(etcDir, 'tls', 'san-meta.json');
    let tlsMeta = null;
    try {
      if (fs.existsSync(tlsMetaPath)) {
        tlsMeta = JSON.parse(fs.readFileSync(tlsMetaPath, 'utf8'));
      }
    } catch {
      tlsMeta = null;
    }

    sendJson(200, {
      ok: true,
      server: {
        hostname: os.hostname(),
        platform: os.platform(),
        arch: os.arch(),
        kernel: os.release(),
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
        uptime_sec: Math.floor(os.uptime()),
        cpu_count: os.cpus().length,
        memory_total_mb: Math.round(os.totalmem() / 1024 ** 2),
        memory_free_mb: Math.round(os.freemem() / 1024 ** 2)
      },
      interfaces,
      management: {
        access_mode: cfg.access_mode || 'LOCAL_ONLY',
        mgmt_port: cfg.mgmt_port || 9443,
        lan_interface: cfg.lan_interface || '',
        lan_ip: cfg.lan_ip || '',
        allowed_cidrs: cfg.allowed_cidrs || [],
        firewall_enabled: Boolean(cfg.firewall_enabled),
        project_dir: projectDir
      },
      firewall: fwStatus,
      tls: tlsMeta
    });
  });

  // 2. Deployment Profiles
  router.register('GET', '/api/mgmt/v1/profiles', async ({ sendJson }) => {
    const profiles = db.listDeploymentProfiles();
    sendJson(200, { ok: true, profiles });
  });

  // 3. Component Registry (Live Native + Docker + SQLite Status)
  router.register('GET', '/api/mgmt/v1/components', async ({ sendJson }) => {
    const dockerStatus = await privClient.call('docker.status', {}).catch((err) => ({
      docker_installed: false,
      daemon_running: false,
      error: err.message,
      services: []
    }));
    const backendHealth = await privClient.call('docker.backendHealth', {}).catch(() => null);
    const dbCheck = db.checkIntegrity();
    const listeners = listenerManager.getStatus();

    const components = [
      {
        component_id: 'lci-sfm-agent',
        display_name: 'Host Management Agent',
        plane: 'management',
        runtime: 'systemd (native Node.js)',
        version: PLATFORM_VERSION,
        status: 'running',
        health: dbCheck.ok ? 'healthy' : 'degraded',
        rollback_supported: true,
        manageable_action: false,
        details: `${listeners.accessMode} · ${(listeners.urls || []).join(', ')}`
      },
      {
        component_id: 'lci-sfm-privd',
        display_name: 'Privileged Helper (privd)',
        plane: 'management',
        runtime: 'systemd socket activation',
        version: PLATFORM_VERSION,
        status: dockerStatus.error ? 'degraded' : 'running',
        health: dockerStatus.error ? 'degraded' : 'healthy',
        rollback_supported: true,
        manageable_action: false,
        details: 'Allowlisted root IPC over Unix socket'
      }
    ];

    for (const svc of dockerStatus.services || []) {
      components.push({
        component_id: svc.container_name || svc.service,
        service_name: svc.service,
        display_name: svc.container_name || svc.service,
        plane: 'application',
        runtime: 'Docker Compose',
        version: svc.image || 'unknown',
        status: svc.running ? 'running' : svc.state || 'stopped',
        health: svc.health || (svc.running ? 'running' : 'stopped'),
        rollback_supported: true,
        manageable_action: true,
        details: (svc.ports || []).join(', ') || 'Internal bridge network'
      });
    }

    components.push({
      component_id: 'sqlite_db',
      display_name: 'Application & Management SQLite',
      plane: 'data',
      runtime: 'Embedded node:sqlite (WAL)',
      version: 'SQLite WAL',
      status: dbCheck.ok ? 'running' : 'degraded',
      health: backendHealth?.ready?.body?.sqlite?.ok && dbCheck.ok ? 'healthy' : dbCheck.ok ? 'mgmt_ok' : 'degraded',
      rollback_supported: true,
      manageable_action: false,
      details: `Mgmt DB: ${dbCheck.integrity} (${dbCheck.journal_mode})`
    });

    sendJson(200, {
      ok: true,
      docker_daemon_running: Boolean(dockerStatus.daemon_running),
      components
    });
  });

  // 4. Persistent Jobs & Execution History
  router.register('GET', '/api/mgmt/v1/jobs', async ({ query, sendJson }) => {
    const limit = Number(query.get('limit') || 50);
    const jobs = db.listJobs(limit);
    sendJson(200, { ok: true, jobs });
  });

  router.register('GET', '/api/mgmt/v1/jobs/:id', async ({ params, sendJson }) => {
    const job = db.getJob(params.id);
    if (!job) {
      sendJson(404, { ok: false, error: 'JOB_NOT_FOUND', message: `Job ${params.id} not found.` });
      return;
    }
    sendJson(200, { ok: true, job });
  });

  // 5. End Node Registry & Device Adapters
  router.register('GET', '/api/mgmt/v1/nodes', async ({ sendJson }) => {
    const nodes = db.listNodes();
    sendJson(200, { ok: true, nodes, adapters: DEVICE_ADAPTER_CATALOG });
  });

  router.register('GET', '/api/mgmt/v1/adapters', async ({ sendJson }) => {
    sendJson(200, { ok: true, adapters: DEVICE_ADAPTER_CATALOG });
  });

  // 6. Release Cache & Update Readiness
  router.register('GET', '/api/mgmt/v1/releases', async ({ sendJson }) => {
    const releases = db.listReleases();
    sendJson(200, {
      ok: true,
      current_version: PLATFORM_VERSION,
      offline_capable: true,
      signature_policy: 'SHA-256 + Ed25519 (Phase 5 enforcement)',
      releases
    });
  });

  // 7. Maintenance & Health Diagnostics
  router.register('GET', '/api/mgmt/v1/maintenance/health', async ({ sendJson }) => {
    const dbCheck = db.checkIntegrity();
    const auditCheck = db.verifyAuditChain();
    const dockerStatus = await privClient.call('docker.status', {}).catch(() => ({
      docker_installed: false,
      daemon_running: false,
      containers_running: 0,
      services: []
    }));
    const backendHealth = await privClient.call('docker.backendHealth', {}).catch(() => ({ ok: false }));
    const disk = readDiskStats(projectDir) || readDiskStats('/');
    const totalMem = os.totalmem();
    const freeMem = os.freemem();

    sendJson(200, {
      ok: true,
      agent: {
        version: PLATFORM_VERSION,
        uptime_sec: Math.floor((Date.now() - startedAt) / 1000),
        access_mode: getConfig().access_mode || 'LOCAL_ONLY'
      },
      host: {
        hostname: os.hostname(),
        cpu_count: os.cpus().length,
        load_avg: os.loadavg().map((n) => Number(n.toFixed(2))),
        memory_used_pct: totalMem > 0 ? Math.round(((totalMem - freeMem) / totalMem) * 100) : 0,
        memory_total_gb: Number((totalMem / 1024 ** 3).toFixed(2)),
        memory_free_gb: Number((freeMem / 1024 ** 3).toFixed(2)),
        disk
      },
      database: dbCheck,
      audit: auditCheck,
      docker: {
        daemon_running: Boolean(dockerStatus.daemon_running),
        containers_running: Number(dockerStatus.containers_running || 0),
        backend_ready: Boolean(backendHealth?.ok)
      }
    });
  });

  // Explicit RBAC-protected administrative audit verification trigger
  router.register(
    'POST',
    '/api/mgmt/v1/maintenance/verify-audit',
    async ({ session, clientIp, sendJson }) => {
      const result = db.verifyAuditChain();
      db.appendAudit({
        actor: session.username,
        ipAddress: clientIp,
        action: 'MAINTENANCE_AUDIT_VERIFIED',
        target: 'mgmt_audit_log',
        outcome: result.ok ? 'SUCCESS' : 'FAILURE',
        details: { checked: result.checked }
      });
      sendJson(200, { ok: true, audit: result });
    },
    { roles: ['admin', 'super_admin', 'operator'] }
  );
}
