'use strict';

const { onRequest } = require('firebase-functions/v2/https');
const { initializeApp, getApps } = require('firebase-admin/app');
const { getAuth } = require('firebase-admin/auth');
const {
  getFirestore,
  FieldValue,
  Timestamp,
} = require('firebase-admin/firestore');

const { createApiApp } = require('./src/app');

if (getApps().length === 0) {
  initializeApp();
}

const app = createApiApp({
  auth: getAuth(),
  db: getFirestore(),
  FieldValue,
  Timestamp,
});

exports.api = onRequest(
  {
    region: 'us-central1',
    // Disable wrapper-level CORS so Express environment-aware CORS is enforced.
    cors: false,
    maxInstances: 10,
  },
  app,
);
