// Application Settings, Security & Audit Chain, Backup & Recovery, and Multi-Source Log Views
import {
  apiRequest,
  clear,
  el,
  formatBytes,
  formatTime,
  openModal,
  openTaskProgressModal,
  showToast,
  statusBadge,
  svgIcon
} from '../ui-helpers.js';

export function renderSettingsPage() {
  const root = el('div', { class: 'stack', id: 'mgmt-settings-page' });
  const body = el('div', { class: 'stack' });

  async function load() {
    clear(body);
    body.appendChild(el('div', { class: 'card', text: 'Loading validated LCI-SFM environment configuration...' }));
    try {
      const data = await apiRequest('/api/mgmt/v1/settings');
      clear(body);

      const draft = { ...(data.values || {}) };
      const secretInputs = {};
      const sectionMeta = [
        { key: 'frontend', title: 'Frontend & Reverse Proxy Configuration' },
        { key: 'backend', title: 'Backend Runtime & Command Timeouts' },
        { key: 'mqtt', title: 'Mosquitto MQTT Broker & Credentials' },
        { key: 'database', title: 'SQLite WAL Database Storage' },
        { key: 'security', title: 'Session, Cookie & Bootstrap Security' },
        { key: 'nodes', title: 'Edge Controller Seed Defaults (Notification & Node Slots)' }
      ];

      const impactBanner = el('div', { class: 'alert-banner alert-info', hidden: true });
      body.appendChild(impactBanner);

      for (const sec of sectionMeta) {
        const entries = Object.entries(data.schema || {}).filter(([, spec]) => spec.section === sec.key);
        if (!entries.length) continue;

        body.appendChild(
          el('section', { class: 'card stack' }, [
            el('h2', { class: 'card-title', text: sec.title }),
            el(
              'div',
              { class: 'grid-2' },
              entries.map(([envKey, spec]) => {
                if (spec.type === 'secret') {
                  const meta = data.secrets?.[envKey] || { configured: false, length: 0 };
                  const inp = el('input', {
                    class: 'input mono',
                    type: 'password',
                    placeholder: meta.configured ? `Configured (${meta.length} chars) — leave blank to keep` : 'Enter new 24+ char secret',
                    onInput: (e) => { secretInputs[envKey] = e.target.value; }
                  });
                  return el('div', { class: 'field' }, [
                    el('div', { class: 'row-wrap', style: 'justify-content:space-between' }, [
                      el('label', { class: 'field-label', text: `${spec.label} (${envKey})` }),
                      statusBadge(meta.configured ? 'CONFIGURED' : 'NOT SET', meta.configured ? 'ok' : 'warn')
                    ]),
                    inp
                  ]);
                }
                if (spec.type === 'readonly') {
                  return el('div', { class: 'field' }, [
                    el('label', { class: 'field-label', text: `${spec.label} (${envKey})` }),
                    el('input', { class: 'input mono', type: 'text', value: draft[envKey] || '/app/data/lci_sfm.db', disabled: true })
                  ]);
                }
                if (spec.type === 'boolean') {
                  return el('div', { class: 'field' }, [
                    el('label', { class: 'field-label', text: `${spec.label} (${envKey})` }),
                    el(
                      'select',
                      { class: 'input', onChange: (e) => { draft[envKey] = e.target.value; } },
                      ['true', 'false'].map((v) => el('option', { value: v, selected: String(draft[envKey]) === v, text: v }))
                    )
                  ]);
                }
                return el('div', { class: 'field' }, [
                  el('label', { class: 'field-label', text: `${spec.label} (${envKey})` }),
                  el('input', {
                    class: 'input mono',
                    type: 'text',
                    value: draft[envKey] ?? '',
                    onInput: (e) => { draft[envKey] = e.target.value; }
                  })
                ]);
              })
            )
          ])
        );
      }

      const collectPatch = () => {
        const out = {};
        for (const [k, spec] of Object.entries(data.schema || {})) {
          if (spec.type === 'readonly') continue;
          if (spec.type === 'secret') {
            if (secretInputs[k]) out[k] = secretInputs[k];
          } else if (draft[k] !== undefined) {
            out[k] = String(draft[k]);
          }
        }
        return out;
      };

      body.appendChild(
        el('div', { class: 'card row-wrap', style: 'justify-content:space-between' }, [
          el('button', {
            type: 'button',
            class: 'btn',
            text: 'Preview Impact',
            onClick: async () => {
              try {
                const v = await apiRequest('/api/mgmt/v1/settings/validate', {
                  method: 'POST',
                  body: { values: collectPatch() }
                });
                impactBanner.hidden = false;
                impactBanner.textContent = v.changed_keys.length
                  ? `Modified keys: ${v.changed_keys.join(', ')} · Containers to recreate: ${v.services_to_recreate.join(', ') || 'none'}`
                  : 'No configuration values changed.';
              } catch (err) {
                showToast('Validation error', err.message, 'error');
              }
            }
          }),
          el('button', {
            id: 'mgmt-save-settings-btn',
            type: 'button',
            class: 'btn btn-primary',
            text: 'Save & Selectively Apply Settings',
            onClick: async () => {
              try {
                const res = await apiRequest('/api/mgmt/v1/settings', {
                  method: 'PUT',
                  body: { values: collectPatch(), apply_runtime: true }
                });
                showToast(
                  res.updated ? 'Application settings applied' : 'No changes to save',
                  res.updated ? `Recreated: ${(res.services_recreated || []).join(', ') || 'none'}` : ''
                );
                load();
              } catch (err) {
                showToast('Settings apply failed', err.message, 'error');
              }
            }
          })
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
        el('h1', { class: 'page-title', text: 'Application Settings' }),
        el('p', { class: 'page-desc', text: 'Validated .env configuration with secret isolation, automatic snapshots, and selective container recreation.' })
      ]),
      el('button', { type: 'button', class: 'btn', onClick: load }, [svgIcon('m-refresh', 15), el('span', { text: 'Refresh' })])
    ])
  );
  root.appendChild(body);
  load();
  return root;
}

export function renderSecurityPage() {
  const root = el('div', { class: 'stack', id: 'mgmt-security-page' });
  const body = el('div', { class: 'stack' });

  async function load() {
    clear(body);
    body.appendChild(el('div', { class: 'card', text: 'Loading sessions, login history, and hash-chained audit trail...' }));
    try {
      const [sessData, loginData, auditData, netData] = await Promise.all([
        apiRequest('/api/mgmt/v1/security/sessions'),
        apiRequest('/api/mgmt/v1/security/login-events?limit=40'),
        apiRequest('/api/mgmt/v1/security/audit?limit=60'),
        apiRequest('/api/mgmt/v1/network/state')
      ]);
      clear(body);

      // Password Rotation + Access Policy Cards
      const curPass = el('input', { class: 'input', type: 'password', placeholder: 'Current password' });
      const nextPass = el('input', { class: 'input', type: 'password', placeholder: 'New strong password (14+ chars)' });
      const cidrsPolicyIn = el('input', {
        id: 'sec-allowed-cidrs',
        class: 'input mono',
        type: 'text',
        value: (netData?.management?.allowed_cidrs || ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16']).join(', ')
      });
      const idleMinIn = el('input', { id: 'sec-idle-min', class: 'input', type: 'number', min: 1, max: 1440, value: 30 });
      const absMinIn = el('input', { id: 'sec-abs-min', class: 'input', type: 'number', min: 5, max: 10080, value: 480 });

      body.appendChild(
        el('div', { class: 'grid-2' }, [
          el('section', { class: 'card stack' }, [
            el('h2', { class: 'card-title', text: 'Management Administrator Credential Rotation' }),
            el('div', { class: 'field' }, [el('label', { class: 'field-label', text: 'Current Password' }), curPass]),
            el('div', { class: 'field' }, [el('label', { class: 'field-label', text: 'New Password' }), nextPass]),
            el('div', { class: 'row-wrap' }, [
              el('button', {
                type: 'button',
                class: 'btn btn-primary btn-sm',
                text: 'Rotate Management Password',
                onClick: async () => {
                  try {
                    const r = await apiRequest('/api/mgmt/v1/auth/password', {
                      method: 'POST',
                      body: { currentPassword: curPass.value, newPassword: nextPass.value }
                    });
                    curPass.value = '';
                    nextPass.value = '';
                    showToast('Password updated', `Revoked ${r.other_sessions_revoked} other session(s).`);
                    load();
                  } catch (err) {
                    showToast('Rotation failed', err.message, 'error');
                  }
                }
              })
            ])
          ]),
          el('section', { class: 'card stack' }, [
            el('h2', { class: 'card-title', text: 'Access & Session Policy' }),
            el('div', { class: 'field' }, [
              el('label', { class: 'field-label', for: 'sec-allowed-cidrs', text: 'Allowed LAN Source CIDRs' }),
              cidrsPolicyIn
            ]),
            el('div', { class: 'grid-2' }, [
              el('div', { class: 'field' }, [el('label', { class: 'field-label', for: 'sec-idle-min', text: 'Idle Timeout (min)' }), idleMinIn]),
              el('div', { class: 'field' }, [el('label', { class: 'field-label', for: 'sec-abs-min', text: 'Max Session (min)' }), absMinIn])
            ]),
            el('div', { class: 'row-wrap' }, [
              el('button', {
                id: 'sec-save-policy-btn',
                type: 'button',
                class: 'btn btn-primary btn-sm',
                text: 'Save Access Policy',
                onClick: async () => {
                  try {
                    await apiRequest('/api/mgmt/v1/security/policy', {
                      method: 'PUT',
                      body: {
                        allowed_cidrs: cidrsPolicyIn.value.split(',').map((s) => s.trim()).filter(Boolean),
                        session_idle_ttl_ms: Number(idleMinIn.value) * 60000,
                        session_absolute_ttl_ms: Number(absMinIn.value) * 60000
                      }
                    });
                    showToast('Security policy saved', 'Allowed CIDRs and session TTLs updated.');
                    load();
                  } catch (err) {
                    showToast('Policy update failed', err.message, 'error');
                  }
                }
              })
            ])
          ])
        ])
      );

      // Active Sessions + Failed Login Monitoring
      body.appendChild(
        el('div', { class: 'grid-2' }, [
          el('section', { class: 'card stack' }, [
            el('h2', { class: 'card-title', text: `Active Management Sessions (${(sessData.sessions || []).length})` }),
            el('div', { class: 'table-wrap' }, [
              el('table', { class: 'mgmt-table' }, [
                el('thead', {}, [el('tr', {}, [el('th', { text: 'Admin / IP' }), el('th', { text: 'Last Seen' }), el('th', { text: 'Action' })])]),
                el('tbody', {},
                  (sessData.sessions || []).map((s) =>
                    el('tr', {}, [
                      el('td', {}, [
                        el('div', { class: 'row-wrap' }, [
                          el('strong', { text: s.username }),
                          s.current ? statusBadge('CURRENT', 'ok') : null
                        ]),
                        el('div', { class: 'mono field-hint', text: s.ip_address })
                      ]),
                      el('td', { text: formatTime(s.last_seen_at_ms) }),
                      el('td', {}, [
                        !s.current
                          ? el('button', {
                              type: 'button',
                              class: 'btn btn-danger btn-sm',
                              text: 'Revoke',
                              onClick: async () => {
                                await apiRequest(`/api/mgmt/v1/security/sessions/${encodeURIComponent(s.session_id)}`, { method: 'DELETE' });
                                load();
                              }
                            })
                          : el('span', { class: 'field-hint', text: 'Active' })
                      ])
                    ])
                  )
                )
              ])
            ])
          ]),
          el('section', { class: 'card stack' }, [
            el('div', { class: 'card-head' }, [
              el('h2', { class: 'card-title', text: 'Sign-In & Lockout Monitor' }),
              statusBadge(`Lockout: ${loginData.lockout_policy?.threshold || 5} fails / ${loginData.lockout_policy?.window_minutes || 10}m`, 'info')
            ]),
            el('div', { class: 'table-wrap' }, [
              el('table', { class: 'mgmt-table' }, [
                el('thead', {}, [el('tr', {}, [el('th', { text: 'Time' }), el('th', { text: 'User / IP' }), el('th', { text: 'Outcome' })])]),
                el('tbody', {},
                  (loginData.events || []).slice(0, 10).map((ev) =>
                    el('tr', {}, [
                      el('td', { text: formatTime(ev.timestamp_ms) }),
                      el('td', { class: 'mono', text: `${ev.username} @ ${ev.ip_address}` }),
                      el('td', {}, [
                        statusBadge(ev.outcome, ev.outcome === 'SUCCESS' ? 'ok' : 'danger')
                      ])
                    ])
                  )
                )
              ])
            ])
          ])
        ])
      );

      // Tamper-Evident Audit Chain
      const chain = auditData.chain_integrity || { ok: false };
      body.appendChild(
        el('section', { class: 'card stack' }, [
          el('div', { class: 'card-head' }, [
            el('h2', { class: 'card-title', text: 'Tamper-Evident Administrative Audit Trail' }),
            statusBadge(
              chain.ok ? `SHA-256 CHAIN VERIFIED (${chain.checked} entries)` : 'CHAIN BROKEN',
              chain.ok ? 'ok' : 'danger'
            )
          ]),
          el('div', { class: 'table-wrap' }, [
            el('table', { class: 'mgmt-table' }, [
              el('thead', {}, [
                el('tr', {}, [
                  el('th', { text: 'Timestamp' }),
                  el('th', { text: 'Actor' }),
                  el('th', { text: 'Action' }),
                  el('th', { text: 'Target' }),
                  el('th', { text: 'Outcome' })
                ])
              ]),
              el('tbody', {},
                (auditData.entries || []).slice(0, 25).map((a) =>
                  el('tr', {}, [
                    el('td', { class: 'mono', text: formatTime(a.timestamp) }),
                    el('td', { class: 'mono', text: `${a.actor} (${a.ip_address || 'local'})` }),
                    el('td', { class: 'mono', text: a.action }),
                    el('td', { class: 'mono', text: a.target || '—' }),
                    el('td', {}, [statusBadge(a.outcome, a.outcome === 'SUCCESS' ? 'ok' : a.outcome === 'ROLLBACK' ? 'warn' : 'danger')])
                  ])
                )
              )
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
        el('h1', { class: 'page-title', text: 'Security, Sessions & Audit Integrity' }),
        el('p', { class: 'page-desc', text: 'Manage active administrator sessions, monitor failed sign-ins, and inspect the hash-chained audit ledger.' })
      ]),
      el('button', { type: 'button', class: 'btn', onClick: load }, [svgIcon('m-refresh', 15), el('span', { text: 'Refresh' })])
    ])
  );
  root.appendChild(body);
  load();
  return root;
}

export function renderBackupsPage() {
  const root = el('div', { class: 'stack', id: 'mgmt-backups-page' });
  const body = el('div', { class: 'stack' });

  async function triggerBackup(kind) {
    try {
      const res = await apiRequest('/api/mgmt/v1/backups', {
        method: 'POST',
        body: { kind, notes: `Created from Management Console (${kind})` }
      });
      openTaskProgressModal(res.task, { onFinished: load });
    } catch (err) {
      showToast('Backup failed to start', err.message, 'error');
    }
  }

  function promptRestore(b) {
    const confirmIn = el('input', { class: 'input mono', type: 'text', placeholder: b.backup_id });
    const modal = openModal({
      title: `Restore Backup: ${b.backup_id}`,
      bodyNode: el('div', { class: 'stack' }, [
        el('div', {
          class: 'alert-banner alert-warn',
          text: 'Guided Restore verifies SHA-256 and SQLite integrity first, saves an automatic pre-restore snapshot, stops affected services cleanly, restores data, and restarts.'
        }),
        el('div', { class: 'field' }, [
          el('label', { class: 'field-label', text: `Type "${b.backup_id}" to authorize restore:` }),
          confirmIn
        ])
      ]),
      actions: [
        el('button', {
          type: 'button',
          class: 'btn btn-danger',
          text: 'Verify & Restore Now',
          onClick: async () => {
            try {
              const res = await apiRequest(`/api/mgmt/v1/backups/${encodeURIComponent(b.backup_id)}/restore`, {
                method: 'POST',
                body: { confirm: confirmIn.value.trim() }
              });
              modal.close();
              openTaskProgressModal(res.task, { onFinished: load });
            } catch (err) {
              showToast('Restore rejected', err.message, 'error');
            }
          }
        })
      ]
    });
  }

  async function load() {
    clear(body);
    body.appendChild(el('div', { class: 'card', text: 'Scanning verified backup archives...' }));
    try {
      const data = await apiRequest('/api/mgmt/v1/backups');
      clear(body);

      body.appendChild(
        el('section', { class: 'card row-wrap', style: 'justify-content:space-between' }, [
          el('div', {}, [
            el('h2', { class: 'card-title', text: 'Create Verified Snapshot' }),
            el('p', { class: 'field-hint', text: 'SQLite hot backups use VACUUM INTO + PRAGMA integrity_check without interrupting live operations.' })
          ]),
          el('div', { class: 'row-wrap' }, [
            el('button', { id: 'btn-backup-full', type: 'button', class: 'btn btn-primary btn-sm', text: '+ Full Backup (DB + Config)', onClick: () => triggerBackup('FULL') }),
            el('button', { id: 'btn-backup-sqlite', type: 'button', class: 'btn btn-sm', text: '+ SQLite Backup', onClick: () => triggerBackup('SQLITE') }),
            el('button', { id: 'btn-backup-config', type: 'button', class: 'btn btn-sm', text: '+ Configuration Backup', onClick: () => triggerBackup('CONFIG') })
          ])
        ])
      );

      body.appendChild(
        el('section', { class: 'card stack' }, [
          el('h2', { class: 'card-title', text: `Backup & Recovery Catalog (${(data.backups || []).length})` }),
          el('div', { class: 'table-wrap' }, [
            el('table', { class: 'mgmt-table' }, [
              el('thead', {}, [
                el('tr', {}, [
                  el('th', { text: 'Backup Archive' }),
                  el('th', { text: 'Kind' }),
                  el('th', { text: 'Size' }),
                  el('th', { text: 'Integrity' }),
                  el('th', { text: 'Created' }),
                  el('th', { text: 'Actions' })
                ])
              ]),
              el('tbody', {},
                (data.backups || []).map((b) =>
                  el('tr', {}, [
                    el('td', { class: 'mono', text: b.backup_id }),
                    el('td', {}, [statusBadge(b.kind, 'info')]),
                    el('td', { text: formatBytes(b.size_bytes) }),
                    el('td', {}, [
                      statusBadge(b.verified ? 'VERIFIED' : 'UNVERIFIED', b.verified ? 'ok' : 'muted')
                    ]),
                    el('td', { text: formatTime(b.created_at) }),
                    el('td', {}, [
                      el('div', { class: 'row-wrap' }, [
                        el('button', {
                          type: 'button',
                          class: 'btn btn-sm',
                          text: 'Verify',
                          onClick: async () => {
                            try {
                              const v = await apiRequest(`/api/mgmt/v1/backups/${encodeURIComponent(b.backup_id)}/verify`, { method: 'POST' });
                              showToast('Backup integrity verified', v.verification.detail);
                              load();
                            } catch (err) {
                              showToast('Verification failed', err.message, 'error');
                            }
                          }
                        }),
                        el('button', {
                          type: 'button',
                          class: 'btn btn-danger btn-sm',
                          text: 'Restore',
                          onClick: () => promptRestore(b)
                        })
                      ])
                    ])
                  ])
                )
              )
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
        el('h1', { class: 'page-title', text: 'Backup & Recovery' }),
        el('p', { class: 'page-desc', text: 'Create, verify, and restore Full, SQLite WAL, and Configuration snapshots with pre-restore safety protection.' })
      ]),
      el('button', { type: 'button', class: 'btn', onClick: load }, [svgIcon('m-refresh', 15), el('span', { text: 'Refresh' })])
    ])
  );
  root.appendChild(body);
  load();
  return root;
}

export function renderLogsPage() {
  const root = el('div', { class: 'stack', id: 'mgmt-logs-page' });
  const viewer = el('div', { class: 'log-viewer', text: 'Loading logs...' });
  let currentSource = 'agent';

  const sources = [
    { key: 'agent', label: 'Management Agent' },
    { key: 'priv-ops', label: 'Host Privileged Ops' },
    { key: 'backend', label: 'Application Backend' },
    { key: 'frontend', label: 'Nginx Frontend' },
    { key: 'mqtt', label: 'Mosquitto MQTT' },
    { key: 'audit', label: 'Admin Action History' }
  ];

  async function loadSource(src = currentSource) {
    currentSource = src;
    viewer.textContent = `Loading ${src} logs...`;
    try {
      const data = await apiRequest(`/api/mgmt/v1/logs/${encodeURIComponent(src)}?lines=200`);
      viewer.textContent = (data.lines || []).length
        ? data.lines.join('\n')
        : `No log entries recorded yet for "${src}".`;
      viewer.scrollTop = viewer.scrollHeight;
    } catch (err) {
      viewer.textContent = `Unable to fetch ${src} logs: ${err.message}`;
    }
  }

  const tabs = el(
    'div',
    { class: 'row-wrap' },
    sources.map((s) => {
      const btn = el('button', {
        type: 'button',
        class: `btn btn-sm${s.key === currentSource ? ' btn-primary' : ''}`,
        text: s.label,
        onClick: () => {
          Array.from(tabs.children).forEach((c) => c.classList.remove('btn-primary'));
          btn.classList.add('btn-primary');
          loadSource(s.key);
        }
      });
      return btn;
    })
  );

  root.appendChild(
    el('div', { class: 'page-head' }, [
      el('div', {}, [
        el('h1', { class: 'page-title', text: 'Multi-Source System & Audit Logs' }),
        el('p', { class: 'page-desc', text: 'Secret-redacted logs across the Management Agent, privileged host operations, Docker services, and admin audit history.' })
      ]),
      el('button', { type: 'button', class: 'btn', onClick: () => loadSource(currentSource) }, [
        svgIcon('m-refresh', 15),
        el('span', { text: 'Refresh' })
      ])
    ])
  );
  root.appendChild(el('div', { class: 'card stack' }, [tabs, viewer]));
  loadSource('agent');
  return root;
}
