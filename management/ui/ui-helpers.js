// Shared DOM, Formatting, API Client, Confirmation Modal & SSE Task Progress Helpers
export const mgmtState = {
  authenticated: false,
  user: null,
  csrfToken: '',
  accessMode: 'LOCAL_ONLY',
  pendingNetworkTx: null,
  theme: localStorage.getItem('lci_mgmt_theme') || 'dark'
};

document.documentElement.setAttribute('data-theme', mgmtState.theme);

export function toggleMgmtTheme() {
  mgmtState.theme = mgmtState.theme === 'dark' ? 'light' : 'dark';
  localStorage.setItem('lci_mgmt_theme', mgmtState.theme);
  document.documentElement.setAttribute('data-theme', mgmtState.theme);
}

export function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'text') {
      node.textContent = String(v);
    } else if (k === 'class') {
      node.className = String(v);
    } else if (k.startsWith('on') && typeof v === 'function') {
      node.addEventListener(k.slice(2).toLowerCase(), v);
    } else if (v === true) {
      node.setAttribute(k, '');
    } else {
      node.setAttribute(k, String(v));
    }
  }
  for (const child of Array.isArray(children) ? children : [children]) {
    if (child === null || child === undefined || child === false) continue;
    node.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
  }
  return node;
}

export function clear(node) {
  while (node.firstChild) node.removeChild(node.firstChild);
}

export function svgIcon(id, size = 16) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(ns, 'use');
  use.setAttribute('href', `#${id}`);
  svg.appendChild(use);
  return svg;
}

export function statusBadge(label, variant = 'muted') {
  return el('span', { class: `badge badge-${variant}`, text: label });
}

export function formatBytes(bytes) {
  const n = Number(bytes || 0);
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KiB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MiB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GiB`;
}

export function formatDuration(sec) {
  const s = Math.max(0, Math.floor(Number(sec || 0)));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d}d ${h}h ${m}m`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m ${s % 60}s`;
}

export function formatTime(isoOrMs) {
  if (!isoOrMs) return '—';
  const d = new Date(isoOrMs);
  return Number.isNaN(d.getTime()) ? String(isoOrMs) : d.toLocaleString();
}

export async function apiRequest(path, { method = 'GET', body = undefined } = {}) {
  const headers = { Accept: 'application/json' };
  const upper = method.toUpperCase();
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  if (upper !== 'GET' && upper !== 'HEAD' && mgmtState.csrfToken) {
    headers['X-Mgmt-CSRF'] = mgmtState.csrfToken;
  }
  const res = await fetch(path, {
    method: upper,
    headers,
    credentials: 'same-origin',
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.message || data.error || `HTTP ${res.status}`);
    err.status = res.status;
    err.code = data.error;
    err.data = data;
    throw err;
  }
  return data;
}

export function showToast(title, message = '', tone = 'ok') {
  const host = document.getElementById('mgmt-toast-host');
  if (!host) return;
  const cls = tone === 'error' ? 'toast toast-error' : tone === 'warn' ? 'toast toast-warn' : 'toast';
  const item = el('div', { class: cls, role: 'status' }, [
    el('div', { style: 'font-weight:600;font-size:13px', text: title }),
    message ? el('div', { style: 'font-size:12px;color:var(--text-secondary);margin-top:2px', text: message }) : null
  ]);
  host.appendChild(item);
  setTimeout(() => item.remove(), 4600);
}

export function openModal({ title, bodyNode, actions = [] }) {
  const existing = document.getElementById('mgmt-modal-backdrop');
  if (existing) existing.remove();

  const close = () => {
    const b = document.getElementById('mgmt-modal-backdrop');
    if (b) b.remove();
  };

  const backdrop = el(
    'div',
    { id: 'mgmt-modal-backdrop', class: 'modal-backdrop', role: 'dialog', 'aria-modal': 'true' },
    [
      el('div', { class: 'modal-panel stack' }, [
        el('div', { class: 'row-wrap', style: 'justify-content:space-between' }, [
          el('h2', { class: 'card-title', text: title }),
          el('button', { type: 'button', class: 'btn-icon', title: 'Close dialog', 'aria-label': 'Close dialog', onClick: close }, [
            svgIcon('m-close', 16)
          ])
        ]),
        bodyNode,
        actions.length > 0 ? el('div', { class: 'row-wrap', style: 'justify-content:flex-end' }, actions) : null
      ])
    ]
  );
  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) close();
  });
  document.body.appendChild(backdrop);
  return { close };
}

export function openTaskProgressModal(initialTask, { onFinished = null } = {}) {
  const pctLabel = el('span', { class: 'mono', text: `${initialTask.progress_pct || 0}%` });
  const statusEl = statusBadge(initialTask.status || 'QUEUED', 'info');
  const fill = el('div', { class: 'meter-fill', style: `width:${initialTask.progress_pct || 5}%` });
  const logBox = el('div', { class: 'log-viewer', style: 'max-height:260px' });
  const closeBtn = el('button', { type: 'button', class: 'btn btn-primary', text: 'Close', disabled: true });

  const renderSteps = (steps = []) => {
    logBox.textContent = steps.length
      ? steps.map((s) => `[${s.ts}] ${s.message}`).join('\n')
      : 'Waiting for task worker...';
    logBox.scrollTop = logBox.scrollHeight;
  };
  renderSteps(initialTask.steps || []);

  const modal = openModal({
    title: initialTask.title || `Task ${initialTask.task_id}`,
    bodyNode: el('div', { class: 'stack' }, [
      el('div', { class: 'row-wrap', style: 'justify-content:space-between' }, [
        el('span', { class: 'mono', style: 'font-size:12px;color:var(--text-muted)', text: initialTask.task_id }),
        el('div', { class: 'row-wrap' }, [statusEl, pctLabel])
      ]),
      el('div', { class: 'meter-track' }, [fill]),
      logBox
    ]),
    actions: [closeBtn]
  });

  const es = new EventSource(`/api/mgmt/v1/tasks/${encodeURIComponent(initialTask.task_id)}/stream`);
  const stepsAccum = [...(initialTask.steps || [])];

  const finish = (task) => {
    es.close();
    closeBtn.disabled = false;
    closeBtn.onclick = () => {
      modal.close();
      if (typeof onFinished === 'function') onFinished(task);
    };
    const ok = task.status === 'SUCCEEDED';
    statusEl.className = `badge badge-${ok ? 'ok' : 'danger'}`;
    statusEl.textContent = task.status;
    pctLabel.textContent = `${task.progress_pct ?? 100}%`;
    fill.style.width = '100%';
    renderSteps(task.steps || stepsAccum);
  };

  es.onmessage = (e) => {
    try {
      const msg = JSON.parse(e.data);
      if (msg.type === 'init' && msg.task) {
        stepsAccum.splice(0, stepsAccum.length, ...(msg.task.steps || []));
        renderSteps(stepsAccum);
        if (['SUCCEEDED', 'FAILED', 'ROLLED_BACK'].includes(msg.task.status)) {
          finish(msg.task);
        }
      } else if (msg.type === 'step') {
        stepsAccum.push(msg.entry);
        pctLabel.textContent = `${msg.progress_pct || 0}%`;
        fill.style.width = `${msg.progress_pct || 10}%`;
        renderSteps(stepsAccum);
      } else if (msg.type === 'done' && msg.task) {
        finish(msg.task);
      }
    } catch {
      // ignore malformed frame
    }
  };
  es.onerror = () => {
    es.close();
    closeBtn.disabled = false;
    closeBtn.onclick = () => {
      modal.close();
      if (typeof onFinished === 'function') onFinished(null);
    };
  };
}
