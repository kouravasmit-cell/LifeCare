'use strict';

const { randomUUID } = require('node:crypto');
const {
  AUDIT_EVENT_TYPES,
  COLLECTIONS,
  CREDENTIAL_VERIFICATION_STATES,
  DOCTOR_STATUSES,
  ROLES,
} = require('../lib/constants');
const { HttpError } = require('../lib/errors');
const { writeAuditLog, writeAuditLogInTransaction } = require('../lib/audit');
const { resolveCursorSnapshot } = require('../lib/pagination');
const {
  validateDoctorProfileUpdateInput,
  validateDoctorRegistrationInput,
  timestampToIso,
} = require('../lib/validation');

const MAX_DIRECTORY_SCAN_BATCHES = 5;

function sanitizeDoctorProfile(doc, { includeReconciliation = false } = {}) {
  const base = {
    uid: doc.uid,
    fullName: doc.fullName,
    email: doc.email,
    phoneNumber: doc.phoneNumber,
    registrationNumber: doc.registrationNumber,
    issuingCouncil: doc.issuingCouncil,
    specialization: doc.specialization,
    clinicName: doc.clinicName,
    credentialSource: doc.credentialSource || 'self_reported',
    credentialVerificationState:
      doc.credentialVerificationState ||
      CREDENTIAL_VERIFICATION_STATES.SELF_REPORTED,
    verificationMethod: doc.verificationMethod || null,
    evidenceReference: doc.evidenceReference || null,
    verificationOutcome: doc.verificationOutcome || null,
    verifiedByUid: doc.verifiedByUid || null,
    status: doc.status,
    statusReason: doc.statusReason || '',
    verifiedAt: timestampToIso(doc.verifiedAt),
    createdAt: timestampToIso(doc.createdAt),
    updatedAt: timestampToIso(doc.updatedAt),
  };
  if (includeReconciliation) {
    base.reconciliationRequired = Boolean(doc.reconciliationRequired);
    base.claimSyncPending = Boolean(doc.claimSyncPending);
    base.tokenRevokePending = Boolean(doc.tokenRevokePending);
    base.failureStage = doc.failureStage || null;
  }
  return base;
}

function sanitizeDirectoryEntry(doc) {
  return {
    doctorUid: String(doc?.doctorUid || ''),
    fullName: typeof doc?.fullName === 'string' ? doc.fullName : '',
    specialization:
      typeof doc?.specialization === 'string' ? doc.specialization : '',
    clinicName: typeof doc?.clinicName === 'string' ? doc.clinicName : '',
    issuingCouncil:
      typeof doc?.issuingCouncil === 'string' ? doc.issuingCouncil : '',
    status: String(doc?.status || ''),
  };
}

async function setDoctorClaimsPreservingUnrelated(auth, uid, doctorStatus) {
  const authUser = await auth.getUser(uid);
  const existingClaims = { ...(authUser?.customClaims || {}) };
  await auth.setCustomUserClaims(uid, {
    ...existingClaims,
    role: ROLES.DOCTOR,
    doctorStatus,
  });
}

async function recordDoctorClaimSyncFailure(
  { db, FieldValue },
  { uid, operation, correlationId, expectedStatus, expectedSyncVersion },
) {
  try {
    await db.runTransaction(async (tx) => {
      const doctorRef = db.collection(COLLECTIONS.DOCTORS).doc(uid);
      const snap = await tx.get(doctorRef);
      if (!snap.exists) return;
      const latest = snap.data();
      if (expectedStatus && latest.status !== expectedStatus) return;
      if (
        expectedSyncVersion !== undefined &&
        (Number.isInteger(latest.authSyncVersion) ? latest.authSyncVersion : 0) !==
          expectedSyncVersion
      ) {
        return;
      }
      const nextStages = new Set(
        typeof latest.failureStage === 'string' && latest.failureStage
          ? latest.failureStage.split(',').filter(Boolean)
          : [],
      );
      nextStages.add('set_custom_claims');
      if (latest.tokenRevokePending) {
        nextStages.add('revoke_refresh_tokens');
      }
      tx.update(doctorRef, {
        claimSyncPending: true,
        tokenRevokePending: Boolean(latest.tokenRevokePending),
        reconciliationRequired: true,
        failureStage: [...nextStages].join(','),
        updatedAt: FieldValue.serverTimestamp(),
      });
    });
  } catch {
    // Keep original 503 error response even if flag update fails.
  }
  try {
    await writeAuditLog(db, FieldValue, {
      eventType: AUDIT_EVENT_TYPES.AUTH_CLAIM_SYNC_FAILED,
      actorUid: uid,
      actorRole: ROLES.DOCTOR,
      targetUid: uid,
      doctorUid: uid,
      operation,
      failureStage: 'set_custom_claims',
      reconciliationRequired: true,
      safeguards: { claimUpdated: false },
      result: 'failed',
      reasonCode: 'CLAIM_SYNC_FAILED',
      correlationId,
    });
  } catch {
    // Never mask reconciliationRequired error with audit failure.
  }
}

async function clearClaimSyncPendingIfCurrent(
  { db, FieldValue },
  { uid, expectedStatus, expectedSyncVersion, actorUid, actorRole, operation, correlationId },
) {
  let cleared = false;
  await db.runTransaction(async (tx) => {
    const doctorRef = db.collection(COLLECTIONS.DOCTORS).doc(uid);
    const snap = await tx.get(doctorRef);
    if (!snap.exists) return;
    const latest = snap.data();
    if (latest.status !== expectedStatus) return;
    const currentSyncVersion = Number.isInteger(latest.authSyncVersion)
      ? latest.authSyncVersion
      : 0;
    if (
      expectedSyncVersion !== undefined &&
      currentSyncVersion !== expectedSyncVersion
    ) {
      return;
    }
    if (!latest.claimSyncPending) return;
    const stillNeedsRevoke = Boolean(latest.tokenRevokePending);
    tx.update(doctorRef, {
      claimSyncPending: false,
      reconciliationRequired: stillNeedsRevoke,
      failureStage: stillNeedsRevoke ? 'revoke_refresh_tokens' : null,
      updatedAt: FieldValue.serverTimestamp(),
    });
    if (!stillNeedsRevoke) {
      writeAuditLogInTransaction(tx, db, FieldValue, {
        eventType: AUDIT_EVENT_TYPES.AUTH_CLAIM_SYNC_RECOVERED,
        actorUid,
        actorRole,
        targetUid: uid,
        doctorUid: uid,
        operation,
        failureStage: null,
        reconciliationRequired: false,
        safeguards: { claimUpdated: true, tokensRevoked: false },
        result: 'allowed',
        reasonCode: 'CLAIM_SYNC_RECOVERED',
        correlationId,
      });
    }
    cleared = true;
  });
  return cleared;
}

async function registerDoctor({ auth, db, FieldValue }, user, body, correlationId) {
  const input = validateDoctorRegistrationInput(body);
  const doctorUid = user.uid;
  const email = user.email || '';

  if (user.claims?.role === ROLES.ADMIN) {
    throw new HttpError(
      409,
      'role_conflict',
      'Administrator accounts cannot register as doctors.',
    );
  }

  let requestId = randomUUID();
  let repairingClaimSync = false;
  let opSyncVersion = 1;

  await db.runTransaction(async (tx) => {
    const patientRef = db.collection(COLLECTIONS.USERS).doc(doctorUid);
    const doctorRef = db.collection(COLLECTIONS.DOCTORS).doc(doctorUid);
    const adminRef = db.collection(COLLECTIONS.ADMINS).doc(doctorUid);

    const [patientSnap, doctorSnap, adminSnap] = await Promise.all([
      tx.get(patientRef),
      tx.get(doctorRef),
      tx.get(adminRef),
    ]);

    if (adminSnap.exists) {
      throw new HttpError(
        409,
        'role_conflict',
        'Administrator accounts cannot register as doctors.',
      );
    }

    if (patientSnap.exists) {
      throw new HttpError(
        409,
        'role_conflict',
        'This account is already registered as a patient. Use a separate email for a doctor account.',
      );
    }

    if (doctorSnap.exists) {
      const existing = doctorSnap.data();
      // Self-heal only when a prior post-commit Auth claim sync failed for this
      // exact pending doctor account; never alter status or duplicate audit rows.
      if (
        existing?.claimSyncPending === true &&
        existing?.role === ROLES.DOCTOR &&
        existing?.status === DOCTOR_STATUSES.PENDING
      ) {
        repairingClaimSync = true;
        requestId = existing.latestRequestId || requestId;
        opSyncVersion = Number.isInteger(existing.authSyncVersion)
          ? existing.authSyncVersion
          : 0;
        return;
      }
      throw new HttpError(
        409,
        'already_registered',
        'A doctor profile already exists for this account.',
      );
    }

    const now = FieldValue.serverTimestamp();
    const doctorDoc = {
      uid: doctorUid,
      role: ROLES.DOCTOR,
      authSyncVersion: opSyncVersion,
      fullName: input.fullName,
      email,
      phoneNumber: input.phoneNumber,
      registrationNumber: input.registrationNumber,
      issuingCouncil: input.issuingCouncil,
      specialization: input.specialization,
      clinicName: input.clinicName,
      credentialSource: 'self_reported',
      credentialVerificationState: CREDENTIAL_VERIFICATION_STATES.SELF_REPORTED,
      verificationMethod: null,
      evidenceReference: null,
      verificationOutcome: null,
      status: DOCTOR_STATUSES.PENDING,
      statusReason: '',
      verifiedAt: null,
      verifiedByUid: null,
      latestRequestId: requestId,
      createdAt: now,
      updatedAt: now,
    };

    const verificationRequestDoc = {
      requestId,
      doctorUid,
      fullName: input.fullName,
      email,
      registrationNumber: input.registrationNumber,
      issuingCouncil: input.issuingCouncil,
      specialization: input.specialization,
      clinicName: input.clinicName,
      credentialSource: 'self_reported',
      credentialVerificationState: CREDENTIAL_VERIFICATION_STATES.SELF_REPORTED,
      verificationMethod: null,
      evidenceReference: null,
      verificationOutcome: null,
      // File uploads are deferred until private Cloud Storage (Blaze) is approved.
      supportingDocumentsStatus: 'deferred_metadata_only',
      status: DOCTOR_STATUSES.PENDING,
      reviewNotes: '',
      reviewedByUid: null,
      submittedAt: now,
      reviewedAt: null,
    };

    tx.set(doctorRef, doctorDoc);
    tx.set(
      db.collection(COLLECTIONS.VERIFICATION_REQUESTS).doc(requestId),
      verificationRequestDoc,
    );

    writeAuditLogInTransaction(tx, db, FieldValue, {
      eventType: AUDIT_EVENT_TYPES.DOCTOR_REGISTERED,
      actorUid: doctorUid,
      actorRole: ROLES.DOCTOR,
      doctorUid,
      result: 'allowed',
      correlationId,
    });
    writeAuditLogInTransaction(tx, db, FieldValue, {
      eventType: AUDIT_EVENT_TYPES.VERIFICATION_SUBMITTED,
      actorUid: doctorUid,
      actorRole: ROLES.DOCTOR,
      doctorUid,
      result: 'allowed',
      correlationId,
    });
  });

  // Always start in pending status — never verified via registration.
  // On self-heal retry, re-check persisted status & authSyncVersion first so a
  // concurrent admin transition cannot be overwritten back to "pending".
  const latestBeforeClaim = await db
    .collection(COLLECTIONS.DOCTORS)
    .doc(doctorUid)
    .get();
  const latestBeforeData = latestBeforeClaim.exists
    ? latestBeforeClaim.data()
    : null;
  const stillPendingForSync =
    latestBeforeData &&
    latestBeforeData.status === DOCTOR_STATUSES.PENDING &&
    (Number.isInteger(latestBeforeData.authSyncVersion)
      ? latestBeforeData.authSyncVersion
      : 0) === opSyncVersion;

  if (stillPendingForSync) {
    try {
      await setDoctorClaimsPreservingUnrelated(
        auth,
        doctorUid,
        DOCTOR_STATUSES.PENDING,
      );
    } catch {
      await recordDoctorClaimSyncFailure(
        { db, FieldValue },
        {
          uid: doctorUid,
          operation: 'DOCTOR_REGISTER_CLAIM_SYNC',
          correlationId,
          expectedStatus: DOCTOR_STATUSES.PENDING,
          expectedSyncVersion: opSyncVersion,
        },
      );
      throw new HttpError(
        503,
        'claim_sync_pending',
        'Your doctor profile was saved, but role activation could not be completed. Please retry shortly.',
      );
    }

    if (repairingClaimSync) {
      await clearClaimSyncPendingIfCurrent(
        { db, FieldValue },
        {
          uid: doctorUid,
          expectedStatus: DOCTOR_STATUSES.PENDING,
          expectedSyncVersion: opSyncVersion,
          actorUid: doctorUid,
          actorRole: ROLES.DOCTOR,
          operation: 'DOCTOR_REGISTER_CLAIM_SYNC',
          correlationId,
        },
      );
    }
  } else if (repairingClaimSync) {
    throw new HttpError(
      409,
      'already_registered',
      'Doctor account status changed while retrying role activation.',
    );
  }

  const saved = await db.collection(COLLECTIONS.DOCTORS).doc(doctorUid).get();
  return {
    doctor: sanitizeDoctorProfile(saved.data()),
    requestId,
    repaired: repairingClaimSync,
  };
}

async function getMyDoctorProfile({ db }, user) {
  const doctorSnap = await db
    .collection(COLLECTIONS.DOCTORS)
    .doc(user.uid)
    .get();

  if (!doctorSnap.exists) {
    throw new HttpError(404, 'doctor_not_found', 'Doctor profile not found.');
  }

  const data = doctorSnap.data();
  let latestRequest = null;

  if (data.latestRequestId) {
    const reqSnap = await db
      .collection(COLLECTIONS.VERIFICATION_REQUESTS)
      .doc(data.latestRequestId)
      .get();
    if (reqSnap.exists) {
      const reqData = reqSnap.data();
      latestRequest = {
        requestId: reqData.requestId,
        status: reqData.status,
        supportingDocumentsStatus: reqData.supportingDocumentsStatus,
        reviewNotes: reqData.reviewNotes || '',
        submittedAt: timestampToIso(reqData.submittedAt),
        reviewedAt: timestampToIso(reqData.reviewedAt),
      };
    }
  }

  return {
    doctor: sanitizeDoctorProfile(data),
    latestRequest,
  };
}

async function updateMyDoctorProfile({ db, FieldValue }, user, body) {
  const updates = validateDoctorProfileUpdateInput(body);

  await db.runTransaction(async (tx) => {
    const doctorRef = db.collection(COLLECTIONS.DOCTORS).doc(user.uid);
    const doctorSnap = await tx.get(doctorRef);
    if (!doctorSnap.exists) {
      throw new HttpError(404, 'doctor_not_found', 'Doctor profile not found.');
    }

    const current = doctorSnap.data();
    if (
      current.status === DOCTOR_STATUSES.REJECTED ||
      current.status === DOCTOR_STATUSES.SUSPENDED
    ) {
      throw new HttpError(
        403,
        'profile_update_forbidden',
        'Rejected or suspended doctor accounts cannot update profile details.',
      );
    }

    // Firestore requires all transactional reads before any writes.
    let pendingReqRef = null;
    let pendingReqSnap = null;
    if (current.status === DOCTOR_STATUSES.PENDING && current.latestRequestId) {
      pendingReqRef = db
        .collection(COLLECTIONS.VERIFICATION_REQUESTS)
        .doc(current.latestRequestId);
      pendingReqSnap = await tx.get(pendingReqRef);
    }

    const now = FieldValue.serverTimestamp();
    tx.update(doctorRef, {
      ...updates,
      updatedAt: now,
    });

    if (
      pendingReqRef &&
      pendingReqSnap?.exists &&
      pendingReqSnap.data()?.doctorUid === user.uid &&
      pendingReqSnap.data()?.status === DOCTOR_STATUSES.PENDING
    ) {
      const reqUpdates = {};
      if (updates.specialization) reqUpdates.specialization = updates.specialization;
      if (updates.clinicName) reqUpdates.clinicName = updates.clinicName;
      if (Object.keys(reqUpdates).length > 0) {
        tx.update(pendingReqRef, reqUpdates);
      }
    }

    if (current.status === DOCTOR_STATUSES.VERIFIED) {
      const directoryRef = db
        .collection(COLLECTIONS.DOCTOR_DIRECTORY)
        .doc(user.uid);
      tx.set(
        directoryRef,
        {
          doctorUid: user.uid,
          fullName: current.fullName,
          specialization: updates.specialization || current.specialization,
          clinicName: updates.clinicName || current.clinicName,
          issuingCouncil: current.issuingCouncil,
          status: DOCTOR_STATUSES.VERIFIED,
          updatedAt: now,
        },
        { merge: true },
      );
    }
  });

  const updated = await db.collection(COLLECTIONS.DOCTORS).doc(user.uid).get();
  return { doctor: sanitizeDoctorProfile(updated.data()) };
}

async function resubmitDoctorVerification(
  { auth, db, FieldValue },
  user,
  body,
  correlationId,
) {
  const input = validateDoctorRegistrationInput(body);
  const requestId = randomUUID();
  let opSyncVersion = 1;

  await db.runTransaction(async (tx) => {
    const doctorRef = db.collection(COLLECTIONS.DOCTORS).doc(user.uid);
    const doctorSnap = await tx.get(doctorRef);
    if (!doctorSnap.exists) {
      throw new HttpError(404, 'doctor_not_found', 'Doctor profile not found.');
    }

    const current = doctorSnap.data();
    if (current.status !== DOCTOR_STATUSES.REJECTED) {
      throw new HttpError(
        409,
        'invalid_transition',
        'Only rejected verification requests can be resubmitted.',
      );
    }

    opSyncVersion =
      (Number.isInteger(current.authSyncVersion) ? current.authSyncVersion : 0) +
      1;
    const now = FieldValue.serverTimestamp();
    tx.update(doctorRef, {
      authSyncVersion: opSyncVersion,
      fullName: input.fullName,
      phoneNumber: input.phoneNumber,
      registrationNumber: input.registrationNumber,
      issuingCouncil: input.issuingCouncil,
      specialization: input.specialization,
      clinicName: input.clinicName,
      credentialSource: 'self_reported',
      credentialVerificationState: CREDENTIAL_VERIFICATION_STATES.SELF_REPORTED,
      verificationMethod: null,
      evidenceReference: null,
      verificationOutcome: null,
      status: DOCTOR_STATUSES.PENDING,
      statusReason: '',
      latestRequestId: requestId,
      updatedAt: now,
    });

    tx.set(
      db.collection(COLLECTIONS.VERIFICATION_REQUESTS).doc(requestId),
      {
        requestId,
        doctorUid: user.uid,
        fullName: input.fullName,
        email: current.email || user.email || '',
        registrationNumber: input.registrationNumber,
        issuingCouncil: input.issuingCouncil,
        specialization: input.specialization,
        clinicName: input.clinicName,
        credentialSource: 'self_reported',
        credentialVerificationState:
          CREDENTIAL_VERIFICATION_STATES.SELF_REPORTED,
        verificationMethod: null,
        evidenceReference: null,
        verificationOutcome: null,
        supportingDocumentsStatus: 'deferred_metadata_only',
        status: DOCTOR_STATUSES.PENDING,
        reviewNotes: '',
        reviewedByUid: null,
        submittedAt: now,
        reviewedAt: null,
      },
    );

    writeAuditLogInTransaction(tx, db, FieldValue, {
      eventType: AUDIT_EVENT_TYPES.VERIFICATION_SUBMITTED,
      actorUid: user.uid,
      actorRole: ROLES.DOCTOR,
      doctorUid: user.uid,
      result: 'allowed',
      reasonCode: 'RESUBMITTED',
      correlationId,
    });
  });

  const latestSnap = await db.collection(COLLECTIONS.DOCTORS).doc(user.uid).get();
  const latestData = latestSnap.exists ? latestSnap.data() : null;
  const latestVersion = Number.isInteger(latestData?.authSyncVersion)
    ? latestData.authSyncVersion
    : 0;
  if (
    latestData &&
    latestData.status === DOCTOR_STATUSES.PENDING &&
    latestVersion === opSyncVersion
  ) {
    try {
      await setDoctorClaimsPreservingUnrelated(
        auth,
        user.uid,
        DOCTOR_STATUSES.PENDING,
      );
    } catch {
      await recordDoctorClaimSyncFailure(
        { db, FieldValue },
        {
          uid: user.uid,
          operation: 'DOCTOR_RESUBMIT_CLAIM_SYNC',
          correlationId,
          expectedStatus: DOCTOR_STATUSES.PENDING,
          expectedSyncVersion: opSyncVersion,
        },
      );
      throw new HttpError(
        503,
        'claim_sync_pending',
        'Your verification request was resubmitted, but session role sync failed. Please sign in again shortly or contact support.',
      );
    }
    if (latestData.claimSyncPending) {
      await clearClaimSyncPendingIfCurrent(
        { db, FieldValue },
        {
          uid: user.uid,
          expectedStatus: DOCTOR_STATUSES.PENDING,
          expectedSyncVersion: opSyncVersion,
          actorUid: user.uid,
          actorRole: ROLES.DOCTOR,
          operation: 'DOCTOR_RESUBMIT_CLAIM_SYNC',
          correlationId,
        },
      );
    }
  }

  return {
    doctor: sanitizeDoctorProfile(latestSnap.data()),
    requestId,
  };
}

async function listVerifiedDoctors(
  { db },
  { search = '', limit = 50, cursor = null },
) {
  const needle = typeof search === 'string' ? search.trim().toLowerCase() : '';
  const cursorSnap = await resolveCursorSnapshot(
    db,
    COLLECTIONS.DOCTOR_DIRECTORY,
    cursor,
    (data) => data?.status === DOCTOR_STATUSES.VERIFIED,
  );

  // Higher minimum scan floor (25..100) minimizes empty intermediate pages when
  // filtering verified doctors while keeping per-request read cost bounded.
  // Keeps orderBy('fullName', 'asc') for backward compatibility with existing
  // directory documents that do not store a normalized lowercase field.
  const batchSize = Math.min(Math.max(limit * 2, 25), 100);
  const matches = [];
  let scanCursorSnap = cursorSnap;
  let lastScannedSnap = null;
  let exhausted = false;

  for (let i = 0; i < MAX_DIRECTORY_SCAN_BATCHES; i += 1) {
    let queryRef = db
      .collection(COLLECTIONS.DOCTOR_DIRECTORY)
      .where('status', '==', DOCTOR_STATUSES.VERIFIED)
      .orderBy('fullName', 'asc');
    if (scanCursorSnap) {
      queryRef = queryRef.startAfter(scanCursorSnap);
    }
    const snapshot = await queryRef.limit(batchSize).get();
    if (snapshot.docs.length === 0) {
      exhausted = true;
      break;
    }

    for (const doc of snapshot.docs) {
      lastScannedSnap = doc;
      const entry = sanitizeDirectoryEntry(doc.data());
      const isMatch =
        !needle ||
        entry.fullName.toLowerCase().includes(needle) ||
        entry.specialization.toLowerCase().includes(needle) ||
        entry.clinicName.toLowerCase().includes(needle);
      if (isMatch) {
        matches.push({ doc, entry });
        if (matches.length > limit) {
          break;
        }
      }
    }

    if (matches.length > limit) {
      break;
    }
    if (snapshot.docs.length < batchSize) {
      exhausted = true;
      break;
    }
    scanCursorSnap = snapshot.docs[snapshot.docs.length - 1];
  }

  if (matches.length > limit) {
    const pageMatches = matches.slice(0, limit);
    return {
      doctors: pageMatches.map((m) => m.entry),
      nextCursor: pageMatches[pageMatches.length - 1].doc.id,
      hasMore: true,
    };
  }

  return {
    doctors: matches.map((m) => m.entry),
    nextCursor: !exhausted && lastScannedSnap ? lastScannedSnap.id : null,
    hasMore: !exhausted && Boolean(lastScannedSnap),
  };
}

module.exports = {
  sanitizeDoctorProfile,
  sanitizeDirectoryEntry,
  registerDoctor,
  getMyDoctorProfile,
  updateMyDoctorProfile,
  resubmitDoctorVerification,
  listVerifiedDoctors,
};
