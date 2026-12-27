'use strict';

const { randomUUID } = require('node:crypto');
const {
  AUDIT_EVENT_TYPES,
  COLLECTIONS,
  CONSENT_SCOPES,
  CONSENT_STATUSES,
  DOCTOR_STATUSES,
  ROLES,
} = require('../lib/constants');
const { HttpError } = require('../lib/errors');
const { writeAuditLogInTransaction } = require('../lib/audit');
const { resolveCursorSnapshot, slicePageDocs } = require('../lib/pagination');
const {
  requireDocumentId,
  timestampToIso,
  timestampToMillis,
  validateGrantConsentInput,
} = require('../lib/validation');

function computeEffectiveConsentStatus(consent, nowMs) {
  if (consent.status === CONSENT_STATUSES.REVOKED || consent.revokedAt) {
    return 'revoked';
  }
  const expiresMs = timestampToMillis(consent.expiresAt);
  if (!expiresMs || expiresMs <= nowMs) {
    return 'expired';
  }
  return 'active';
}

function sanitizeConsent(consent, nowMs) {
  return {
    consentId: consent.consentId,
    patientUid: consent.patientUid,
    doctorUid: consent.doctorUid,
    doctorName: consent.doctorName || '',
    doctorSpecialization: consent.doctorSpecialization || '',
    doctorClinic: consent.doctorClinic || '',
    scopeType: consent.scopeType,
    allowedCategories: Array.isArray(consent.allowedCategories)
      ? consent.allowedCategories
      : [],
    allowedRecordIds: Array.isArray(consent.allowedRecordIds)
      ? consent.allowedRecordIds
      : [],
    status: consent.status,
    effectiveStatus: computeEffectiveConsentStatus(consent, nowMs),
    createdAt: timestampToIso(consent.createdAt),
    expiresAt: timestampToIso(consent.expiresAt),
    revokedAt: timestampToIso(consent.revokedAt),
  };
}

async function grantConsent(
  { db, FieldValue, Timestamp, now },
  patientUser,
  body,
  correlationId,
) {
  const nowMs = now();
  const input = validateGrantConsentInput(body, nowMs);
  const patientUid = patientUser.uid;

  if (input.doctorUid === patientUid) {
    throw new HttpError(
      400,
      'invalid_input',
      'You cannot grant consent to your own account.',
    );
  }

  const consentId = randomUUID();
  let createdConsent;

  await db.runTransaction(async (tx) => {
    const patientRef = db.collection(COLLECTIONS.USERS).doc(patientUid);
    const doctorRef = db.collection(COLLECTIONS.DOCTORS).doc(input.doctorUid);
    const [patientSnap, doctorSnap] = await Promise.all([
      tx.get(patientRef),
      tx.get(doctorRef),
    ]);

    if (!patientSnap.exists) {
      throw new HttpError(
        403,
        'patient_profile_required',
        'A valid patient profile is required to grant consent.',
      );
    }

    if (!doctorSnap.exists) {
      throw new HttpError(
        404,
        'doctor_not_found',
        'The selected doctor could not be found.',
      );
    }

    const doctor = doctorSnap.data();
    if (
      doctor.role !== ROLES.DOCTOR ||
      doctor.status !== DOCTOR_STATUSES.VERIFIED
    ) {
      throw new HttpError(
        403,
        'doctor_not_verified',
        'Consent can only be granted to a verified, active doctor.',
      );
    }

    if (input.scopeType === CONSENT_SCOPES.RECORDS) {
      const recordRefs = input.allowedRecordIds.map((id) =>
        db.collection(COLLECTIONS.MEDICAL_RECORDS).doc(id),
      );
      const recordSnaps = await Promise.all(
        recordRefs.map((ref) => tx.get(ref)),
      );
      for (const snap of recordSnaps) {
        if (!snap.exists || snap.data().patientUid !== patientUid) {
          // Uniform message prevents probing whether another patient's record ID exists.
          throw new HttpError(
            403,
            'invalid_record_scope',
            'One or more selected records cannot be shared.',
          );
        }
      }
    }

    const serverNow = FieldValue.serverTimestamp();
    const consentDoc = {
      consentId,
      patientUid,
      doctorUid: input.doctorUid,
      doctorName: doctor.fullName || '',
      doctorSpecialization: doctor.specialization || '',
      doctorClinic: doctor.clinicName || '',
      scopeType: input.scopeType,
      allowedCategories: input.allowedCategories,
      allowedRecordIds: input.allowedRecordIds,
      status: CONSENT_STATUSES.ACTIVE,
      createdAt: serverNow,
      expiresAt: Timestamp.fromDate(input.expiresAtDate),
      revokedAt: null,
      revokedByUid: null,
      updatedAt: serverNow,
    };

    tx.set(db.collection(COLLECTIONS.PATIENT_CONSENTS).doc(consentId), consentDoc);
    writeAuditLogInTransaction(tx, db, FieldValue, {
      eventType: AUDIT_EVENT_TYPES.CONSENT_GRANTED,
      actorUid: patientUid,
      actorRole: ROLES.PATIENT,
      patientUid,
      doctorUid: input.doctorUid,
      consentId,
      result: 'allowed',
      correlationId,
    });

    createdConsent = consentDoc;
  });

  return {
    consent: sanitizeConsent(createdConsent, nowMs),
  };
}

async function listPatientConsents(
  { db, now },
  patientUser,
  { limit = 50, cursor = null } = {},
) {
  const nowMs = now();
  const cursorSnap = await resolveCursorSnapshot(
    db,
    COLLECTIONS.PATIENT_CONSENTS,
    cursor,
    (data) => data?.patientUid === patientUser.uid,
  );
  let queryRef = db
    .collection(COLLECTIONS.PATIENT_CONSENTS)
    .where('patientUid', '==', patientUser.uid)
    .orderBy('createdAt', 'desc');
  if (cursorSnap) {
    queryRef = queryRef.startAfter(cursorSnap);
  }
  const snapshot = await queryRef.limit(limit + 1).get();
  const { pageDocs, nextCursor, hasMore } = slicePageDocs(snapshot.docs, limit);

  return {
    consents: pageDocs.map((doc) => sanitizeConsent(doc.data(), nowMs)),
    nextCursor,
    hasMore,
  };
}

async function revokeConsent(
  { db, FieldValue, now },
  patientUser,
  rawConsentId,
  correlationId,
) {
  const consentId = requireDocumentId(rawConsentId, 'Consent ID');
  const patientUid = patientUser.uid;
  let updated;

  await db.runTransaction(async (tx) => {
    const consentRef = db
      .collection(COLLECTIONS.PATIENT_CONSENTS)
      .doc(consentId);
    const consentSnap = await tx.get(consentRef);

    if (!consentSnap.exists) {
      throw new HttpError(404, 'consent_not_found', 'Consent not found.');
    }

    const current = consentSnap.data();
    if (current.patientUid !== patientUid) {
      throw new HttpError(
        403,
        'forbidden',
        'You do not have permission to revoke this consent.',
      );
    }

    if (current.status === CONSENT_STATUSES.REVOKED) {
      updated = current;
      return;
    }

    const serverNow = FieldValue.serverTimestamp();
    const updates = {
      status: CONSENT_STATUSES.REVOKED,
      revokedAt: serverNow,
      revokedByUid: patientUid,
      updatedAt: serverNow,
    };

    tx.update(consentRef, updates);
    writeAuditLogInTransaction(tx, db, FieldValue, {
      eventType: AUDIT_EVENT_TYPES.CONSENT_REVOKED,
      actorUid: patientUid,
      actorRole: ROLES.PATIENT,
      patientUid,
      doctorUid: current.doctorUid,
      consentId,
      result: 'allowed',
      correlationId,
    });

    updated = { ...current, ...updates };
  });

  return {
    consent: sanitizeConsent(updated, now()),
  };
}

module.exports = {
  computeEffectiveConsentStatus,
  sanitizeConsent,
  grantConsent,
  listPatientConsents,
  revokeConsent,
};
