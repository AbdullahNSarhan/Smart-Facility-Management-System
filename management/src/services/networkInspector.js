// Read-Only Host Network Interface, DHCP/Static Lease & Port Conflict Inspector
// Uses /sys/class/net, `ip -j`, and `ss` via execFile() without mutating host network configs.

import { execFile } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import { promisify } from 'node:util';
import { isPrivateLanIpv4, isValidIpv4 } from '../security/cidrGuard.js';

const execFileAsync = promisify(execFile);

function isVirtualInterfaceName(name) {
  return (
    !name ||
    name === 'lo' ||
    name.startsWith('docker') ||
    name.startsWith('br-') ||
    name.startsWith('veth') ||
    name.startsWith('virbr') ||
    name.startsWith('cali')
  );
}

export async function discoverNetworkInterfaces() {
  let ipJson = [];
  let routeJson = [];
  try {
    const { stdout } = await execFileAsync('/usr/sbin/ip', ['-j', '-4', 'addr', 'show'], { timeout: 4000 });
    ipJson = JSON.parse(stdout || '[]');
  } catch {
    ipJson = [];
  }
  try {
    const { stdout } = await execFileAsync('/usr/sbin/ip', ['-j', '-4', 'route', 'show', 'default'], { timeout: 4000 });
    routeJson = JSON.parse(stdout || '[]');
  } catch {
    routeJson = [];
  }

  const defaultRoutesByDev = new Map();
  for (const r of routeJson) {
    if (r?.dev && r?.gateway) {
      defaultRoutesByDev.set(r.dev, r.gateway);
    }
  }

  const interfaces = [];
  const sysNetDir = '/sys/class/net';
  const candidateNames = new Set(ipJson.map((i) => i.ifname));
  if (fs.existsSync(sysNetDir)) {
    for (const name of fs.readdirSync(sysNetDir)) {
      candidateNames.add(name);
    }
  }

  for (const ifname of Array.from(candidateNames).sort()) {
    if (isVirtualInterfaceName(ifname)) continue;
    const ipEntry = ipJson.find((i) => i.ifname === ifname);
    let operstate = String(ipEntry?.operstate || '').toLowerCase();
    let mac = '';
    try {
      if (!operstate) {
        operstate = fs.readFileSync(`/sys/class/net/${ifname}/operstate`, 'utf8').trim().toLowerCase();
      }
      mac = fs.readFileSync(`/sys/class/net/${ifname}/address`, 'utf8').trim();
    } catch {
      // ignore virtual/missing sysfs attributes
    }

    const addresses = (ipEntry?.addr_info || [])
      .filter((a) => a.family === 'inet' && isValidIpv4(a.local))
      .map((a) => {
        const isDhcp = Boolean(a.dynamic) || (typeof a.valid_life_time === 'number' && a.valid_life_time < 0xffffffff);
        return {
          ip: a.local,
          prefixlen: a.prefixlen,
          cidr: `${a.local}/${a.prefixlen}`,
          assignment: isDhcp ? 'DHCP' : 'STATIC',
          valid_lft_sec: a.valid_life_time === 0xffffffff ? null : a.valid_life_time,
          private_lan: isPrivateLanIpv4(a.local)
        };
      });

    interfaces.push({
      name: ifname,
      active: operstate === 'up' || addresses.length > 0,
      operstate: operstate || 'unknown',
      mac: mac || 'unknown',
      gateway: defaultRoutesByDev.get(ifname) || null,
      addresses
    });
  }

  return interfaces;
}

export async function listListeningTcpPorts() {
  try {
    const { stdout } = await execFileAsync('/usr/bin/ss', ['-tlnH'], { timeout: 4000 });
    const bindings = [];
    for (const line of String(stdout || '').split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const cols = trimmed.split(/\s+/);
      const localCol = cols[3] || '';
      const lastColon = localCol.lastIndexOf(':');
      if (lastColon <= 0) continue;
      const rawHost = localCol.slice(0, lastColon).replace(/^\[|\]$/g, '').split('%')[0];
      const port = Number(localCol.slice(lastColon + 1));
      if (Number.isInteger(port) && port > 0) {
        bindings.push({ host: rawHost, port });
      }
    }
    return bindings;
  } catch {
    return [];
  }
}

/**
 * Checks whether `host:port` is free to bind (ignoring ports already owned by our own excluded set).
 */
export async function checkPortConflict({ host, port, ownedBindings = [] }) {
  const isOwned = ownedBindings.some(
    (b) => Number(b.port) === Number(port) && (b.host === host || b.host === '0.0.0.0' || host === '0.0.0.0')
  );
  if (isOwned) {
    return { conflict: false, ownedBySelf: true };
  }

  const active = await listListeningTcpPorts();
  const hit = active.find((b) => {
    if (b.port !== Number(port)) return false;
    if (b.host === '0.0.0.0' || b.host === '*' || b.host === '::') return true;
    if (host === '0.0.0.0') return true;
    return b.host === host;
  });
  if (hit) {
    return { conflict: true, reason: `TCP port ${port} is already in use on ${hit.host}:${hit.port}.` };
  }

  // Ephemeral socket probe for certainty when target IP exists on host
  const bindOk = await new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', (err) => {
      if (err.code === 'EADDRINUSE') resolve({ ok: false, reason: `Port ${port} is already bound on ${host}.` });
      else if (err.code === 'EACCES') resolve({ ok: false, reason: `Insufficient privileges to bind port ${port} on ${host}.` });
      else if (err.code === 'EADDRNOTAVAIL') resolve({ ok: false, reason: `Address ${host} is not assigned to any active host interface.` });
      else resolve({ ok: false, reason: err.message });
    });
    srv.listen({ host, port: Number(port), exclusive: true }, () => {
      srv.close(() => resolve({ ok: true }));
    });
  });

  if (!bindOk.ok) {
    return { conflict: true, reason: bindOk.reason };
  }
  return { conflict: false };
}

export function buildAccessUrls({ mgmtStatus, appEnv, appAccessMode = null }) {
  const mgmtUrls = mgmtStatus?.urls || [];
  const tlsEnabled = String(appEnv?.TLS_ENABLED || 'false') === 'true';
  const scheme = tlsEnabled ? 'https' : 'http';
  const rawPort = Number(tlsEnabled ? appEnv?.FRONTEND_TLS_PORT || 443 : appEnv?.FRONTEND_PORT || 80);
  const defaultPort = tlsEnabled ? 443 : 80;
  const portSuffix = rawPort === defaultPort ? '' : `:${rawPort}`;
  const bindIp = String(appEnv?.FRONTEND_BIND_IP || '127.0.0.1').trim();
  const effectiveAppMode = appAccessMode || (bindIp === '127.0.0.1' ? 'LOCAL_ONLY' : 'LAN_ONLY');

  const dashboardUrls = [];
  if (effectiveAppMode === 'LOCAL_ONLY') {
    dashboardUrls.push(`${scheme}://127.0.0.1${portSuffix}/`);
  } else if (effectiveAppMode === 'BOTH') {
    dashboardUrls.push(`${scheme}://127.0.0.1${portSuffix}/`);
    if (bindIp && bindIp !== '127.0.0.1') {
      dashboardUrls.push(`${scheme}://${bindIp}${portSuffix}/`);
    }
  } else {
    dashboardUrls.push(`${scheme}://${bindIp}${portSuffix}/`);
  }

  const mqttBind = String(appEnv?.MQTT_BIND_IP || '127.0.0.1').trim();
  const mqttPort = Number(appEnv?.MQTT_PORT || 1883);

  return {
    management: mgmtUrls,
    dashboard: dashboardUrls,
    mqtt: `mqtt://${mqttBind}:${mqttPort}`
  };
}
