// Network & Access Management View (Transactional LOCAL_ONLY / LAN_ONLY / BOTH + Firewall) & Services Lifecycle View
import {
  apiRequest,
  clear,
  el,
  mgmtState,
  openModal,
  openTaskProgressModal,
  showToast,
  statusBadge,
  svgIcon
} from '../ui-helpers.js';

export function renderNetworkPage({ onNetworkStateChanged }) {
  const root = el('div', { class: 'stack', id: 'mgmt-network-page' });
  const body = el('div', { class: 'stack' });

  async function load() {
    clear(body);
    body.appendChild(el('div', { class: 'card', text: 'Inspecting host interfaces, sockets, and firewall rules...' }));
    try {
      const data = await apiRequest('/api/mgmt/v1/network/state');
      mgmtState.pendingNetworkTx = data.pending_confirmation || null;
      if (onNetworkStateChanged) onNetworkStateChanged(data);
      clear(body);

      const formState = {
        access_mode: data.management.access_mode || 'LOCAL_ONLY',
        mgmt_port: data.management.configured_port || 9443,
        lan_interface: data.management.lan_interface || data.interfaces[0]?.name || '',
        lan_ip: data.management.lan_ip || data.interfaces[0]?.addresses?.[0]?.ip || '',
        allowed_cidrs_text: (data.management.allowed_cidrs || []).join(', '),
        firewall_enabled: Boolean(data.firewall.enabled_in_agent),
        app_access_mode: data.application.app_access_mode || 'LOCAL_ONLY',
        frontend_port: data.application.frontend_port || 80,
        mqtt_access_mode: data.application.mqtt_bind_ip !== '127.0.0.1' ? 'LAN_ONLY' : 'LOCAL_ONLY',
        mqtt_port: data.application.mqtt_port || 1883,
        backend_host_port_enabled: Boolean(data.application.backend_host_port_enabled),
        backend_host_port: data.application.backend_host_port || 3000
      };

      const warningsSlot = el('div', { class: 'stack' });

      // Discovered NICs & DHCP Warning
      const allLanChoices = [];
      for (const nic of data.interfaces || []) {
        for (const a of nic.addresses || []) {
          allLanChoices.push({
            nic: nic.name,
            ip: a.ip,
            assignment: a.assignment,
            label: `${nic.name} · ${a.cidr} (${a.assignment}${nic.active ? ', UP' : ', DOWN'})`
          });
        }
      }

      const modeDescriptions = {
        LOCAL_ONLY: 'Loopback 127.0.0.1 only (Default, zero LAN exposure)',
        LAN_ONLY: 'Selected private LAN IPv4 only (+ CLI emergency recovery)',
        BOTH: 'Simultaneous 127.0.0.1 + selected private LAN IPv4'
      };

      const renderModeSelector = (currentVal, onPick, idPrefix) => {
        const grid = el('div', { class: 'mode-grid' });
        for (const mode of ['LOCAL_ONLY', 'LAN_ONLY', 'BOTH']) {
          const btn = el(
            'button',
            {
              type: 'button',
              id: `${idPrefix}-${mode.toLowerCase()}`,
              class: `mode-option${currentVal === mode ? ' selected' : ''}`,
              onClick: () => {
                onPick(mode);
                Array.from(grid.children).forEach((c) => c.classList.remove('selected'));
                btn.classList.add('selected');
              }
            },
            [
              el('strong', { text: mode }),
              el('span', { class: 'field-hint', text: modeDescriptions[mode] })
            ]
          );
          grid.appendChild(btn);
        }
        return grid;
      };

      const lanSelect = el(
        'select',
        {
          id: 'net-lan-ip-select',
          class: 'input',
          onChange: (e) => {
            const idx = Number(e.target.value);
            const item = allLanChoices[idx];
            if (item) {
              formState.lan_interface = item.nic;
              formState.lan_ip = item.ip;
            } else {
              formState.lan_interface = '';
              formState.lan_ip = '';
            }
          }
        },
        [
          el('option', { value: '-1', text: '-- None / Loopback Only --' }),
          ...allLanChoices.map((c, idx) =>
            el('option', { value: String(idx), selected: c.ip === formState.lan_ip, text: c.label })
          )
        ]
      );

      const mgmtPortIn = el('input', {
        id: 'net-mgmt-port',
        class: 'input',
        type: 'number',
        min: 1024,
        max: 65535,
        value: formState.mgmt_port,
        onInput: (e) => { formState.mgmt_port = Number(e.target.value); }
      });

      const cidrsIn = el('input', {
        id: 'net-allowed-cidrs',
        class: 'input mono',
        type: 'text',
        value: formState.allowed_cidrs_text,
        onInput: (e) => { formState.allowed_cidrs_text = e.target.value; }
      });

      const fwCheck = el('input', {
        id: 'net-firewall-enabled',
        type: 'checkbox',
        checked: formState.firewall_enabled,
        onChange: (e) => { formState.firewall_enabled = e.target.checked; }
      });

      const dashPortIn = el('input', {
        id: 'net-frontend-port',
        class: 'input',
        type: 'number',
        value: formState.frontend_port,
        onInput: (e) => { formState.frontend_port = Number(e.target.value); }
      });

      formState.frontend_tls_port = data.application.frontend_tls_port || 443;
      const dashTlsPortIn = el('input', {
        id: 'net-frontend-tls-port',
        class: 'input',
        type: 'number',
        value: formState.frontend_tls_port,
        onInput: (e) => { formState.frontend_tls_port = Number(e.target.value); }
      });

      const backendPortChk = el('input', {
        id: 'net-backend-port-enabled',
        type: 'checkbox',
        checked: formState.backend_host_port_enabled,
        onChange: (e) => { formState.backend_host_port_enabled = e.target.checked; }
      });

      const backendPortIn = el('input', {
        id: 'net-backend-port',
        class: 'input',
        type: 'number',
        min: 1024,
        max: 65535,
        value: formState.backend_host_port,
        onInput: (e) => { formState.backend_host_port = Number(e.target.value); }
      });

      const mqttPortIn = el('input', {
        id: 'net-mqtt-port',
        class: 'input',
        type: 'number',
        value: formState.mqtt_port,
        onInput: (e) => { formState.mqtt_port = Number(e.target.value); }
      });

      const mqttModeSel = el(
        'select',
        { class: 'input', onChange: (e) => { formState.mqtt_access_mode = e.target.value; } },
        ['LOCAL_ONLY', 'LAN_ONLY'].map((m) => el('option', { value: m, selected: formState.mqtt_access_mode === m, text: m }))
      );

      const buildPayload = () => ({
        access_mode: formState.access_mode,
        mgmt_port: formState.mgmt_port,
        lan_interface: formState.lan_interface,
        lan_ip: formState.lan_ip,
        allowed_cidrs: formState.allowed_cidrs_text.split(',').map((s) => s.trim()).filter(Boolean),
        firewall_enabled: formState.firewall_enabled,
        app_access_mode: formState.app_access_mode,
        frontend_port: formState.frontend_port,
        frontend_tls_port: formState.frontend_tls_port,
        mqtt_access_mode: formState.mqtt_access_mode,
        mqtt_port: formState.mqtt_port,
        backend_host_port_enabled: formState.backend_host_port_enabled,
        backend_host_port: formState.backend_host_port
      });

      body.appendChild(warningsSlot);

      // Management Plane Access Card
      body.appendChild(
        el('section', { class: 'card stack' }, [
          el('div', { class: 'card-head' }, [
            el('div', {}, [
              el('h2', { class: 'card-title', text: '1. Management Console Network Access' }),
              el('p', { class: 'field-hint', text: 'Protected by transactional 60-second automatic rollback if unconfirmed.' })
            ]),
            el('a', { href: '/api/mgmt/v1/network/ca.crt', class: 'btn btn-sm', text: 'Download HTTPS Root CA (ca.crt)' })
          ]),
          renderModeSelector(formState.access_mode, (m) => { formState.access_mode = m; }, 'mgmt-mode'),
          el('div', { class: 'grid-2' }, [
            el('div', { class: 'field' }, [
              el('label', { class: 'field-label', for: 'net-lan-ip-select', text: 'Physical LAN Interface & Assigned IPv4' }),
              lanSelect,
              el('span', { class: 'field-hint', text: 'Ubuntu Netplan/DHCP settings are never modified automatically.' })
            ]),
            el('div', { class: 'field' }, [
              el('label', { class: 'field-label', for: 'net-mgmt-port', text: 'Management HTTPS Port (1024–65535)' }),
              mgmtPortIn
            ])
          ]),
          el('div', { class: 'field' }, [
            el('label', { class: 'field-label', for: 'net-allowed-cidrs', text: 'Allowed Source Subnets (Private RFC1918 CIDRs)' }),
            cidrsIn
          ]),
          el('label', { class: 'row-wrap' }, [
            fwCheck,
            el('span', { text: 'Synchronize scoped UFW + DOCKER-USER source-subnet rules (IP binding alone is not a firewall)' })
          ])
        ])
      );

      // Application Dashboard & MQTT Access Card
      body.appendChild(
        el('section', { class: 'card stack' }, [
          el('h2', { class: 'card-title', text: '2. Facility Dashboard & MQTT Broker Exposure' }),
          renderModeSelector(formState.app_access_mode, (m) => { formState.app_access_mode = m; }, 'app-mode'),
          el('div', { class: 'grid-2' }, [
            el('div', { class: 'field' }, [el('label', { class: 'field-label', for: 'net-frontend-port', text: 'Facility Dashboard HTTP Port' }), dashPortIn]),
            el('div', { class: 'field' }, [el('label', { class: 'field-label', for: 'net-frontend-tls-port', text: 'Facility Dashboard HTTPS Port' }), dashTlsPortIn]),
            el('div', { class: 'field' }, [el('label', { class: 'field-label', text: 'Mosquitto MQTT Exposure' }), mqttModeSel]),
            el('div', { class: 'field' }, [el('label', { class: 'field-label', for: 'net-mqtt-port', text: 'Mosquitto MQTT Port' }), mqttPortIn]),
            el('div', { class: 'field' }, [
              el('label', { class: 'row-wrap' }, [backendPortChk, el('span', { class: 'field-label', text: 'Publish Backend Port on Loopback (127.0.0.1)' })]),
              backendPortIn
            ])
          ])
        ])
      );

      // Action Bar + Generated URLs + Firewall Status
      body.appendChild(
        el('div', { class: 'card row-wrap', style: 'justify-content:space-between' }, [
          el('div', { class: 'row-wrap' }, [
            el('button', {
              id: 'net-validate-btn',
              type: 'button',
              class: 'btn',
              text: 'Validate Configuration',
              onClick: async () => {
                clear(warningsSlot);
                try {
                  const v = await apiRequest('/api/mgmt/v1/network/validate', { method: 'POST', body: buildPayload() });
                  warningsSlot.appendChild(
                    el('div', {
                      class: 'alert-banner alert-ok',
                      text: `Validation passed.${v.warnings?.length ? ` Note: ${v.warnings.join(' ')}` : ' No port conflicts or invalid bindings detected.'}`
                    })
                  );
                } catch (err) {
                  warningsSlot.appendChild(el('div', { class: 'alert-banner alert-danger', text: err.message }));
                }
              }
            }),
            el('button', {
              id: 'net-test-btn',
              type: 'button',
              class: 'btn',
              text: 'Run Connectivity Self-Test',
              onClick: async () => {
                try {
                  const t = await apiRequest('/api/mgmt/v1/network/test', { method: 'POST' });
                  showToast(
                    'Connectivity test complete',
                    `Management listeners OK: ${t.management_probe.ok} · Dashboard checks: ${t.dashboard_probes.map((p) => `${p.url}=${p.ok ? 'OK' : 'FAIL'}`).join(', ')}`
                  );
                } catch (err) {
                  showToast('Connectivity test failed', err.message, 'error');
                }
              }
            })
          ]),
          el('button', {
            id: 'net-apply-btn',
            type: 'button',
            class: 'btn btn-primary',
            text: 'Apply Transactional Network Change',
            onClick: async () => {
              clear(warningsSlot);
              try {
                const res = await apiRequest('/api/mgmt/v1/network/apply', { method: 'POST', body: buildPayload() });
                showToast('Network change applied (Pending Confirmation)', `Confirm within ${res.rollback_in_seconds}s to make permanent.`, 'warn');
                load();
              } catch (err) {
                warningsSlot.appendChild(el('div', { class: 'alert-banner alert-danger', text: err.message }));
              }
            }
          })
        ])
      );

      // Firewall & Active URL Summary
      body.appendChild(
        el('div', { class: 'grid-2' }, [
          el('section', { class: 'card stack' }, [
            el('div', { class: 'card-head' }, [
              el('h2', { class: 'card-title', text: 'Host Firewall Posture' }),
              statusBadge(data.firewall.ufw_active ? 'UFW ACTIVE' : 'UFW INACTIVE', data.firewall.ufw_active ? 'ok' : 'muted')
            ]),
            el('div', { class: 'field-hint', text: `Managed UFW rules: ${(data.firewall.managed_ufw_rules || []).length} · DOCKER-USER chain: ${data.firewall.docker_user_chain_active ? 'Active' : 'Standby'}` }),
            (data.firewall.managed_ufw_rules || []).length
              ? el('div', { class: 'log-viewer', text: data.firewall.managed_ufw_rules.join('\n') })
              : null
          ]),
          el('section', { class: 'card stack' }, [
            el('h2', { class: 'card-title', text: 'Active Access URLs' }),
            el('div', { class: 'stack' }, [
              ...(data.urls.management || []).map((u) => el('div', { class: 'mono', text: `Management: ${u}` })),
              ...(data.urls.dashboard || []).map((u) => el('div', { class: 'mono', text: `Dashboard : ${u}` })),
              el('div', { class: 'mono', text: `MQTT      : ${data.urls.mqtt}` })
            ])
          ])
        ])
      );
    } catch (err) {
      clear(body);
      body.appendChild(el('div', { class: 'alert-banner alert-danger', text: err.message }));
    }
  }

  root.appendChild(
    el('div', { class: 'page-head' }, [
      el('div', {}, [
        el('h1', { class: 'page-title', text: 'Network & Access Management' }),
        el('p', { class: 'page-desc', text: 'Configure LOCAL_ONLY, LAN_ONLY, or BOTH access with conflict checks, CIDR policies, and automatic rollback protection.' })
      ]),
      el('button', { type: 'button', class: 'btn', onClick: load }, [svgIcon('m-refresh', 15), el('span', { text: 'Refresh' })])
    ])
  );
  root.appendChild(body);
  load();
  return root;
}

export function renderServicesPage() {
  const root = el('div', { class: 'stack', id: 'mgmt-services-page' });
  const body = el('div', { class: 'stack' });

  async function runAction(target, action) {
    try {
      await apiRequest(`/api/mgmt/v1/services/${encodeURIComponent(target)}/${encodeURIComponent(action)}`, { method: 'POST' });
      showToast('Service action completed', `${action.toUpperCase()} -> ${target}`);
      load();
    } catch (err) {
      showToast('Service action failed', err.message, 'error');
    }
  }

  async function inspectLogs(containerKey, title) {
    try {
      const data = await apiRequest(`/api/mgmt/v1/logs/${encodeURIComponent(containerKey)}?lines=120`);
      openModal({
        title: `${title} — Recent Logs`,
        bodyNode: el('div', { class: 'log-viewer', text: (data.lines || []).join('\n') || 'No log lines returned.' })
      });
    } catch (err) {
      showToast('Log fetch failed', err.message, 'error');
    }
  }

  async function load() {
    clear(body);
    body.appendChild(el('div', { class: 'card', text: 'Querying Docker daemon and container health...' }));
    try {
      const data = await apiRequest('/api/mgmt/v1/services');
      clear(body);

      if (!data.docker.daemon_running) {
        body.appendChild(
          el('div', {
            class: 'alert-banner alert-danger',
            text: `Docker daemon is currently unavailable (${data.docker.daemon_error || 'not running'}). The Management Agent remains online independently.`
          })
        );
      }

      // Application-Wide Lifecycle Controls
      body.appendChild(
        el('section', { class: 'card row-wrap', style: 'justify-content:space-between' }, [
          el('div', {}, [
            el('h2', { class: 'card-title', text: 'Application-Wide Stack Controls' }),
            el('p', { class: 'field-hint', text: 'Operate all 3 LCI-SFM application containers together or trigger a guarded repository update.' })
          ]),
          el('div', { class: 'row-wrap' }, [
            el('button', { type: 'button', class: 'btn btn-primary btn-sm', text: 'Start Stack', onClick: () => runAction('stack', 'start') }),
            el('button', { type: 'button', class: 'btn btn-sm', text: 'Restart Stack', onClick: () => runAction('stack', 'restart') }),
            el('button', { type: 'button', class: 'btn btn-danger btn-sm', text: 'Stop Stack', onClick: () => runAction('stack', 'stop') }),
            el('button', {
              type: 'button',
              class: 'btn btn-sm',
              text: 'Run Guarded Update (update.sh)',
              onClick: async () => {
                try {
                  const res = await apiRequest('/api/mgmt/v1/services/update', { method: 'POST' });
                  openTaskProgressModal(res.task, { onFinished: load });
                } catch (err) {
                  showToast('Update failed to start', err.message, 'error');
                }
              }
            })
          ])
        ])
      );

      // Per-Service Cards
      const logKeyMap = { frontend_dashboard: 'frontend', backend: 'backend', 'mqtt-service': 'mqtt' };
      body.appendChild(
        el(
          'div',
          { class: 'stack' },
          (data.docker.services || []).map((svc) =>
            el('section', { class: 'card row-wrap', style: 'justify-content:space-between' }, [
              el('div', { class: 'stack', style: 'gap:4px' }, [
                el('div', { class: 'row-wrap' }, [
                  el('strong', { text: `${svc.container_name} (${svc.service})` }),
                  statusBadge(svc.health.toUpperCase(), svc.running ? 'ok' : 'danger'),
                  svc.id ? el('span', { class: 'mono field-hint', text: `ID ${svc.id}` }) : null
                ]),
                el('div', {
                  class: 'field-hint mono',
                  text: `Image: ${svc.image || 'n/a'} · Restarts: ${svc.restart_count ?? 0} · Ports: ${(svc.ports || []).join(', ') || 'internal'}`
                })
              ]),
              el('div', { class: 'row-wrap' }, [
                el('button', { type: 'button', class: 'btn btn-sm', text: 'Start', disabled: svc.running, onClick: () => runAction(svc.service, 'start') }),
                el('button', { type: 'button', class: 'btn btn-sm', text: 'Restart', onClick: () => runAction(svc.service, 'restart') }),
                el('button', { type: 'button', class: 'btn btn-danger btn-sm', text: 'Stop', disabled: !svc.running, onClick: () => runAction(svc.service, 'stop') }),
                el('button', {
                  type: 'button',
                  class: 'btn btn-sm',
                  text: 'Logs',
                  onClick: () => inspectLogs(logKeyMap[svc.service], svc.container_name)
                })
              ])
            ])
          )
        )
      );
    } catch (err) {
      clear(body);
      body.appendChild(el('div', { class: 'alert-banner alert-danger', text: err.message }));
    }
  }

  root.appendChild(
    el('div', { class: 'page-head' }, [
      el('div', {}, [
        el('h1', { class: 'page-title', text: 'Service Lifecycle & Health Control' }),
        el('p', { class: 'page-desc', text: 'Start, stop, restart, health-probe, and inspect logs for LCI-SFM services without SSH terminal commands.' })
      ]),
      el('button', { type: 'button', class: 'btn', onClick: load }, [svgIcon('m-refresh', 15), el('span', { text: 'Refresh' })])
    ])
  );
  root.appendChild(body);
  load();
  return root;
}
