'use strict';

const { COLLECTIONS, ROLES } = require('../lib/constants');
const { timestampToIso } = require('../lib/validation');

function sanitizeAuditLog(doc) {
  return {
    eventId: doc.eventId,
    eventType: doc.eventType,
    actorUid: doc.actorUid || null,
    actorRole: doc.actorRole || 'unknown',
    patientUid: doc.patientUid || null,
    doctorUid: doc.doctorUid || null,
    consentId: doc.consentId || null,
    recordId: doc.recordId || null,
    result: doc.result,
    reasonCode: doc.reasonCode || null,
    correlationId: doc.correlationId || null,
    timestamp: timestampToIso(doc.timestamp),
  };
}

async function listMyAuditLogs({ db }, user, limit = 50) {
  let snapshot;
  if (user.role === ROLES.DOCTOR) {
    snapshot = await db
      .collection(COLLECTIONS.AUDIT_LOGS)
      .where('doctorUid', '==', user.uid)
      .limit(limit)
      .get();
  } else {
    snapshot = await db
      .collection(COLLECTIONS.AUDIT_LOGS)
      .where('patientUid', '==', user.uid)
      .limit(limit)
      .get();
  }

  const logs = snapshot.docs
    .map((doc) => sanitizeAuditLog(doc.data()))
    .sort((a, b) => (b.timestamp || '').localeCompare(a.timestamp || ''));

  return { logs };
}

module.exports = {
  listMyAuditLogs,
};
