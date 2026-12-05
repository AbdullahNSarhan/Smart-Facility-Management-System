// Management API Controller for Controlled Server Configuration & Access Management (Milestone M3)

export function registerServerConfigRoutes({ router, serverConfigService }) {
  // Full live inventory: hostname, NICs, Netplan, DNS, MQTT + live probe, TLS certs, Access & UFW
  router.register('GET', '/api/mgmt/v1/server/inventory', async ({ sendJson }) => {
    const inventory = await serverConfigService.getFullInventory();
    sendJson(200, { ok: true, inventory });
  });

  // Hostname validate & propose
  router.register(
    'POST',
    '/api/mgmt/v1/server/hostname/validate',
    async ({ readJson, sendJson }) => {
      const body = await readJson();
      const validation = serverConfigService.validateHostname(body.hostname);
      sendJson(200, { ok: true, validation });
    },
    { roles: ['admin', 'super_admin', 'operator'] }
  );

  router.register(
    'POST',
    '/api/mgmt/v1/server/hostname/propose',
    async ({ readJson, session, clientIp, sendJson }) => {
      const body = await readJson();
      const proposal = await serverConfigService.createProposal({
        domain: 'hostname',
        input: body,
        actor: session.username,
        clientIp
      });
      sendJson(201, { ok: true, proposal });
    },
    { roles: ['admin', 'super_admin'] }
  );

  // Network / Netplan validate & propose
  router.register(
    'POST',
    '/api/mgmt/v1/server/network/validate',
    async ({ readJson, sendJson }) => {
      const body = await readJson();
      const validation = await serverConfigService.validateNetwork(body);
      sendJson(200, { ok: true, validation });
    },
    { roles: ['admin', 'super_admin', 'operator'] }
  );

  router.register(
    'POST',
    '/api/mgmt/v1/server/network/propose',
    async ({ readJson, session, clientIp, sendJson }) => {
      const body = await readJson();
      const proposal = await serverConfigService.createProposal({
        domain: 'network',
        input: body,
        actor: session.username,
        clientIp
      });
      sendJson(201, { ok: true, proposal });
    },
    { roles: ['admin', 'super_admin'] }
  );

  // MQTT test, validate & propose
  router.register(
    'POST',
    '/api/mgmt/v1/server/mqtt/test',
    async ({ readJson, sendJson }) => {
      const body = await readJson();
      const probe = await serverConfigService.privClient.call('server.mqttTest', {
        host: body.host || body.bind_ip || '127.0.0.1',
        port: Number(body.port || 1883),
        timeoutMs: 2500
      });
      sendJson(200, { ok: true, probe });
    },
    { roles: ['admin', 'super_admin', 'operator'] }
  );

  router.register(
    'POST',
    '/api/mgmt/v1/server/mqtt/validate',
    async ({ readJson, sendJson }) => {
      const body = await readJson();
      const validation = await serverConfigService.validateMqtt(body);
      sendJson(200, { ok: true, validation });
    },
    { roles: ['admin', 'super_admin', 'operator'] }
  );

  router.register(
    'POST',
    '/api/mgmt/v1/server/mqtt/propose',
    async ({ readJson, session, clientIp, sendJson }) => {
      const body = await readJson();
      const proposal = await serverConfigService.createProposal({
        domain: 'mqtt',
        input: body,
        actor: session.username,
        clientIp
      });
      sendJson(201, { ok: true, proposal });
    },
    { roles: ['admin', 'super_admin'] }
  );

  // TLS validate & propose (never returns private key)
  router.register(
    'POST',
    '/api/mgmt/v1/server/tls/validate',
    async ({ readJson, sendJson }) => {
      const body = await readJson();
      const validation = serverConfigService.validateTls(body);
      sendJson(200, { ok: true, validation });
    },
    { roles: ['admin', 'super_admin', 'operator'] }
  );

  router.register(
    'POST',
    '/api/mgmt/v1/server/tls/propose',
    async ({ readJson, session, clientIp, sendJson }) => {
      const body = await readJson();
      const proposal = await serverConfigService.createProposal({
        domain: 'tls',
        input: body,
        actor: session.username,
        clientIp
      });
      sendJson(201, { ok: true, proposal });
    },
    { roles: ['admin', 'super_admin'] }
  );

  // Proposals & Approval Gate
  router.register('GET', '/api/mgmt/v1/server/proposals', async ({ query, sendJson }) => {
    const proposals = serverConfigService.listProposals(Number(query.get('limit') || 50));
    sendJson(200, { ok: true, proposals });
  });

  router.register(
    'POST',
    '/api/mgmt/v1/server/proposals/:id/approve',
    async ({ params, session, clientIp, sendJson }) => {
      const out = await serverConfigService.approveProposal(params.id, {
        actor: session.username,
        clientIp
      });
      sendJson(200, { ok: true, ...out });
    },
    { roles: ['admin', 'super_admin'] }
  );

  router.register(
    'POST',
    '/api/mgmt/v1/server/proposals/:id/reject',
    async ({ params, readJson, session, clientIp, sendJson }) => {
      const body = await readJson();
      const proposal = serverConfigService.rejectProposal(params.id, {
        actor: session.username,
        reason: String(body.reason || 'Rejected by administrator').slice(0, 240),
        clientIp
      });
      sendJson(200, { ok: true, proposal });
    },
    { roles: ['admin', 'super_admin'] }
  );

  // Configuration History & Rollback
  router.register('GET', '/api/mgmt/v1/server/history', async ({ query, sendJson }) => {
    const history = serverConfigService.listHistory(Number(query.get('limit') || 50));
    sendJson(200, { ok: true, history });
  });

  router.register(
    'POST',
    '/api/mgmt/v1/server/history/:id/rollback',
    async ({ params, session, clientIp, sendJson }) => {
      const res = await serverConfigService.rollbackHistorySnapshot(params.id, {
        actor: session.username,
        clientIp
      });
      sendJson(200, res);
    },
    { roles: ['admin', 'super_admin'] }
  );
}
