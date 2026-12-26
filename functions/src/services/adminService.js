'use strict';

const {
  ALLOWED_DOCTOR_TRANSITIONS,
  AUDIT_EVENT_TYPES,
  COLLECTIONS,
  CREDENTIAL_VERIFICATION_STATES,
  DOCTOR_STATUSES,
  ROLES,
} = require('../lib/constants');
const { HttpError } = require('../lib/errors');
const { writeAuditLogInTransaction } = require('../lib/audit');
const {
  requireDocumentId,
  timestampToIso,
  validateAdminDecisionInput,
} = require('../lib/validation');
const { sanitizeDoctorProfile } = require('./doctorService');

function decisionEventType(decision) {
  if (decision === DOCTOR_STATUSES.VERIFIED) {
    return AUDIT_EVENT_TYPES.VERIFICATION_APPROVED;
  }
  if (decision === DOCTOR_STATUSES.REJECTED) {
    return AUDIT_EVENT_TYPES.VERIFICATION_REJECTED;
  }
  return AUDIT_EVENT_TYPES.DOCTOR_SUSPENDED;
}

async function listVerificationRequests({ db }, { status = '', limit = 50 }) {
  let queryRef = db.collection(COLLECTIONS.DOCTORS);
  const allowedStatuses = new Set(Object.values(DOCTOR_STATUSES));
  if (status && allowedStatuses.has(status)) {
    queryRef = queryRef.where('status', '==', status);
  }
  const snapshot = await queryRef.limit(limit).get();

  return {
    doctors: snapshot.docs.map((doc) => sanitizeDoctorProfile(doc.data())),
  };
}

async function decideDoctorVerification(
  { auth, db, FieldValue },
  adminUser,
  rawDoctorUid,
  body,
  correlationId,
) {
  const doctorUid = requireDocumentId(rawDoctorUid, 'Doctor ID');
  if (adminUser.uid === doctorUid) {
    throw new HttpError(
      403,
      'self_approval_forbidden',
      'Administrators cannot approve, reject, or suspend their own account.',
    );
  }

  const { decision, reason, verificationMethod, evidenceReference } =
    validateAdminDecisionInput(body);

  let updatedDoctor;
  await db.runTransaction(async (tx) => {
    const doctorRef = db.collection(COLLECTIONS.DOCTORS).doc(doctorUid);
    const doctorSnap = await tx.get(doctorRef);

    if (!doctorSnap.exists) {
      throw new HttpError(404, 'doctor_not_found', 'Doctor account not found.');
    }

    const current = doctorSnap.data();
    const allowedNext = ALLOWED_DOCTOR_TRANSITIONS[current.status] || [];
    if (!allowedNext.includes(decision)) {
      throw new HttpError(
        409,
        'invalid_transition',
        `Cannot transition doctor status from "${current.status}" to "${decision}".`,
      );
    }

    const now = FieldValue.serverTimestamp();
    const isApproving = decision === DOCTOR_STATUSES.VERIFIED;
    const doctorUpdates = {
      status: decision,
      statusReason: reason,
      verificationOutcome: decision,
      credentialVerificationState: isApproving
        ? CREDENTIAL_VERIFICATION_STATES.INDEPENDENTLY_VERIFIED
        : decision === DOCTOR_STATUSES.REJECTED
          ? CREDENTIAL_VERIFICATION_STATES.REJECTED
          : current.credentialVerificationState ||
            CREDENTIAL_VERIFICATION_STATES.SELF_REPORTED,
      verificationMethod: isApproving
        ? verificationMethod
        : current.verificationMethod || null,
      evidenceReference: isApproving
        ? evidenceReference
        : current.evidenceReference || null,
      updatedAt: now,
      verifiedAt: isApproving ? now : current.verifiedAt || null,
      verifiedByUid: isApproving ? adminUser.uid : current.verifiedByUid || null,
    };
    tx.update(doctorRef, doctorUpdates);

    const directoryRef = db
      .collection(COLLECTIONS.DOCTOR_DIRECTORY)
      .doc(doctorUid);
    if (decision === DOCTOR_STATUSES.VERIFIED) {
      tx.set(directoryRef, {
        doctorUid,
        fullName: current.fullName,
        specialization: current.specialization,
        clinicName: current.clinicName,
        issuingCouncil: current.issuingCouncil,
        status: DOCTOR_STATUSES.VERIFIED,
        updatedAt: now,
      });
    } else {
      tx.delete(directoryRef);
    }

    if (current.latestRequestId) {
      const reqRef = db
        .collection(COLLECTIONS.VERIFICATION_REQUESTS)
        .doc(current.latestRequestId);
      const reqSnap = await tx.get(reqRef);
      if (reqSnap.exists) {
        tx.update(reqRef, {
          status: decision,
          verificationOutcome: decision,
          credentialVerificationState: doctorUpdates.credentialVerificationState,
          verificationMethod: doctorUpdates.verificationMethod,
          evidenceReference: doctorUpdates.evidenceReference,
          reviewNotes: reason,
          reviewedByUid: adminUser.uid,
          reviewedAt: now,
        });
      }
    }

    writeAuditLogInTransaction(tx, db, FieldValue, {
      eventType: decisionEventType(decision),
      actorUid: adminUser.uid,
      actorRole: ROLES.ADMIN,
      targetUid: doctorUid,
      operation: `DOCTOR_${decision.toUpperCase()}`,
      doctorUid,
      result: 'allowed',
      reasonCode: isApproving
        ? `VERIFIED_${verificationMethod.toUpperCase()}`
        : decision.toUpperCase(),
      correlationId,
    });

    updatedDoctor = { ...current, ...doctorUpdates };
  });

  await auth.setCustomUserClaims(doctorUid, {
    role: ROLES.DOCTOR,
    doctorStatus: decision,
  });

  // Immediately revoke existing sessions on reject or suspend.
  if (
    decision === DOCTOR_STATUSES.REJECTED ||
    decision === DOCTOR_STATUSES.SUSPENDED
  ) {
    await auth.revokeRefreshTokens(doctorUid);
  }

  return {
    doctor: sanitizeDoctorProfile(updatedDoctor),
  };
}

async function listAdminAuditLogs({ db }, { eventType = '', limit = 50 }) {
  let queryRef = db.collection(COLLECTIONS.AUDIT_LOGS);
  if (eventType && typeof eventType === 'string') {
    queryRef = queryRef.where('eventType', '==', eventType.trim());
  }
  const snapshot = await queryRef.limit(limit).get();

  const logs = snapshot.docs
    .map((doc) => {
      const d = doc.data();
      return {
        eventId: d.eventId,
        eventType: d.eventType,
        actorUid: d.actorUid || null,
        actorRole: d.actorRole || 'unknown',
        patientUid: d.patientUid || null,
        doctorUid: d.doctorUid || null,
        consentId: d.consentId || null,
        recordId: d.recordId || null,
        result: d.result,
        reasonCode: d.reasonCode || null,
        correlationId: d.correlationId || null,
        timestamp: timestampToIso(d.timestamp),
      };
    })
    .sort((a, b) => (b.timestamp || '').localeCompare(a.timestamp || ''));

  return { logs };
}

module.exports = {
  listVerificationRequests,
  decideDoctorVerification,
  listAdminAuditLogs,
};
