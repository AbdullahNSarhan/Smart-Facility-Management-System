// LCI-SFM Independent Host Management Console SPA Router & Shell
import {
  apiRequest,
  clear,
  el,
  mgmtState,
  showToast,
  statusBadge,
  svgIcon,
  toggleMgmtTheme
} from './ui-helpers.js';
import {
  renderLoginView,
  renderOverviewPage,
  renderPasswordRotationGate
} from './pages/overviewAndWizard.js';
import { renderWizard14Page } from './pages/wizard14.js';
import { renderNetworkPage, renderServicesPage } from './pages/networkAndServices.js';
import {
  renderBackupsPage,
  renderLogsPage,
  renderSecurityPage,
  renderSettingsPage
} from './pages/settingsSecurityBackupsLogs.js';
import {
  renderComponentsPage,
  renderDeploymentsPage,
  renderMaintenancePage,
  renderNodesPage,
  renderProfilesPage,
  renderUpdatesPage
} from './pages/controlPlanePages.js';
import { renderServerConfigM3Page } from './pages/serverConfigPage.js';

const rootEl = document.getElementById('mgmt-root');
let txCountdownTimer = null;

const NAV_ITEMS = [
  { path: '/overview', label: 'Overview', icon: 'm-server' },
  { path: '/wizard', label: 'Installation Wizard', icon: 'm-wizard' },
  { path: '/server-config', label: 'Server Configuration', icon: 'm-settings' },
  { path: '/network', label: 'Network & Access', icon: 'm-network' },
  { path: '/security', label: 'Credentials & Security', icon: 'm-shield' },
  { path: '/deployments', label: 'Deployment Center', icon: 'm-wizard' },
  { path: '/profiles', label: 'Deployment Profiles', icon: 'm-services' },
  { path: '/components', label: 'Component Management', icon: 'm-services' },
  { path: '/nodes', label: 'End Node Management', icon: 'm-network' },
  { path: '/updates', label: 'Update Center', icon: 'm-refresh' },
  { path: '/backups', label: 'Backup & Recovery', icon: 'm-backup' },
  { path: '/logs', label: 'Logs & Audit', icon: 'm-logs' },
  { path: '/maintenance', label: 'Maintenance & Health', icon: 'm-server' }
];

function navigate(path, { replace = false } = {}) {
  if (replace) history.replaceState(null, '', path);
  else history.pushState(null, '', path);
  renderApp();
}

window.addEventListener('popstate', () => renderApp());

function renderPendingNetworkBanner(bannerHost) {
  clear(bannerHost);
  if (txCountdownTimer) {
    clearInterval(txCountdownTimer);
    txCountdownTimer = null;
  }
  const tx = mgmtState.pendingNetworkTx;
  if (!tx) return;

  const countdownSpan = el('strong', { text: `${tx.remaining_seconds}s` });
  const banner = el('div', { class: 'tx-confirm-banner', id: 'pending-network-tx-banner' }, [
    el('div', {}, [
      el('strong', { text: 'Transactional Network Change Pending Confirmation — ' }),
      el('span', { text: 'Auto-rollback in ' }),
      countdownSpan
    ]),
    el('div', { class: 'row-wrap' }, [
      el('button', {
        id: 'confirm-network-tx-btn',
        type: 'button',
        class: 'btn btn-primary btn-sm',
        text: 'Confirm & Keep Network Settings',
        onClick: async () => {
          try {
            await apiRequest('/api/mgmt/v1/network/confirm', { method: 'POST' });
            mgmtState.pendingNetworkTx = null;
            showToast('Network configuration confirmed', 'Rollback timer cancelled.');
            renderApp();
          } catch (err) {
            showToast('Confirmation failed', err.message, 'error');
          }
        }
      }),
      el('button', {
        id: 'rollback-network-tx-btn',
        type: 'button',
        class: 'btn btn-danger btn-sm',
        text: 'Revert Immediately',
        onClick: async () => {
          try {
            await apiRequest('/api/mgmt/v1/network/rollback', { method: 'POST' });
            mgmtState.pendingNetworkTx = null;
            showToast('Network rolled back', 'Restored previous verified configuration.', 'warn');
            renderApp();
          } catch (err) {
            showToast('Rollback error', err.message, 'error');
          }
        }
      })
    ])
  ]);
  bannerHost.appendChild(banner);

  txCountdownTimer = setInterval(() => {
    const rem = Math.max(0, Math.ceil((tx.expires_at_ms - Date.now()) / 1000));
    countdownSpan.textContent = `${rem}s`;
    if (rem <= 0) {
      clearInterval(txCountdownTimer);
      txCountdownTimer = null;
      mgmtState.pendingNetworkTx = null;
      setTimeout(() => renderApp(), 800);
    }
  }, 1000);
}

function renderShell(activePath, pageNode, bannerHost) {
  const shell = el('div', { class: 'mgmt-shell' });

  const sidebar = el('aside', { class: 'mgmt-sidebar' }, [
    el('div', { class: 'sidebar-brand' }, [
      el('span', { class: 'brand-badge' }, [svgIcon('m-server', 18)]),
      el('div', {}, [
        el('div', { class: 'brand-title', text: 'LCI-SFM' }),
        el('div', { class: 'brand-sub', text: 'Host Management' })
      ])
    ]),
    el(
      'nav',
      { class: 'sidebar-nav', 'aria-label': 'Management navigation' },
      NAV_ITEMS.map((item) =>
        el(
          'a',
          {
            href: item.path,
            class: `nav-item${activePath === item.path ? ' active' : ''}`,
            'aria-current': activePath === item.path ? 'page' : undefined,
            onClick: (e) => {
              e.preventDefault();
              shell.classList.remove('nav-open');
              navigate(item.path);
            }
          },
          [svgIcon(item.icon, 16), el('span', { text: item.label })]
        )
      )
    ),
    el('div', { class: 'sidebar-footer stack', style: 'gap:6px' }, [
      el('div', { class: 'row-wrap', style: 'justify-content:space-between' }, [
        el('span', { class: 'mono', text: mgmtState.user?.username || 'admin' }),
        statusBadge(mgmtState.accessMode || 'LOCAL_ONLY', 'info')
      ]),
      el('button', {
        id: 'mgmt-logout-btn',
        type: 'button',
        class: 'btn btn-sm',
        style: 'width:100%',
        text: 'Sign Out',
        onClick: async () => {
          await apiRequest('/api/mgmt/v1/auth/logout', { method: 'POST' }).catch(() => {});
          mgmtState.authenticated = false;
          mgmtState.user = null;
          mgmtState.csrfToken = '';
          navigate('/login', { replace: true });
        }
      })
    ])
  ]);

  const themeBtn = el(
    'button',
    {
      id: 'mgmt-theme-btn',
      type: 'button',
      class: 'btn-icon',
      title: 'Toggle Dark / Light theme',
      'aria-label': 'Toggle theme',
      onClick: () => {
        toggleMgmtTheme();
        themeBtn.replaceChildren(svgIcon(mgmtState.theme === 'dark' ? 'm-sun' : 'm-moon', 16));
      }
    },
    [svgIcon(mgmtState.theme === 'dark' ? 'm-sun' : 'm-moon', 16)]
  );

  const topbar = el('header', { class: 'mgmt-topbar' }, [
    el('div', { class: 'topbar-left' }, [
      el(
        'button',
        {
          type: 'button',
          class: 'btn-icon mobile-nav-btn',
          title: 'Toggle navigation',
          'aria-label': 'Toggle navigation',
          onClick: () => shell.classList.toggle('nav-open')
        },
        [svgIcon('m-menu', 17)]
      ),
      el('span', { class: 'mono field-hint', text: window.location.host })
    ]),
    el('div', { class: 'topbar-right' }, [
      statusBadge('HOST AGENT READY', 'ok'),
      themeBtn
    ])
  ]);

  const backdrop = el('div', {
    class: 'sidebar-backdrop',
    onClick: () => shell.classList.remove('nav-open')
  });

  const mainCol = el('div', { class: 'mgmt-main' }, [
    topbar,
    bannerHost,
    el('main', { class: 'mgmt-content' }, [pageNode])
  ]);

  shell.append(backdrop, sidebar, mainCol);
  return shell;
}

function renderApp() {
  clear(rootEl);
  const path = window.location.pathname;

  if (!mgmtState.authenticated) {
    rootEl.appendChild(
      renderLoginView({
        onAuthenticated: () => navigate('/overview', { replace: true })
      })
    );
    return;
  }

  if (mgmtState.user?.must_change_password) {
    rootEl.appendChild(
      renderPasswordRotationGate({
        onRotated: () => navigate('/overview', { replace: true })
      })
    );
    return;
  }

  if (path === '/' || path === '/login') {
    navigate('/overview', { replace: true });
    return;
  }

  const bannerHost = el('div');
  renderPendingNetworkBanner(bannerHost);

  let pageNode;
  if (path === '/wizard' || path === '/install') pageNode = renderWizard14Page({ navigate });
  else if (path === '/server-config') pageNode = renderServerConfigM3Page({ navigate });
  else if (path === '/network') {
    pageNode = renderNetworkPage({
      onNetworkStateChanged: (netData) => {
        mgmtState.accessMode = netData.management?.access_mode || mgmtState.accessMode;
        mgmtState.pendingNetworkTx = netData.pending_confirmation || null;
        renderPendingNetworkBanner(bannerHost);
      }
    });
  } else if (path === '/deployments') pageNode = renderDeploymentsPage({ navigate });
  else if (path === '/profiles') pageNode = renderProfilesPage({ navigate });
  else if (path === '/components') pageNode = renderComponentsPage();
  else if (path === '/nodes') pageNode = renderNodesPage();
  else if (path === '/updates') pageNode = renderUpdatesPage();
  else if (path === '/maintenance') pageNode = renderMaintenancePage();
  else if (path === '/services') pageNode = renderServicesPage();
  else if (path === '/settings') pageNode = renderSettingsPage();
  else if (path === '/security') pageNode = renderSecurityPage();
  else if (path === '/backups') pageNode = renderBackupsPage();
  else if (path === '/logs') pageNode = renderLogsPage();
  else pageNode = renderOverviewPage({ navigate });

  const normalizedNav =
    path === '/install' ? '/wizard' : path === '/services' ? '/components' : path === '/settings' ? '/server-config' : path;
  const activeNav = NAV_ITEMS.some((n) => n.path === normalizedNav) ? normalizedNav : '/overview';
  rootEl.appendChild(renderShell(activeNav, pageNode, bannerHost));
}

async function bootstrap() {
  try {
    const sess = await apiRequest('/api/mgmt/v1/auth/session');
    mgmtState.authenticated = Boolean(sess.authenticated);
    mgmtState.user = sess.user;
    mgmtState.csrfToken = sess.csrfToken;
    mgmtState.accessMode = sess.access_mode || 'LOCAL_ONLY';
    if (mgmtState.authenticated && !mgmtState.user?.must_change_password) {
      const net = await apiRequest('/api/mgmt/v1/network/state').catch(() => null);
      if (net) mgmtState.pendingNetworkTx = net.pending_confirmation || null;
    }
  } catch {
    mgmtState.authenticated = false;
  }
  renderApp();
}

bootstrap();
