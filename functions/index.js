'use strict';

const { onRequest } = require('firebase-functions/v2/https');
const { initializeApp, getApps } = require('firebase-admin/app');
const { getAppCheck } = require('firebase-admin/app-check');
const { getAuth } = require('firebase-admin/auth');
const {
  getFirestore,
  FieldValue,
  Timestamp,
} = require('firebase-admin/firestore');

const { createApiApp } = require('./src/app');
const { createFirestoreRateLimitStore } = require('./src/middleware/rateLimit');

if (getApps().length === 0) {
  initializeApp();
}

const db = getFirestore();

const app = createApiApp({
  appCheck: getAppCheck(),
  auth: getAuth(),
  db,
  FieldValue,
  Timestamp,
  // Shared transactional Firestore rate-limit store across maxInstances > 1.
  // TTL policy for `rateLimits.expireAt` is declared locally in firestore.indexes.json
  // (NOT deployed/enabled in production yet). Add Cloud Armor / API Gateway edge
  // limiting before high-volume launch.
  rateLimitStore: createFirestoreRateLimitStore({
    db,
    FieldValue,
    Timestamp,
  }),
});

exports.api = onRequest(
  {
    // Aligned with live Firestore (default) database location (asia-south1, Mumbai).
    region: 'asia-south1',
    // Disable wrapper-level CORS so Express environment-aware CORS is enforced.
    cors: false,
    maxInstances: 10,
  },
  app,
);
