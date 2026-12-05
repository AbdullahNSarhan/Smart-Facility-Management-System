// Zero-Dependency HTTPS/HTTP Router, Auth/CSRF Guard, CIDR Filter & Static SPA Asset Server
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  MGMT_COOKIE_NAME,
  MGMT_CSRF_HEADER,
  parseCookies,
  sha256Hex,
  timingSafeEqualStr,
  verifySameOriginMutation
} from './security/auth.js';
import { evaluateClientAccess, normalizeRemoteIpv4 } from './security/cidrGuard.js';
import { ValidationError } from './security/validators.js';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.crt': 'application/x-x509-ca-cert',
  '.txt': 'text/plain; charset=utf-8'
};

function compilePathPattern(pattern) {
  const paramNames = [];
  const regexStr = pattern
    .split('/')
    .map((seg) => {
      if (seg.startsWith(':')) {
        paramNames.push(seg.slice(1));
        return '([^/]+)';
      }
      return seg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    })
    .join('/');
  return { regex: new RegExp(`^${regexStr}$`), paramNames };
}

export class MgmtRouter {
  constructor({ uiRootDir, getConfig, isDegradedRecovery = () => false, mgmtDb }) {
    this.uiRootDir = path.resolve(uiRootDir);
    this.getConfig = getConfig;
    this.isDegradedRecovery = isDegradedRecovery;
    this.db = mgmtDb;
    this.routes = [];
  }

  register(method, pattern, handler, { auth = true, allowWhenPasswordExpired = false, roles = null } = {}) {
    const { regex, paramNames } = compilePathPattern(pattern);
    this.routes.push({
      method: method.toUpperCase(),
      pattern,
      regex,
      paramNames,
      handler,
      auth,
      allowWhenPasswordExpired,
      roles: Array.isArray(roles) && roles.length ? roles.map((r) => String(r).toLowerCase()) : null
    });
  }

  sendJson(res, statusCode, payload, extraHeaders = {}) {
    if (res.writableEnded) return;
    const body = JSON.stringify(payload);
    res.writeHead(statusCode, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'no-referrer',
      ...extraHeaders
    });
    res.end(body);
  }

  async readJsonBody(req, maxBytes = 256 * 1024) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let total = 0;
      req.on('data', (chunk) => {
        total += chunk.length;
        if (total > maxBytes) {
          const err = new Error('Request payload exceeds maximum allowed size (256 KiB).');
          err.statusCode = 413;
          reject(err);
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', () => {
        if (total === 0) {
          resolve({});
          return;
        }
        try {
          const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          resolve(parsed);
        } catch {
          reject(new ValidationError('Malformed JSON request body.'));
        }
      });
      req.on('error', reject);
    });
  }

  handleRequest = async (req, res) => {
    const requestId = crypto.randomUUID();
    const isEncrypted = Boolean(req.socket?.encrypted);
    if (isEncrypted) {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }

    const cfg = this.getConfig();
    const clientIp = normalizeRemoteIpv4(req.socket?.remoteAddress || '');
    const accessCheck = evaluateClientAccess(clientIp, {
      accessMode: cfg.access_mode,
      degradedRecovery: Boolean(this.isDegradedRecovery()),
      allowedCidrs: cfg.allowed_cidrs
    });
    if (!accessCheck.allowed) {
      this.sendJson(res, 403, {
        ok: false,
        error: 'ACCESS_DENIED_BY_NETWORK_POLICY',
        message: `Client IP ${clientIp || 'unknown'} is not permitted (${accessCheck.reason}).`,
        request_id: requestId
      });
      return;
    }

    let parsedUrl;
    try {
      parsedUrl = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
    } catch {
      this.sendJson(res, 400, { ok: false, error: 'INVALID_URL', request_id: requestId });
      return;
    }

    const pathname = parsedUrl.pathname;
    const method = String(req.method || 'GET').toUpperCase();

    if (pathname.startsWith('/api/')) {
      for (const route of this.routes) {
        if (route.method !== method) continue;
        const match = pathname.match(route.regex);
        if (!match) continue;

        const params = {};
        route.paramNames.forEach((name, idx) => {
          try {
            params[name] = decodeURIComponent(match[idx + 1]);
          } catch {
            params[name] = match[idx + 1];
          }
        });

        let session = null;
        if (route.auth) {
          const cookies = parseCookies(req.headers.cookie || '');
          const rawSid = cookies[MGMT_COOKIE_NAME];
          if (!rawSid) {
            this.sendJson(res, 401, {
              ok: false,
              error: 'UNAUTHENTICATED',
              message: 'Management Console authentication required.',
              request_id: requestId
            });
            return;
          }
          const verifier = sha256Hex(rawSid);
          session = this.db.getActiveSessionByVerifier(verifier, cfg.session_idle_ttl_ms || 1800000);
          if (!session) {
            this.sendJson(res, 401, {
              ok: false,
              error: 'SESSION_EXPIRED',
              message: 'Management session expired or revoked. Please sign in again.',
              request_id: requestId
            });
            return;
          }

          if (method !== 'GET' && method !== 'HEAD') {
            const originCheck = verifySameOriginMutation(req);
            if (!originCheck.ok) {
              this.sendJson(res, 403, {
                ok: false,
                error: 'ORIGIN_REJECTED',
                message: `Cross-origin management request blocked (${originCheck.reason}).`,
                request_id: requestId
              });
              return;
            }
            const csrfHeader = String(req.headers[MGMT_CSRF_HEADER] || '');
            if (!timingSafeEqualStr(csrfHeader, session.csrf_token)) {
              this.sendJson(res, 403, {
                ok: false,
                error: 'CSRF_INVALID',
                message: 'Missing or invalid X-Mgmt-CSRF security token.',
                request_id: requestId
              });
              return;
            }
          }

          if (session.must_change_password && !route.allowWhenPasswordExpired && method !== 'GET') {
            this.sendJson(res, 403, {
              ok: false,
              error: 'PASSWORD_CHANGE_REQUIRED',
              message: 'Rotate the initial bootstrap Management password before executing administrative changes.',
              request_id: requestId
            });
            return;
          }

          if (route.roles) {
            const sessionRole = String(session.role || 'admin').toLowerCase();
            if (!route.roles.includes(sessionRole)) {
              this.sendJson(res, 403, {
                ok: false,
                error: 'FORBIDDEN_ROLE',
                message: `Role '${sessionRole}' is not authorized for this operation.`,
                request_id: requestId
              });
              return;
            }
          }
        } else if (method !== 'GET' && method !== 'HEAD') {
          const originCheck = verifySameOriginMutation(req);
          if (!originCheck.ok) {
            this.sendJson(res, 403, {
              ok: false,
              error: 'ORIGIN_REJECTED',
              message: `Cross-origin request blocked (${originCheck.reason}).`,
              request_id: requestId
            });
            return;
          }
        }

        try {
          await route.handler({
            req,
            res,
            params,
            query: parsedUrl.searchParams,
            session,
            clientIp,
            isEncrypted,
            requestId,
            readJson: () => this.readJsonBody(req),
            sendJson: (code, data, hdrs) =>
              this.sendJson(res, code, { ...data, request_id: requestId }, hdrs)
          });
        } catch (err) {
          const status = err?.statusCode || 500;
          this.sendJson(res, status, {
            ok: false,
            error: err?.name === 'ValidationError' ? 'VALIDATION_ERROR' : 'INTERNAL_ERROR',
            field: err?.field || undefined,
            message: err?.message || 'Unexpected management error',
            request_id: requestId
          });
        }
        return;
      }

      this.sendJson(res, 404, {
        ok: false,
        error: 'NOT_FOUND',
        message: `Management API endpoint ${method} ${pathname} not found.`,
        request_id: requestId
      });
      return;
    }

    // Serve 100% offline static Management Console UI with strict CSP
    if (method !== 'GET' && method !== 'HEAD') {
      res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Method Not Allowed');
      return;
    }

    const relPath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
    const candidate = path.resolve(this.uiRootDir, relPath);
    let targetFile = null;
    if (candidate.startsWith(`${this.uiRootDir}${path.sep}`) && fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      targetFile = candidate;
    } else if (!path.extname(pathname)) {
      targetFile = path.join(this.uiRootDir, 'index.html');
    }

    if (!targetFile || !fs.existsSync(targetFile)) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }

    const ext = path.extname(targetFile).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    res.writeHead(200, {
      'Content-Type': contentType,
      'Cache-Control': ext === '.html' ? 'no-cache' : 'private, max-age=300',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy':
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; font-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'"
    });
    if (method === 'HEAD') {
      res.end();
      return;
    }
    fs.createReadStream(targetFile).pipe(res);
  };
}
