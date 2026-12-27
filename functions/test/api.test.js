'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

const { createApiApp } = require('../src/app');
const { createRequireActiveAdmin } = require('../src/middleware/auth');
const {
  AdminOperationError,
  assertOperationOwnership,
  recoverAdminLock,
  runAdminBootstrap,
  transitionAdminStatusWithLock,
} = require('../scripts/bootstrapAdmin');
const { parseLimit } = require('../src/lib/validation');
const { createCorsOptions, resolveAllowedOrigins } = require('../src/lib/cors');
const {
  AUDIT_EVENT_TYPES,
  COLLECTIONS,
  DOCTOR_STATUSES,
  ROLES,
} = require('../src/lib/constants');

class FakeTimestamp {
  constructor(ms) {
    this._ms = ms;
  }
  static fromDate(date) {
    return new FakeTimestamp(date.getTime());
  }
  toDate() {
    return new Date(this._ms);
  }
  toMillis() {
    return this._ms;
  }
}

function createFakeEnv(initialTimeMs = Date.parse('2026-12-26T12:00:00.000Z')) {
  let currentTimeMs = initialTimeMs;
  const store = new Map();
  const users = new Map();
  const revokedUids = [];
  const serverTimestampSentinel = Symbol('serverTimestamp');

  function getCollection(name) {
    if (!store.has(name)) {
      store.set(name, new Map());
    }
    return store.get(name);
  }

  function resolveSentinels(data) {
    const out = {};
    for (const [key, value] of Object.entries(data)) {
      if (value === serverTimestampSentinel) {
        out[key] = new FakeTimestamp(currentTimeMs);
      } else if (Array.isArray(value)) {
        out[key] = [...value];
      } else {
        out[key] = value;
      }
    }
    return out;
  }

  function makeSnap(id, data) {
    return {
      id,
      exists: data !== undefined,
      data: () => (data === undefined ? undefined : { ...data }),
    };
  }

  function makeDocRef(collectionName, id) {
    return {
      collectionName,
      id,
      async get() {
        return makeSnap(id, getCollection(collectionName).get(id));
      },
      async set(data, options) {
        const col = getCollection(collectionName);
        const resolved = resolveSentinels(data);
        if (options?.merge && col.has(id)) {
          col.set(id, { ...col.get(id), ...resolved });
        } else {
          col.set(id, resolved);
        }
      },
      async update(data) {
        const col = getCollection(collectionName);
        if (!col.has(id)) {
          throw new Error(`Doc missing: ${collectionName}/${id}`);
        }
        col.set(id, { ...col.get(id), ...resolveSentinels(data) });
      },
      async delete() {
        getCollection(collectionName).delete(id);
      },
    };
  }

  function makeQuery(
    collectionName,
    filters = [],
    orderings = [],
    limitVal = null,
    cursorSnap = null,
  ) {
    return {
      where(field, op, val) {
        return makeQuery(
          collectionName,
          [...filters, { field, op, val }],
          orderings,
          limitVal,
          cursorSnap,
        );
      },
      orderBy(field, direction = 'asc') {
        return makeQuery(
          collectionName,
          filters,
          [...orderings, { field, direction }],
          limitVal,
          cursorSnap,
        );
      },
      startAfter(snap) {
        return makeQuery(collectionName, filters, orderings, limitVal, snap);
      },
      limit(n) {
        return makeQuery(collectionName, filters, orderings, n, cursorSnap);
      },
      async get() {
        const col = getCollection(collectionName);
        let entries = [...col.entries()].filter(([, data]) =>
          filters.every(({ field, op, val }) => {
            if (op === '==') return data[field] === val;
            if (op === 'in') return Array.isArray(val) && val.includes(data[field]);
            return false;
          }),
        );
        if (orderings.length > 0) {
          entries.sort(([idA, a], [idB, b]) => {
            for (const { field, direction } of orderings) {
              const av = a[field]?.toMillis ? a[field].toMillis() : a[field] ?? 0;
              const bv = b[field]?.toMillis ? b[field].toMillis() : b[field] ?? 0;
              if (av < bv) return direction === 'desc' ? 1 : -1;
              if (av > bv) return direction === 'desc' ? -1 : 1;
            }
            return idA.localeCompare(idB);
          });
        }
        if (cursorSnap) {
          const idx = entries.findIndex(([id]) => id === cursorSnap.id);
          entries = idx >= 0 ? entries.slice(idx + 1) : [];
        }
        if (limitVal !== null) {
          entries = entries.slice(0, limitVal);
        }
        return {
          docs: entries.map(([id, data]) => makeSnap(id, data)),
        };
      },
    };
  }

  const db = {
    collection(name) {
      return {
        doc(id) {
          return makeDocRef(name, id);
        },
        where(field, op, val) {
          return makeQuery(name, [{ field, op, val }], [], null);
        },
        orderBy(field, direction = 'asc') {
          return makeQuery(name, [], [{ field, direction }], null);
        },
        limit(n) {
          return makeQuery(name, [], [], n);
        },
      };
    },
    async runTransaction(fn) {
      const writes = [];
      const tx = {
        async get(ref) {
          if (writes.length > 0) {
            throw new Error(
              'Firestore transactions require all reads to be executed before all writes.',
            );
          }
          return ref.get();
        },
        set(ref, data, options) {
          writes.push(() => ref.set(data, options));
        },
        update(ref, data) {
          writes.push(() => ref.update(data));
        },
        delete(ref) {
          writes.push(() => ref.delete());
        },
      };
      const result = await fn(tx);
      for (const write of writes) {
        await write();
      }
      return result;
    },
  };

  const auth = {
    async getUser(uid) {
      const match = [...users.values()].find((u) => u.uid === uid);
      if (!match) {
        throw new Error(`User not found: ${uid}`);
      }
      return {
        uid: match.uid,
        email: match.email,
        disabled: match.disabled,
        customClaims: { ...match.claims },
      };
    },
    async verifyIdToken(token, checkRevoked) {
      if (checkRevoked !== true) {
        throw new Error('Must verify revocation');
      }
      const user = users.get(token);
      if (!user || user.revoked || user.disabled) {
        throw new Error('Invalid or revoked token');
      }
      return {
        uid: user.uid,
        email: user.email,
        ...user.claims,
      };
    },
    async setCustomUserClaims(uid, claims) {
      for (const u of users.values()) {
        if (u.uid === uid) {
          u.claims = { ...claims };
        }
      }
    },
    async revokeRefreshTokens(uid) {
      revokedUids.push(uid);
      for (const u of users.values()) {
        if (u.uid === uid) {
          u.revoked = true;
        }
      }
    },
  };

  const FieldValue = {
    serverTimestamp: () => serverTimestampSentinel,
  };

  return {
    auth,
    db,
    FieldValue,
    Timestamp: FakeTimestamp,
    now: () => currentTimeMs,
    advanceMs(ms) {
      currentTimeMs += ms;
    },
    addToken(token, { uid, email, claims = {} }) {
      users.set(token, { uid, email, claims, revoked: false, disabled: false });
    },
    setUserDisabled(uid, disabled) {
      for (const user of users.values()) {
        if (user.uid === uid) user.disabled = disabled;
      }
    },
    seedDoc(collectionName, id, data) {
      getCollection(collectionName).set(id, { ...data });
    },
    getDoc(collectionName, id) {
      return getCollection(collectionName).get(id);
    },
    getAuditLogs() {
      return [...getCollection(COLLECTIONS.AUDIT_LOGS).values()];
    },
    revokedUids,
  };
}

async function startServer(env) {
  const app = createApiApp({
    ...env,
    corsEnv: env.corsEnv || { FUNCTIONS_EMULATOR: 'true' },
  });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  async function request(method, path, { token, body } = {}) {
    const headers = {};
    if (token) headers.authorization = `Bearer ${token}`;
    if (body !== undefined) headers['content-type'] = 'application/json';
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const json = await res.json();
    return { status: res.status, json };
  }

  return {
    request,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

describe('LifeCare Phase 4 trusted backend API', () => {
  let env;
  let api;

  const validDoctorInput = {
    fullName: 'Dr. Alice Heart',
    phoneNumber: '+1-555-0100',
    registrationNumber: 'MC-2026-1001',
    issuingCouncil: 'State Medical Council',
    specialization: 'Cardiology',
    clinicName: 'Heart Care Clinic',
  };

  beforeEach(async () => {
    env = createFakeEnv();
    api = await startServer(env);

    env.addToken('tok-patient-a', {
      uid: 'pat-a',
      email: 'patient.a@lifecare.test',
    });
    env.addToken('tok-patient-b', {
      uid: 'pat-b',
      email: 'patient.b@lifecare.test',
    });
    env.addToken('tok-doc-1', {
      uid: 'doc-1',
      email: 'doc1@lifecare.test',
    });
    env.addToken('tok-doc-2', {
      uid: 'doc-2',
      email: 'doc2@lifecare.test',
      claims: { role: ROLES.DOCTOR, doctorStatus: DOCTOR_STATUSES.PENDING },
    });
    env.addToken('tok-admin', {
      uid: 'admin-1',
      email: 'admin@lifecare.test',
      claims: { role: ROLES.ADMIN, adminGen: 1 },
    });

    env.seedDoc(COLLECTIONS.USERS, 'pat-a', {
      patientId: 'LC-pat-a',
      fullName: 'Patient A',
      phoneNumber: '555-0111',
    });
    env.seedDoc(COLLECTIONS.USERS, 'pat-b', {
      patientId: 'LC-pat-b',
      fullName: 'Patient B',
      phoneNumber: '555-0222',
    });
    env.seedDoc(COLLECTIONS.ADMINS, 'admin-1', {
      uid: 'admin-1',
      status: 'active',
      generation: 1,
      activeGeneration: 1,
      operationId: 'test-seed-admin',
    });

    env.seedDoc(COLLECTIONS.MEDICAL_RECORDS, 'rec-a-lab', {
      patientUid: 'pat-a',
      title: 'Secret A Lipid Panel',
      category: 'Laboratory Report',
      doctorName: 'Dr. Old',
      hospitalName: 'Lab A',
      visitDate: '2026-11-01',
      diagnosis: 'CONFIDENTIAL_DIAGNOSIS_A_LAB',
      submittedByUid: 'pat-a',
      submittedByRole: 'patient',
      verificationStatus: 'unverified',
      createdAt: new FakeTimestamp(Date.parse('2026-11-01T00:00:00Z')),
    });
    env.seedDoc(COLLECTIONS.MEDICAL_RECORDS, 'rec-a-rx', {
      patientUid: 'pat-a',
      title: 'Secret A Prescription',
      category: 'Prescription',
      doctorName: 'Dr. Old',
      hospitalName: 'Clinic A',
      visitDate: '2026-11-02',
      diagnosis: 'CONFIDENTIAL_DIAGNOSIS_A_RX',
      submittedByUid: 'pat-a',
      submittedByRole: 'patient',
      verificationStatus: 'unverified',
      createdAt: new FakeTimestamp(Date.parse('2026-11-02T00:00:00Z')),
    });
    env.seedDoc(COLLECTIONS.MEDICAL_RECORDS, 'rec-b-lab', {
      patientUid: 'pat-b',
      title: 'Secret B Blood Test',
      category: 'Laboratory Report',
      doctorName: 'Dr. Beta',
      hospitalName: 'Lab B',
      visitDate: '2026-11-03',
      diagnosis: 'CONFIDENTIAL_DIAGNOSIS_B',
      submittedByUid: 'pat-b',
      submittedByRole: 'patient',
      verificationStatus: 'unverified',
      createdAt: new FakeTimestamp(Date.parse('2026-11-03T00:00:00Z')),
    });
  });

  afterEach(async () => {
    await api.close();
  });

  it('rejects unauthenticated requests with 401', async () => {
    const res = await api.request('GET', '/doctor/patients/pat-a/records');
    assert.equal(res.status, 401);
    assert.equal(res.json.error.code, 'unauthenticated');
  });

  it('rejects an existing administrator token after the Firebase account is disabled', async () => {
    env.setUserDisabled('admin-1', true);
    const res = await api.request('GET', '/admin/verification-requests', {
      token: 'tok-admin',
    });
    assert.equal(res.status, 401);
    assert.equal(res.json.error.code, 'unauthenticated');
  });

  it('registers doctors strictly as pending, blocks self-verification, and prevents patient/doctor role conflicts', async () => {
    const conflict = await api.request('POST', '/doctors/register', {
      token: 'tok-patient-a',
      body: validDoctorInput,
    });
    assert.equal(conflict.status, 409);

    const reg = await api.request('POST', '/doctors/register', {
      token: 'tok-doc-1',
      body: { ...validDoctorInput, status: 'verified', role: 'admin' },
    });
    assert.equal(reg.status, 201);
    assert.equal(reg.json.doctor.status, 'pending');
    assert.equal(
      env.getDoc(COLLECTIONS.DOCTOR_DIRECTORY, 'doc-1'),
      undefined,
    );

    // Doctor cannot approve their own account even on admin endpoint.
    const selfVerify = await api.request('POST', '/admin/doctors/doc-1/decision', {
      token: 'tok-doc-1',
      body: { decision: 'verified' },
    });
    assert.equal(selfVerify.status, 403);

    // Doctor cannot modify status via PATCH /doctors/me.
    const tamper = await api.request('PATCH', '/doctors/me', {
      token: 'tok-doc-1',
      body: { status: 'verified' },
    });
    assert.equal(tamper.status, 400);

    // Pending doctor cannot access patient records.
    const pendingAccess = await api.request(
      'GET',
      '/doctor/patients/pat-a/records?consentId=fake',
      { token: 'tok-doc-1' },
    );
    assert.equal(pendingAccess.status, 403);
    assert.ok(
      env
        .getAuditLogs()
        .some((l) => l.eventType === AUDIT_EVENT_TYPES.RECORD_ACCESS_DENIED),
    );
  });

  it('blocks admin self-approval and enforces admin approval/rejection/suspension + token revocation', async () => {
    await api.request('POST', '/doctors/register', {
      token: 'tok-doc-1',
      body: validDoctorInput,
    });

    // Unauthorized patient cannot approve doctors.
    const patApprove = await api.request('POST', '/admin/doctors/doc-1/decision', {
      token: 'tok-patient-a',
      body: { decision: 'verified' },
    });
    assert.equal(patApprove.status, 403);

    // Admin cannot approve themselves.
    env.seedDoc(COLLECTIONS.DOCTORS, 'admin-1', {
      uid: 'admin-1',
      role: ROLES.DOCTOR,
      status: DOCTOR_STATUSES.PENDING,
    });
    const adminSelf = await api.request(
      'POST',
      '/admin/doctors/admin-1/decision',
      {
        token: 'tok-admin',
        body: { decision: 'verified' },
      },
    );
    assert.equal(adminSelf.status, 403);

    // Approving without verificationMethod / evidenceReference must be rejected.
    const missingEvidence = await api.request(
      'POST',
      '/admin/doctors/doc-1/decision',
      {
        token: 'tok-admin',
        body: { decision: 'verified' },
      },
    );
    assert.equal(missingEvidence.status, 400);

    // Admin approves doc-1 with independent verification metadata.
    const approve = await api.request('POST', '/admin/doctors/doc-1/decision', {
      token: 'tok-admin',
      body: {
        decision: 'verified',
        reason: 'Verified against council registry',
        verificationMethod: 'official_council_portal',
        evidenceReference: 'SMC-LOOKUP-2026-0042',
      },
    });
    assert.equal(approve.status, 200);
    assert.equal(approve.json.doctor.status, 'verified');
    assert.equal(
      approve.json.doctor.credentialVerificationState,
      'independently_verified',
    );
    assert.equal(
      approve.json.doctor.verificationMethod,
      'official_council_portal',
    );
    assert.equal(
      approve.json.doctor.evidenceReference,
      'SMC-LOOKUP-2026-0042',
    );
    assert.equal(approve.json.doctor.verifiedByUid, 'admin-1');
    assert.ok(env.getDoc(COLLECTIONS.DOCTOR_DIRECTORY, 'doc-1'));

    // Patient directory exposes minimal fields only (no email or phoneNumber).
    const directory = await api.request('GET', '/doctors/verified', {
      token: 'tok-patient-a',
    });
    assert.equal(directory.status, 200);
    assert.equal(directory.json.doctors.length, 1);
    assert.equal(directory.json.doctors[0].email, undefined);
    assert.equal(directory.json.doctors[0].phoneNumber, undefined);

    // Admin suspends doc-1 -> removes from directory & revokes refresh tokens.
    const suspend = await api.request('POST', '/admin/doctors/doc-1/decision', {
      token: 'tok-admin',
      body: { decision: 'suspended', reason: 'Pending compliance review' },
    });
    assert.equal(suspend.status, 200);
    assert.equal(
      env.getDoc(COLLECTIONS.DOCTOR_DIRECTORY, 'doc-1'),
      undefined,
    );
    assert.ok(env.revokedUids.includes('doc-1'));

    // Suspended doctor token is now rejected with 401 on subsequent calls.
    const afterSuspend = await api.request('GET', '/doctor/patients', {
      token: 'tok-doc-1',
    });
    assert.equal(afterSuspend.status, 401);
  });

  it('enforces explicit consent scopes, max 1-year expiry, and blocks cross-patient record sharing', async () => {
    await api.request('POST', '/doctors/register', {
      token: 'tok-doc-1',
      body: validDoctorInput,
    });

    const futureIso = new Date(env.now() + 7 * 24 * 60 * 60 * 1000).toISOString();

    // Cannot grant consent to unverified doctor.
    const unverified = await api.request('POST', '/consents', {
      token: 'tok-patient-a',
      body: {
        doctorUid: 'doc-1',
        scopeType: 'categories',
        allowedCategories: ['Laboratory Report'],
        expiresAt: futureIso,
      },
    });
    assert.equal(unverified.status, 403);

    // Verify doc-1.
    await api.request('POST', '/admin/doctors/doc-1/decision', {
      token: 'tok-admin',
      body: {
        decision: 'verified',
        verificationMethod: 'official_council_portal',
        evidenceReference: 'SMC-LOOKUP-2026-0042',
      },
    });

    // Reject unrestricted "all" scope.
    const allScope = await api.request('POST', '/consents', {
      token: 'tok-patient-a',
      body: {
        doctorUid: 'doc-1',
        scopeType: 'all',
        expiresAt: futureIso,
      },
    });
    assert.equal(allScope.status, 400);

    // Reject client-supplied patientUid.
    const spoofPatient = await api.request('POST', '/consents', {
      token: 'tok-patient-a',
      body: {
        patientUid: 'pat-b',
        doctorUid: 'doc-1',
        scopeType: 'categories',
        allowedCategories: ['Laboratory Report'],
        expiresAt: futureIso,
      },
    });
    assert.equal(spoofPatient.status, 400);

    // Reject > 1 year expiry.
    const tooFar = new Date(env.now() + 400 * 24 * 60 * 60 * 1000).toISOString();
    const longExpiry = await api.request('POST', '/consents', {
      token: 'tok-patient-a',
      body: {
        doctorUid: 'doc-1',
        scopeType: 'categories',
        allowedCategories: ['Laboratory Report'],
        expiresAt: tooFar,
      },
    });
    assert.equal(longExpiry.status, 400);

    // Reject granting access to another patient's recordId.
    const otherPatientRec = await api.request('POST', '/consents', {
      token: 'tok-patient-a',
      body: {
        doctorUid: 'doc-1',
        scopeType: 'records',
        allowedRecordIds: ['rec-b-lab'],
        expiresAt: futureIso,
      },
    });
    assert.equal(otherPatientRec.status, 403);

    // Valid category-scoped consent succeeds.
    const grant = await api.request('POST', '/consents', {
      token: 'tok-patient-a',
      body: {
        doctorUid: 'doc-1',
        scopeType: 'categories',
        allowedCategories: ['Laboratory Report'],
        expiresAt: futureIso,
      },
    });
    assert.equal(grant.status, 201);
    const consentId = grant.json.consent.consentId;

    // Authorized doctor receives ONLY Laboratory Report for pat-a (no Prescription, no pat-b).
    const allowedRead = await api.request(
      'GET',
      `/doctor/patients/pat-a/records?consentId=${consentId}`,
      { token: 'tok-doc-1' },
    );
    assert.equal(allowedRead.status, 200);
    assert.deepEqual(
      allowedRead.json.records.map((r) => r.id),
      ['rec-a-lab'],
    );

    // Out-of-scope category query denied.
    const outOfScope = await api.request(
      'GET',
      `/doctor/patients/pat-a/records?consentId=${consentId}&category=Prescription`,
      { token: 'tok-doc-1' },
    );
    assert.equal(outOfScope.status, 403);

    // UID substitution (pat-b with pat-a's consent) denied.
    const uidSwap = await api.request(
      'GET',
      `/doctor/patients/pat-b/records?consentId=${consentId}`,
      { token: 'tok-doc-1' },
    );
    assert.equal(uidSwap.status, 403);

    // Another doctor cannot reuse doc-1's consent.
    await api.request('POST', '/doctors/register', {
      token: 'tok-doc-2',
      body: { ...validDoctorInput, registrationNumber: 'MC-2026-2002' },
    });
    await api.request('POST', '/admin/doctors/doc-2/decision', {
      token: 'tok-admin',
      body: {
        decision: 'verified',
        verificationMethod: 'manual_registry_lookup',
        evidenceReference: 'SMC-LOOKUP-2026-0099',
      },
    });
    const wrongDoc = await api.request(
      'GET',
      `/doctor/patients/pat-a/records?consentId=${consentId}`,
      { token: 'tok-doc-2' },
    );
    assert.equal(wrongDoc.status, 403);

    // Patient B cannot revoke Patient A's consent.
    const badRevoke = await api.request(
      'POST',
      `/consents/${consentId}/revoke`,
      { token: 'tok-patient-b' },
    );
    assert.equal(badRevoke.status, 403);

    // Audit logs must NEVER contain PHI record content.
    const logsJson = JSON.stringify(env.getAuditLogs());
    assert.equal(logsJson.includes('CONFIDENTIAL_DIAGNOSIS'), false);
    assert.equal(logsJson.includes('Secret A Lipid Panel'), false);
  });

  it('denies access immediately after consent revocation and expiry and writes audit events', async () => {
    await api.request('POST', '/doctors/register', {
      token: 'tok-doc-1',
      body: validDoctorInput,
    });
    await api.request('POST', '/admin/doctors/doc-1/decision', {
      token: 'tok-admin',
      body: {
        decision: 'verified',
        verificationMethod: 'official_council_portal',
        evidenceReference: 'SMC-LOOKUP-2026-0042',
      },
    });

    const shortExpiry = new Date(env.now() + 60 * 60 * 1000).toISOString();
    const grant1 = await api.request('POST', '/consents', {
      token: 'tok-patient-a',
      body: {
        doctorUid: 'doc-1',
        scopeType: 'records',
        allowedRecordIds: ['rec-a-rx'],
        expiresAt: shortExpiry,
      },
    });
    const cid1 = grant1.json.consent.consentId;

    // Allowed before revoke.
    const before = await api.request(
      'GET',
      `/doctor/patients/pat-a/records?consentId=${cid1}`,
      { token: 'tok-doc-1' },
    );
    assert.equal(before.status, 200);
    assert.deepEqual(
      before.json.records.map((r) => r.id),
      ['rec-a-rx'],
    );

    // Out-of-scope record ID denied.
    const oosRec = await api.request(
      'GET',
      `/doctor/patients/pat-a/records?consentId=${cid1}&recordId=rec-a-lab`,
      { token: 'tok-doc-1' },
    );
    assert.equal(oosRec.status, 403);

    // Revoke -> immediate denial.
    const revoke = await api.request('POST', `/consents/${cid1}/revoke`, {
      token: 'tok-patient-a',
    });
    assert.equal(revoke.status, 200);
    const afterRevoke = await api.request(
      'GET',
      `/doctor/patients/pat-a/records?consentId=${cid1}`,
      { token: 'tok-doc-1' },
    );
    assert.equal(afterRevoke.status, 403);
    assert.equal(afterRevoke.json.error.code, 'consent_revoked');

    // Grant second consent, advance clock past expiry -> EXPIRED_CONSENT_ATTEMPT logged & denied.
    const grant2 = await api.request('POST', '/consents', {
      token: 'tok-patient-a',
      body: {
        doctorUid: 'doc-1',
        scopeType: 'records',
        allowedRecordIds: ['rec-a-lab'],
        expiresAt: shortExpiry,
      },
    });
    const cid2 = grant2.json.consent.consentId;
    env.advanceMs(2 * 60 * 60 * 1000);

    const afterExpiry = await api.request(
      'GET',
      `/doctor/patients/pat-a/records?consentId=${cid2}`,
      { token: 'tok-doc-1' },
    );
    assert.equal(afterExpiry.status, 403);
    assert.equal(afterExpiry.json.error.code, 'consent_expired');

    const eventTypes = new Set(env.getAuditLogs().map((l) => l.eventType));
    assert.ok(eventTypes.has(AUDIT_EVENT_TYPES.CONSENT_GRANTED));
    assert.ok(eventTypes.has(AUDIT_EVENT_TYPES.CONSENT_REVOKED));
    assert.ok(eventTypes.has(AUDIT_EVENT_TYPES.RECORD_ACCESS_GRANTED));
    assert.ok(eventTypes.has(AUDIT_EVENT_TYPES.RECORD_ACCESS_DENIED));
    assert.ok(eventTypes.has(AUDIT_EVENT_TYPES.EXPIRED_CONSENT_ATTEMPT));

    // Scoped audit logs work for patient & doctor, blocked from admin endpoint.
    const docAudit = await api.request('GET', '/audit/me', {
      token: 'tok-doc-1',
    });
    assert.equal(docAudit.status, 200);
    assert.ok(docAudit.json.logs.length > 0);

    const patBlockedFromAdminAudit = await api.request('GET', '/admin/audit-logs', {
      token: 'tok-patient-a',
    });
    assert.equal(patBlockedFromAdminAudit.status, 403);
  });

  it('ADMIN GATE: denies every /admin/* route when admins/{uid} is missing, pending, revoked, failed, or unknown even with role="admin" token', async () => {
    const routes = [
      ['GET', '/admin/verification-requests'],
      ['POST', '/admin/doctors/doc-1/decision', { decision: 'suspended', reason: 'test' }],
      ['GET', '/admin/audit-logs'],
    ];

    for (const status of [
      null,
      'pending_activation',
      'pending_revocation',
      'revoked',
      'failed',
      'unexpected_status',
      '',
    ]) {
      const uid = status === null ? 'admin-gate-missing' : `admin-gate-${status || 'empty'}`;
      env.addToken('tok-admin-gate', {
        uid,
        email: 'gate@lifecare.test',
        claims: { role: ROLES.ADMIN },
      });
      if (status !== null) {
        env.seedDoc(COLLECTIONS.ADMINS, uid, { uid, status });
      }

      for (const [method, path, body] of routes) {
        const res = await api.request(method, path, {
          token: 'tok-admin-gate',
          body,
        });
        assert.equal(res.status, 403, `Expected 403 for "${status}" on ${method} ${path}`);
        assert.equal(res.json.error.code, 'admin_inactive');
      }
    }
  });

  it('ADMIN GATE: denies access when the Firestore admin status read fails', async () => {
    const gate = createRequireActiveAdmin({
      collection() {
        return {
          doc() {
            return {
              async get() {
                throw new Error('Firestore read outage');
              },
            };
          },
        };
      },
    });
    let gateError;
    await gate(
      { user: { uid: 'admin-read-failure', role: ROLES.ADMIN } },
      {},
      (error) => {
        gateError = error;
      },
    );
    assert.equal(gateError?.status, 403);
    assert.equal(gateError?.code, 'admin_inactive');
  });

  it('parseLimit: accepts valid positive integers and rejects malformed inputs', () => {
    assert.equal(parseLimit(undefined, 50, 100), 50);
    assert.equal(parseLimit('10', 50, 100), 10);
    assert.equal(parseLimit(' 15 ', 50, 100), 15);
    assert.equal(parseLimit(25, 50, 100), 25);
    assert.equal(parseLimit('500', 50, 100), 100);
    assert.equal(parseLimit(500, 50, 100), 100);

    for (const bad of [
      '10abc',
      '5xyz',
      '',
      '   ',
      '0',
      '-5',
      '1.5',
      '1e2',
      1.5,
      0,
      -1,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      null,
      {},
      ['10'],
    ]) {
      assert.throws(
        () => parseLimit(bad, 50, 100),
        (err) => err.status === 400 && err.code === 'invalid_input',
        `Expected 400 invalid_input for parseLimit(${JSON.stringify(bad)})`,
      );
    }
  });

  it('CORS: enforces explicit origins in production and local dev origins in emulator mode', async () => {
    // Production with explicit allowed origin.
    const prodEnv = {
      NODE_ENV: 'production',
      ALLOWED_ORIGINS: 'https://portal.example.org, * , invalid-url',
    };
    assert.deepEqual(resolveAllowedOrigins(prodEnv), ['https://portal.example.org']);

    let allowResult;
    const prodCors = createCorsOptions(prodEnv);
    prodCors.origin('https://portal.example.org', (err, ok) => {
      allowResult = { err, ok };
    });
    assert.equal(allowResult.err, null);
    assert.equal(allowResult.ok, true);

    let denyResult;
    prodCors.origin('https://evil.example', (err, ok) => {
      denyResult = { err, ok };
    });
    assert.equal(denyResult.err?.status, 403);
    assert.equal(denyResult.err?.code, 'cors_forbidden');
    assert.equal(denyResult.ok, undefined);

    let noOriginResult;
    prodCors.origin(undefined, (err, ok) => {
      noOriginResult = { err, ok };
    });
    assert.equal(noOriginResult.err, null);
    assert.equal(noOriginResult.ok, true);

    // Verify empty ALLOWED_ORIGINS in production rejects localhost and external origins (fail-closed).
    const emptyProdCors = createCorsOptions({ NODE_ENV: 'production', ALLOWED_ORIGINS: '' });
    let localInProd;
    emptyProdCors.origin('http://localhost:5173', (err, ok) => {
      localInProd = { err, ok };
    });
    assert.equal(localInProd.err?.status, 403);
    assert.equal(localInProd.err?.code, 'cors_forbidden');

    // Emulator mode allows local Vite origin and still rejects unknown origins.
    const devCors = createCorsOptions({ FUNCTIONS_EMULATOR: 'true' });
    let devLocal;
    devCors.origin('http://localhost:5173', (err, ok) => {
      devLocal = { err, ok };
    });
    assert.equal(devLocal.err, null);
    assert.equal(devLocal.ok, true);

    let devEvil;
    devCors.origin('https://evil.example', (err, ok) => {
      devEvil = { err, ok };
    });
    assert.equal(devEvil.err?.status, 403);
    assert.equal(devEvil.err?.code, 'cors_forbidden');

    // End-to-end HTTP test via Express app verifying rejected Origin gets 403 & no ACAO header.
    const app = createApiApp({ ...env, corsEnv: prodEnv });
    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    try {
      const okRes = await fetch(`http://127.0.0.1:${port}/health`, {
        headers: { origin: 'https://portal.example.org' },
      });
      assert.equal(okRes.status, 200);
      assert.equal(
        okRes.headers.get('access-control-allow-origin'),
        'https://portal.example.org',
      );

      const badRes = await fetch(`http://127.0.0.1:${port}/health`, {
        headers: { origin: 'https://evil.example' },
      });
      assert.equal(badRes.status, 403);
      assert.equal(badRes.headers.get('access-control-allow-origin'), null);
      const badJson = await badRes.json();
      assert.equal(badJson.error.code, 'cors_forbidden');
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('ADMIN LIFECYCLE (Grant, Revoke, Rollback, Locking & Concurrency): enforces distributed lock ownership and fail-closed recovery', async () => {
    const quietLogger = { log: () => {} };

    function createDeferred() {
      let resolve;
      let reject;
      const promise = new Promise((res, rej) => {
        resolve = res;
        reject = rej;
      });
      return { promise, resolve, reject };
    }

    function makeHarness({
      uid = 'target-adm',
      initialClaims = { team: 'ops' },
      initialStatus = null,
      initialGeneration = 0,
      initialLock = null,
    } = {}) {
      const authState = {
        claims: { ...initialClaims },
        disabled: false,
        setClaimsCalls: 0,
        revokeCalls: 0,
        failSetClaimsOnCalls: new Set(),
        failRevokeOnCalls: new Set(),
        failUpdateUser: false,
      };
      const dbDocs = new Map();
      const auditEvents = [];
      const failAuditEventTypes = new Set();
      const failAdminStatuses = new Set();
      let failAllTransactions = false;
      let failTransactionsCount = 0;
      let auditHook = null;
      let setClaimsHook = null;
      let transactionQueue = Promise.resolve();

      if (initialStatus !== null) {
        dbDocs.set(`${COLLECTIONS.ADMINS}/${uid}`, {
          uid,
          status: initialStatus,
          generation: initialGeneration,
          operationId: initialLock?.operationId || 'seed-op',
          lock: initialLock,
          reconciliationRequired: false,
        });
      }

      function applyWrite(key, data, options) {
        if (options?.merge && dbDocs.has(key)) {
          dbDocs.set(key, { ...dbDocs.get(key), ...data });
        } else {
          dbDocs.set(key, { ...data });
        }
      }

      const auth = {
        async getUser(reqUid) {
          return {
            uid: reqUid,
            disabled: authState.disabled,
            customClaims: { ...authState.claims },
          };
        },
        async setCustomUserClaims(reqUid, claims) {
          authState.setClaimsCalls += 1;
          if (setClaimsHook) {
            await setClaimsHook(reqUid, claims, authState.setClaimsCalls);
          }
          if (authState.failSetClaimsOnCalls.has(authState.setClaimsCalls)) {
            throw new Error(`setCustomUserClaims failed #${authState.setClaimsCalls}`);
          }
          authState.claims = { ...claims };
        },
        async revokeRefreshTokens() {
          authState.revokeCalls += 1;
          if (authState.failRevokeOnCalls.has(authState.revokeCalls)) {
            throw new Error(`revokeRefreshTokens failed #${authState.revokeCalls}`);
          }
        },
        async updateUser(_uid, properties) {
          if (authState.failUpdateUser) {
            throw new Error('updateUser failed');
          }
          authState.disabled = properties.disabled;
        },
      };

      const db = {
        collection(name) {
          return {
            doc(id) {
              const key = `${name}/${id}`;
              return {
                key,
                collectionName: name,
                id,
                async get() {
                  const data = dbDocs.get(key);
                  return {
                    exists: data !== undefined,
                    data: () => (data === undefined ? undefined : { ...data }),
                  };
                },
                async set(data, options) {
                  if (name === COLLECTIONS.AUDIT_LOGS) {
                    if (auditHook) {
                      await auditHook(data);
                    }
                    if (failAuditEventTypes.has(data.eventType)) {
                      throw new Error(`audit write failed for ${data.eventType}`);
                    }
                    auditEvents.push({ ...data });
                  }
                  applyWrite(key, data, options);
                },
              };
            },
          };
        },
        runTransaction(updateFunction) {
          const result = transactionQueue.then(async () => {
            if (failAllTransactions) {
              throw new Error('Firestore transaction outage');
            }
            if (failTransactionsCount > 0) {
              failTransactionsCount -= 1;
              throw new Error('Transient Firestore transaction failure');
            }
            const pendingWrites = [];
            const tx = {
              async get(ref) {
                const data = dbDocs.get(ref.key);
                return {
                  exists: data !== undefined,
                  data: () => (data === undefined ? undefined : { ...data }),
                };
              },
              set(ref, data, options) {
                pendingWrites.push({ ref, data, options });
              },
            };
            const callbackResult = await updateFunction(tx);
            // Validate all writes before applying any (atomic commit simulation).
            for (const { ref, data } of pendingWrites) {
              if (
                ref.collectionName === COLLECTIONS.AUDIT_LOGS &&
                failAuditEventTypes.has(data.eventType)
              ) {
                throw new Error(`tx audit write failed for ${data.eventType}`);
              }
              if (
                ref.collectionName === COLLECTIONS.ADMINS &&
                failAdminStatuses.has(data.status)
              ) {
                failAdminStatuses.delete(data.status);
                throw new Error(`admin status write failed for ${data.status}`);
              }
            }
            for (const { ref, data, options } of pendingWrites) {
              if (ref.collectionName === COLLECTIONS.AUDIT_LOGS) {
                auditEvents.push({ ...data });
              }
              applyWrite(ref.key, data, options);
            }
            return callbackResult;
          });
          transactionQueue = result.catch(() => {});
          return result;
        },
      };

      return {
        authState,
        dbDocs,
        auditEvents,
        failAuditEventTypes,
        failAdminStatuses,
        setFailAllTransactions(value) {
          failAllTransactions = value;
        },
        setFailTransactionsCount(count) {
          failTransactionsCount = count;
        },
        setAuditHook(hook) {
          auditHook = hook;
        },
        setClaimsHook(hook) {
          setClaimsHook = hook;
        },
        auth,
        db,
        FieldValue: { serverTimestamp: () => 'SERVER_TS' },
        getAdminDoc: () => dbDocs.get(`${COLLECTIONS.ADMINS}/${uid}`),
      };
    }

    // ---- 1. Grant: claim assignment fails (unrelated claims preserved, status=failed, lock held) ----
    const g1 = makeHarness({ uid: 'adm-g1' });
    g1.authState.failSetClaimsOnCalls.add(1);
    await assert.rejects(
      () => runAdminBootstrap({ ...g1, uid: 'adm-g1', confirmed: true, logger: quietLogger }),
      /setCustomUserClaims/,
    );
    assert.deepEqual(g1.authState.claims, { team: 'ops' });
    assert.equal(g1.getAdminDoc().status, 'failed');
    assert.ok(g1.getAdminDoc().lock);
    assert.equal(g1.auditEvents.some((e) => e.eventType === 'ADMIN_BOOTSTRAP_INITIATED'), true);
    assert.equal(g1.auditEvents.some((e) => e.eventType === 'ADMIN_BOOTSTRAP_FAILED' && e.failureStage === 'set_custom_claims'), true);

    // ---- 2. Grant: initiation-audit failure leaves fail-closed state without touching claims ----
    const gInit = makeHarness({ uid: 'adm-g-init' });
    gInit.failAuditEventTypes.add('ADMIN_BOOTSTRAP_INITIATED');
    await assert.rejects(
      () => runAdminBootstrap({ ...gInit, uid: 'adm-g-init', confirmed: true, logger: quietLogger }),
      /failed to write ADMIN_BOOTSTRAP_INITIATED/,
    );
    assert.deepEqual(gInit.authState.claims, { team: 'ops' });
    assert.equal(gInit.getAdminDoc().status, 'failed');
    assert.ok(gInit.getAdminDoc().lock);
    assert.equal(gInit.auditEvents.some((e) => e.eventType === 'ADMIN_BOOTSTRAP_FAILED' && e.failureStage === 'initiated_audit'), true);

    // ---- 3. Grant: token-revoke failure -> confirmed rollback restores claims, releases lock ----
    const g2 = makeHarness({ uid: 'adm-g2' });
    g2.authState.failRevokeOnCalls.add(1);
    await assert.rejects(
      () => runAdminBootstrap({ ...g2, uid: 'adm-g2', confirmed: true, logger: quietLogger }),
      /revokeRefreshTokens.*Rollback confirmed=true/,
    );
    assert.deepEqual(g2.authState.claims, { team: 'ops' });
    assert.equal(g2.getAdminDoc().status, 'revoked');
    assert.equal(g2.getAdminDoc().lock, null);
    assert.equal(g2.auditEvents.some((e) => e.eventType === 'ADMIN_ROLLBACK_COMPLETED'), true);

    // ---- 4. Grant: completion-audit failure -> confirmed rollback ----
    const g3 = makeHarness({ uid: 'adm-g3' });
    g3.failAuditEventTypes.add('ADMIN_BOOTSTRAP_COMPLETED');
    await assert.rejects(
      () => runAdminBootstrap({ ...g3, uid: 'adm-g3', confirmed: true, logger: quietLogger }),
      /ADMIN_BOOTSTRAP_COMPLETED.*Rollback confirmed=true/,
    );
    assert.deepEqual(g3.authState.claims, { team: 'ops' });
    assert.equal(g3.getAdminDoc().status, 'revoked');
    assert.equal(g3.getAdminDoc().lock, null);

    // ---- 5. Grant: activation-status failure -> rolls back claims, never active ----
    const gAct = makeHarness({ uid: 'adm-g-act' });
    gAct.failAdminStatuses.add('active');
    await assert.rejects(
      () => runAdminBootstrap({ ...gAct, uid: 'adm-g-act', confirmed: true, logger: quietLogger }),
      /failed activating admins/,
    );
    assert.deepEqual(gAct.authState.claims, { team: 'ops' });
    assert.equal(gAct.getAdminDoc().status, 'revoked');
    assert.equal(gAct.getAdminDoc().lock, null);
    assert.equal(gAct.auditEvents.some((e) => e.eventType === 'ADMIN_BOOTSTRAP_FAILED' && e.failureStage === 'activate_admin_status'), true);

    // ---- 6. Grant: success preserves unrelated claims, releases lock, repeat is idempotent ----
    const gOk = makeHarness({ uid: 'adm-g-ok' });
    const okGrant = await runAdminBootstrap({ ...gOk, uid: 'adm-g-ok', confirmed: true, logger: quietLogger });
    assert.equal(okGrant.status, 'granted');
    assert.deepEqual(gOk.authState.claims, { team: 'ops', role: 'admin', adminGen: 1 });
    assert.equal(gOk.getAdminDoc().status, 'active');
    assert.equal(gOk.getAdminDoc().activeGeneration, 1);
    assert.equal(gOk.getAdminDoc().lock, null);
    assert.deepEqual(
      gOk.auditEvents.map((e) => e.eventType),
      ['ADMIN_BOOTSTRAP_INITIATED', 'ADMIN_BOOTSTRAP_COMPLETED'],
    );
    const dupGrant = await runAdminBootstrap({ ...gOk, uid: 'adm-g-ok', confirmed: true, logger: quietLogger });
    assert.equal(dupGrant.status, 'already_admin');
    assert.equal(gOk.auditEvents.length, 2);

    // ---- 7. Lock conflict: overlapping grant & revoke (deterministic barrier) ----
    const hLock = makeHarness({ uid: 'adm-lock' });
    const grantPausedAtClaims = createDeferred();
    const resumeGrantClaims = createDeferred();
    hLock.setClaimsHook(async (_uid, _claims, callNum) => {
      if (callNum === 1) {
        grantPausedAtClaims.resolve();
        await resumeGrantClaims.promise;
      }
    });
    const inFlightGrant = runAdminBootstrap({ ...hLock, uid: 'adm-lock', confirmed: true, logger: quietLogger });
    await grantPausedAtClaims.promise;

    // Overlapping revoke AND overlapping second grant must both fail with LOCK_CONFLICT.
    await assert.rejects(
      () => runAdminBootstrap({ ...hLock, uid: 'adm-lock', confirmed: true, revoke: true, logger: quietLogger }),
      (err) => err instanceof AdminOperationError && err.code === 'LOCK_CONFLICT',
    );
    await assert.rejects(
      () => runAdminBootstrap({ ...hLock, uid: 'adm-lock', confirmed: true, logger: quietLogger }),
      (err) => err instanceof AdminOperationError && err.code === 'LOCK_CONFLICT',
    );
    assert.equal(hLock.getAdminDoc().status, 'pending_activation');
    resumeGrantClaims.resolve();
    const completedGrant = await inFlightGrant;
    assert.equal(completedGrant.status, 'granted');
    assert.equal(hLock.getAdminDoc().lock, null);

    // ---- 8. Stale older grant attempting activation AFTER a newer revoke (with live API gate check!) ----
    env.addToken('tok-race-admin', {
      uid: 'adm-race',
      email: 'race@lifecare.test',
      claims: { role: ROLES.ADMIN, team: 'ops' },
    });
    const raceState = { claims: { team: 'ops' }, revoked: false };
    const raceAuth = {
      async getUser(uid) {
        return { uid, customClaims: { ...raceState.claims } };
      },
      async setCustomUserClaims(_uid, claims) {
        raceState.claims = { ...claims };
      },
      async revokeRefreshTokens() {
        raceState.revoked = true;
      },
    };
    const raceGrantPaused = createDeferred();
    const raceGrantResume = createDeferred();
    const raceDb = {
      collection(name) {
        return {
          doc(id) {
            return {
              async get() {
                const data = env.getDoc(name, id);
                return { exists: data !== undefined, data: () => (data === undefined ? undefined : { ...data }) };
              },
              async set(data, options) {
                if (name === COLLECTIONS.AUDIT_LOGS && data.eventType === 'ADMIN_BOOTSTRAP_COMPLETED') {
                  raceGrantPaused.resolve();
                  await raceGrantResume.promise;
                }
                const col = env.db.collection(name).doc(id);
                await col.set(data, options);
              },
            };
          },
        };
      },
      runTransaction: (fn) => env.db.runTransaction(fn),
    };

    const olderGrant = runAdminBootstrap({
      auth: raceAuth,
      db: raceDb,
      FieldValue: env.FieldValue,
      uid: 'adm-race',
      confirmed: true,
      logger: quietLogger,
    });
    await raceGrantPaused.promise;
    const staleOpId = env.getDoc(COLLECTIONS.ADMINS, 'adm-race').lock.operationId;

    // Operator recovers abandoned lock and executes a newer revoke to completion.
    await recoverAdminLock({
      db: env.db,
      fv: env.FieldValue,
      uid: 'adm-race',
      expectedOperationId: staleOpId,
      confirmed: true,
      logger: quietLogger,
    });
    const newerRevoke = await runAdminBootstrap({
      auth: raceAuth,
      db: env.db,
      FieldValue: env.FieldValue,
      uid: 'adm-race',
      confirmed: true,
      revoke: true,
      logger: quietLogger,
    });
    assert.equal(newerRevoke.status, 'revoked');

    // Resume older grant -> MUST fail with STALE_OPERATION and NOT reactivate!
    raceGrantResume.resolve();
    await assert.rejects(
      () => olderGrant,
      (err) => err instanceof AdminOperationError && err.code === 'STALE_OPERATION',
    );
    assert.equal(env.getDoc(COLLECTIONS.ADMINS, 'adm-race').status, 'revoked');
    assert.deepEqual(raceState.claims, { team: 'ops' });

    // Confirm live backend API denies the old admin token.
    const raceApiRes = await api.request('GET', '/admin/verification-requests', {
      token: 'tok-race-admin',
    });
    assert.equal(raceApiRes.status, 403);
    assert.equal(raceApiRes.json.error.code, 'admin_inactive');

    // Direct ownership-helper stale checks (wrong opId, wrong generation, wrong status).
    await assert.rejects(
      () =>
        assertOperationOwnership({
          db: env.db,
          uid: 'adm-race',
          operationId: staleOpId,
          generation: 1,
          expectedStatus: 'pending_activation',
        }),
      (err) => err instanceof AdminOperationError && err.code === 'STALE_OPERATION',
    );
    await assert.rejects(
      () =>
        transitionAdminStatusWithLock({
          db: env.db,
          fv: env.FieldValue,
          uid: 'adm-race',
          operationId: newerRevoke.operationId,
          generation: newerRevoke.generation,
          expectedStatus: 'pending_activation',
          nextStatus: 'active',
        }),
      (err) => err instanceof AdminOperationError && err.code === 'STALE_OPERATION',
    );

    // ---- 9. Failed lock recovery (wrong expected opId & audit failure keep lock held) ----
    const hRec = makeHarness({
      uid: 'adm-rec',
      initialClaims: { role: 'admin', team: 'ops' },
      initialStatus: 'pending_revocation',
      initialGeneration: 2,
      initialLock: { operationId: 'real-op-1', operation: 'ADMIN_REVOKE' },
    });
    await assert.rejects(
      () =>
        recoverAdminLock({
          db: hRec.db,
          fv: hRec.FieldValue,
          uid: 'adm-rec',
          expectedOperationId: 'wrong-op-id',
          confirmed: true,
          logger: quietLogger,
        }),
      (err) => err instanceof AdminOperationError && err.code === 'LOCK_RECOVERY_FAILED',
    );
    assert.equal(hRec.getAdminDoc().lock.operationId, 'real-op-1');

    hRec.failAuditEventTypes.add('ADMIN_ACTION');
    await assert.rejects(
      () =>
        recoverAdminLock({
          db: hRec.db,
          fv: hRec.FieldValue,
          uid: 'adm-rec',
          expectedOperationId: 'real-op-1',
          confirmed: true,
          logger: quietLogger,
        }),
      /tx audit write failed/,
    );
    // Lock MUST remain held when recovery audit fails.
    assert.equal(hRec.getAdminDoc().lock.operationId, 'real-op-1');

    // Recovery succeeds once audit works, then revoke retry completes.
    hRec.failAuditEventTypes.clear();
    const recRes = await recoverAdminLock({
      db: hRec.db,
      fv: hRec.FieldValue,
      uid: 'adm-rec',
      expectedOperationId: 'real-op-1',
      confirmed: true,
      logger: quietLogger,
    });
    assert.equal(recRes.status, 'lock_released');
    assert.equal(hRec.getAdminDoc().lock, null);
    assert.notEqual(hRec.getAdminDoc().status, 'active');

    // ---- 10. Initial revoke status-write failure (individual & combined Auth/Firestore failures) ----
    // 10a. Firestore initial write fails, both Auth safeguards succeed -> NEVER reports success.
    const rInit1 = makeHarness({ uid: 'adm-init-1', initialClaims: { role: 'admin', team: 'sec' }, initialStatus: 'active' });
    rInit1.setFailTransactionsCount(1);
    await assert.rejects(
      () => runAdminBootstrap({ ...rInit1, uid: 'adm-init-1', confirmed: true, revoke: true, logger: quietLogger }),
      (err) =>
        err instanceof AdminOperationError &&
        err.code === 'INITIAL_STATUS_WRITE_FAILED' &&
        err.details.safeguards.statusWritten === false &&
        err.details.safeguards.claimRemoved === true &&
        err.details.safeguards.tokensRevoked === true &&
        err.details.safeguards.accountDisabled === false &&
        err.details.safeguards.auditWritten === true,
    );
    assert.deepEqual(rInit1.authState.claims, { team: 'sec' });
    assert.equal(rInit1.authState.revokeCalls, 1);
    assert.equal(rInit1.auditEvents.some((e) => e.eventType === 'ADMIN_REVOKE_FAILED' && e.failureStage === 'initial_status_write'), true);

    // 10b. Firestore initial write fails + claim removal fails (token revoke succeeds).
    const rInit2 = makeHarness({ uid: 'adm-init-2', initialClaims: { role: 'admin', team: 'sec' }, initialStatus: 'active' });
    rInit2.setFailTransactionsCount(1);
    rInit2.authState.failSetClaimsOnCalls.add(1);
    await assert.rejects(
      () => runAdminBootstrap({ ...rInit2, uid: 'adm-init-2', confirmed: true, revoke: true, logger: quietLogger }),
      (err) =>
        err.code === 'INITIAL_STATUS_WRITE_FAILED' &&
        err.details.safeguards.claimRemoved === false &&
        err.details.safeguards.tokensRevoked === true &&
        err.details.safeguards.accountDisabled === true &&
        err.details.failedStages.includes('remove_custom_claims'),
    );
    assert.deepEqual(rInit2.authState.claims, { role: 'admin', team: 'sec' });
    assert.equal(rInit2.authState.revokeCalls, 1);
    assert.equal(rInit2.authState.disabled, true);

    // 10c. Firestore initial write fails + token revoke fails (claim removal succeeds).
    const rInit3 = makeHarness({ uid: 'adm-init-3', initialClaims: { role: 'admin', team: 'sec' }, initialStatus: 'active' });
    rInit3.setFailTransactionsCount(1);
    rInit3.authState.failRevokeOnCalls.add(1);
    await assert.rejects(
      () => runAdminBootstrap({ ...rInit3, uid: 'adm-init-3', confirmed: true, revoke: true, logger: quietLogger }),
      (err) =>
        err.code === 'INITIAL_STATUS_WRITE_FAILED' &&
        err.details.safeguards.claimRemoved === true &&
        err.details.safeguards.tokensRevoked === false &&
        err.details.safeguards.accountDisabled === true &&
        err.details.failedStages.includes('revoke_refresh_tokens'),
    );
    assert.deepEqual(rInit3.authState.claims, { team: 'sec' });
    assert.equal(rInit3.authState.disabled, true);

    // 10d. Combined failure: Firestore + claim removal + token revoke + failure audit all fail.
    const rInit4 = makeHarness({ uid: 'adm-init-4', initialClaims: { role: 'admin', team: 'sec' }, initialStatus: 'active' });
    rInit4.setFailAllTransactions(true);
    rInit4.authState.failSetClaimsOnCalls.add(1);
    rInit4.authState.failRevokeOnCalls.add(1);
    rInit4.failAuditEventTypes.add('ADMIN_REVOKE_FAILED');
    await assert.rejects(
      () => runAdminBootstrap({ ...rInit4, uid: 'adm-init-4', confirmed: true, revoke: true, logger: quietLogger }),
      (err) =>
        err.code === 'INITIAL_STATUS_WRITE_FAILED' &&
        err.details.safeguards.statusWritten === false &&
        err.details.safeguards.claimRemoved === false &&
        err.details.safeguards.tokensRevoked === false &&
        err.details.safeguards.accountDisabled === true &&
        err.details.safeguards.auditWritten === false &&
        /Firebase account adm-init-4 is disabled/.test(err.message),
    );
    assert.equal(rInit4.getAdminDoc().status, 'active');
    assert.equal(rInit4.authState.disabled, true);

    // 10e. If Firestore, both Auth safeguards, and account disabling fail,
    // report the residual access window instead of claiming revocation succeeded.
    const rInit5 = makeHarness({ uid: 'adm-init-5', initialClaims: { role: 'admin' }, initialStatus: 'active' });
    rInit5.setFailTransactionsCount(1);
    rInit5.authState.failSetClaimsOnCalls.add(1);
    rInit5.authState.failRevokeOnCalls.add(1);
    rInit5.authState.failUpdateUser = true;
    await assert.rejects(
      () => runAdminBootstrap({ ...rInit5, uid: 'adm-init-5', confirmed: true, revoke: true, logger: quietLogger }),
      (err) =>
        err.code === 'INITIAL_STATUS_WRITE_FAILED' &&
        err.details.safeguards.statusWritten === false &&
        err.details.safeguards.claimRemoved === false &&
        err.details.safeguards.tokensRevoked === false &&
        err.details.safeguards.accountDisabled === false &&
        err.details.failedStages.includes('disable_account') &&
        /may still be "active"/.test(err.message),
    );
    assert.equal(rInit5.getAdminDoc().status, 'active');
    assert.equal(rInit5.authState.disabled, false);

    // ---- 11. Revoke: claim removal, initiated audit, token revoke, completion audit, final status ----
    const rClaimFail = makeHarness({ uid: 'adm-r1', initialClaims: { role: 'admin', team: 'security' }, initialStatus: 'active' });
    rClaimFail.authState.failSetClaimsOnCalls.add(1);
    await assert.rejects(
      () => runAdminBootstrap({ ...rClaimFail, uid: 'adm-r1', confirmed: true, revoke: true, logger: quietLogger }),
      /Failed to remove admin custom claim/,
    );
    assert.deepEqual(rClaimFail.authState.claims, { role: 'admin', team: 'security' });
    assert.equal(rClaimFail.getAdminDoc().status, 'pending_revocation');
    assert.ok(rClaimFail.getAdminDoc().lock);

    const rInitAudit = makeHarness({ uid: 'adm-r-init', initialClaims: { role: 'admin', team: 'security' }, initialStatus: 'active' });
    rInitAudit.failAuditEventTypes.add('ADMIN_REVOKE_INITIATED');
    await assert.rejects(
      () => runAdminBootstrap({ ...rInitAudit, uid: 'adm-r-init', confirmed: true, revoke: true, logger: quietLogger }),
      /Revoke initiated audit write failed/,
    );
    assert.equal(rInitAudit.getAdminDoc().status, 'pending_revocation');
    assert.ok(rInitAudit.getAdminDoc().lock);
    assert.deepEqual(rInitAudit.authState.claims, { role: 'admin', team: 'security' });

    // Live backend check when refresh-token revocation fails -> old admin token denied on all 3 /admin/* routes.
    env.addToken('tok-old-admin', {
      uid: 'admin-revoked-no-token-revoke',
      email: 'oldadmin@lifecare.test',
      claims: { role: ROLES.ADMIN, adminGen: 1, team: 'security' },
    });
    env.seedDoc(COLLECTIONS.ADMINS, 'admin-revoked-no-token-revoke', {
      uid: 'admin-revoked-no-token-revoke',
      status: 'active',
      generation: 1,
      activeGeneration: 1,
      lock: null,
    });
    assert.equal((await api.request('GET', '/admin/verification-requests', { token: 'tok-old-admin' })).status, 200);
    await assert.rejects(
      () =>
        runAdminBootstrap({
          auth: {
            async getUser(uid) {
              return { uid, customClaims: { role: ROLES.ADMIN, team: 'security' } };
            },
            async setCustomUserClaims() {},
            async revokeRefreshTokens() {
              throw new Error('Firebase Auth revocation outage');
            },
          },
          db: env.db,
          FieldValue: env.FieldValue,
          uid: 'admin-revoked-no-token-revoke',
          confirmed: true,
          revoke: true,
          logger: quietLogger,
        }),
      /refresh-token revocation failed/,
    );
    assert.equal(env.getDoc(COLLECTIONS.ADMINS, 'admin-revoked-no-token-revoke').status, 'pending_revocation');
    assert.ok(env.getDoc(COLLECTIONS.ADMINS, 'admin-revoked-no-token-revoke').lock);
    for (const [method, path, body] of [
      ['GET', '/admin/verification-requests'],
      ['GET', '/admin/audit-logs'],
      ['POST', '/admin/doctors/doc-1/decision', { decision: 'suspended', reason: 'test' }],
    ]) {
      const denied = await api.request(method, path, { token: 'tok-old-admin', body });
      assert.equal(denied.status, 403);
      assert.equal(denied.json.error.code, 'admin_inactive');
    }

    // Revoke completion audit fails -> lock stays held, blind retry fails with LOCK_CONFLICT,
    // manual recovery + retry completes cleanly, repeat revoke is idempotent.
    const rComp = makeHarness({ uid: 'adm-r-comp', initialClaims: { role: 'admin', team: 'security' }, initialStatus: 'active' });
    rComp.failAuditEventTypes.add('ADMIN_REVOKED');
    await assert.rejects(
      () => runAdminBootstrap({ ...rComp, uid: 'adm-r-comp', confirmed: true, revoke: true, logger: quietLogger }),
      /ADMIN_REVOKED completion audit write failed/,
    );
    const compLockId = rComp.getAdminDoc().lock.operationId;
    assert.equal(rComp.getAdminDoc().status, 'pending_revocation');
    await assert.rejects(
      () => runAdminBootstrap({ ...rComp, uid: 'adm-r-comp', confirmed: true, revoke: true, logger: quietLogger }),
      (err) => err.code === 'LOCK_CONFLICT',
    );
    rComp.failAuditEventTypes.clear();
    await recoverAdminLock({
      db: rComp.db,
      fv: rComp.FieldValue,
      uid: 'adm-r-comp',
      expectedOperationId: compLockId,
      confirmed: true,
      logger: quietLogger,
    });
    const retryComp = await runAdminBootstrap({ ...rComp, uid: 'adm-r-comp', confirmed: true, revoke: true, logger: quietLogger });
    assert.equal(retryComp.status, 'revoked');
    assert.equal(rComp.getAdminDoc().lock, null);
    assert.deepEqual(rComp.authState.claims, { team: 'security' });
    const countAfterRevoke = rComp.auditEvents.length;
    const dupRevoke = await runAdminBootstrap({ ...rComp, uid: 'adm-r-comp', confirmed: true, revoke: true, logger: quietLogger });
    assert.equal(dupRevoke.status, 'not_admin');
    assert.equal(rComp.auditEvents.length, countAfterRevoke);

    // Revoke final status write fails -> pending_revocation, lock held, failure audit logged.
    const rFin = makeHarness({ uid: 'adm-r-fin', initialClaims: { role: 'admin', team: 'security' }, initialStatus: 'active' });
    rFin.failAdminStatuses.add('revoked');
    await assert.rejects(
      () => runAdminBootstrap({ ...rFin, uid: 'adm-r-fin', confirmed: true, revoke: true, logger: quietLogger }),
      /failed to finalize admins/,
    );
    assert.equal(rFin.getAdminDoc().status, 'pending_revocation');
    assert.ok(rFin.getAdminDoc().lock);
    assert.equal(rFin.auditEvents.some((e) => e.eventType === 'ADMIN_REVOKE_FAILED' && e.failureStage === 'finalize_admin_status'), true);

    // ---- 12. Rollback failure paths (including ADMIN_ROLLBACK_INITIATED!) ----
    const rb1 = makeHarness({ uid: 'adm-rb1' });
    rb1.authState.failRevokeOnCalls.add(1);
    rb1.authState.failSetClaimsOnCalls.add(2);
    await assert.rejects(
      () => runAdminBootstrap({ ...rb1, uid: 'adm-rb1', confirmed: true, logger: quietLogger }),
      /Rollback confirmed=false.*restore_custom_claims/,
    );
    assert.equal(rb1.getAdminDoc().status, 'failed');
    assert.equal(rb1.getAdminDoc().reconciliationRequired, true);
    assert.ok(rb1.getAdminDoc().lock);
    assert.equal(rb1.auditEvents.some((e) => e.eventType === 'ADMIN_ROLLBACK_FAILED'), true);

    const rb2 = makeHarness({ uid: 'adm-rb2' });
    rb2.authState.failRevokeOnCalls.add(1);
    rb2.authState.failRevokeOnCalls.add(2);
    await assert.rejects(
      () => runAdminBootstrap({ ...rb2, uid: 'adm-rb2', confirmed: true, logger: quietLogger }),
      /Rollback confirmed=false.*rollback_revoke_refresh_tokens/,
    );
    assert.equal(rb2.getAdminDoc().status, 'failed');
    assert.ok(rb2.getAdminDoc().lock);

    const rb3 = makeHarness({ uid: 'adm-rb3' });
    rb3.authState.failRevokeOnCalls.add(1);
    rb3.failAuditEventTypes.add('ADMIN_ROLLBACK_COMPLETED');
    await assert.rejects(
      () => runAdminBootstrap({ ...rb3, uid: 'adm-rb3', confirmed: true, logger: quietLogger }),
      /Rollback confirmed=false.*rollback_completed_audit/,
    );
    assert.equal(rb3.getAdminDoc().status, 'failed');
    assert.ok(rb3.getAdminDoc().lock);

    const rbInitAudit = makeHarness({ uid: 'adm-rb-init' });
    rbInitAudit.authState.failRevokeOnCalls.add(1);
    rbInitAudit.failAuditEventTypes.add('ADMIN_ROLLBACK_INITIATED');
    await assert.rejects(
      () => runAdminBootstrap({ ...rbInitAudit, uid: 'adm-rb-init', confirmed: true, logger: quietLogger }),
      (err) =>
        /Rollback confirmed=false/.test(err.message) &&
        /rollback_initiated_audit/.test(err.message) &&
        err.details.rollback.reconciliationRequired === true,
    );
    assert.deepEqual(rbInitAudit.authState.claims, { team: 'ops' });
    assert.equal(rbInitAudit.getAdminDoc().status, 'failed');
    assert.equal(rbInitAudit.getAdminDoc().reconciliationRequired, true);
    assert.ok(rbInitAudit.getAdminDoc().lock);
    assert.equal(rbInitAudit.auditEvents.some((e) => e.eventType === 'ADMIN_ROLLBACK_COMPLETED'), false);
    assert.equal(rbInitAudit.auditEvents.some((e) => e.eventType === 'ADMIN_ROLLBACK_FAILED'), true);
  });
});
