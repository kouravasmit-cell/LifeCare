'use strict';

const { randomUUID } = require('node:crypto');
const { COLLECTIONS } = require('./constants');

function buildAuditEntry({
  eventId = randomUUID(),
  eventType,
  actorUid,
  actorRole,
  targetUid = null,
  operation = null,
  failureStage = null,
  reconciliationRequired = false,
  safeguards = null,
  patientUid = null,
  doctorUid = null,
  consentId = null,
  recordId = null,
  result,
  reasonCode = null,
  correlationId = null,
  serverTimestamp,
}) {
  // Never store medical record titles, diagnoses, notes, tokens, or secrets in audit logs.
  return {
    eventId,
    eventType,
    actorUid: actorUid || null,
    actorRole: actorRole || 'unknown',
    targetUid,
    operation,
    failureStage,
    reconciliationRequired: Boolean(reconciliationRequired),
    safeguards,
    patientUid,
    doctorUid,
    consentId,
    recordId,
    timestamp: serverTimestamp,
    result,
    reasonCode,
    correlationId,
  };
}

async function writeAuditLog(db, FieldValue, payload) {
  const entry = buildAuditEntry({
    ...payload,
    serverTimestamp: FieldValue.serverTimestamp(),
  });
  await db.collection(COLLECTIONS.AUDIT_LOGS).doc(entry.eventId).set(entry);
  return entry;
}

function writeAuditLogInTransaction(tx, db, FieldValue, payload) {
  const entry = buildAuditEntry({
    ...payload,
    serverTimestamp: FieldValue.serverTimestamp(),
  });
  const ref = db.collection(COLLECTIONS.AUDIT_LOGS).doc(entry.eventId);
  tx.set(ref, entry);
  return entry;
}

module.exports = {
  buildAuditEntry,
  writeAuditLog,
  writeAuditLogInTransaction,
};
