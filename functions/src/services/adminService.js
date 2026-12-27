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
const { writeAuditLog, writeAuditLogInTransaction } = require('../lib/audit');
const { resolveCursorSnapshot, slicePageDocs } = require('../lib/pagination');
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

async function listVerificationRequests(
  { db },
  { status = '', limit = 50, cursor = null },
) {
  let queryRef = db.collection(COLLECTIONS.DOCTORS);
  const allowedStatuses = new Set(Object.values(DOCTOR_STATUSES));
  if (status) {
    if (!allowedStatuses.has(status)) {
      throw new HttpError(
        400,
        'invalid_input',
        'Status filter must be pending, verified, rejected, or suspended.',
      );
    }
    queryRef = queryRef.where('status', '==', status);
  }
  const cursorSnap = await resolveCursorSnapshot(
    db,
    COLLECTIONS.DOCTORS,
    cursor,
    (data) => (!status ? true : data?.status === status),
  );
  queryRef = queryRef.orderBy('createdAt', 'desc');
  if (cursorSnap) {
    queryRef = queryRef.startAfter(cursorSnap);
  }
  const snapshot = await queryRef.limit(limit + 1).get();
  const { pageDocs, nextCursor, hasMore } = slicePageDocs(snapshot.docs, limit);

  return {
    doctors: pageDocs.map((doc) =>
      sanitizeDoctorProfile(doc.data(), { includeReconciliation: true }),
    ),
    nextCursor,
    hasMore,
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
  let opSyncVersion = 1;
  await db.runTransaction(async (tx) => {
    const doctorRef = db.collection(COLLECTIONS.DOCTORS).doc(doctorUid);
    const doctorSnap = await tx.get(doctorRef);

    if (!doctorSnap.exists) {
      throw new HttpError(404, 'doctor_not_found', 'Doctor account not found.');
    }

    const current = doctorSnap.data();
    if (current.role !== ROLES.DOCTOR) {
      throw new HttpError(
        409,
        'role_conflict',
        'Target account is not a valid doctor account.',
      );
    }
    const allowedNext = ALLOWED_DOCTOR_TRANSITIONS[current.status] || [];
    if (!allowedNext.includes(decision)) {
      throw new HttpError(
        409,
        'invalid_transition',
        `Cannot transition doctor status from "${current.status}" to "${decision}".`,
      );
    }

    // Firestore requires all transactional reads to execute before any writes.
    let reqRef = null;
    let reqSnap = null;
    if (current.latestRequestId) {
      reqRef = db
        .collection(COLLECTIONS.VERIFICATION_REQUESTS)
        .doc(current.latestRequestId);
      reqSnap = await tx.get(reqRef);
    }

    opSyncVersion =
      (Number.isInteger(current.authSyncVersion) ? current.authSyncVersion : 0) +
      1;
    const now = FieldValue.serverTimestamp();
    const isApproving = decision === DOCTOR_STATUSES.VERIFIED;
    const doctorUpdates = {
      authSyncVersion: opSyncVersion,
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

    if (reqRef && reqSnap?.exists) {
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

  // Re-check latest persisted doctor status & authSyncVersion before mutating
  // Auth claims so a slower concurrent transition cannot overwrite newer claims.
  // Wrap claim update and refresh-token revocation independently so a claim
  // failure never skips token revocation on reject or suspend.
  const isRevokingDecision =
    decision === DOCTOR_STATUSES.REJECTED ||
    decision === DOCTOR_STATUSES.SUSPENDED;
  let claimUpdated = false;
  let skippedStaleClaim = false;
  let tokensRevoked = false;
  const failedStages = [];

  try {
    const latestDoctorSnap = await db
      .collection(COLLECTIONS.DOCTORS)
      .doc(doctorUid)
      .get();
    const latest = latestDoctorSnap.exists ? latestDoctorSnap.data() : null;
    const latestVersion = Number.isInteger(latest?.authSyncVersion)
      ? latest.authSyncVersion
      : 0;
    if (
      latest &&
      latest.status === decision &&
      latestVersion === opSyncVersion
    ) {
      const authUser = await auth.getUser(doctorUid);
      const existingClaims = { ...(authUser?.customClaims || {}) };
      await auth.setCustomUserClaims(doctorUid, {
        ...existingClaims,
        role: ROLES.DOCTOR,
        doctorStatus: decision,
      });
      claimUpdated = true;
    } else {
      skippedStaleClaim = true;
    }
  } catch {
    failedStages.push('set_custom_claims');
  }

  // Immediately revoke existing sessions on reject or suspend.
  if (isRevokingDecision) {
    try {
      await auth.revokeRefreshTokens(doctorUid);
      tokensRevoked = true;
    } catch {
      failedStages.push('revoke_refresh_tokens');
    }
  }

  const doctorRef = db.collection(COLLECTIONS.DOCTORS).doc(doctorUid);

  if (failedStages.length > 0) {
    // Preserve any pre-existing tokenRevokePending when this transition did
    // not execute revokeRefreshTokens (e.g., suspended -> verified where
    // setCustomUserClaims failed).
    await db.runTransaction(async (tx) => {
      const snap = await tx.get(doctorRef);
      if (!snap.exists) return;
      const latest = snap.data();
      const latestVersion = Number.isInteger(latest.authSyncVersion)
        ? latest.authSyncVersion
        : 0;
      if (latest.status !== decision || latestVersion !== opSyncVersion) {
        return;
      }
      const claimSyncPending =
        failedStages.includes('set_custom_claims') ||
        (Boolean(latest.claimSyncPending) && !claimUpdated);
      const tokenRevokePending =
        failedStages.includes('revoke_refresh_tokens') ||
        (Boolean(latest.tokenRevokePending) && !tokensRevoked);
      const nextStages = [];
      if (claimSyncPending) nextStages.push('set_custom_claims');
      if (tokenRevokePending) nextStages.push('revoke_refresh_tokens');
      tx.update(doctorRef, {
        claimSyncPending,
        tokenRevokePending,
        reconciliationRequired: nextStages.length > 0,
        failureStage: nextStages.join(',') || null,
        updatedAt: FieldValue.serverTimestamp(),
      });
    }).catch(() => {
      // Preserve reconciliation error even if flag write fails.
    });
    try {
      await writeAuditLog(db, FieldValue, {
        eventType: AUDIT_EVENT_TYPES.AUTH_CLAIM_SYNC_FAILED,
        actorUid: adminUser.uid,
        actorRole: ROLES.ADMIN,
        targetUid: doctorUid,
        doctorUid,
        operation: `DOCTOR_${decision.toUpperCase()}_AUTH_SYNC`,
        failureStage: failedStages.join(','),
        reconciliationRequired: true,
        safeguards: {
          claimUpdated,
          tokensRevoked,
          skippedStaleClaim,
        },
        result: 'failed',
        reasonCode: 'DOCTOR_AUTH_SYNC_FAILED',
        correlationId,
      });
    } catch {
      // Never mask reconciliation error.
    }
    throw new HttpError(
      503,
      'reconciliation_required',
      'Doctor status was updated, but session synchronization failed and requires reconciliation.',
    );
  }

  if (!skippedStaleClaim) {
    await db.runTransaction(async (tx) => {
      const snap = await tx.get(doctorRef);
      if (!snap.exists) return;
      const latest = snap.data();
      const latestVersion = Number.isInteger(latest.authSyncVersion)
        ? latest.authSyncVersion
        : 0;
      if (latest.status !== decision || latestVersion !== opSyncVersion) {
        return;
      }
      const hadPending = Boolean(
        latest.claimSyncPending ||
          latest.tokenRevokePending ||
          latest.reconciliationRequired,
      );
      if (!hadPending) return;
      const remainingRevokePending =
        Boolean(latest.tokenRevokePending) && !tokensRevoked;
      const nextFailureStage = remainingRevokePending
        ? 'revoke_refresh_tokens'
        : null;
      const clearUpdates = {
        claimSyncPending: false,
        tokenRevokePending: remainingRevokePending,
        reconciliationRequired: remainingRevokePending,
        failureStage: nextFailureStage,
        updatedAt: FieldValue.serverTimestamp(),
      };
      tx.update(doctorRef, clearUpdates);
      if (!remainingRevokePending) {
        writeAuditLogInTransaction(tx, db, FieldValue, {
          eventType: AUDIT_EVENT_TYPES.AUTH_CLAIM_SYNC_RECOVERED,
          actorUid: adminUser.uid,
          actorRole: ROLES.ADMIN,
          targetUid: doctorUid,
          doctorUid,
          operation: `DOCTOR_${decision.toUpperCase()}_AUTH_SYNC`,
          failureStage: null,
          reconciliationRequired: false,
          safeguards: {
            claimUpdated,
            tokensRevoked,
            skippedStaleClaim: false,
          },
          result: 'allowed',
          reasonCode: 'DOCTOR_AUTH_SYNC_RECOVERED',
          correlationId,
        });
      }
      Object.assign(updatedDoctor, clearUpdates);
    });
  }

  return {
    doctor: sanitizeDoctorProfile(updatedDoctor, { includeReconciliation: true }),
  };
}

/**
 * Idempotent admin-only replay of pending Firebase Auth claim synchronization
 * and/or refresh-token revocation for a doctor account. Never changes the
 * doctor's Firestore verification status.
 */
async function syncDoctorAuthState(
  { auth, db, FieldValue },
  adminUser,
  rawDoctorUid,
  correlationId,
) {
  const doctorUid = requireDocumentId(rawDoctorUid, 'Doctor ID');
  if (adminUser.uid === doctorUid) {
    throw new HttpError(
      403,
      'self_approval_forbidden',
      'Administrators cannot synchronize their own account.',
    );
  }

  const doctorRef = db.collection(COLLECTIONS.DOCTORS).doc(doctorUid);
  const doctorSnap = await doctorRef.get();
  if (!doctorSnap.exists) {
    throw new HttpError(404, 'doctor_not_found', 'Doctor account not found.');
  }

  const current = doctorSnap.data();
  if (current.role !== ROLES.DOCTOR) {
    throw new HttpError(
      409,
      'role_conflict',
      'Target account is not a valid doctor account.',
    );
  }

  const expectedStatus = current.status;
  const startSyncVersion = Number.isInteger(current.authSyncVersion)
    ? current.authSyncVersion
    : 0;
  let claimUpdated = false;
  let skippedStaleClaim = false;
  let tokensRevoked = false;
  let needsRevoke = Boolean(current.tokenRevokePending);
  const failedStages = [];

  try {
    const authUser = await auth.getUser(doctorUid);
    const existingClaims = { ...(authUser?.customClaims || {}) };
    const claimsMatch =
      existingClaims.role === ROLES.DOCTOR &&
      existingClaims.doctorStatus === expectedStatus;

    if (!claimsMatch || current.claimSyncPending) {
      const latestSnap = await doctorRef.get();
      const latest = latestSnap.exists ? latestSnap.data() : null;
      const latestVersion = Number.isInteger(latest?.authSyncVersion)
        ? latest.authSyncVersion
        : 0;
      if (
        !latest ||
        latest.status !== expectedStatus ||
        latestVersion !== startSyncVersion
      ) {
        skippedStaleClaim = true;
      } else if (!claimsMatch) {
        await auth.setCustomUserClaims(doctorUid, {
          ...existingClaims,
          role: ROLES.DOCTOR,
          doctorStatus: expectedStatus,
        });
        claimUpdated = true;
        // Revoke refresh tokens whenever correcting stale claims on a rejected/suspended account.
        if (
          expectedStatus === DOCTOR_STATUSES.REJECTED ||
          expectedStatus === DOCTOR_STATUSES.SUSPENDED
        ) {
          needsRevoke = true;
        }
      }
    }
  } catch {
    failedStages.push('set_custom_claims');
  }

  if (needsRevoke && !skippedStaleClaim) {
    try {
      await auth.revokeRefreshTokens(doctorUid);
      tokensRevoked = true;
    } catch {
      failedStages.push('revoke_refresh_tokens');
    }
  }

  if (failedStages.length > 0) {
    await db.runTransaction(async (tx) => {
      const snap = await tx.get(doctorRef);
      if (!snap.exists) return;
      const latest = snap.data();
      const latestVersion = Number.isInteger(latest.authSyncVersion)
        ? latest.authSyncVersion
        : 0;
      if (latest.status !== expectedStatus || latestVersion !== startSyncVersion) {
        return;
      }
      const claimSyncPending =
        failedStages.includes('set_custom_claims') ||
        (Boolean(latest.claimSyncPending) && !claimUpdated);
      const tokenRevokePending =
        failedStages.includes('revoke_refresh_tokens') ||
        (Boolean(latest.tokenRevokePending) && !tokensRevoked);
      const nextStages = [];
      if (claimSyncPending) nextStages.push('set_custom_claims');
      if (tokenRevokePending) nextStages.push('revoke_refresh_tokens');
      tx.update(doctorRef, {
        claimSyncPending,
        tokenRevokePending,
        reconciliationRequired: nextStages.length > 0,
        failureStage: nextStages.join(',') || null,
        updatedAt: FieldValue.serverTimestamp(),
      });
    }).catch(() => {
      // Preserve reconciliation error even if flag update fails.
    });
    try {
      await writeAuditLog(db, FieldValue, {
        eventType: AUDIT_EVENT_TYPES.AUTH_CLAIM_SYNC_FAILED,
        actorUid: adminUser.uid,
        actorRole: ROLES.ADMIN,
        targetUid: doctorUid,
        doctorUid,
        operation: 'DOCTOR_AUTH_SYNC_RETRY',
        failureStage: failedStages.join(','),
        reconciliationRequired: true,
        safeguards: {
          claimUpdated,
          tokensRevoked,
          skippedStaleClaim,
        },
        result: 'failed',
        reasonCode: 'DOCTOR_AUTH_SYNC_RETRY_FAILED',
        correlationId,
      });
    } catch {
      // Never mask reconciliation error.
    }
    throw new HttpError(
      503,
      'reconciliation_required',
      'Doctor Auth synchronization retry failed and still requires reconciliation.',
    );
  }

  let latestData = current;
  let clearedPendingFlags = false;
  if (!skippedStaleClaim) {
    await db.runTransaction(async (tx) => {
      const snap = await tx.get(doctorRef);
      if (!snap.exists) {
        skippedStaleClaim = true;
        return;
      }
      const latest = snap.data();
      const latestVersion = Number.isInteger(latest.authSyncVersion)
        ? latest.authSyncVersion
        : 0;
      if (latest.status !== expectedStatus || latestVersion !== startSyncVersion) {
        skippedStaleClaim = true;
        latestData = latest;
        return;
      }
      const hadPendingFlags = Boolean(
        latest.claimSyncPending ||
          latest.tokenRevokePending ||
          latest.reconciliationRequired,
      );
      if (hadPendingFlags) {
        const remainingRevokePending =
          Boolean(latest.tokenRevokePending) && !tokensRevoked;
        const clearUpdates = {
          claimSyncPending: false,
          tokenRevokePending: remainingRevokePending,
          reconciliationRequired: remainingRevokePending,
          failureStage: remainingRevokePending ? 'revoke_refresh_tokens' : null,
          updatedAt: FieldValue.serverTimestamp(),
        };
        tx.update(doctorRef, clearUpdates);
        latestData = { ...latest, ...clearUpdates };
        clearedPendingFlags = !remainingRevokePending;
        if (clearedPendingFlags) {
          writeAuditLogInTransaction(tx, db, FieldValue, {
            eventType: AUDIT_EVENT_TYPES.AUTH_CLAIM_SYNC_RECOVERED,
            actorUid: adminUser.uid,
            actorRole: ROLES.ADMIN,
            targetUid: doctorUid,
            doctorUid,
            operation: 'DOCTOR_AUTH_SYNC_RETRY',
            failureStage: null,
            reconciliationRequired: false,
            safeguards: {
              claimUpdated,
              tokensRevoked,
              skippedStaleClaim: false,
            },
            result: 'allowed',
            reasonCode: 'DOCTOR_AUTH_SYNC_RECOVERED',
            correlationId,
          });
        }
      } else {
        latestData = latest;
        if (claimUpdated || tokensRevoked) {
          writeAuditLogInTransaction(tx, db, FieldValue, {
            eventType: AUDIT_EVENT_TYPES.AUTH_CLAIM_SYNC_RECOVERED,
            actorUid: adminUser.uid,
            actorRole: ROLES.ADMIN,
            targetUid: doctorUid,
            doctorUid,
            operation: 'DOCTOR_AUTH_SYNC_RETRY',
            failureStage: null,
            reconciliationRequired: false,
            safeguards: {
              claimUpdated,
              tokensRevoked,
              skippedStaleClaim: false,
            },
            result: 'allowed',
            reasonCode: 'DOCTOR_AUTH_SYNC_RECOVERED',
            correlationId,
          });
        }
      }
    });
  } else {
    const refreshedSnap = await doctorRef.get();
    if (refreshedSnap.exists) {
      latestData = refreshedSnap.data();
    }
  }

  const alreadySynced =
    !skippedStaleClaim && !claimUpdated && !tokensRevoked && !clearedPendingFlags;

  return {
    doctor: sanitizeDoctorProfile(latestData, { includeReconciliation: true }),
    synced: {
      claimUpdated,
      tokensRevoked,
      skippedStaleClaim,
      alreadySynced,
    },
  };
}

async function listAdminAuditLogs(
  { db },
  { eventType = '', limit = 50, cursor = null },
) {
  let queryRef = db.collection(COLLECTIONS.AUDIT_LOGS);
  const trimmedEventType =
    typeof eventType === 'string' ? eventType.trim() : '';
  const allowedEventTypes = new Set(Object.values(AUDIT_EVENT_TYPES));
  if (trimmedEventType) {
    if (!allowedEventTypes.has(trimmedEventType)) {
      throw new HttpError(
        400,
        'invalid_input',
        'Event type filter is unsupported.',
      );
    }
    queryRef = queryRef.where('eventType', '==', trimmedEventType);
  }
  const cursorSnap = await resolveCursorSnapshot(
    db,
    COLLECTIONS.AUDIT_LOGS,
    cursor,
    (data) =>
      !trimmedEventType ? true : data?.eventType === trimmedEventType,
  );
  queryRef = queryRef.orderBy('timestamp', 'desc');
  if (cursorSnap) {
    queryRef = queryRef.startAfter(cursorSnap);
  }
  const snapshot = await queryRef.limit(limit + 1).get();
  const { pageDocs, nextCursor, hasMore } = slicePageDocs(snapshot.docs, limit);

  const logs = pageDocs.map((doc) => {
    const d = doc.data();
    return {
      eventId: d.eventId,
      eventType: d.eventType,
      actorUid: d.actorUid || null,
      actorRole: d.actorRole || 'unknown',
      targetUid: d.targetUid || null,
      operation: d.operation || null,
      failureStage: d.failureStage || null,
      reconciliationRequired: Boolean(d.reconciliationRequired),
      safeguards: d.safeguards || null,
      patientUid: d.patientUid || null,
      doctorUid: d.doctorUid || null,
      consentId: d.consentId || null,
      recordId: d.recordId || null,
      result: d.result,
      reasonCode: d.reasonCode || null,
      correlationId: d.correlationId || null,
      timestamp: timestampToIso(d.timestamp),
    };
  });

  return { logs, nextCursor, hasMore };
}

module.exports = {
  listVerificationRequests,
  decideDoctorVerification,
  syncDoctorAuthState,
  listAdminAuditLogs,
};
