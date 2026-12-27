'use strict';

const { randomUUID } = require('node:crypto');
const { isLocalDevEnvironment } = require('../lib/cors');
const { HttpError } = require('../lib/errors');
const { ADMIN_STATUSES, COLLECTIONS, ROLES } = require('../lib/constants');

function attachCorrelationId(req, res, next) {
  const incoming = req.get('x-correlation-id');
  const valid =
    typeof incoming === 'string' && /^[A-Za-z0-9._-]{8,64}$/.test(incoming);
  const correlationId = valid ? incoming : randomUUID();
  req.correlationId = correlationId;
  res.set('x-correlation-id', correlationId);
  next();
}

function createAuthMiddleware(auth) {
  return async function requireAuth(req, _res, next) {
    try {
      const header = req.get('authorization') || '';
      if (!header.startsWith('Bearer ')) {
        throw new HttpError(
          401,
          'unauthenticated',
          'Authentication is required.',
        );
      }

      const token = header.slice('Bearer '.length).trim();
      if (!token) {
        throw new HttpError(
          401,
          'unauthenticated',
          'Authentication token is missing.',
        );
      }

      // Check token revocation so rejected/suspended/logged-out sessions fail immediately.
      const decoded = await auth.verifyIdToken(token, true);
      if (!decoded || !decoded.uid) {
        throw new HttpError(
          401,
          'unauthenticated',
          'Authentication token is invalid.',
        );
      }

      const claimRole = decoded.role;
      const role =
        claimRole === ROLES.ADMIN || claimRole === ROLES.DOCTOR
          ? claimRole
          : ROLES.PATIENT;

      req.user = {
        uid: decoded.uid,
        email: decoded.email || '',
        emailVerified: decoded.email_verified === true,
        role,
        claims: decoded,
      };
      next();
    } catch (error) {
      if (error instanceof HttpError) {
        return next(error);
      }
      return next(
        new HttpError(
          401,
          'unauthenticated',
          'Your session is invalid or expired. Please sign in again.',
        ),
      );
    }
  };
}

function requireRole(...allowedRoles) {
  const roleSet = new Set(allowedRoles);
  return function enforceRole(req, _res, next) {
    if (!req.user || !roleSet.has(req.user.role)) {
      return next(
        new HttpError(
          403,
          'forbidden',
          'You do not have permission to perform this action.',
        ),
      );
    }
    return next();
  };
}

function createRequireActiveAdmin(db) {
  return async function requireActiveAdmin(req, _res, next) {
    try {
      if (!req.user || req.user.role !== ROLES.ADMIN) {
        return next(
          new HttpError(
            403,
            'forbidden',
            'You do not have permission to perform this action.',
          ),
        );
      }

      // Fail-closed server-side authorization gate independent of old token claims.
      // Requires BOTH admins/{uid}.status === "active" AND matching fencing-token
      // generation (decoded.adminGen === admins/{uid}.activeGeneration).
      // Even if a stale grant RPC lands an old role="admin" claim in Firebase Auth
      // after a revoke (or even after a later re-grant), mismatched or missing
      // adminGen is denied immediately with HTTP 403.
      const adminSnap = await db
        .collection(COLLECTIONS.ADMINS)
        .doc(req.user.uid)
        .get();
      const adminData = adminSnap.exists ? adminSnap.data() : null;
      const activeGeneration = adminData?.activeGeneration;
      const tokenAdminGen = req.user.claims?.adminGen;

      if (
        !adminSnap.exists ||
        adminData?.status !== ADMIN_STATUSES.ACTIVE ||
        !Number.isInteger(activeGeneration) ||
        activeGeneration < 1 ||
        tokenAdminGen !== activeGeneration
      ) {
        return next(
          new HttpError(
            403,
            'admin_inactive',
            'Administrator access is not active for this account.',
          ),
        );
      }

      return next();
    } catch {
      return next(
        new HttpError(
          403,
          'admin_inactive',
          'Administrator authorization could not be verified.',
        ),
      );
    }
  };
}

function isEmailVerificationRequired(env = process.env) {
  if (env.REQUIRE_EMAIL_VERIFICATION === 'true') {
    return true;
  }
  if (env.REQUIRE_EMAIL_VERIFICATION === 'false') {
    return false;
  }
  // Fail closed in production by default; stay non-blocking only in local
  // emulator/dev/test runs unless explicitly enabled.
  return !isLocalDevEnvironment(env);
}

function createRequireEmailVerified(env = process.env) {
  const required = isEmailVerificationRequired(env);
  return function requireEmailVerified(req, _res, next) {
    if (!required) {
      return next();
    }
    if (!req.user || req.user.emailVerified !== true) {
      return next(
        new HttpError(
          403,
          'email_not_verified',
          'Please verify your email address and sign in again to continue.',
        ),
      );
    }
    return next();
  };
}

module.exports = {
  attachCorrelationId,
  createAuthMiddleware,
  createRequireActiveAdmin,
  createRequireEmailVerified,
  isEmailVerificationRequired,
  requireRole,
};
