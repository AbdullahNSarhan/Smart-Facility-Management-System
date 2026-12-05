// Playwright End-to-End Smoke Suite for the 8-Section LCI-SFM Host Management Console
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { chromium } from 'playwright';
import { createManagementAgentContext } from '../src/server.js';
import { createPrivDispatcher } from '../src/privd/dispatcher.js';
import { ensureMgmtTlsCerts } from '../src/privd/opsTls.js';

function getFreePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen({ host: '127.0.0.1', port: 0, exclusive: true }, () => {
      const p = s.address().port;
      s.close(() => resolve(p));
    });
  });
}

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lci-mgmt-ui-smoke-'));
let browser;
let ctxServer;

try {
  const projectDir = path.join(root, 'project');
  const etcDir = path.join(root, 'etc');
  const varDir = path.join(root, 'var');
  const logDir = path.join(root, 'log');
  fs.mkdirSync(path.join(projectDir, 'mosquitto'), { recursive: true });

  const sampleDbPath = path.join(root, 'sample_app.db');
  const sdb = new DatabaseSync(sampleDbPath);
  sdb.exec(`
    CREATE TABLE schema_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL);
    CREATE TABLE system_users (id INTEGER PRIMARY KEY, username TEXT NOT NULL, role TEXT NOT NULL);
    INSERT INTO schema_migrations VALUES ('001_initial_schema.sql', '2026-12-04T00:00:00Z');
    INSERT INTO system_users VALUES (1, 'sfm_admin', 'Admin');
  `);
  sdb.close();

  fs.writeFileSync(
    path.join(projectDir, '.env'),
    'NODE_ENV=production\nFRONTEND_BIND_IP=127.0.0.1\nFRONTEND_PORT=80\nMQTT_BIND_IP=127.0.0.1\nMQTT_PORT=1883\nALLOWED_ORIGINS=http://127.0.0.1\nLCI_BOOTSTRAP_ADMIN_USERNAME=sfm_admin\nLCI_BOOTSTRAP_ADMIN_PASSWORD=StrongBootstrapSecret_2026_Value!\nMQTT_PASSWORD=StrongMqttSecret_2026_Value_Abcd!\n',
    { mode: 0o600 }
  );

  await ensureMgmtTlsCerts({ etcDir });
  const port = await getFreePort();
  const realPriv = createPrivDispatcher({
    projectDir,
    etcDir,
    varDir,
    logDir,
    directSourceDbPath: sampleDbPath,
    directTargetDbPath: sampleDbPath,
    skipContainers: true
  });

  const uiPriv = async (callObj) => {
    if (callObj.action === 'docker.status') {
      return {
        docker_installed: true,
        daemon_running: true,
        server_version: '27.5.1',
        containers_running: 3,
        services: [
          { service: 'frontend_dashboard', container_name: 'lci_frontend', id: 'b632080e0f3a', image: 'nginx:1.27-alpine', state: 'running', running: true, health: 'running', ports: ['127.0.0.1:80->80/tcp'] },
          { service: 'backend', container_name: 'lci_backend', id: 'f658feeb8577', image: 'lci-sfm-backend:2.0.0-rc.1', state: 'running', running: true, health: 'healthy', ports: [] },
          { service: 'mqtt-service', container_name: 'lci_mqtt_broker', id: 'b18e9598e859', image: 'eclipse-mosquitto:2.0', state: 'running', running: true, health: 'running', ports: ['127.0.0.1:1883->1883/tcp'] }
        ]
      };
    }
    if (callObj.action === 'docker.backendHealth') {
      return { ok: true, ready: { httpStatus: 200, body: { sqlite: { ok: true } } } };
    }
    if (callObj.action === 'docker.lifecycle') {
      return { ok: true, services: [] };
    }
    if (callObj.action === 'docker.logs') {
      return { lines: ['2026-12-04T20:00:00Z [info] Container healthy'] };
    }
    if (callObj.action === 'firewall.apply' || callObj.action === 'firewall.status') {
      return { ufw_installed: true, ufw_active: false, managed_ufw_rules: [], docker_user_chain_active: false };
    }
    return realPriv(callObj);
  };

  ctxServer = createManagementAgentContext({
    projectDir,
    etcDir,
    varDir,
    initialConfig: { mgmt_port: port, access_mode: 'LOCAL_ONLY' },
    bootstrapAdminUsername: 'mgmt_admin',
    bootstrapAdminPassword: 'BootstrapInitPassword#2026',
    mustChangePassword: true,
    directPrivDispatcher: uiPriv,
    systemInspector: async () => ({
      docker_installed: true,
      docker_daemon_running: true,
      docker_services: [
        { service: 'frontend_dashboard', container_name: 'lci_frontend', running: true },
        { service: 'backend', container_name: 'lci_backend', running: true },
        { service: 'mqtt-service', container_name: 'lci_mqtt_broker', running: true }
      ],
      interfaces: [{ name: 'ens33', active: true, operstate: 'up', addresses: [{ cidr: '192.168.204.139/24', assignment: 'DHCP' }] }],
      listening_ports: [],
      free_disk_gb: 19.0,
      free_mem_mb: 2300,
      total_mem_mb: 5300,
      backups_count: 1,
      mgmt_db_ok: true
    })
  });

  await ctxServer.start();
  const baseUrl = `https://127.0.0.1:${port}`;
  const allowedOrigin = new URL(baseUrl).origin;

  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    ignoreHTTPSErrors: true,
    viewport: { width: 1440, height: 900 }
  });
  const page = await context.newPage();

  const consoleErrors = [];
  const pageErrors = [];
  const externalRequests = [];

  page.on('console', (m) => {
    if (m.type() === 'error') {
      if (m.text().includes('401 (Unauthorized)')) return;
      consoleErrors.push(m.text());
    }
  });
  page.on('pageerror', (e) => pageErrors.push(String(e?.message || e)));

  await context.route('**/*', async (route) => {
    const url = route.request().url();
    if (url.startsWith('data:') || url.startsWith('blob:')) {
      await route.continue();
      return;
    }
    const origin = new URL(url).origin;
    if (origin !== allowedOrigin) {
      externalRequests.push(url);
      await route.abort('blockedbyclient');
      return;
    }
    await route.continue();
  });

  // 1. Sign in -> First-Login Password Rotation Gate -> Overview
  await page.goto(baseUrl, { waitUntil: 'networkidle' });
  await page.fill('#mgmt-login-user', 'mgmt_admin');
  await page.fill('#mgmt-login-pass', 'BootstrapInitPassword#2026');
  await page.click('#mgmt-login-btn');

  await page.locator('#mgmt-rot-current').waitFor({ state: 'visible' });
  await page.fill('#mgmt-rot-current', 'BootstrapInitPassword#2026');
  await page.fill('#mgmt-rot-new', 'PermanentMgmtSecret#2026!');
  await page.click('#mgmt-rot-submit');

  await page.locator('#mgmt-overview-page').waitFor({ state: 'visible' });
  assert.match(await page.textContent('#mgmt-overview-page'), /Host & Platform Overview/);

  // 2. Network & Access: Validate + Transactional Apply + Confirm Banner
  await page.getByRole('link', { name: 'Network & Access' }).click();
  await page.locator('#mgmt-network-page').waitFor({ state: 'visible' });
  await page.click('#net-validate-btn');
  await page.getByText(/Validation passed/).waitFor({ state: 'visible' });
  await page.click('#net-apply-btn');
  await page.locator('#confirm-network-tx-btn').waitFor({ state: 'visible' });
  await page.click('#confirm-network-tx-btn');
  await page.locator('#pending-network-tx-banner').waitFor({ state: 'detached' });

  // 3. Backup & Recovery: Create SQLite Backup via SSE Task Progress Modal
  await page.getByRole('link', { name: 'Backup & Recovery' }).click();
  await page.locator('#mgmt-backups-page').waitFor({ state: 'visible' });
  await page.click('#btn-backup-sqlite');
  await page.locator('#mgmt-modal-backdrop >> text=SUCCEEDED').waitFor({ state: 'visible', timeout: 10000 });
  await page.locator('#mgmt-modal-backdrop').getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByText(/lci_sfm_sqlite_/).first().waitFor({ state: 'visible' });

  // 4. Credentials & Security: Verify SHA-256 Chain Verified badge
  await page.getByRole('link', { name: 'Credentials & Security' }).click();
  await page.getByText(/SHA-256 CHAIN VERIFIED/).waitFor({ state: 'visible' });

  // 4b. Maintenance & Health: Trigger Live Audit Chain Verification
  await page.getByRole('link', { name: 'Maintenance & Health' }).click();
  await page.locator('#mgmt-maintenance-page').waitFor({ state: 'visible' });
  await page.click('#btn-maint-verify-audit');
  await page.getByText(/Audit chain verified/).waitFor({ state: 'visible' });

  // 4c. 14-Stage Installation Wizard: Advance, Browser Refresh Persistence, Validate Plan, Approve & Execute
  await page.getByRole('link', { name: 'Installation Wizard' }).click();
  await page.locator('#mgmt-wizard-page').waitFor({ state: 'visible' });
  await page.click('#wiz-next-btn');
  await page.getByText(/STAGE 2 \/ 14/).waitFor({ state: 'visible' });
  await page.reload({ waitUntil: 'networkidle' });
  await page.getByText(/STAGE 2 \/ 14/).waitFor({ state: 'visible' });
  await page.locator('#wizard-stepper button', { hasText: /^11$/ }).click();
  await page.click('#wiz-validate-btn');
  await page.getByText(/Validation complete/).waitFor({ state: 'visible' });
  await page.click('#wiz-next-btn');
  await page.click('#wiz-submit-job-btn');
  await page.locator('#wiz-approve-job-btn').waitFor({ state: 'visible' });
  await page.click('#wiz-approve-job-btn');
  await page.getByText(/JOB COMPLETED|COMPLETED/).first().waitFor({ state: 'visible', timeout: 10000 });

  // 4d. Deployment Center: Run Health Verification Job
  await page.getByRole('link', { name: 'Deployment Center' }).click();
  await page.locator('#mgmt-deployments-page').waitFor({ state: 'visible' });
  await page.click('#btn-run-verify-job');
  await page.getByText(/Verification job started/).waitFor({ state: 'visible' });

  // 4e. M3 Server Configuration: Hostname, Netplan preview, MQTT test, TLS inventory, Access, Approvals & refresh persistence
  await page.getByRole('link', { name: 'Server Configuration' }).click();
  await page.locator('#mgmt-server-config-page').waitFor({ state: 'visible' });
  await page.click('#srv-hostname-validate-btn');
  await page.locator('#srv-hostname-preview').getByText(/VALID/).waitFor({ state: 'visible' });
  await page.click('#srv-tab-network');
  await page.click('#srv-net-validate-btn');
  await page.locator('#srv-net-preview').getByText(/network:/).waitFor({ state: 'visible' });
  await page.click('#srv-tab-mqtt');
  await page.click('#srv-mqtt-test-btn');
  await page.locator('#srv-mqtt-probe-box').getByText(/CONNECTED|FAILED/).waitFor({ state: 'visible' });
  await page.click('#srv-tab-tls');
  await page.getByText(/Active HTTPS Certificate Inventory/).waitFor({ state: 'visible' });
  await page.click('#srv-tab-access');
  await page.getByText(/Management Access & Firewall Exposure/).waitFor({ state: 'visible' });
  await page.click('#srv-tab-approvals');
  await page.getByText(/Configuration Version History & Rollback/).waitFor({ state: 'visible' });
  await page.reload({ waitUntil: 'networkidle' });
  await page.getByText(/Configuration Version History & Rollback/).waitFor({ state: 'visible' });

  // 5. Verify all 13 Management Routes across Desktop (1440x900) and Mobile (360x800) with 0px overflow
  const routes = [
    '/overview',
    '/wizard',
    '/server-config',
    '/network',
    '/security',
    '/deployments',
    '/profiles',
    '/components',
    '/nodes',
    '/updates',
    '/backups',
    '/logs',
    '/maintenance'
  ];
  for (const vp of [{ width: 1440, height: 900 }, { width: 360, height: 800 }]) {
    await page.setViewportSize(vp);
    for (const r of routes) {
      await page.goto(`${baseUrl}${r}`, { waitUntil: 'networkidle' });
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      assert.ok(overflow <= 2, `Expected 0px overflow on ${r} at ${vp.width}x${vp.height}, got ${overflow}px`);
    }
  }

  // 6. Theme toggle + Sign Out
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.click('#mgmt-theme-btn');
  assert.equal(await page.evaluate(() => document.documentElement.getAttribute('data-theme')), 'light');
  await page.click('#mgmt-theme-btn');
  assert.equal(await page.evaluate(() => document.documentElement.getAttribute('data-theme')), 'dark');
  await page.click('#mgmt-logout-btn');
  await page.locator('#mgmt-login-user').waitFor({ state: 'visible' });

  assert.deepEqual(externalRequests, []);
  assert.deepEqual(pageErrors, []);
  assert.deepEqual(consoleErrors, []);

  console.log(JSON.stringify({ ok: true, mgmt_routes_verified: routes.length, external_requests: 0 }, null, 2));
} finally {
  if (browser) await browser.close();
  if (ctxServer) await ctxServer.stop();
  fs.rmSync(root, { recursive: true, force: true });
}
