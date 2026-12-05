// Management Login, First-Sign-In Password Rotation, Overview & 10-Step Installation Wizard Views
import {
  apiRequest,
  clear,
  el,
  formatBytes,
  formatDuration,
  mgmtState,
  openTaskProgressModal,
  showToast,
  statusBadge,
  svgIcon
} from '../ui-helpers.js';

export function renderLoginView({ onAuthenticated }) {
  const wrap = el('div', { class: 'login-wrap' });
  const errBox = el('div', { class: 'alert-banner alert-danger', hidden: true });
  const userIn = el('input', { id: 'mgmt-login-user', class: 'input', type: 'text', autocomplete: 'username', placeholder: 'mgmt_admin', required: true });
  const passIn = el('input', { id: 'mgmt-login-pass', class: 'input', type: 'password', autocomplete: 'current-password', placeholder: 'Enter Management password', required: true });
  const submitBtn = el('button', { id: 'mgmt-login-btn', type: 'submit', class: 'btn btn-primary', style: 'width:100%', text: 'Sign In to Host Management' });

  const form = el('form', { class: 'stack' }, [
    errBox,
    el('div', { class: 'field' }, [el('label', { class: 'field-label', for: 'mgmt-login-user', text: 'Administrator Username' }), userIn]),
    el('div', { class: 'field' }, [el('label', { class: 'field-label', for: 'mgmt-login-pass', text: 'Password' }), passIn]),
    submitBtn
  ]);

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    errBox.hidden = true;
    submitBtn.disabled = true;
    try {
      const data = await apiRequest('/api/mgmt/v1/auth/login', {
        method: 'POST',
        body: { username: userIn.value.trim(), password: passIn.value }
      });
      mgmtState.authenticated = true;
      mgmtState.user = data.user;
      mgmtState.csrfToken = data.csrfToken;
      mgmtState.accessMode = data.access_mode || 'LOCAL_ONLY';
      onAuthenticated();
    } catch (err) {
      errBox.textContent = err.message;
      errBox.hidden = false;
    } finally {
      submitBtn.disabled = false;
    }
  });

  wrap.appendChild(
    el('div', { class: 'card login-card stack' }, [
      el('div', { class: 'row-wrap' }, [
        el('span', { class: 'brand-badge' }, [svgIcon('m-server', 18)]),
        el('div', {}, [
          el('div', { class: 'brand-title', text: 'LCI-SFM Host Management' }),
          el('div', { class: 'brand-sub', text: 'Independent Appliance Control Plane' })
        ])
      ]),
      el('p', { class: 'page-desc', text: 'Sign in with your dedicated Host Management credentials (isolated from Facility Dashboard accounts).' }),
      form
    ])
  );
  return wrap;
}

export function renderPasswordRotationGate({ onRotated }) {
  const wrap = el('div', { class: 'login-wrap' });
  const errBox = el('div', { class: 'alert-banner alert-danger', hidden: true });
  const curIn = el('input', { id: 'mgmt-rot-current', class: 'input', type: 'password', required: true });
  const newIn = el('input', { id: 'mgmt-rot-new', class: 'input', type: 'password', placeholder: 'Minimum 14 characters', required: true });
  const btn = el('button', { id: 'mgmt-rot-submit', type: 'submit', class: 'btn btn-primary', text: 'Update Password & Continue' });

  const form = el('form', { class: 'stack' }, [
    el('div', { class: 'alert-banner alert-warn', text: 'Security Policy: Rotate the initial bootstrap Management password before executing host operations.' }),
    errBox,
    el('div', { class: 'field' }, [el('label', { class: 'field-label', for: 'mgmt-rot-current', text: 'Current Bootstrap Password' }), curIn]),
    el('div', { class: 'field' }, [el('label', { class: 'field-label', for: 'mgmt-rot-new', text: 'New Strong Password (14+ chars)' }), newIn]),
    btn
  ]);

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    errBox.hidden = true;
    btn.disabled = true;
    try {
      const res = await apiRequest('/api/mgmt/v1/auth/password', {
        method: 'POST',
        body: { currentPassword: curIn.value, newPassword: newIn.value }
      });
      mgmtState.user = res.user;
      showToast('Management password rotated', 'Bootstrap flag cleared.');
      onRotated();
    } catch (err) {
      errBox.textContent = err.message;
      errBox.hidden = false;
    } finally {
      btn.disabled = false;
    }
  });

  wrap.appendChild(
    el('div', { class: 'card login-card stack' }, [
      el('h1', { class: 'card-title', text: 'Rotate Initial Management Password' }),
      form
    ])
  );
  return wrap;
}

export function renderOverviewPage({ navigate }) {
  const root = el('div', { class: 'stack', id: 'mgmt-overview-page' });
  const body = el('div', { class: 'stack' });

  async function load() {
    clear(body);
    body.appendChild(el('div', { class: 'card', text: 'Loading host, Docker, and application telemetry...' }));
    try {
      const d = await apiRequest('/api/mgmt/v1/overview');
      clear(body);

      const appTone =
        d.application.overall_state === 'HEALTHY'
          ? 'ok'
          : d.application.overall_state === 'DEGRADED'
            ? 'warn'
            : 'danger';

      // Top KPI Grid
      body.appendChild(
        el('div', { class: 'grid-4' }, [
          el('div', { class: 'card stack' }, [
            el('div', { class: 'row-wrap', style: 'justify-content:space-between' }, [
              el('span', { class: 'field-label', text: 'Host CPU & Load' }),
              statusBadge(`${d.host.cpu.cores} Cores`, 'info')
            ]),
            el('div', { style: 'font-size:20px;font-weight:700', text: `Load ${d.host.cpu.load_1m} / ${d.host.cpu.load_5m}` }),
            el('div', { class: 'field-hint', text: `${d.host.os_distro} · Uptime ${formatDuration(d.host.uptime_seconds)}` })
          ]),
          el('div', { class: 'card stack' }, [
            el('div', { class: 'row-wrap', style: 'justify-content:space-between' }, [
              el('span', { class: 'field-label', text: 'System RAM' }),
              statusBadge(`${d.host.memory.used_pct}%`, d.host.memory.used_pct > 85 ? 'warn' : 'ok')
            ]),
            el('div', { style: 'font-size:20px;font-weight:700', text: `${formatBytes(d.host.memory.used_bytes)} / ${formatBytes(d.host.memory.total_bytes)}` }),
            el('div', { class: 'meter-track' }, [el('div', { class: 'meter-fill', style: `width:${d.host.memory.used_pct}%` })])
          ]),
          el('div', { class: 'card stack' }, [
            el('div', { class: 'row-wrap', style: 'justify-content:space-between' }, [
              el('span', { class: 'field-label', text: 'Root Disk (/)' }),
              statusBadge(`${d.host.disks[0]?.used_pct ?? 0}%`, (d.host.disks[0]?.used_pct || 0) > 85 ? 'warn' : 'ok')
            ]),
            el('div', { style: 'font-size:20px;font-weight:700', text: `${formatBytes(d.host.disks[0]?.available_bytes || 0)} free` }),
            el('div', { class: 'meter-track' }, [el('div', { class: 'meter-fill', style: `width:${d.host.disks[0]?.used_pct || 0}%` })])
          ]),
          el('div', { class: 'card stack' }, [
            el('div', { class: 'row-wrap', style: 'justify-content:space-between' }, [
              el('span', { class: 'field-label', text: 'LCI-SFM Application' }),
              statusBadge(d.application.overall_state, appTone)
            ]),
            el('div', {
              style: 'font-size:18px;font-weight:700',
              text: d.docker.daemon_running ? `${d.docker.containers_running} Running Containers` : 'Docker Unavailable'
            }),
            el('div', {
              class: 'field-hint',
              text: d.agent.degraded_recovery ? d.agent.degraded_reason : `Agent Mode: ${d.agent.access_mode}`
            })
          ])
        ])
      );

      // Access URLs + Agent & Docker Status
      body.appendChild(
        el('div', { class: 'grid-2' }, [
          el('section', { class: 'card stack' }, [
            el('div', { class: 'card-head' }, [
              el('h2', { class: 'card-title', text: 'Generated Access URLs' }),
              el('button', { type: 'button', class: 'btn btn-sm', text: 'Configure Access', onClick: () => navigate('/network') })
            ]),
            el('div', { class: 'stack' }, [
              el('div', {}, [
                el('div', { class: 'field-label', text: 'Management Console (HTTPS)' }),
                ...(d.network.urls.management || []).map((u) =>
                  el('div', { class: 'row-wrap' }, [
                    el('a', { href: u, target: '_blank', rel: 'noopener', class: 'mono', text: u }),
                    svgIcon('m-external', 13)
                  ])
                )
              ]),
              el('div', {}, [
                el('div', { class: 'field-label', text: 'LCI-SFM Facility Dashboard' }),
                ...(d.network.urls.dashboard || []).map((u) =>
                  el('div', { class: 'row-wrap' }, [
                    el('a', { href: u, target: '_blank', rel: 'noopener', class: 'mono', text: u }),
                    svgIcon('m-external', 13)
                  ])
                )
              ]),
              el('div', {}, [
                el('div', { class: 'field-label', text: 'Mosquitto MQTT Broker' }),
                el('span', { class: 'mono', text: d.network.urls.mqtt })
              ])
            ])
          ]),
          el('section', { class: 'card stack' }, [
            el('div', { class: 'card-head' }, [
              el('h2', { class: 'card-title', text: 'Independent Agent & Container Posture' }),
              el('button', { type: 'button', class: 'btn btn-sm', text: 'Manage Services', onClick: () => navigate('/services') })
            ]),
            el('div', { class: 'table-wrap' }, [
              el('table', { class: 'mgmt-table' }, [
                el('thead', {}, [el('tr', {}, [el('th', { text: 'Component' }), el('th', { text: 'State' }), el('th', { text: 'Detail' })])]),
                el('tbody', {}, [
                  el('tr', {}, [
                    el('td', { text: 'Management Agent (systemd)' }),
                    el('td', {}, [statusBadge('ONLINE', 'ok')]),
                    el('td', { class: 'mono', text: `PID ${d.agent.pid} · ${d.agent.access_mode}` })
                  ]),
                  el('tr', {}, [
                    el('td', { text: 'Docker Engine' }),
                    el('td', {}, [statusBadge(d.docker.daemon_running ? 'RUNNING' : 'OFFLINE', d.docker.daemon_running ? 'ok' : 'danger')]),
                    el('td', { class: 'mono', text: d.docker.server_version ? `v${d.docker.server_version}` : d.docker.daemon_error || 'Unavailable' })
                  ]),
                  ...(d.docker.services || []).map((s) =>
                    el('tr', {}, [
                      el('td', { text: s.container_name }),
                      el('td', {}, [statusBadge(s.health.toUpperCase(), s.running ? 'ok' : 'danger')]),
                      el('td', { class: 'mono', text: (s.ports || []).join(', ') || 'Internal bridge' })
                    ])
                  )
                ])
              ])
            ])
          ])
        ])
      );

      // Physical Network Interfaces Summary
      body.appendChild(
        el('section', { class: 'card stack' }, [
          el('h2', { class: 'card-title', text: 'Discovered Physical Network Interfaces' }),
          el('div', { class: 'table-wrap' }, [
            el('table', { class: 'mgmt-table' }, [
              el('thead', {}, [
                el('tr', {}, [
                  el('th', { text: 'Interface' }),
                  el('th', { text: 'Link' }),
                  el('th', { text: 'MAC' }),
                  el('th', { text: 'IPv4 & Lease Type' }),
                  el('th', { text: 'Default Gateway' })
                ])
              ]),
              el('tbody', {},
                (d.network.interfaces || []).map((nic) =>
                  el('tr', {}, [
                    el('td', { class: 'mono', text: nic.name }),
                    el('td', {}, [statusBadge(nic.operstate.toUpperCase(), nic.active ? 'ok' : 'muted')]),
                    el('td', { class: 'mono', text: nic.mac }),
                    el('td', {},
                      nic.addresses.length
                        ? nic.addresses.map((a) =>
                            el('div', { class: 'row-wrap' }, [
                              el('span', { class: 'mono', text: a.cidr }),
                              statusBadge(a.assignment, a.assignment === 'STATIC' ? 'ok' : 'warn')
                            ])
                          )
                        : [el('span', { text: 'No IPv4 assigned' })]
                    ),
                    el('td', { class: 'mono', text: nic.gateway || '—' })
                  ])
                )
              )
            ])
          ])
        ])
      );
    } catch (err) {
      clear(body);
      body.appendChild(el('div', { class: 'alert-banner alert-danger', text: `Overview error: ${err.message}` }));
    }
  }

  root.appendChild(
    el('div', { class: 'page-head' }, [
      el('div', {}, [
        el('h1', { class: 'page-title', text: 'Host & Platform Overview' }),
        el('p', { class: 'page-desc', text: 'Independent Ubuntu host telemetry, Docker service health, and active LCI-SFM access endpoints.' })
      ]),
      el('button', { type: 'button', class: 'btn', onClick: load }, [svgIcon('m-refresh', 15), el('span', { text: 'Refresh' })])
    ])
  );
  root.appendChild(body);
  load();
  return root;
}

export function renderWizardPage() {
  const root = el('div', { class: 'stack', id: 'mgmt-wizard-page' });
  const content = el('div', { class: 'card stack' });

  const stepLabels = [
    '1. Environment & Dependencies',
    '2. Network & IP Selection',
    '3. Ports & Access Mode',
    '4. MQTT & Database Checks',
    '5. Review & Commission'
  ];
  let stepIdx = 0;
  let preflight = null;
  const state = {
    app_access_mode: 'LOCAL_ONLY',
    mqtt_access_mode: 'LOCAL_ONLY',
    lan_ip: '',
    frontend_port: 80,
    mqtt_port: 1883,
    tls_enabled: false,
    mqtt_enabled: true,
    admin_username: 'sfm_admin'
  };

  async function init() {
    content.textContent = 'Running environment & dependency preflight...';
    try {
      preflight = await apiRequest('/api/mgmt/v1/wizard/preflight');
      Object.assign(state, preflight.current_values || {});
      renderStep();
    } catch (err) {
      content.textContent = `Preflight error: ${err.message}`;
    }
  }

  function renderStep() {
    clear(content);
    content.appendChild(
      el(
        'div',
        { class: 'wizard-steps' },
        stepLabels.map((lbl, i) => el('span', { class: `wizard-step-pill${i === stepIdx ? ' active' : ''}`, text: lbl }))
      )
    );

    if (preflight.mode === 'EXISTING_DEPLOYMENT_DETECTED') {
      content.appendChild(
        el('div', {
          class: 'alert-banner alert-info',
          text: 'Existing Operational LCI-SFM Deployment Detected — Safe Reconfigure Mode active (volumes, SQLite data, and secrets are preserved; an automatic SQLite backup runs prior to applying changes).'
        })
      );
    }

    if (stepIdx === 0) {
      const deps = preflight.dependencies || {};
      content.appendChild(
        el('div', { class: 'stack' }, [
          el('h2', { class: 'card-title', text: 'Environment & Dependency Verification' }),
          el('div', { class: 'grid-2' }, [
            el('div', { class: 'card row-wrap', style: 'justify-content:space-between' }, [
              el('span', { text: `Host Node.js (${deps.node_host?.version || ''})` }),
              statusBadge(deps.node_host?.ok ? 'READY' : 'MISSING', deps.node_host?.ok ? 'ok' : 'danger')
            ]),
            el('div', { class: 'card row-wrap', style: 'justify-content:space-between' }, [
              el('span', { text: `Docker Engine (${deps.docker?.version || 'daemon'})` }),
              statusBadge(deps.docker?.daemon_running ? 'RUNNING' : 'OFFLINE', deps.docker?.daemon_running ? 'ok' : 'danger')
            ]),
            el('div', { class: 'card row-wrap', style: 'justify-content:space-between' }, [
              el('span', { text: 'OpenSSL TLS Generator' }),
              statusBadge(deps.openssl?.ok ? 'READY' : 'MISSING', deps.openssl?.ok ? 'ok' : 'danger')
            ]),
            el('div', { class: 'card row-wrap', style: 'justify-content:space-between' }, [
              el('span', { text: 'UFW Host Firewall Utility' }),
              statusBadge(deps.ufw?.ok ? 'INSTALLED' : 'MISSING', deps.ufw?.ok ? 'ok' : 'warn')
            ])
          ])
        ])
      );
    } else if (stepIdx === 1) {
      const allIps = [];
      for (const nic of preflight.interfaces || []) {
        for (const a of nic.addresses || []) {
          allIps.push({ label: `${nic.name} — ${a.ip} (${a.assignment})`, ip: a.ip });
        }
      }
      const ipSelect = el(
        'select',
        {
          class: 'input',
          onChange: (e) => {
            state.lan_ip = e.target.value;
          }
        },
        [
          el('option', { value: '', text: '-- Loopback Only (127.0.0.1) --' }),
          ...allIps.map((item) =>
            el('option', { value: item.ip, selected: state.lan_ip === item.ip, text: item.label })
          )
        ]
      );
      content.appendChild(
        el('div', { class: 'stack' }, [
          el('h2', { class: 'card-title', text: 'Network Discovery & LAN IPv4 Selection' }),
          el('p', { class: 'field-hint', text: 'Host networking and DHCP settings are read-only and never modified automatically.' }),
          el('div', { class: 'field' }, [el('label', { class: 'field-label', text: 'Target Host LAN IPv4 (for LAN/BOTH modes)' }), ipSelect])
        ])
      );
    } else if (stepIdx === 2) {
      const modeSel = el(
        'select',
        { class: 'input', onChange: (e) => { state.app_access_mode = e.target.value; } },
        ['LOCAL_ONLY', 'LAN_ONLY', 'BOTH'].map((m) => el('option', { value: m, selected: state.app_access_mode === m, text: m }))
      );
      const portIn = el('input', {
        class: 'input',
        type: 'number',
        value: state.frontend_port,
        onInput: (e) => { state.frontend_port = Number(e.target.value); }
      });
      const tlsChk = el('input', {
        type: 'checkbox',
        checked: state.tls_enabled,
        onChange: (e) => { state.tls_enabled = e.target.checked; }
      });
      content.appendChild(
        el('div', { class: 'stack' }, [
          el('h2', { class: 'card-title', text: 'Dashboard Access Mode & Port Selection' }),
          el('div', { class: 'grid-2' }, [
            el('div', { class: 'field' }, [el('label', { class: 'field-label', text: 'Dashboard Access Mode' }), modeSel]),
            el('div', { class: 'field' }, [el('label', { class: 'field-label', text: 'Dashboard HTTP Port' }), portIn])
          ]),
          el('label', { class: 'row-wrap' }, [tlsChk, el('span', { text: 'Enable Local LAN HTTPS/TLS for Facility Dashboard' })])
        ])
      );
    } else if (stepIdx === 3) {
      const mqttModeSel = el(
        'select',
        { class: 'input', onChange: (e) => { state.mqtt_access_mode = e.target.value; } },
        ['LOCAL_ONLY', 'LAN_ONLY'].map((m) => el('option', { value: m, selected: state.mqtt_access_mode === m, text: m }))
      );
      const mqttPortIn = el('input', {
        class: 'input',
        type: 'number',
        value: state.mqtt_port,
        onInput: (e) => { state.mqtt_port = Number(e.target.value); }
      });
      content.appendChild(
        el('div', { class: 'stack' }, [
          el('h2', { class: 'card-title', text: 'MQTT Broker & SQLite WAL Database Checks' }),
          el('div', { class: 'grid-2' }, [
            el('div', { class: 'field' }, [el('label', { class: 'field-label', text: 'Mosquitto Broker Exposure' }), mqttModeSel]),
            el('div', { class: 'field' }, [el('label', { class: 'field-label', text: 'Mosquitto TCP Port' }), mqttPortIn])
          ]),
          el('div', { class: 'card row-wrap', style: 'justify-content:space-between' }, [
            el('span', { text: 'Application SQLite WAL Volume (lci-sfm_sqlite_data)' }),
            statusBadge(preflight.database_ready ? 'HEALTHY & VERIFIED' : 'PENDING INITIALIZATION', preflight.database_ready ? 'ok' : 'info')
          ])
        ])
      );
    } else {
      content.appendChild(
        el('div', { class: 'stack' }, [
          el('h2', { class: 'card-title', text: 'Review & Controlled Execution' }),
          el('div', { class: 'log-viewer', text: JSON.stringify(state, null, 2) })
        ])
      );
    }

    const navRow = el('div', { class: 'row-wrap', style: 'justify-content:space-between;margin-top:8px' }, [
      el('button', {
        type: 'button',
        class: 'btn',
        disabled: stepIdx === 0,
        text: '← Previous',
        onClick: () => {
          stepIdx = Math.max(0, stepIdx - 1);
          renderStep();
        }
      }),
      stepIdx < stepLabels.length - 1
        ? el('button', {
            type: 'button',
            class: 'btn btn-primary',
            text: 'Continue →',
            onClick: () => {
              stepIdx += 1;
              renderStep();
            }
          })
        : el('button', {
            type: 'button',
            class: 'btn btn-primary',
            text: 'Validate & Execute Commissioning',
            onClick: async () => {
              try {
                await apiRequest('/api/mgmt/v1/wizard/validate', { method: 'POST', body: state });
                const res = await apiRequest('/api/mgmt/v1/wizard/execute', { method: 'POST', body: state });
                openTaskProgressModal(res.task, { onFinished: () => init() });
              } catch (err) {
                showToast('Wizard validation failed', err.message, 'error');
              }
            }
          })
    ]);
    content.appendChild(navRow);
  }

  root.appendChild(
    el('div', { class: 'page-head' }, [
      el('div', {}, [
        el('h1', { class: 'page-title', text: 'Guided Installation & Commissioning Wizard' }),
        el('p', { class: 'page-desc', text: 'Environment preflight, network/port validation, MQTT & database checks, and controlled non-destructive deployment.' })
      ])
    ])
  );
  root.appendChild(content);
  init();
  return root;
}
