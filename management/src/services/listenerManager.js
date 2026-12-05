// Multi-Socket TLS + HTTP-Redirect Listener Manager
// Supports LOCAL_ONLY (127.0.0.1), LAN_ONLY (<lan_ip>), and BOTH (127.0.0.1 + <lan_ip>)
// Never binds 0.0.0.0; provides Safe Recovery loopback fallback if configured LAN IP is absent at boot.

import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';

function computeDesiredHosts({ accessMode, lanIp }) {
  if (accessMode === 'LOCAL_ONLY') {
    return ['127.0.0.1'];
  }
  if (accessMode === 'LAN_ONLY') {
    if (!lanIp) throw new Error('LAN_ONLY mode requires a valid lan_ip.');
    return [lanIp];
  }
  if (accessMode === 'BOTH') {
    if (!lanIp) throw new Error('BOTH mode requires a valid lan_ip.');
    return ['127.0.0.1', lanIp];
  }
  throw new Error(`Unsupported access_mode: ${accessMode}`);
}

/**
 * Creates a dual-multiplexed TCP listener on `host:port` that routes TLS handshakes (first byte 0x16)
 * to an internal `https.Server` (or `http.Server` in explicit test mode) and gracefully redirects
 * accidental plain-HTTP browser visits to `https://<host>:<port><url>`.
 */
function createMultiplexedTlsListener({ host, port, tlsOptions, requestHandler, allowPlainHttpTest = false }) {
  if (allowPlainHttpTest) {
    const httpSrv = http.createServer(requestHandler);
    return {
      host,
      port,
      tls: false,
      server: httpSrv,
      sockets: new Set(),
      start() {
        return new Promise((resolve, reject) => {
          httpSrv.on('connection', (sock) => {
            this.sockets.add(sock);
            sock.on('close', () => this.sockets.delete(sock));
          });
          httpSrv.once('error', reject);
          httpSrv.listen({ host, port, exclusive: true }, () => {
            httpSrv.removeListener('error', reject);
            const addr = httpSrv.address();
            this.port = typeof addr === 'object' && addr ? addr.port : port;
            resolve(this);
          });
        });
      },
      stop({ force = true } = {}) {
        if (force) {
          for (const s of this.sockets) {
            try {
              s.destroy();
            } catch {
              // ignore
            }
          }
          this.sockets.clear();
        } else {
          httpSrv.closeIdleConnections?.();
        }
        return new Promise((resolve) => {
          if (!httpSrv.listening) {
            resolve();
            return;
          }
          httpSrv.close(() => resolve());
        });
      }
    };
  }

  const httpsSrv = https.createServer(tlsOptions, requestHandler);
  httpsSrv.keepAliveTimeout = 5000;

  // Built-in OpenSSL HTTP-on-HTTPS detection: gracefully redirect plain HTTP browser visits to https://
  httpsSrv.on('tlsClientError', (err, tlsSocket) => {
    const rawSocket = tlsSocket?._parent || tlsSocket;
    if (
      rawSocket &&
      !rawSocket.destroyed &&
      rawSocket.writable &&
      (err?.code === 'ERR_SSL_HTTP_REQUEST' || /http request/i.test(String(err?.message || '')))
    ) {
      const activePort = typeof httpsSrv.address() === 'object' && httpsSrv.address() ? httpsSrv.address().port : port;
      const targetHost = host === '0.0.0.0' ? '127.0.0.1' : host;
      const location = `https://${targetHost}:${activePort}/`;
      const body = `Redirecting to HTTPS Management Console: ${location}\n`;
      rawSocket.end(
        `HTTP/1.1 308 Permanent Redirect\r\nLocation: ${location}\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`
      );
      return;
    }
    try {
      rawSocket?.destroy();
    } catch {
      // ignore
    }
  });

  return {
    host,
    port,
    tls: true,
    server: httpsSrv,
    httpsSrv,
    sockets: new Set(),
    updateTlsContext(newTlsOpts) {
      httpsSrv.setSecureContext(newTlsOpts);
    },
    start() {
      return new Promise((resolve, reject) => {
        httpsSrv.on('connection', (sock) => {
          this.sockets.add(sock);
          sock.on('close', () => this.sockets.delete(sock));
        });
        httpsSrv.once('error', reject);
        httpsSrv.listen({ host, port, exclusive: true }, () => {
          httpsSrv.removeListener('error', reject);
          const addr = httpsSrv.address();
          this.port = typeof addr === 'object' && addr ? addr.port : port;
          resolve(this);
        });
      });
    },
    stop({ force = true } = {}) {
      try {
        httpsSrv.closeIdleConnections?.();
        if (force) {
          httpsSrv.closeAllConnections?.();
        }
      } catch {
        // ignore
      }
      if (force) {
        for (const s of this.sockets) {
          try {
            s.destroy();
          } catch {
            // ignore
          }
        }
        this.sockets.clear();
      }
      return new Promise((resolve) => {
        if (!httpsSrv.listening) {
          resolve();
          return;
        }
        const safety = !force
          ? setTimeout(() => {
              httpsSrv.closeAllConnections?.();
              for (const s of this.sockets) {
                try {
                  s.destroy();
                } catch {
                  // ignore
                }
              }
              this.sockets.clear();
            }, 150)
          : null;
        if (safety && typeof safety.unref === 'function') safety.unref();
        httpsSrv.close(() => {
          if (safety) clearTimeout(safety);
          resolve();
        });
      });
    }
  };
}

export class ListenerManager {
  constructor({ requestHandler, allowPlainHttpTest = false, onLog = () => {} }) {
    this.requestHandler = requestHandler;
    this.allowPlainHttpTest = allowPlainHttpTest;
    this.onLog = onLog;
    this.listeners = [];
    this._retiringListeners = new Set();
    this.currentConfig = null;
    this.degradedRecovery = false;
    this.degradedReason = null;
    this._retryTimer = null;
  }

  getStatus() {
    const scheme = this.allowPlainHttpTest ? 'http' : 'https';
    const bound = this.listeners.map((l) => ({
      host: l.host,
      port: l.port,
      tls: l.tls,
      url: `${scheme}://${l.host}:${l.port}`
    }));
    const retiring = Array.from(this._retiringListeners).map((l) => ({
      host: l.host,
      port: l.port
    }));
    return {
      access_mode: this.currentConfig?.accessMode || 'LOCAL_ONLY',
      configured_port: this.currentConfig?.port || 9443,
      configured_lan_ip: this.currentConfig?.lanIp || '',
      degraded_recovery: this.degradedRecovery,
      degraded_reason: this.degradedReason,
      listeners: bound,
      retiring_listeners: retiring,
      urls: bound.map((b) => b.url)
    };
  }

  /**
   * Initial boot bind: if the configured LAN IP is temporarily absent (e.g. DHCP lease change
   * or disconnected cable on reboot), binds 127.0.0.1 in Safe Recovery Mode instead of crashing.
   */
  async startInitial({ accessMode = 'LOCAL_ONLY', port = 9443, lanIp = '', tlsOptions = null }) {
    this._clearRetry();
    const desiredHosts = computeDesiredHosts({ accessMode, lanIp });
    const started = [];
    let lanFailedErr = null;

    for (const host of desiredHosts) {
      const listener = createMultiplexedTlsListener({
        host,
        port,
        tlsOptions,
        requestHandler: this.requestHandler,
        allowPlainHttpTest: this.allowPlainHttpTest
      });
      try {
        await listener.start();
        started.push(listener);
      } catch (err) {
        if (host !== '127.0.0.1' && (err.code === 'EADDRNOTAVAIL' || err.code === 'ENETDOWN')) {
          lanFailedErr = err;
        } else {
          await Promise.allSettled(started.map((s) => s.stop()));
          throw err;
        }
      }
    }

    if (lanFailedErr) {
      this.degradedRecovery = true;
      this.degradedReason = `Configured LAN IP ${lanIp} unavailable (${lanFailedErr.code}); Safe Recovery loopback listener active on 127.0.0.1.`;
      this.onLog('warn', this.degradedReason);
      if (!started.some((s) => s.host === '127.0.0.1')) {
        const recovery = createMultiplexedTlsListener({
          host: '127.0.0.1',
          port,
          tlsOptions,
          requestHandler: this.requestHandler,
          allowPlainHttpTest: this.allowPlainHttpTest
        });
        await recovery.start();
        started.push(recovery);
      }
      this._scheduleLanRetry({ accessMode, port, lanIp, tlsOptions });
    } else {
      this.degradedRecovery = false;
      this.degradedReason = null;
    }

    this.listeners = started;
    this.currentConfig = { accessMode, port: started[0]?.port || port, lanIp, tlsOptions };
    return this.getStatus();
  }

  /**
   * Non-disruptive atomic runtime switch between LOCAL_ONLY, LAN_ONLY, and BOTH (and/or port changes).
   * Keeps unchanged host:port listeners alive in place, binds newly added host:port listeners first,
   * and retires removed listeners gracefully after in-flight HTTP responses flush.
   */
  async reconfigure({ accessMode, port, lanIp = '', tlsOptions = null, deferRetire = false }) {
    this._clearRetry();
    if (this._retiringListeners.size > 0) {
      const pendingRetire = Array.from(this._retiringListeners);
      await Promise.allSettled(
        pendingRetire.map((r) => {
          if (!r._stopPromise) r._stopPromise = r.stop({ force: true });
          return r._stopPromise;
        })
      );
      this._retiringListeners.clear();
    }
    const prevConfig = this.currentConfig ? { ...this.currentConfig } : null;
    const prevListeners = [...this.listeners];
    const effectiveTls = tlsOptions || prevConfig?.tlsOptions || null;
    const desiredHosts = computeDesiredHosts({ accessMode, lanIp });

    const keptListeners = [];
    const removedListeners = [];

    for (const oldL of prevListeners) {
      if (Number(oldL.port) === Number(port) && desiredHosts.includes(oldL.host)) {
        if (effectiveTls && typeof oldL.updateTlsContext === 'function') {
          oldL.updateTlsContext(effectiveTls);
        }
        keptListeners.push(oldL);
      } else {
        removedListeners.push(oldL);
      }
    }

    const newlyStarted = [];
    try {
      for (const host of desiredHosts) {
        if (keptListeners.some((k) => k.host === host && Number(k.port) === Number(port))) {
          continue;
        }
        const l = createMultiplexedTlsListener({
          host,
          port,
          tlsOptions: effectiveTls,
          requestHandler: this.requestHandler,
          allowPlainHttpTest: this.allowPlainHttpTest
        });
        await l.start();
        newlyStarted.push(l);
      }

      const activeListeners = [...keptListeners, ...newlyStarted];
      this.listeners = activeListeners;
      this.degradedRecovery = false;
      this.degradedReason = null;
      this.currentConfig = {
        accessMode,
        port: activeListeners[0]?.port || port,
        lanIp,
        tlsOptions: effectiveTls
      };

      for (const rem of removedListeners) {
        this._retiringListeners.add(rem);
      }
      if (!deferRetire && removedListeners.length > 0) {
        this.flushRetiringListeners(150);
      }

      return this.getStatus();
    } catch (bindErr) {
      await Promise.allSettled(newlyStarted.map((l) => l.stop()));
      this.listeners = prevListeners;
      if (prevConfig) {
        this.currentConfig = prevConfig;
      }
      throw bindErr;
    }
  }

  /**
   * Self-probes every active listener's `/api/mgmt/v1/health` endpoint to verify end-to-end reachability.
   */
  async selfProbeHealth(timeoutMs = 3500) {
    const results = [];
    for (const l of this.listeners) {
      const ok = await new Promise((resolve) => {
        const reqFn = l.tls ? https.request : http.request;
        const req = reqFn(
          {
            host: l.host,
            port: l.port,
            path: '/api/mgmt/v1/health',
            method: 'GET',
            agent: false,
            headers: { Connection: 'close' },
            rejectUnauthorized: false,
            timeout: timeoutMs
          },
          (res) => {
            res.resume();
            resolve(res.statusCode === 200);
          }
        );
        req.on('timeout', () => {
          req.destroy();
          resolve(false);
        });
        req.on('error', () => resolve(false));
        req.end();
      });
      results.push({ host: l.host, port: l.port, ok });
    }
    return {
      ok: results.length > 0 && results.every((r) => r.ok),
      endpoints: results
    };
  }

  _scheduleLanRetry(targetCfg) {
    this._clearRetry();
    this._retryTimer = setInterval(async () => {
      try {
        const testSrv = net.createServer();
        const canBind = await new Promise((resolve) => {
          testSrv.once('error', () => resolve(false));
          testSrv.listen({ host: targetCfg.lanIp, port: targetCfg.port, exclusive: true }, () => {
            testSrv.close(() => resolve(true));
          });
        });
        if (canBind) {
          this._clearRetry();
          await this.reconfigure(targetCfg);
          this.onLog('info', `Recovered configured LAN listener on ${targetCfg.lanIp}:${targetCfg.port}`);
        }
      } catch {
        // retry on next interval
      }
    }, 15000);
    if (typeof this._retryTimer.unref === 'function') {
      this._retryTimer.unref();
    }
  }

  _clearRetry() {
    if (this._retryTimer) {
      clearInterval(this._retryTimer);
      this._retryTimer = null;
    }
  }

  flushRetiringListeners(delayMs = 120) {
    if (this._retiringListeners.size === 0) return;
    const batch = Array.from(this._retiringListeners);
    const t = setTimeout(async () => {
      for (const rem of batch) {
        if (!this._retiringListeners.has(rem)) continue;
        if (!rem._stopPromise) {
          rem._stopPromise = rem.stop({ force: false });
        }
        await rem._stopPromise.catch(() => {});
        this._retiringListeners.delete(rem);
      }
    }, delayMs);
    if (typeof t.unref === 'function') t.unref();
  }

  async stopAll() {
    this._clearRetry();
    const current = [...this.listeners, ...Array.from(this._retiringListeners)];
    this.listeners = [];
    this._retiringListeners.clear();
    await Promise.allSettled(current.map((l) => l.stop()));
  }
}
