'use strict';

/**
 * Out-of-band administrator bootstrap / removal / lock-recovery script.
 * Requires Application Default Credentials (production) or local emulator env vars.
 * Never invoked by the frontend.
 *
 * IMPORTANT: Firebase Auth custom claims and Cloud Firestore (admins/{uid} and
 * auditLogs) are separate services and do NOT share a transaction.
 *
 * Distributed per-UID locking & fail-closed design:
 * - Backend /admin/* endpoints require BOTH a valid non-revoked role="admin"
 *   token claim AND admins/{uid}.status === "active" in Firestore.
 * - Grant and revoke acquire an exclusive transactional lock on admins/{uid}
 *   using a unique operationId and monotonic generation counter. No automatic
 *   lock takeover or TTL steal is performed; abandoned locks fail closed and
 *   require explicit manual recovery (--release-lock --expected-operation-id).
 * - Before every Auth mutation and every status transition, the script verifies
 *   lock ownership, operationId, generation, and expected status in a Firestore
 *   transaction so a stale operation cannot overwrite a newer revocation.
 * - Residual TOCTOU limitation: if a lock is manually overridden in the narrow
 *   window between an ownership check and a Firebase Auth RPC, that Auth RPC
 *   could still land in Auth; however, the stale operation's final Firestore
 *   activation check will still fail and keep /admin/* access denied.
 *
 * Grant admin:
 *   node scripts/bootstrapAdmin.js --uid <AUTH_UID> --confirm-admin-bootstrap
 *
 * Safely revoke admin:
 *   node scripts/bootstrapAdmin.js --uid <AUTH_UID> --revoke --confirm-admin-bootstrap
 *
 * Manually recover an abandoned/failed lock (after reconciling Auth & Firestore):
 *   node scripts/bootstrapAdmin.js --uid <AUTH_UID> --release-lock --expected-operation-id <OP_ID> --confirm-admin-bootstrap
 */
const { randomUUID } = require('node:crypto');
const { initializeApp, getApps } = require('firebase-admin/app');
const { getAuth } = require('firebase-admin/auth');
const { getFirestore, FieldValue } = require('firebase-admin/firestore');

const {
  ADMIN_STATUSES,
  AUDIT_EVENT_TYPES,
  COLLECTIONS,
  ROLES,
} = require('../src/lib/constants');
const { writeAuditLog, writeAuditLogInTransaction } = require('../src/lib/audit');
const { requireDocumentId } = require('../src/lib/validation');

class AdminOperationError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'AdminOperationError';
    this.code = code;
    this.details = details;
  }
}

function parseArgs(argv) {
  function readFlagValue(flag) {
    const index = argv.indexOf(flag);
    if (index < 0) return '';
    const value = argv[index + 1];
    if (!value || value.startsWith('--')) return '';
    return value;
  }

  const uid = readFlagValue('--uid');
  const expectedOperationId = readFlagValue('--expected-operation-id');
  const confirmed = argv.includes('--confirm-admin-bootstrap');
  const revoke = argv.includes('--revoke');
  const releaseLock = argv.includes('--release-lock');
  return { uid, expectedOperationId, confirmed, revoke, releaseLock };
}

async function tryWriteAudit(db, fv, payload) {
  try {
    await writeAuditLog(db, fv, payload);
    return { ok: true, error: null };
  } catch (error) {
    return { ok: false, error };
  }
}

function verifyOwnershipOrThrow(
  data,
  { uid, operationId, generation, expectedStatus },
) {
  if (!data) {
    throw new AdminOperationError(
      'STALE_OPERATION',
      `Operation ${operationId} lost ownership of admins/${uid}: document is missing.`,
      { uid, operationId, generation, expectedStatus, actualStatus: null },
    );
  }
  if (
    !data.lock ||
    data.lock.operationId !== operationId ||
    data.operationId !== operationId ||
    data.generation !== generation ||
    data.status !== expectedStatus
  ) {
    throw new AdminOperationError(
      'STALE_OPERATION',
      `Operation ${operationId} (gen=${generation}, expectedStatus=${expectedStatus}) ` +
        `no longer owns admins/${uid} (actualOp=${data.operationId || 'none'}, ` +
        `lockOp=${data.lock?.operationId || 'none'}, actualGen=${data.generation ?? 'none'}, ` +
        `actualStatus=${data.status || 'none'}). Aborting to avoid overriding a newer operation.`,
      {
        uid,
        operationId,
        generation,
        expectedStatus,
        actualOperationId: data.operationId || null,
        actualLockOperationId: data.lock?.operationId || null,
        actualGeneration: data.generation ?? null,
        actualStatus: data.status || null,
      },
    );
  }
}

async function acquireAdminLock({
  db,
  fv,
  uid,
  operationId,
  operation,
  targetStatus,
  checkIdempotency,
  preconditionCheck,
}) {
  const adminRef = db.collection(COLLECTIONS.ADMINS).doc(uid);

  return db.runTransaction(async (tx) => {
    const snap = await tx.get(adminRef);
    const current = snap.exists ? snap.data() : null;

    if (preconditionCheck) {
      await preconditionCheck(tx);
    }

    if (current?.lock) {
      throw new AdminOperationError(
        'LOCK_CONFLICT',
        `Admin operation lock conflict for UID ${uid}: locked by operationId=${current.lock.operationId} ` +
          `(${current.lock.operation || 'unknown'}, status=${current.status || 'unknown'}). ` +
          `Wait for completion or reconcile manually with --release-lock --expected-operation-id ${current.lock.operationId}.`,
        {
          uid,
          existingOperationId: current.lock.operationId,
          existingOperation: current.lock.operation || null,
          status: current.status || null,
        },
      );
    }

    if (checkIdempotency && checkIdempotency(current)) {
      return { skipped: true, currentDoc: current, generation: current?.generation ?? 0 };
    }

    const previousGen = Number.isInteger(current?.generation) ? current.generation : 0;
    const generation = previousGen + 1;

    const lockPayload = {
      uid,
      status: targetStatus,
      operationId,
      generation,
      lock: {
        operationId,
        operation,
        acquiredAt: fv.serverTimestamp(),
      },
      failureStage: null,
      reconciliationRequired: false,
      updatedAt: fv.serverTimestamp(),
    };
    if (targetStatus === ADMIN_STATUSES.PENDING_REVOCATION) {
      lockPayload.activeGeneration = null;
    }

    tx.set(adminRef, lockPayload, { merge: true });

    return { skipped: false, currentDoc: current, generation };
  });
}

async function assertOperationOwnership({
  db,
  uid,
  operationId,
  generation,
  expectedStatus,
}) {
  const adminRef = db.collection(COLLECTIONS.ADMINS).doc(uid);
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(adminRef);
    verifyOwnershipOrThrow(snap.exists ? snap.data() : null, {
      uid,
      operationId,
      generation,
      expectedStatus,
    });
  });
}

async function transitionAdminStatusWithLock({
  db,
  fv,
  uid,
  operationId,
  generation,
  expectedStatus,
  nextStatus,
  releaseLock = false,
  failureStage = null,
  reconciliationRequired = false,
}) {
  const adminRef = db.collection(COLLECTIONS.ADMINS).doc(uid);
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(adminRef);
    verifyOwnershipOrThrow(snap.exists ? snap.data() : null, {
      uid,
      operationId,
      generation,
      expectedStatus,
    });

    const payload = {
      uid,
      status: nextStatus,
      operationId,
      generation,
      failureStage,
      reconciliationRequired: Boolean(reconciliationRequired),
      updatedAt: fv.serverTimestamp(),
    };
    if (releaseLock) {
      payload.lock = null;
    }
    if (nextStatus === ADMIN_STATUSES.ACTIVE) {
      payload.activeGeneration = generation;
      payload.activatedAt = fv.serverTimestamp();
    } else {
      payload.activeGeneration = null;
    }
    if (nextStatus === ADMIN_STATUSES.REVOKED) {
      payload.revokedAt = fv.serverTimestamp();
    }
    tx.set(adminRef, payload, { merge: true });
  });
}

async function tryTransitionStatusWithLock(args) {
  try {
    await transitionAdminStatusWithLock(args);
    return { ok: true, error: null, stale: false };
  } catch (error) {
    return {
      ok: false,
      error,
      stale: error instanceof AdminOperationError && error.code === 'STALE_OPERATION',
    };
  }
}

async function recoverAdminLock({
  db,
  fv,
  uid: rawUid,
  expectedOperationId: rawExpectedOpId,
  actorUid = 'cli-bootstrap',
  confirmed = false,
  logger = console,
}) {
  if (!rawUid || !rawExpectedOpId || !confirmed) {
    throw new AdminOperationError(
      'INVALID_ARGUMENTS',
      'Usage: node scripts/bootstrapAdmin.js --uid <AUTH_UID> --release-lock --expected-operation-id <OP_ID> --confirm-admin-bootstrap',
    );
  }

  const uid = requireDocumentId(rawUid, 'Target UID');
  const expectedOperationId = requireDocumentId(
    rawExpectedOpId,
    'Expected operation ID',
  );
  const adminRef = db.collection(COLLECTIONS.ADMINS).doc(uid);

  const outcome = await db.runTransaction(async (tx) => {
    const snap = await tx.get(adminRef);
    if (!snap.exists) {
      throw new AdminOperationError(
        'LOCK_RECOVERY_FAILED',
        `Cannot release lock for UID ${uid}: admins/${uid} document does not exist.`,
        { uid, expectedOperationId },
      );
    }

    const current = snap.data();
    if (!current.lock || current.lock.operationId !== expectedOperationId) {
      throw new AdminOperationError(
        'LOCK_RECOVERY_FAILED',
        `Cannot release lock for UID ${uid}: expected operationId=${expectedOperationId}, ` +
          `but active lock is ${current.lock?.operationId || 'none'}. Lock was NOT modified.`,
        {
          uid,
          expectedOperationId,
          actualLockOperationId: current.lock?.operationId || null,
        },
      );
    }

    // Never allow lock recovery to leave or flip an account into "active".
    const nextStatus =
      current.status === ADMIN_STATUSES.ACTIVE ||
      current.status === ADMIN_STATUSES.PENDING_ACTIVATION
        ? ADMIN_STATUSES.FAILED
        : current.status || ADMIN_STATUSES.FAILED;
    const reconciliationRequired = nextStatus !== ADMIN_STATUSES.REVOKED;

    writeAuditLogInTransaction(tx, db, fv, {
      eventType: AUDIT_EVENT_TYPES.ADMIN_ACTION,
      actorUid,
      actorRole: 'system',
      targetUid: uid,
      operation: 'ADMIN_LOCK_RECOVERY',
      failureStage: current.failureStage || null,
      reconciliationRequired,
      result: 'allowed',
      reasonCode: 'ADMIN_LOCK_RELEASED',
      correlationId: expectedOperationId,
    });

    tx.set(
      adminRef,
      {
        lock: null,
        status: nextStatus,
        activeGeneration: null,
        reconciliationRequired,
        updatedAt: fv.serverTimestamp(),
      },
      { merge: true },
    );

    return { nextStatus, reconciliationRequired };
  });

  logger.log(
    `Released lock ${expectedOperationId} for UID ${uid}. status=${outcome.nextStatus}, reconciliationRequired=${outcome.reconciliationRequired}.`,
  );
  return {
    status: 'lock_released',
    uid,
    releasedOperationId: expectedOperationId,
    adminStatus: outcome.nextStatus,
    reconciliationRequired: outcome.reconciliationRequired,
  };
}

async function attemptGrantRollback({
  auth,
  db,
  fv,
  uid,
  previousClaims,
  actorUid,
  operationId,
  generation,
  triggerStage,
}) {
  const errors = [];
  const failedStages = [];

  // Step 1: Transactionally verify ownership and move to fail-closed "failed" state.
  // Keeping lock held until rollback is fully confirmed.
  const failClosedRes = await tryTransitionStatusWithLock({
    db,
    fv,
    uid,
    operationId,
    generation,
    expectedStatus: ADMIN_STATUSES.PENDING_ACTIVATION,
    nextStatus: ADMIN_STATUSES.FAILED,
    releaseLock: false,
    failureStage: `rollback_from_${triggerStage}`,
    reconciliationRequired: true,
  });

  if (!failClosedRes.ok) {
    failedStages.push(
      failClosedRes.stale ? 'rollback_ownership_stale' : 'rollback_fail_closed_status',
    );
    errors.push(`${failedStages[0]}:${failClosedRes.error.message}`);

    if (!failClosedRes.stale) {
      await tryWriteAudit(db, fv, {
        eventType: AUDIT_EVENT_TYPES.ADMIN_ROLLBACK_FAILED,
        actorUid,
        actorRole: 'system',
        targetUid: uid,
        operation: 'ADMIN_BOOTSTRAP_ROLLBACK',
        failureStage: failedStages.join(','),
        reconciliationRequired: true,
        result: 'failed',
        reasonCode: 'ADMIN_ROLLBACK_FAILED',
        correlationId: operationId,
      });
    }

    return {
      confirmed: false,
      reconciliationRequired: true,
      stale: failClosedRes.stale,
      failedStages,
      errors,
    };
  }

  // Step 2: Record ADMIN_ROLLBACK_INITIATED. Failure MUST prevent confirmed rollback success.
  const initAuditRes = await tryWriteAudit(db, fv, {
    eventType: AUDIT_EVENT_TYPES.ADMIN_ROLLBACK_INITIATED,
    actorUid,
    actorRole: 'system',
    targetUid: uid,
    operation: 'ADMIN_BOOTSTRAP_ROLLBACK',
    failureStage: triggerStage,
    reconciliationRequired: true,
    result: 'pending',
    reasonCode: 'ADMIN_ROLLBACK_INITIATED',
    correlationId: operationId,
  });
  if (!initAuditRes.ok) {
    failedStages.push('rollback_initiated_audit');
    errors.push(`rollback_initiated_audit:${initAuditRes.error.message}`);
  }

  // Step 3: Verify ownership before restoring Auth claims so a stale rollback
  // cannot undo a newer operation.
  let claimsRestored = false;
  let ownershipLost = false;
  try {
    await assertOperationOwnership({
      db,
      uid,
      operationId,
      generation,
      expectedStatus: ADMIN_STATUSES.FAILED,
    });
    // Never leave role="admin" or adminGen fencing token on a rolled-back "revoked" account.
    const rollbackClaims = { ...previousClaims };
    if (rollbackClaims.role === ROLES.ADMIN) {
      delete rollbackClaims.role;
    }
    delete rollbackClaims.adminGen;
    await auth.setCustomUserClaims(uid, rollbackClaims);
    claimsRestored = true;
  } catch (error) {
    if (error instanceof AdminOperationError && error.code === 'STALE_OPERATION') {
      ownershipLost = true;
      failedStages.push('rollback_ownership_stale');
      errors.push(`rollback_ownership_stale:${error.message}`);
    } else {
      failedStages.push('restore_custom_claims');
      errors.push(`restore_custom_claims:${error.message}`);
    }
  }

  // Step 4: Verify ownership and revoke refresh tokens.
  let tokensRevoked = false;
  if (!ownershipLost) {
    try {
      await assertOperationOwnership({
        db,
        uid,
        operationId,
        generation,
        expectedStatus: ADMIN_STATUSES.FAILED,
      });
      await auth.revokeRefreshTokens(uid);
      tokensRevoked = true;
    } catch (error) {
      if (error instanceof AdminOperationError && error.code === 'STALE_OPERATION') {
        ownershipLost = true;
        failedStages.push('rollback_ownership_stale');
        errors.push(`rollback_ownership_stale:${error.message}`);
      } else {
        failedStages.push('rollback_revoke_refresh_tokens');
        errors.push(`rollback_revoke_refresh_tokens:${error.message}`);
      }
    }
  }

  // Step 5: Rollback may ONLY be confirmed if initiation audit, claim restore,
  // token revocation, completion audit, AND final status/lock release ALL succeed.
  if (initAuditRes.ok && claimsRestored && tokensRevoked && !ownershipLost) {
    const completeAuditRes = await tryWriteAudit(db, fv, {
      eventType: AUDIT_EVENT_TYPES.ADMIN_ROLLBACK_COMPLETED,
      actorUid,
      actorRole: 'system',
      targetUid: uid,
      operation: 'ADMIN_BOOTSTRAP_ROLLBACK',
      failureStage: triggerStage,
      reconciliationRequired: false,
      result: 'allowed',
      reasonCode: 'ADMIN_ROLLBACK_COMPLETED',
      correlationId: operationId,
    });
    if (!completeAuditRes.ok) {
      failedStages.push('rollback_completed_audit');
      errors.push(`rollback_completed_audit:${completeAuditRes.error.message}`);
    } else {
      const revokedStatusRes = await tryTransitionStatusWithLock({
        db,
        fv,
        uid,
        operationId,
        generation,
        expectedStatus: ADMIN_STATUSES.FAILED,
        nextStatus: ADMIN_STATUSES.REVOKED,
        releaseLock: true,
        failureStage: null,
        reconciliationRequired: false,
      });
      if (!revokedStatusRes.ok) {
        failedStages.push(
          revokedStatusRes.stale
            ? 'rollback_ownership_stale'
            : 'rollback_finalize_status',
        );
        errors.push(`${failedStages[failedStages.length - 1]}:${revokedStatusRes.error.message}`);
      } else {
        return {
          confirmed: true,
          reconciliationRequired: false,
          stale: false,
          failedStages: [],
          errors: [],
        };
      }
    }
  }

  // Unconfirmed rollback: keep status="failed", reconciliationRequired=true, lock held
  // (unless ownership was already lost to a newer operation).
  if (!ownershipLost) {
    await tryTransitionStatusWithLock({
      db,
      fv,
      uid,
      operationId,
      generation,
      expectedStatus: ADMIN_STATUSES.FAILED,
      nextStatus: ADMIN_STATUSES.FAILED,
      releaseLock: false,
      failureStage: failedStages.join(',') || `rollback_failed_from_${triggerStage}`,
      reconciliationRequired: true,
    });
  }

  const failedAuditRes = await tryWriteAudit(db, fv, {
    eventType: AUDIT_EVENT_TYPES.ADMIN_ROLLBACK_FAILED,
    actorUid,
    actorRole: 'system',
    targetUid: uid,
    operation: 'ADMIN_BOOTSTRAP_ROLLBACK',
    failureStage: failedStages.join(',') || triggerStage,
    reconciliationRequired: true,
    result: 'failed',
    reasonCode: 'ADMIN_ROLLBACK_FAILED',
    correlationId: operationId,
  });
  if (!failedAuditRes.ok) {
    failedStages.push('rollback_failed_audit');
    errors.push(`rollback_failed_audit:${failedAuditRes.error.message}`);
  }

  return {
    confirmed: false,
    reconciliationRequired: true,
    stale: ownershipLost,
    failedStages,
    errors,
  };
}

async function runAdminBootstrap({
  auth,
  db,
  FieldValue: fv,
  uid: rawUid,
  confirmed,
  revoke = false,
  actorUid = 'cli-bootstrap',
  logger = console,
}) {
  if (!rawUid || !confirmed) {
    throw new AdminOperationError(
      'INVALID_ARGUMENTS',
      'Usage: node scripts/bootstrapAdmin.js --uid <AUTH_UID> [--revoke] --confirm-admin-bootstrap',
    );
  }

  const uid = requireDocumentId(rawUid, 'Target UID');
  const user = await auth.getUser(uid);
  const previousClaims = { ...(user.customClaims || {}) };
  const operationId = randomUUID();

  if (revoke) {
    // Step 1 (FAIL-CLOSED): Transactionally acquire per-UID lock and set
    // admins/{uid}.status = "pending_revocation" BEFORE modifying Auth.
    let lockResult;
    try {
      lockResult = await acquireAdminLock({
        db,
        fv,
        uid: user.uid,
        operationId,
        operation: 'ADMIN_REVOKE',
        targetStatus: ADMIN_STATUSES.PENDING_REVOCATION,
        checkIdempotency: (doc) =>
          previousClaims.role !== ROLES.ADMIN &&
          previousClaims.adminGen === undefined &&
          (!doc || doc.status === ADMIN_STATUSES.REVOKED),
      });
    } catch (error) {
      // If another active operation holds the lock, NEVER mutate Auth claims.
      if (error instanceof AdminOperationError && error.code === 'LOCK_CONFLICT') {
        throw error;
      }

      // Initial Firestore status/lock write failed! Re-read fresh Auth claims
      // before attempting independent Auth-side safeguards (preserving unrelated
      // claims) and record every outcome explicitly.
      const failedStages = ['initial_status_write'];
      const errors = [`initial_status_write:${error.message}`];

      let latestClaims = previousClaims;
      let latestDisabled = user.disabled === true;
      try {
        const freshUser = await auth.getUser(user.uid);
        latestClaims = { ...(freshUser.customClaims || {}) };
        latestDisabled = freshUser.disabled === true;
      } catch {
        // Keep initial snapshot claims if live lookup also fails during outage.
      }
      const freshNextClaims = { ...latestClaims };
      delete freshNextClaims.role;
      delete freshNextClaims.adminGen;

      let claimRemoved =
        latestClaims.role !== ROLES.ADMIN &&
        latestClaims.adminGen === undefined;
      if (!claimRemoved) {
        try {
          await auth.setCustomUserClaims(user.uid, freshNextClaims);
          claimRemoved = true;
        } catch (claimError) {
          failedStages.push('remove_custom_claims');
          errors.push(`remove_custom_claims:${claimError.message}`);
        }
      }

      let tokensRevoked = false;
      try {
        await auth.revokeRefreshTokens(user.uid);
        tokensRevoked = true;
      } catch (revokeError) {
        failedStages.push('revoke_refresh_tokens');
        errors.push(`revoke_refresh_tokens:${revokeError.message}`);
      }

      // If Firestore cannot persist the lock and either Auth safeguard fails,
      // disable the account as a last-resort session gate. The auth middleware
      // verifies revocation/disabled state on every request. This is an
      // emergency action because it also temporarily blocks patient access.
      let accountDisabled = latestDisabled;
      if ((!claimRemoved || !tokensRevoked) && !accountDisabled) {
        try {
          await auth.updateUser(user.uid, { disabled: true });
          accountDisabled = true;
        } catch (disableError) {
          failedStages.push('disable_account');
          errors.push(`disable_account:${disableError.message}`);
        }
      }

      const attemptedSafeguards = {
        statusWritten: false,
        claimRemoved,
        tokensRevoked,
        accountDisabled,
      };
      const auditRes = await tryWriteAudit(db, fv, {
        eventType: AUDIT_EVENT_TYPES.ADMIN_REVOKE_FAILED,
        actorUid,
        actorRole: 'system',
        targetUid: user.uid,
        operation: 'ADMIN_REVOKE',
        failureStage: failedStages.join(','),
        reconciliationRequired: true,
        safeguards: attemptedSafeguards,
        result: 'failed',
        reasonCode: 'INITIAL_STATUS_WRITE_FAILED',
        correlationId: operationId,
      });
      if (!auditRes.ok) {
        failedStages.push('failure_audit');
        errors.push(`failure_audit:${auditRes.error.message}`);
      }

      const safeguards = {
        ...attemptedSafeguards,
        auditWritten: auditRes.ok,
      };
      const denialGuaranteeWarning =
        accountDisabled
          ? `Firebase account ${user.uid} is disabled, so authenticated API requests should be rejected; ` +
            'the account must be reviewed and explicitly re-enabled after reconciliation.'
          : !claimRemoved || !tokensRevoked
          ? 'Because Firestore AND one or more Auth safeguards failed, admins/' +
            `${user.uid} may still be "active" and already issued ID tokens may continue ` +
            'authorizing /admin/* routes until expiry or until recovery succeeds.'
          : `Auth claim removal and refresh-token revocation succeeded, but admins/${user.uid} ` +
            'was NOT confirmed as "pending_revocation"/"revoked". Reconcile Firestore immediately.';

      throw new AdminOperationError(
        'INITIAL_STATUS_WRITE_FAILED',
        `CRITICAL: Initial pending_revocation write failed (${error.message}) for targetUid=${user.uid}, ` +
          `operationId=${operationId}. failedStages=${failedStages.join(',')}. ` +
          `safeguards=${JSON.stringify(safeguards)}. ${denialGuaranteeWarning}`,
        {
          uid: user.uid,
          operationId,
          failedStages,
          errors,
          safeguards,
          reconciliationRequired: true,
        },
      );
    }

    if (lockResult.skipped) {
      logger.log(
        `UID ${user.uid} is not currently an active admin. Skipping duplicate revoke and audit event.`,
      );
      return { status: 'not_admin', uid: user.uid, operationId: null };
    }

    const { generation } = lockResult;

    // Step 2: Record pre-revoke intent audit.
    try {
      await writeAuditLog(db, fv, {
        eventType: AUDIT_EVENT_TYPES.ADMIN_REVOKE_INITIATED,
        actorUid,
        actorRole: 'system',
        targetUid: user.uid,
        operation: 'ADMIN_REVOKE',
        result: 'pending',
        reasonCode: 'ADMIN_REVOKE_INITIATED',
        correlationId: operationId,
      });
    } catch (error) {
      await tryWriteAudit(db, fv, {
        eventType: AUDIT_EVENT_TYPES.ADMIN_REVOKE_FAILED,
        actorUid,
        actorRole: 'system',
        targetUid: user.uid,
        operation: 'ADMIN_REVOKE',
        failureStage: 'initiated_audit',
        reconciliationRequired: true,
        result: 'failed',
        reasonCode: 'ADMIN_REVOKE_FAILED',
        correlationId: operationId,
      });
      throw new AdminOperationError(
        'RECONCILIATION_REQUIRED',
        `CRITICAL: Revoke initiated audit write failed (${error.message}) for targetUid=${user.uid}, operationId=${operationId}. ` +
          `Backend admin access is blocked (admins/${user.uid}.status="pending_revocation", lock held). ` +
          `Reconcile auditLogs, release lock ${operationId}, and retry --revoke.`,
        { uid: user.uid, operationId, failedStages: ['initiated_audit'], reconciliationRequired: true },
      );
    }

    // Step 3: Verify lock ownership, re-read LIVE Auth claims (preventing stale
    // pre-lock reads from skipping admin claim removal), and remove role="admin" + adminGen.
    let liveRevokeUser;
    try {
      await assertOperationOwnership({
        db,
        uid: user.uid,
        operationId,
        generation,
        expectedStatus: ADMIN_STATUSES.PENDING_REVOCATION,
      });
      liveRevokeUser = await auth.getUser(user.uid);
    } catch (error) {
      const isStale =
        error instanceof AdminOperationError && error.code === 'STALE_OPERATION';
      await tryWriteAudit(db, fv, {
        eventType: AUDIT_EVENT_TYPES.ADMIN_REVOKE_FAILED,
        actorUid,
        actorRole: 'system',
        targetUid: user.uid,
        operation: 'ADMIN_REVOKE',
        failureStage: isStale ? 'ownership_stale_pre_claim' : 'pre_claim_check',
        reconciliationRequired: true,
        result: 'failed',
        reasonCode: 'ADMIN_REVOKE_FAILED',
        correlationId: operationId,
      });
      throw error;
    }
    const liveRevokeClaims = { ...(liveRevokeUser.customClaims || {}) };
    if (
      liveRevokeClaims.role === ROLES.ADMIN ||
      liveRevokeClaims.adminGen !== undefined
    ) {
      const strippedClaims = { ...liveRevokeClaims };
      delete strippedClaims.role;
      delete strippedClaims.adminGen;
      try {
        await auth.setCustomUserClaims(user.uid, strippedClaims);
      } catch (error) {
        await tryWriteAudit(db, fv, {
          eventType: AUDIT_EVENT_TYPES.ADMIN_REVOKE_FAILED,
          actorUid,
          actorRole: 'system',
          targetUid: user.uid,
          operation: 'ADMIN_REVOKE',
          failureStage: 'remove_custom_claims',
          reconciliationRequired: true,
          result: 'failed',
          reasonCode: 'ADMIN_REVOKE_FAILED',
          correlationId: operationId,
        });
        throw new AdminOperationError(
          'RECONCILIATION_REQUIRED',
          `CRITICAL: Failed to remove admin custom claim (${error.message}) for targetUid=${user.uid}, operationId=${operationId}. ` +
            `Backend admin access remains blocked (admins/${user.uid}.status="pending_revocation", lock held). ` +
            `Inspect Auth claims, release lock ${operationId}, and retry --revoke.`,
          { uid: user.uid, operationId, failedStages: ['remove_custom_claims'], reconciliationRequired: true },
        );
      }
    }

    // Step 4: Verify lock ownership and revoke refresh tokens.
    try {
      await assertOperationOwnership({
        db,
        uid: user.uid,
        operationId,
        generation,
        expectedStatus: ADMIN_STATUSES.PENDING_REVOCATION,
      });
    } catch (error) {
      const isStale =
        error instanceof AdminOperationError && error.code === 'STALE_OPERATION';
      await tryWriteAudit(db, fv, {
        eventType: AUDIT_EVENT_TYPES.ADMIN_REVOKE_FAILED,
        actorUid,
        actorRole: 'system',
        targetUid: user.uid,
        operation: 'ADMIN_REVOKE',
        failureStage: isStale ? 'ownership_stale_pre_revoke' : 'pre_revoke_check',
        reconciliationRequired: true,
        result: 'failed',
        reasonCode: 'ADMIN_REVOKE_FAILED',
        correlationId: operationId,
      });
      throw error;
    }
    try {
      await auth.revokeRefreshTokens(user.uid);
    } catch (error) {
      await tryWriteAudit(db, fv, {
        eventType: AUDIT_EVENT_TYPES.ADMIN_REVOKE_FAILED,
        actorUid,
        actorRole: 'system',
        targetUid: user.uid,
        operation: 'ADMIN_REVOKE',
        failureStage: 'revoke_refresh_tokens',
        reconciliationRequired: true,
        result: 'failed',
        reasonCode: 'ADMIN_REVOKE_FAILED',
        correlationId: operationId,
      });
      throw new AdminOperationError(
        'RECONCILIATION_REQUIRED',
        `CRITICAL: Admin role claim was removed, but Firebase refresh-token revocation failed (${error.message}) ` +
          `for targetUid=${user.uid}, operationId=${operationId}. ` +
          `Old ID tokens remain blocked at backend /admin/* routes because admins/${user.uid}.status="pending_revocation" (lock held). ` +
          `Reconcile, release lock ${operationId}, and retry --revoke.`,
        { uid: user.uid, operationId, failedStages: ['revoke_refresh_tokens'], reconciliationRequired: true },
      );
    }

    // Step 5: Write completion audit BEFORE finalizing admins/{uid} and releasing lock.
    try {
      await writeAuditLog(db, fv, {
        eventType: AUDIT_EVENT_TYPES.ADMIN_REVOKED,
        actorUid,
        actorRole: 'system',
        targetUid: user.uid,
        operation: 'ADMIN_REVOKE',
        reconciliationRequired: false,
        result: 'allowed',
        reasonCode: 'ADMIN_REVOKED',
        correlationId: operationId,
      });
    } catch (error) {
      await tryWriteAudit(db, fv, {
        eventType: AUDIT_EVENT_TYPES.ADMIN_REVOKE_FAILED,
        actorUid,
        actorRole: 'system',
        targetUid: user.uid,
        operation: 'ADMIN_REVOKE',
        failureStage: 'completion_audit',
        reconciliationRequired: true,
        result: 'failed',
        reasonCode: 'ADMIN_REVOKE_FAILED',
        correlationId: operationId,
      });
      throw new AdminOperationError(
        'RECONCILIATION_REQUIRED',
        `CRITICAL: Admin claim removed and refresh tokens revoked, but ADMIN_REVOKED completion audit write failed (${error.message}) ` +
          `for targetUid=${user.uid}, operationId=${operationId}. ` +
          `admins/${user.uid}.status remains "pending_revocation" (fail-closed, lock held). Release lock ${operationId} and retry --revoke.`,
        { uid: user.uid, operationId, failedStages: ['completion_audit'], reconciliationRequired: true },
      );
    }

    // Step 6: Verify ownership, finalize status="revoked", and release lock atomically.
    try {
      await transitionAdminStatusWithLock({
        db,
        fv,
        uid: user.uid,
        operationId,
        generation,
        expectedStatus: ADMIN_STATUSES.PENDING_REVOCATION,
        nextStatus: ADMIN_STATUSES.REVOKED,
        releaseLock: true,
        failureStage: null,
        reconciliationRequired: false,
      });
    } catch (error) {
      if (error instanceof AdminOperationError && error.code === 'STALE_OPERATION') {
        throw error;
      }
      await tryWriteAudit(db, fv, {
        eventType: AUDIT_EVENT_TYPES.ADMIN_REVOKE_FAILED,
        actorUid,
        actorRole: 'system',
        targetUid: user.uid,
        operation: 'ADMIN_REVOKE',
        failureStage: 'finalize_admin_status',
        reconciliationRequired: true,
        result: 'failed',
        reasonCode: 'ADMIN_REVOKE_FAILED',
        correlationId: operationId,
      });
      throw new AdminOperationError(
        'RECONCILIATION_REQUIRED',
        `CRITICAL: Admin revocation completed in Auth and auditLogs, but failed to finalize admins/${user.uid}.status="revoked" (${error.message}) ` +
          `for operationId=${operationId}. Backend access remains blocked (lock held); release lock ${operationId} and retry --revoke.`,
        { uid: user.uid, operationId, failedStages: ['finalize_admin_status'], reconciliationRequired: true },
      );
    }

    logger.log(
      `Revoked admin custom claim for UID ${user.uid}, revoked refresh tokens, and marked admins/${user.uid} as revoked.`,
    );
    return { status: 'revoked', uid: user.uid, operationId, generation };
  }

  // ---- GRANT PATH ----
  if (user.emailVerified !== true) {
    logger.log(
      `WARNING: Target UID ${user.uid} does not have a verified email address. Production /admin/* endpoints require email_verified=true.`,
    );
  }
  if (previousClaims.role === ROLES.DOCTOR) {
    throw new AdminOperationError(
      'ROLE_CONFLICT',
      `Cannot grant administrator role to UID ${user.uid}: account is already a doctor.`,
      { uid: user.uid },
    );
  }

  // Step 1 (FAIL-CLOSED): Transactionally acquire per-UID lock and set pending_activation.
  const lockResult = await acquireAdminLock({
    db,
    fv,
    uid: user.uid,
    operationId,
    operation: 'ADMIN_BOOTSTRAP',
    targetStatus: ADMIN_STATUSES.PENDING_ACTIVATION,
    preconditionCheck: async (tx) => {
      const doctorSnap = await tx.get(db.collection(COLLECTIONS.DOCTORS).doc(user.uid));
      if (doctorSnap.exists) {
        throw new AdminOperationError(
          'ROLE_CONFLICT',
          `Cannot grant administrator role to UID ${user.uid}: a doctor profile exists for this account.`,
          { uid: user.uid },
        );
      }
    },
    checkIdempotency: (doc) =>
      previousClaims.role === ROLES.ADMIN &&
      doc?.status === ADMIN_STATUSES.ACTIVE &&
      Number.isInteger(doc?.activeGeneration) &&
      previousClaims.adminGen === doc.activeGeneration,
  });

  if (lockResult.skipped) {
    logger.log(
      `UID ${user.uid} is already an active admin. Skipping duplicate grant and audit event.`,
    );
    return { status: 'already_admin', uid: user.uid, operationId: null };
  }

  const { generation } = lockResult;

  // Step 2: Record pre-grant intent audit before modifying Auth claims.
  try {
    await writeAuditLog(db, fv, {
      eventType: AUDIT_EVENT_TYPES.ADMIN_BOOTSTRAP_INITIATED,
      actorUid,
      actorRole: 'system',
      targetUid: user.uid,
      operation: 'ADMIN_BOOTSTRAP',
      result: 'pending',
      reasonCode: 'ADMIN_BOOTSTRAP_INITIATED',
      correlationId: operationId,
    });
  } catch (error) {
    await tryTransitionStatusWithLock({
      db,
      fv,
      uid: user.uid,
      operationId,
      generation,
      expectedStatus: ADMIN_STATUSES.PENDING_ACTIVATION,
      nextStatus: ADMIN_STATUSES.FAILED,
      releaseLock: false,
      failureStage: 'initiated_audit',
      reconciliationRequired: true,
    });
    await tryWriteAudit(db, fv, {
      eventType: AUDIT_EVENT_TYPES.ADMIN_BOOTSTRAP_FAILED,
      actorUid,
      actorRole: 'system',
      targetUid: user.uid,
      operation: 'ADMIN_BOOTSTRAP',
      failureStage: 'initiated_audit',
      reconciliationRequired: true,
      result: 'failed',
      reasonCode: 'ADMIN_BOOTSTRAP_FAILED',
      correlationId: operationId,
    });
    throw new AdminOperationError(
      'RECONCILIATION_REQUIRED',
      `Admin bootstrap aborted before claim change: failed to write ADMIN_BOOTSTRAP_INITIATED (${error.message}) ` +
        `for targetUid=${user.uid}, operationId=${operationId}. admins/${user.uid}.status="failed" (lock held).`,
      { uid: user.uid, operationId, failedStages: ['initiated_audit'], reconciliationRequired: true },
    );
  }

  // Step 3: Verify lock ownership, re-read LIVE Auth claims to avoid overwriting
  // unrelated claims added before lock acquisition, and grant role="admin" + adminGen.
  let liveGrantUser;
  try {
    await assertOperationOwnership({
      db,
      uid: user.uid,
      operationId,
      generation,
      expectedStatus: ADMIN_STATUSES.PENDING_ACTIVATION,
    });
    liveGrantUser = await auth.getUser(user.uid);
  } catch (error) {
    const isStale =
      error instanceof AdminOperationError && error.code === 'STALE_OPERATION';
    if (!isStale) {
      await tryTransitionStatusWithLock({
        db,
        fv,
        uid: user.uid,
        operationId,
        generation,
        expectedStatus: ADMIN_STATUSES.PENDING_ACTIVATION,
        nextStatus: ADMIN_STATUSES.FAILED,
        releaseLock: false,
        failureStage: 'pre_claim_check',
        reconciliationRequired: true,
      });
    }
    await tryWriteAudit(db, fv, {
      eventType: AUDIT_EVENT_TYPES.ADMIN_BOOTSTRAP_FAILED,
      actorUid,
      actorRole: 'system',
      targetUid: user.uid,
      operation: 'ADMIN_BOOTSTRAP',
      failureStage: isStale ? 'ownership_stale_pre_claim' : 'pre_claim_check',
      reconciliationRequired: true,
      result: 'failed',
      reasonCode: 'ADMIN_BOOTSTRAP_FAILED',
      correlationId: operationId,
    });
    throw error;
  }
  const rollbackBaselineClaims = { ...(liveGrantUser.customClaims || {}) };
  if (rollbackBaselineClaims.role === ROLES.DOCTOR) {
    await tryTransitionStatusWithLock({
      db,
      fv,
      uid: user.uid,
      operationId,
      generation,
      expectedStatus: ADMIN_STATUSES.PENDING_ACTIVATION,
      nextStatus: ADMIN_STATUSES.FAILED,
      releaseLock: false,
      failureStage: 'role_conflict',
      reconciliationRequired: true,
    });
    throw new AdminOperationError(
      'ROLE_CONFLICT',
      `Cannot grant administrator role to UID ${user.uid}: account gained doctor role before claim update.`,
      { uid: user.uid, operationId },
    );
  }
  try {
    await auth.setCustomUserClaims(user.uid, {
      ...rollbackBaselineClaims,
      role: ROLES.ADMIN,
      adminGen: generation,
    });
  } catch (error) {
    await tryTransitionStatusWithLock({
      db,
      fv,
      uid: user.uid,
      operationId,
      generation,
      expectedStatus: ADMIN_STATUSES.PENDING_ACTIVATION,
      nextStatus: ADMIN_STATUSES.FAILED,
      releaseLock: false,
      failureStage: 'set_custom_claims',
      reconciliationRequired: true,
    });
    await tryWriteAudit(db, fv, {
      eventType: AUDIT_EVENT_TYPES.ADMIN_BOOTSTRAP_FAILED,
      actorUid,
      actorRole: 'system',
      targetUid: user.uid,
      operation: 'ADMIN_BOOTSTRAP',
      failureStage: 'set_custom_claims',
      reconciliationRequired: true,
      result: 'failed',
      reasonCode: 'ADMIN_BOOTSTRAP_FAILED',
      correlationId: operationId,
    });
    throw new AdminOperationError(
      'RECONCILIATION_REQUIRED',
      `Admin bootstrap failed during setCustomUserClaims (${error.message}) ` +
        `for targetUid=${user.uid}, operationId=${operationId}. ` +
        `admins/${user.uid}.status is set to "failed" (fail-closed, lock held).`,
      { uid: user.uid, operationId, failedStages: ['set_custom_claims'], reconciliationRequired: true },
    );
  }

  // Post-RPC fencing check: if ownership was lost during the Auth RPC itself,
  // abort immediately with STALE_OPERATION before revoking tokens or auditing
  // completion. The stale adminGen fencing token cannot authorize /admin/*.
  try {
    await assertOperationOwnership({
      db,
      uid: user.uid,
      operationId,
      generation,
      expectedStatus: ADMIN_STATUSES.PENDING_ACTIVATION,
    });
  } catch (error) {
    const isStale =
      error instanceof AdminOperationError && error.code === 'STALE_OPERATION';
    await tryWriteAudit(db, fv, {
      eventType: AUDIT_EVENT_TYPES.ADMIN_BOOTSTRAP_FAILED,
      actorUid,
      actorRole: 'system',
      targetUid: user.uid,
      operation: 'ADMIN_BOOTSTRAP',
      failureStage: isStale ? 'ownership_stale_post_claim' : 'post_claim_check',
      reconciliationRequired: true,
      result: 'failed',
      reasonCode: 'ADMIN_BOOTSTRAP_FAILED',
      correlationId: operationId,
    });
    throw error;
  }

  // Step 4: Verify lock ownership and revoke existing refresh tokens.
  try {
    await assertOperationOwnership({
      db,
      uid: user.uid,
      operationId,
      generation,
      expectedStatus: ADMIN_STATUSES.PENDING_ACTIVATION,
    });
  } catch (error) {
    const isStale =
      error instanceof AdminOperationError && error.code === 'STALE_OPERATION';
    await tryWriteAudit(db, fv, {
      eventType: AUDIT_EVENT_TYPES.ADMIN_BOOTSTRAP_FAILED,
      actorUid,
      actorRole: 'system',
      targetUid: user.uid,
      operation: 'ADMIN_BOOTSTRAP',
      failureStage: isStale ? 'ownership_stale_pre_revoke' : 'pre_revoke_check',
      reconciliationRequired: true,
      result: 'failed',
      reasonCode: 'ADMIN_BOOTSTRAP_FAILED',
      correlationId: operationId,
    });
    throw error;
  }
  try {
    await auth.revokeRefreshTokens(user.uid);
  } catch (error) {
    const rollback = await attemptGrantRollback({
      auth,
      db,
      fv,
      uid: user.uid,
      previousClaims: rollbackBaselineClaims,
      actorUid,
      operationId,
      generation,
      triggerStage: 'revoke_refresh_tokens',
    });
    await tryWriteAudit(db, fv, {
      eventType: AUDIT_EVENT_TYPES.ADMIN_BOOTSTRAP_FAILED,
      actorUid,
      actorRole: 'system',
      targetUid: user.uid,
      operation: 'ADMIN_BOOTSTRAP',
      failureStage: 'revoke_refresh_tokens',
      reconciliationRequired: rollback.reconciliationRequired,
      result: 'failed',
      reasonCode: 'ADMIN_BOOTSTRAP_FAILED',
      correlationId: operationId,
    });
    throw new AdminOperationError(
      'RECONCILIATION_REQUIRED',
      `CRITICAL: Admin bootstrap failed during revokeRefreshTokens (${error.message}) ` +
        `for targetUid=${user.uid}, operationId=${operationId}. ` +
        `Rollback confirmed=${rollback.confirmed}. reconciliationRequired=${rollback.reconciliationRequired}. ` +
        `${rollback.failedStages.length ? `Rollback failedStages=${rollback.failedStages.join(',')}. ` : ''}` +
        `${rollback.errors.length ? `Rollback errors: ${rollback.errors.join('; ')}. ` : ''}` +
        'Backend admin access remains blocked (fail-closed). Verify Auth claims before retrying.',
      { uid: user.uid, operationId, rollback },
    );
  }

  // Step 5: Write completion audit BEFORE activating admins/{uid}.
  try {
    await writeAuditLog(db, fv, {
      eventType: AUDIT_EVENT_TYPES.ADMIN_BOOTSTRAP_COMPLETED,
      actorUid,
      actorRole: 'system',
      targetUid: user.uid,
      operation: 'ADMIN_BOOTSTRAP',
      reconciliationRequired: false,
      result: 'allowed',
      reasonCode: 'ADMIN_BOOTSTRAP_COMPLETED',
      correlationId: operationId,
    });
  } catch (error) {
    const rollback = await attemptGrantRollback({
      auth,
      db,
      fv,
      uid: user.uid,
      previousClaims: rollbackBaselineClaims,
      actorUid,
      operationId,
      generation,
      triggerStage: 'completion_audit',
    });
    await tryWriteAudit(db, fv, {
      eventType: AUDIT_EVENT_TYPES.ADMIN_BOOTSTRAP_FAILED,
      actorUid,
      actorRole: 'system',
      targetUid: user.uid,
      operation: 'ADMIN_BOOTSTRAP',
      failureStage: 'completion_audit',
      reconciliationRequired: rollback.reconciliationRequired,
      result: 'failed',
      reasonCode: 'ADMIN_BOOTSTRAP_FAILED',
      correlationId: operationId,
    });
    throw new AdminOperationError(
      'RECONCILIATION_REQUIRED',
      `CRITICAL: Admin bootstrap failed during ADMIN_BOOTSTRAP_COMPLETED audit write (${error.message}) ` +
        `for targetUid=${user.uid}, operationId=${operationId}. ` +
        `Rollback confirmed=${rollback.confirmed}. reconciliationRequired=${rollback.reconciliationRequired}. ` +
        `${rollback.failedStages.length ? `Rollback failedStages=${rollback.failedStages.join(',')}. ` : ''}` +
        `${rollback.errors.length ? `Rollback errors: ${rollback.errors.join('; ')}. ` : ''}` +
        'Backend admin access remains blocked (fail-closed). Verify Auth claims before retrying.',
      { uid: user.uid, operationId, rollback },
    );
  }

  // Step 6 (LAST): Verify lock ownership, activate admins/{uid}, and release lock atomically.
  try {
    await transitionAdminStatusWithLock({
      db,
      fv,
      uid: user.uid,
      operationId,
      generation,
      expectedStatus: ADMIN_STATUSES.PENDING_ACTIVATION,
      nextStatus: ADMIN_STATUSES.ACTIVE,
      releaseLock: true,
      failureStage: null,
      reconciliationRequired: false,
    });
  } catch (error) {
    // If ownership was lost to a newer revoke/recovery, DO NOT touch Auth or overwrite status.
    if (error instanceof AdminOperationError && error.code === 'STALE_OPERATION') {
      throw error;
    }
    const rollback = await attemptGrantRollback({
      auth,
      db,
      fv,
      uid: user.uid,
      previousClaims: rollbackBaselineClaims,
      actorUid,
      operationId,
      generation,
      triggerStage: 'activate_admin_status',
    });
    await tryWriteAudit(db, fv, {
      eventType: AUDIT_EVENT_TYPES.ADMIN_BOOTSTRAP_FAILED,
      actorUid,
      actorRole: 'system',
      targetUid: user.uid,
      operation: 'ADMIN_BOOTSTRAP',
      failureStage: 'activate_admin_status',
      reconciliationRequired: rollback.reconciliationRequired,
      result: 'failed',
      reasonCode: 'ADMIN_BOOTSTRAP_FAILED',
      correlationId: operationId,
    });
    throw new AdminOperationError(
      'RECONCILIATION_REQUIRED',
      `CRITICAL: Admin bootstrap failed activating admins/${user.uid} (${error.message}) ` +
        `for operationId=${operationId}. ` +
        `Rollback confirmed=${rollback.confirmed}. reconciliationRequired=${rollback.reconciliationRequired}. ` +
        `${rollback.failedStages.length ? `Rollback failedStages=${rollback.failedStages.join(',')}. ` : ''}` +
        `${rollback.errors.length ? `Rollback errors: ${rollback.errors.join('; ')}. ` : ''}` +
        'Backend admin access remains blocked (fail-closed).',
      { uid: user.uid, operationId, rollback },
    );
  }

  logger.log(
    `Assigned active admin role to UID ${user.uid}. Existing tokens were revoked; the user must sign in again.`,
  );
  return { status: 'granted', uid: user.uid, operationId, generation };
}

function isLoopbackEmulatorHost(rawHost) {
  if (typeof rawHost !== 'string') return false;
  const trimmed = rawHost.trim();
  const match = trimmed.match(/^(127\.0\.0\.1|localhost|\[::1\]):(\d{1,5})$/i);
  if (!match) return false;
  const port = Number(match[2]);
  return Number.isInteger(port) && port >= 1 && port <= 65535;
}

function resolveCliProjectId(env = process.env) {
  const hasAuthVar = Object.prototype.hasOwnProperty.call(
    env,
    'FIREBASE_AUTH_EMULATOR_HOST',
  );
  const hasFirestoreVar = Object.prototype.hasOwnProperty.call(
    env,
    'FIRESTORE_EMULATOR_HOST',
  );
  const authHost = hasAuthVar
    ? String(env.FIREBASE_AUTH_EMULATOR_HOST ?? '').trim()
    : '';
  const firestoreHost = hasFirestoreVar
    ? String(env.FIRESTORE_EMULATOR_HOST ?? '').trim()
    : '';

  if (
    (hasAuthVar && !authHost) ||
    (hasFirestoreVar && !firestoreHost)
  ) {
    return {
      projectId: '',
      error:
        'Emulator host environment variable is empty or whitespace-only. Set both FIREBASE_AUTH_EMULATOR_HOST and FIRESTORE_EMULATOR_HOST or unset both.',
    };
  }

  if ((authHost && !firestoreHost) || (!authHost && firestoreHost)) {
    return {
      projectId: '',
      error:
        'Partial emulator configuration detected. Set BOTH FIREBASE_AUTH_EMULATOR_HOST and FIRESTORE_EMULATOR_HOST before running against local emulators.',
    };
  }

  if (authHost && firestoreHost) {
    if (!isLoopbackEmulatorHost(authHost) || !isLoopbackEmulatorHost(firestoreHost)) {
      return {
        projectId: '',
        error:
          'Emulator host values must be valid loopback host:port entries (127.0.0.1:<port>, localhost:<port>, or [::1]:<port>).',
      };
    }
  }

  const bothEmulators = Boolean(authHost && firestoreHost);
  const gcloudProject =
    typeof env.GCLOUD_PROJECT === 'string' ? env.GCLOUD_PROJECT.trim() : '';
  const firebaseProject =
    typeof env.FIREBASE_PROJECT_ID === 'string'
      ? env.FIREBASE_PROJECT_ID.trim()
      : '';

  if (gcloudProject && firebaseProject && gcloudProject !== firebaseProject) {
    return {
      projectId: '',
      error:
        'Conflicting GCLOUD_PROJECT and FIREBASE_PROJECT_ID environment variables.',
    };
  }

  const explicitProject = gcloudProject || firebaseProject;
  if (explicitProject) {
    return { projectId: explicitProject, isEmulator: bothEmulators, error: null };
  }

  if (bothEmulators) {
    return { projectId: 'lifecare-b546d', isEmulator: true, error: null };
  }

  return {
    projectId: '',
    error:
      'Set GCLOUD_PROJECT (or FIREBASE_PROJECT_ID) explicitly before running bootstrapAdmin.js outside the local emulators.',
  };
}

async function main() {
  const { uid, expectedOperationId, confirmed, revoke, releaseLock } = parseArgs(
    process.argv.slice(2),
  );
  if (!uid || !confirmed || (revoke && releaseLock)) {
    console.error(
      'Usage: node scripts/bootstrapAdmin.js --uid <AUTH_UID> [--revoke | --release-lock --expected-operation-id <OP_ID>] --confirm-admin-bootstrap',
    );
    process.exit(1);
  }

  const resolved = resolveCliProjectId(process.env);
  if (resolved.error || !resolved.projectId) {
    console.error(resolved.error || 'Unable to resolve Firebase project ID.');
    process.exit(1);
  }

  if (getApps().length === 0) {
    initializeApp({ projectId: resolved.projectId });
  }

  if (releaseLock) {
    await recoverAdminLock({
      db: getFirestore(),
      fv: FieldValue,
      uid,
      expectedOperationId,
      confirmed,
    });
    return;
  }

  await runAdminBootstrap({
    auth: getAuth(),
    db: getFirestore(),
    FieldValue,
    uid,
    confirmed,
    revoke,
  });
}

if (require.main === module) {
  main().catch((error) => {
    console.error('Admin bootstrap failed:', error.message);
    process.exit(1);
  });
}

module.exports = {
  AdminOperationError,
  parseArgs,
  resolveCliProjectId,
  acquireAdminLock,
  assertOperationOwnership,
  transitionAdminStatusWithLock,
  recoverAdminLock,
  runAdminBootstrap,
};
