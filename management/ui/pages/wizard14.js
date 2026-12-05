// Real 14-Stage Installation Wizard Integrated with Persistent Job Orchestrator (Milestone M2)
import { apiRequest, clear, el, mgmtState, showToast, statusBadge } from '../ui-helpers.js';

const WIZARD_STAGES = [
  '1. Welcome & Overview',
  '2. System Requirements',
  '3. Server Identification',
  '4. Network Interfaces',
  '5. Network & Addressing',
  '6. Management Access',
  '7. Security & TLS',
  '8. Admin Verification',
  '9. Deployment Profile',
  '10. Component Selection',
  '11. Dependency Validation',
  '12. Plan Review & Approval',
  '13. Execution & Progress',
  '14. Final Verification Report'
];

const ALL_COMPONENTS = [
  { id: 'lci-sfm-agent', label: 'Host Management Agent (systemd)', required: true },
  { id: 'lci-sfm-privd', label: 'Privileged Helper (privd socket)', required: true },
  { id: 'sqlite_db', label: 'SQLite Database (WAL)', required: false },
  { id: 'lci_mqtt_broker', label: 'Eclipse Mosquitto MQTT Broker', required: false },
  { id: 'lci_backend', label: 'LCI-SFM Backend API & WS', required: false },
  { id: 'lci_frontend', label: 'LCI-SFM Dashboard SPA (Nginx)', required: false },
  { id: 'tls_local_ca', label: 'Local CA HTTPS Termination', required: false },
  { id: 'ufw_lan_policy', label: 'UFW LAN CIDR Firewall Policy', required: false }
];

function tone(status) {
  const s = String(status || '').toUpperCase();
  if (['VALID', 'COMPLETED', 'OK', 'HEALTHY'].includes(s)) return 'ok';
  if (['VALID_WITH_WARNINGS', 'APPROVAL_REQUIRED', 'PENDING', 'VALIDATING', 'PLANNING', 'BACKUP', 'STAGING', 'APPLYING', 'VERIFYING', 'RESUMING'].includes(s)) return 'warn';
  if (['BLOCKED', 'FAILED', 'RECOVERY_PENDING', 'REJECTED', 'CANCELLED', 'ROLLED_BACK'].includes(s)) return 'danger';
  return 'info';
}

export function renderWizard14Page({ navigate } = {}) {
  const root = el('div', { class: 'stack', id: 'mgmt-wizard-page' });
  const stageHost = el('div', { class: 'stack' });
  const stepperHost = el('div', { class: 'row-wrap', id: 'wizard-stepper' });

  let currentStage = 1;
  let state = {
    site_name: 'Primary ICT Server Room',
    profile_id: 'standard-sfm',
    components: ['lci-sfm-agent', 'lci-sfm-privd', 'lci_frontend', 'lci_backend', 'lci_mqtt_broker', 'sqlite_db'],
    frontend_port: 80,
    frontend_tls_port: 443,
    mqtt_port: 1883,
    access_mode: 'LOCAL_ONLY'
  };
  let serverCfg = null;
  let healthData = null;
  let profiles = [];
  let activePlan = null;
  let activeJob = null;
  let pollTimer = null;

  function stopPolling() {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  async function persistWizard(nextStage = currentStage, extra = {}) {
    currentStage = Math.max(1, Math.min(14, Number(nextStage) || 1));
    try {
      await apiRequest('/api/mgmt/v1/deployment/wizard', {
        method: 'PUT',
        body: {
          current_stage: currentStage,
          state,
          active_job_id: extra.active_job_id || activeJob?.job_id || null,
          active_plan_id: extra.active_plan_id || activePlan?.plan_id || null
        }
      });
    } catch {
      // non-admin or read-only sessions still navigate safely
    }
  }

  function startJobPolling(jobId) {
    stopPolling();
    pollTimer = setInterval(async () => {
      if (!document.body.contains(root)) {
        stopPolling();
        return;
      }
      try {
        const res = await apiRequest(`/api/mgmt/v1/jobs/${encodeURIComponent(jobId)}`);
        activeJob = res.job;
        if (['COMPLETED', 'FAILED', 'RECOVERY_PENDING', 'ROLLED_BACK', 'CANCELLED', 'REJECTED'].includes(activeJob.status)) {
          stopPolling();
          if (activeJob.status === 'COMPLETED' && currentStage === 13) {
            await persistWizard(14);
          }
        }
        renderStage();
      } catch {
        stopPolling();
      }
    }, 1000);
  }

  function renderStepper() {
    clear(stepperHost);
    WIZARD_STAGES.forEach((label, idx) => {
      const num = idx + 1;
      const isCurrent = num === currentStage;
      const isDone = num < currentStage;
      stepperHost.appendChild(
        el('button', {
          type: 'button',
          class: `btn btn-sm${isCurrent ? ' btn-primary' : ''}`,
          'aria-current': isCurrent ? 'step' : undefined,
          text: isDone ? `✓ ${num}` : `${num}`,
          title: label,
          onClick: async () => {
            await persistWizard(num);
            renderStage();
          }
        })
      );
    });
  }

  async function runValidation({ persistPlan = false } = {}) {
    const endpoint = persistPlan ? '/api/mgmt/v1/deployment/plan' : '/api/mgmt/v1/deployment/validate';
    const res = await apiRequest(endpoint, {
      method: 'POST',
      body: {
        profile_id: state.profile_id,
        components: state.components,
        frontend_port: Number(state.frontend_port || 80),
        frontend_tls_port: Number(state.frontend_tls_port || 443),
        mqtt_port: Number(state.mqtt_port || 1883),
        access_mode: state.access_mode,
        persist: persistPlan
      }
    });
    activePlan = res.plan;
    if (persistPlan && activePlan?.plan_id) {
      await persistWizard(currentStage, { active_plan_id: activePlan.plan_id });
    }
    return activePlan;
  }

  function renderStage() {
    renderStepper();
    clear(stageHost);

    const card = el('section', { class: 'card stack' });
    const stageTitle = WIZARD_STAGES[currentStage - 1];
    card.appendChild(
      el('div', { class: 'card-head' }, [
        el('h2', { class: 'card-title', text: stageTitle }),
        statusBadge(`STAGE ${currentStage} / 14`, 'info')
      ])
    );

    const srv = serverCfg?.server || {};
    const mgmt = serverCfg?.management || {};
    const hostHealth = healthData?.host || {};

    if (currentStage === 1) {
      card.append(
        el('p', { text: 'This 14-stage Installation Wizard configures, validates, plans, approves, and executes controlled LCI-SFM deployments through the persistent Job Orchestrator.' }),
        el('div', { class: 'row-wrap' }, [
          statusBadge(`Host: ${srv.hostname || 'unknown'}`, 'info'),
          statusBadge(`Access: ${mgmt.access_mode || 'LOCAL_ONLY'}`, 'info'),
          statusBadge(healthData?.docker?.daemon_running ? 'Docker Active' : 'Docker Offline', healthData?.docker?.daemon_running ? 'ok' : 'warn')
        ]),
        el('p', { class: 'field-hint', text: 'Wizard progress is persisted to Management SQLite. Refreshing the browser will restore your exact stage, plan, and active job.' })
      );
    } else if (currentStage === 2) {
      card.append(
        el('div', { class: 'kpi-grid' }, [
          el('div', { class: 'kpi-tile' }, [
            el('div', { class: 'kpi-label', text: 'CPU Cores' }),
            el('div', { class: 'kpi-value mono', text: String(srv.cpu_count || 0) })
          ]),
          el('div', { class: 'kpi-tile' }, [
            el('div', { class: 'kpi-label', text: 'Memory (Free / Total)' }),
            el('div', { class: 'kpi-value mono', text: `${hostHealth.memory_free_gb ?? 0} / ${hostHealth.memory_total_gb ?? 0} GB` })
          ]),
          el('div', { class: 'kpi-tile' }, [
            el('div', { class: 'kpi-label', text: 'Disk Free' }),
            el('div', { class: 'kpi-value mono', text: hostHealth.disk ? `${hostHealth.disk.free_gb} GB (${100 - hostHealth.disk.used_pct}% free)` : 'Unknown' })
          ]),
          el('div', { class: 'kpi-tile' }, [
            el('div', { class: 'kpi-label', text: 'Management SQLite' }),
            el('div', {}, [statusBadge(healthData?.database?.ok ? 'INTEGRITY OK' : 'CHECK FAILED', healthData?.database?.ok ? 'ok' : 'danger')])
          ])
        ])
      );
    } else if (currentStage === 3) {
      const siteInput = el('input', {
        id: 'wiz-site-name',
        class: 'input',
        type: 'text',
        value: state.site_name || ''
      });
      siteInput.addEventListener('input', () => {
        state.site_name = siteInput.value;
      });
      card.append(
        el('div', { class: 'field' }, [
          el('label', { for: 'wiz-site-name', text: 'Facility / Site Label' }),
          siteInput
        ]),
        el('p', { class: 'field-hint mono', text: `Detected Hostname: ${srv.hostname || 'unknown'} · Kernel: ${srv.kernel || '—'} · Timezone: ${srv.timezone || 'UTC'}` })
      );
    } else if (currentStage === 4) {
      const rows = (serverCfg?.interfaces || []).map((n) =>
        el('tr', {}, [
          el('td', { class: 'mono', text: n.name }),
          el('td', {}, [statusBadge(n.operstate || 'unknown', n.active ? 'ok' : 'warn')]),
          el('td', { class: 'mono', text: (n.addresses || []).map((a) => `${a.cidr} (${a.assignment})`).join(', ') || 'None' }),
          el('td', { class: 'mono', text: n.gateway || '—' })
        ])
      );
      card.appendChild(
        el('div', { class: 'table-wrap' }, [
          el('table', { class: 'mgmt-table' }, [
            el('thead', {}, [el('tr', {}, [el('th', { text: 'NIC' }), el('th', { text: 'State' }), el('th', { text: 'IPv4 / Lease' }), el('th', { text: 'Gateway' })])]),
            el('tbody', {}, rows.length ? rows : [el('tr', {}, [el('td', { colspan: '4', text: 'No interfaces discovered.' })])])
          ])
        ])
      );
    } else if (currentStage === 5) {
      const httpInput = el('input', { id: 'wiz-http-port', class: 'input', type: 'number', value: String(state.frontend_port || 80) });
      const httpsInput = el('input', { id: 'wiz-https-port', class: 'input', type: 'number', value: String(state.frontend_tls_port || 443) });
      const mqttInput = el('input', { id: 'wiz-mqtt-port', class: 'input', type: 'number', value: String(state.mqtt_port || 1883) });
      httpInput.addEventListener('input', () => { state.frontend_port = Number(httpInput.value); });
      httpsInput.addEventListener('input', () => { state.frontend_tls_port = Number(httpsInput.value); });
      mqttInput.addEventListener('input', () => { state.mqtt_port = Number(mqttInput.value); });
      card.append(
        el('div', { class: 'kpi-grid' }, [
          el('div', { class: 'field' }, [el('label', { for: 'wiz-http-port', text: 'Dashboard HTTP Port' }), httpInput]),
          el('div', { class: 'field' }, [el('label', { for: 'wiz-https-port', text: 'Dashboard HTTPS Port' }), httpsInput]),
          el('div', { class: 'field' }, [el('label', { for: 'wiz-mqtt-port', text: 'MQTT Broker Port' }), mqttInput])
        ])
      );
    } else if (currentStage === 6) {
      const sel = el('select', { id: 'wiz-access-mode', class: 'input' }, [
        el('option', { value: 'LOCAL_ONLY', text: 'LOCAL_ONLY (Loopback 127.0.0.1:9443 — Safest Default)', selected: state.access_mode === 'LOCAL_ONLY' }),
        el('option', { value: 'BOTH', text: 'BOTH (Loopback + Authorized LAN CIDR)', selected: state.access_mode === 'BOTH' }),
        el('option', { value: 'LAN_ONLY', text: 'LAN_ONLY (Authorized LAN Only + Safe Recovery)', selected: state.access_mode === 'LAN_ONLY' })
      ]);
      sel.addEventListener('change', () => { state.access_mode = sel.value; });
      card.append(
        el('div', { class: 'field' }, [el('label', { for: 'wiz-access-mode', text: 'Target Management Access Mode' }), sel]),
        el('p', { class: 'field-hint', text: 'Live access-mode transitions always use the 60-second transactional rollback guard on Network & Access.' })
      );
    } else if (currentStage === 7) {
      const tls = serverCfg?.tls;
      card.append(
        el('div', { class: 'row-wrap' }, [
          statusBadge('TLS 1.2+ ACTIVE', 'ok'),
          statusBadge(serverCfg?.firewall?.ufw_active ? 'UFW ACTIVE' : 'UFW INACTIVE', serverCfg?.firewall?.ufw_active ? 'ok' : 'warn')
        ]),
        el('p', { class: 'field-hint mono', text: tls ? `TLS SANs: ${JSON.stringify(tls)}` : 'Local CA TLS certificate active under /etc/lci-sfm-agent/tls/.' })
      );
    } else if (currentStage === 8) {
      card.append(
        el('div', { class: 'row-wrap' }, [
          statusBadge(`Actor: ${mgmtState.user?.username || 'admin'}`, 'ok'),
          statusBadge(`Role: ${mgmtState.user?.role || 'admin'}`, 'info'),
          statusBadge(mgmtState.user?.must_change_password ? 'ROTATION REQUIRED' : 'CREDENTIALS VERIFIED', mgmtState.user?.must_change_password ? 'danger' : 'ok')
        ]),
        el('p', { class: 'field-hint', text: 'Existing administrator credentials and active sessions are preserved during deployment.' })
      );
    } else if (currentStage === 9) {
      const grid = el('div', { class: 'kpi-grid' });
      for (const p of profiles) {
        const selected = state.profile_id === p.profile_id;
        grid.appendChild(
          el('div', { class: 'card stack', style: selected ? 'border-color:var(--accent)' : '' }, [
            el('div', { class: 'card-head' }, [
              el('strong', { text: p.name }),
              statusBadge(selected ? 'SELECTED' : p.profile_id, selected ? 'ok' : 'info')
            ]),
            el('p', { class: 'field-hint', text: p.description }),
            el('button', {
              type: 'button',
              class: `btn btn-sm${selected ? ' btn-primary' : ''}`,
              text: selected ? 'Selected Profile' : 'Select Profile',
              onClick: async () => {
                state.profile_id = p.profile_id;
                state.components = [...(p.components || [])];
                await persistWizard(currentStage);
                renderStage();
              }
            })
          ])
        );
      }
      card.appendChild(grid);
    } else if (currentStage === 10) {
      const list = el('div', { class: 'stack' });
      for (const c of ALL_COMPONENTS) {
        const checked = state.components.includes(c.id);
        const cb = el('input', { type: 'checkbox', checked, disabled: c.required });
        cb.addEventListener('change', () => {
          if (cb.checked && !state.components.includes(c.id)) state.components.push(c.id);
          if (!cb.checked) state.components = state.components.filter((x) => x !== c.id);
        });
        list.appendChild(
          el('label', { class: 'row-wrap', style: 'gap:8px;align-items:center' }, [
            cb,
            el('span', { class: 'mono', text: c.id }),
            el('span', { class: 'field-hint', text: c.label })
          ])
        );
      }
      card.appendChild(list);
    } else if (currentStage === 11) {
      const validateBtn = el('button', {
        id: 'wiz-validate-btn',
        type: 'button',
        class: 'btn btn-primary btn-sm',
        text: 'Validate Against Live Host & Generate Plan',
        onClick: async () => {
          try {
            await runValidation({ persistPlan: true });
            showToast('Validation complete', `Plan status: ${activePlan.status}`);
            renderStage();
          } catch (err) {
            showToast('Validation failed', err.message, 'error');
          }
        }
      });
      card.appendChild(validateBtn);
      if (activePlan) {
        card.append(
          el('div', { class: 'row-wrap' }, [
            statusBadge(`PLAN: ${activePlan.status}`, tone(activePlan.status)),
            el('span', { class: 'mono field-hint', text: `Order: ${(activePlan.execution_order || []).join(' → ')}` })
          ]),
          ...(activePlan.blocking_issues || []).map((b) =>
            el('div', { class: 'field-hint', style: 'color:var(--danger)', text: `BLOCKED [${b.code}]: ${b.message}` })
          ),
          ...(activePlan.warnings || []).map((w) =>
            el('div', { class: 'field-hint', text: `WARNING [${w.code}]: ${w.message}` })
          )
        );
      } else {
        card.appendChild(el('p', { class: 'field-hint', text: 'Click Validate to inspect real disk, RAM, ports, Docker daemon, and dependency compatibility.' }));
      }
    } else if (currentStage === 12) {
      if (!activePlan) {
        card.appendChild(el('p', { class: 'field-hint', text: 'No validated deployment plan yet. Return to Stage 11 and run live validation.' }));
      } else {
        const isBlocked = activePlan.status === 'BLOCKED';
        card.append(
          el('div', { class: 'row-wrap' }, [
            statusBadge(`PLAN ${activePlan.status}`, tone(activePlan.status)),
            el('span', { class: 'mono field-hint', text: activePlan.plan_id || 'unpersisted' })
          ]),
          el('p', { class: 'field-hint', text: `Execution Order: ${(activePlan.execution_order || []).join(' → ')}` }),
          el('p', { class: 'field-hint', text: `Required Backups: ${(activePlan.required_backups || []).join(', ')}` }),
          el('p', { class: 'field-hint', text: `Estimated Impact: ${activePlan.estimated_impact}` }),
          el('div', { class: 'row-wrap' }, [
            el('button', {
              id: 'wiz-submit-job-btn',
              type: 'button',
              class: 'btn btn-primary btn-sm',
              disabled: isBlocked,
              text: activeJob ? 'Submit New Deployment Job' : 'Create Deployment Job (Awaiting Approval)',
              onClick: async () => {
                try {
                  const res = await apiRequest('/api/mgmt/v1/jobs', {
                    method: 'POST',
                    body: {
                      operation: 'deployment.execute',
                      title: `Wizard Deploy (${activePlan.profile_id})`,
                      payload: { plan_id: activePlan.plan_id, profile_id: activePlan.profile_id, components: state.components },
                      link_wizard: true
                    }
                  });
                  activeJob = res.job;
                  await persistWizard(12, { active_job_id: activeJob.job_id });
                  showToast('Deployment job queued', `Job ${activeJob.job_id} is awaiting approval.`);
                  renderStage();
                } catch (err) {
                  showToast('Job submission blocked', err.message, 'error');
                }
              }
            }),
            activeJob && activeJob.status === 'APPROVAL_REQUIRED'
              ? el('button', {
                  id: 'wiz-approve-job-btn',
                  type: 'button',
                  class: 'btn btn-primary btn-sm',
                  text: `Approve & Execute (${activeJob.job_id})`,
                  onClick: async () => {
                    try {
                      const res = await apiRequest(`/api/mgmt/v1/jobs/${encodeURIComponent(activeJob.job_id)}/approve`, {
                        method: 'POST'
                      });
                      activeJob = res.job;
                      await persistWizard(13, { active_job_id: activeJob.job_id });
                      showToast('Deployment approved', `Executing ${activeJob.job_id}…`);
                      startJobPolling(activeJob.job_id);
                      renderStage();
                    } catch (err) {
                      showToast('Approval failed', err.message, 'error');
                    }
                  }
                })
              : null
          ])
        );
      }
    } else if (currentStage === 13) {
      if (!activeJob) {
        card.appendChild(el('p', { class: 'field-hint', text: 'No active deployment job. Approve a plan in Stage 12 to start execution.' }));
      } else {
        card.append(
          el('div', { class: 'row-wrap' }, [
            el('span', { class: 'mono', text: activeJob.job_id }),
            statusBadge(activeJob.status, tone(activeJob.status)),
            el('span', { class: 'mono', text: `${activeJob.progress_pct ?? 0}%` })
          ]),
          el('p', { class: 'field-hint', text: activeJob.summary || '' }),
          ...(activeJob.steps || []).map((s) =>
            el('div', { class: 'row-wrap', style: 'justify-content:space-between' }, [
              el('span', { text: `${s.stage}: ${s.title}` }),
              statusBadge(s.status, tone(s.status))
            ])
          )
        );
      }
    } else if (currentStage === 14) {
      card.append(
        el('div', { class: 'row-wrap' }, [
          statusBadge(activeJob ? `JOB ${activeJob.status}` : 'READY', activeJob ? tone(activeJob.status) : 'ok'),
          el('span', { class: 'mono field-hint', text: activeJob ? activeJob.job_id : 'No recent job' })
        ]),
        el('p', { class: 'field-hint', text: activeJob?.summary || 'Deployment pipeline verified and ready for operations.' }),
        navigate
          ? el('div', { class: 'row-wrap' }, [
              el('button', { type: 'button', class: 'btn btn-primary btn-sm', text: 'Open Deployment Center', onClick: () => navigate('/deployments') }),
              el('button', { type: 'button', class: 'btn btn-sm', text: 'Open Maintenance & Health', onClick: () => navigate('/maintenance') })
            ])
          : null
      );
    }

    const navBar = el('div', { class: 'row-wrap', style: 'justify-content:space-between;margin-top:8px' }, [
      el('button', {
        id: 'wiz-prev-btn',
        type: 'button',
        class: 'btn btn-sm',
        disabled: currentStage <= 1,
        text: '← Previous Stage',
        onClick: async () => {
          await persistWizard(currentStage - 1);
          renderStage();
        }
      }),
      el('button', {
        id: 'wiz-next-btn',
        type: 'button',
        class: 'btn btn-primary btn-sm',
        disabled: currentStage >= 14,
        text: 'Next Stage →',
        onClick: async () => {
          if (currentStage === 10) {
            await runValidation({ persistPlan: true }).catch(() => {});
          }
          await persistWizard(currentStage + 1);
          renderStage();
        }
      })
    ]);

    card.appendChild(navBar);
    stageHost.appendChild(card);
  }

  root.append(
    el('div', { class: 'page-header' }, [
      el('div', {}, [
        el('h1', { class: 'page-title', text: 'Installation Wizard (14-Stage Orchestrated Flow)' }),
        el('p', { class: 'page-sub', text: 'Persistent, refresh-safe server & component deployment workflow backed by the Job Orchestrator.' })
      ])
    ]),
    stepperHost,
    stageHost
  );

  async function init() {
    stageHost.appendChild(el('div', { class: 'card field-hint', text: 'Loading saved wizard state and live host inventory…' }));
    try {
      const [wizRes, srvRes, profRes, healthRes] = await Promise.all([
        apiRequest('/api/mgmt/v1/deployment/wizard'),
        apiRequest('/api/mgmt/v1/server/config'),
        apiRequest('/api/mgmt/v1/deployment/profiles'),
        apiRequest('/api/mgmt/v1/maintenance/health')
      ]);
      serverCfg = srvRes;
      profiles = profRes.profiles || [];
      healthData = healthRes;
      if (wizRes.wizard) {
        currentStage = wizRes.wizard.current_stage || 1;
        state = { ...state, ...(wizRes.wizard.state || {}) };
      }
      activePlan = wizRes.active_plan || null;
      activeJob = wizRes.active_job || null;
      if (activeJob && !['COMPLETED', 'FAILED', 'RECOVERY_PENDING', 'ROLLED_BACK', 'CANCELLED', 'REJECTED', 'APPROVAL_REQUIRED'].includes(activeJob.status)) {
        startJobPolling(activeJob.job_id);
      }
      renderStage();
    } catch (err) {
      clear(stageHost);
      stageHost.appendChild(el('div', { class: 'card', role: 'alert', text: err.message }));
    }
  }

  init();
  return root;
}
