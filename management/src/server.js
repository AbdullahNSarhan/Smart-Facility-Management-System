// LCI-SFM Independent Management Agent Context Assembler
// Wires MgmtDatabase, PrivClient, ListenerManager, TaskRunner, Router, and all 8 domain controllers.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { registerAuthAndSecurityRoutes } from './controllers/authAndSecurityController.js';
import { registerControlPlaneRoutes } from './controllers/controlPlaneController.js';
import { registerJobAndDeploymentRoutes } from './controllers/jobAndDeploymentController.js';
import { registerNetworkRoutes } from './controllers/networkController.js';
import { registerOverviewRoutes } from './controllers/overviewController.js';
import { registerServerConfigRoutes } from './controllers/serverConfigController.js';
import { registerServicesAndSettingsRoutes } from './controllers/servicesAndSettingsController.js';
import { registerWizardBackupLogsRoutes } from './controllers/wizardBackupLogsController.js';
import { MgmtDatabase } from './db/mgmtDatabase.js';
import { defaultAgentConfig, readAgentConfig } from './privd/opsConfig.js';
import { MgmtRouter } from './router.js';
import { hashPassword } from './security/auth.js';
import { DeploymentPlanner } from './services/deploymentPlanner.js';
import { JobOrchestrator } from './services/jobOrchestrator.js';
import { JobRepository } from './services/jobRepository.js';
import { ListenerManager } from './services/listenerManager.js';
import { PrivClient } from './services/privClient.js';
import { ServerConfigService } from './services/serverConfigService.js';
import { TaskRunner } from './services/taskRunner.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_UI_DIR = path.resolve(__dirname, '..', 'ui');

export function createManagementAgentContext(options = {}) {
  const projectDir = options.projectDir || process.env.LCI_PROJECT_DIR || '/opt/lci-sfm';
  const etcDir = options.etcDir || process.env.LCI_AGENT_ETC_DIR || '/etc/lci-sfm-agent';
  const varDir = options.varDir || process.env.LCI_AGENT_VAR_DIR || '/var/lib/lci-sfm-agent';
  const uiRootDir = options.uiRootDir || DEFAULT_UI_DIR;
  const dbPath = options.dbPath || path.join(varDir, 'mgmt.db');
  const allowPlainHttpTest = Boolean(options.allowPlainHttpTest);
  const defaultRollbackTimeoutMs = options.defaultRollbackTimeoutMs || 60000;
  const startedAt = Date.now();

  const db = new MgmtDatabase(dbPath);
  if (options.bootstrapAdminUsername && options.bootstrapAdminPassword) {
    db.ensureBootstrapAdmin({
      username: options.bootstrapAdminUsername,
      passwordHash: hashPassword(options.bootstrapAdminPassword),
      mustChangePassword: options.mustChangePassword ?? false
    });
  }

  let cachedConfig = {
    ...defaultAgentConfig(projectDir),
    ...readAgentConfig(etcDir, projectDir),
    ...(options.initialConfig || {})
  };

  const getConfig = () => cachedConfig;
  const updateCachedConfig = (nextCfg) => {
    cachedConfig = { ...cachedConfig, ...nextCfg };
  };

  const privClient =
    options.privClient ||
    new PrivClient({
      socketPath: options.privSocketPath || process.env.LCI_AGENT_PRIV_SOCKET || '/run/lci-sfm-agent/privd.sock',
      directDispatcher: options.directPrivDispatcher || null
    });

  const taskRunner = new TaskRunner(db);
  const jobRepo = new JobRepository(db);
  const deploymentPlanner = new DeploymentPlanner({
    db,
    jobRepo,
    privClient,
    getConfig,
    projectDir,
    systemInspector: options.systemInspector || null
  });
  const jobOrchestrator = new JobOrchestrator({
    db,
    jobRepo,
    deploymentPlanner,
    privClient,
    maxConcurrent: options.maxConcurrentJobs || 2,
    stepTimeoutMs: options.jobStepTimeoutMs || 30000
  });
  let listenerManager = null;
  const router = new MgmtRouter({
    uiRootDir,
    getConfig,
    isDegradedRecovery: () => Boolean(listenerManager?.degradedRecovery),
    mgmtDb: db
  });

  listenerManager = new ListenerManager({
    requestHandler: router.handleRequest,
    allowPlainHttpTest,
    onLog: (level, msg) => {
      db.appendAudit({
        actor: 'system',
        action: 'MGMT_LISTENER_NOTICE',
        outcome: level === 'error' ? 'FAILURE' : 'WARNING',
        details: { message: msg }
      });
    }
  });

  registerOverviewRoutes({ router, db, privClient, listenerManager, getConfig, startedAt });
  registerAuthAndSecurityRoutes({
    router,
    db,
    privClient,
    getConfig,
    updateCachedConfig,
    allowPlainHttpTest
  });
  registerNetworkRoutes({
    router,
    db,
    privClient,
    listenerManager,
    getConfig,
    updateCachedConfig,
    etcDir,
    defaultRollbackTimeoutMs
  });
  registerServicesAndSettingsRoutes({ router, db, privClient, taskRunner });
  registerWizardBackupLogsRoutes({
    router,
    db,
    privClient,
    taskRunner,
    getConfig,
    updateCachedConfig
  });
  registerControlPlaneRoutes({
    router,
    db,
    privClient,
    listenerManager,
    getConfig,
    startedAt,
    projectDir,
    etcDir
  });
  registerJobAndDeploymentRoutes({
    router,
    db,
    jobRepo,
    jobOrchestrator,
    deploymentPlanner
  });
  const serverConfigService = new ServerConfigService({
    db,
    privClient,
    listenerManager,
    getConfig,
    projectDir
  });
  registerServerConfigRoutes({ router, serverConfigService });

  return {
    db,
    privClient,
    taskRunner,
    jobRepo,
    deploymentPlanner,
    jobOrchestrator,
    serverConfigService,
    router,
    listenerManager,
    getConfig,
    updateCachedConfig,
    async start() {
      const recoverySummary = jobOrchestrator.recoverOnStartup();
      let tlsOptions = options.tlsOptions || null;
      if (!allowPlainHttpTest && !tlsOptions) {
        const crtPath = path.join(etcDir, 'tls', 'server.crt');
        const keyPath = path.join(etcDir, 'tls', 'server.key');
        tlsOptions = {
          cert: fs.readFileSync(crtPath),
          key: fs.readFileSync(keyPath)
        };
      }
      const status = await listenerManager.startInitial({
        accessMode: cachedConfig.access_mode || 'LOCAL_ONLY',
        port: cachedConfig.mgmt_port ?? 9443,
        lanIp: cachedConfig.lan_ip || '',
        tlsOptions
      });
      if (status.listeners[0]?.port) {
        cachedConfig.mgmt_port = status.listeners[0].port;
      }
      return { ...status, recoverySummary };
    },
    async stop() {
      await jobOrchestrator.shutdown();
      await listenerManager.stopAll();
      db.close();
    }
  };
}
