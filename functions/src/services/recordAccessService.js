'use strict';

const {
  AUDIT_EVENT_TYPES,
  COLLECTIONS,
  CONSENT_SCOPES,
  CONSENT_STATUSES,
  DOCTOR_STATUSES,
  MAX_ALLOWED_RECORD_IDS,
  ROLES,
} = require('../lib/constants');
const { HttpError } = require('../lib/errors');
const { writeAuditLog } = require('../lib/audit');
const { resolveCursorSnapshot, slicePageDocs } = require('../lib/pagination');
const {
  requireDocumentId,
  timestampToIso,
  timestampToMillis,
} = require('../lib/validation');

const MAX_CONSENT_SCAN_BATCHES = 5;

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

async function listAuthorizedPatients(
  { db, FieldValue, now },
  user,
  correlationId,
  { limit = 50, cursor = null } = {},
) {
  await verifyActiveDoctor(db, FieldValue, user, correlationId);
  const nowMs = now();

  const cursorSnap = await resolveCursorSnapshot(
    db,
    COLLECTIONS.PATIENT_CONSENTS,
    cursor,
    (data) =>
      data?.doctorUid === user.uid && data?.status === CONSENT_STATUSES.ACTIVE,
  );

  // Bounded multi-batch scan with a higher minimum batch floor (25..100) avoids
  // empty/sparse intermediate pages when active-status consents have expired or
  // reference missing patient docs. Caches patient profile lookups per call.
  const batchSize = Math.min(Math.max(limit * 2, 25), 100);
  const validPatients = [];
  const patientCache = new Map();
  let scanCursorSnap = cursorSnap;
  let lastScannedDoc = null;
  let exhausted = false;

  for (let i = 0; i < MAX_CONSENT_SCAN_BATCHES; i += 1) {
    let queryRef = db
      .collection(COLLECTIONS.PATIENT_CONSENTS)
      .where('doctorUid', '==', user.uid)
      .where('status', '==', CONSENT_STATUSES.ACTIVE)
      .orderBy('createdAt', 'desc');
    if (scanCursorSnap) {
      queryRef = queryRef.startAfter(scanCursorSnap);
    }
    const snapshot = await queryRef.limit(batchSize).get();
    if (snapshot.docs.length === 0) {
      exhausted = true;
      break;
    }

    const activeConsents = snapshot.docs
      .map((doc) => ({ doc, consent: doc.data() }))
      .filter(({ consent }) => {
        if (consent.revokedAt) return false;
        const expiresMs = timestampToMillis(consent.expiresAt);
        return Boolean(expiresMs && expiresMs > nowMs);
      });

    const missingPatientUids = [
      ...new Set(
        activeConsents
          .map(({ consent }) => consent.patientUid)
          .filter((uid) => !patientCache.has(uid)),
      ),
    ];
    if (missingPatientUids.length > 0) {
      const fetchedSnaps = await Promise.all(
        missingPatientUids.map((uid) =>
          db.collection(COLLECTIONS.USERS).doc(uid).get(),
        ),
      );
      for (let k = 0; k < missingPatientUids.length; k += 1) {
        patientCache.set(missingPatientUids[k], fetchedSnaps[k]);
      }
    }

    lastScannedDoc = snapshot.docs[snapshot.docs.length - 1];

    for (let idx = 0; idx < activeConsents.length; idx += 1) {
      const { doc, consent } = activeConsents[idx];
      const patientSnap = patientCache.get(consent.patientUid);
      if (!patientSnap?.exists) {
        continue;
      }
      const patientData = patientSnap.data();
      validPatients.push({
        doc,
        entry: {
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
        },
      });
      if (validPatients.length > limit) {
        break;
      }
    }

    if (validPatients.length > limit) {
      break;
    }
    if (snapshot.docs.length < batchSize) {
      exhausted = true;
      break;
    }
    scanCursorSnap = lastScannedDoc;
  }

  if (validPatients.length > limit) {
    const pagePatients = validPatients.slice(0, limit);
    return {
      patients: pagePatients.map((p) => p.entry),
      nextCursor: pagePatients[pagePatients.length - 1].doc.id,
      hasMore: true,
    };
  }

  return {
    patients: validPatients.map((p) => p.entry),
    nextCursor: !exhausted && lastScannedDoc ? lastScannedDoc.id : null,
    hasMore: !exhausted && Boolean(lastScannedDoc),
  };
}

/**
 * 10-step server-side authorization checklist for doctor medical-record access.
 * Never trusts client role, doctorUid, patientUid, verification status, or consent status.
 */
async function getAuthorizedPatientRecords(
  { db, FieldValue, now },
  user,
  {
    patientUid: rawPatientUid,
    consentId: rawConsentId,
    category,
    recordId,
    limit = 50,
    cursor = null,
  },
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
  let nextCursor = null;
  let hasMore = false;
  if (consent.scopeType === CONSENT_SCOPES.CATEGORIES) {
    if (recordId !== undefined && String(recordId).trim() !== '') {
      throw new HttpError(
        400,
        'invalid_input',
        'Filtering by recordId is not supported for category-scoped consents.',
      );
    }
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

    const filterCategory =
      category !== undefined && String(category).trim() !== ''
        ? String(category).trim()
        : null;
    const allowedFilterCategories = filterCategory
      ? [filterCategory]
      : [...allowedSet];

    const cursorSnap = await resolveCursorSnapshot(
      db,
      COLLECTIONS.MEDICAL_RECORDS,
      cursor,
      (data) =>
        data?.patientUid === consent.patientUid &&
        allowedSet.has(data?.category) &&
        (!filterCategory || data?.category === filterCategory),
    );

    let queryRef = db
      .collection(COLLECTIONS.MEDICAL_RECORDS)
      .where('patientUid', '==', consent.patientUid)
      .where('category', 'in', allowedFilterCategories)
      .orderBy('createdAt', 'desc');
    if (cursorSnap) {
      queryRef = queryRef.startAfter(cursorSnap);
    }
    const snapshot = await queryRef.limit(limit + 1).get();
    const paged = slicePageDocs(snapshot.docs, limit);
    nextCursor = paged.nextCursor;
    hasMore = paged.hasMore;

    records = paged.pageDocs
      .filter((doc) => {
        const data = doc.data();
        if (data.patientUid !== consent.patientUid) return false;
        if (!allowedSet.has(data.category)) return false;
        if (filterCategory && data.category !== filterCategory) return false;
        return true;
      })
      .map((doc) => sanitizeRecord(doc.id, doc.data()));
  } else if (consent.scopeType === CONSENT_SCOPES.RECORDS) {
    if (category !== undefined && String(category).trim() !== '') {
      throw new HttpError(
        400,
        'invalid_input',
        'Filtering by category is not supported for record-scoped consents.',
      );
    }
    const allowedRecordIds = Array.isArray(consent.allowedRecordIds)
      ? consent.allowedRecordIds.slice(0, MAX_ALLOWED_RECORD_IDS)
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

    const cursorId =
      cursor !== undefined && cursor !== null && String(cursor).trim() !== ''
        ? requireDocumentId(String(cursor), 'Cursor')
        : null;
    if (cursorId && !idsToFetch.includes(cursorId)) {
      throw new HttpError(400, 'invalid_cursor', 'Pagination cursor is invalid.');
    }

    // Allowed record IDs are strictly capped (<= 50), so sorting globally by
    // createdAt desc (id tie-breaker) before slicing yields stable ordering
    // across all pages instead of per-page local sorting.
    const snaps = await Promise.all(
      idsToFetch.map((id) =>
        db.collection(COLLECTIONS.MEDICAL_RECORDS).doc(id).get(),
      ),
    );
    let orderedRecords = snaps
      .filter((snap) => snap.exists && snap.data().patientUid === consent.patientUid)
      .map((snap) => sanitizeRecord(snap.id, snap.data()))
      .sort((a, b) => {
        const cmp = (b.createdAt || '').localeCompare(a.createdAt || '');
        if (cmp !== 0) return cmp;
        if (a.id < b.id) return -1;
        if (a.id > b.id) return 1;
        return 0;
      });

    if (cursorId) {
      const idx = orderedRecords.findIndex((rec) => rec.id === cursorId);
      if (idx < 0) {
        throw new HttpError(400, 'invalid_cursor', 'Pagination cursor is invalid.');
      }
      orderedRecords = orderedRecords.slice(idx + 1);
    }

    const pagedRecords = slicePageDocs(orderedRecords, limit);
    records = pagedRecords.pageDocs;
    nextCursor = pagedRecords.nextCursor;
    hasMore = pagedRecords.hasMore;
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
        ? Math.min(consent.allowedRecordIds.length, MAX_ALLOWED_RECORD_IDS)
        : 0,
      expiresAt: timestampToIso(consent.expiresAt),
    },
    records,
    nextCursor,
    hasMore,
  };
}

module.exports = {
  verifyActiveDoctor,
  listAuthorizedPatients,
  getAuthorizedPatientRecords,
};
