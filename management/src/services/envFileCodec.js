// Comment-Preserving .env Codec, Validator & Service-Impact Analyzer
// Mirrors LCI-SFM backend/src/config/env.js constraints without exposing secret values to browsers.

import { isValidIpv4 } from '../security/cidrGuard.js';
import { ValidationError } from '../security/validators.js';

export const SECRET_ENV_KEYS = new Set([
  'LCI_BOOTSTRAP_ADMIN_PASSWORD',
  'MQTT_PASSWORD'
]);

export const EDITABLE_ENV_SCHEMA = Object.freeze({
  // Frontend & Access
  FRONTEND_BIND_IP: { section: 'frontend', type: 'ipv4', label: 'Dashboard Bind IPv4' },
  FRONTEND_PORT: { section: 'frontend', type: 'port', label: 'Dashboard HTTP Port' },
  FRONTEND_TLS_PORT: { section: 'frontend', type: 'port', label: 'Dashboard HTTPS Port' },
  TLS_ENABLED: { section: 'frontend', type: 'boolean', label: 'Enable Dashboard HTTPS/TLS' },
  ALLOWED_ORIGINS: { section: 'frontend', type: 'origins', label: 'Allowed Browser Origins (CSV)' },

  // Backend & Runtime
  PORT: { section: 'backend', type: 'port', label: 'Internal Backend Port' },
  TRUST_PROXY: { section: 'backend', type: 'trust_proxy', label: 'Trust Reverse Proxy Hop Count' },
  COMMAND_ACK_TIMEOUT_MS: { section: 'backend', type: 'int', min: 1000, max: 60000, label: 'Command ACK Timeout (ms)' },

  // MQTT Settings
  MQTT_ENABLED: { section: 'mqtt', type: 'boolean', label: 'Enable MQTT Broker Integration' },
  MQTT_BIND_IP: { section: 'mqtt', type: 'ipv4', label: 'MQTT Host Bind IPv4' },
  MQTT_PORT: { section: 'mqtt', type: 'port', label: 'MQTT Host Port' },
  MQTT_BROKER_URL: { section: 'mqtt', type: 'mqtt_url', label: 'Internal MQTT Broker URL' },
  MQTT_USERNAME: { section: 'mqtt', type: 'identifier', label: 'MQTT Backend Username' },
  MQTT_PASSWORD: { section: 'mqtt', type: 'secret', minLength: 24, label: 'MQTT Backend Password' },
  MQTT_CLIENT_ID: { section: 'mqtt', type: 'identifier', label: 'MQTT Backend Client ID' },
  MQTT_CONNECT_TIMEOUT_MS: { section: 'mqtt', type: 'int', min: 1000, max: 60000, label: 'MQTT Connect Timeout (ms)' },
  MQTT_RECONNECT_PERIOD_MS: { section: 'mqtt', type: 'int', min: 1000, max: 60000, label: 'MQTT Reconnect Period (ms)' },
  MQTT_NODE_STALE_MS: { section: 'mqtt', type: 'int', min: 5000, max: 3600000, label: 'Device Stale Window (ms)' },

  // Database Settings
  SQLITE_DB_PATH: { section: 'database', type: 'readonly', label: 'SQLite Database Path' },

  // Security & Session Settings
  LCI_BOOTSTRAP_ADMIN_USERNAME: { section: 'security', type: 'admin_user', label: 'Bootstrap Admin Username' },
  LCI_BOOTSTRAP_ADMIN_PASSWORD: { section: 'security', type: 'secret', minLength: 24, label: 'Bootstrap Admin Password' },
  SESSION_COOKIE_NAME: { section: 'security', type: 'identifier', label: 'Session Cookie Name' },
  SESSION_IDLE_TTL_MS: { section: 'security', type: 'int', min: 60000, max: 86400000, label: 'Session Idle Timeout (ms)' },
  SESSION_ABSOLUTE_TTL_MS: { section: 'security', type: 'int', min: 300000, max: 604800000, label: 'Session Max Lifetime (ms)' },
  SESSION_SECURE_COOKIE: { section: 'security', type: 'boolean', label: 'Require HTTPS Cookie (Secure)' },
  ALLOW_BEARER_COMPAT: { section: 'security', type: 'boolean', label: 'Legacy Bearer Token Compatibility' },

  // Default Edge Node Seed Settings
  NODE1_ID: { section: 'nodes', type: 'identifier', label: 'Slot 1 Node ID' },
  NODE2_ID: { section: 'nodes', type: 'identifier', label: 'Slot 2 Node ID' },
  NODE3_ID: { section: 'nodes', type: 'identifier', label: 'Slot 3 Node ID' },
  IP_NODE1: { section: 'nodes', type: 'ipv4', label: 'Slot 1 Default IPv4' },
  IP_NODE2: { section: 'nodes', type: 'ipv4', label: 'Slot 2 Default IPv4' },
  IP_NODE3: { section: 'nodes', type: 'ipv4', label: 'Slot 3 Default IPv4' }
});

export function parseEnvText(rawText) {
  const values = {};
  const lines = String(rawText || '').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    values[key] = val;
  }
  return values;
}

export function applyPatchToEnvText(originalText, patchMap) {
  const lines = String(originalText || '').split(/\r?\n/);
  if (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop();
  }
  const seen = new Set();
  const updated = lines.map((line) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#') || !line.includes('=')) return line;
    const eq = line.indexOf('=');
    const key = line.slice(0, eq).trim();
    if (Object.prototype.hasOwnProperty.call(patchMap, key)) {
      seen.add(key);
      const cleanVal = String(patchMap[key] ?? '').replace(/[\r\n]/g, '');
      return `${key}=${cleanVal}`;
    }
    return line;
  });
  for (const [key, val] of Object.entries(patchMap)) {
    if (!seen.has(key)) {
      const cleanVal = String(val ?? '').replace(/[\r\n]/g, '');
      updated.push(`${key}=${cleanVal}`);
    }
  }
  return `${updated.join('\n')}\n`;
}

export function validateEnvPatch(currentEnv, proposedPatch) {
  if (!proposedPatch || typeof proposedPatch !== 'object' || Array.isArray(proposedPatch)) {
    throw new ValidationError('Settings payload must be a JSON object.');
  }
  const normalizedPatch = {};
  for (const [key, rawVal] of Object.entries(proposedPatch)) {
    const spec = EDITABLE_ENV_SCHEMA[key];
    if (!spec) {
      throw new ValidationError(`Unsupported or protected configuration key "${key}".`, key);
    }
    if (spec.type === 'readonly') {
      throw new ValidationError(`${key} is managed by Docker volume mounts and cannot be edited here.`, key);
    }
    const val = String(rawVal ?? '').trim();
    if (spec.type === 'secret') {
      // Empty string means keep existing secret unchanged
      if (val === '') continue;
      if (val.length < (spec.minLength || 24) || /^(replace|change_me|changeme|example|your_|set_me)/i.test(val)) {
        throw new ValidationError(`${key} must be a strong non-placeholder secret of at least ${spec.minLength || 24} characters.`, key);
      }
      normalizedPatch[key] = val;
      continue;
    }
    if (spec.type === 'ipv4') {
      if (!isValidIpv4(val) || val === '0.0.0.0') {
        throw new ValidationError(`${key} ("${val}") must be a valid non-wildcard IPv4 address.`, key);
      }
    } else if (spec.type === 'port') {
      const n = Number(val);
      if (!Number.isInteger(n) || n < 1 || n > 65535) {
        throw new ValidationError(`${key} must be a valid TCP port (1–65535).`, key);
      }
    } else if (spec.type === 'boolean') {
      if (val !== 'true' && val !== 'false') {
        throw new ValidationError(`${key} must be "true" or "false".`, key);
      }
    } else if (spec.type === 'int') {
      const n = Number(val);
      if (!Number.isInteger(n) || n < spec.min || n > spec.max) {
        throw new ValidationError(`${key} must be an integer between ${spec.min} and ${spec.max}.`, key);
      }
    } else if (spec.type === 'mqtt_url') {
      let u;
      try {
        u = new URL(val);
      } catch {
        throw new ValidationError(`${key} must be a valid mqtt:// or mqtts:// URL.`, key);
      }
      if ((u.protocol !== 'mqtt:' && u.protocol !== 'mqtts:') || !u.hostname) {
        throw new ValidationError(`${key} must use mqtt:// or mqtts:// with a valid hostname.`, key);
      }
    } else if (spec.type === 'origins') {
      const parts = val.split(',').map((s) => s.trim()).filter(Boolean);
      if (parts.length === 0) {
        throw new ValidationError('ALLOWED_ORIGINS must include at least one http:// or https:// origin.', key);
      }
      for (const origin of parts) {
        try {
          const u = new URL(origin);
          if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('bad proto');
        } catch {
          throw new ValidationError(`Invalid origin "${origin}" in ALLOWED_ORIGINS.`, key);
        }
      }
    } else if (spec.type === 'admin_user') {
      if (val.toLowerCase() === 'admin' || !/^[a-zA-Z][a-zA-Z0-9_.-]{2,31}$/.test(val)) {
        throw new ValidationError('LCI_BOOTSTRAP_ADMIN_USERNAME must be 3–32 chars and cannot be "admin" in production.', key);
      }
    } else if (spec.type === 'trust_proxy') {
      if (!/^(true|false|\d+)$/i.test(val)) {
        throw new ValidationError('TRUST_PROXY must be true, false, or a non-negative hop count.', key);
      }
    } else if (spec.type === 'identifier') {
      if (!/^[a-zA-Z0-9_.:-]{2,64}$/.test(val)) {
        throw new ValidationError(`${key} contains invalid characters.`, key);
      }
    }
    normalizedPatch[key] = val;
  }

  const merged = { ...currentEnv, ...normalizedPatch };
  const idleMs = Number(merged.SESSION_IDLE_TTL_MS || 1800000);
  const absMs = Number(merged.SESSION_ABSOLUTE_TTL_MS || 28800000);
  if (idleMs > absMs) {
    throw new ValidationError('SESSION_IDLE_TTL_MS cannot exceed SESSION_ABSOLUTE_TTL_MS.', 'SESSION_IDLE_TTL_MS');
  }

  return normalizedPatch;
}

export function maskEnvForClient(envMap) {
  const values = {};
  const secrets = {};
  for (const [key, spec] of Object.entries(EDITABLE_ENV_SCHEMA)) {
    const raw = envMap[key] ?? '';
    if (SECRET_ENV_KEYS.has(key) || spec.type === 'secret') {
      secrets[key] = {
        configured: Boolean(raw && raw.length >= 16 && !/^replace/i.test(raw)),
        length: raw ? raw.length : 0
      };
    } else {
      values[key] = raw;
    }
  }
  return { values, secrets, schema: EDITABLE_ENV_SCHEMA };
}

/**
 * Computes the minimal set of Docker Compose services that need recreation for a given env change
 * so unrelated containers are not interrupted.
 */
export function determineAffectedServices(oldEnv, newEnv) {
  const changedKeys = Object.keys(EDITABLE_ENV_SCHEMA).filter(
    (k) => (oldEnv[k] ?? '') !== (newEnv[k] ?? '')
  );
  const services = new Set();
  const frontendKeys = new Set(['FRONTEND_BIND_IP', 'FRONTEND_PORT', 'FRONTEND_TLS_PORT', 'TLS_ENABLED']);
  const mqttBrokerKeys = new Set(['MQTT_BIND_IP', 'MQTT_PORT', 'MQTT_PASSWORD']);

  for (const k of changedKeys) {
    if (frontendKeys.has(k)) {
      services.add('frontend_dashboard');
    } else if (mqttBrokerKeys.has(k)) {
      services.add('mqtt-service');
      if (k === 'MQTT_PASSWORD') services.add('backend');
    } else {
      services.add('backend');
    }
  }
  return {
    changedKeys,
    servicesToRecreate: Array.from(services),
    rotateMosquittoPasswd: (oldEnv.MQTT_PASSWORD ?? '') !== (newEnv.MQTT_PASSWORD ?? '')
  };
}
