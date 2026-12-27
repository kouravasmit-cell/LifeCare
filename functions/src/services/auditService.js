'use strict';

const { COLLECTIONS, ROLES } = require('../lib/constants');
const { resolveCursorSnapshot, slicePageDocs } = require('../lib/pagination');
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

async function listMyAuditLogs({ db }, user, options = 50) {
  const limit = typeof options === 'number' ? options : options?.limit ?? 50;
  const cursor = typeof options === 'object' ? options?.cursor ?? null : null;
  const scopeField = user.role === ROLES.DOCTOR ? 'doctorUid' : 'patientUid';

  const cursorSnap = await resolveCursorSnapshot(
    db,
    COLLECTIONS.AUDIT_LOGS,
    cursor,
    (data) => data?.[scopeField] === user.uid,
  );

  let queryRef = db
    .collection(COLLECTIONS.AUDIT_LOGS)
    .where(scopeField, '==', user.uid)
    .orderBy('timestamp', 'desc');
  if (cursorSnap) {
    queryRef = queryRef.startAfter(cursorSnap);
  }
  const snapshot = await queryRef.limit(limit + 1).get();
  const { pageDocs, nextCursor, hasMore } = slicePageDocs(snapshot.docs, limit);

  return {
    logs: pageDocs.map((doc) => sanitizeAuditLog(doc.data())),
    nextCursor,
    hasMore,
  };
}

module.exports = {
  listMyAuditLogs,
};
