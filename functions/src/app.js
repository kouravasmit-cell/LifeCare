'use strict';

const express = require('express');
const cors = require('cors');

const { ROLES } = require('./lib/constants');
const { createCorsOptions } = require('./lib/cors');
const { logCloudSecurityOverrideWarnings } = require('./lib/env');
const { HttpError, sendError } = require('./lib/errors');
const { parseLimit } = require('./lib/validation');
const { createRequireAppCheck } = require('./middleware/appCheck');
const {
  attachCorrelationId,
  createAuthMiddleware,
  createRequireActiveAdmin,
  createRequireEmailVerified,
  requireRole,
} = require('./middleware/auth');
const {
  DEFAULT_RATE_LIMITS,
  createRateLimiter,
} = require('./middleware/rateLimit');
const {
  getMyDoctorProfile,
  listVerifiedDoctors,
  registerDoctor,
  resubmitDoctorVerification,
  updateMyDoctorProfile,
} = require('./services/doctorService');
const {
  decideDoctorVerification,
  listAdminAuditLogs,
  listVerificationRequests,
  syncDoctorAuthState,
} = require('./services/adminService');
const {
  grantConsent,
  listPatientConsents,
  revokeConsent,
} = require('./services/consentService');
const {
  getAuthorizedPatientRecords,
  listAuthorizedPatients,
} = require('./services/recordAccessService');
const { listMyAuditLogs } = require('./services/auditService');

function optionalStringQuery(value, label) {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== 'string') {
    throw new HttpError(400, 'invalid_input', `${label} must be text.`);
  }
  return value;
}

function createApiApp(deps) {
  const {
    appCheck = null,
    auth,
    db,
    FieldValue,
    Timestamp,
    now = () => Date.now(),
    corsEnv = process.env,
    rateLimitStore = null,
    rateLimits = {},
  } = deps;
  const effectiveRateLimits = {
    ...DEFAULT_RATE_LIMITS,
    ...rateLimits,
  };
  const serviceDeps = { auth, db, FieldValue, Timestamp, now };
  logCloudSecurityOverrideWarnings(corsEnv);

  const app = express();
  app.disable('x-powered-by');
  app.use((_req, res, next) => {
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('X-Frame-Options', 'DENY');
    res.set('Referrer-Policy', 'no-referrer');
    res.set('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
    res.set('Cache-Control', 'no-store');
    next();
  });
  app.use(cors(createCorsOptions(corsEnv)));
  app.use(express.json({ limit: '32kb' }));
  app.use(attachCorrelationId);

  app.get('/health', (_req, res) => {
    res.json({ status: 'ok', service: 'lifecare-api' });
  });

  const requireAppCheck = createRequireAppCheck(appCheck, corsEnv);
  const requireAuth = createAuthMiddleware(auth);
  const requireEmailVerified = createRequireEmailVerified(corsEnv);
  const requireActiveAdmin = createRequireActiveAdmin(db);
  const limitDoctorRegister = createRateLimiter({
    store: rateLimitStore,
    bucketName: 'doctor_register',
    windowMs: effectiveRateLimits.DOCTOR_REGISTER.windowMs,
    maxRequests: effectiveRateLimits.DOCTOR_REGISTER.maxRequests,
    env: corsEnv,
    now,
  });
  const limitDoctorSelfRead = createRateLimiter({
    store: rateLimitStore,
    bucketName: 'doctor_self_read',
    windowMs: effectiveRateLimits.DOCTOR_SELF_READ.windowMs,
    maxRequests: effectiveRateLimits.DOCTOR_SELF_READ.maxRequests,
    env: corsEnv,
    now,
  });
  const limitDoctorProfileWrite = createRateLimiter({
    store: rateLimitStore,
    bucketName: 'doctor_profile_write',
    windowMs: effectiveRateLimits.DOCTOR_PROFILE_WRITE.windowMs,
    maxRequests: effectiveRateLimits.DOCTOR_PROFILE_WRITE.maxRequests,
    env: corsEnv,
    now,
  });
  const limitDirectoryRead = createRateLimiter({
    store: rateLimitStore,
    bucketName: 'directory_read',
    windowMs: effectiveRateLimits.DIRECTORY_READ.windowMs,
    maxRequests: effectiveRateLimits.DIRECTORY_READ.maxRequests,
    env: corsEnv,
    now,
  });
  const limitConsentWrite = createRateLimiter({
    store: rateLimitStore,
    bucketName: 'consent_write',
    windowMs: effectiveRateLimits.CONSENT_WRITE.windowMs,
    maxRequests: effectiveRateLimits.CONSENT_WRITE.maxRequests,
    env: corsEnv,
    now,
  });
  const limitConsentRevoke = createRateLimiter({
    store: rateLimitStore,
    bucketName: 'consent_revoke',
    windowMs: effectiveRateLimits.CONSENT_REVOKE.windowMs,
    maxRequests: effectiveRateLimits.CONSENT_REVOKE.maxRequests,
    env: corsEnv,
    now,
  });
  const limitConsentRead = createRateLimiter({
    store: rateLimitStore,
    bucketName: 'consent_read',
    windowMs: effectiveRateLimits.CONSENT_READ.windowMs,
    maxRequests: effectiveRateLimits.CONSENT_READ.maxRequests,
    env: corsEnv,
    now,
  });
  const limitRecordRead = createRateLimiter({
    store: rateLimitStore,
    bucketName: 'record_read',
    windowMs: effectiveRateLimits.RECORD_READ.windowMs,
    maxRequests: effectiveRateLimits.RECORD_READ.maxRequests,
    env: corsEnv,
    now,
  });
  const limitAuditRead = createRateLimiter({
    store: rateLimitStore,
    bucketName: 'audit_read',
    windowMs: effectiveRateLimits.AUDIT_READ.windowMs,
    maxRequests: effectiveRateLimits.AUDIT_READ.maxRequests,
    env: corsEnv,
    now,
  });
  const limitAdminRead = createRateLimiter({
    store: rateLimitStore,
    bucketName: 'admin_read',
    windowMs: effectiveRateLimits.ADMIN_READ.windowMs,
    maxRequests: effectiveRateLimits.ADMIN_READ.maxRequests,
    env: corsEnv,
    now,
  });
  const limitAdminAction = createRateLimiter({
    store: rateLimitStore,
    bucketName: 'admin_action',
    windowMs: effectiveRateLimits.ADMIN_ACTION.windowMs,
    maxRequests: effectiveRateLimits.ADMIN_ACTION.maxRequests,
    env: corsEnv,
    now,
  });

  // Apply App Check to all routes after /health so load-balancer health probes stay reachable.
  app.use(requireAppCheck);

  // Doctor registration & self-profile
  app.post(
    '/doctors/register',
    requireAuth,
    requireEmailVerified,
    limitDoctorRegister,
    async (req, res, next) => {
    try {
      const data = await registerDoctor(
        serviceDeps,
        req.user,
        req.body,
        req.correlationId,
      );
      res.status(data.repaired ? 200 : 201).json(data);
    } catch (error) {
      next(error);
    }
  });

  app.get(
    '/doctors/verified',
    requireAuth,
    requireRole(ROLES.PATIENT),
    limitDirectoryRead,
    async (req, res, next) => {
      try {
        const limit = parseLimit(req.query.limit, 50, 100);
        const search = optionalStringQuery(req.query.search, 'Search') || '';
        const cursor = optionalStringQuery(req.query.cursor, 'Cursor');
        const data = await listVerifiedDoctors(serviceDeps, {
          search,
          limit,
          cursor,
        });
        res.json(data);
      } catch (error) {
        next(error);
      }
    },
  );

  app.get(
    '/doctors/me',
    requireAuth,
    requireRole(ROLES.DOCTOR),
    limitDoctorSelfRead,
    async (req, res, next) => {
      try {
        const data = await getMyDoctorProfile(serviceDeps, req.user);
        res.json(data);
      } catch (error) {
        next(error);
      }
    },
  );

  app.patch(
    '/doctors/me',
    requireAuth,
    requireEmailVerified,
    requireRole(ROLES.DOCTOR),
    limitDoctorProfileWrite,
    async (req, res, next) => {
      try {
        const data = await updateMyDoctorProfile(
          serviceDeps,
          req.user,
          req.body,
        );
        res.json(data);
      } catch (error) {
        next(error);
      }
    },
  );

  app.post(
    '/doctors/me/resubmit',
    requireAuth,
    requireEmailVerified,
    requireRole(ROLES.DOCTOR),
    limitDoctorRegister,
    async (req, res, next) => {
      try {
        const data = await resubmitDoctorVerification(
          serviceDeps,
          req.user,
          req.body,
          req.correlationId,
        );
        res.json(data);
      } catch (error) {
        next(error);
      }
    },
  );

  // Patient consent management
  app.post(
    '/consents',
    requireAuth,
    requireEmailVerified,
    requireRole(ROLES.PATIENT),
    limitConsentWrite,
    async (req, res, next) => {
      try {
        const data = await grantConsent(
          serviceDeps,
          req.user,
          req.body,
          req.correlationId,
        );
        res.status(201).json(data);
      } catch (error) {
        next(error);
      }
    },
  );

  app.get(
    '/consents/patient',
    requireAuth,
    requireRole(ROLES.PATIENT),
    limitConsentRead,
    async (req, res, next) => {
      try {
        const limit = parseLimit(req.query.limit, 50, 100);
        const cursor = optionalStringQuery(req.query.cursor, 'Cursor');
        const data = await listPatientConsents(serviceDeps, req.user, {
          limit,
          cursor,
        });
        res.json(data);
      } catch (error) {
        next(error);
      }
    },
  );

  app.post(
    '/consents/:consentId/revoke',
    requireAuth,
    requireRole(ROLES.PATIENT),
    limitConsentRevoke,
    async (req, res, next) => {
      try {
        const data = await revokeConsent(
          serviceDeps,
          req.user,
          req.params.consentId,
          req.correlationId,
        );
        res.json(data);
      } catch (error) {
        next(error);
      }
    },
  );

  // Doctor authorized patient & record access
  app.get(
    '/doctor/patients',
    requireAuth,
    requireEmailVerified,
    requireRole(ROLES.DOCTOR),
    limitRecordRead,
    async (req, res, next) => {
      try {
        const limit = parseLimit(req.query.limit, 50, 100);
        const cursor = optionalStringQuery(req.query.cursor, 'Cursor');
        const data = await listAuthorizedPatients(
          serviceDeps,
          req.user,
          req.correlationId,
          { limit, cursor },
        );
        res.json(data);
      } catch (error) {
        next(error);
      }
    },
  );

  app.get(
    '/doctor/patients/:patientUid/records',
    requireAuth,
    requireEmailVerified,
    requireRole(ROLES.DOCTOR),
    limitRecordRead,
    async (req, res, next) => {
      try {
        const limit = parseLimit(req.query.limit, 50, 100);
        const cursor = optionalStringQuery(req.query.cursor, 'Cursor');
        const data = await getAuthorizedPatientRecords(
          serviceDeps,
          req.user,
          {
            patientUid: req.params.patientUid,
            consentId: optionalStringQuery(req.query.consentId, 'Consent ID'),
            category: optionalStringQuery(req.query.category, 'Category'),
            recordId: optionalStringQuery(req.query.recordId, 'Record ID'),
            limit,
            cursor,
          },
          req.correlationId,
        );
        res.json(data);
      } catch (error) {
        next(error);
      }
    },
  );

  // Scoped audit logs (patient or doctor)
  app.get(
    '/audit/me',
    requireAuth,
    requireRole(ROLES.PATIENT, ROLES.DOCTOR),
    limitAuditRead,
    async (req, res, next) => {
      try {
        const limit = parseLimit(req.query.limit, 50, 100);
        const cursor = optionalStringQuery(req.query.cursor, 'Cursor');
        const data = await listMyAuditLogs(serviceDeps, req.user, {
          limit,
          cursor,
        });
        res.json(data);
      } catch (error) {
        next(error);
      }
    },
  );

  // Administrator endpoints (all gated by email verification in prod + fail-closed admins/{uid} check)
  app.get(
    '/admin/verification-requests',
    requireAuth,
    requireEmailVerified,
    requireActiveAdmin,
    limitAdminRead,
    async (req, res, next) => {
      try {
        const limit = parseLimit(req.query.limit, 50, 100);
        const cursor = optionalStringQuery(req.query.cursor, 'Cursor');
        const status = (
          optionalStringQuery(req.query.status, 'Status') || ''
        ).trim();
        const data = await listVerificationRequests(serviceDeps, {
          status,
          limit,
          cursor,
        });
        res.json(data);
      } catch (error) {
        next(error);
      }
    },
  );

  app.post(
    '/admin/doctors/:doctorUid/decision',
    requireAuth,
    requireEmailVerified,
    requireActiveAdmin,
    limitAdminAction,
    async (req, res, next) => {
      try {
        const data = await decideDoctorVerification(
          serviceDeps,
          req.user,
          req.params.doctorUid,
          req.body,
          req.correlationId,
        );
        res.json(data);
      } catch (error) {
        next(error);
      }
    },
  );

  app.post(
    '/admin/doctors/:doctorUid/sync-auth',
    requireAuth,
    requireEmailVerified,
    requireActiveAdmin,
    limitAdminAction,
    async (req, res, next) => {
      try {
        const data = await syncDoctorAuthState(
          serviceDeps,
          req.user,
          req.params.doctorUid,
          req.correlationId,
        );
        res.json(data);
      } catch (error) {
        next(error);
      }
    },
  );

  app.get(
    '/admin/audit-logs',
    requireAuth,
    requireEmailVerified,
    requireActiveAdmin,
    limitAdminRead,
    async (req, res, next) => {
      try {
        const limit = parseLimit(req.query.limit, 50, 100);
        const cursor = optionalStringQuery(req.query.cursor, 'Cursor');
        const eventType = (
          optionalStringQuery(req.query.eventType, 'Event type') || ''
        ).trim();
        const data = await listAdminAuditLogs(serviceDeps, {
          eventType,
          limit,
          cursor,
        });
        res.json(data);
      } catch (error) {
        next(error);
      }
    },
  );

  app.use((_req, _res, next) => {
    next(new HttpError(404, 'not_found', 'Endpoint not found.'));
  });

  app.use((error, req, res, _next) => {
    sendError(res, error, req.correlationId);
  });

  return app;
}

module.exports = {
  createApiApp,
};
