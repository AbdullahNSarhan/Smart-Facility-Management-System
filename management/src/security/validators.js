// Strict Zero-Dependency Input & Schema Validators for Management API and privd
import { isValidIpv4, isPrivateLanIpv4, isLoopbackIpv4, isValidPrivateCidr } from './cidrGuard.js';

export class ValidationError extends Error {
  constructor(message, field = null) {
    super(message);
    this.name = 'ValidationError';
    this.statusCode = 400;
    this.field = field;
  }
}

export const ACCESS_MODES = Object.freeze(['LOCAL_ONLY', 'LAN_ONLY', 'BOTH']);
export const SERVICE_TARGETS = Object.freeze(['stack', 'frontend_dashboard', 'backend', 'mqtt-service']);
export const SERVICE_ACTIONS = Object.freeze(['start', 'stop', 'restart']);
export const BACKUP_KINDS = Object.freeze(['FULL', 'SQLITE', 'CONFIG']);
export const LOG_SOURCES = Object.freeze(['agent', 'priv-ops', 'backend', 'frontend', 'mqtt', 'audit']);

export function validateAccessMode(mode, fieldName = 'access_mode') {
  const val = String(mode || '').trim().toUpperCase();
  if (!ACCESS_MODES.includes(val)) {
    throw new ValidationError(`Invalid ${fieldName}: must be LOCAL_ONLY, LAN_ONLY, or BOTH.`, fieldName);
  }
  return val;
}

export function validatePort(port, fieldName = 'port', { min = 1, max = 65535 } = {}) {
  const n = Number(port);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new ValidationError(`${fieldName} must be an integer port between ${min} and ${max}.`, fieldName);
  }
  return n;
}

export function validateMgmtPort(port) {
  return validatePort(port, 'mgmt_port', { min: 1024, max: 65535 });
}

export function validateInterfaceName(iface, { allowEmpty = false } = {}) {
  const s = String(iface ?? '').trim();
  if (!s && allowEmpty) return '';
  if (!/^[a-zA-Z0-9._-]{1,24}$/.test(s) || s === 'lo' || s.startsWith('docker') || s.startsWith('br-') || s.startsWith('veth')) {
    throw new ValidationError(`Invalid physical LAN interface name "${s}".`, 'lan_interface');
  }
  return s;
}

export function validateLanIpv4(ip, { allowEmpty = false } = {}) {
  const s = String(ip ?? '').trim();
  if (!s && allowEmpty) return '';
  if (!isValidIpv4(s)) {
    throw new ValidationError(`"${s}" is not a valid IPv4 address.`, 'lan_ip');
  }
  if (s === '0.0.0.0' || isLoopbackIpv4(s)) {
    throw new ValidationError(`LAN IP cannot be wildcard (0.0.0.0) or loopback (${s}). Use a private RFC1918 LAN IPv4.`, 'lan_ip');
  }
  if (!isPrivateLanIpv4(s)) {
    throw new ValidationError(
      `Public Internet IPv4 "${s}" is forbidden. Management and Facility consoles may only bind to private RFC1918 LAN addresses (10/8, 172.16/12, 192.168/16).`,
      'lan_ip'
    );
  }
  return s;
}

export function validateAllowedCidrs(cidrs) {
  if (!Array.isArray(cidrs) || cidrs.length === 0) {
    throw new ValidationError('allowed_cidrs must be a non-empty list of private IPv4 CIDRs.', 'allowed_cidrs');
  }
  if (cidrs.length > 24) {
    throw new ValidationError('allowed_cidrs cannot exceed 24 entries.', 'allowed_cidrs');
  }
  return cidrs.map((raw) => {
    const c = String(raw || '').trim();
    if (!isValidPrivateCidr(c)) {
      throw new ValidationError(
        `Invalid or public CIDR "${c}". Only private RFC1918/loopback CIDRs (prefix /8 to /32) are permitted.`,
        'allowed_cidrs'
      );
    }
    return c;
  });
}

export function validateUsername(username, fieldName = 'username') {
  const s = String(username || '').trim();
  if (!/^[a-zA-Z][a-zA-Z0-9_.-]{2,31}$/.test(s)) {
    throw new ValidationError(`${fieldName} must be 3–32 characters starting with a letter (letters, digits, _, ., -).`, fieldName);
  }
  return s;
}

export function validateStrongPassword(password, fieldName = 'password', { minLength = 14 } = {}) {
  if (typeof password !== 'string' || password.length < minLength || password.length > 128) {
    throw new ValidationError(`${fieldName} must be between ${minLength} and 128 characters.`, fieldName);
  }
  if (/^(replace|change_me|changeme|admin|password|123456)/i.test(password.trim())) {
    throw new ValidationError(`${fieldName} cannot use a placeholder or common default value.`, fieldName);
  }
  return password;
}

export function validateSafeIdentifier(id, fieldName = 'id') {
  const s = String(id || '').trim();
  if (!/^[a-zA-Z0-9._:-]{1,96}$/.test(s) || s.includes('..')) {
    throw new ValidationError(`Invalid ${fieldName} format.`, fieldName);
  }
  return s;
}

export function validateServiceTarget(target) {
  const s = String(target || '').trim();
  if (!SERVICE_TARGETS.includes(s)) {
    throw new ValidationError(`Unsupported service target "${s}".`, 'target');
  }
  return s;
}

export function validateServiceAction(action) {
  const s = String(action || '').trim().toLowerCase();
  if (!SERVICE_ACTIONS.includes(s)) {
    throw new ValidationError(`Unsupported service action "${s}".`, 'action');
  }
  return s;
}

export function validateBackupKind(kind) {
  const s = String(kind || '').trim().toUpperCase();
  if (!BACKUP_KINDS.includes(s)) {
    throw new ValidationError('Backup kind must be FULL, SQLITE, or CONFIG.', 'kind');
  }
  return s;
}

export function validateLogSource(source) {
  const s = String(source || '').trim().toLowerCase();
  if (!LOG_SOURCES.includes(s)) {
    throw new ValidationError(`Unsupported log source "${s}".`, 'source');
  }
  return s;
}
