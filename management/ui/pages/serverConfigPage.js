// Controlled Server Configuration & Access Management GUI (Milestone M3)
// Connects exclusively to real Management Agent APIs (/api/mgmt/v1/server/*).

import { apiRequest, clear, el, showToast, statusBadge } from '../ui-helpers.js';

function tone(status) {
  const s = String(status || '').toUpperCase();
  if (['VALID', 'APPLIED', 'OK', 'UP', 'ACTIVE'].includes(s)) return 'ok';
  if (['VALID_WITH_WARNINGS', 'PENDING_APPROVAL', 'STAGED'].includes(s)) return 'warn';
  if (['BLOCKED', 'FAILED', 'REJECTED', 'EXPIRED', 'ROLLED_BACK'].includes(s)) return 'danger';
  return 'info';
}

const TABS = [
  { id: 'hostname', label: 'Hostname' },
  { id: 'network', label: 'Network & Netplan' },
  { id: 'mqtt', label: 'MQTT Broker' },
  { id: 'tls', label: 'TLS & Certificates' },
  { id: 'access', label: 'Access & Firewall' },
  { id: 'approvals', label: 'Approvals & History' }
];

export function renderServerConfigM3Page({ navigate } = {}) {
  const root = el('div', { class: 'stack', id: 'mgmt-server-config-page' });
  const tabBar = el('div', { class: 'row-wrap', id: 'srv-cfg-tabs', role: 'tablist' });
  const tabBody = el('div', { class: 'stack' });

  let activeTab = sessionStorage.getItem('lci_mgmt_srv_tab') || 'hostname';
  let inventory = null;
  let proposals = [];
  let history = [];

  function setTab(id) {
    activeTab = id;
    sessionStorage.setItem('lci_mgmt_srv_tab', id);
    renderTabs();
    renderContent();
  }

  function renderTabs() {
    clear(tabBar);
    const pendingCount = proposals.filter((p) => p.status === 'PENDING_APPROVAL').length;
    for (const t of TABS) {
      const label = t.id === 'approvals' && pendingCount > 0 ? `${t.label} (${pendingCount})` : t.label;
      tabBar.appendChild(
        el('button', {
          id: `srv-tab-${t.id}`,
          type: 'button',
          role: 'tab',
          'aria-selected': activeTab === t.id ? 'true' : 'false',
          class: `btn btn-sm${activeTab === t.id ? ' btn-primary' : ''}`,
          text: label,
          onClick: () => setTab(t.id)
        })
      );
    }
  }

  function renderContent() {
    clear(tabBody);
    if (!inventory) {
      tabBody.appendChild(el('div', { class: 'card field-hint', text: 'Loading live server inventory…' }));
      return;
    }

    if (activeTab === 'hostname') {
      const input = el('input', {
        id: 'srv-hostname-input',
        class: 'input',
        type: 'text',
        value: inventory.hostname || ''
      });
      const previewBox = el('div', { class: 'stack', id: 'srv-hostname-preview' });

      tabBody.appendChild(
        el('section', { class: 'card stack' }, [
          el('div', { class: 'card-head' }, [
            el('h2', { class: 'card-title', text: 'Hostname & Server Identity' }),
            statusBadge(inventory.hostname || 'unknown', 'info')
          ]),
          el('div', { class: 'kpi-grid' }, [
            el('div', { class: 'kpi-tile' }, [
              el('div', { class: 'kpi-label', text: 'Current Hostname' }),
              el('div', { class: 'kpi-value mono', text: inventory.hostname || '—' })
            ]),
            el('div', { class: 'kpi-tile' }, [
              el('div', { class: 'kpi-label', text: 'Kernel / Arch' }),
              el('div', { class: 'kpi-value mono', text: `${inventory.kernel} (${inventory.arch})` })
            ]),
            el('div', { class: 'kpi-tile' }, [
              el('div', { class: 'kpi-label', text: 'CPU / RAM' }),
              el('div', { class: 'kpi-value mono', text: `${inventory.cpu_count} vCPU · ${inventory.memory_total_mb} MB` })
            ])
          ]),
          el('div', { class: 'field' }, [
            el('label', { for: 'srv-hostname-input', text: 'Proposed Hostname (RFC-1123)' }),
            input
          ]),
          el('div', { class: 'row-wrap' }, [
            el('button', {
              id: 'srv-hostname-validate-btn',
              type: 'button',
              class: 'btn btn-sm',
              text: 'Validate & Preview',
              onClick: async () => {
                try {
                  const res = await apiRequest('/api/mgmt/v1/server/hostname/validate', {
                    method: 'POST',
                    body: { hostname: input.value }
                  });
                  const v = res.validation;
                  clear(previewBox);
                  previewBox.append(
                    statusBadge(v.status, tone(v.status)),
                    ...(v.errors || []).map((e) => el('div', { class: 'field-hint', style: 'color:var(--danger)', text: e })),
                    ...(v.warnings || []).map((w) => el('div', { class: 'field-hint', text: w }))
                  );
                } catch (err) {
                  showToast('Validation error', err.message, 'error');
                }
              }
            }),
            el('button', {
              id: 'srv-hostname-propose-btn',
              type: 'button',
              class: 'btn btn-primary btn-sm',
              text: 'Propose Hostname Change (Requires Approval)',
              onClick: async () => {
                try {
                  const res = await apiRequest('/api/mgmt/v1/server/hostname/propose', {
                    method: 'POST',
                    body: { hostname: input.value }
                  });
                  showToast('Proposal created', `${res.proposal.proposal_id} awaiting approval.`);
                  await loadAll();
                  setTab('approvals');
                } catch (err) {
                  showToast('Proposal rejected', err.message, 'error');
                }
              }
            })
          ]),
          previewBox
        ])
      );
    } else if (activeTab === 'network') {
      const firstNic = inventory.interfaces?.[0]?.name || 'ens33';
      const firstCidr = inventory.interfaces?.[0]?.addresses?.[0]?.cidr || '192.168.204.139/24';
      const firstGw = inventory.interfaces?.[0]?.gateway || '192.168.204.2';
      const dnsDefault = (inventory.dns_servers || []).join(', ');

      const ifaceInput = el('input', { id: 'srv-net-iface', class: 'input', type: 'text', value: firstNic });
      const modeSelect = el('select', { id: 'srv-net-mode', class: 'input' }, [
        el('option', { value: 'dhcp', text: 'DHCP (Automatic IPv4)', selected: true }),
        el('option', { value: 'static', text: 'Static IPv4' })
      ]);
      const ipInput = el('input', { id: 'srv-net-cidr', class: 'input', type: 'text', value: firstCidr });
      const gwInput = el('input', { id: 'srv-net-gw', class: 'input', type: 'text', value: firstGw });
      const dnsInput = el('input', { id: 'srv-net-dns', class: 'input', type: 'text', value: dnsDefault });
      const previewBox = el('div', { class: 'stack', id: 'srv-net-preview' });

      const nicRows = (inventory.interfaces || []).map((n) =>
        el('tr', {}, [
          el('td', { class: 'mono', text: n.name }),
          el('td', {}, [statusBadge(n.operstate || 'unknown', n.active ? 'ok' : 'warn')]),
          el('td', { class: 'mono', text: (n.addresses || []).map((a) => `${a.cidr} (${a.assignment})`).join(', ') || 'None' }),
          el('td', { class: 'mono', text: n.gateway || '—' })
        ])
      );

      tabBody.append(
        el('section', { class: 'card stack' }, [
          el('div', { class: 'card-head' }, [
            el('h2', { class: 'card-title', text: 'Discovered Host Interfaces & Netplan Files' }),
            statusBadge(`${(inventory.netplan_files || []).length} NETPLAN FILES`, 'info')
          ]),
          el('div', { class: 'table-wrap' }, [
            el('table', { class: 'mgmt-table' }, [
              el('thead', {}, [el('tr', {}, [el('th', { text: 'NIC' }), el('th', { text: 'State' }), el('th', { text: 'IPv4 / Lease' }), el('th', { text: 'Gateway' })])]),
              el('tbody', {}, nicRows.length ? nicRows : [el('tr', {}, [el('td', { colspan: '4', text: 'No host NICs discovered.' })])])
            ])
          ]),
          el('div', { class: 'field-hint mono', text: `DNS Servers: ${(inventory.dns_servers || []).join(', ') || 'None'} · Netplan: ${(inventory.netplan_files || []).map((f) => f.name).join(', ') || 'None'}` })
        ]),
        el('section', { class: 'card stack' }, [
          el('h2', { class: 'card-title', text: 'Netplan Configuration Validator & Staging' }),
          el('div', { class: 'kpi-grid' }, [
            el('div', { class: 'field' }, [el('label', { for: 'srv-net-iface', text: 'Interface' }), ifaceInput]),
            el('div', { class: 'field' }, [el('label', { for: 'srv-net-mode', text: 'Addressing Mode' }), modeSelect]),
            el('div', { class: 'field' }, [el('label', { for: 'srv-net-cidr', text: 'Static IPv4 / CIDR' }), ipInput]),
            el('div', { class: 'field' }, [el('label', { for: 'srv-net-gw', text: 'Gateway IPv4' }), gwInput]),
            el('div', { class: 'field' }, [el('label', { for: 'srv-net-dns', text: 'DNS Servers (comma-separated)' }), dnsInput])
          ]),
          el('div', { class: 'row-wrap' }, [
            el('button', {
              id: 'srv-net-validate-btn',
              type: 'button',
              class: 'btn btn-sm',
              text: 'Validate & Preview Netplan YAML',
              onClick: async () => {
                try {
                  const res = await apiRequest('/api/mgmt/v1/server/network/validate', {
                    method: 'POST',
                    body: {
                      iface: ifaceInput.value,
                      mode: modeSelect.value,
                      ip_cidr: ipInput.value,
                      gateway: gwInput.value,
                      dns_servers: dnsInput.value
                    }
                  });
                  const v = res.validation;
                  clear(previewBox);
                  previewBox.append(
                    statusBadge(v.status, tone(v.status)),
                    ...(v.errors || []).map((e) => el('div', { class: 'field-hint', style: 'color:var(--danger)', text: e })),
                    ...(v.warnings || []).map((w) => el('div', { class: 'field-hint', text: w })),
                    el('pre', { class: 'log-viewer', text: v.preview?.netplan_yaml || '' })
                  );
                } catch (err) {
                  showToast('Netplan validation failed', err.message, 'error');
                }
              }
            }),
            el('button', {
              id: 'srv-net-propose-btn',
              type: 'button',
              class: 'btn btn-primary btn-sm',
              text: 'Propose Staged Netplan Change',
              onClick: async () => {
                try {
                  const res = await apiRequest('/api/mgmt/v1/server/network/propose', {
                    method: 'POST',
                    body: {
                      iface: ifaceInput.value,
                      mode: modeSelect.value,
                      ip_cidr: ipInput.value,
                      gateway: gwInput.value,
                      dns_servers: dnsInput.value
                    }
                  });
                  showToast('Netplan proposal queued', `${res.proposal.proposal_id} awaiting approval.`);
                  await loadAll();
                  setTab('approvals');
                } catch (err) {
                  showToast('Proposal blocked', err.message, 'error');
                }
              }
            })
          ]),
          previewBox
        ])
      );
    } else if (activeTab === 'mqtt') {
      const mqtt = inventory.mqtt || {};
      const hostInput = el('input', { id: 'srv-mqtt-host', class: 'input', type: 'text', value: mqtt.bind_ip || '127.0.0.1' });
      const portInput = el('input', { id: 'srv-mqtt-port', class: 'input', type: 'number', value: String(mqtt.port || 1883) });
      const userInput = el('input', { id: 'srv-mqtt-user', class: 'input', type: 'text', value: mqtt.username || 'lci_backend' });
      const probeBox = el('div', { class: 'stack', id: 'srv-mqtt-probe-box' });

      tabBody.appendChild(
        el('section', { class: 'card stack' }, [
          el('div', { class: 'card-head' }, [
            el('h2', { class: 'card-title', text: 'MQTT Broker Configuration & Connectivity' }),
            statusBadge(mqtt.probe?.ok ? `REACHABLE (${mqtt.probe.latency_ms}ms)` : 'UNREACHABLE', mqtt.probe?.ok ? 'ok' : 'warn')
          ]),
          el('div', { class: 'kpi-grid' }, [
            el('div', { class: 'field' }, [el('label', { for: 'srv-mqtt-host', text: 'Bind / Broker IPv4' }), hostInput]),
            el('div', { class: 'field' }, [el('label', { for: 'srv-mqtt-port', text: 'Broker Port' }), portInput]),
            el('div', { class: 'field' }, [el('label', { for: 'srv-mqtt-user', text: 'Backend Username' }), userInput])
          ]),
          el('div', { class: 'row-wrap' }, [
            el('button', {
              id: 'srv-mqtt-test-btn',
              type: 'button',
              class: 'btn btn-sm',
              text: 'Test Broker Connection',
              onClick: async () => {
                try {
                  const res = await apiRequest('/api/mgmt/v1/server/mqtt/test', {
                    method: 'POST',
                    body: { host: hostInput.value, port: Number(portInput.value) }
                  });
                  clear(probeBox);
                  probeBox.appendChild(
                    statusBadge(
                      res.probe.ok ? `CONNECTED (${res.probe.latency_ms}ms)` : `FAILED: ${res.probe.error}`,
                      res.probe.ok ? 'ok' : 'danger'
                    )
                  );
                } catch (err) {
                  showToast('MQTT test failed', err.message, 'error');
                }
              }
            }),
            el('button', {
              id: 'srv-mqtt-propose-btn',
              type: 'button',
              class: 'btn btn-primary btn-sm',
              text: 'Propose MQTT Config Change',
              onClick: async () => {
                try {
                  const res = await apiRequest('/api/mgmt/v1/server/mqtt/propose', {
                    method: 'POST',
                    body: { bind_ip: hostInput.value, port: Number(portInput.value), username: userInput.value }
                  });
                  showToast('MQTT proposal created', res.proposal.proposal_id);
                  await loadAll();
                  setTab('approvals');
                } catch (err) {
                  showToast('MQTT proposal rejected', err.message, 'error');
                }
              }
            })
          ]),
          probeBox
        ])
      );
    } else if (activeTab === 'tls') {
      const certRows = (inventory.certificates || []).map((c) =>
        el('tr', {}, [
          el('td', { class: 'mono', text: c.label }),
          el('td', { class: 'mono', text: c.subject || c.error || '—' }),
          el('td', { class: 'mono', text: c.valid_to || '—' }),
          el('td', {}, [
            statusBadge(
              c.ok ? (c.expired ? 'EXPIRED' : `${c.days_remaining}d left`) : 'MISSING',
              c.ok && !c.expired ? 'ok' : 'danger'
            )
          ])
        ])
      );

      const targetSel = el('select', { id: 'srv-tls-target', class: 'input' }, [
        el('option', { value: 'management', text: 'Management Console HTTPS (:9443)' }),
        el('option', { value: 'dashboard', text: 'Dashboard HTTPS (:443)' })
      ]);
      const certArea = el('textarea', { id: 'srv-tls-cert', class: 'input mono', rows: '4', placeholder: '-----BEGIN CERTIFICATE-----' });
      const keyArea = el('textarea', { id: 'srv-tls-key', class: 'input mono', rows: '4', placeholder: '-----BEGIN PRIVATE KEY----- (never logged or returned)' });
      const tlsPreview = el('div', { class: 'stack', id: 'srv-tls-preview' });

      tabBody.append(
        el('section', { class: 'card stack' }, [
          el('div', { class: 'card-head' }, [
            el('h2', { class: 'card-title', text: 'Active HTTPS Certificate Inventory' }),
            statusBadge(`${certRows.length} CERTS`, 'info')
          ]),
          el('div', { class: 'table-wrap' }, [
            el('table', { class: 'mgmt-table' }, [
              el('thead', {}, [el('tr', {}, [el('th', { text: 'Certificate' }), el('th', { text: 'Subject' }), el('th', { text: 'Expires' }), el('th', { text: 'Validity' })])]),
              el('tbody', {}, certRows)
            ])
          ])
        ]),
        el('section', { class: 'card stack' }, [
          el('h2', { class: 'card-title', text: 'Custom Certificate & Key Import (Validated + Approval Gated)' }),
          el('div', { class: 'field' }, [el('label', { for: 'srv-tls-target', text: 'Target Service' }), targetSel]),
          el('div', { class: 'field' }, [el('label', { for: 'srv-tls-cert', text: 'Certificate PEM' }), certArea]),
          el('div', { class: 'field' }, [el('label', { for: 'srv-tls-key', text: 'Private Key PEM' }), keyArea]),
          el('div', { class: 'row-wrap' }, [
            el('button', {
              id: 'srv-tls-validate-btn',
              type: 'button',
              class: 'btn btn-sm',
              text: 'Validate Cert / Key Match',
              onClick: async () => {
                try {
                  const res = await apiRequest('/api/mgmt/v1/server/tls/validate', {
                    method: 'POST',
                    body: { target: targetSel.value, cert_pem: certArea.value, key_pem: keyArea.value }
                  });
                  const v = res.validation;
                  clear(tlsPreview);
                  tlsPreview.append(
                    statusBadge(v.status, tone(v.status)),
                    ...(v.errors || []).map((e) => el('div', { class: 'field-hint', style: 'color:var(--danger)', text: e })),
                    v.cert_info ? el('div', { class: 'field-hint mono', text: `Subject: ${v.cert_info.subject} · Expires: ${v.cert_info.valid_to}` }) : null
                  );
                } catch (err) {
                  showToast('TLS validation failed', err.message, 'error');
                }
              }
            }),
            el('button', {
              id: 'srv-tls-propose-btn',
              type: 'button',
              class: 'btn btn-primary btn-sm',
              text: 'Propose TLS Replacement',
              onClick: async () => {
                try {
                  const res = await apiRequest('/api/mgmt/v1/server/tls/propose', {
                    method: 'POST',
                    body: { target: targetSel.value, cert_pem: certArea.value, key_pem: keyArea.value }
                  });
                  certArea.value = '';
                  keyArea.value = '';
                  showToast('TLS proposal queued', res.proposal.proposal_id);
                  await loadAll();
                  setTab('approvals');
                } catch (err) {
                  showToast('TLS proposal rejected', err.message, 'error');
                }
              }
            })
          ]),
          tlsPreview
        ])
      );
    } else if (activeTab === 'access') {
      const acc = inventory.access || {};
      const fw = acc.firewall || {};
      tabBody.appendChild(
        el('section', { class: 'card stack' }, [
          el('div', { class: 'card-head' }, [
            el('h2', { class: 'card-title', text: 'Management Access & Firewall Exposure' }),
            statusBadge(acc.access_mode || 'LOCAL_ONLY', acc.access_mode === 'LOCAL_ONLY' ? 'ok' : 'warn')
          ]),
          el('div', { class: 'row-wrap' }, [
            statusBadge(`UFW: ${fw.ufw_active ? 'ACTIVE' : 'INACTIVE'}`, fw.ufw_active ? 'ok' : 'warn'),
            statusBadge(`Port: ${acc.mgmt_port || 9443}`, 'info'),
            el('span', { class: 'mono field-hint', text: `URLs: ${(acc.urls || []).join(', ') || '—'}` })
          ]),
          ...(acc.exposure_warnings || []).length
            ? (acc.exposure_warnings || []).map((w) => el('div', { class: 'field-hint', style: 'color:var(--warn)', text: `WARNING: ${w}` }))
            : [el('p', { class: 'field-hint', text: 'No unintended public exposure detected. Default posture remains LOCAL_ONLY unless explicitly changed.' })],
          navigate
            ? el('div', { class: 'row-wrap' }, [
                el('button', {
                  type: 'button',
                  class: 'btn btn-primary btn-sm',
                  text: 'Open Transactional Network & Access Controls',
                  onClick: () => navigate('/network')
                }),
                el('button', {
                  type: 'button',
                  class: 'btn btn-sm',
                  text: 'Edit Application .env Settings',
                  onClick: () => navigate('/settings')
                })
              ])
            : null
        ])
      );
    } else if (activeTab === 'approvals') {
      const propRows = proposals.map((p) =>
        el('tr', {}, [
          el('td', { class: 'mono', text: p.proposal_id }),
          el('td', { class: 'mono', text: p.domain }),
          el('td', { text: p.title }),
          el('td', {}, [statusBadge(p.status, tone(p.status))]),
          el('td', {}, [
            p.status === 'PENDING_APPROVAL'
              ? el('div', { class: 'row-wrap' }, [
                  el('button', {
                    type: 'button',
                    class: 'btn btn-primary btn-sm',
                    text: 'Approve',
                    onClick: async () => {
                      try {
                        await apiRequest(`/api/mgmt/v1/server/proposals/${encodeURIComponent(p.proposal_id)}/approve`, { method: 'POST' });
                        showToast('Configuration approved & applied', p.proposal_id);
                        await loadAll();
                      } catch (err) {
                        showToast('Apply failed', err.message, 'error');
                        await loadAll();
                      }
                    }
                  }),
                  el('button', {
                    type: 'button',
                    class: 'btn btn-danger btn-sm',
                    text: 'Reject',
                    onClick: async () => {
                      try {
                        await apiRequest(`/api/mgmt/v1/server/proposals/${encodeURIComponent(p.proposal_id)}/reject`, {
                          method: 'POST',
                          body: { reason: 'Rejected via Server Configuration Console' }
                        });
                        showToast('Proposal rejected', p.proposal_id, 'warn');
                        await loadAll();
                      } catch (err) {
                        showToast('Reject failed', err.message, 'error');
                      }
                    }
                  })
                ])
              : el('span', { class: 'field-hint', text: p.approved_by || p.rejected_by || '—' })
          ])
        ])
      );

      const histRows = history.map((h) =>
        el('tr', {}, [
          el('td', { class: 'mono', text: h.snapshot_id }),
          el('td', { class: 'mono', text: h.domain }),
          el('td', { text: h.summary }),
          el('td', {}, [statusBadge(h.rolled_back_at ? 'ROLLED_BACK' : h.action, tone(h.rolled_back_at ? 'ROLLED_BACK' : h.action))]),
          el('td', {}, [
            h.rollback_supported && !h.rolled_back_at
              ? el('button', {
                  type: 'button',
                  class: 'btn btn-sm',
                  text: 'Rollback',
                  onClick: async () => {
                    if (!window.confirm(`Roll back ${h.domain} snapshot ${h.snapshot_id}?`)) return;
                    try {
                      await apiRequest(`/api/mgmt/v1/server/history/${encodeURIComponent(h.snapshot_id)}/rollback`, { method: 'POST' });
                      showToast('Snapshot rolled back', h.snapshot_id, 'warn');
                      await loadAll();
                    } catch (err) {
                      showToast('Rollback failed', err.message, 'error');
                    }
                  }
                })
              : el('span', { class: 'field-hint', text: '—' })
          ])
        ])
      );

      tabBody.append(
        el('section', { class: 'card stack' }, [
          el('div', { class: 'card-head' }, [
            el('h2', { class: 'card-title', text: 'Pending & Recent Configuration Proposals' }),
            statusBadge(`${proposals.length} PROPOSALS`, 'info')
          ]),
          el('div', { class: 'table-wrap' }, [
            el('table', { class: 'mgmt-table' }, [
              el('thead', {}, [el('tr', {}, [el('th', { text: 'Proposal ID' }), el('th', { text: 'Domain' }), el('th', { text: 'Summary' }), el('th', { text: 'Status' }), el('th', { text: 'Action' })])]),
              el('tbody', {}, propRows.length ? propRows : [el('tr', {}, [el('td', { colspan: '5', text: 'No configuration proposals submitted yet.' })])])
            ])
          ])
        ]),
        el('section', { class: 'card stack' }, [
          el('div', { class: 'card-head' }, [
            el('h2', { class: 'card-title', text: 'Configuration Version History & Rollback' }),
            statusBadge(`${history.length} SNAPSHOTS`, 'info')
          ]),
          el('div', { class: 'table-wrap' }, [
            el('table', { class: 'mgmt-table' }, [
              el('thead', {}, [el('tr', {}, [el('th', { text: 'Snapshot ID' }), el('th', { text: 'Domain' }), el('th', { text: 'Summary' }), el('th', { text: 'State' }), el('th', { text: 'Recovery' })])]),
              el('tbody', {}, histRows.length ? histRows : [el('tr', {}, [el('td', { colspan: '5', text: 'No configuration changes recorded yet.' })])])
            ])
          ])
        ])
      );
    }
  }

  async function loadAll() {
    try {
      const [invRes, propRes, histRes] = await Promise.all([
        apiRequest('/api/mgmt/v1/server/inventory'),
        apiRequest('/api/mgmt/v1/server/proposals?limit=50'),
        apiRequest('/api/mgmt/v1/server/history?limit=50')
      ]);
      inventory = invRes.inventory;
      proposals = propRes.proposals || [];
      history = histRes.history || [];
      renderTabs();
      renderContent();
    } catch (err) {
      clear(tabBody);
      tabBody.appendChild(el('div', { class: 'card', role: 'alert', text: err.message }));
    }
  }

  root.append(
    el('div', { class: 'page-header' }, [
      el('div', {}, [
        el('h1', { class: 'page-title', text: 'Server Configuration & Access Management' }),
        el('p', { class: 'page-sub', text: 'Inspect, validate, preview, approve, and roll back host identity, Netplan networking, MQTT, TLS certificates, and access posture.' })
      ]),
      el('button', { type: 'button', class: 'btn btn-sm', text: 'Refresh', onClick: () => loadAll() })
    ]),
    tabBar,
    tabBody
  );

  renderTabs();
  loadAll();
  return root;
}
