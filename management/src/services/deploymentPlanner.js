// Real-State Deployment Validator & Dependency-Aware Planner (Milestone M2)
import fs from 'node:fs';
import os from 'node:os';
import { discoverNetworkInterfaces, listListeningTcpPorts } from './networkInspector.js';

export const COMPONENT_DEPENDENCY_GRAPH = Object.freeze({
  'lci-sfm-agent': { deps: [], service: 'lci-sfm-agent.service', plane: 'management', requiresDocker: false },
  'lci-sfm-privd': { deps: ['lci-sfm-agent'], service: 'lci-sfm-privd.socket', plane: 'management', requiresDocker: false },
  sqlite_db: { deps: [], service: 'lci_backend', plane: 'data', requiresDocker: true },
  lci_mqtt_broker: { deps: [], service: 'mqtt-service', plane: 'application', requiresDocker: true },
  lci_backend: { deps: ['sqlite_db', 'lci_mqtt_broker'], service: 'backend', plane: 'application', requiresDocker: true },
  lci_frontend: { deps: ['lci_backend'], service: 'frontend_dashboard', plane: 'application', requiresDocker: true },
  tls_local_ca: { deps: ['lci_frontend'], service: 'frontend_dashboard', plane: 'security', requiresDocker: true },
  ufw_lan_policy: { deps: ['lci-sfm-agent'], service: 'ufw', plane: 'security', requiresDocker: false }
});

export function resolveComponentDependencies(selectedComponents = []) {
  const known = new Set(Object.keys(COMPONENT_DEPENDENCY_GRAPH));
  const unknown = [];
  const selectedSet = new Set();
  for (const raw of selectedComponents) {
    const id = String(raw || '').trim();
    if (!id) continue;
    if (!known.has(id)) {
      unknown.push(id);
    } else {
      selectedSet.add(id);
    }
  }

  const visited = new Set();
  const executionOrder = [];
  const autoDependencies = [];

  function visit(id) {
    if (visited.has(id)) return;
    visited.add(id);
    const meta = COMPONENT_DEPENDENCY_GRAPH[id];
    for (const dep of meta?.deps || []) {
      if (!selectedSet.has(dep) && !autoDependencies.includes(dep)) {
        autoDependencies.push(dep);
      }
      visit(dep);
    }
    executionOrder.push(id);
  }

  for (const id of selectedSet) {
    visit(id);
  }

  return {
    selected: Array.from(selectedSet),
    unknown,
    auto_dependencies: autoDependencies,
    execution_order: executionOrder
  };
}

function inspectDiskFreeGb(targetPath) {
  try {
    const st = fs.statfsSync(targetPath);
    return Number(((Number(st.bavail) * Number(st.bsize)) / 1024 ** 3).toFixed(2));
  } catch {
    return null;
  }
}

export class DeploymentPlanner {
  constructor({ db, jobRepo, privClient, getConfig, projectDir, systemInspector = null }) {
    this.db = db;
    this.jobRepo = jobRepo;
    this.privClient = privClient;
    this.getConfig = getConfig;
    this.projectDir = projectDir;
    this.systemInspector = systemInspector;
  }

  async _inspectHostState() {
    if (typeof this.systemInspector === 'function') {
      return this.systemInspector();
    }
    const [dockerStatus, interfaces, listeningPorts] = await Promise.all([
      this.privClient.call('docker.status', {}).catch((err) => ({
        docker_installed: false,
        daemon_running: false,
        services: [],
        error: err.message
      })),
      discoverNetworkInterfaces().catch(() => []),
      listListeningTcpPorts().catch(() => [])
    ]);
    const freeDiskGb = inspectDiskFreeGb(this.projectDir) ?? inspectDiskFreeGb('/');
    const freeMemMb = Math.round(os.freemem() / 1024 ** 2);
    const totalMemMb = Math.round(os.totalmem() / 1024 ** 2);
    const backups = this.db.listBackupRecords();
    const dbCheck = this.db.checkIntegrity();

    return {
      docker_installed: Boolean(dockerStatus.docker_installed),
      docker_daemon_running: Boolean(dockerStatus.daemon_running),
      docker_services: dockerStatus.services || [],
      interfaces,
      listening_ports: listeningPorts,
      free_disk_gb: freeDiskGb,
      free_mem_mb: freeMemMb,
      total_mem_mb: totalMemMb,
      backups_count: backups.length,
      mgmt_db_ok: Boolean(dbCheck.ok)
    };
  }

  async validateAndPlan(input = {}, { actor = 'system', persist = false } = {}) {
    const profiles = this.db.listDeploymentProfiles();
    const profileId = String(input.profile_id || 'standard-sfm').trim();
    const profile = profiles.find((p) => p.profile_id === profileId);

    const blockingIssues = [];
    const warnings = [];

    if (!profile) {
      blockingIssues.push({
        code: 'INVALID_PROFILE',
        message: `Deployment profile '${profileId}' does not exist.`
      });
    }

    const requestedComponents = Array.isArray(input.components) && input.components.length > 0
      ? input.components
      : profile?.components || [];

    const resolved = resolveComponentDependencies(requestedComponents);
    if (resolved.selected.length === 0) {
      blockingIssues.push({
        code: 'NO_COMPONENTS_SELECTED',
        message: 'At least one valid component must be selected for deployment.'
      });
    }
    if (resolved.unknown.length > 0) {
      blockingIssues.push({
        code: 'UNKNOWN_COMPONENTS',
        message: `Unknown component(s): ${resolved.unknown.join(', ')}.`
      });
    }
    if (resolved.auto_dependencies.length > 0) {
      warnings.push({
        code: 'AUTO_DEPENDENCIES_ADDED',
        message: `Automatically included required dependencies: ${resolved.auto_dependencies.join(', ')}.`
      });
    }

    const host = await this._inspectHostState();
    const reqs = profile?.requirements || { min_ram_mb: 512, min_disk_gb: 2, requires_docker: false };
    const needsDocker =
      Boolean(reqs.requires_docker) ||
      resolved.execution_order.some((c) => COMPONENT_DEPENDENCY_GRAPH[c]?.requiresDocker);

    if (!host.mgmt_db_ok) {
      blockingIssues.push({
        code: 'MGMT_DB_UNHEALTHY',
        message: 'Management SQLite database failed integrity check.'
      });
    }

    if (needsDocker && (!host.docker_installed || !host.docker_daemon_running)) {
      blockingIssues.push({
        code: 'DOCKER_UNAVAILABLE',
        message: 'Docker Engine daemon is required by the selected components but is not running.'
      });
    }

    const minDiskGb = Number(reqs.min_disk_gb || 2);
    if (host.free_disk_gb !== null && host.free_disk_gb < minDiskGb) {
      blockingIssues.push({
        code: 'INSUFFICIENT_DISK_SPACE',
        message: `Available disk space (${host.free_disk_gb} GB) is below required minimum (${minDiskGb} GB).`
      });
    } else if (host.free_disk_gb !== null && host.free_disk_gb < minDiskGb + 3) {
      warnings.push({
        code: 'LOW_DISK_HEADROOM',
        message: `Disk headroom is tight (${host.free_disk_gb} GB free; recommended >= ${minDiskGb + 3} GB).`
      });
    }

    const minRamMb = Number(reqs.min_ram_mb || 512);
    if (host.total_mem_mb > 0 && host.total_mem_mb < minRamMb) {
      warnings.push({
        code: 'LOW_SYSTEM_MEMORY',
        message: `Total host RAM (${host.total_mem_mb} MB) is below profile recommendation (${minRamMb} MB).`
      });
    }

    // Validate requested ports & detect conflicts against non-owned listeners
    const requestedPorts = [];
    const cfg = this.getConfig ? this.getConfig() : {};
    const frontendPort = Number(input.frontend_port || 80);
    const tlsPort = Number(input.frontend_tls_port || 443);
    const mqttPort = Number(input.mqtt_port || 1883);
    const mgmtPort = Number(input.mgmt_port || cfg.mgmt_port || 9443);

    for (const [label, portVal] of [
      ['Dashboard HTTP', frontendPort],
      ['Dashboard HTTPS', tlsPort],
      ['MQTT Broker', mqttPort],
      ['Management HTTPS', mgmtPort]
    ]) {
      if (!Number.isInteger(portVal) || portVal < 1 || portVal > 65535) {
        blockingIssues.push({
          code: 'INVALID_PORT',
          message: `${label} port '${portVal}' is outside the valid TCP range (1-65535).`
        });
      }
    }

    if (resolved.execution_order.includes('lci_frontend')) {
      requestedPorts.push({ name: 'frontend_http', port: frontendPort });
      if (resolved.execution_order.includes('tls_local_ca')) {
        requestedPorts.push({ name: 'frontend_https', port: tlsPort });
      }
    }
    if (resolved.execution_order.includes('lci_mqtt_broker')) {
      requestedPorts.push({ name: 'mqtt', port: mqttPort });
    }

    // Check explicit conflict overrides or unexpected external listeners
    const ownedPorts = new Set([80, 443, 1883, Number(cfg.mgmt_port || 9443)]);
    for (const rp of requestedPorts) {
      const conflictHit = (host.listening_ports || []).find(
        (lp) => Number(lp.port) === Number(rp.port) && (!ownedPorts.has(Number(lp.port)) || lp.external_conflict)
      );
      if (conflictHit) {
        blockingIssues.push({
          code: 'PORT_CONFLICT',
          message: `Requested port ${rp.port} (${rp.name}) conflicts with an active listener on ${conflictHit.host || '0.0.0.0'}:${conflictHit.port}.`
        });
      }
    }

    if (host.backups_count === 0) {
      warnings.push({
        code: 'NO_MANAGED_BACKUP',
        message: 'No managed backup exists yet; a pre-deployment backup step will be executed automatically.'
      });
    }

    const existingRunning = (host.docker_services || []).filter((s) => s.running).map((s) => s.container_name || s.service);
    if (existingRunning.length > 0 && needsDocker) {
      warnings.push({
        code: 'EXISTING_DEPLOYMENT_DETECTED',
        message: `Existing running stack detected (${existingRunning.join(', ')}); deployment will preserve data volumes and credentials.`
      });
    }

    const status =
      blockingIssues.length > 0 ? 'BLOCKED' : warnings.length > 0 ? 'VALID_WITH_WARNINGS' : 'VALID';

    const affectedServices = Array.from(
      new Set(resolved.execution_order.map((c) => COMPONENT_DEPENDENCY_GRAPH[c]?.service).filter(Boolean))
    );

    const plan = {
      profile_id: profileId,
      profile_name: profile?.name || 'Unknown Profile',
      status,
      executable: status !== 'BLOCKED',
      requires_approval: true,
      selected_components: resolved.selected,
      auto_dependencies: resolved.auto_dependencies,
      execution_order: resolved.execution_order,
      affected_services: affectedServices,
      required_backups: ['mgmt.db', ...(needsDocker ? ['lci_sfm.db', 'agent.json'] : ['agent.json'])],
      configuration_changes: [
        input.access_mode ? `Management access mode: ${input.access_mode}` : `Preserve access mode: ${cfg.access_mode || 'LOCAL_ONLY'}`,
        ...(resolved.execution_order.includes('tls_local_ca') ? ['Verify/preserve local CA HTTPS termination'] : []),
        ...(resolved.execution_order.includes('ufw_lan_policy') ? ['Verify UFW LAN CIDR policy & SSH preservation'] : [])
      ],
      estimated_impact: needsDocker ? 'Brief service verification/reload (<15s); zero data loss' : 'Zero application downtime',
      warnings,
      blocking_issues: blockingIssues,
      recovery_considerations: [
        'Pre-deployment SQLite hot backup and config snapshot created before any mutation.',
        'Existing administrator credentials, TLS private keys, and SQLite volumes are preserved.',
        'If interrupted during a non-idempotent stage, startup recovery halts in RECOVERY_PENDING for safe operator inspection.'
      ],
      host_snapshot: {
        free_disk_gb: host.free_disk_gb,
        free_mem_mb: host.free_mem_mb,
        total_mem_mb: host.total_mem_mb,
        docker_daemon_running: host.docker_daemon_running,
        existing_running_services: existingRunning
      }
    };

    return persist ? this.jobRepo.savePlan(plan, actor) : plan;
  }
}
