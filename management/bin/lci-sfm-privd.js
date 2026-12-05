#!/usr/bin/env node
// LCI-SFM Restricted Privileged Host Operations Daemon (lci-sfm-privd)
// Supports both systemd socket activation (LISTEN_FDS=1, fd=3) and standalone UNIX socket binding.

import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { createPrivDispatcher } from '../src/privd/dispatcher.js';

function resolveGroupGid(groupName) {
  try {
    for (const line of fs.readFileSync('/etc/group', 'utf8').split(/\r?\n/)) {
      const [name, , gidStr] = line.split(':');
      if (name === groupName && /^\d+$/.test(gidStr)) return Number(gidStr);
    }
  } catch {
    // ignore
  }
  return null;
}

const socketPath = process.env.LCI_AGENT_PRIV_SOCKET || '/run/lci-sfm-agent/privd.sock';
const dispatch = createPrivDispatcher();

const server = net.createServer((conn) => {
  let buf = '';
  conn.on('data', async (chunk) => {
    buf += chunk.toString('utf8');
    if (buf.length > 512 * 1024) {
      conn.end(JSON.stringify({ ok: false, error: 'RPC frame exceeds 512 KiB limit' }) + '\n');
      return;
    }
    const nl = buf.indexOf('\n');
    if (nl === -1) return;
    const rawLine = buf.slice(0, nl);
    buf = buf.slice(nl + 1);

    let req;
    try {
      req = JSON.parse(rawLine);
    } catch {
      conn.end(JSON.stringify({ ok: false, error: 'Malformed JSON RPC request' }) + '\n');
      return;
    }

    try {
      const data = await dispatch({
        action: req.action,
        params: req.params || {},
        actor: String(req.actor || 'agent')
      });
      conn.end(JSON.stringify({ id: req.id || null, ok: true, data }) + '\n');
    } catch (err) {
      conn.end(
        JSON.stringify({
          id: req.id || null,
          ok: false,
          code: err.name || 'PRIVD_ERROR',
          statusCode: err.statusCode || 500,
          error: err.message || 'Privileged operation failed'
        }) + '\n'
      );
    }
  });
  conn.on('error', () => {});
});

const listenFds = Number(process.env.LISTEN_FDS || 0);
if (listenFds >= 1) {
  // systemd socket activation passes the bound AF_UNIX socket at file descriptor 3
  server.listen({ fd: 3 }, () => {
    console.log(JSON.stringify({ service: 'lci-sfm-privd', msg: 'Listening via systemd socket activation (fd=3)' }));
  });
} else {
  const sockDir = path.dirname(socketPath);
  fs.mkdirSync(sockDir, { recursive: true, mode: 0o750 });
  if (fs.existsSync(socketPath)) {
    fs.unlinkSync(socketPath);
  }
  server.listen(socketPath, () => {
    const mgmtGid = resolveGroupGid('lci-mgmt');
    fs.chmodSync(socketPath, 0o660);
    if (mgmtGid !== null && process.getuid && process.getuid() === 0) {
      try {
        fs.chownSync(sockDir, 0, mgmtGid);
        fs.chownSync(socketPath, 0, mgmtGid);
      } catch {
        // ignore
      }
    }
    console.log(JSON.stringify({ service: 'lci-sfm-privd', msg: 'Listening on UNIX socket', socketPath }));
  });
}

const shutdown = () => {
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 2000).unref();
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
