// Controlled Docker Daemon, Compose Lifecycle, Readiness & Container Log Controller
import fs from 'node:fs';
import path from 'node:path';
import { redactText } from '../security/redactor.js';
import { validateServiceAction, validateServiceTarget } from '../security/validators.js';
import { readAppEnv } from './opsConfig.js';
import { execSafe } from './execSafe.js';

const CONTAINER_MAP = {
  frontend_dashboard: 'lci_frontend',
  backend: 'lci_backend',
  'mqtt-service': 'lci_mqtt_broker'
};

export function resolveComposeFileArgs({
  projectDir = process.env.LCI_PROJECT_DIR || '/opt/lci-sfm',
  etcDir = process.env.LCI_AGENT_ETC_DIR || '/etc/lci-sfm-agent'
} = {}) {
  const args = ['--project-directory', projectDir, '-f', path.join(projectDir, 'docker-compose.yml')];
  const { parsed } = readAppEnv(projectDir);
  if (String(parsed.TLS_ENABLED || 'false') === 'true') {
    const tlsFile = path.join(projectDir, 'docker-compose.tls.yml');
    if (fs.existsSync(tlsFile)) args.push('-f', tlsFile);
  }
  const accessOverride = path.join(etcDir, 'compose.access.override.yml');
  if (fs.existsSync(accessOverride)) {
    args.push('-f', accessOverride);
  }
  return args;
}

export async function getDockerAndServicesStatus({
  projectDir = process.env.LCI_PROJECT_DIR || '/opt/lci-sfm',
  actor = 'system'
} = {}) {
  const dockerBinary = fs.existsSync('/usr/bin/docker');
  if (!dockerBinary) {
    return {
      docker_installed: false,
      daemon_running: false,
      daemon_error: 'Docker binary (/usr/bin/docker) is not installed.',
      services: []
    };
  }

  let daemonInfo = null;
  try {
    const { stdout } = await execSafe('/usr/bin/docker', ['info', '--format', '{{json .}}'], {
      cwd: projectDir,
      timeoutMs: 8000,
      actor
    });
    daemonInfo = JSON.parse(stdout);
  } catch (err) {
    return {
      docker_installed: true,
      daemon_running: false,
      daemon_error: err.message || 'Docker daemon is unavailable.',
      services: Object.entries(CONTAINER_MAP).map(([service, container]) => ({
        service,
        container_name: container,
        state: 'daemon_unavailable',
        running: false,
        health: 'unknown'
      }))
    };
  }

  const services = [];
  for (const [serviceName, containerName] of Object.entries(CONTAINER_MAP)) {
    try {
      const { stdout } = await execSafe('/usr/bin/docker', ['inspect', containerName], {
        cwd: projectDir,
        timeoutMs: 6000,
        actor
      });
      const arr = JSON.parse(stdout);
      const c = arr[0] || {};
      const stateObj = c.State || {};
      const portsObj = c.NetworkSettings?.Ports || {};
      const publishedPorts = [];
      for (const [cPort, hostBindings] of Object.entries(portsObj)) {
        if (Array.isArray(hostBindings)) {
          for (const b of hostBindings) {
            publishedPorts.push(`${b.HostIp}:${b.HostPort}->${cPort}`);
          }
        }
      }
      services.push({
        service: serviceName,
        container_name: containerName,
        id: String(c.Id || '').slice(0, 12),
        image: c.Config?.Image || '',
        state: stateObj.Status || 'unknown',
        running: Boolean(stateObj.Running),
        health: stateObj.Health?.Status || (stateObj.Running ? 'running' : 'stopped'),
        started_at: stateObj.StartedAt || null,
        restart_count: c.RestartCount ?? 0,
        ports: publishedPorts
      });
    } catch {
      services.push({
        service: serviceName,
        container_name: containerName,
        id: null,
        image: null,
        state: 'not_created',
        running: false,
        health: 'missing',
        started_at: null,
        restart_count: 0,
        ports: []
      });
    }
  }

  return {
    docker_installed: true,
    daemon_running: true,
    server_version: daemonInfo?.ServerVersion || 'unknown',
    containers_running: daemonInfo?.ContainersRunning ?? 0,
    containers_total: daemonInfo?.Containers ?? 0,
    services
  };
}

export async function runServiceLifecycle({
  projectDir = process.env.LCI_PROJECT_DIR || '/opt/lci-sfm',
  etcDir = process.env.LCI_AGENT_ETC_DIR || '/etc/lci-sfm-agent',
  target,
  action,
  recreate = false,
  actor = 'system'
}) {
  const safeTarget = validateServiceTarget(target);
  const safeAction = recreate ? 'recreate' : validateServiceAction(action);
  const composeArgs = resolveComposeFileArgs({ projectDir, etcDir });

  // Validate compose configuration first
  await execSafe('/usr/bin/docker', ['compose', ...composeArgs, 'config', '-q'], {
    cwd: projectDir,
    timeoutMs: 15000,
    actor
  });

  const targetArgs = safeTarget === 'stack' ? [] : [safeTarget];
  let subcmd;
  if (safeAction === 'recreate') {
    subcmd = ['up', '-d', ...targetArgs];
  } else if (safeAction === 'start') {
    subcmd = ['up', '-d', ...targetArgs];
  } else if (safeAction === 'stop') {
    subcmd = ['stop', ...targetArgs];
  } else if (safeAction === 'restart') {
    subcmd = ['restart', ...targetArgs];
  }

  await execSafe('/usr/bin/docker', ['compose', ...composeArgs, ...subcmd], {
    cwd: projectDir,
    timeoutMs: 120000,
    useDeployLock: true,
    actor
  });

  return getDockerAndServicesStatus({ projectDir, actor });
}

export async function probeBackendInternalHealth({ actor = 'system' } = {}) {
  try {
    const { stdout } = await execSafe(
      '/usr/bin/docker',
      [
        'exec',
        'lci_backend',
        'node',
        '-e',
        "Promise.all([fetch('http://127.0.0.1:3000/api/health/live',{signal:AbortSignal.timeout(3500)}).then(r=>r.json()),fetch('http://127.0.0.1:3000/api/health/ready',{signal:AbortSignal.timeout(3500)}).then(async r=>({httpStatus:r.status,body:await r.json()}))]).then(([live,ready])=>console.log(JSON.stringify({ok:true,live,ready}))).catch(e=>{console.log(JSON.stringify({ok:false,error:e.message}));process.exit(0)})"
      ],
      { timeoutMs: 8000, actor }
    );
    return JSON.parse(stdout.trim());
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

export async function getContainerLogs({ containerKey, lines = 150, actor = 'system' }) {
  const map = {
    backend: 'lci_backend',
    frontend: 'lci_frontend',
    mqtt: 'lci_mqtt_broker'
  };
  const containerName = map[containerKey];
  if (!containerName) throw new Error(`Unsupported container log key: ${containerKey}`);
  const safeLines = String(Math.max(10, Math.min(500, Number(lines) || 150)));
  const { stdout, stderr } = await execSafe(
    '/usr/bin/docker',
    ['logs', '--tail', safeLines, '--timestamps', containerName],
    { timeoutMs: 8000, actor }
  );
  const combined = `${stdout}${stderr ? `\n${stderr}` : ''}`;
  return redactText(combined)
    .split(/\r?\n/)
    .filter(Boolean);
}

export async function runGuardedRepoUpdate({
  projectDir = process.env.LCI_PROJECT_DIR || '/opt/lci-sfm',
  actor = 'system'
}) {
  const scriptPath = path.join(projectDir, 'update.sh');
  const { stdout, stderr } = await execSafe('/usr/bin/bash', [scriptPath], {
    cwd: projectDir,
    timeoutMs: 600000,
    actor
  });
  return {
    ok: true,
    output: redactText(`${stdout}\n${stderr}`.trim())
  };
}

export async function runGuardedRepoInstall({
  projectDir = process.env.LCI_PROJECT_DIR || '/opt/lci-sfm',
  envOverrides = {},
  actor = 'system'
}) {
  const scriptPath = path.join(projectDir, 'install.sh');
  const allowedEnv = {};
  const allowKeys = [
    'LCI_SERVER_IP',
    'LCI_FRONTEND_PORT',
    'LCI_MQTT_PORT',
    'LCI_MQTT_BIND_IP',
    'LCI_TLS_ENABLED',
    'LCI_ADMIN_USERNAME',
    'LCI_SKIP_APT'
  ];
  for (const k of allowKeys) {
    if (envOverrides[k] !== undefined) {
      allowedEnv[k] = String(envOverrides[k]).replace(/[\r\n]/g, '');
    }
  }
  const { stdout, stderr } = await execSafe('/usr/bin/bash', [scriptPath, '--non-interactive'], {
    cwd: projectDir,
    extraEnv: allowedEnv,
    timeoutMs: 600000,
    actor
  });
  return {
    ok: true,
    output: redactText(`${stdout}\n${stderr}`.trim())
  };
}
