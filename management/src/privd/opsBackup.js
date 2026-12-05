// Backup, Integrity Verification & Guided Restore Controller for lci-sfm-privd
// Supports FULL, SQLITE, and CONFIG backups across live (`lci_backend` running) and cold Docker volumes.

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { validateBackupKind, validateSafeIdentifier } from '../security/validators.js';
import { resolveComposeFileArgs } from './opsDocker.js';
import { execSafe } from './execSafe.js';

export function computeFileSha256(filePath) {
  const hash = crypto.createHash('sha256');
  const buf = fs.readFileSync(filePath);
  hash.update(buf);
  return hash.digest('hex');
}

export function verifySqliteBackupFile(dbFilePath, { requireAppTables = true } = {}) {
  if (!fs.existsSync(dbFilePath)) {
    throw new Error(`SQLite backup file missing: ${dbFilePath}`);
  }
  const st = fs.statSync(dbFilePath);
  if (!st.isFile() || st.size === 0) {
    throw new Error('SQLite backup file is empty.');
  }
  const db = new DatabaseSync(dbFilePath, { open: true, readOnly: true });
  try {
    const row = db.prepare('PRAGMA integrity_check;').get();
    if (row?.integrity_check !== 'ok') {
      throw new Error(`PRAGMA integrity_check failed: ${JSON.stringify(row)}`);
    }
    if (requireAppTables) {
      const tables = db
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('schema_migrations','system_users')")
        .all();
      if (!Array.isArray(tables) || tables.length < 2) {
        throw new Error('SQLite file is missing required LCI-SFM core tables (schema_migrations, system_users).');
      }
    }
    return { ok: true, size_bytes: st.size };
  } finally {
    db.close();
  }
}

async function resolveSqliteVolumeMountpoint(actor) {
  for (const volName of ['lci-sfm_sqlite_data', 'sqlite_data']) {
    try {
      const { stdout } = await execSafe(
        '/usr/bin/docker',
        ['volume', 'inspect', '--format', '{{.Mountpoint}}', volName],
        { timeoutMs: 6000, actor }
      );
      const mp = stdout.trim();
      if (mp && fs.existsSync(mp)) return mp;
    } catch {
      // try next
    }
  }
  return null;
}

async function exportLiveOrColdSqlite({ projectDir, destDbPath, directSourceDbPath = null, actor = 'system' }) {
  if (directSourceDbPath) {
    const srcDb = new DatabaseSync(directSourceDbPath);
    try {
      const escaped = destDbPath.replace(/'/g, "''");
      srcDb.exec(`VACUUM INTO '${escaped}';`);
    } finally {
      srcDb.close();
    }
    fs.chmodSync(destDbPath, 0o600);
    verifySqliteBackupFile(destDbPath);
    return destDbPath;
  }

  // Prefer live backend hot backup via VACUUM INTO when lci_backend is running
  let backendRunning = false;
  try {
    const { stdout } = await execSafe(
      '/usr/bin/docker',
      ['inspect', '--format', '{{.State.Running}}', 'lci_backend'],
      { cwd: projectDir, timeoutMs: 5000, actor }
    );
    backendRunning = stdout.trim() === 'true';
  } catch {
    backendRunning = false;
  }

  const tmpName = `mgmt_hot_${Date.now()}_${crypto.randomBytes(3).toString('hex')}.db`;
  if (backendRunning) {
    await execSafe(
      '/usr/bin/docker',
      ['exec', 'lci_backend', 'node', '/app/backend/src/db/backup.js', 'backup', `/app/data/${tmpName}`],
      { cwd: projectDir, timeoutMs: 30000, actor }
    );
    try {
      await execSafe('/usr/bin/docker', ['cp', `lci_backend:/app/data/${tmpName}`, destDbPath], {
        cwd: projectDir,
        timeoutMs: 20000,
        actor
      });
    } finally {
      await execSafe('/usr/bin/docker', ['exec', 'lci_backend', 'rm', '-f', `/app/data/${tmpName}`], {
        cwd: projectDir,
        timeoutMs: 10000,
        actor
      }).catch(() => {});
    }
    fs.chmodSync(destDbPath, 0o600);
    verifySqliteBackupFile(destDbPath);
    return destDbPath;
  }

  // Cold volume fallback when lci_backend is stopped
  const mountpoint = await resolveSqliteVolumeMountpoint(actor);
  const volumeDb = mountpoint ? path.join(mountpoint, 'lci_sfm.db') : path.join(projectDir, 'data', 'lci_sfm.db');
  if (!fs.existsSync(volumeDb)) {
    throw new Error('Could not locate LCI-SFM SQLite database in lci_backend or lci-sfm_sqlite_data volume.');
  }
  const srcDb = new DatabaseSync(volumeDb);
  try {
    const escaped = destDbPath.replace(/'/g, "''");
    srcDb.exec(`VACUUM INTO '${escaped}';`);
  } finally {
    srcDb.close();
  }
  fs.chmodSync(destDbPath, 0o600);
  verifySqliteBackupFile(destDbPath);
  return destDbPath;
}

export function discoverExistingBackups({
  varDir = process.env.LCI_AGENT_VAR_DIR || '/var/lib/lci-sfm-agent',
  projectDir = process.env.LCI_PROJECT_DIR || '/opt/lci-sfm'
} = {}) {
  const dirs = [path.join(varDir, 'backups'), path.join(projectDir, 'backups')];
  const discovered = [];
  for (const dir of dirs) {
    if (!fs.existsSync(dir)) continue;
    for (const entry of fs.readdirSync(dir)) {
      const fullPath = path.join(dir, entry);
      let st;
      try {
        st = fs.statSync(fullPath);
      } catch {
        continue;
      }
      if (!st.isFile()) continue;
      let kind = null;
      if (entry.endsWith('.full.tar.gz')) kind = 'FULL';
      else if (entry.endsWith('.conf.tar.gz') || entry.startsWith('dist_pre_')) kind = 'CONFIG';
      else if (entry.endsWith('.db') || entry.endsWith('.sqlite')) kind = 'SQLITE';
      if (!kind) continue;

      discovered.push({
        backup_id: entry,
        kind,
        file_path: fullPath,
        size_bytes: st.size,
        created_at: st.mtime.toISOString()
      });
    }
  }
  return discovered.sort((a, b) => b.created_at.localeCompare(a.created_at));
}

function resolveContainedBackupPath(filePath, allowedDirs) {
  const realFile = fs.realpathSync(filePath);
  const ok = allowedDirs.some((d) => {
    if (!fs.existsSync(d)) return false;
    const realDir = fs.realpathSync(d);
    return realFile.startsWith(`${realDir}${path.sep}`);
  });
  if (!ok) {
    throw new Error('Backup path is outside approved backup directories.');
  }
  return realFile;
}

export async function createManagedBackup({
  kind = 'FULL',
  notes = '',
  varDir = process.env.LCI_AGENT_VAR_DIR || '/var/lib/lci-sfm-agent',
  etcDir = process.env.LCI_AGENT_ETC_DIR || '/etc/lci-sfm-agent',
  projectDir = process.env.LCI_PROJECT_DIR || '/opt/lci-sfm',
  directSourceDbPath = null,
  actor = 'system'
} = {}) {
  const safeKind = validateBackupKind(kind);
  const backupDir = path.join(varDir, 'backups');
  fs.mkdirSync(backupDir, { recursive: true, mode: 0o700 });
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  const suffix = crypto.randomBytes(2).toString('hex');

  if (safeKind === 'SQLITE') {
    const backupId = `lci_sfm_sqlite_${stamp}_${suffix}.db`;
    const outPath = path.join(backupDir, backupId);
    await exportLiveOrColdSqlite({ projectDir, destDbPath: outPath, directSourceDbPath, actor });
    const sha256 = computeFileSha256(outPath);
    const st = fs.statSync(outPath);
    return {
      backup_id: backupId,
      kind: 'SQLITE',
      file_path: outPath,
      size_bytes: st.size,
      sha256,
      verified: true,
      verified_at: new Date().toISOString(),
      created_by: actor,
      created_at: new Date().toISOString(),
      notes: String(notes || '').slice(0, 240),
      metadata: { integrity_check: 'ok' }
    };
  }

  const stageRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lci-mgmt-bkp-'));
  try {
    const payloadDir = path.join(stageRoot, 'bundle');
    fs.mkdirSync(payloadDir, { recursive: true, mode: 0o700 });

    const includedItems = [];
    // Copy config items
    const envPath = path.join(projectDir, '.env');
    if (fs.existsSync(envPath)) {
      fs.copyFileSync(envPath, path.join(payloadDir, 'app.env'));
      includedItems.push('app.env');
    }
    const agentJson = path.join(etcDir, 'agent.json');
    if (fs.existsSync(agentJson)) {
      fs.copyFileSync(agentJson, path.join(payloadDir, 'agent.json'));
      includedItems.push('agent.json');
    }
    const accessOverride = path.join(etcDir, 'compose.access.override.yml');
    if (fs.existsSync(accessOverride)) {
      fs.copyFileSync(accessOverride, path.join(payloadDir, 'compose.access.override.yml'));
      includedItems.push('compose.access.override.yml');
    }
    const mosqSrc = path.join(projectDir, 'mosquitto');
    if (fs.existsSync(mosqSrc)) {
      const mosqDst = path.join(payloadDir, 'mosquitto');
      fs.mkdirSync(mosqDst, { recursive: true, mode: 0o700 });
      for (const f of ['mosquitto.conf', 'acl', 'passwd']) {
        const fp = path.join(mosqSrc, f);
        if (fs.existsSync(fp)) {
          fs.copyFileSync(fp, path.join(mosqDst, f));
          includedItems.push(`mosquitto/${f}`);
        }
      }
    }

    if (safeKind === 'FULL') {
      const dbSnapPath = path.join(payloadDir, 'lci_sfm.db');
      await exportLiveOrColdSqlite({ projectDir, destDbPath: dbSnapPath, directSourceDbPath, actor });
      includedItems.push('lci_sfm.db');
    }

    const manifest = {
      product: 'LCI-SFM',
      kind: safeKind,
      created_at: new Date().toISOString(),
      created_by: actor,
      items: includedItems,
      checksums: {}
    };
    for (const rel of includedItems) {
      manifest.checksums[rel] = computeFileSha256(path.join(payloadDir, rel));
    }
    fs.writeFileSync(path.join(payloadDir, 'manifest.json'), JSON.stringify(manifest, null, 2), { mode: 0o600 });

    const ext = safeKind === 'FULL' ? 'full.tar.gz' : 'conf.tar.gz';
    const backupId = `lci_sfm_${safeKind.toLowerCase()}_${stamp}_${suffix}.${ext}`;
    const outPath = path.join(backupDir, backupId);

    await execSafe('/usr/bin/tar', ['-C', stageRoot, '-czf', outPath, 'bundle'], {
      cwd: stageRoot,
      timeoutMs: 60000,
      actor
    });
    fs.chmodSync(outPath, 0o600);
    const sha256 = computeFileSha256(outPath);
    const st = fs.statSync(outPath);

    return {
      backup_id: backupId,
      kind: safeKind,
      file_path: outPath,
      size_bytes: st.size,
      sha256,
      verified: true,
      verified_at: new Date().toISOString(),
      created_by: actor,
      created_at: new Date().toISOString(),
      notes: String(notes || '').slice(0, 240),
      metadata: { items: includedItems }
    };
  } finally {
    fs.rmSync(stageRoot, { recursive: true, force: true });
  }
}

export async function verifyManagedBackup({
  backupId,
  filePath,
  expectedSha256 = null,
  varDir = process.env.LCI_AGENT_VAR_DIR || '/var/lib/lci-sfm-agent',
  projectDir = process.env.LCI_PROJECT_DIR || '/opt/lci-sfm',
  actor = 'system'
}) {
  validateSafeIdentifier(backupId, 'backup_id');
  const allowedDirs = [path.join(varDir, 'backups'), path.join(projectDir, 'backups')];
  const realPath = resolveContainedBackupPath(filePath, allowedDirs);
  const sha256 = computeFileSha256(realPath);
  if (expectedSha256 && expectedSha256 !== sha256) {
    throw new Error(`SHA-256 digest mismatch (expected ${expectedSha256}, got ${sha256}).`);
  }

  if (realPath.endsWith('.db') || realPath.endsWith('.sqlite')) {
    const check = verifySqliteBackupFile(realPath);
    return { ok: true, sha256, size_bytes: check.size_bytes, detail: 'SQLite PRAGMA integrity_check = ok' };
  }

  const stageRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lci-mgmt-verify-'));
  try {
    await execSafe('/usr/bin/tar', ['-C', stageRoot, '-xzf', realPath], {
      cwd: stageRoot,
      timeoutMs: 30000,
      actor
    });
    const manifestPath = path.join(stageRoot, 'bundle', 'manifest.json');
    if (!fs.existsSync(manifestPath)) {
      // Legacy dist tar.gz archive check
      const st = fs.statSync(realPath);
      return { ok: true, sha256, size_bytes: st.size, detail: 'Gzip tar archive verified' };
    }
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    for (const [rel, expectedHash] of Object.entries(manifest.checksums || {})) {
      const itemPath = path.join(stageRoot, 'bundle', rel);
      const actualHash = computeFileSha256(itemPath);
      if (actualHash !== expectedHash) {
        throw new Error(`Embedded checksum mismatch for ${rel} inside archive.`);
      }
      if (rel === 'lci_sfm.db') {
        verifySqliteBackupFile(itemPath);
      }
    }
    const st = fs.statSync(realPath);
    return {
      ok: true,
      sha256,
      size_bytes: st.size,
      detail: `Archive manifest (${Object.keys(manifest.checksums || {}).length} items) & SQLite integrity verified`
    };
  } finally {
    fs.rmSync(stageRoot, { recursive: true, force: true });
  }
}

export async function restoreManagedBackup({
  backupId,
  filePath,
  varDir = process.env.LCI_AGENT_VAR_DIR || '/var/lib/lci-sfm-agent',
  etcDir = process.env.LCI_AGENT_ETC_DIR || '/etc/lci-sfm-agent',
  projectDir = process.env.LCI_PROJECT_DIR || '/opt/lci-sfm',
  directTargetDbPath = null,
  skipContainers = false,
  actor = 'system'
}) {
  validateSafeIdentifier(backupId, 'backup_id');
  const allowedDirs = [path.join(varDir, 'backups'), path.join(projectDir, 'backups')];
  const realPath = resolveContainedBackupPath(filePath, allowedDirs);

  // 1. Verify backup integrity BEFORE modifying anything
  await verifyManagedBackup({ backupId, filePath: realPath, varDir, projectDir, actor });

  // 2. Create automatic pre-restore safety snapshot when target exists
  let preRestoreBackup = null;
  try {
    preRestoreBackup = await createManagedBackup({
      kind: realPath.endsWith('.conf.tar.gz') ? 'CONFIG' : 'SQLITE',
      notes: `Auto pre-restore snapshot before restoring ${backupId}`,
      varDir,
      etcDir,
      projectDir,
      directSourceDbPath: directTargetDbPath,
      actor
    });
  } catch {
    // non-fatal if target DB was missing/corrupted prior to recovery
  }

  let repoUid = 0;
  let repoGid = 0;
  try {
    const st = fs.statSync(projectDir);
    repoUid = st.uid;
    repoGid = st.gid;
  } catch {
    // ignore
  }

  const composeArgs = skipContainers ? [] : resolveComposeFileArgs({ projectDir, etcDir });

  const restoreSqliteFile = async (verifiedSourceDb) => {
    if (directTargetDbPath) {
      for (const suffix of ['-wal', '-shm']) {
        if (fs.existsSync(`${directTargetDbPath}${suffix}`)) {
          fs.unlinkSync(`${directTargetDbPath}${suffix}`);
        }
      }
      fs.copyFileSync(verifiedSourceDb, directTargetDbPath);
      fs.chmodSync(directTargetDbPath, 0o600);
      verifySqliteBackupFile(directTargetDbPath);
      return;
    }

    if (!skipContainers) {
      await execSafe('/usr/bin/docker', ['compose', ...composeArgs, 'stop', 'backend'], {
        cwd: projectDir,
        timeoutMs: 30000,
        useDeployLock: true,
        actor
      });
    }

    const mountpoint = await resolveSqliteVolumeMountpoint(actor);
    const targetDb = mountpoint ? path.join(mountpoint, 'lci_sfm.db') : path.join(projectDir, 'data', 'lci_sfm.db');
    fs.mkdirSync(path.dirname(targetDb), { recursive: true });
    for (const suffix of ['-wal', '-shm']) {
      if (fs.existsSync(`${targetDb}${suffix}`)) {
        fs.unlinkSync(`${targetDb}${suffix}`);
      }
    }
    fs.copyFileSync(verifiedSourceDb, targetDb);
    fs.chmodSync(targetDb, 0o600);
    // Container `node` user in node:24-alpine runs as UID/GID 1000:1000
    if (mountpoint && process.getuid && process.getuid() === 0) {
      fs.chownSync(targetDb, 1000, 1000);
    }
    verifySqliteBackupFile(targetDb);

    if (!skipContainers) {
      await execSafe('/usr/bin/docker', ['compose', ...composeArgs, 'up', '-d', 'backend'], {
        cwd: projectDir,
        timeoutMs: 60000,
        useDeployLock: true,
        actor
      });
    }
  };

  if (realPath.endsWith('.db') || realPath.endsWith('.sqlite')) {
    await restoreSqliteFile(realPath);
    return {
      ok: true,
      restored_kind: 'SQLITE',
      pre_restore_backup_id: preRestoreBackup?.backup_id || null
    };
  }

  const stageRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lci-mgmt-restore-'));
  try {
    await execSafe('/usr/bin/tar', ['-C', stageRoot, '-xzf', realPath], {
      cwd: stageRoot,
      timeoutMs: 30000,
      actor
    });
    const bundleDir = path.join(stageRoot, 'bundle');
    if (!fs.existsSync(bundleDir)) {
      throw new Error('Archive does not contain a restorable LCI-SFM Management bundle.');
    }

    const restoredItems = [];
    if (fs.existsSync(path.join(bundleDir, 'app.env'))) {
      const dstEnv = path.join(projectDir, '.env');
      fs.copyFileSync(path.join(bundleDir, 'app.env'), dstEnv);
      fs.chmodSync(dstEnv, 0o600);
      if (process.getuid && process.getuid() === 0) fs.chownSync(dstEnv, repoUid, repoGid);
      restoredItems.push('.env');
    }
    if (fs.existsSync(path.join(bundleDir, 'mosquitto'))) {
      const mosqDst = path.join(projectDir, 'mosquitto');
      fs.mkdirSync(mosqDst, { recursive: true });
      for (const f of ['mosquitto.conf', 'acl', 'passwd']) {
        const srcF = path.join(bundleDir, 'mosquitto', f);
        if (fs.existsSync(srcF)) {
          const dstF = path.join(mosqDst, f);
          fs.copyFileSync(srcF, dstF);
          if (process.getuid && process.getuid() === 0) {
            fs.chownSync(dstF, repoUid, 1883);
            fs.chmodSync(dstF, 0o640);
          }
          restoredItems.push(`mosquitto/${f}`);
        }
      }
    }
    if (fs.existsSync(path.join(bundleDir, 'lci_sfm.db'))) {
      await restoreSqliteFile(path.join(bundleDir, 'lci_sfm.db'));
      restoredItems.push('lci_sfm.db');
    } else if (!skipContainers && restoredItems.length > 0) {
      await execSafe('/usr/bin/docker', ['compose', ...composeArgs, 'up', '-d'], {
        cwd: projectDir,
        timeoutMs: 60000,
        useDeployLock: true,
        actor
      });
    }

    return {
      ok: true,
      restored_items: restoredItems,
      pre_restore_backup_id: preRestoreBackup?.backup_id || null
    };
  } finally {
    fs.rmSync(stageRoot, { recursive: true, force: true });
  }
}
