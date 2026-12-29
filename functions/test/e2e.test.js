'use strict';

/**
 * Multi-emulator End-to-End (E2E) integration suite for LifeCare:
 *   - Firebase Auth Emulator (client SDK + Admin SDK)
 *   - Cloud Firestore Emulator (enforcing real firestore.rules on client SDK)
 *   - Cloud Functions Gen 2 Emulator (running real exports.api Express app)
 *
 * Strictly zero-cost and isolated:
 *   - Refuses to execute unless project ID starts with "demo-" AND all three
 *     emulator hosts point to loopback addresses (127.0.0.1 / localhost).
 *   - Clears Auth & Firestore emulator state before every test and after the suite.
 *   - Uses synthetic accounts and dynamically generated runtime passwords only.
 */
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { after, before, beforeEach, describe, it } = require('node:test');

const { initializeApp: initAdminApp, getApps: getAdminApps } = require('firebase-admin/app');
const { getAuth: getAdminAuth } = require('firebase-admin/auth');
const { getFirestore: getAdminFirestore, FieldValue } = require('firebase-admin/firestore');

const { deleteApp, initializeApp: initClientApp } = require('firebase/app');
const {
  connectAuthEmulator,
  createUserWithEmailAndPassword,
  getAuth: getClientAuth,
  signInWithEmailAndPassword,
  signOut,
} = require('firebase/auth');
const {
  collection,
  connectFirestoreEmulator,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  getFirestore: getClientFirestore,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} = require('firebase/firestore');

function assertLoopbackHost(envName) {
  const raw = (process.env[envName] || '').trim();
  if (!raw) {
    throw new Error(`${envName} must be set for E2E tests. Refusing to run without emulators.`);
  }
  const match = /^(127\.0\.0\.1|localhost):(\d+)$/.exec(raw);
  if (!match) {
    throw new Error(`${envName} must be a loopback host:port (received "${raw}"). Refusing to run.`);
  }
  const port = Number(match[2]);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`${envName} port is invalid.`);
  }
  return { raw, host: match[1], port };
}

const PROJECT_ID = (
  process.env.LIFECARE_E2E_PROJECT_ID ||
  process.env.GCLOUD_PROJECT ||
  process.env.FIREBASE_PROJECT_ID ||
  ''
).trim();

if (!/^demo-[a-z0-9-]+$/i.test(PROJECT_ID)) {
  throw new Error(
    `E2E suite refused to run: project ID must start with "demo-" (received "${PROJECT_ID || '<empty>'}").`,
  );
}

const AUTH_EMU = assertLoopbackHost('FIREBASE_AUTH_EMULATOR_HOST');
const FIRESTORE_EMU = assertLoopbackHost('FIRESTORE_EMULATOR_HOST');
const FUNCTIONS_EMU = assertLoopbackHost('FUNCTIONS_EMULATOR_HOST');
const API_BASE_URL = `http://${FUNCTIONS_EMU.raw}/${PROJECT_ID}/asia-south1/api`;

const activeClientApps = [];
let adminAuth;
let adminDb;

function randomPass() {
  return `E2e-${crypto.randomBytes(12).toString('hex')}!`;
}

async function clearEmulators() {
  const authRes = await fetch(
    `http://${AUTH_EMU.raw}/emulator/v1/projects/${PROJECT_ID}/accounts`,
    { method: 'DELETE' },
  );
  if (!authRes.ok) {
    throw new Error(`Failed to reset Auth emulator (${authRes.status}).`);
  }

  const fsRes = await fetch(
    `http://${FIRESTORE_EMU.raw}/emulator/v1/projects/${PROJECT_ID}/databases/(default)/documents`,
    { method: 'DELETE' },
  );
  if (!fsRes.ok) {
    throw new Error(`Failed to reset Firestore emulator (${fsRes.status}).`);
  }
}

function createClientSession(label) {
  const app = initClientApp(
    {
      apiKey: `demo-e2e-${'not-a-real-key'}`,
      authDomain: `${PROJECT_ID}.firebaseapp.com`,
      projectId: PROJECT_ID,
      storageBucket: `${PROJECT_ID}.firebasestorage.app`,
    },
    `${label}-${crypto.randomUUID()}`,
  );
  const auth = getClientAuth(app);
  const db = getClientFirestore(app);
  connectAuthEmulator(auth, `http://${AUTH_EMU.raw}`, { disableWarnings: true });
  connectFirestoreEmulator(db, FIRESTORE_EMU.host, FIRESTORE_EMU.port);
  activeClientApps.push(app);
  return { app, auth, db };
}

async function cleanupClientSessions() {
  while (activeClientApps.length > 0) {
    const app = activeClientApps.pop();
    await deleteApp(app);
  }
}

async function apiCall(path, { method = 'GET', token = null, body = undefined } = {}) {
  const headers = {};
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  const response = await fetch(`${API_BASE_URL}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let payload = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }
  return { response, status: response.status, payload };
}

async function registerVerifiedUser(session, email, password) {
  const cred = await createUserWithEmailAndPassword(session.auth, email, password);
  await adminAuth.updateUser(cred.user.uid, { emailVerified: true });
  const token = await cred.user.getIdToken(true);
  return { user: cred.user, uid: cred.user.uid, token };
}

async function seedActiveAdmin(session, email) {
  const pass = randomPass();
  const created = await registerVerifiedUser(session, email, pass);
  await adminAuth.setCustomUserClaims(created.uid, { role: 'admin', adminGen: 1 });
  await adminDb.collection('admins').doc(created.uid).set({
    uid: created.uid,
    status: 'active',
    operationId: 'e2e-seed-admin',
    generation: 1,
    activeGeneration: 1,
    lock: null,
    reconciliationRequired: false,
    failureStage: null,
    activatedAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  });
  const token = await created.user.getIdToken(true);
  return { ...created, token };
}

async function expectPermissionDenied(promise) {
  await assert.rejects(
    promise,
    (err) => err?.code === 'permission-denied' || /PERMISSION_DENIED|insufficient permissions/i.test(String(err?.message || '')),
  );
}

describe('LifeCare Multi-Emulator E2E Suite (Auth + Firestore + Functions Gen 2)', () => {
  before(() => {
    if (getAdminApps().length === 0) {
      initAdminApp({ projectId: PROJECT_ID });
    }
    adminAuth = getAdminAuth();
    adminDb = getAdminFirestore();
  });

  beforeEach(async () => {
    await cleanupClientSessions();
    await clearEmulators();
  });

  after(async () => {
    await cleanupClientSessions();
    await clearEmulators();
  });

  it('A. Authentication: registration, login, invalid login, logout, and unauthorized access', async () => {
    const email = 'patient.auth@lifecare.test';
    const pass = randomPass();
    const session = createClientSession('auth-pat');

    const reg = await createUserWithEmailAndPassword(session.auth, email, pass);
    assert.ok(reg.user.uid);
    const idToken = await reg.user.getIdToken();
    assert.ok(typeof idToken === 'string' && idToken.length > 20);

    await signOut(session.auth);
    assert.equal(session.auth.currentUser, null);

    // Invalid password rejected
    await assert.rejects(
      signInWithEmailAndPassword(session.auth, email, `${pass}-wrong`),
      (err) => typeof err?.code === 'string' && err.code.startsWith('auth/'),
    );

    // Valid login succeeds
    const login = await signInWithEmailAndPassword(session.auth, email, pass);
    assert.equal(login.user.uid, reg.user.uid);

    // Logout clears session and blocks unauthorized Firestore & API reads
    await signOut(session.auth);
    assert.equal(session.auth.currentUser, null);
    await expectPermissionDenied(getDoc(doc(session.db, 'users', reg.user.uid)));

    const unauthApi = await apiCall('/consents/patient');
    assert.equal(unauthApi.status, 401);
    assert.equal(unauthApi.payload?.error?.code, 'unauthenticated');
  });

  it('B. Patient profile: create, read own, update permitted fields, block cross-patient access and patientId changes', async () => {
    const patASession = createClientSession('prof-a');
    const patBSession = createClientSession('prof-b');
    const patA = await registerVerifiedUser(patASession, 'patient.a@lifecare.test', randomPass());
    await registerVerifiedUser(patBSession, 'patient.b@lifecare.test', randomPass());

    const profileRef = doc(patASession.db, 'users', patA.uid);
    await setDoc(profileRef, {
      patientId: `LC-${patA.uid}`,
      fullName: 'Synthetic Patient A',
      phoneNumber: '+91-5550101',
    });

    const ownSnap = await getDoc(profileRef);
    assert.equal(ownSnap.exists(), true);
    assert.equal(ownSnap.data().patientId, `LC-${patA.uid}`);
    assert.equal(ownSnap.data().fullName, 'Synthetic Patient A');

    await updateDoc(profileRef, {
      fullName: 'Synthetic Patient A Updated',
      phoneNumber: '+91-5550199',
    });
    const updatedSnap = await getDoc(profileRef);
    assert.equal(updatedSnap.data().fullName, 'Synthetic Patient A Updated');

    // Prevent patientId modification
    await expectPermissionDenied(
      updateDoc(profileRef, { patientId: 'LC-tampered-id' }),
    );

    // Prevent Patient B from reading or modifying Patient A profile
    const patAFromB = doc(patBSession.db, 'users', patA.uid);
    await expectPermissionDenied(getDoc(patAFromB));
    await expectPermissionDenied(updateDoc(patAFromB, { fullName: 'Hijacked' }));
  });

  it('C. Medical records: create, retrieve own, isolate across patients, reject unauthorized writes, verify ownership', async () => {
    const patASession = createClientSession('rec-a');
    const patBSession = createClientSession('rec-b');
    const patA = await registerVerifiedUser(patASession, 'records.a@lifecare.test', randomPass());
    await registerVerifiedUser(patBSession, 'records.b@lifecare.test', randomPass());

    const recRef = doc(patASession.db, 'medicalRecords', 'rec-e2e-a1');
    await setDoc(recRef, {
      patientUid: patA.uid,
      title: 'CBC Lab Panel',
      category: 'Laboratory Report',
      doctorName: 'Dr. Synthetic One',
      hospitalName: 'Emulator General',
      visitDate: '2026-12-20',
      diagnosis: 'Synthetic confidential lab finding',
      submittedByUid: patA.uid,
      submittedByRole: 'patient',
      verificationStatus: 'unverified',
      createdAt: serverTimestamp(),
    });

    const ownQuery = await getDocs(
      query(collection(patASession.db, 'medicalRecords'), where('patientUid', '==', patA.uid)),
    );
    assert.equal(ownQuery.size, 1);
    const saved = ownQuery.docs[0].data();
    assert.equal(saved.patientUid, patA.uid);
    assert.equal(saved.submittedByUid, patA.uid);
    assert.equal(saved.verificationStatus, 'unverified');

    // Cross-patient read & spoofed write denied
    await expectPermissionDenied(getDoc(doc(patBSession.db, 'medicalRecords', 'rec-e2e-a1')));
    await expectPermissionDenied(
      getDocs(query(collection(patBSession.db, 'medicalRecords'), where('patientUid', '==', patA.uid))),
    );
    await expectPermissionDenied(
      setDoc(doc(patBSession.db, 'medicalRecords', 'rec-e2e-spoof'), {
        patientUid: patA.uid,
        title: 'Spoofed Record',
        category: 'Other',
        doctorName: 'Dr. Spoof',
        hospitalName: 'Fake Clinic',
        visitDate: '2026-12-21',
        diagnosis: 'Unauthorized',
        submittedByUid: patA.uid,
        submittedByRole: 'patient',
        verificationStatus: 'unverified',
        createdAt: serverTimestamp(),
      }),
    );

    // Forged verificationStatus, update, and delete rejected
    await expectPermissionDenied(
      setDoc(doc(patASession.db, 'medicalRecords', 'rec-e2e-forged'), {
        patientUid: patA.uid,
        title: 'Forged Verified',
        category: 'Laboratory Report',
        doctorName: 'Dr. Fake',
        hospitalName: 'Clinic',
        visitDate: '2026-12-21',
        diagnosis: 'Notes',
        submittedByUid: patA.uid,
        submittedByRole: 'doctor',
        verificationStatus: 'verified',
        createdAt: serverTimestamp(),
      }),
    );
    await expectPermissionDenied(updateDoc(recRef, { title: 'Tampered' }));
    await expectPermissionDenied(deleteDoc(recRef));
  });

  it('D. Doctor access and consent: admin verification, consent grant/scope, unauthorized denial, revocation, and audit trail', async () => {
    const adminSession = createClientSession('d-admin');
    const patSession = createClientSession('d-pat');
    const doc1Session = createClientSession('d-doc1');
    const doc2Session = createClientSession('d-doc2');

    const admin = await seedActiveAdmin(adminSession, 'admin.e2e@lifecare.test');
    const pat = await registerVerifiedUser(patSession, 'pat.consent@lifecare.test', randomPass());
    const doc1 = await registerVerifiedUser(doc1Session, 'doc1.e2e@lifecare.test', randomPass());
    const doc2 = await registerVerifiedUser(doc2Session, 'doc2.e2e@lifecare.test', randomPass());

    // Patient profile + 2 records in different categories
    await setDoc(doc(patSession.db, 'users', pat.uid), {
      patientId: `LC-${pat.uid}`,
      fullName: 'Consent Patient',
      phoneNumber: '+91-5550150',
    });
    await setDoc(doc(patSession.db, 'medicalRecords', 'rec-lab-1'), {
      patientUid: pat.uid,
      title: 'Lab Record Allowed',
      category: 'Laboratory Report',
      doctorName: 'Dr. Alpha',
      hospitalName: 'E2E Hospital',
      visitDate: '2026-12-22',
      diagnosis: 'SECRET_DIAGNOSIS_SHOULD_NOT_ENTER_AUDIT',
      submittedByUid: pat.uid,
      submittedByRole: 'patient',
      verificationStatus: 'unverified',
      createdAt: serverTimestamp(),
    });
    await setDoc(doc(patSession.db, 'medicalRecords', 'rec-rx-1'), {
      patientUid: pat.uid,
      title: 'Prescription Hidden',
      category: 'Prescription',
      doctorName: 'Dr. Beta',
      hospitalName: 'E2E Hospital',
      visitDate: '2026-12-23',
      diagnosis: 'Out-of-scope diagnosis',
      submittedByUid: pat.uid,
      submittedByRole: 'patient',
      verificationStatus: 'unverified',
      createdAt: serverTimestamp(),
    });

    // Register two doctors via trusted API & verify both via Admin API
    for (const [idx, d] of [doc1, doc2].entries()) {
      const regRes = await apiCall('/doctors/register', {
        method: 'POST',
        token: d.token,
        body: {
          fullName: `Dr. E2E ${idx + 1}`,
          phoneNumber: `+91-555020${idx + 1}`,
          registrationNumber: `E2E-REG-000${idx + 1}`,
          issuingCouncil: 'Emulator Council',
          specialization: 'Internal Medicine',
          clinicName: 'E2E Medical Center',
        },
      });
      assert.equal(regRes.status, 201, JSON.stringify(regRes.payload));

      const verifyRes = await apiCall(`/admin/doctors/${d.uid}/decision`, {
        method: 'POST',
        token: admin.token,
        body: {
          decision: 'verified',
          verificationMethod: 'manual_registry_lookup',
          evidenceReference: `E2E-TICKET-00${idx + 1}`,
        },
      });
      assert.equal(verifyRes.status, 200, JSON.stringify(verifyRes.payload));
    }

    const doc1Token = await doc1.user.getIdToken(true);
    const doc2Token = await doc2.user.getIdToken(true);

    // Direct client SDK reads by verified doctor must remain denied
    await expectPermissionDenied(getDoc(doc(doc1Session.db, 'medicalRecords', 'rec-lab-1')));

    // Doctor 1 denied without consent
    const noConsentRes = await apiCall(
      `/doctor/patients/${pat.uid}/records`,
      { token: doc1Token },
    );
    assert.equal(noConsentRes.status, 403);

    // Patient grants category-scoped consent to Doctor 1 only
    const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
    const grantRes = await apiCall('/consents', {
      method: 'POST',
      token: pat.token,
      body: {
        doctorUid: doc1.uid,
        scopeType: 'categories',
        allowedCategories: ['Laboratory Report'],
        expiresAt,
      },
    });
    assert.equal(grantRes.status, 201, JSON.stringify(grantRes.payload));
    const consentId = grantRes.payload?.consent?.consentId;
    assert.ok(consentId);

    // Direct consent read by doctor must still fail
    await expectPermissionDenied(getDoc(doc(doc1Session.db, 'patientConsents', consentId)));

    // Authorized Doctor 1 gets ONLY permitted Laboratory Report record
    const allowedRes = await apiCall(
      `/doctor/patients/${pat.uid}/records?consentId=${encodeURIComponent(consentId)}`,
      { token: doc1Token },
    );
    assert.equal(allowedRes.status, 200, JSON.stringify(allowedRes.payload));
    assert.equal(allowedRes.payload?.records?.length, 1);
    assert.equal(allowedRes.payload.records[0].id, 'rec-lab-1');

    // Unauthorized Doctor 2 cannot reuse Doctor 1's consentId
    const wrongDocRes = await apiCall(
      `/doctor/patients/${pat.uid}/records?consentId=${encodeURIComponent(consentId)}`,
      { token: doc2Token },
    );
    assert.equal(wrongDocRes.status, 403);

    // Patient revokes consent -> Doctor 1 immediately denied on retry
    const revokeRes = await apiCall(`/consents/${consentId}/revoke`, {
      method: 'POST',
      token: pat.token,
    });
    assert.equal(revokeRes.status, 200, JSON.stringify(revokeRes.payload));
    assert.equal(revokeRes.payload?.consent?.status, 'revoked');

    const afterRevokeRes = await apiCall(
      `/doctor/patients/${pat.uid}/records?consentId=${encodeURIComponent(consentId)}`,
      { token: doc1Token },
    );
    assert.equal(afterRevokeRes.status, 403);

    // Verify audit events exist and contain zero PHI
    const auditRes = await apiCall('/audit/me?limit=50', { token: pat.token });
    assert.equal(auditRes.status, 200, JSON.stringify(auditRes.payload));
    const eventTypes = new Set((auditRes.payload?.logs || []).map((e) => e.eventType));
    assert.equal(eventTypes.has('CONSENT_GRANTED'), true);
    assert.equal(eventTypes.has('RECORD_ACCESS_GRANTED'), true);
    assert.equal(eventTypes.has('RECORD_ACCESS_DENIED'), true);
    assert.equal(eventTypes.has('CONSENT_REVOKED'), true);
    assert.equal(
      JSON.stringify(auditRes.payload).includes('SECRET_DIAGNOSIS_SHOULD_NOT_ENTER_AUDIT'),
      false,
    );
  });

  it('E. Cloud Functions/API: health, invalid/revoked tokens, RBAC, error shapes, and security headers', async () => {
    // Public /health endpoint reachable with API security headers
    const healthRes = await apiCall('/health');
    assert.equal(healthRes.status, 200);
    assert.equal(healthRes.payload?.status, 'ok');
    assert.equal(healthRes.response.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(healthRes.response.headers.get('x-frame-options'), 'DENY');
    assert.equal(healthRes.response.headers.get('cache-control'), 'no-store');
    assert.ok(healthRes.response.headers.get('x-correlation-id'));

    // Invalid token rejected with 401
    const badTokRes = await apiCall('/consents/patient', { token: 'not-a-valid-jwt-token' });
    assert.equal(badTokRes.status, 401);
    assert.equal(badTokRes.payload?.error?.code, 'unauthenticated');

    // Unknown route returns 404
    const notFoundRes = await apiCall('/does-not-exist-e2e');
    assert.equal(notFoundRes.status, 404);
    assert.equal(notFoundRes.payload?.error?.code, 'not_found');

    // Set up synthetic patient and doctor
    const patSession = createClientSession('e-pat');
    const docSession = createClientSession('e-doc');
    const pat = await registerVerifiedUser(patSession, 'api.pat@lifecare.test', randomPass());
    const docUser = await registerVerifiedUser(docSession, 'api.doc@lifecare.test', randomPass());
    await adminAuth.setCustomUserClaims(docUser.uid, { role: 'doctor', doctorStatus: 'pending' });
    const docToken = await docUser.user.getIdToken(true);

    // Patient rejected on doctor & admin routes
    const patOnDoc = await apiCall('/doctor/patients', { token: pat.token });
    assert.equal(patOnDoc.status, 403);
    assert.equal(patOnDoc.payload?.error?.code, 'forbidden');

    const patOnAdmin = await apiCall('/admin/verification-requests', { token: pat.token });
    assert.equal(patOnAdmin.status, 403);
    assert.equal(patOnAdmin.payload?.error?.code, 'forbidden');

    // Doctor rejected on patient consent route
    const docOnPat = await apiCall('/consents', {
      method: 'POST',
      token: docToken,
      body: { doctorUid: docUser.uid, scopeType: 'categories', allowedCategories: ['Other'], expiresAt: new Date(Date.now() + 86400000).toISOString() },
    });
    assert.equal(docOnPat.status, 403);
    assert.equal(docOnPat.payload?.error?.code, 'forbidden');

    // Validation error (unapproved "all" consent scope) returns 400
    const badScope = await apiCall('/consents', {
      method: 'POST',
      token: pat.token,
      body: {
        doctorUid: docUser.uid,
        scopeType: 'all',
        expiresAt: new Date(Date.now() + 86400000).toISOString(),
      },
    });
    assert.equal(badScope.status, 400);
    assert.equal(badScope.payload?.error?.code, 'invalid_input');

    // Disabled account token rejected via live checkRevoked=true
    await adminAuth.updateUser(pat.uid, { disabled: true });
    const disabledRes = await apiCall('/consents/patient', { token: pat.token });
    assert.equal(disabledRes.status, 401);
    assert.equal(disabledRes.payload?.error?.code, 'unauthenticated');
  });
});
