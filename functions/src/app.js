'use strict';

const express = require('express');
const cors = require('cors');

const { ROLES } = require('./lib/constants');
const { createCorsOptions } = require('./lib/cors');
const { HttpError, sendError } = require('./lib/errors');
const { parseLimit } = require('./lib/validation');
const {
  attachCorrelationId,
  createAuthMiddleware,
  createRequireActiveAdmin,
  requireRole,
} = require('./middleware/auth');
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

function createApiApp(deps) {
  const {
    auth,
    db,
    FieldValue,
    Timestamp,
    now = () => Date.now(),
    corsEnv = process.env,
  } = deps;
  const serviceDeps = { auth, db, FieldValue, Timestamp, now };

  const app = express();
  app.disable('x-powered-by');
  app.use(cors(createCorsOptions(corsEnv)));
  app.use(express.json({ limit: '32kb' }));
  app.use(attachCorrelationId);

  app.use((_req, res, next) => {
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Cache-Control', 'no-store');
    next();
  });

  app.get('/health', (_req, res) => {
    res.json({ status: 'ok', service: 'lifecare-api' });
  });

  const requireAuth = createAuthMiddleware(auth);
  const requireActiveAdmin = createRequireActiveAdmin(db);

  // Doctor registration & self-profile
  app.post('/doctors/register', requireAuth, async (req, res, next) => {
    try {
      const data = await registerDoctor(
        serviceDeps,
        req.user,
        req.body,
        req.correlationId,
      );
      res.status(201).json(data);
    } catch (error) {
      next(error);
    }
  });

  app.get(
    '/doctors/verified',
    requireAuth,
    requireRole(ROLES.PATIENT),
    async (req, res, next) => {
      try {
        const limit = parseLimit(req.query.limit, 50, 100);
        const search =
          typeof req.query.search === 'string' ? req.query.search : '';
        const data = await listVerifiedDoctors(serviceDeps, { search, limit });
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
    requireRole(ROLES.DOCTOR),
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
    requireRole(ROLES.DOCTOR),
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
    requireRole(ROLES.PATIENT),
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
    async (req, res, next) => {
      try {
        const data = await listPatientConsents(serviceDeps, req.user);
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
    requireRole(ROLES.DOCTOR),
    async (req, res, next) => {
      try {
        const data = await listAuthorizedPatients(
          serviceDeps,
          req.user,
          req.correlationId,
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
    requireRole(ROLES.DOCTOR),
    async (req, res, next) => {
      try {
        const data = await getAuthorizedPatientRecords(
          serviceDeps,
          req.user,
          {
            patientUid: req.params.patientUid,
            consentId: req.query.consentId,
            category: req.query.category,
            recordId: req.query.recordId,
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
    async (req, res, next) => {
      try {
        const limit = parseLimit(req.query.limit, 50, 100);
        const data = await listMyAuditLogs(serviceDeps, req.user, limit);
        res.json(data);
      } catch (error) {
        next(error);
      }
    },
  );

  // Administrator endpoints (all gated by fail-closed admins/{uid} status check)
  app.get(
    '/admin/verification-requests',
    requireAuth,
    requireActiveAdmin,
    async (req, res, next) => {
      try {
        const limit = parseLimit(req.query.limit, 50, 100);
        const status =
          typeof req.query.status === 'string' ? req.query.status.trim() : '';
        const data = await listVerificationRequests(serviceDeps, {
          status,
          limit,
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
    requireActiveAdmin,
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

  app.get(
    '/admin/audit-logs',
    requireAuth,
    requireActiveAdmin,
    async (req, res, next) => {
      try {
        const limit = parseLimit(req.query.limit, 50, 100);
        const eventType =
          typeof req.query.eventType === 'string' ? req.query.eventType : '';
        const data = await listAdminAuditLogs(serviceDeps, {
          eventType,
          limit,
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
