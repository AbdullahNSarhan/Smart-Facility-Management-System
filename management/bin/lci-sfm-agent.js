#!/usr/bin/env node
// LCI-SFM Independent Host Management Agent Production Entry Point (lci-sfm-agent)
// Runs as unprivileged user `lci-mgmt` under systemd with NoNewPrivileges=yes.

import { createManagementAgentContext } from '../src/server.js';

const ctx = createManagementAgentContext();

try {
  const status = await ctx.start();
  console.log(
    JSON.stringify({
      timestamp: new Date().toISOString(),
      service: 'lci-sfm-agent',
      msg: 'Management Agent started',
      access_mode: status.access_mode,
      urls: status.urls,
      degraded_recovery: status.degraded_recovery
    })
  );
} catch (err) {
  console.error(
    JSON.stringify({
      timestamp: new Date().toISOString(),
      service: 'lci-sfm-agent',
      level: 'fatal',
      msg: 'Failed to start Management Agent',
      error: err.message
    })
  );
  process.exit(1);
}

const shutdown = async (sig) => {
  console.log(JSON.stringify({ timestamp: new Date().toISOString(), service: 'lci-sfm-agent', msg: `Received ${sig}, shutting down` }));
  await ctx.stop();
  process.exit(0);
};

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
