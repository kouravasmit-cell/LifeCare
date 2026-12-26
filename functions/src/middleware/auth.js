'use strict';

const { randomUUID } = require('node:crypto');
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
      // Even if Firebase refresh-token revocation fails during admin removal, an old
      // ID token carrying role="admin" is denied immediately when admins/{uid}.status
      // is not "active".
      const adminSnap = await db
        .collection(COLLECTIONS.ADMINS)
        .doc(req.user.uid)
        .get();

      if (
        !adminSnap.exists ||
        adminSnap.data()?.status !== ADMIN_STATUSES.ACTIVE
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

module.exports = {
  attachCorrelationId,
  createAuthMiddleware,
  createRequireActiveAdmin,
  requireRole,
};
