#!/usr/bin/env node
// Local Root Emergency Recovery, Credential Bootstrap & Audit Verification CLI
// Usage:
//   sudo lci-sfm-agent-ctl status
//   sudo lci-sfm-agent-ctl emergency-local   (Forces LOCAL_ONLY https://127.0.0.1:9443 and restarts agent)
//   sudo lci-sfm-agent-ctl reset-password <username>
//   sudo lci-sfm-agent-ctl verify-audit

import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { MgmtDatabase } from '../src/db/mgmtDatabase.js';
import { readAgentConfig, writeAgentConfig } from '../src/privd/opsConfig.js';
import { hashPassword } from '../src/security/auth.js';

const etcDir = process.env.LCI_AGENT_ETC_DIR || '/etc/lci-sfm-agent';
const varDir = process.env.LCI_AGENT_VAR_DIR || '/var/lib/lci-sfm-agent';
const projectDir = process.env.LCI_PROJECT_DIR || '/opt/lci-sfm';
const dbPath = path.join(varDir, 'mgmt.db');

const subcmd = process.argv[2] || 'status';

if (subcmd === 'status') {
  const cfg = readAgentConfig(etcDir, projectDir);
  console.log(JSON.stringify({ config: cfg, db_exists: fs.existsSync(dbPath) }, null, 2));
  process.exit(0);
}

if (process.getuid && process.getuid() !== 0 && process.env.LCI_SKIP_ROOT_CHECK !== '1') {
  console.error('ERROR: Run lci-sfm-agent-ctl with sudo for recovery or administrative operations.');
  process.exit(1);
}

if (subcmd === 'emergency-local') {
  const current = readAgentConfig(etcDir, projectDir);
  const next = {
    ...current,
    access_mode: 'LOCAL_ONLY',
    mgmt_port: current.mgmt_port || 9443
  };
  writeAgentConfig(next, etcDir);
  if (fs.existsSync(dbPath)) {
    const db = new MgmtDatabase(dbPath);
    db.appendAudit({
      actor: 'root-cli',
      ipAddress: '127.0.0.1',
      action: 'EMERGENCY_LOCAL_RECOVERY',
      target: `127.0.0.1:${next.mgmt_port}`,
      outcome: 'SUCCESS'
    });
    db.close();
  }
  try {
    execFileSync('/usr/bin/systemctl', ['restart', 'lci-sfm-agent.service'], { stdio: 'inherit' });
  } catch {
    // ignore in non-systemd test environments
  }
  console.log(`Recovered Management Agent to LOCAL_ONLY mode: https://127.0.0.1:${next.mgmt_port}/`);
  process.exit(0);
}

if (subcmd === 'bootstrap-init') {
  const username = process.argv[3] || 'mgmt_admin';
  const db = new MgmtDatabase(dbPath);
  const generatedPassword = crypto.randomBytes(18).toString('base64url');
  const res = db.ensureBootstrapAdmin({
    username,
    passwordHash: hashPassword(generatedPassword),
    mustChangePassword: true
  });
  db.close();
  // Ensure mgmt.db files belong to lci-mgmt if user exists
  try {
    const passwdLines = fs.readFileSync('/etc/passwd', 'utf8').split(/\r?\n/);
    const row = passwdLines.find((l) => l.startsWith('lci-mgmt:'));
    if (row) {
      const parts = row.split(':');
      const uid = Number(parts[2]);
      const gid = Number(parts[3]);
      for (const suffix of ['', '-wal', '-shm']) {
        if (fs.existsSync(`${dbPath}${suffix}`)) {
          fs.chownSync(`${dbPath}${suffix}`, uid, gid);
          fs.chmodSync(`${dbPath}${suffix}`, 0o600);
        }
      }
    }
  } catch {
    // ignore
  }
  if (res.created) {
    const credFile = path.join(etcDir, 'INITIAL-MGMT-CREDENTIALS.txt');
    const content = [
      'LCI-SFM Independent Host Management Console — Initial Credentials',
      `Local URL : https://127.0.0.1:${readAgentConfig(etcDir, projectDir).mgmt_port || 9443}/`,
      `Username  : ${username}`,
      `Password  : ${generatedPassword}`,
      '',
      'Keep this file private (0600 root:root). Password rotation is enforced on first sign-in.'
    ].join('\n') + '\n';
    fs.writeFileSync(credFile, content, { mode: 0o600 });
    console.log(`Created initial Management administrator "${username}" (saved to ${credFile}).`);
  } else {
    console.log('Management administrator already exists; preserved existing credentials.');
  }
  process.exit(0);
}

if (subcmd === 'reset-password') {
  const username = process.argv[3] || 'mgmt_admin';
  const db = new MgmtDatabase(dbPath);
  const newPass = crypto.randomBytes(18).toString('base64url');
  const existing = db.getAdminByUsername(username) || db.getAdminById(1);
  if (!existing) {
    console.error(`No Management administrator found matching "${username}".`);
    db.close();
    process.exit(1);
  }
  db.updateAdminCredentials(existing.id, {
    newUsername: existing.username,
    newPasswordHash: hashPassword(newPass),
    mustChangePassword: true
  });
  db.revokeAllAdminSessions(existing.id);
  db.appendAudit({
    actor: 'root-cli',
    ipAddress: '127.0.0.1',
    action: 'CLI_PASSWORD_RESET',
    target: existing.username,
    outcome: 'SUCCESS'
  });
  db.close();
  const credFile = path.join(etcDir, 'INITIAL-MGMT-CREDENTIALS.txt');
  fs.writeFileSync(
    credFile,
    `LCI-SFM Management Console Reset Credentials\nUsername: ${existing.username}\nTemporary Password: ${newPass}\n`,
    { mode: 0o600 }
  );
  console.log(`Reset password for "${existing.username}" and wrote temporary secret to ${credFile} (mode 0600).`);
  process.exit(0);
}

if (subcmd === 'verify-audit') {
  const db = new MgmtDatabase(dbPath);
  const check = db.verifyAuditChain();
  db.close();
  console.log(JSON.stringify(check, null, 2));
  process.exit(check.ok ? 0 : 1);
}

console.error('Usage: lci-sfm-agent-ctl [status | emergency-local | bootstrap-init | reset-password | verify-audit]');
process.exit(1);
