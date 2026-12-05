// Safe Fixed-Binary Process Runner for lci-sfm-privd
// Never invokes a shell (`shell: false`), scrubs environment variables, enforces shared deploy flock,
// and writes a redacted audit trail to /var/log/lci-sfm-agent/priv-ops.log.

import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { redactText } from '../security/redactor.js';

const ALLOWED_EXEC_PREFIXES = ['/usr/bin/', '/usr/sbin/', '/bin/', '/sbin/', '/opt/lci-sfm/'];

function resolveLockFile() {
  if (process.env.LCI_DEPLOY_LOCK_FILE) return process.env.LCI_DEPLOY_LOCK_FILE;
  if (fs.existsSync('/var/lock')) return '/var/lock/lci-sfm-deploy.lock';
  if (fs.existsSync('/run/lock')) return '/run/lock/lci-sfm-deploy.lock';
  return '/tmp/lci-sfm-deploy.lock';
}

export function appendPrivAuditLog(entry) {
  const logDir = process.env.LCI_AGENT_LOG_DIR || '/var/log/lci-sfm-agent';
  try {
    fs.mkdirSync(logDir, { recursive: true, mode: 0o750 });
    const logPath = path.join(logDir, 'priv-ops.log');
    const line = JSON.stringify({
      timestamp: new Date().toISOString(),
      ...entry,
      args: (entry.args || []).map((a) => redactText(String(a)))
    }) + '\n';
    fs.appendFileSync(logPath, line, { mode: 0o600 });
  } catch {
    // non-fatal in read-only test sandboxes
  }
}

export function execSafe(binaryPath, args = [], {
  cwd = '/opt/lci-sfm',
  timeoutMs = 30000,
  extraEnv = {},
  useDeployLock = false,
  actor = 'system'
} = {}) {
  const resolvedBin = path.resolve(binaryPath);
  if (!ALLOWED_EXEC_PREFIXES.some((p) => resolvedBin.startsWith(p))) {
    return Promise.reject(new Error(`Blocked non-allowlisted executable path: ${resolvedBin}`));
  }
  if (!Array.isArray(args) || args.some((a) => typeof a !== 'string' || a.includes('\0'))) {
    return Promise.reject(new Error('Invalid executable argument list.'));
  }

  let cmd = resolvedBin;
  let cmdArgs = [...args];
  if (useDeployLock) {
    const lockFile = resolveLockFile();
    cmd = '/usr/bin/flock';
    cmdArgs = ['-w', '5', lockFile, resolvedBin, ...args];
  }

  const safeEnv = {
    PATH: '/usr/sbin:/usr/bin:/sbin:/bin',
    HOME: '/root',
    LANG: 'C.UTF-8',
    LC_ALL: 'C.UTF-8',
    ...extraEnv
  };

  const startedAt = Date.now();
  return new Promise((resolve, reject) => {
    execFile(
      cmd,
      cmdArgs,
      {
        cwd: fs.existsSync(cwd) ? cwd : '/',
        env: safeEnv,
        shell: false,
        timeout: timeoutMs,
        maxBuffer: 4 * 1024 * 1024
      },
      (err, stdout, stderr) => {
        const durationMs = Date.now() - startedAt;
        const exitCode = err ? (typeof err.code === 'number' ? err.code : 1) : 0;
        appendPrivAuditLog({
          actor,
          binary: resolvedBin,
          args,
          useDeployLock,
          exitCode,
          durationMs
        });
        if (err) {
          const cleanStderr = redactText(String(stderr || stdout || err.message).trim());
          const wrapped = new Error(cleanStderr || `Command ${path.basename(resolvedBin)} exited with ${exitCode}`);
          wrapped.exitCode = exitCode;
          wrapped.stdout = redactText(String(stdout || ''));
          wrapped.stderr = cleanStderr;
          reject(wrapped);
          return;
        }
        resolve({
          stdout: String(stdout || ''),
          stderr: String(stderr || ''),
          durationMs
        });
      }
    );
  });
}
