// LCI-SFM Control-Plane Pages (Phase 2 Milestone M1)
// Real-data pages for Server Configuration, Deployment Center, Deployment Profiles,
// Component Management, End Node Management, Update Center, and Maintenance & Health.

import {
  apiRequest,
  clear,
  el,
  openTaskProgressModal,
  showToast,
  statusBadge
} from '../ui-helpers.js';

function toneForHealth(val) {
  const s = String(val || '').toLowerCase();
  if (['healthy', 'running', 'ok', 'succeeded', 'completed'].includes(s)) return 'ok';
  if (['degraded', 'warning', 'mgmt_ok', 'pending', 'validating', 'contract_ready'].includes(s)) return 'warn';
  if (['failed', 'error', 'stopped', 'unhealthy'].includes(s)) return 'danger';
  return 'info';
}

function pageShell(id, title, subtitle, { onRefresh } = {}) {
  const root = el('div', { class: 'stack', id });
  const header = el('div', { class: 'page-header' }, [
    el('div', {}, [
      el('h1', { class: 'page-title', text: title }),
      el('p', { class: 'page-sub', text: subtitle })
    ]),
    onRefresh
      ? el('button', {
          type: 'button',
          class: 'btn btn-sm',
          text: 'Refresh',
          onClick: () => onRefresh()
        })
      : null
  ]);
  const body = el('div', { class: 'stack' });
  root.append(header, body);
  return { root, body };
}

function renderLoading(body, msg = 'Loading live host data…') {
  clear(body);
  body.appendChild(el('div', { class: 'card field-hint', text: msg }));
}

function renderError(body, err) {
  clear(body);
  body.appendChild(
    el('div', { class: 'card', role: 'alert' }, [
      el('div', { class: 'row-wrap', style: 'justify-content:space-between' }, [
        el('strong', { text: 'Live Query Failed' }),
        statusBadge('ERROR', 'danger')
      ]),
      el('p', { class: 'field-hint', text: err?.message || 'Unable to load live data from Management Agent.' })
    ])
  );
}

// 1. Server Configuration (/server-config)
export function renderServerConfigPage({ navigate } = {}) {
  const { root, body } = pageShell(
    'mgmt-server-config-page',
    'Server Configuration',
    'Verified host identity, OS resources, network interfaces, TLS SAN metadata, and application environment controls.',
    { onRefresh: () => load() }
  );

  async function load() {
    renderLoading(body, 'Inspecting host configuration…');
    try {
      const data = await apiRequest('/api/mgmt/v1/server/config');
      clear(body);
      const srv = data.server || {};
      const mgmt = data.management || {};

      const identityCard = el('section', { class: 'card stack' }, [
        el('div', { class: 'card-head' }, [
          el('h2', { class: 'card-title', text: 'Host Identity & Runtime' }),
          statusBadge(mgmt.access_mode || 'LOCAL_ONLY', 'info')
        ]),
        el('div', { class: 'kpi-grid' }, [
          el('div', { class: 'kpi-tile' }, [
            el('div', { class: 'kpi-label', text: 'Hostname' }),
            el('div', { class: 'kpi-value mono', text: srv.hostname || 'unknown' })
          ]),
          el('div', { class: 'kpi-tile' }, [
            el('div', { class: 'kpi-label', text: 'Kernel & Arch' }),
            el('div', { class: 'kpi-value mono', text: `${srv.kernel || '—'} (${srv.arch || '—'})` })
          ]),
          el('div', { class: 'kpi-tile' }, [
            el('div', { class: 'kpi-label', text: 'Timezone' }),
            el('div', { class: 'kpi-value mono', text: srv.timezone || 'UTC' })
          ]),
          el('div', { class: 'kpi-tile' }, [
            el('div', { class: 'kpi-label', text: 'CPU / Memory' }),
            el('div', { class: 'kpi-value mono', text: `${srv.cpu_count || 0} vCPU · ${srv.memory_total_mb || 0} MB` })
          ])
        ]),
        el('div', { class: 'row-wrap' }, [
          navigate
            ? el('button', {
                type: 'button',
                class: 'btn btn-sm',
                text: 'Edit Application .env Settings',
                onClick: () => navigate('/settings')
              })
            : null,
          navigate
            ? el('button', {
                type: 'button',
                class: 'btn btn-sm',
                text: 'Manage Network & Access',
                onClick: () => navigate('/network')
              })
            : null
        ])
      ]);

      const nicRows = (data.interfaces || []).map((nic) =>
        el('tr', {}, [
          el('td', { class: 'mono', text: nic.name }),
          el('td', {}, [statusBadge(nic.operstate || 'unknown', nic.active ? 'ok' : 'warn')]),
          el('td', { class: 'mono', text: (nic.addresses || []).map((a) => `${a.cidr} (${a.assignment})`).join(', ') || 'No IPv4' }),
          el('td', { class: 'mono', text: nic.gateway || '—' }),
          el('td', { class: 'mono', text: nic.mac || '—' })
        ])
      );

      const nicCard = el('section', { class: 'card stack' }, [
        el('div', { class: 'card-head' }, [
          el('h2', { class: 'card-title', text: 'Host Network Interfaces' }),
          el('span', { class: 'field-hint', text: 'Read-only live inspection (Netplan editor planned for Phase 4)' })
        ]),
        el('div', { class: 'table-wrap' }, [
          el('table', { class: 'mgmt-table' }, [
            el('thead', {}, [
              el('tr', {}, [
                el('th', { text: 'Interface' }),
                el('th', { text: 'State' }),
                el('th', { text: 'IPv4 Address / Lease' }),
                el('th', { text: 'Gateway' }),
                el('th', { text: 'MAC' })
              ])
            ]),
            el('tbody', {}, nicRows.length ? nicRows : [el('tr', {}, [el('td', { colspan: '5', text: 'No non-virtual interfaces detected.' })])])
          ])
        ])
      ]);

      body.append(identityCard, nicCard);
    } catch (err) {
      renderError(body, err);
    }
  }

  load();
  return root;
}

// 2. Deployment Center (/deployments)
export function renderDeploymentsPage({ navigate } = {}) {
  const { root, body } = pageShell(
    'mgmt-deployments-page',
    'Deployment Center',
    'Persistent Job Orchestrator queue, approval controls, step-by-step execution history, and crash recovery visibility.',
    { onRefresh: () => load() }
  );

  let selectedJobId = null;

  async function load() {
    renderLoading(body, 'Loading persistent jobs…');
    try {
      const data = await apiRequest('/api/mgmt/v1/jobs?limit=50');
      clear(body);
      const jobs = data.jobs || [];

      const actionBar = el('section', { class: 'card row-wrap', style: 'justify-content:space-between;align-items:center' }, [
        el('div', {}, [
          el('strong', { text: 'Persistent Job Orchestrator' }),
          el('div', { class: 'field-hint', text: 'Jobs persist in Management SQLite, survive browser refreshes and restarts, and enforce approval & resource locks.' })
        ]),
        el('div', { class: 'row-wrap' }, [
          el('button', {
            id: 'btn-run-verify-job',
            type: 'button',
            class: 'btn btn-sm',
            text: 'Run Health Verification Job',
            onClick: async () => {
              try {
                const res = await apiRequest('/api/mgmt/v1/jobs', {
                  method: 'POST',
                  body: { operation: 'maintenance.verify', title: 'Host & Stack Integrity Verification' }
                });
                selectedJobId = res.job?.job_id || null;
                showToast('Verification job started', res.job?.job_id || 'Queued');
                setTimeout(() => load(), 400);
              } catch (err) {
                showToast('Job submission failed', err.message, 'error');
              }
            }
          }),
          navigate
            ? el('button', {
                type: 'button',
                class: 'btn btn-primary btn-sm',
                text: 'Open 14-Stage Wizard',
                onClick: () => navigate('/wizard')
              })
            : null,
          navigate
            ? el('button', {
                type: 'button',
                class: 'btn btn-sm',
                text: 'Deployment Profiles',
                onClick: () => navigate('/profiles')
              })
            : null
        ])
      ]);

      const rows = jobs.map((j) => {
        const actions = [];
        if (j.source === 'job_orchestrator') {
          if (j.status === 'APPROVAL_REQUIRED') {
            actions.push(
              el('button', {
                type: 'button',
                class: 'btn btn-primary btn-sm',
                text: 'Approve',
                onClick: async () => {
                  try {
                    await apiRequest(`/api/mgmt/v1/jobs/${encodeURIComponent(j.job_id)}/approve`, { method: 'POST' });
                    showToast('Job approved', j.job_id);
                    load();
                  } catch (err) {
                    showToast('Approve failed', err.message, 'error');
                  }
                }
              }),
              el('button', {
                type: 'button',
                class: 'btn btn-danger btn-sm',
                text: 'Reject',
                onClick: async () => {
                  try {
                    await apiRequest(`/api/mgmt/v1/jobs/${encodeURIComponent(j.job_id)}/reject`, {
                      method: 'POST',
                      body: { reason: 'Rejected from Deployment Center' }
                    });
                    showToast('Job rejected', j.job_id, 'warn');
                    load();
                  } catch (err) {
                    showToast('Reject failed', err.message, 'error');
                  }
                }
              })
            );
          }
          if (j.cancellable) {
            actions.push(
              el('button', {
                type: 'button',
                class: 'btn btn-sm',
                text: 'Cancel',
                onClick: async () => {
                  try {
                    await apiRequest(`/api/mgmt/v1/jobs/${encodeURIComponent(j.job_id)}/cancel`, { method: 'POST' });
                    showToast('Job cancelled', j.job_id, 'warn');
                    load();
                  } catch (err) {
                    showToast('Cancel failed', err.message, 'error');
                  }
                }
              })
            );
          }
          if (j.status === 'RECOVERY_PENDING') {
            actions.push(
              el('button', {
                type: 'button',
                class: 'btn btn-primary btn-sm',
                text: 'Retry',
                onClick: async () => {
                  try {
                    await apiRequest(`/api/mgmt/v1/jobs/${encodeURIComponent(j.job_id)}/retry`, { method: 'POST' });
                    showToast('Retry started', j.job_id);
                    load();
                  } catch (err) {
                    showToast('Retry failed', err.message, 'error');
                  }
                }
              })
            );
          }
          actions.push(
            el('button', {
              type: 'button',
              class: 'btn btn-sm',
              text: 'Details',
              onClick: () => {
                selectedJobId = selectedJobId === j.job_id ? null : j.job_id;
                load();
              }
            })
          );
        }

        return el('tr', {}, [
          el('td', { class: 'mono', text: j.job_id }),
          el('td', { text: j.title || j.operation || j.kind }),
          el('td', {}, [statusBadge(j.status, toneForHealth(j.status))]),
          el('td', { class: 'mono', text: `${j.progress_pct ?? 0}%` }),
          el('td', { class: 'mono', text: j.actor || 'system' }),
          el('td', {}, [el('div', { class: 'row-wrap' }, actions.length ? actions : [el('span', { class: 'field-hint', text: '—' })])])
        ]);
      });

      const tableCard = el('section', { class: 'card stack' }, [
        el('div', { class: 'card-head' }, [
          el('h2', { class: 'card-title', text: 'Job Execution History' }),
          statusBadge(`${jobs.length} RECORDED`, 'info')
        ]),
        el('div', { class: 'table-wrap' }, [
          el('table', { class: 'mgmt-table' }, [
            el('thead', {}, [
              el('tr', {}, [
                el('th', { text: 'Job ID' }),
                el('th', { text: 'Operation' }),
                el('th', { text: 'State' }),
                el('th', { text: 'Progress' }),
                el('th', { text: 'Actor' }),
                el('th', { text: 'Actions' })
              ])
            ]),
            el('tbody', {}, rows.length ? rows : [el('tr', {}, [el('td', { colspan: '6', text: 'No persistent jobs recorded yet.' })])])
          ])
        ])
      ]);

      body.append(actionBar, tableCard);

      const selectedJob = jobs.find((j) => j.job_id === selectedJobId);
      if (selectedJob) {
        body.appendChild(
          el('section', { class: 'card stack', id: 'mgmt-job-detail-card' }, [
            el('div', { class: 'card-head' }, [
              el('h2', { class: 'card-title', text: `Job Details · ${selectedJob.job_id}` }),
              statusBadge(selectedJob.status, toneForHealth(selectedJob.status))
            ]),
            el('p', { class: 'field-hint', text: selectedJob.summary || '' }),
            selectedJob.recovery_reason
              ? el('p', { class: 'field-hint', style: 'color:var(--warn)', text: `Recovery notice: ${selectedJob.recovery_reason}` })
              : null,
            selectedJob.error_message
              ? el('p', { class: 'field-hint', style: 'color:var(--danger)', text: `Error: ${selectedJob.error_message}` })
              : null,
            ...(selectedJob.steps || []).map((s) =>
              el('div', { class: 'row-wrap', style: 'justify-content:space-between' }, [
                el('span', { class: 'mono', text: `${s.stage || 'STEP'}: ${s.title || s.message}` }),
                statusBadge(s.status || 'INFO', toneForHealth(s.status))
              ])
            )
          ])
        );
      }
    } catch (err) {
      renderError(body, err);
    }
  }

  load();
  return root;
}

// 3. Deployment Profiles (/profiles)
export function renderProfilesPage({ navigate } = {}) {
  const { root, body } = pageShell(
    'mgmt-profiles-page',
    'Deployment Profiles',
    'Verified component blueprints defining compatible LCI-SFM installation topologies.',
    { onRefresh: () => load() }
  );

  async function load() {
    renderLoading(body, 'Loading deployment profiles…');
    try {
      const data = await apiRequest('/api/mgmt/v1/profiles');
      clear(body);
      const grid = el('div', { class: 'kpi-grid' });
      for (const p of data.profiles || []) {
        const req = p.requirements || {};
        grid.appendChild(
          el('article', { class: 'card stack' }, [
            el('div', { class: 'card-head' }, [
              el('h2', { class: 'card-title', text: p.name }),
              statusBadge(p.is_builtin ? 'BUILT-IN' : 'CUSTOM', 'info')
            ]),
            el('p', { class: 'field-hint', text: p.description }),
            el('div', { class: 'row-wrap' }, (p.components || []).map((c) => statusBadge(c, 'ok'))),
            el('div', { class: 'field-hint mono', text: `Min RAM: ${req.min_ram_mb || 0} MB · Min Disk: ${req.min_disk_gb || 0} GB · Docker: ${req.requires_docker ? 'Required' : 'Optional'}` }),
            navigate
              ? el('div', {}, [
                  el('button', {
                    type: 'button',
                    class: 'btn btn-sm',
                    text: 'Use in Installation Wizard',
                    onClick: () => navigate('/wizard')
                  })
                ])
              : null
          ])
        );
      }
      body.appendChild(grid);
    } catch (err) {
      renderError(body, err);
    }
  }

  load();
  return root;
}

// 4. Component Management (/components)
export function renderComponentsPage() {
  const { root, body } = pageShell(
    'mgmt-components-page',
    'Component Management',
    'Live inventory of host Management Plane and Docker Application Plane components with audited lifecycle actions.',
    { onRefresh: () => load() }
  );

  async function load() {
    renderLoading(body, 'Probing live components…');
    try {
      const data = await apiRequest('/api/mgmt/v1/components');
      clear(body);

      const rows = (data.components || []).map((c) => {
        const actionBtn = c.manageable_action
          ? el('button', {
              type: 'button',
              class: 'btn btn-sm',
              text: 'Restart',
              onClick: async () => {
                if (!window.confirm(`Restart container '${c.display_name}'? Active connections may briefly reconnect.`)) {
                  return;
                }
                try {
                  const res = await apiRequest(`/api/mgmt/v1/services/${encodeURIComponent(c.service_name)}/restart`, {
                    method: 'POST'
                  });
                  if (res.task?.task_id || res.task_id) {
                    openTaskProgressModal(
                      res.task || { task_id: res.task_id, title: `Restarting ${c.display_name}` },
                      { onFinished: () => load() }
                    );
                  } else {
                    showToast('Component restarted', `${c.display_name} restart requested.`);
                    load();
                  }
                } catch (err) {
                  showToast('Restart failed', err.message, 'error');
                }
              }
            })
          : el('span', { class: 'field-hint', text: 'Protected' });

        return el('tr', {}, [
          el('td', { class: 'mono', text: c.display_name }),
          el('td', {}, [statusBadge(c.plane.toUpperCase(), 'info')]),
          el('td', { class: 'mono', text: c.version }),
          el('td', {}, [statusBadge(c.health || c.status, toneForHealth(c.health || c.status))]),
          el('td', { class: 'field-hint', text: c.details || '—' }),
          el('td', {}, [actionBtn])
        ]);
      });

      body.appendChild(
        el('section', { class: 'card stack' }, [
          el('div', { class: 'card-head' }, [
            el('h2', { class: 'card-title', text: 'Registered Platform Components' }),
            statusBadge(data.docker_daemon_running ? 'DOCKER ACTIVE' : 'DOCKER OFFLINE', data.docker_daemon_running ? 'ok' : 'danger')
          ]),
          el('div', { class: 'table-wrap' }, [
            el('table', { class: 'mgmt-table' }, [
              el('thead', {}, [
                el('tr', {}, [
                  el('th', { text: 'Component' }),
                  el('th', { text: 'Plane' }),
                  el('th', { text: 'Version / Image' }),
                  el('th', { text: 'Health' }),
                  el('th', { text: 'Binding / Details' }),
                  el('th', { text: 'Action' })
                ])
              ]),
              el('tbody', {}, rows)
            ])
          ])
        ])
      );
    } catch (err) {
      renderError(body, err);
    }
  }

  load();
  return root;
}

// 5. End Node Management (/nodes)
export function renderNodesPage() {
  const { root, body } = pageShell(
    'mgmt-nodes-page',
    'End Node Management',
    'Hardware-independent End Node registry and declared Device Adapter capability catalog.',
    { onRefresh: () => load() }
  );

  async function load() {
    renderLoading(body, 'Loading End Node registry and adapters…');
    try {
      const data = await apiRequest('/api/mgmt/v1/nodes');
      clear(body);
      const nodes = data.nodes || [];
      const adapters = data.adapters || [];

      const nodeRows = nodes.map((n) =>
        el('tr', {}, [
          el('td', { class: 'mono', text: n.node_id }),
          el('td', { text: n.display_name }),
          el('td', { class: 'mono', text: n.adapter_id }),
          el('td', {}, [statusBadge(n.lifecycle_state, toneForHealth(n.lifecycle_state))]),
          el('td', { class: 'mono', text: n.firmware_version || '—' }),
          el('td', { class: 'mono', text: n.last_heartbeat_at || 'Never' })
        ])
      );

      const adapterRows = adapters.map((a) =>
        el('tr', {}, [
          el('td', { class: 'mono', text: a.adapter_id }),
          el('td', { text: a.display_name }),
          el('td', { class: 'mono', text: a.protocol }),
          el('td', { class: 'mono', text: a.capabilities?.firmware_update || 'none' }),
          el('td', {}, [statusBadge(a.status, 'info')])
        ])
      );

      body.append(
        el('section', { class: 'card stack' }, [
          el('div', { class: 'card-head' }, [
            el('h2', { class: 'card-title', text: 'Registered End Nodes' }),
            statusBadge(`${nodes.length} NODES`, 'info')
          ]),
          el('div', { class: 'table-wrap' }, [
            el('table', { class: 'mgmt-table' }, [
              el('thead', {}, [
                el('tr', {}, [
                  el('th', { text: 'Node ID' }),
                  el('th', { text: 'Name' }),
                  el('th', { text: 'Adapter' }),
                  el('th', { text: 'Lifecycle' }),
                  el('th', { text: 'Firmware' }),
                  el('th', { text: 'Last Heartbeat' })
                ])
              ]),
              el(
                'tbody',
                {},
                nodeRows.length
                  ? nodeRows
                  : [
                      el('tr', {}, [
                        el('td', {
                          colspan: '6',
                          text: 'No End Nodes registered in the Management Node Registry yet. Provisioning workflows expand in Phase 6.'
                        })
                      ])
                    ]
              )
            ])
          ])
        ]),
        el('section', { class: 'card stack' }, [
          el('div', { class: 'card-head' }, [
            el('h2', { class: 'card-title', text: 'Device Adapter Catalog' }),
            el('span', { class: 'field-hint', text: 'Explicit per-adapter capabilities (no universal OTA assumptions)' })
          ]),
          el('div', { class: 'table-wrap' }, [
            el('table', { class: 'mgmt-table' }, [
              el('thead', {}, [
                el('tr', {}, [
                  el('th', { text: 'Adapter ID' }),
                  el('th', { text: 'Adapter Name' }),
                  el('th', { text: 'Protocol' }),
                  el('th', { text: 'Firmware Support' }),
                  el('th', { text: 'Status' })
                ])
              ]),
              el('tbody', {}, adapterRows)
            ])
          ])
        ])
      );
    } catch (err) {
      renderError(body, err);
    }
  }

  load();
  return root;
}

// 6. Update Center (/updates)
export function renderUpdatesPage() {
  const { root, body } = pageShell(
    'mgmt-updates-page',
    'Update Center',
    'Local-first release verification cache, dependency-aware update planning, and offline artifact posture.',
    { onRefresh: () => load() }
  );

  async function load() {
    renderLoading(body, 'Checking local release cache…');
    try {
      const data = await apiRequest('/api/mgmt/v1/releases');
      clear(body);
      const releases = data.releases || [];

      const summaryCard = el('section', { class: 'card stack' }, [
        el('div', { class: 'card-head' }, [
          el('h2', { class: 'card-title', text: 'Platform Release Baseline' }),
          statusBadge(`v${data.current_version || 'unknown'}`, 'ok')
        ]),
        el('div', { class: 'kpi-grid' }, [
          el('div', { class: 'kpi-tile' }, [
            el('div', { class: 'kpi-label', text: 'Offline Update Support' }),
            el('div', { class: 'kpi-value', text: data.offline_capable ? 'Enabled (Local Bundle)' : 'Disabled' })
          ]),
          el('div', { class: 'kpi-tile' }, [
            el('div', { class: 'kpi-label', text: 'Verification Policy' }),
            el('div', { class: 'kpi-value mono', text: data.signature_policy || 'SHA-256 + Ed25519' })
          ]),
          el('div', { class: 'kpi-tile' }, [
            el('div', { class: 'kpi-label', text: 'Cached Local Releases' }),
            el('div', { class: 'kpi-value mono', text: String(releases.length) })
          ])
        ])
      ]);

      const rows = releases.map((r) =>
        el('tr', {}, [
          el('td', { class: 'mono', text: r.release_id }),
          el('td', { class: 'mono', text: r.release_version }),
          el('td', { text: r.source }),
          el('td', {}, [statusBadge(r.sha256_verified ? 'SHA-256 OK' : 'UNVERIFIED', r.sha256_verified ? 'ok' : 'warn')]),
          el('td', {}, [statusBadge(r.signature_verified ? 'SIGNED OK' : 'UNVERIFIED', r.signature_verified ? 'ok' : 'warn')])
        ])
      );

      const cacheCard = el('section', { class: 'card stack' }, [
        el('div', { class: 'card-head' }, [
          el('h2', { class: 'card-title', text: 'Verified Local Release Cache' }),
          el('span', { class: 'field-hint', text: 'Manifest import & selective update execution arrive in Phase 5' })
        ]),
        el('div', { class: 'table-wrap' }, [
          el('table', { class: 'mgmt-table' }, [
            el('thead', {}, [
              el('tr', {}, [
                el('th', { text: 'Release ID' }),
                el('th', { text: 'Version' }),
                el('th', { text: 'Source' }),
                el('th', { text: 'Checksum' }),
                el('th', { text: 'Signature' })
              ])
            ]),
            el(
              'tbody',
              {},
              rows.length
                ? rows
                : [
                    el('tr', {}, [
                      el('td', {
                        colspan: '5',
                        text: 'No staged releases in local cache. Currently running stable baseline v2.0.0-rc.1.'
                      })
                    ])
                  ]
            )
          ])
        ])
      ]);

      body.append(summaryCard, cacheCard);
    } catch (err) {
      renderError(body, err);
    }
  }

  load();
  return root;
}

// 7. Maintenance & Health (/maintenance)
export function renderMaintenancePage() {
  const { root, body } = pageShell(
    'mgmt-maintenance-page',
    'Maintenance & Health',
    'Real-time host resources, SQLite integrity, Docker daemon readiness, and tamper-evident audit chain verification.',
    { onRefresh: () => load() }
  );

  async function load() {
    renderLoading(body, 'Running live health diagnostics…');
    try {
      const data = await apiRequest('/api/mgmt/v1/maintenance/health');
      clear(body);
      const host = data.host || {};
      const dbInfo = data.database || {};
      const audit = data.audit || {};
      const docker = data.docker || {};
      const disk = host.disk;

      const kpis = el('section', { class: 'kpi-grid' }, [
        el('div', { class: 'kpi-tile' }, [
          el('div', { class: 'kpi-label', text: 'Memory Utilization' }),
          el('div', { class: 'kpi-value mono', text: `${host.memory_used_pct ?? 0}% (${host.memory_free_gb ?? 0} GB free)` })
        ]),
        el('div', { class: 'kpi-tile' }, [
          el('div', { class: 'kpi-label', text: 'Disk Utilization' }),
          el('div', { class: 'kpi-value mono', text: disk ? `${disk.used_pct}% (${disk.free_gb} GB free)` : 'Unavailable' })
        ]),
        el('div', { class: 'kpi-tile' }, [
          el('div', { class: 'kpi-label', text: 'Management SQLite' }),
          el('div', {}, [statusBadge(`${dbInfo.integrity || 'unknown'} (${dbInfo.journal_mode || '—'})`, dbInfo.ok ? 'ok' : 'danger')])
        ]),
        el('div', { class: 'kpi-tile' }, [
          el('div', { class: 'kpi-label', text: 'SHA-256 Audit Chain' }),
          el('div', {}, [statusBadge(audit.ok ? `VERIFIED (${audit.checked})` : 'BROKEN', audit.ok ? 'ok' : 'danger')])
        ])
      ]);

      const diagCard = el('section', { class: 'card stack' }, [
        el('div', { class: 'card-head' }, [
          el('h2', { class: 'card-title', text: 'System & Stack Diagnostics' }),
          el('button', {
            id: 'btn-maint-verify-audit',
            type: 'button',
            class: 'btn btn-primary btn-sm',
            text: 'Run Live Audit Chain Verification',
            onClick: async () => {
              try {
                const res = await apiRequest('/api/mgmt/v1/maintenance/verify-audit', { method: 'POST' });
                showToast(
                  res.audit?.ok ? 'Audit chain verified' : 'Audit chain mismatch',
                  `Checked ${res.audit?.checked ?? 0} tamper-evident records.`,
                  res.audit?.ok ? 'ok' : 'error'
                );
                load();
              } catch (err) {
                showToast('Verification failed', err.message, 'error');
              }
            }
          })
        ]),
        el('div', { class: 'row-wrap' }, [
          statusBadge(`Docker: ${docker.daemon_running ? 'ACTIVE' : 'OFFLINE'}`, docker.daemon_running ? 'ok' : 'danger'),
          statusBadge(`Containers: ${docker.containers_running ?? 0}`, docker.containers_running > 0 ? 'ok' : 'warn'),
          statusBadge(`Backend Ready: ${docker.backend_ready ? 'YES' : 'NO'}`, docker.backend_ready ? 'ok' : 'warn'),
          statusBadge(`Load Avg: ${(host.load_avg || []).join(' / ')}`, 'info')
        ]),
        el('p', {
          class: 'field-hint',
          text: `Emergency CLI recovery (if locked out on LAN): sudo /usr/local/sbin/lci-sfm-agent-ctl emergency-local · Agent uptime: ${data.agent?.uptime_sec ?? 0}s`
        })
      ]);

      body.append(kpis, diagCard);
    } catch (err) {
      renderError(body, err);
    }
  }

  load();
  return root;
}
