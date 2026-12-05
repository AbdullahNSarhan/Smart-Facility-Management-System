// IPv4, RFC1918 Private LAN & Source CIDR Guard
// Rejects public Internet exposures and enforces allowed-source CIDRs at the socket/HTTP boundary.

export function normalizeRemoteIpv4(rawAddr) {
  if (!rawAddr || typeof rawAddr !== 'string') return '';
  const trimmed = rawAddr.trim();
  if (trimmed === '::1') return '127.0.0.1';
  if (trimmed.startsWith('::ffff:')) {
    return trimmed.slice('::ffff:'.length);
  }
  return trimmed;
}

export function isValidIpv4(ip) {
  if (typeof ip !== 'string') return false;
  const parts = ip.trim().split('.');
  if (parts.length !== 4) return false;
  return parts.every((p) => /^\d{1,3}$/.test(p) && Number(p) >= 0 && Number(p) <= 255);
}

export function ipv4ToUint32(ip) {
  if (!isValidIpv4(ip)) return null;
  const [a, b, c, d] = ip.trim().split('.').map(Number);
  return (((a << 24) >>> 0) + (b << 16) + (c << 8) + d) >>> 0;
}

export function isLoopbackIpv4(ip) {
  const n = ipv4ToUint32(ip);
  if (n === null) return false;
  return (n & 0xff000000) >>> 0 === 0x7f000000; // 127.0.0.0/8
}

export function isPrivateLanIpv4(ip) {
  const n = ipv4ToUint32(ip);
  if (n === null) return false;
  // 10.0.0.0/8
  if (((n & 0xff000000) >>> 0) === 0x0a000000) return true;
  // 172.16.0.0/12
  if (((n & 0xfff00000) >>> 0) === 0xac100000) return true;
  // 192.168.0.0/16
  if (((n & 0xffff0000) >>> 0) === 0xc0a80000) return true;
  return false;
}

export function isAllowedManagementBindIpv4(ip) {
  if (!isValidIpv4(ip)) return false;
  if (ip === '0.0.0.0' || ip === '255.255.255.255') return false;
  return isLoopbackIpv4(ip) || isPrivateLanIpv4(ip);
}

export function parseCidr(cidr) {
  if (typeof cidr !== 'string') return null;
  const trimmed = cidr.trim();
  const slashIdx = trimmed.indexOf('/');
  if (slashIdx === -1) {
    const ipNum = ipv4ToUint32(trimmed);
    if (ipNum === null) return null;
    return { ip: trimmed, prefix: 32, mask: 0xffffffff, base: ipNum };
  }
  const ipPart = trimmed.slice(0, slashIdx);
  const prefixStr = trimmed.slice(slashIdx + 1);
  if (!/^\d{1,2}$/.test(prefixStr)) return null;
  const prefix = Number(prefixStr);
  if (prefix < 8 || prefix > 32) return null;
  const ipNum = ipv4ToUint32(ipPart);
  if (ipNum === null) return null;
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  return { ip: ipPart, prefix, mask, base: (ipNum & mask) >>> 0 };
}

export function isValidPrivateCidr(cidr) {
  const parsed = parseCidr(cidr);
  if (!parsed) return false;
  return isLoopbackIpv4(parsed.ip) || isPrivateLanIpv4(parsed.ip);
}

export function ipv4MatchesCidr(ip, cidr) {
  const n = ipv4ToUint32(ip);
  const parsed = parseCidr(cidr);
  if (n === null || !parsed) return false;
  return ((n & parsed.mask) >>> 0) === parsed.base;
}

export const DEFAULT_ALLOWED_LAN_CIDRS = Object.freeze([
  '10.0.0.0/8',
  '172.16.0.0/12',
  '192.168.0.0/16'
]);

/**
 * Evaluates whether a client socket address is permitted to access the Management API.
 * Loopback (127.0.0.1 / ::1) is always permitted when reached via a loopback listener;
 * LAN clients must be RFC1918 private IPv4 and match at least one configured allowed CIDR.
 */
export function evaluateClientAccess(
  rawRemoteAddress,
  { accessMode = 'LOCAL_ONLY', degradedRecovery = false, allowedCidrs = DEFAULT_ALLOWED_LAN_CIDRS } = {}
) {
  const ip = normalizeRemoteIpv4(rawRemoteAddress);
  if (!isValidIpv4(ip)) {
    return { allowed: false, ip, reason: 'non_ipv4_or_invalid_source' };
  }
  if (isLoopbackIpv4(ip)) {
    if (accessMode === 'LAN_ONLY' && !degradedRecovery) {
      return { allowed: false, ip, reason: 'loopback_disabled_in_lan_only_mode' };
    }
    return { allowed: true, ip, scope: 'LOCAL' };
  }
  if (accessMode === 'LOCAL_ONLY') {
    return { allowed: false, ip, reason: 'lan_disabled_in_local_only_mode' };
  }
  if (!isPrivateLanIpv4(ip)) {
    return { allowed: false, ip, reason: 'public_internet_ip_forbidden' };
  }
  const cidrs = Array.isArray(allowedCidrs) && allowedCidrs.length > 0 ? allowedCidrs : DEFAULT_ALLOWED_LAN_CIDRS;
  const matched = cidrs.some((c) => ipv4MatchesCidr(ip, c));
  if (!matched) {
    return { allowed: false, ip, reason: 'source_ip_outside_allowed_cidrs' };
  }
  return { allowed: true, ip, scope: 'LAN' };
}
