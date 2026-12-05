// Authentication, Session Lifecycle, Access Policy & Hash-Chained Audit Controller
import {
  clearSessionCookieHeader,
  generateOpaqueToken,
  hashPassword,
  LOGIN_LOCKOUT_THRESHOLD,
  LOGIN_LOCKOUT_WINDOW_MS,
  serializeSessionCookie,
  sha256Hex,
  verifyPassword
} from '../security/auth.js';
import {
  ValidationError,
  validateAllowedCidrs,
  validateSafeIdentifier,
  validateStrongPassword,
  validateUsername
} from '../security/validators.js';

export function registerAuthAndSecurityRoutes({ router, db, privClient, getConfig, updateCachedConfig, allowPlainHttpTest = false }) {
  // POST /api/mgmt/v1/auth/login
  router.register(
    'POST',
    '/api/mgmt/v1/auth/login',
    async ({ req, clientIp, isEncrypted, readJson, sendJson }) => {
      const body = await readJson();
      const username = String(body?.username || '').trim();
      const password = String(body?.password || '');
      const userAgent = String(req.headers['user-agent'] || '').slice(0, 256);

      if (!username || !password) {
        throw new ValidationError('Username and password are required.');
      }

      const failures = db.countRecentFailedLogins({
        username,
        ipAddress: clientIp,
        windowMs: LOGIN_LOCKOUT_WINDOW_MS
      });
      if (failures.ipFailures >= LOGIN_LOCKOUT_THRESHOLD || failures.userIpFailures >= LOGIN_LOCKOUT_THRESHOLD) {
        db.recordLoginEvent({
          username,
          ipAddress: clientIp,
          outcome: 'LOCKED_OUT',
          reason: 'rate_limit_exceeded',
          userAgent
        });
        db.appendAudit({
          actor: username,
          ipAddress: clientIp,
          action: 'MGMT_LOGIN_LOCKED_OUT',
          target: username,
          outcome: 'FAILURE',
          details: { ipFailures: failures.ipFailures }
        });
        sendJson(429, {
          ok: false,
          error: 'TOO_MANY_ATTEMPTS',
          message: 'Too many failed sign-in attempts. Please wait 10 minutes or use local CLI recovery.'
        });
        return;
      }

      const admin = db.getAdminByUsername(username);
      if (!admin || !admin.enabled || !verifyPassword(password, admin.password_hash)) {
        db.recordLoginEvent({
          username,
          ipAddress: clientIp,
          outcome: 'FAILED',
          reason: 'invalid_credentials',
          userAgent
        });
        db.appendAudit({
          actor: username,
          ipAddress: clientIp,
          action: 'MGMT_LOGIN_FAILED',
          target: username,
          outcome: 'FAILURE',
          details: { reason: 'invalid_credentials' }
        });
        sendJson(401, {
          ok: false,
          error: 'INVALID_CREDENTIALS',
          message: 'Invalid administrator username or password.'
        });
        return;
      }

      const cfg = getConfig();
      const rawToken = generateOpaqueToken(32);
      const tokenVerifier = sha256Hex(rawToken);
      const csrfToken = generateOpaqueToken(24);
      const sessionId = `msess_${generateOpaqueToken(12)}`;
      const idleTtlMs = Number(cfg.session_idle_ttl_ms || 30 * 60 * 1000);
      const absTtlMs = Number(cfg.session_absolute_ttl_ms || 8 * 60 * 60 * 1000);

      db.createSession({
        sessionId,
        adminId: admin.id,
        tokenVerifier,
        csrfToken,
        ipAddress: clientIp,
        userAgent,
        idleTtlMs,
        absTtlMs
      });
      db.recordLoginEvent({
        username: admin.username,
        ipAddress: clientIp,
        outcome: 'SUCCESS',
        reason: 'authenticated',
        userAgent
      });
      db.appendAudit({
        actor: admin.username,
        ipAddress: clientIp,
        action: 'MGMT_LOGIN_SUCCESS',
        target: sessionId,
        outcome: 'SUCCESS',
        details: { must_change_password: Boolean(admin.must_change_password) }
      });

      const secureCookie = isEncrypted && !allowPlainHttpTest;
      sendJson(
        200,
        {
          ok: true,
          user: {
            id: admin.id,
            username: admin.username,
            must_change_password: Boolean(admin.must_change_password)
          },
          csrfToken,
          access_mode: cfg.access_mode
        },
        {
          'Set-Cookie': serializeSessionCookie(rawToken, {
            maxAgeSeconds: Math.floor(absTtlMs / 1000),
            secure: secureCookie
          })
        }
      );
    },
    { auth: false }
  );

  // POST /api/mgmt/v1/auth/logout
  router.register(
    'POST',
    '/api/mgmt/v1/auth/logout',
    async ({ session, clientIp, isEncrypted, sendJson }) => {
      db.revokeSessionById(session.session_id);
      db.appendAudit({
        actor: session.username,
        ipAddress: clientIp,
        action: 'MGMT_LOGOUT',
        target: session.session_id,
        outcome: 'SUCCESS'
      });
      sendJson(
        200,
        { ok: true },
        { 'Set-Cookie': clearSessionCookieHeader({ secure: isEncrypted && !allowPlainHttpTest }) }
      );
    },
    { auth: true, allowWhenPasswordExpired: true }
  );

  // GET /api/mgmt/v1/auth/session
  router.register(
    'GET',
    '/api/mgmt/v1/auth/session',
    async ({ session, sendJson }) => {
      const cfg = getConfig();
      sendJson(200, {
        ok: true,
        authenticated: true,
        user: {
          id: session.admin_id,
          username: session.username,
          must_change_password: Boolean(session.must_change_password)
        },
        csrfToken: session.csrf_token,
        access_mode: cfg.access_mode
      });
    },
    { auth: true, allowWhenPasswordExpired: true }
  );

  // POST /api/mgmt/v1/auth/password
  router.register(
    'POST',
    '/api/mgmt/v1/auth/password',
    async ({ session, clientIp, readJson, sendJson }) => {
      const body = await readJson();
      const currentPassword = String(body?.currentPassword || '');
      const newPassword = validateStrongPassword(body?.newPassword, 'newPassword', { minLength: 14 });
      const newUsername = body?.newUsername ? validateUsername(body.newUsername, 'newUsername') : session.username;

      const admin = db.getAdminById(session.admin_id);
      if (!admin || !verifyPassword(currentPassword, admin.password_hash)) {
        db.appendAudit({
          actor: session.username,
          ipAddress: clientIp,
          action: 'MGMT_PASSWORD_ROTATE_FAILED',
          target: session.username,
          outcome: 'FAILURE',
          details: { reason: 'incorrect_current_password' }
        });
        sendJson(401, {
          ok: false,
          error: 'INVALID_CURRENT_PASSWORD',
          message: 'Current Management password is incorrect.'
        });
        return;
      }

      if (currentPassword === newPassword) {
        throw new ValidationError('New password must be different from the current password.', 'newPassword');
      }

      const updated = db.updateAdminCredentials(admin.id, {
        newUsername,
        newPasswordHash: hashPassword(newPassword),
        mustChangePassword: false
      });
      const revokedCount = db.revokeAllAdminSessions(admin.id, { exceptSessionId: session.session_id });

      db.appendAudit({
        actor: updated.username,
        ipAddress: clientIp,
        action: 'MGMT_CREDENTIALS_ROTATED',
        target: updated.username,
        outcome: 'SUCCESS',
        details: { other_sessions_revoked: revokedCount }
      });

      sendJson(200, {
        ok: true,
        user: {
          id: updated.id,
          username: updated.username,
          must_change_password: false
        },
        other_sessions_revoked: revokedCount
      });
    },
    { auth: true, allowWhenPasswordExpired: true }
  );

  // GET /api/mgmt/v1/security/sessions
  router.register('GET', '/api/mgmt/v1/security/sessions', async ({ session, sendJson }) => {
    const sessions = db.listActiveSessions().map((s) => ({
      ...s,
      current: s.session_id === session.session_id
    }));
    sendJson(200, { ok: true, sessions });
  });

  // DELETE /api/mgmt/v1/security/sessions/:id
  router.register('DELETE', '/api/mgmt/v1/security/sessions/:id', async ({ params, session, clientIp, sendJson }) => {
    const targetId = validateSafeIdentifier(params.id, 'session_id');
    const revoked = db.revokeSessionById(targetId);
    db.appendAudit({
      actor: session.username,
      ipAddress: clientIp,
      action: 'MGMT_SESSION_REVOKED',
      target: targetId,
      outcome: revoked ? 'SUCCESS' : 'WARNING'
    });
    sendJson(200, { ok: true, revoked });
  });

  // GET /api/mgmt/v1/security/login-events
  router.register('GET', '/api/mgmt/v1/security/login-events', async ({ query, sendJson }) => {
    const limit = Number(query.get('limit') || 100);
    sendJson(200, {
      ok: true,
      events: db.listLoginEvents(limit),
      lockout_policy: {
        threshold: LOGIN_LOCKOUT_THRESHOLD,
        window_minutes: Math.round(LOGIN_LOCKOUT_WINDOW_MS / 60000)
      }
    });
  });

  // PUT /api/mgmt/v1/security/policy
  router.register('PUT', '/api/mgmt/v1/security/policy', async ({ session, clientIp, readJson, sendJson }) => {
    const body = await readJson();
    const cfg = getConfig();
    const nextCidrs = body.allowed_cidrs !== undefined ? validateAllowedCidrs(body.allowed_cidrs) : cfg.allowed_cidrs;
    const idleMs = body.session_idle_ttl_ms !== undefined ? Number(body.session_idle_ttl_ms) : cfg.session_idle_ttl_ms;
    const absMs = body.session_absolute_ttl_ms !== undefined ? Number(body.session_absolute_ttl_ms) : cfg.session_absolute_ttl_ms;

    if (!Number.isInteger(idleMs) || idleMs < 60000 || idleMs > 86400000) {
      throw new ValidationError('session_idle_ttl_ms must be between 60000 (1m) and 86400000 (24h).', 'session_idle_ttl_ms');
    }
    if (!Number.isInteger(absMs) || absMs < idleMs || absMs > 604800000) {
      throw new ValidationError('session_absolute_ttl_ms must be >= session_idle_ttl_ms and <= 7 days.', 'session_absolute_ttl_ms');
    }

    const patch = {
      allowed_cidrs: nextCidrs,
      session_idle_ttl_ms: idleMs,
      session_absolute_ttl_ms: absMs,
      firewall_enabled: body.firewall_enabled !== undefined ? Boolean(body.firewall_enabled) : cfg.firewall_enabled
    };

    const res = await privClient.call('config.writeAgent', { config: patch }, { actor: session.username });
    updateCachedConfig(res.agentConfig);

    if (body.firewall_enabled !== undefined || body.allowed_cidrs !== undefined) {
      await privClient.call(
        'firewall.apply',
        {
          firewallEnabled: res.agentConfig.firewall_enabled,
          enableUfwDaemon: false,
          accessMode: res.agentConfig.access_mode,
          mgmtPort: res.agentConfig.mgmt_port,
          allowedCidrs: res.agentConfig.allowed_cidrs,
          protectedContainerPorts: []
        },
        { actor: session.username }
      );
    }

    db.appendAudit({
      actor: session.username,
      ipAddress: clientIp,
      action: 'MGMT_SECURITY_POLICY_UPDATED',
      target: 'agent.json',
      outcome: 'SUCCESS',
      details: patch
    });

    sendJson(200, { ok: true, policy: patch });
  });

  // GET /api/mgmt/v1/security/audit
  router.register('GET', '/api/mgmt/v1/security/audit', async ({ query, sendJson }) => {
    const limit = Number(query.get('limit') || 150);
    const chainIntegrity = db.verifyAuditChain();
    const entries = db.listAuditLog(limit);
    sendJson(200, {
      ok: true,
      chain_integrity: chainIntegrity,
      entries
    });
  });
}
