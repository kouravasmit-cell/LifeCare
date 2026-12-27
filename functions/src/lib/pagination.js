'use strict';

const { HttpError } = require('./errors');
const { requireDocumentId } = require('./validation');

/**
 * Resolves a validated document-ID cursor strictly on the server so clients
 * can never inject arbitrary Firestore field values or paginate across another
 * user's or filter's documents.
 */
async function resolveCursorSnapshot(db, collectionName, rawCursor, assertAllowed) {
  if (rawCursor === undefined || rawCursor === null || rawCursor === '') {
    return null;
  }
  const trimmed = typeof rawCursor === 'string' ? rawCursor.trim() : '';
  if (!trimmed) {
    return null;
  }
  const docId = requireDocumentId(trimmed, 'Cursor');
  const snap = await db.collection(collectionName).doc(docId).get();
  if (!snap.exists) {
    throw new HttpError(400, 'invalid_cursor', 'Pagination cursor is invalid.');
  }
  if (assertAllowed && !assertAllowed(snap.data(), snap.id)) {
    throw new HttpError(400, 'invalid_cursor', 'Pagination cursor is invalid.');
  }
  return snap;
}

function slicePageDocs(docs, limit) {
  const hasMore = docs.length > limit;
  const pageDocs = hasMore ? docs.slice(0, limit) : docs;
  const nextCursor = hasMore ? pageDocs[pageDocs.length - 1].id : null;
  return { pageDocs, nextCursor, hasMore };
}

module.exports = {
  resolveCursorSnapshot,
  slicePageDocs,
};
