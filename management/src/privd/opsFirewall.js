// Scoped Host Firewall (UFW) + Docker Container Source-CIDR Enforcement (DOCKER-USER)
// Never resets unrelated UFW rules; manages only rules tagged 'lci-sfm-mgmt' and chain 'LCI-SFM-MGMT'.

import fs from 'node:fs';
import { isValidPrivateCidr } from '../security/cidrGuard.js';
import { validatePort } from '../security/validators.js';
import { execSafe } from './execSafe.js';

const MGMT_CHAIN = 'LCI-SFM-MGMT';
const UFW_COMMENT = 'lci-sfm-mgmt';

export async function getFirewallStatus({ actor = 'system' } = {}) {
  const ufwInstalled = fs.existsSync('/usr/sbin/ufw');
  let ufwActive = false;
  let ufwRules = [];
  if (ufwInstalled) {
    try {
      const { stdout } = await execSafe('/usr/sbin/ufw', ['status', 'numbered'], { actor, timeoutMs: 8000 });
      ufwActive = /Status:\s*active/i.test(stdout);
      ufwRules = stdout
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l.startsWith('['));
    } catch {
      ufwActive = false;
    }
  }

  let dockerChainActive = false;
  let dockerChainRules = [];
  if (fs.existsSync('/usr/sbin/iptables')) {
    try {
      const { stdout } = await execSafe('/usr/sbin/iptables', ['-S', MGMT_CHAIN], { actor, timeoutMs: 5000 });
      dockerChainActive = true;
      dockerChainRules = stdout.split(/\r?\n/).filter(Boolean);
    } catch {
      dockerChainActive = false;
    }
  }

  return {
    ufw_installed: ufwInstalled,
    ufw_active: ufwActive,
    ufw_rules: ufwRules,
    managed_ufw_rules: ufwRules.filter((r) => r.includes(UFW_COMMENT)),
    docker_user_chain_active: dockerChainActive,
    docker_user_rules: dockerChainRules
  };
}

async function deleteManagedUfwRules(actor) {
  if (!fs.existsSync('/usr/sbin/ufw')) return;
  // Delete in reverse index order so rule numbers never shift under us
  for (let pass = 0; pass < 32; pass += 1) {
    let stdout = '';
    try {
      ({ stdout } = await execSafe('/usr/sbin/ufw', ['status', 'numbered'], { actor, timeoutMs: 8000 }));
    } catch {
      return;
    }
    const managedNums = [];
    for (const line of stdout.split(/\r?\n/)) {
      if (!line.includes(UFW_COMMENT)) continue;
      const m = line.match(/^\[\s*(\d+)\]/);
      if (m) managedNums.push(Number(m[1]));
    }
    if (managedNums.length === 0) break;
    const highest = Math.max(...managedNums);
    await execSafe('/usr/sbin/ufw', ['--force', 'delete', String(highest)], { actor, timeoutMs: 8000 });
  }
}

async function syncDockerUserChain({ enabled, allowedCidrs, protectedContainerPorts = [], actor = 'system' }) {
  if (!fs.existsSync('/usr/sbin/iptables')) return;
  // Check if DOCKER-USER exists (Docker daemon creates it)
  try {
    await execSafe('/usr/sbin/iptables', ['-S', 'DOCKER-USER'], { actor, timeoutMs: 5000 });
  } catch {
    return;
  }

  // Ensure LCI-SFM-MGMT chain exists and flush it cleanly
  try {
    await execSafe('/usr/sbin/iptables', ['-N', MGMT_CHAIN], { actor, timeoutMs: 5000 });
  } catch {
    // chain already exists
  }
  await execSafe('/usr/sbin/iptables', ['-F', MGMT_CHAIN], { actor, timeoutMs: 5000 });

  // Remove any duplicate jump rules first
  for (let i = 0; i < 4; i += 1) {
    try {
      await execSafe('/usr/sbin/iptables', ['-D', 'DOCKER-USER', '-j', MGMT_CHAIN], { actor, timeoutMs: 5000 });
    } catch {
      break;
    }
  }

  if (!enabled || protectedContainerPorts.length === 0) {
    try {
      await execSafe('/usr/sbin/iptables', ['-X', MGMT_CHAIN], { actor, timeoutMs: 5000 });
    } catch {
      // ignore
    }
    return;
  }

  // Allow loopback and internal Docker bridge traffic, enforce allowedCidrs on published container ports
  await execSafe('/usr/sbin/iptables', ['-A', MGMT_CHAIN, '-i', 'lo', '-j', 'RETURN'], { actor });
  await execSafe('/usr/sbin/iptables', ['-A', MGMT_CHAIN, '-s', '127.0.0.0/8', '-j', 'RETURN'], { actor });
  await execSafe('/usr/sbin/iptables', ['-A', MGMT_CHAIN, '-s', '172.16.0.0/12', '-j', 'RETURN'], { actor });
  await execSafe(
    '/usr/sbin/iptables',
    ['-A', MGMT_CHAIN, '-m', 'conntrack', '--ctstate', 'ESTABLISHED,RELATED', '-j', 'RETURN'],
    { actor }
  );

  for (const port of protectedContainerPorts) {
    const safePort = String(validatePort(port, 'container_port'));
    for (const cidr of allowedCidrs) {
      if (!isValidPrivateCidr(cidr)) continue;
      await execSafe(
        '/usr/sbin/iptables',
        ['-A', MGMT_CHAIN, '-p', 'tcp', '--dport', safePort, '-s', cidr, '-j', 'RETURN'],
        { actor }
      );
    }
    await execSafe('/usr/sbin/iptables', ['-A', MGMT_CHAIN, '-p', 'tcp', '--dport', safePort, '-j', 'DROP'], {
      actor
    });
  }

  await execSafe('/usr/sbin/iptables', ['-A', MGMT_CHAIN, '-j', 'RETURN'], { actor });
  await execSafe('/usr/sbin/iptables', ['-I', 'DOCKER-USER', '1', '-j', MGMT_CHAIN], { actor });
}

export async function applyFirewallPolicy({
  firewallEnabled = false,
  enableUfwDaemon = false,
  preserveSsh = true,
  accessMode = 'LOCAL_ONLY',
  mgmtPort = 9443,
  allowedCidrs = ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16'],
  protectedContainerPorts = [],
  actor = 'system'
} = {}) {
  const safeMgmtPort = validatePort(mgmtPort, 'mgmt_port', { min: 1024, max: 65535 });
  const cleanCidrs = (allowedCidrs || []).filter((c) => isValidPrivateCidr(c));
  if (cleanCidrs.length === 0) {
    throw new Error('At least one valid private CIDR is required for firewall rules.');
  }

  if (fs.existsSync('/usr/sbin/ufw')) {
    await deleteManagedUfwRules(actor);
    if (firewallEnabled) {
      if (preserveSsh) {
        await execSafe(
          '/usr/sbin/ufw',
          ['allow', '22/tcp', 'comment', UFW_COMMENT],
          { actor, timeoutMs: 8000 }
        );
      }
      if (accessMode === 'LAN_ONLY' || accessMode === 'BOTH') {
        for (const cidr of cleanCidrs) {
          await execSafe(
            '/usr/sbin/ufw',
            ['allow', 'from', cidr, 'to', 'any', 'port', String(safeMgmtPort), 'proto', 'tcp', 'comment', UFW_COMMENT],
            { actor, timeoutMs: 8000 }
          );
        }
      }
      if (enableUfwDaemon) {
        await execSafe('/usr/sbin/ufw', ['--force', 'enable'], { actor, timeoutMs: 10000 });
      }
    }
  }

  await syncDockerUserChain({
    enabled: Boolean(firewallEnabled),
    allowedCidrs: cleanCidrs,
    protectedContainerPorts,
    actor
  });

  return getFirewallStatus({ actor });
}
