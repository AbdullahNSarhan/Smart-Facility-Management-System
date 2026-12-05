// Restricted Privileged Operations UNIX-Socket RPC Client
// Connects exclusively to /run/lci-sfm-agent/privd.sock (or in-memory mock during unit tests).

import crypto from 'node:crypto';
import net from 'node:net';

export class PrivClient {
  constructor({ socketPath = process.env.LCI_AGENT_PRIV_SOCKET || '/run/lci-sfm-agent/privd.sock', directDispatcher = null } = {}) {
    this.socketPath = socketPath;
    this.directDispatcher = directDispatcher;
  }

  async call(action, params = {}, { actor = 'system', timeoutMs = 30000 } = {}) {
    if (typeof action !== 'string' || !/^[a-z][a-zA-Z0-9._-]{2,48}$/.test(action)) {
      throw new Error(`Invalid privileged action identifier: "${action}"`);
    }
    if (this.directDispatcher) {
      return this.directDispatcher({ action, params, actor });
    }

    const requestId = crypto.randomUUID();
    const payload = JSON.stringify({ id: requestId, action, params, actor }) + '\n';

    return new Promise((resolve, reject) => {
      let settled = false;
      let buffer = '';
      const sock = net.createConnection({ path: this.socketPath });

      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        sock.destroy();
        reject(new Error(`Privileged helper timed out after ${timeoutMs}ms (${action}).`));
      }, timeoutMs);

      const finish = (err, result) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try {
          sock.end();
        } catch {
          // ignore
        }
        if (err) reject(err);
        else resolve(result);
      };

      sock.on('connect', () => {
        sock.write(payload);
      });

      sock.on('data', (chunk) => {
        buffer += chunk.toString('utf8');
        const nl = buffer.indexOf('\n');
        if (nl === -1) return;
        const line = buffer.slice(0, nl);
        try {
          const msg = JSON.parse(line);
          if (!msg.ok) {
            const err = new Error(msg.error || `Privileged operation "${action}" failed.`);
            err.code = msg.code || 'PRIVD_ERROR';
            if (msg.statusCode) err.statusCode = msg.statusCode;
            finish(err);
          } else {
            finish(null, msg.data);
          }
        } catch (parseErr) {
          finish(new Error(`Malformed response from privileged helper: ${parseErr.message}`));
        }
      });

      sock.on('error', (err) => {
        finish(new Error(`Privileged helper socket unavailable (${err.code || err.message}). Ensure lci-sfm-privd.socket is active.`));
      });

      sock.on('end', () => {
        if (!settled) {
          finish(new Error(`Privileged helper closed connection unexpectedly (${action}).`));
        }
      });
    });
  }
}
