// Secret Redaction Engine for Management API, Audit Logs, and Log Viewers
// Ensures plaintext passwords, tokens, session cookies, and hashes never reach browser responses or logs.

const SENSITIVE_KEY_RE = /(password|secret|token|cookie|verifier|hash|private_key|pin|authorization)/i;

const LINE_PATTERNS = [
  { re: /((?:PASSWORD|SECRET|TOKEN|PIN|COOKIE)[A-Z0-9_]*\s*=\s*)([^\s"'`]+)/gi, rep: '$1[REDACTED]' },
  { re: /(scrypt\$\d+\$\d+\$\d+\$)[a-f0-9]+\$[a-f0-9]+/gi, rep: '$1[REDACTED]' },
  { re: /(lci_mgmt_sid|lci_sid)=[^;\s]+/gi, rep: '$1=[REDACTED]' },
  { re: /(Bearer\s+)[A-Za-z0-9._~+/-]+=*/gi, rep: '$1[REDACTED]' }
];

export function redactText(input) {
  if (typeof input !== 'string' || input.length === 0) return '';
  let out = input;
  for (const { re, rep } of LINE_PATTERNS) {
    out = out.replace(re, rep);
  }
  return out;
}

export function redactObject(value, depth = 0) {
  if (depth > 8 || value === null || value === undefined) return value;
  if (typeof value === 'string') return redactText(value);
  if (typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    return value.map((item) => redactObject(item, depth + 1));
  }
  const clean = {};
  for (const [k, v] of Object.entries(value)) {
    if (SENSITIVE_KEY_RE.test(k)) {
      clean[k] = v ? '[REDACTED]' : '';
    } else {
      clean[k] = redactObject(v, depth + 1);
    }
  }
  return clean;
}
