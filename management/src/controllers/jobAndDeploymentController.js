// Management API Controller for Persistent Jobs, Deployment Planning & 14-Stage Wizard (Milestone M2)

export function registerJobAndDeploymentRoutes({
  router,
  db,
  jobRepo,
  jobOrchestrator,
  deploymentPlanner
}) {
  // GET /api/mgmt/v1/jobs
  router.register('GET', '/api/mgmt/v1/jobs', async ({ query, sendJson }) => {
    const limit = Number(query.get('limit') || 50);
    const status = query.get('status') || null;
    const jobs = jobRepo.listJobs({ limit, status });
    const legacyTasks = status
      ? []
      : db.listTasks(limit).map((t) => ({
          job_id: t.task_id,
          kind: t.kind,
          operation: t.kind,
          title: t.title,
          status: t.status,
          actor: t.actor,
          progress_pct: t.progress_pct,
          summary: t.summary,
          error_message: t.error_message,
          rollback_available: false,
          cancellable: false,
          created_at: t.created_at,
          started_at: t.started_at,
          finished_at: t.finished_at,
          updated_at: t.finished_at || t.started_at || t.created_at,
          source: 'task_runner',
          steps: t.steps || []
        }));
    const merged = [...jobs, ...legacyTasks]
      .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')))
      .slice(0, Math.max(1, Math.min(200, limit)));
    sendJson(200, { ok: true, jobs: merged });
  });

  // POST /api/mgmt/v1/jobs
  router.register(
    'POST',
    '/api/mgmt/v1/jobs',
    async ({ readJson, session, clientIp, sendJson }) => {
      const body = await readJson();
      const operation = String(body.operation || 'deployment.execute').trim();
      const role = String(session.role || 'admin').toLowerCase();
      if (operation.startsWith('deployment.') && !['admin', 'super_admin'].includes(role)) {
        sendJson(403, {
          ok: false,
          error: 'FORBIDDEN_ROLE',
          message: `Role '${role}' is not authorized to submit deployment jobs.`
        });
        return;
      }

      const { job, deduplicated } = await jobOrchestrator.submitJob({
        kind: String(body.kind || (operation.startsWith('deployment.') ? 'deployment' : 'maintenance')),
        operation,
        title: body.title ? String(body.title).slice(0, 140) : undefined,
        actor: session.username,
        clientIp,
        payload: body.payload && typeof body.payload === 'object' ? body.payload : {},
        idempotencyKey: body.idempotency_key ? String(body.idempotency_key).slice(0, 128) : null,
        resourceKey: body.resource_key ? String(body.resource_key).slice(0, 128) : null,
        maxRetries: body.max_retries !== undefined ? Math.max(0, Math.min(5, Number(body.max_retries))) : 2
      });

      if (operation === 'deployment.execute' && body.link_wizard) {
        const currentWiz = jobRepo.getWizardState();
        jobRepo.saveWizardState({
          currentStage: Math.max(currentWiz.current_stage, 12),
          state: currentWiz.state,
          activeJobId: job.job_id,
          activePlanId: job.plan?.plan_id || currentWiz.active_plan_id,
          updatedBy: session.username
        });
      }

      sendJson(deduplicated ? 200 : 201, { ok: true, deduplicated, job });
    },
    { roles: ['admin', 'super_admin', 'operator'] }
  );

  // GET /api/mgmt/v1/jobs/:id
  router.register('GET', '/api/mgmt/v1/jobs/:id', async ({ params, sendJson }) => {
    const job = jobRepo.getJob(params.id) || db.getJob(params.id);
    if (!job) {
      sendJson(404, { ok: false, error: 'JOB_NOT_FOUND', message: `Job ${params.id} not found.` });
      return;
    }
    sendJson(200, { ok: true, job });
  });

  // GET /api/mgmt/v1/jobs/:id/steps
  router.register('GET', '/api/mgmt/v1/jobs/:id/steps', async ({ params, sendJson }) => {
    const job = jobRepo.getJob(params.id);
    if (!job) {
      sendJson(404, { ok: false, error: 'JOB_NOT_FOUND', message: `Job ${params.id} not found.` });
      return;
    }
    sendJson(200, { ok: true, job_id: job.job_id, status: job.status, steps: job.steps || [] });
  });

  // POST /api/mgmt/v1/jobs/:id/approve
  router.register(
    'POST',
    '/api/mgmt/v1/jobs/:id/approve',
    async ({ params, session, clientIp, sendJson }) => {
      const job = jobOrchestrator.approveJob(params.id, { actor: session.username, clientIp });
      sendJson(200, { ok: true, job });
    },
    { roles: ['admin', 'super_admin'] }
  );

  // POST /api/mgmt/v1/jobs/:id/reject
  router.register(
    'POST',
    '/api/mgmt/v1/jobs/:id/reject',
    async ({ params, readJson, session, clientIp, sendJson }) => {
      const body = await readJson();
      const job = jobOrchestrator.rejectJob(params.id, {
        actor: session.username,
        reason: String(body.reason || 'Rejected by administrator').slice(0, 240),
        clientIp
      });
      sendJson(200, { ok: true, job });
    },
    { roles: ['admin', 'super_admin'] }
  );

  // POST /api/mgmt/v1/jobs/:id/cancel
  router.register(
    'POST',
    '/api/mgmt/v1/jobs/:id/cancel',
    async ({ params, session, clientIp, sendJson }) => {
      const job = jobOrchestrator.cancelJob(params.id, { actor: session.username, clientIp });
      sendJson(200, { ok: true, job });
    },
    { roles: ['admin', 'super_admin', 'operator'] }
  );

  // POST /api/mgmt/v1/jobs/:id/retry
  router.register(
    'POST',
    '/api/mgmt/v1/jobs/:id/retry',
    async ({ params, session, clientIp, sendJson }) => {
      const job = jobOrchestrator.retryJob(params.id, { actor: session.username, clientIp });
      sendJson(200, { ok: true, job });
    },
    { roles: ['admin', 'super_admin'] }
  );

  // GET /api/mgmt/v1/deployment/profiles
  router.register('GET', '/api/mgmt/v1/deployment/profiles', async ({ sendJson }) => {
    sendJson(200, { ok: true, profiles: db.listDeploymentProfiles() });
  });

  // POST /api/mgmt/v1/deployment/validate
  router.register(
    'POST',
    '/api/mgmt/v1/deployment/validate',
    async ({ readJson, session, sendJson }) => {
      const body = await readJson();
      const plan = await deploymentPlanner.validateAndPlan(body, {
        actor: session.username,
        persist: Boolean(body.persist)
      });
      sendJson(200, { ok: true, plan });
    },
    { roles: ['admin', 'super_admin', 'operator'] }
  );

  // GET /api/mgmt/v1/deployment/plan
  router.register('GET', '/api/mgmt/v1/deployment/plan', async ({ query, sendJson }) => {
    const planId = query.get('plan_id');
    const plan = planId ? jobRepo.getPlan(planId) : jobRepo.getLatestPlan();
    sendJson(200, { ok: true, plan: plan || null });
  });

  // POST /api/mgmt/v1/deployment/plan
  router.register(
    'POST',
    '/api/mgmt/v1/deployment/plan',
    async ({ readJson, session, clientIp, sendJson }) => {
      const body = await readJson();
      const plan = await deploymentPlanner.validateAndPlan(body, {
        actor: session.username,
        persist: true
      });
      db.appendAudit({
        actor: session.username,
        ipAddress: clientIp,
        action: 'DEPLOYMENT_PLAN_CREATED',
        target: plan.plan_id,
        outcome: plan.status === 'BLOCKED' ? 'WARNING' : 'SUCCESS',
        details: { profile_id: plan.profile_id, status: plan.status, components: plan.execution_order }
      });
      sendJson(201, { ok: true, plan });
    },
    { roles: ['admin', 'super_admin', 'operator'] }
  );

  // GET /api/mgmt/v1/deployment/wizard
  router.register('GET', '/api/mgmt/v1/deployment/wizard', async ({ sendJson }) => {
    const wizard = jobRepo.getWizardState();
    const activeJob = wizard.active_job_id ? jobRepo.getJob(wizard.active_job_id) : null;
    const activePlan = wizard.active_plan_id ? jobRepo.getPlan(wizard.active_plan_id) : null;
    sendJson(200, { ok: true, wizard, active_job: activeJob, active_plan: activePlan });
  });

  // PUT /api/mgmt/v1/deployment/wizard
  router.register(
    'PUT',
    '/api/mgmt/v1/deployment/wizard',
    async ({ readJson, session, sendJson }) => {
      const body = await readJson();
      const saved = jobRepo.saveWizardState({
        currentStage: body.current_stage,
        state: body.state && typeof body.state === 'object' ? body.state : {},
        activeJobId: body.active_job_id || null,
        activePlanId: body.active_plan_id || null,
        updatedBy: session.username
      });
      sendJson(200, { ok: true, wizard: saved });
    },
    { roles: ['admin', 'super_admin'] }
  );
}
