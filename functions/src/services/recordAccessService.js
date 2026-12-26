'use strict';

const {
  AUDIT_EVENT_TYPES,
  COLLECTIONS,
  CONSENT_SCOPES,
  CONSENT_STATUSES,
  DOCTOR_STATUSES,
  ROLES,
} = require('../lib/constants');
const { HttpError } = require('../lib/errors');
const { writeAuditLog } = require('../lib/audit');
const {
  requireDocumentId,
  timestampToIso,
  timestampToMillis,
} = require('../lib/validation');

function sanitizeRecord(id, data) {
  return {
    id,
    patientUid: data.patientUid,
    title: data.title || '',
    category: data.category || '',
    doctorName: data.doctorName || '',
    hospitalName: data.hospitalName || '',
    visitDate: data.visitDate || '',
    diagnosis: data.diagnosis || '',
    submittedByRole: data.submittedByRole || 'patient',
    verificationStatus: data.verificationStatus || 'unverified',
    createdAt: timestampToIso(data.createdAt),
  };
}

async function verifyActiveDoctor(db, FieldValue, user, correlationId) {
  const doctorSnap = await db
    .collection(COLLECTIONS.DOCTORS)
    .doc(user.uid)
    .get();

  if (!doctorSnap.exists) {
    await writeAuditLog(db, FieldValue, {
      eventType: AUDIT_EVENT_TYPES.RECORD_ACCESS_DENIED,
      actorUid: user.uid,
      actorRole: user.role,
      doctorUid: user.uid,
      result: 'denied',
      reasonCode: 'DOCTOR_PROFILE_MISSING',
      correlationId,
    });
    throw new HttpError(
      403,
      'doctor_not_verified',
      'A verified doctor account is required.',
    );
  }

  const doctor = doctorSnap.data();
  if (doctor.role !== ROLES.DOCTOR || doctor.status !== DOCTOR_STATUSES.VERIFIED) {
    await writeAuditLog(db, FieldValue, {
      eventType: AUDIT_EVENT_TYPES.RECORD_ACCESS_DENIED,
      actorUid: user.uid,
      actorRole: user.role,
      doctorUid: user.uid,
      result: 'denied',
      reasonCode: `DOCTOR_STATUS_${String(doctor.status || 'UNKNOWN').toUpperCase()}`,
      correlationId,
    });
    throw new HttpError(
      403,
      'doctor_not_verified',
      'Only verified, active doctors may access patient records.',
    );
  }

  return doctor;
}

async function listAuthorizedPatients({ db, FieldValue, now }, user, correlationId) {
  await verifyActiveDoctor(db, FieldValue, user, correlationId);
  const nowMs = now();

  const snapshot = await db
    .collection(COLLECTIONS.PATIENT_CONSENTS)
    .where('doctorUid', '==', user.uid)
    .where('status', '==', CONSENT_STATUSES.ACTIVE)
    .get();

  const activeConsents = snapshot.docs
    .map((doc) => doc.data())
    .filter((consent) => {
      if (consent.revokedAt) return false;
      const expiresMs = timestampToMillis(consent.expiresAt);
      return Boolean(expiresMs && expiresMs > nowMs);
    });

  const patientEntries = await Promise.all(
    activeConsents.map(async (consent) => {
      const patientSnap = await db
        .collection(COLLECTIONS.USERS)
        .doc(consent.patientUid)
        .get();
      if (!patientSnap.exists) {
        return null;
      }
      const patientData = patientSnap.data();
      return {
        consentId: consent.consentId,
        patientUid: consent.patientUid,
        patientName: patientData.fullName || 'LifeCare patient',
        scopeType: consent.scopeType,
        allowedCategories: Array.isArray(consent.allowedCategories)
          ? consent.allowedCategories
          : [],
        allowedRecordCount: Array.isArray(consent.allowedRecordIds)
          ? consent.allowedRecordIds.length
          : 0,
        expiresAt: timestampToIso(consent.expiresAt),
      };
    }),
  );

  return {
    patients: patientEntries.filter(Boolean),
  };
}

/**
 * 10-step server-side authorization checklist for doctor medical-record access.
 * Never trusts client role, doctorUid, patientUid, verification status, or consent status.
 */
async function getAuthorizedPatientRecords(
  { db, FieldValue, now },
  user,
  { patientUid: rawPatientUid, consentId: rawConsentId, category, recordId },
  correlationId,
) {
  const doctorUid = user.uid;
  const patientUid = requireDocumentId(rawPatientUid, 'Patient ID');
  const consentId =
    typeof rawConsentId === 'string' && rawConsentId.trim()
      ? requireDocumentId(rawConsentId, 'Consent ID')
      : null;

  // Step 1: Verified in auth middleware (verifyIdToken(token, true)).
  // Step 2: Requester is a verified and active doctor in Firestore.
  await verifyActiveDoctor(db, FieldValue, user, correlationId);

  if (!consentId) {
    await writeAuditLog(db, FieldValue, {
      eventType: AUDIT_EVENT_TYPES.RECORD_ACCESS_DENIED,
      actorUid: doctorUid,
      actorRole: ROLES.DOCTOR,
      patientUid,
      doctorUid,
      result: 'denied',
      reasonCode: 'MISSING_CONSENT_ID',
      correlationId,
    });
    throw new HttpError(
      403,
      'consent_required',
      'An active patient consent is required to view medical records.',
    );
  }

  // Step 3: Patient exists.
  const patientSnap = await db
    .collection(COLLECTIONS.USERS)
    .doc(patientUid)
    .get();
  if (!patientSnap.exists) {
    await writeAuditLog(db, FieldValue, {
      eventType: AUDIT_EVENT_TYPES.RECORD_ACCESS_DENIED,
      actorUid: doctorUid,
      actorRole: ROLES.DOCTOR,
      patientUid,
      doctorUid,
      consentId,
      result: 'denied',
      reasonCode: 'PATIENT_NOT_FOUND',
      correlationId,
    });
    throw new HttpError(403, 'access_denied', 'Access to patient records is denied.');
  }

  // Step 4: Consent exists and binds this doctor.
  const consentSnap = await db
    .collection(COLLECTIONS.PATIENT_CONSENTS)
    .doc(consentId)
    .get();
  if (!consentSnap.exists) {
    await writeAuditLog(db, FieldValue, {
      eventType: AUDIT_EVENT_TYPES.RECORD_ACCESS_DENIED,
      actorUid: doctorUid,
      actorRole: ROLES.DOCTOR,
      patientUid,
      doctorUid,
      consentId,
      result: 'denied',
      reasonCode: 'CONSENT_NOT_FOUND',
      correlationId,
    });
    throw new HttpError(403, 'access_denied', 'Access to patient records is denied.');
  }

  const consent = consentSnap.data();
  if (consent.doctorUid !== doctorUid) {
    await writeAuditLog(db, FieldValue, {
      eventType: AUDIT_EVENT_TYPES.RECORD_ACCESS_DENIED,
      actorUid: doctorUid,
      actorRole: ROLES.DOCTOR,
      patientUid,
      doctorUid,
      consentId,
      result: 'denied',
      reasonCode: 'DOCTOR_UID_MISMATCH',
      correlationId,
    });
    throw new HttpError(403, 'access_denied', 'Access to patient records is denied.');
  }

  // Step 9 (early check before disclosing anything): Requested patient UID matches consent.
  if (consent.patientUid !== patientUid) {
    await writeAuditLog(db, FieldValue, {
      eventType: AUDIT_EVENT_TYPES.RECORD_ACCESS_DENIED,
      actorUid: doctorUid,
      actorRole: ROLES.DOCTOR,
      patientUid,
      doctorUid,
      consentId,
      result: 'denied',
      reasonCode: 'PATIENT_UID_MISMATCH',
      correlationId,
    });
    throw new HttpError(403, 'access_denied', 'Access to patient records is denied.');
  }

  // Step 5 & 7: Consent is active and has not been revoked.
  if (consent.status !== CONSENT_STATUSES.ACTIVE || consent.revokedAt) {
    await writeAuditLog(db, FieldValue, {
      eventType: AUDIT_EVENT_TYPES.RECORD_ACCESS_DENIED,
      actorUid: doctorUid,
      actorRole: ROLES.DOCTOR,
      patientUid,
      doctorUid,
      consentId,
      result: 'denied',
      reasonCode: 'CONSENT_REVOKED',
      correlationId,
    });
    throw new HttpError(
      403,
      'consent_revoked',
      'Patient consent has been revoked.',
    );
  }

  // Step 6: Consent has not expired.
  const nowMs = now();
  const expiresMs = timestampToMillis(consent.expiresAt);
  if (!expiresMs || expiresMs <= nowMs) {
    await writeAuditLog(db, FieldValue, {
      eventType: AUDIT_EVENT_TYPES.EXPIRED_CONSENT_ATTEMPT,
      actorUid: doctorUid,
      actorRole: ROLES.DOCTOR,
      patientUid,
      doctorUid,
      consentId,
      result: 'denied',
      reasonCode: 'CONSENT_EXPIRED',
      correlationId,
    });
    throw new HttpError(
      403,
      'consent_expired',
      'Patient consent has expired.',
    );
  }

  // Step 8 & 10: Enforce explicit scope ("categories" or "records" only).
  let records = [];
  if (consent.scopeType === CONSENT_SCOPES.CATEGORIES) {
    const allowedCategories = Array.isArray(consent.allowedCategories)
      ? consent.allowedCategories
      : [];
    const allowedSet = new Set(allowedCategories);

    if (allowedSet.size === 0) {
      await writeAuditLog(db, FieldValue, {
        eventType: AUDIT_EVENT_TYPES.RECORD_ACCESS_DENIED,
        actorUid: doctorUid,
        actorRole: ROLES.DOCTOR,
        patientUid,
        doctorUid,
        consentId,
        result: 'denied',
        reasonCode: 'EMPTY_SCOPE',
        correlationId,
      });
      throw new HttpError(403, 'access_denied', 'Access scope is invalid.');
    }

    if (category !== undefined && String(category).trim() !== '') {
      const requestedCategory = String(category).trim();
      if (!allowedSet.has(requestedCategory)) {
        await writeAuditLog(db, FieldValue, {
          eventType: AUDIT_EVENT_TYPES.RECORD_ACCESS_DENIED,
          actorUid: doctorUid,
          actorRole: ROLES.DOCTOR,
          patientUid,
          doctorUid,
          consentId,
          result: 'denied',
          reasonCode: 'CATEGORY_OUT_OF_SCOPE',
          correlationId,
        });
        throw new HttpError(
          403,
          'out_of_scope',
          'Requested category is outside patient consent.',
        );
      }
    }

    const snapshot = await db
      .collection(COLLECTIONS.MEDICAL_RECORDS)
      .where('patientUid', '==', consent.patientUid)
      .get();

    const filterCategory =
      category !== undefined && String(category).trim() !== ''
        ? String(category).trim()
        : null;

    records = snapshot.docs
      .filter((doc) => {
        const data = doc.data();
        if (data.patientUid !== consent.patientUid) return false;
        if (!allowedSet.has(data.category)) return false;
        if (filterCategory && data.category !== filterCategory) return false;
        return true;
      })
      .map((doc) => sanitizeRecord(doc.id, doc.data()))
      .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
  } else if (consent.scopeType === CONSENT_SCOPES.RECORDS) {
    const allowedRecordIds = Array.isArray(consent.allowedRecordIds)
      ? consent.allowedRecordIds
      : [];
    const allowedSet = new Set(allowedRecordIds);

    if (allowedSet.size === 0) {
      await writeAuditLog(db, FieldValue, {
        eventType: AUDIT_EVENT_TYPES.RECORD_ACCESS_DENIED,
        actorUid: doctorUid,
        actorRole: ROLES.DOCTOR,
        patientUid,
        doctorUid,
        consentId,
        result: 'denied',
        reasonCode: 'EMPTY_SCOPE',
        correlationId,
      });
      throw new HttpError(403, 'access_denied', 'Access scope is invalid.');
    }

    let idsToFetch = [...allowedSet];
    if (recordId !== undefined && String(recordId).trim() !== '') {
      const requestedId = requireDocumentId(String(recordId), 'Record ID');
      if (!allowedSet.has(requestedId)) {
        await writeAuditLog(db, FieldValue, {
          eventType: AUDIT_EVENT_TYPES.RECORD_ACCESS_DENIED,
          actorUid: doctorUid,
          actorRole: ROLES.DOCTOR,
          patientUid,
          doctorUid,
          consentId,
          recordId: requestedId,
          result: 'denied',
          reasonCode: 'RECORD_OUT_OF_SCOPE',
          correlationId,
        });
        throw new HttpError(
          403,
          'out_of_scope',
          'Requested record is outside patient consent.',
        );
      }
      idsToFetch = [requestedId];
    }

    const snaps = await Promise.all(
      idsToFetch.map((id) =>
        db.collection(COLLECTIONS.MEDICAL_RECORDS).doc(id).get(),
      ),
    );
    records = snaps
      .filter((snap) => snap.exists && snap.data().patientUid === consent.patientUid)
      .map((snap) => sanitizeRecord(snap.id, snap.data()))
      .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
  } else {
    await writeAuditLog(db, FieldValue, {
      eventType: AUDIT_EVENT_TYPES.RECORD_ACCESS_DENIED,
      actorUid: doctorUid,
      actorRole: ROLES.DOCTOR,
      patientUid,
      doctorUid,
      consentId,
      result: 'denied',
      reasonCode: 'UNSUPPORTED_SCOPE',
      correlationId,
    });
    throw new HttpError(403, 'access_denied', 'Access scope is not permitted.');
  }

  // Write audit log without copying medical record contents.
  await writeAuditLog(db, FieldValue, {
    eventType: AUDIT_EVENT_TYPES.RECORD_ACCESS_GRANTED,
    actorUid: doctorUid,
    actorRole: ROLES.DOCTOR,
    patientUid,
    doctorUid,
    consentId,
    recordId: records.length === 1 ? records[0].id : null,
    result: 'allowed',
    reasonCode: `SCOPE_${consent.scopeType.toUpperCase()}`,
    correlationId,
  });

  const patientData = patientSnap.data();
  return {
    patient: {
      patientUid,
      patientName: patientData.fullName || 'LifeCare patient',
    },
    consent: {
      consentId,
      scopeType: consent.scopeType,
      allowedCategories: Array.isArray(consent.allowedCategories)
        ? consent.allowedCategories
        : [],
      allowedRecordCount: Array.isArray(consent.allowedRecordIds)
        ? consent.allowedRecordIds.length
        : 0,
      expiresAt: timestampToIso(consent.expiresAt),
    },
    records,
  };
}

module.exports = {
  verifyActiveDoctor,
  listAuthorizedPatients,
  getAuthorizedPatientRecords,
};
