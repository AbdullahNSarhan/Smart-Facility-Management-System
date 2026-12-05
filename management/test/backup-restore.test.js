import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import {
  createManagedBackup,
  restoreManagedBackup,
  verifyManagedBackup
} from '../src/privd/opsBackup.js';

test('Full, SQLite & Config Backup Integrity, Corruption Detection, and End-to-End Restore Verification', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lci-mgmt-bkp-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const projectDir = path.join(root, 'project');
  const etcDir = path.join(root, 'etc');
  const varDir = path.join(root, 'var');
  fs.mkdirSync(path.join(projectDir, 'mosquitto'), { recursive: true });
  fs.mkdirSync(etcDir, { recursive: true });

  // Seed sample LCI-SFM database with required core tables
  const liveDbPath = path.join(root, 'live_lci_sfm.db');
  const seedDb = new DatabaseSync(liveDbPath);
  seedDb.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE schema_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL);
    CREATE TABLE system_users (id INTEGER PRIMARY KEY, username TEXT NOT NULL, role TEXT NOT NULL);
    INSERT INTO schema_migrations VALUES ('001_initial_schema.sql', '2026-12-04T00:00:00Z');
    INSERT INTO system_users VALUES (1, 'sfm_admin', 'Admin');
  `);
  seedDb.close();

  fs.writeFileSync(path.join(projectDir, '.env'), 'FRONTEND_PORT=80\nMQTT_PORT=1883\n', { mode: 0o600 });
  fs.writeFileSync(path.join(projectDir, 'mosquitto', 'mosquitto.conf'), 'listener 1883\n', { mode: 0o640 });
  fs.writeFileSync(path.join(projectDir, 'mosquitto', 'acl'), 'user lci_backend\n', { mode: 0o640 });
  fs.writeFileSync(path.join(projectDir, 'mosquitto', 'passwd'), 'lci_backend:$7$hash\n', { mode: 0o640 });
  fs.writeFileSync(path.join(etcDir, 'agent.json'), JSON.stringify({ access_mode: 'LOCAL_ONLY', mgmt_port: 9443 }), { mode: 0o600 });

  // 1. Create & verify SQLITE backup
  const sqlBkp = await createManagedBackup({
    kind: 'SQLITE',
    notes: 'Unit test SQLite snapshot',
    varDir,
    etcDir,
    projectDir,
    directSourceDbPath: liveDbPath
  });
  assert.equal(sqlBkp.verified, true);
  const vSql = await verifyManagedBackup({
    backupId: sqlBkp.backup_id,
    filePath: sqlBkp.file_path,
    expectedSha256: sqlBkp.sha256,
    varDir,
    projectDir
  });
  assert.equal(vSql.ok, true);

  // 2. Create & verify CONFIG backup
  const cfgBkp = await createManagedBackup({
    kind: 'CONFIG',
    varDir,
    etcDir,
    projectDir
  });
  const vCfg = await verifyManagedBackup({
    backupId: cfgBkp.backup_id,
    filePath: cfgBkp.file_path,
    expectedSha256: cfgBkp.sha256,
    varDir,
    projectDir
  });
  assert.equal(vCfg.ok, true);

  // 3. Create & verify FULL backup
  const fullBkp = await createManagedBackup({
    kind: 'FULL',
    varDir,
    etcDir,
    projectDir,
    directSourceDbPath: liveDbPath
  });
  const vFull = await verifyManagedBackup({
    backupId: fullBkp.backup_id,
    filePath: fullBkp.file_path,
    expectedSha256: fullBkp.sha256,
    varDir,
    projectDir
  });
  assert.equal(vFull.ok, true);

  // 4. Corruption / Tamper detection must reject modified backup before restore
  const corruptedId = 'corrupted_test.db';
  const corruptedPath = path.join(varDir, 'backups', corruptedId);
  fs.writeFileSync(corruptedPath, 'NOT_A_VALID_SQLITE_DATABASE_HEADER', { mode: 0o600 });
  await assert.rejects(
    () => verifyManagedBackup({ backupId: corruptedId, filePath: corruptedPath, varDir, projectDir }),
    /integrity_check|not a database|file is not a database/i
  );

  // 5. Mutate live database & .env, then restore from verified FULL backup and confirm exact recovery
  const mutateDb = new DatabaseSync(liveDbPath);
  mutateDb.exec("DELETE FROM system_users; INSERT INTO system_users VALUES (99, 'mutated_user', 'Viewer');");
  mutateDb.close();
  fs.writeFileSync(path.join(projectDir, '.env'), 'FRONTEND_PORT=9999\n', { mode: 0o600 });

  const restoreRes = await restoreManagedBackup({
    backupId: fullBkp.backup_id,
    filePath: fullBkp.file_path,
    varDir,
    etcDir,
    projectDir,
    directTargetDbPath: liveDbPath,
    skipContainers: true
  });
  assert.equal(restoreRes.ok, true);
  assert.ok(restoreRes.pre_restore_backup_id, 'Expected automatic pre-restore snapshot ID');

  const checkRestored = new DatabaseSync(liveDbPath, { open: true, readOnly: true });
  const users = checkRestored.prepare('SELECT username, role FROM system_users').all();
  checkRestored.close();
  assert.equal(users.length, 1);
  assert.equal(users[0].username, 'sfm_admin');
  assert.match(fs.readFileSync(path.join(projectDir, '.env'), 'utf8'), /FRONTEND_PORT=80/);
});
