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

if (getApps().length === 0) {
  initializeApp();
}

const app = createApiApp({
  appCheck: getAppCheck(),
  auth: getAuth(),
  db: getFirestore(),
  FieldValue,
  Timestamp,
  // Distributed edge rate limiting (Cloud Armor / API Gateway / Redis store)
  // must be configured before production launch; do not use an in-memory map here.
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
