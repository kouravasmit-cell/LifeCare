'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

const { createApiApp } = require('../src/app');
const { resolveAllowedOrigins, normalizeOrigin } = require('../src/lib/cors');
const {
  isAppCheckRequired,
  isEmailVerificationRequired,
  isHostedCloudEnvironment,
  logCloudSecurityOverrideWarnings,
} = require('../src/lib/env');
const {
  createFirestoreRateLimitStore,
  createInMemoryRateLimitStore,
  createRateLimiter,
  hashRateLimitKey,
} = require('../src/middleware/rateLimit');
const {
  AdminOperationError,
  parseArgs,
  resolveCliProjectId,
  recoverAdminLock,
  runAdminBootstrap,
} = require('../scripts/bootstrapAdmin');
const {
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
  static fromMillis(ms) {
    return new FakeTimestamp(ms);
  }
  toDate() {
    return new Date(this._ms);
  }
  toMillis() {
    return this._ms;
  }
}

function createFakeEnv(initialTimeMs = Date.parse('2026-12-27T12:00:00.000Z')) {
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
      if (!user) {
        throw new Error('Invalid token');
      }
      if (user.expired || user.revoked || user.disabled) {
        throw new Error('Expired, revoked, or disabled');
      }
      return { uid: user.uid, email: user.email, ...user.claims };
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

  const FieldValue = { serverTimestamp: () => serverTimestampSentinel };

  return {
    auth,
    db,
    FieldValue,
    Timestamp: FakeTimestamp,
    now: () => currentTimeMs,
    advanceMs(ms) {
      currentTimeMs += ms;
    },
    addToken(token, { uid, email, claims = {}, expired = false, revoked = false, disabled = false }) {
      users.set(token, { uid, email, claims, expired, revoked, disabled });
    },
    getClaims(uid) {
      return [...users.values()].find((u) => u.uid === uid)?.claims;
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

  async function request(method, path, { token, body, rawBody, headers: extra = {} } = {}) {
    const headers = { ...extra };
    if (token) headers.authorization = `Bearer ${token}`;
    if (rawBody !== undefined) {
      headers['content-type'] = headers['content-type'] || 'application/json';
    } else if (body !== undefined) {
      headers['content-type'] = 'application/json';
    }
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers,
      body: rawBody !== undefined ? rawBody : body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
    return { status: res.status, headers: res.headers, json, text };
  }

  return {
    request,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

describe('Phase 5B — Backend Authentication & Role Separation', () => {
  let env;
  let api;

  const validDoctorInput = {
    fullName: 'Dr. Phase Five',
    phoneNumber: '+1-555-0142',
    registrationNumber: 'MC-2026-5001',
    issuingCouncil: 'Test Medical Council',
    specialization: 'Internal Medicine',
    clinicName: 'Test Clinic',
  };

  beforeEach(async () => {
    env = createFakeEnv();
    api = await startServer(env);

    env.addToken('tok-pat-expired', {
      uid: 'pat-exp',
      email: 'exp@lifecare.test',
      expired: true,
    });
    env.addToken('tok-pat-disabled', {
      uid: 'pat-dis',
      email: 'dis@lifecare.test',
      disabled: true,
    });
    env.addToken('tok-adm-revoked', {
      uid: 'adm-rev',
      email: 'admrev@lifecare.test',
      claims: { role: ROLES.ADMIN },
      revoked: true,
    });
    env.addToken('tok-adm-stale-no-claim', {
      uid: 'adm-doc-exists',
      email: 'admdoc@lifecare.test',
      claims: {},
    });
    env.seedDoc(COLLECTIONS.ADMINS, 'adm-doc-exists', {
      uid: 'adm-doc-exists',
      status: 'pending_activation',
    });

    env.addToken('tok-doc-stale-verified', {
      uid: 'doc-stale',
      email: 'docstale@lifecare.test',
      claims: { role: ROLES.DOCTOR, doctorStatus: DOCTOR_STATUSES.VERIFIED, region: 'west' },
    });
    env.seedDoc(COLLECTIONS.DOCTORS, 'doc-stale', {
      uid: 'doc-stale',
      role: ROLES.DOCTOR,
      status: DOCTOR_STATUSES.SUSPENDED,
    });

    env.addToken('tok-doc-custom-claims', {
      uid: 'doc-claims',
      email: 'docclaims@lifecare.test',
      claims: { tenant: 'clinic-x' },
    });
    env.addToken('tok-admin-active', {
      uid: 'adm-ok',
      email: 'admok@lifecare.test',
      claims: { role: ROLES.ADMIN, adminGen: 1 },
    });
    env.seedDoc(COLLECTIONS.ADMINS, 'adm-ok', {
      uid: 'adm-ok',
      status: 'active',
      generation: 1,
      activeGeneration: 1,
    });
    env.seedDoc(COLLECTIONS.USERS, 'pat-a', {
      patientId: 'LC-pat-a',
      fullName: 'Patient A',
    });
  });

  afterEach(async () => {
    await api.close();
  });

  it('rejects expired patient tokens, disabled accounts, and revoked admin tokens with 401', async () => {
    for (const [token, path] of [
      ['tok-pat-expired', '/consents/patient'],
      ['tok-pat-disabled', '/consents/patient'],
      ['tok-adm-revoked', '/admin/verification-requests'],
    ]) {
      const res = await api.request('GET', path, { token });
      assert.equal(res.status, 401);
      assert.equal(res.json.error.code, 'unauthenticated');
    }
  });

  it('rejects doctor registration for UIDs with an existing admins/{uid} doc even without role=admin claim', async () => {
    const res = await api.request('POST', '/doctors/register', {
      token: 'tok-adm-stale-no-claim',
      body: validDoctorInput,
    });
    assert.equal(res.status, 409);
    assert.equal(res.json.error.code, 'role_conflict');
  });

  it('denies record access when doctor token claim says verified but Firestore status is suspended', async () => {
    env.seedDoc(COLLECTIONS.PATIENT_CONSENTS, 'con-1', {
      consentId: 'con-1',
      patientUid: 'pat-a',
      doctorUid: 'doc-stale',
      scopeType: 'categories',
      allowedCategories: ['Laboratory Report'],
      status: 'active',
      expiresAt: new FakeTimestamp(env.now() + 60_000),
      revokedAt: null,
    });
    const listRes = await api.request('GET', '/doctor/patients', {
      token: 'tok-doc-stale-verified',
    });
    assert.equal(listRes.status, 403);
    assert.equal(listRes.json.error.code, 'doctor_not_verified');

    const recRes = await api.request(
      'GET',
      '/doctor/patients/pat-a/records?consentId=con-1',
      { token: 'tok-doc-stale-verified' },
    );
    assert.equal(recRes.status, 403);
    assert.equal(recRes.json.error.code, 'doctor_not_verified');
  });

  it('preserves unrelated custom claims across doctor registration, approval, rejection, and resubmission', async () => {
    const reg = await api.request('POST', '/doctors/register', {
      token: 'tok-doc-custom-claims',
      body: validDoctorInput,
    });
    assert.equal(reg.status, 201);
    assert.deepEqual(env.getClaims('doc-claims'), {
      tenant: 'clinic-x',
      role: ROLES.DOCTOR,
      doctorStatus: DOCTOR_STATUSES.PENDING,
    });

    const reject = await api.request(
      'POST',
      '/admin/doctors/doc-claims/decision',
      {
        token: 'tok-admin-active',
        body: { decision: 'rejected', reason: 'Incomplete license ID' },
      },
    );
    assert.equal(reject.status, 200);
    assert.deepEqual(env.getClaims('doc-claims'), {
      tenant: 'clinic-x',
      role: ROLES.DOCTOR,
      doctorStatus: DOCTOR_STATUSES.REJECTED,
    });

    // Re-issue token after rejection revoke simulation.
    env.addToken('tok-doc-custom-claims-2', {
      uid: 'doc-claims',
      email: 'docclaims@lifecare.test',
      claims: env.getClaims('doc-claims'),
    });
    const resubmit = await api.request('POST', '/doctors/me/resubmit', {
      token: 'tok-doc-custom-claims-2',
      body: { ...validDoctorInput, registrationNumber: 'MC-2026-5002' },
    });
    assert.equal(resubmit.status, 200);
    assert.deepEqual(env.getClaims('doc-claims'), {
      tenant: 'clinic-x',
      role: ROLES.DOCTOR,
      doctorStatus: DOCTOR_STATUSES.PENDING,
    });

    const approve = await api.request(
      'POST',
      '/admin/doctors/doc-claims/decision',
      {
        token: 'tok-admin-active',
        body: {
          decision: 'verified',
          verificationMethod: 'official_council_portal',
          evidenceReference: 'COUNCIL-REF-5002',
        },
      },
    );
    assert.equal(approve.status, 200);
    assert.deepEqual(env.getClaims('doc-claims'), {
      tenant: 'clinic-x',
      role: ROLES.DOCTOR,
      doctorStatus: DOCTOR_STATUSES.VERIFIED,
    });
  });

  it('refuses admin decision on a corrupted doctors/{uid} document whose role is not doctor', async () => {
    env.seedDoc(COLLECTIONS.DOCTORS, 'bad-role-doc', {
      uid: 'bad-role-doc',
      role: ROLES.ADMIN,
      status: DOCTOR_STATUSES.PENDING,
    });
    const res = await api.request(
      'POST',
      '/admin/doctors/bad-role-doc/decision',
      {
        token: 'tok-admin-active',
        body: {
          decision: 'verified',
          verificationMethod: 'manual_registry_lookup',
          evidenceReference: 'REF-12345',
        },
      },
    );
    assert.equal(res.status, 409);
    assert.equal(res.json.error.code, 'role_conflict');
  });

  it('blocks non-admin roles from every /admin/* endpoint and doctors from patient endpoints', async () => {
    env.addToken('tok-pat-a', { uid: 'pat-a', email: 'pat.a@lifecare.test' });

    for (const [method, path, body] of [
      ['GET', '/admin/verification-requests'],
      ['GET', '/admin/audit-logs'],
      ['POST', '/admin/doctors/doc-stale/decision', { decision: 'suspended', reason: 'attack' }],
      ['GET', '/doctor/patients'],
    ]) {
      const res = await api.request(method, path, { token: 'tok-pat-a', body });
      assert.equal(res.status, 403);
    }

    for (const [method, path, body] of [
      ['GET', '/consents/patient'],
      ['POST', '/consents', { doctorUid: 'doc-stale', scopeType: 'categories', allowedCategories: ['Other'], expiresAt: new Date(env.now() + 86400000).toISOString() }],
      ['GET', '/doctors/verified'],
    ]) {
      const res = await api.request(method, path, { token: 'tok-doc-stale-verified', body });
      assert.equal(res.status, 403);
    }
  });
});

describe('Phase 5C — Consent Lifecycle, Scope & Query Tampering', () => {
  let env;
  let api;

  beforeEach(async () => {
    env = createFakeEnv();
    api = await startServer(env);

    env.addToken('tok-pat-a', { uid: 'pat-a', email: 'pat.a@lifecare.test' });
    env.addToken('tok-pat-b', { uid: 'pat-b', email: 'pat.b@lifecare.test' });
    env.addToken('tok-doc-1', {
      uid: 'doc-1',
      email: 'doc1@lifecare.test',
      claims: { role: ROLES.DOCTOR, doctorStatus: DOCTOR_STATUSES.VERIFIED },
    });
    env.addToken('tok-doc-2', {
      uid: 'doc-2',
      email: 'doc2@lifecare.test',
      claims: { role: ROLES.DOCTOR, doctorStatus: DOCTOR_STATUSES.VERIFIED },
    });

    env.seedDoc(COLLECTIONS.USERS, 'pat-a', {
      patientId: 'LC-pat-a',
      fullName: 'Patient A',
    });
    env.seedDoc(COLLECTIONS.USERS, 'pat-b', {
      patientId: 'LC-pat-b',
      fullName: 'Patient B',
    });
    env.seedDoc(COLLECTIONS.DOCTORS, 'doc-1', {
      uid: 'doc-1',
      role: ROLES.DOCTOR,
      status: DOCTOR_STATUSES.VERIFIED,
      fullName: 'Dr. One',
      specialization: 'Cardiology',
      clinicName: 'Clinic One',
    });
    env.seedDoc(COLLECTIONS.DOCTORS, 'doc-2', {
      uid: 'doc-2',
      role: ROLES.DOCTOR,
      status: DOCTOR_STATUSES.VERIFIED,
      fullName: 'Dr. Two',
      specialization: 'Neurology',
      clinicName: 'Clinic Two',
    });
    env.seedDoc(COLLECTIONS.DOCTORS, 'doc-bad-role', {
      uid: 'doc-bad-role',
      role: ROLES.PATIENT,
      status: DOCTOR_STATUSES.VERIFIED,
      fullName: 'Bad Role Doc',
    });

    env.seedDoc(COLLECTIONS.MEDICAL_RECORDS, 'rec-a-lab', {
      patientUid: 'pat-a',
      title: 'Private Lab A',
      category: 'Laboratory Report',
      doctorName: 'Dr. X',
      hospitalName: 'Lab',
      visitDate: '2026-12-01',
      diagnosis: 'PHI_SECRET_A_LAB',
      submittedByUid: 'pat-a',
      submittedByRole: 'patient',
      verificationStatus: 'unverified',
      createdAt: new FakeTimestamp(Date.parse('2026-12-01T00:00:00Z')),
    });
    env.seedDoc(COLLECTIONS.MEDICAL_RECORDS, 'rec-a-rx', {
      patientUid: 'pat-a',
      title: 'Private Rx A',
      category: 'Prescription',
      doctorName: 'Dr. X',
      hospitalName: 'Clinic',
      visitDate: '2026-12-02',
      diagnosis: 'PHI_SECRET_A_RX',
      submittedByUid: 'pat-a',
      submittedByRole: 'patient',
      verificationStatus: 'unverified',
      createdAt: new FakeTimestamp(Date.parse('2026-12-02T00:00:00Z')),
    });
    env.seedDoc(COLLECTIONS.MEDICAL_RECORDS, 'rec-b-lab', {
      patientUid: 'pat-b',
      title: 'Private Lab B',
      category: 'Laboratory Report',
      doctorName: 'Dr. Y',
      hospitalName: 'Lab B',
      visitDate: '2026-12-03',
      diagnosis: 'PHI_SECRET_B_LAB',
      submittedByUid: 'pat-b',
      submittedByRole: 'patient',
      verificationStatus: 'unverified',
      createdAt: new FakeTimestamp(Date.parse('2026-12-03T00:00:00Z')),
    });
  });

  afterEach(async () => {
    await api.close();
  });

  it('rejects array/object query params, cross-scope filters, and corrupted doctor.role on consent grant', async () => {
    const expiresAt = new Date(env.now() + 24 * 60 * 60 * 1000).toISOString();

    const badDocRole = await api.request('POST', '/consents', {
      token: 'tok-pat-a',
      body: {
        doctorUid: 'doc-bad-role',
        scopeType: 'categories',
        allowedCategories: ['Laboratory Report'],
        expiresAt,
      },
    });
    assert.equal(badDocRole.status, 403);
    assert.equal(badDocRole.json.error.code, 'doctor_not_verified');

    const catGrant = await api.request('POST', '/consents', {
      token: 'tok-pat-a',
      body: {
        doctorUid: 'doc-1',
        scopeType: 'categories',
        allowedCategories: ['Laboratory Report'],
        expiresAt,
      },
    });
    assert.equal(catGrant.status, 201);
    const catCid = catGrant.json.consent.consentId;

    // Cross-scope filter (recordId on category-scoped consent) rejected.
    const cross1 = await api.request(
      'GET',
      `/doctor/patients/pat-a/records?consentId=${catCid}&recordId=rec-a-rx`,
      { token: 'tok-doc-1' },
    );
    assert.equal(cross1.status, 400);
    assert.equal(cross1.json.error.code, 'invalid_input');

    // Array query param injection rejected with 400.
    const arrParam = await api.request(
      'GET',
      `/doctor/patients/pat-a/records?consentId=${catCid}&category=Laboratory%20Report&category=Prescription`,
      { token: 'tok-doc-1' },
    );
    assert.equal(arrParam.status, 400);
    assert.equal(arrParam.json.error.code, 'invalid_input');

    const arrConsent = await api.request(
      'GET',
      `/doctor/patients/pat-a/records?consentId=${catCid}&consentId=other`,
      { token: 'tok-doc-1' },
    );
    assert.equal(arrConsent.status, 400);

    const recGrant = await api.request('POST', '/consents', {
      token: 'tok-pat-a',
      body: {
        doctorUid: 'doc-1',
        scopeType: 'records',
        allowedRecordIds: ['rec-a-rx'],
        expiresAt,
      },
    });
    const recCid = recGrant.json.consent.consentId;

    const cross2 = await api.request(
      'GET',
      `/doctor/patients/pat-a/records?consentId=${recCid}&category=Prescription`,
      { token: 'tok-doc-1' },
    );
    assert.equal(cross2.status, 400);
    assert.equal(cross2.json.error.code, 'invalid_input');
  });

  it('denies old doctor session after revocation and writes zero PHI into audit logs', async () => {
    const expiresAt = new Date(env.now() + 2 * 60 * 60 * 1000).toISOString();
    const grant = await api.request('POST', '/consents', {
      token: 'tok-pat-a',
      body: {
        doctorUid: 'doc-1',
        scopeType: 'categories',
        allowedCategories: ['Laboratory Report'],
        expiresAt,
      },
    });
    const cid = grant.json.consent.consentId;

    const ok = await api.request(
      'GET',
      `/doctor/patients/pat-a/records?consentId=${cid}`,
      { token: 'tok-doc-1' },
    );
    assert.equal(ok.status, 200);
    assert.deepEqual(ok.json.records.map((r) => r.id), ['rec-a-lab']);

    // Cross-patient & cross-doctor attempts denied.
    assert.equal(
      (await api.request('GET', `/doctor/patients/pat-b/records?consentId=${cid}`, { token: 'tok-doc-1' })).status,
      403,
    );
    assert.equal(
      (await api.request('GET', `/doctor/patients/pat-a/records?consentId=${cid}`, { token: 'tok-doc-2' })).status,
      403,
    );

    // Revoke uses injected clock and blocks subsequent reads immediately.
    const rev = await api.request('POST', `/consents/${cid}/revoke`, {
      token: 'tok-pat-a',
    });
    assert.equal(rev.status, 200);
    assert.equal(rev.json.consent.effectiveStatus, 'revoked');

    const deniedAfterRevoke = await api.request(
      'GET',
      `/doctor/patients/pat-a/records?consentId=${cid}`,
      { token: 'tok-doc-1' },
    );
    assert.equal(deniedAfterRevoke.status, 403);
    assert.equal(deniedAfterRevoke.json.error.code, 'consent_revoked');

    // Audit log serialization contains zero PHI.
    const logsText = JSON.stringify(env.getAuditLogs());
    assert.equal(logsText.includes('PHI_SECRET'), false);
    assert.equal(logsText.includes('Private Lab A'), false);
    assert.equal(logsText.includes('Private Rx A'), false);
  });

  it('accepts max 365-day consent boundary and rejects 365-day + 1ms', async () => {
    const maxOk = new Date(env.now() + 365 * 24 * 60 * 60 * 1000).toISOString();
    const okRes = await api.request('POST', '/consents', {
      token: 'tok-pat-a',
      body: {
        doctorUid: 'doc-1',
        scopeType: 'categories',
        allowedCategories: ['Laboratory Report'],
        expiresAt: maxOk,
      },
    });
    assert.equal(okRes.status, 201);

    const tooFar = new Date(env.now() + 365 * 24 * 60 * 60 * 1000 + 1).toISOString();
    const failRes = await api.request('POST', '/consents', {
      token: 'tok-pat-a',
      body: {
        doctorUid: 'doc-1',
        scopeType: 'categories',
        allowedCategories: ['Laboratory Report'],
        expiresAt: tooFar,
      },
    });
    assert.equal(failRes.status, 400);
  });
});

describe('Phase 5D — Admin Lifecycle, Stale Claims & Deterministic Concurrency', () => {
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

  function makeAdminHarness({
    uid = 'adm-5d',
    initialClaims = { team: 'sec' },
    initialStatus = null,
    initialDoctorDoc = null,
  } = {}) {
    const state = {
      claims: { ...initialClaims },
      disabled: false,
      getUserCalls: 0,
      setClaimsCalls: 0,
      revokeCalls: 0,
      failRevokeOnCall: null,
    };
    const docs = new Map();
    const auditEvents = [];
    let getUserHook = null;
    let setClaimsHook = null;
    let txQueue = Promise.resolve();

    if (initialStatus !== null) {
      docs.set(`${COLLECTIONS.ADMINS}/${uid}`, {
        uid,
        status: initialStatus,
        generation: 1,
        operationId: 'seed-op',
        lock: null,
        reconciliationRequired: false,
      });
    }
    if (initialDoctorDoc) {
      docs.set(`${COLLECTIONS.DOCTORS}/${uid}`, { ...initialDoctorDoc });
    }

    function applyWrite(key, data, options) {
      if (options?.merge && docs.has(key)) {
        docs.set(key, { ...docs.get(key), ...data });
      } else {
        docs.set(key, { ...data });
      }
    }

    const auth = {
      async getUser(reqUid) {
        state.getUserCalls += 1;
        if (getUserHook) {
          await getUserHook(state.getUserCalls, state);
        }
        return {
          uid: reqUid,
          disabled: state.disabled,
          customClaims: { ...state.claims },
        };
      },
      async setCustomUserClaims(_uid, claims) {
        state.setClaimsCalls += 1;
        if (setClaimsHook) {
          await setClaimsHook(state.setClaimsCalls, claims, state);
        }
        state.claims = { ...claims };
      },
      async revokeRefreshTokens() {
        state.revokeCalls += 1;
        if (state.failRevokeOnCall === state.revokeCalls) {
          throw new Error(`revokeRefreshTokens failure #${state.revokeCalls}`);
        }
      },
      async updateUser(_uid, props) {
        state.disabled = props.disabled;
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
                const data = docs.get(key);
                return {
                  exists: data !== undefined,
                  data: () => (data === undefined ? undefined : { ...data }),
                };
              },
              async set(data, options) {
                if (name === COLLECTIONS.AUDIT_LOGS) {
                  auditEvents.push({ ...data });
                }
                applyWrite(key, data, options);
              },
            };
          },
        };
      },
      runTransaction(fn) {
        const result = txQueue.then(async () => {
          const pending = [];
          const tx = {
            async get(ref) {
              const data = docs.get(ref.key);
              return {
                exists: data !== undefined,
                data: () => (data === undefined ? undefined : { ...data }),
              };
            },
            set(ref, data, options) {
              pending.push({ ref, data, options });
            },
          };
          const out = await fn(tx);
          for (const { ref, data, options } of pending) {
            if (ref.collectionName === COLLECTIONS.AUDIT_LOGS) {
              auditEvents.push({ ...data });
            }
            applyWrite(ref.key, data, options);
          }
          return out;
        });
        txQueue = result.catch(() => {});
        return result;
      },
    };

    return {
      auth,
      db,
      FieldValue: { serverTimestamp: () => 'SERVER_TS' },
      state,
      docs,
      auditEvents,
      setGetUserHook(fn) {
        getUserHook = fn;
      },
      setClaimsHook(fn) {
        setClaimsHook = fn;
      },
      getAdminDoc: () => docs.get(`${COLLECTIONS.ADMINS}/${uid}`),
    };
  }

  it('H-1 REGRESSION: revoke re-reads live Auth claims after lock acquisition so a concurrent grant claim is still stripped', async () => {
    const h = makeAdminHarness({
      uid: 'adm-h1',
      initialClaims: { team: 'ops' },
      initialStatus: 'active',
    });

    // Simulate a grant landing role="admin" right after revoke's pre-lock getUser().
    h.setGetUserHook(async (callNum, state) => {
      if (callNum === 1) {
        state.claims = { team: 'ops', role: ROLES.ADMIN, added: 'keep' };
      }
    });

    // Override first snapshot returned to simulate stale pre-lock read.
    const origGetUser = h.auth.getUser;
    let first = true;
    h.auth.getUser = async (uid) => {
      if (first) {
        first = false;
        h.state.claims = { team: 'ops', role: ROLES.ADMIN, added: 'keep' };
        return { uid, disabled: false, customClaims: { team: 'ops' } };
      }
      return origGetUser(uid);
    };

    const res = await runAdminBootstrap({
      ...h,
      uid: 'adm-h1',
      confirmed: true,
      revoke: true,
      logger: quietLogger,
    });
    assert.equal(res.status, 'revoked');
    assert.deepEqual(h.state.claims, { team: 'ops', added: 'keep' });
    assert.equal(h.getAdminDoc().status, 'revoked');
    assert.equal(h.getAdminDoc().lock, null);
  });

  it('H-1 REGRESSION: grant rollback strips pre-existing role="admin" before marking status="revoked"', async () => {
    const h = makeAdminHarness({
      uid: 'adm-rb-strip',
      initialClaims: { role: ROLES.ADMIN, team: 'sec' },
      initialStatus: 'failed',
    });
    h.state.failRevokeOnCall = 1;

    await assert.rejects(
      () =>
        runAdminBootstrap({
          ...h,
          uid: 'adm-rb-strip',
          confirmed: true,
          logger: quietLogger,
        }),
      /Rollback confirmed=true/,
    );
    assert.deepEqual(h.state.claims, { team: 'sec' });
    assert.equal(h.getAdminDoc().status, 'revoked');
    assert.equal(h.getAdminDoc().lock, null);
  });

  it('CONCURRENCY: two simultaneous grants serialize with exactly one winner and one LOCK_CONFLICT', async () => {
    const h = makeAdminHarness({ uid: 'adm-two-grants' });
    const pause = createDeferred();
    const resume = createDeferred();
    h.setClaimsHook(async (callNum) => {
      if (callNum === 1) {
        pause.resolve();
        await resume.promise;
      }
    });

    const p1 = runAdminBootstrap({ ...h, uid: 'adm-two-grants', confirmed: true, logger: quietLogger });
    await pause.promise;

    const p2 = runAdminBootstrap({ ...h, uid: 'adm-two-grants', confirmed: true, logger: quietLogger });
    await assert.rejects(
      () => p2,
      (err) => err instanceof AdminOperationError && err.code === 'LOCK_CONFLICT',
    );

    resume.resolve();
    const winner = await p1;
    assert.equal(winner.status, 'granted');
    assert.equal(h.getAdminDoc().status, 'active');
    assert.equal(h.getAdminDoc().lock, null);
  });

  it('CONCURRENCY: two simultaneous revocations serialize with one winner and one LOCK_CONFLICT', async () => {
    const h = makeAdminHarness({
      uid: 'adm-two-revokes',
      initialClaims: { role: ROLES.ADMIN, team: 'ops' },
      initialStatus: 'active',
    });
    const pause = createDeferred();
    const resume = createDeferred();
    h.setClaimsHook(async (callNum) => {
      if (callNum === 1) {
        pause.resolve();
        await resume.promise;
      }
    });

    const r1 = runAdminBootstrap({ ...h, uid: 'adm-two-revokes', confirmed: true, revoke: true, logger: quietLogger });
    await pause.promise;

    const r2 = runAdminBootstrap({ ...h, uid: 'adm-two-revokes', confirmed: true, revoke: true, logger: quietLogger });
    await assert.rejects(
      () => r2,
      (err) => err instanceof AdminOperationError && err.code === 'LOCK_CONFLICT',
    );

    resume.resolve();
    const winner = await r1;
    assert.equal(winner.status, 'revoked');
    assert.deepEqual(h.state.claims, { team: 'ops' });
    assert.equal(h.getAdminDoc().lock, null);
  });

  it('CONCURRENCY: rollback and racing grant cannot collide or reactivate a rolling-back admin', async () => {
    const h = makeAdminHarness({ uid: 'adm-rb-race', initialClaims: { team: 'ops' } });
    h.state.failRevokeOnCall = 1;
    const rollbackPaused = createDeferred();
    const rollbackResume = createDeferred();

    h.setClaimsHook(async (callNum) => {
      if (callNum === 2) {
        rollbackPaused.resolve();
        await rollbackResume.promise;
      }
    });

    const grantWithRollback = runAdminBootstrap({
      ...h,
      uid: 'adm-rb-race',
      confirmed: true,
      logger: quietLogger,
    });
    await rollbackPaused.promise;

    // A competing grant while rollback owns the lock MUST fail with LOCK_CONFLICT.
    await assert.rejects(
      () => runAdminBootstrap({ ...h, uid: 'adm-rb-race', confirmed: true, logger: quietLogger }),
      (err) => err instanceof AdminOperationError && err.code === 'LOCK_CONFLICT',
    );

    rollbackResume.resolve();
    await assert.rejects(() => grantWithRollback, /Rollback confirmed=true/);
    assert.deepEqual(h.state.claims, { team: 'ops' });
    assert.equal(h.getAdminDoc().status, 'revoked');
  });

  it('CONCURRENCY: stale paused grant whose ownership was overridden cannot reactivate admins/{uid} (and documents residual Auth claim TOCTOU)', async () => {
    const h = makeAdminHarness({ uid: 'adm-toctou', initialClaims: { team: 'ops' } });
    const pausedBeforeClaimWrite = createDeferred();
    const resumeClaimWrite = createDeferred();
    let seenCall = 0;

    // Pause AFTER assertOperationOwnership and live getUser, simulating the narrow Auth RPC window.
    h.setClaimsHook(async () => {
      seenCall += 1;
      if (seenCall === 1) {
        pausedBeforeClaimWrite.resolve();
        await resumeClaimWrite.promise;
      }
    });

    const staleGrant = runAdminBootstrap({
      ...h,
      uid: 'adm-toctou',
      confirmed: true,
      logger: quietLogger,
    });
    await pausedBeforeClaimWrite.promise;

    const opId = h.getAdminDoc().lock.operationId;
    await recoverAdminLock({
      db: h.db,
      fv: h.FieldValue,
      uid: 'adm-toctou',
      expectedOperationId: opId,
      confirmed: true,
      logger: quietLogger,
    });
    const newerRevoke = await runAdminBootstrap({
      ...h,
      uid: 'adm-toctou',
      confirmed: true,
      revoke: true,
      logger: quietLogger,
    });
    assert.equal(newerRevoke.status, 'revoked');

    resumeClaimWrite.resolve();
    await assert.rejects(
      () => staleGrant,
      (err) => err instanceof AdminOperationError && err.code === 'STALE_OPERATION',
    );
    // Crucial guarantee: Firestore admins/{uid} remains revoked (fail-closed /admin/* gate),
    // even if the residual Auth RPC arrived late.
    assert.equal(h.getAdminDoc().status, 'revoked');
    assert.equal(h.getAdminDoc().activeGeneration, null);
  });

  it('TASK A FENCING: rejects missing adminGen and stale adminGen even after a later re-grant (gen 1 -> revoke gen 2 -> grant gen 3)', async () => {
    const fEnv = createFakeEnv();
    const fApi = await startServer(fEnv);
    try {
      const fAuth = {
        state: { claims: { team: 'sec' } },
        async getUser(uid) {
          return { uid, disabled: false, customClaims: { ...this.state.claims } };
        },
        async setCustomUserClaims(_uid, claims) {
          this.state.claims = { ...claims };
        },
        async revokeRefreshTokens() {},
      };

      const g1 = await runAdminBootstrap({
        auth: fAuth,
        db: fEnv.db,
        FieldValue: fEnv.FieldValue,
        uid: 'adm-fence',
        confirmed: true,
        logger: quietLogger,
      });
      assert.equal(g1.generation, 1);
      assert.equal(fAuth.state.claims.adminGen, 1);
      assert.equal(fEnv.getDoc(COLLECTIONS.ADMINS, 'adm-fence').activeGeneration, 1);

      // Token minted during gen 1 works; token missing adminGen is denied fail-closed.
      fEnv.addToken('tok-gen-1', {
        uid: 'adm-fence',
        email: 'fence@lifecare.test',
        claims: { role: ROLES.ADMIN, adminGen: 1 },
      });
      fEnv.addToken('tok-no-gen', {
        uid: 'adm-fence',
        email: 'fence@lifecare.test',
        claims: { role: ROLES.ADMIN },
      });
      assert.equal((await fApi.request('GET', '/admin/verification-requests', { token: 'tok-gen-1' })).status, 200);
      assert.equal((await fApi.request('GET', '/admin/verification-requests', { token: 'tok-no-gen' })).status, 403);

      // Revoke (gen 2) then re-grant (gen 3).
      const rev2 = await runAdminBootstrap({
        auth: fAuth,
        db: fEnv.db,
        FieldValue: fEnv.FieldValue,
        uid: 'adm-fence',
        confirmed: true,
        revoke: true,
        logger: quietLogger,
      });
      assert.equal(rev2.generation, 2);
      assert.equal(fAuth.state.claims.adminGen, undefined);
      assert.equal(fEnv.getDoc(COLLECTIONS.ADMINS, 'adm-fence').activeGeneration, null);

      const g3 = await runAdminBootstrap({
        auth: fAuth,
        db: fEnv.db,
        FieldValue: fEnv.FieldValue,
        uid: 'adm-fence',
        confirmed: true,
        logger: quietLogger,
      });
      assert.equal(g3.generation, 3);
      assert.equal(fAuth.state.claims.adminGen, 3);
      assert.equal(fEnv.getDoc(COLLECTIONS.ADMINS, 'adm-fence').activeGeneration, 3);

      // Old gen-1 token MUST STILL BE DENIED even though the account is active again at gen 3!
      const staleGenRes = await fApi.request('GET', '/admin/verification-requests', { token: 'tok-gen-1' });
      assert.equal(staleGenRes.status, 403);
      assert.equal(staleGenRes.json.error.code, 'admin_inactive');

      fEnv.addToken('tok-gen-3', {
        uid: 'adm-fence',
        email: 'fence@lifecare.test',
        claims: { role: ROLES.ADMIN, adminGen: 3 },
      });
      assert.equal((await fApi.request('GET', '/admin/verification-requests', { token: 'tok-gen-3' })).status, 200);
    } finally {
      await fApi.close();
    }
  });

  it('ROLE_CONFLICT & CLI validation: rejects bootstrapping a doctor UID and ignores flag-like CLI values', async () => {
    const doctorClaimHarness = makeAdminHarness({
      uid: 'doc-claim',
      initialClaims: { role: ROLES.DOCTOR, doctorStatus: DOCTOR_STATUSES.VERIFIED },
    });
    await assert.rejects(
      () =>
        runAdminBootstrap({
          ...doctorClaimHarness,
          uid: 'doc-claim',
          confirmed: true,
          logger: quietLogger,
        }),
      (err) => err instanceof AdminOperationError && err.code === 'ROLE_CONFLICT',
    );

    const doctorDocHarness = makeAdminHarness({
      uid: 'doc-profile',
      initialClaims: {},
      initialDoctorDoc: { uid: 'doc-profile', role: ROLES.DOCTOR, status: 'pending' },
    });
    await assert.rejects(
      () =>
        runAdminBootstrap({
          ...doctorDocHarness,
          uid: 'doc-profile',
          confirmed: true,
          logger: quietLogger,
        }),
      (err) => err instanceof AdminOperationError && err.code === 'ROLE_CONFLICT',
    );

    assert.equal(parseArgs(['--uid', '--revoke', '--confirm-admin-bootstrap']).uid, '');
    assert.equal(
      parseArgs(['--uid', 'u1', '--release-lock', '--expected-operation-id', '--confirm-admin-bootstrap']).expectedOperationId,
      '',
    );
    assert.deepEqual(parseArgs(['--uid', 'u1', '--expected-operation-id', 'op-1', '--confirm-admin-bootstrap']), {
      uid: 'u1',
      expectedOperationId: 'op-1',
      confirmed: true,
      revoke: false,
      releaseLock: false,
    });
  });
});

describe('Phase 5E — Backend API Hardening & Audit Trail Integrity', () => {
  let env;
  let api;

  beforeEach(async () => {
    env = createFakeEnv();
    api = await startServer(env);

    env.addToken('tok-admin', {
      uid: 'adm-1',
      email: 'adm1@lifecare.test',
      claims: { role: ROLES.ADMIN, adminGen: 1 },
    });
    env.seedDoc(COLLECTIONS.ADMINS, 'adm-1', {
      uid: 'adm-1',
      status: 'active',
      generation: 1,
      activeGeneration: 1,
    });
    env.addToken('tok-pat', { uid: 'pat-1', email: 'pat1@lifecare.test' });
  });

  afterEach(async () => {
    await api.close();
  });

  it('orders auditLogs newest-first before limit and returns admin lifecycle diagnostic fields', async () => {
    // Seed 65 events with unsorted UUID-like IDs where newest event has ID '000-newest'.
    for (let i = 0; i < 65; i += 1) {
      const id = i === 64 ? '000-newest' : `zzz-old-${String(i).padStart(3, '0')}`;
      env.seedDoc(COLLECTIONS.AUDIT_LOGS, id, {
        eventId: id,
        eventType: i === 64 ? 'ADMIN_REVOKE_FAILED' : 'RECORD_ACCESS_GRANTED',
        actorUid: 'system',
        actorRole: 'system',
        targetUid: i === 64 ? 'adm-target' : null,
        operation: i === 64 ? 'ADMIN_REVOKE' : null,
        failureStage: i === 64 ? 'revoke_refresh_tokens' : null,
        reconciliationRequired: i === 64,
        safeguards: i === 64 ? { statusWritten: true, claimRemoved: true, tokensRevoked: false } : null,
        patientUid: 'pat-1',
        result: i === 64 ? 'failed' : 'allowed',
        reasonCode: i === 64 ? 'ADMIN_REVOKE_FAILED' : null,
        correlationId: `corr-${i}`,
        timestamp: new FakeTimestamp(env.now() + i * 1000),
      });
    }

    const adminRes = await api.request('GET', '/admin/audit-logs?limit=5', {
      token: 'tok-admin',
    });
    assert.equal(adminRes.status, 200);
    assert.equal(adminRes.json.logs.length, 5);
    assert.equal(adminRes.json.logs[0].eventId, '000-newest');
    assert.equal(adminRes.json.logs[0].targetUid, 'adm-target');
    assert.equal(adminRes.json.logs[0].operation, 'ADMIN_REVOKE');
    assert.equal(adminRes.json.logs[0].failureStage, 'revoke_refresh_tokens');
    assert.equal(adminRes.json.logs[0].reconciliationRequired, true);
    assert.deepEqual(adminRes.json.logs[0].safeguards, {
      statusWritten: true,
      claimRemoved: true,
      tokensRevoked: false,
    });

    const patRes = await api.request('GET', '/audit/me?limit=5', {
      token: 'tok-pat',
    });
    assert.equal(patRes.status, 200);
    assert.equal(patRes.json.logs[0].eventId, '000-newest');
  });

  it('rejects invalid status and eventType filters with 400', async () => {
    const badStatus = await api.request(
      'GET',
      '/admin/verification-requests?status=bogus',
      { token: 'tok-admin' },
    );
    assert.equal(badStatus.status, 400);
    assert.equal(badStatus.json.error.code, 'invalid_input');

    const badEvent = await api.request(
      'GET',
      '/admin/audit-logs?eventType=FAKE_EVENT',
      { token: 'tok-admin' },
    );
    assert.equal(badEvent.status, 400);
    assert.equal(badEvent.json.error.code, 'invalid_input');
  });

  it('returns 400 for malformed JSON, 413 for oversized payloads, and sets API security headers', async () => {
    const badJson = await api.request('POST', '/doctors/register', {
      token: 'tok-pat',
      rawBody: '{not-valid-json',
    });
    assert.equal(badJson.status, 400);
    assert.equal(badJson.json.error.code, 'invalid_json');
    assert.equal(badJson.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(badJson.headers.get('x-frame-options'), 'DENY');
    assert.equal(badJson.headers.get('referrer-policy'), 'no-referrer');
    assert.equal(badJson.headers.get('cache-control'), 'no-store');
    assert.match(badJson.headers.get('content-security-policy') || '', /default-src 'none'/);

    const tooLarge = await api.request('POST', '/doctors/register', {
      token: 'tok-pat',
      body: { fullName: 'A'.repeat(40_000) },
    });
    assert.equal(tooLarge.status, 413);
    assert.equal(tooLarge.json.error.code, 'payload_too_large');
  });
});

describe('Phase 5H Task C — Secure Server-Side Cursor Pagination', () => {
  let env;
  let api;

  beforeEach(async () => {
    env = createFakeEnv();
    api = await startServer(env);

    env.addToken('tok-admin', {
      uid: 'adm-p',
      email: 'admp@lifecare.test',
      claims: { role: ROLES.ADMIN, adminGen: 1 },
    });
    env.seedDoc(COLLECTIONS.ADMINS, 'adm-p', {
      uid: 'adm-p',
      status: 'active',
      generation: 1,
      activeGeneration: 1,
    });
    env.addToken('tok-pat-a', { uid: 'pat-a', email: 'a@lifecare.test' });
    env.addToken('tok-pat-b', { uid: 'pat-b', email: 'b@lifecare.test' });
    env.addToken('tok-doc-1', {
      uid: 'doc-1',
      email: 'd1@lifecare.test',
      claims: { role: ROLES.DOCTOR, doctorStatus: DOCTOR_STATUSES.VERIFIED },
    });
    env.seedDoc(COLLECTIONS.USERS, 'pat-a', { patientId: 'LC-pat-a', fullName: 'Patient A' });
    env.seedDoc(COLLECTIONS.USERS, 'pat-b', { patientId: 'LC-pat-b', fullName: 'Patient B' });
    env.seedDoc(COLLECTIONS.DOCTORS, 'doc-1', {
      uid: 'doc-1',
      role: ROLES.DOCTOR,
      status: DOCTOR_STATUSES.VERIFIED,
      fullName: 'Dr. One',
      createdAt: new FakeTimestamp(env.now() + 1000),
    });

    for (let i = 1; i <= 5; i += 1) {
      env.seedDoc(COLLECTIONS.DOCTORS, `doc-pending-${i}`, {
        uid: `doc-pending-${i}`,
        role: ROLES.DOCTOR,
        status: DOCTOR_STATUSES.PENDING,
        fullName: `Dr. Pending ${i}`,
        createdAt: new FakeTimestamp(env.now() + i * 1000),
      });
      env.seedDoc(COLLECTIONS.AUDIT_LOGS, `evt-a-${i}`, {
        eventId: `evt-a-${i}`,
        eventType: 'RECORD_ACCESS_GRANTED',
        actorUid: 'doc-1',
        actorRole: ROLES.DOCTOR,
        patientUid: 'pat-a',
        doctorUid: 'doc-1',
        result: 'allowed',
        timestamp: new FakeTimestamp(env.now() + i * 1000),
      });
      env.seedDoc(COLLECTIONS.MEDICAL_RECORDS, `rec-a-${i}`, {
        patientUid: 'pat-a',
        title: `Lab A ${i}`,
        category: i === 3 ? 'Prescription' : 'Laboratory Report',
        doctorName: 'Dr. X',
        hospitalName: 'Lab',
        visitDate: '2026-12-01',
        diagnosis: `Note ${i}`,
        submittedByUid: 'pat-a',
        submittedByRole: 'patient',
        verificationStatus: 'unverified',
        createdAt: new FakeTimestamp(env.now() + i * 1000),
      });
    }
    env.seedDoc(COLLECTIONS.AUDIT_LOGS, 'evt-b-1', {
      eventId: 'evt-b-1',
      eventType: 'CONSENT_GRANTED',
      actorUid: 'pat-b',
      actorRole: ROLES.PATIENT,
      patientUid: 'pat-b',
      doctorUid: 'doc-other',
      result: 'allowed',
      timestamp: new FakeTimestamp(env.now() + 99_000),
    });
    env.seedDoc(COLLECTIONS.MEDICAL_RECORDS, 'rec-b-1', {
      patientUid: 'pat-b',
      title: 'Secret B',
      category: 'Laboratory Report',
      doctorName: 'Dr. Y',
      hospitalName: 'Lab B',
      visitDate: '2026-12-01',
      diagnosis: 'SECRET_B',
      submittedByUid: 'pat-b',
      submittedByRole: 'patient',
      verificationStatus: 'unverified',
      createdAt: new FakeTimestamp(env.now() + 99_000),
    });
    env.seedDoc(COLLECTIONS.PATIENT_CONSENTS, 'con-cat-a', {
      consentId: 'con-cat-a',
      patientUid: 'pat-a',
      doctorUid: 'doc-1',
      scopeType: 'categories',
      allowedCategories: ['Laboratory Report'],
      allowedRecordIds: [],
      status: 'active',
      createdAt: new FakeTimestamp(env.now()),
      expiresAt: new FakeTimestamp(env.now() + 86_400_000),
      revokedAt: null,
    });
  });

  afterEach(async () => {
    await api.close();
  });

  it('paginates admin verification requests, audit logs, and rejects cross-filter/nonexistent cursors', async () => {
    const p1 = await api.request('GET', '/admin/verification-requests?status=pending&limit=2', {
      token: 'tok-admin',
    });
    assert.equal(p1.status, 200);
    assert.deepEqual(p1.json.doctors.map((d) => d.uid), ['doc-pending-5', 'doc-pending-4']);
    assert.equal(p1.json.hasMore, true);
    assert.equal(p1.json.nextCursor, 'doc-pending-4');

    const p2 = await api.request(
      'GET',
      `/admin/verification-requests?status=pending&limit=2&cursor=${p1.json.nextCursor}`,
      { token: 'tok-admin' },
    );
    assert.equal(p2.status, 200);
    assert.deepEqual(p2.json.doctors.map((d) => d.uid), ['doc-pending-3', 'doc-pending-2']);
    assert.equal(p2.json.hasMore, true);

    const p3 = await api.request(
      'GET',
      `/admin/verification-requests?status=pending&limit=2&cursor=${p2.json.nextCursor}`,
      { token: 'tok-admin' },
    );
    assert.equal(p3.status, 200);
    assert.deepEqual(p3.json.doctors.map((d) => d.uid), ['doc-pending-1']);
    assert.equal(p3.json.hasMore, false);
    assert.equal(p3.json.nextCursor, null);

    // Cross-status cursor rejected.
    const crossFilter = await api.request(
      'GET',
      '/admin/verification-requests?status=pending&cursor=doc-1',
      { token: 'tok-admin' },
    );
    assert.equal(crossFilter.status, 400);
    assert.equal(crossFilter.json.error.code, 'invalid_cursor');

    // Cross-eventType audit cursor rejected.
    const badAuditCursor = await api.request(
      'GET',
      '/admin/audit-logs?eventType=RECORD_ACCESS_GRANTED&cursor=evt-b-1',
      { token: 'tok-admin' },
    );
    assert.equal(badAuditCursor.status, 400);
    assert.equal(badAuditCursor.json.error.code, 'invalid_cursor');

    // Nonexistent cursor rejected.
    const missingCursor = await api.request(
      'GET',
      '/admin/audit-logs?cursor=does-not-exist',
      { token: 'tok-admin' },
    );
    assert.equal(missingCursor.status, 400);
    assert.equal(missingCursor.json.error.code, 'invalid_cursor');
  });

  it('paginates /audit/me and doctor medical records strictly within owner/consent scope and rejects cross-patient cursors', async () => {
    // Patient A cannot paginate using Patient B's audit log ID.
    const crossAudit = await api.request('GET', '/audit/me?cursor=evt-b-1', {
      token: 'tok-pat-a',
    });
    assert.equal(crossAudit.status, 400);
    assert.equal(crossAudit.json.error.code, 'invalid_cursor');

    const a1 = await api.request('GET', '/audit/me?limit=2', { token: 'tok-pat-a' });
    assert.equal(a1.status, 200);
    assert.deepEqual(a1.json.logs.map((l) => l.eventId), ['evt-a-5', 'evt-a-4']);
    assert.equal(a1.json.hasMore, true);

    const a2 = await api.request(`GET`, `/audit/me?limit=2&cursor=${a1.json.nextCursor}`, {
      token: 'tok-pat-a',
    });
    assert.equal(a2.status, 200);
    assert.deepEqual(a2.json.logs.map((l) => l.eventId), ['evt-a-3', 'evt-a-2']);

    // Category-scoped doctor records exclude Prescription (rec-a-3) and paginate only allowed Laboratory Reports.
    const r1 = await api.request(
      'GET',
      '/doctor/patients/pat-a/records?consentId=con-cat-a&limit=2',
      { token: 'tok-doc-1' },
    );
    assert.equal(r1.status, 200);
    assert.deepEqual(r1.json.records.map((r) => r.id), ['rec-a-5', 'rec-a-4']);
    assert.equal(r1.json.hasMore, true);

    const r2 = await api.request(
      'GET',
      `/doctor/patients/pat-a/records?consentId=con-cat-a&limit=2&cursor=${r1.json.nextCursor}`,
      { token: 'tok-doc-1' },
    );
    assert.equal(r2.status, 200);
    assert.deepEqual(r2.json.records.map((r) => r.id), ['rec-a-2', 'rec-a-1']);
    assert.equal(r2.json.hasMore, false);

    // Cross-patient or out-of-scope record cursor rejected.
    const crossRecCursor = await api.request(
      'GET',
      '/doctor/patients/pat-a/records?consentId=con-cat-a&cursor=rec-b-1',
      { token: 'tok-doc-1' },
    );
    assert.equal(crossRecCursor.status, 400);
    assert.equal(crossRecCursor.json.error.code, 'invalid_cursor');

    const oosRecCursor = await api.request(
      'GET',
      '/doctor/patients/pat-a/records?consentId=con-cat-a&cursor=rec-a-3',
      { token: 'tok-doc-1' },
    );
    assert.equal(oosRecCursor.status, 400);
    assert.equal(oosRecCursor.json.error.code, 'invalid_cursor');

    // Empty page for doctor with no consented patients, plus /consents/patient & records-scope pagination.
    env.addToken('tok-doc-empty', {
      uid: 'doc-empty',
      email: 'empty@lifecare.test',
      claims: { role: ROLES.DOCTOR, doctorStatus: DOCTOR_STATUSES.VERIFIED },
    });
    env.seedDoc(COLLECTIONS.DOCTORS, 'doc-empty', {
      uid: 'doc-empty',
      role: ROLES.DOCTOR,
      status: DOCTOR_STATUSES.VERIFIED,
      fullName: 'Dr. Empty',
      createdAt: new FakeTimestamp(env.now()),
    });
    const emptyPatients = await api.request('GET', '/doctor/patients?limit=5', {
      token: 'tok-doc-empty',
    });
    assert.equal(emptyPatients.status, 200);
    assert.deepEqual(emptyPatients.json.patients, []);
    assert.equal(emptyPatients.json.hasMore, false);
    assert.equal(emptyPatients.json.nextCursor, null);

    // Malformed cursor path traversal rejected.
    const traversalCursor = await api.request(
      'GET',
      `/doctor/patients/pat-a/records?consentId=con-cat-a&cursor=${encodeURIComponent('../pat-b/rec-b-1')}`,
      { token: 'tok-doc-1' },
    );
    assert.equal(traversalCursor.status, 400);
    assert.equal(traversalCursor.json.error.code, 'invalid_input');

    // Records-scope consent pagination & out-of-scope cursor rejection.
    env.seedDoc(COLLECTIONS.PATIENT_CONSENTS, 'con-rec-a', {
      consentId: 'con-rec-a',
      patientUid: 'pat-a',
      doctorUid: 'doc-1',
      scopeType: 'records',
      allowedCategories: [],
      allowedRecordIds: ['rec-a-1', 'rec-a-2', 'rec-a-4'],
      status: 'active',
      createdAt: new FakeTimestamp(env.now() + 5000),
      expiresAt: new FakeTimestamp(env.now() + 86_400_000),
      revokedAt: null,
    });
    const rs1 = await api.request(
      'GET',
      '/doctor/patients/pat-a/records?consentId=con-rec-a&limit=2',
      { token: 'tok-doc-1' },
    );
    assert.equal(rs1.status, 200);
    assert.equal(rs1.json.records.length, 2);
    assert.equal(rs1.json.hasMore, true);
    const rs2 = await api.request(
      'GET',
      `/doctor/patients/pat-a/records?consentId=con-rec-a&limit=2&cursor=${rs1.json.nextCursor}`,
      { token: 'tok-doc-1' },
    );
    assert.equal(rs2.status, 200);
    assert.equal(rs2.json.records.length, 1);
    assert.equal(rs2.json.hasMore, false);
    assert.equal(
      (await api.request('GET', '/doctor/patients/pat-a/records?consentId=con-rec-a&cursor=rec-b-1', { token: 'tok-doc-1' })).status,
      400,
    );

    // /doctor/patients and /consents/patient pagination.
    const dp1 = await api.request('GET', '/doctor/patients?limit=1', { token: 'tok-doc-1' });
    assert.equal(dp1.status, 200);
    assert.equal(dp1.json.patients.length, 1);
    assert.equal(dp1.json.hasMore, true);
    const dp2 = await api.request('GET', `/doctor/patients?limit=1&cursor=${dp1.json.nextCursor}`, { token: 'tok-doc-1' });
    assert.equal(dp2.status, 200);
    assert.equal(dp2.json.patients.length, 1);
    assert.equal(dp2.json.hasMore, false);

    const pc1 = await api.request('GET', '/consents/patient?limit=1', { token: 'tok-pat-a' });
    assert.equal(pc1.status, 200);
    assert.equal(pc1.json.consents.length, 1);
    assert.equal(pc1.json.hasMore, true);
    // Cross-patient consent cursor rejected.
    assert.equal(
      (await api.request('GET', `/consents/patient?cursor=${pc1.json.nextCursor}`, { token: 'tok-pat-b' })).status,
      400,
    );
  });
});

describe('Phase 5H Task D — Server-Side Email Verification Enforcement', () => {
  it('enforces email_verified=true by default in production, allows consent revoke, and rejects stale unverified tokens', async () => {
    const env = createFakeEnv();
    env.corsEnv = { NODE_ENV: 'production', REQUIRE_APP_CHECK: 'false' };
    const api = await startServer(env);
    try {
      env.addToken('tok-pat-unver', {
        uid: 'pat-1',
        email: 'p1@lifecare.test',
        claims: { email_verified: false },
      });
      env.addToken('tok-pat-ver', {
        uid: 'pat-1',
        email: 'p1@lifecare.test',
        claims: { email_verified: true },
      });
      env.addToken('tok-doc-unver', {
        uid: 'doc-1',
        email: 'd1@lifecare.test',
        claims: { role: ROLES.DOCTOR, doctorStatus: DOCTOR_STATUSES.VERIFIED, email_verified: false },
      });
      env.addToken('tok-doc-ver', {
        uid: 'doc-1',
        email: 'd1@lifecare.test',
        claims: { role: ROLES.DOCTOR, doctorStatus: DOCTOR_STATUSES.VERIFIED, email_verified: true },
      });
      env.addToken('tok-adm-unver', {
        uid: 'adm-1',
        email: 'a1@lifecare.test',
        claims: { role: ROLES.ADMIN, adminGen: 1, email_verified: false },
      });
      env.addToken('tok-adm-ver', {
        uid: 'adm-1',
        email: 'a1@lifecare.test',
        claims: { role: ROLES.ADMIN, adminGen: 1, email_verified: true },
      });
      env.seedDoc(COLLECTIONS.USERS, 'pat-1', { patientId: 'LC-pat-1', fullName: 'Pat One' });
      env.seedDoc(COLLECTIONS.DOCTORS, 'doc-1', {
        uid: 'doc-1',
        role: ROLES.DOCTOR,
        status: DOCTOR_STATUSES.VERIFIED,
        fullName: 'Dr. One',
      });
      env.seedDoc(COLLECTIONS.ADMINS, 'adm-1', {
        uid: 'adm-1',
        status: 'active',
        generation: 1,
        activeGeneration: 1,
      });
      env.seedDoc(COLLECTIONS.PATIENT_CONSENTS, 'con-1', {
        consentId: 'con-1',
        patientUid: 'pat-1',
        doctorUid: 'doc-1',
        scopeType: 'categories',
        allowedCategories: ['Laboratory Report'],
        allowedRecordIds: [],
        status: 'active',
        createdAt: new FakeTimestamp(env.now()),
        expiresAt: new FakeTimestamp(env.now() + 86_400_000),
        revokedAt: null,
      });

      const expiresAt = new Date(env.now() + 86_400_000).toISOString();

      // Unverified users blocked on doctor register/resubmit, consent grant, doctor PHI reads, and all /admin/*.
      for (const [method, path, token, body] of [
        ['POST', '/doctors/register', 'tok-pat-unver', { fullName: 'Dr X', phoneNumber: '+15550100', registrationNumber: 'MC-100', issuingCouncil: 'Board', specialization: 'GP', clinicName: 'Clinic' }],
        ['POST', '/doctors/me/resubmit', 'tok-doc-unver', { fullName: 'Dr X', phoneNumber: '+15550100', registrationNumber: 'MC-100', issuingCouncil: 'Board', specialization: 'GP', clinicName: 'Clinic' }],
        ['POST', '/consents', 'tok-pat-unver', { doctorUid: 'doc-1', scopeType: 'categories', allowedCategories: ['Laboratory Report'], expiresAt }],
        ['GET', '/doctor/patients', 'tok-doc-unver'],
        ['GET', '/doctor/patients/pat-1/records?consentId=con-1', 'tok-doc-unver'],
        ['GET', '/admin/verification-requests', 'tok-adm-unver'],
        ['GET', '/admin/audit-logs', 'tok-adm-unver'],
        ['POST', '/admin/doctors/doc-1/decision', 'tok-adm-unver', { decision: 'suspended', reason: 'test' }],
      ]) {
        const res = await api.request(method, path, { token, body });
        assert.equal(res.status, 403, `Expected 403 on ${method} ${path}`);
        assert.equal(res.json.error.code, 'email_not_verified');
      }

      // Patients can still revoke consent even if unverified (safety priority).
      const revokeRes = await api.request('POST', '/consents/con-1/revoke', {
        token: 'tok-pat-unver',
      });
      assert.equal(revokeRes.status, 200);

      // Refreshed verified tokens succeed immediately.
      assert.equal((await api.request('GET', '/doctor/patients', { token: 'tok-doc-ver' })).status, 200);
      assert.equal((await api.request('GET', '/admin/verification-requests', { token: 'tok-adm-ver' })).status, 200);
      assert.equal(
        (await api.request('POST', '/consents', {
          token: 'tok-pat-ver',
          body: { doctorUid: 'doc-1', scopeType: 'categories', allowedCategories: ['Laboratory Report'], expiresAt },
        })).status,
        201,
      );
    } finally {
      await api.close();
    }
  });

  it('supports explicit REQUIRE_EMAIL_VERIFICATION=false migration override and true in dev/emulator', async () => {
    const migEnv = createFakeEnv();
    migEnv.corsEnv = { NODE_ENV: 'production', REQUIRE_EMAIL_VERIFICATION: 'false', REQUIRE_APP_CHECK: 'false' };
    migEnv.addToken('tok-adm', { uid: 'a1', email: 'a@lifecare.test', claims: { role: ROLES.ADMIN, adminGen: 1, email_verified: false } });
    migEnv.seedDoc(COLLECTIONS.ADMINS, 'a1', { uid: 'a1', status: 'active', generation: 1, activeGeneration: 1 });
    const migApi = await startServer(migEnv);
    try {
      assert.equal((await migApi.request('GET', '/admin/verification-requests', { token: 'tok-adm' })).status, 200);
    } finally {
      await migApi.close();
    }

    const devStrictEnv = createFakeEnv();
    devStrictEnv.corsEnv = { FUNCTIONS_EMULATOR: 'true', REQUIRE_EMAIL_VERIFICATION: 'true' };
    devStrictEnv.addToken('tok-adm', { uid: 'a1', email: 'a@lifecare.test', claims: { role: ROLES.ADMIN, adminGen: 1, email_verified: false } });
    devStrictEnv.seedDoc(COLLECTIONS.ADMINS, 'a1', { uid: 'a1', status: 'active', generation: 1, activeGeneration: 1 });
    const devStrictApi = await startServer(devStrictEnv);
    try {
      const res = await devStrictApi.request('GET', '/admin/verification-requests', { token: 'tok-adm' });
      assert.equal(res.status, 403);
      assert.equal(res.json.error.code, 'email_not_verified');
    } finally {
      await devStrictApi.close();
    }
  });
});

describe('Phase 5H Tasks E, F & I — Rate Limiting, App Check & HTTPS-Only Production CORS', () => {
  it('TASK E: enforces HTTP 429 rate limits, Retry-After, window reset, and fail-closed 503 on store outage', async () => {
    const env = createFakeEnv();
    env.rateLimitStore = createInMemoryRateLimitStore();
    env.rateLimits = {
      DOCTOR_REGISTER: { windowMs: 10_000, maxRequests: 2 },
      CONSENT_WRITE: { windowMs: 10_000, maxRequests: 2 },
      RECORD_READ: { windowMs: 10_000, maxRequests: 2 },
      ADMIN_READ: { windowMs: 10_000, maxRequests: 2 },
      ADMIN_ACTION: { windowMs: 10_000, maxRequests: 2 },
    };
    env.addToken('tok-adm', {
      uid: 'adm-rl',
      email: 'rl@lifecare.test',
      claims: { role: ROLES.ADMIN, adminGen: 1 },
    });
    env.seedDoc(COLLECTIONS.ADMINS, 'adm-rl', {
      uid: 'adm-rl',
      status: 'active',
      generation: 1,
      activeGeneration: 1,
    });
    const api = await startServer(env);
    try {
      assert.equal((await api.request('GET', '/admin/verification-requests', { token: 'tok-adm' })).status, 200);
      assert.equal((await api.request('GET', '/admin/verification-requests', { token: 'tok-adm' })).status, 200);
      const limited = await api.request('GET', '/admin/verification-requests', { token: 'tok-adm' });
      assert.equal(limited.status, 429);
      assert.equal(limited.json.error.code, 'rate_limit_exceeded');
      assert.ok(Number(limited.headers.get('retry-after')) >= 1);

      // Window reset allows traffic again.
      env.advanceMs(10_001);
      assert.equal((await api.request('GET', '/admin/verification-requests', { token: 'tok-adm' })).status, 200);
    } finally {
      await api.close();
    }

    // Store outage fails closed with 503.
    const outageEnv = createFakeEnv();
    outageEnv.rateLimitStore = {
      async consume() {
        throw new Error('Redis unreachable');
      },
    };
    outageEnv.addToken('tok-adm', {
      uid: 'adm-rl',
      email: 'rl@lifecare.test',
      claims: { role: ROLES.ADMIN, adminGen: 1 },
    });
    outageEnv.seedDoc(COLLECTIONS.ADMINS, 'adm-rl', {
      uid: 'adm-rl',
      status: 'active',
      generation: 1,
      activeGeneration: 1,
    });
    const outageApi = await startServer(outageEnv);
    try {
      const res = await outageApi.request('GET', '/admin/verification-requests', { token: 'tok-adm' });
      assert.equal(res.status, 503);
      assert.equal(res.json.error.code, 'rate_limit_unavailable');
    } finally {
      await outageApi.close();
    }
  });

  it('TASK F: enforces App Check fail-closed in production (missing/invalid 401, missing verifier 503, valid allowed) and keeps /health reachable', async () => {
    const env = createFakeEnv();
    env.corsEnv = { NODE_ENV: 'production', REQUIRE_EMAIL_VERIFICATION: 'false' };
    env.appCheck = {
      async verifyToken(tok) {
        if (tok !== 'valid-app-check-tok') {
          throw new Error('Bad App Check token');
        }
        return { appId: 'app-1' };
      },
    };
    env.addToken('tok-adm', {
      uid: 'adm-ac',
      email: 'ac@lifecare.test',
      claims: { role: ROLES.ADMIN, adminGen: 1 },
    });
    env.seedDoc(COLLECTIONS.ADMINS, 'adm-ac', {
      uid: 'adm-ac',
      status: 'active',
      generation: 1,
      activeGeneration: 1,
    });
    const api = await startServer(env);
    try {
      assert.equal((await api.request('GET', '/health')).status, 200);

      const missing = await api.request('GET', '/admin/verification-requests', { token: 'tok-adm' });
      assert.equal(missing.status, 401);
      assert.equal(missing.json.error.code, 'app_check_required');

      const invalid = await api.request('GET', '/admin/verification-requests', {
        token: 'tok-adm',
        headers: { 'x-firebase-appcheck': 'forged-tok' },
      });
      assert.equal(invalid.status, 401);
      assert.equal(invalid.json.error.code, 'app_check_invalid');

      const valid = await api.request('GET', '/admin/verification-requests', {
        token: 'tok-adm',
        headers: { 'x-firebase-appcheck': 'valid-app-check-tok' },
      });
      assert.equal(valid.status, 200);
    } finally {
      await api.close();
    }

    // Missing verifier fails closed with 503.
    const noVerifierEnv = createFakeEnv();
    noVerifierEnv.corsEnv = { NODE_ENV: 'production', REQUIRE_EMAIL_VERIFICATION: 'false' };
    noVerifierEnv.appCheck = null;
    const noVerifierApi = await startServer(noVerifierEnv);
    try {
      const res = await noVerifierApi.request('GET', '/consents/patient');
      assert.equal(res.status, 503);
      assert.equal(res.json.error.code, 'app_check_unavailable');
    } finally {
      await noVerifierApi.close();
    }
  });

  it('TASK I: requires exact HTTPS origins in production and rejects HTTP, wildcards, paths, query strings, and credentials', () => {
    const prodOrigins = resolveAllowedOrigins({
      NODE_ENV: 'production',
      ALLOWED_ORIGINS:
        'https://lifecare.example.org, http://lifecare.example.org, https://*.example.org, https://user:pass@lifecare.example.org, https://lifecare.example.org/path, https://lifecare.example.org?a=1, *, http://localhost:5173',
    });
    assert.deepEqual(prodOrigins, ['https://lifecare.example.org']);

    assert.equal(normalizeOrigin('https://lifecare.example.org', { requireHttps: true }), 'https://lifecare.example.org');
    assert.equal(normalizeOrigin('http://lifecare.example.org', { requireHttps: true }), null);
    assert.equal(normalizeOrigin('https://*.example.org', { requireHttps: true }), null);
    assert.equal(normalizeOrigin('https://lifecare.example.org/sub', { requireHttps: true }), null);

    // All-invalid non-empty production ALLOWED_ORIGINS fails closed to empty list.
    assert.deepEqual(
      resolveAllowedOrigins({
        NODE_ENV: 'production',
        ALLOWED_ORIGINS: 'http://bad.example, *, not-a-url',
      }),
      [],
    );

    // Local dev mode still allows loopback HTTP origins.
    const devOrigins = resolveAllowedOrigins({ FUNCTIONS_EMULATOR: 'true' });
    assert.equal(devOrigins.includes('http://localhost:5173'), true);
    assert.equal(devOrigins.includes('http://127.0.0.1:5173'), true);
  });
});

describe('Phase 5 Final Remediation — Distributed Rate Limit, Doctor Verification, Pagination & Reliability', () => {
  it('TASK B: Firestore rate-limit store hashes keys, shares state across instances, enforces 429 on all 5 added routes, and fails closed', async () => {
    const env = createFakeEnv();
    const sharedStore = createFirestoreRateLimitStore({
      db: env.db,
      FieldValue: env.FieldValue,
      Timestamp: env.Timestamp,
    });
    assert.equal(sharedStore.distributed, true);

    env.rateLimitStore = sharedStore;
    env.rateLimits = {
      DOCTOR_REGISTER: { windowMs: 60_000, maxRequests: 1 },
      DOCTOR_SELF_READ: { windowMs: 60_000, maxRequests: 1 },
      DOCTOR_PROFILE_WRITE: { windowMs: 60_000, maxRequests: 1 },
      DIRECTORY_READ: { windowMs: 60_000, maxRequests: 1 },
      CONSENT_WRITE: { windowMs: 60_000, maxRequests: 1 },
      CONSENT_READ: { windowMs: 60_000, maxRequests: 1 },
      RECORD_READ: { windowMs: 60_000, maxRequests: 1 },
      AUDIT_READ: { windowMs: 60_000, maxRequests: 1 },
      ADMIN_ACTION: { windowMs: 60_000, maxRequests: 1 },
    };

    env.addToken('tok-pat', { uid: 'pat-rl', email: 'patrl@lifecare.test', claims: { email_verified: true } });
    env.addToken('tok-doc', {
      uid: 'doc-rl',
      email: 'docrl@lifecare.test',
      claims: { role: ROLES.DOCTOR, doctorStatus: DOCTOR_STATUSES.VERIFIED, email_verified: true },
    });
    env.seedDoc(COLLECTIONS.DOCTORS, 'doc-rl', {
      uid: 'doc-rl',
      role: ROLES.DOCTOR,
      status: DOCTOR_STATUSES.VERIFIED,
      fullName: 'Dr. RL',
      phoneNumber: '+1-555-0100',
      specialization: 'GP',
      clinicName: 'Clinic',
    });

    const api = await startServer(env);
    try {
      for (const [method, path, token, body] of [
        ['GET', '/doctors/verified', 'tok-pat'],
        ['GET', '/doctors/me', 'tok-doc'],
        ['PATCH', '/doctors/me', 'tok-doc', { clinicName: 'New Clinic' }],
        ['GET', '/consents/patient', 'tok-pat'],
        ['GET', '/audit/me', 'tok-pat'],
      ]) {
        const first = await api.request(method, path, { token, body });
        assert.equal(first.status, 200, `Expected first ${method} ${path} to succeed`);
        const second = await api.request(method, path, { token, body });
        assert.equal(second.status, 429, `Expected second ${method} ${path} to return 429`);
        assert.ok(Number(second.headers.get('retry-after')) >= 1);
      }

      // Raw UID must NOT be used as the Firestore rateLimits doc ID.
      const hashedId = hashRateLimitKey('directory_read:pat-rl');
      const bucket = env.getDoc('rateLimits', hashedId);
      assert.ok(bucket, 'Expected hashed rateLimits bucket doc');
      assert.equal(env.getDoc('rateLimits', 'directory_read:pat-rl'), undefined);
      assert.equal(typeof bucket.expireAt?.toMillis, 'function');
    } finally {
      await api.close();
    }
  });

  it('TASK C: enforces email verification on PATCH /doctors/me, blocks rejected/suspended profile edits, and allows unverified consent revoke', async () => {
    const env = createFakeEnv();
    env.corsEnv = { NODE_ENV: 'production', REQUIRE_APP_CHECK: 'false' };
    env.addToken('tok-doc-unver', {
      uid: 'doc-v1',
      email: 'v1@lifecare.test',
      claims: { role: ROLES.DOCTOR, doctorStatus: DOCTOR_STATUSES.VERIFIED, email_verified: false },
    });
    env.addToken('tok-doc-rej', {
      uid: 'doc-rej',
      email: 'rej@lifecare.test',
      claims: { role: ROLES.DOCTOR, doctorStatus: DOCTOR_STATUSES.REJECTED, email_verified: true },
    });
    env.addToken('tok-doc-sus', {
      uid: 'doc-sus',
      email: 'sus@lifecare.test',
      claims: { role: ROLES.DOCTOR, doctorStatus: DOCTOR_STATUSES.SUSPENDED, email_verified: true },
    });
    env.addToken('tok-doc-ok', {
      uid: 'doc-ok',
      email: 'ok@lifecare.test',
      claims: { role: ROLES.DOCTOR, doctorStatus: DOCTOR_STATUSES.VERIFIED, email_verified: true },
    });
    env.addToken('tok-pat-unver', {
      uid: 'pat-unver',
      email: 'pu@lifecare.test',
      claims: { email_verified: false },
    });
    for (const [id, status] of [
      ['doc-v1', DOCTOR_STATUSES.VERIFIED],
      ['doc-rej', DOCTOR_STATUSES.REJECTED],
      ['doc-sus', DOCTOR_STATUSES.SUSPENDED],
      ['doc-ok', DOCTOR_STATUSES.VERIFIED],
    ]) {
      env.seedDoc(COLLECTIONS.DOCTORS, id, {
        uid: id,
        role: ROLES.DOCTOR,
        status,
        fullName: `Dr. ${id}`,
        phoneNumber: '+1-555-0100',
        specialization: 'GP',
        clinicName: 'Clinic',
      });
    }
    env.seedDoc(COLLECTIONS.PATIENT_CONSENTS, 'con-pu', {
      consentId: 'con-pu',
      patientUid: 'pat-unver',
      doctorUid: 'doc-ok',
      status: 'active',
      createdAt: new FakeTimestamp(env.now()),
      expiresAt: new FakeTimestamp(env.now() + 86_400_000),
      revokedAt: null,
    });

    const api = await startServer(env);
    try {
      const unver = await api.request('PATCH', '/doctors/me', {
        token: 'tok-doc-unver',
        body: { clinicName: 'Sneaky Edit' },
      });
      assert.equal(unver.status, 403);
      assert.equal(unver.json.error.code, 'email_not_verified');

      for (const tok of ['tok-doc-rej', 'tok-doc-sus']) {
        const res = await api.request('PATCH', '/doctors/me', {
          token: tok,
          body: { clinicName: 'Blocked Edit' },
        });
        assert.equal(res.status, 403);
        assert.equal(res.json.error.code, 'profile_update_forbidden');
      }

      const ok = await api.request('PATCH', '/doctors/me', {
        token: 'tok-doc-ok',
        body: { clinicName: 'Updated Clinic' },
      });
      assert.equal(ok.status, 200);
      assert.equal(env.getDoc(COLLECTIONS.DOCTOR_DIRECTORY, 'doc-ok').clinicName, 'Updated Clinic');

      const rev = await api.request('POST', '/consents/con-pu/revoke', {
        token: 'tok-pat-unver',
      });
      assert.equal(rev.status, 200);
    } finally {
      await api.close();
    }
  });

  it('TASK D: avoids empty intermediate pages on listAuthorizedPatients, orders records-scope globally across pages, and paginates verified doctors', async () => {
    const env = createFakeEnv();
    env.addToken('tok-doc', {
      uid: 'doc-p',
      email: 'dp@lifecare.test',
      claims: { role: ROLES.DOCTOR, doctorStatus: DOCTOR_STATUSES.VERIFIED },
    });
    env.addToken('tok-pat', { uid: 'pat-p', email: 'pp@lifecare.test' });
    env.seedDoc(COLLECTIONS.DOCTORS, 'doc-p', {
      uid: 'doc-p',
      role: ROLES.DOCTOR,
      status: DOCTOR_STATUSES.VERIFIED,
      fullName: 'Dr. Pag',
    });
    env.seedDoc(COLLECTIONS.USERS, 'pat-p', { patientId: 'LC-pat-p', fullName: 'Pat P' });

    // Seed 3 newer expired active-status consents + 1 missing-patient consent ahead of 2 valid ones.
    for (let i = 1; i <= 3; i += 1) {
      env.seedDoc(COLLECTIONS.PATIENT_CONSENTS, `con-exp-${i}`, {
        consentId: `con-exp-${i}`,
        patientUid: 'pat-p',
        doctorUid: 'doc-p',
        scopeType: 'categories',
        allowedCategories: ['Other'],
        status: 'active',
        createdAt: new FakeTimestamp(env.now() + (100 - i) * 1000),
        expiresAt: new FakeTimestamp(env.now() - 1000),
        revokedAt: null,
      });
    }
    env.seedDoc(COLLECTIONS.PATIENT_CONSENTS, 'con-missing-pat', {
      consentId: 'con-missing-pat',
      patientUid: 'ghost-uid',
      doctorUid: 'doc-p',
      scopeType: 'categories',
      allowedCategories: ['Other'],
      status: 'active',
      createdAt: new FakeTimestamp(env.now() + 90_000),
      expiresAt: new FakeTimestamp(env.now() + 86_400_000),
      revokedAt: null,
    });
    env.seedDoc(COLLECTIONS.PATIENT_CONSENTS, 'con-valid-1', {
      consentId: 'con-valid-1',
      patientUid: 'pat-p',
      doctorUid: 'doc-p',
      scopeType: 'categories',
      allowedCategories: ['Other'],
      status: 'active',
      createdAt: new FakeTimestamp(env.now() + 50_000),
      expiresAt: new FakeTimestamp(env.now() + 86_400_000),
      revokedAt: null,
    });
    env.seedDoc(COLLECTIONS.PATIENT_CONSENTS, 'con-valid-2', {
      consentId: 'con-valid-2',
      patientUid: 'pat-p',
      doctorUid: 'doc-p',
      scopeType: 'categories',
      allowedCategories: ['Other'],
      status: 'active',
      createdAt: new FakeTimestamp(env.now() + 40_000),
      expiresAt: new FakeTimestamp(env.now() + 86_400_000),
      revokedAt: null,
    });

    // Unsorted allowedRecordIds order for global createdAt desc test.
    env.seedDoc(COLLECTIONS.MEDICAL_RECORDS, 'r-old', {
      patientUid: 'pat-p',
      title: 'Old',
      category: 'Other',
      createdAt: new FakeTimestamp(Date.parse('2026-01-01T00:00:00Z')),
    });
    env.seedDoc(COLLECTIONS.MEDICAL_RECORDS, 'r-mid', {
      patientUid: 'pat-p',
      title: 'Mid',
      category: 'Other',
      createdAt: new FakeTimestamp(Date.parse('2026-06-01T00:00:00Z')),
    });
    env.seedDoc(COLLECTIONS.MEDICAL_RECORDS, 'r-new', {
      patientUid: 'pat-p',
      title: 'New',
      category: 'Other',
      createdAt: new FakeTimestamp(Date.parse('2026-12-01T00:00:00Z')),
    });
    env.seedDoc(COLLECTIONS.PATIENT_CONSENTS, 'con-rec-sort', {
      consentId: 'con-rec-sort',
      patientUid: 'pat-p',
      doctorUid: 'doc-p',
      scopeType: 'records',
      allowedCategories: [],
      allowedRecordIds: ['r-old', 'r-new', 'r-mid'],
      status: 'active',
      createdAt: new FakeTimestamp(env.now()),
      expiresAt: new FakeTimestamp(env.now() + 86_400_000),
      revokedAt: null,
    });

    env.seedDoc(COLLECTIONS.DOCTOR_DIRECTORY, 'dd-1', { doctorUid: 'dd-1', fullName: 'Dr. Alice', specialization: 'General', clinicName: 'A', status: 'verified' });
    env.seedDoc(COLLECTIONS.DOCTOR_DIRECTORY, 'dd-2', { doctorUid: 'dd-2', fullName: 'Dr. Bob', specialization: 'Cardiology', clinicName: 'B', status: 'verified' });
    env.seedDoc(COLLECTIONS.DOCTOR_DIRECTORY, 'dd-3', { doctorUid: 'dd-3', fullName: 'Dr. Cara', specialization: 'Cardiology', clinicName: 'C', status: 'verified' });

    const api = await startServer(env);
    try {
      // Must skip expired/missing consents instead of returning an empty page with hasMore=true.
      const p1 = await api.request('GET', '/doctor/patients?limit=1', { token: 'tok-doc' });
      assert.equal(p1.status, 200);
      assert.deepEqual(p1.json.patients.map((p) => p.consentId), ['con-valid-1']);
      assert.equal(p1.json.hasMore, true);

      const p2 = await api.request(`GET`, `/doctor/patients?limit=1&cursor=${p1.json.nextCursor}`, { token: 'tok-doc' });
      assert.equal(p2.status, 200);
      assert.deepEqual(p2.json.patients.map((p) => p.consentId), ['con-valid-2']);
      assert.equal(p2.json.hasMore, true);

      // records-scope globally sorted newest-first across pages.
      const rs1 = await api.request('GET', '/doctor/patients/pat-p/records?consentId=con-rec-sort&limit=2', { token: 'tok-doc' });
      assert.equal(rs1.status, 200);
      assert.deepEqual(rs1.json.records.map((r) => r.id), ['r-new', 'r-mid']);
      assert.equal(rs1.json.hasMore, true);

      const rs2 = await api.request(`GET`, `/doctor/patients/pat-p/records?consentId=con-rec-sort&limit=2&cursor=${rs1.json.nextCursor}`, { token: 'tok-doc' });
      assert.equal(rs2.status, 200);
      assert.deepEqual(rs2.json.records.map((r) => r.id), ['r-old']);
      assert.equal(rs2.json.hasMore, false);

      // Verified doctor directory search + cursor pagination.
      const d1 = await api.request('GET', '/doctors/verified?search=Cardiology&limit=1', { token: 'tok-pat' });
      assert.equal(d1.status, 200);
      assert.deepEqual(d1.json.doctors.map((d) => d.doctorUid), ['dd-2']);
      assert.equal(d1.json.hasMore, true);

      const d2 = await api.request(`GET`, `/doctors/verified?search=Cardiology&limit=1&cursor=${d1.json.nextCursor}`, { token: 'tok-pat' });
      assert.equal(d2.status, 200);
      assert.deepEqual(d2.json.doctors.map((d) => d.doctorUid), ['dd-3']);
      assert.equal(d2.json.hasMore, false);
    } finally {
      await api.close();
    }
  });

  it('TASK E: hosted cloud markers defeat leaked NODE_ENV=development across CORS, App Check, and Email Verification', () => {
    const leakedEnv = {
      K_SERVICE: 'lifecare-api',
      K_CONFIGURATION: 'lifecare-api',
      K_REVISION: 'lifecare-api-00001-abc',
      NODE_ENV: 'development',
      FUNCTIONS_EMULATOR: 'true',
      ALLOWED_ORIGINS: 'http://localhost:5173, https://lifecare.example.org',
    };
    assert.equal(isHostedCloudEnvironment(leakedEnv), true);
    assert.deepEqual(resolveAllowedOrigins(leakedEnv), ['https://lifecare.example.org']);
    assert.equal(isAppCheckRequired(leakedEnv), true);
    assert.equal(isEmailVerificationRequired(leakedEnv), true);

    const leakedWithoutEmulator = {
      FUNCTION_TARGET: 'api',
      NODE_ENV: 'development',
    };
    assert.equal(isHostedCloudEnvironment(leakedWithoutEmulator), true);
    assert.equal(isAppCheckRequired(leakedWithoutEmulator), true);
    assert.equal(isEmailVerificationRequired(leakedWithoutEmulator), true);

    // Local Firebase Functions emulator sets FUNCTION_TARGET, K_SERVICE, and
    // K_REVISION="1" alongside FUNCTIONS_EMULATOR="true" (never K_CONFIGURATION/GAE_ENV).
    const localEmulatorEnv = {
      K_SERVICE: 'api',
      K_REVISION: '1',
      FUNCTION_TARGET: 'api',
      FUNCTIONS_EMULATOR: 'true',
    };
    assert.equal(isHostedCloudEnvironment(localEmulatorEnv), false);
    assert.equal(isAppCheckRequired(localEmulatorEnv), false);
    assert.equal(isEmailVerificationRequired(localEmulatorEnv), false);
  });

  it('TASK E: handles post-commit Auth failures in registerDoctor (self-heal retry) and decideDoctorVerification (still revokes refresh tokens)', async () => {
    const env = createFakeEnv();
    env.addToken('tok-new-doc', { uid: 'doc-sync', email: 'sync@lifecare.test' });
    env.addToken('tok-adm', { uid: 'adm-s', email: 'adms@lifecare.test', claims: { role: ROLES.ADMIN, adminGen: 1 } });
    env.seedDoc(COLLECTIONS.ADMINS, 'adm-s', { uid: 'adm-s', status: 'active', generation: 1, activeGeneration: 1 });
    env.seedDoc(COLLECTIONS.DOCTORS, 'doc-sus-sync', {
      uid: 'doc-sus-sync',
      role: ROLES.DOCTOR,
      status: DOCTOR_STATUSES.VERIFIED,
      fullName: 'Dr. Sus Sync',
    });
    env.addToken('tok-doc-sus-sync', {
      uid: 'doc-sus-sync',
      email: 'ss@lifecare.test',
      claims: { role: ROLES.DOCTOR, doctorStatus: DOCTOR_STATUSES.VERIFIED },
    });

    const origSetClaims = env.auth.setCustomUserClaims.bind(env.auth);
    let failSetClaims = true;
    env.auth.setCustomUserClaims = async (uid, claims) => {
      if (failSetClaims) {
        throw new Error('Auth service down');
      }
      return origSetClaims(uid, claims);
    };

    const api = await startServer(env);
    try {
      const regBody = {
        fullName: 'Dr. Sync',
        phoneNumber: '+1-555-0142',
        registrationNumber: 'MC-SYNC-1',
        issuingCouncil: 'Council',
        specialization: 'GP',
        clinicName: 'Clinic',
      };
      const firstReg = await api.request('POST', '/doctors/register', {
        token: 'tok-new-doc',
        body: regBody,
      });
      assert.equal(firstReg.status, 503);
      assert.equal(firstReg.json.error.code, 'claim_sync_pending');
      assert.equal(env.getDoc(COLLECTIONS.DOCTORS, 'doc-sync').claimSyncPending, true);
      assert.equal(
        env.getAuditLogs().some((e) => e.eventType === 'AUTH_CLAIM_SYNC_FAILED'),
        true,
      );

      // Suspend decision fails claim update, yet MUST STILL revoke refresh tokens!
      const susRes = await api.request('POST', '/admin/doctors/doc-sus-sync/decision', {
        token: 'tok-adm',
        body: { decision: 'suspended', reason: 'License review' },
      });
      assert.equal(susRes.status, 503);
      assert.equal(susRes.json.error.code, 'reconciliation_required');
      assert.equal(env.revokedUids.includes('doc-sus-sync'), true);
      assert.equal(env.getDoc(COLLECTIONS.DOCTORS, 'doc-sus-sync').status, DOCTOR_STATUSES.SUSPENDED);
      assert.equal(env.getDoc(COLLECTIONS.DOCTORS, 'doc-sus-sync').claimSyncPending, true);

      // Recover Auth and retry registerDoctor -> self-heals claims (HTTP 200) without duplicating DOCTOR_REGISTERED.
      failSetClaims = false;
      const retryReg = await api.request('POST', '/doctors/register', {
        token: 'tok-new-doc',
        body: regBody,
      });
      assert.equal(retryReg.status, 200);
      assert.equal(retryReg.json.repaired, true);
      assert.equal(env.getClaims('doc-sync').role, ROLES.DOCTOR);
      assert.equal(env.getDoc(COLLECTIONS.DOCTORS, 'doc-sync').claimSyncPending, false);
      assert.equal(
        env.getAuditLogs().filter((e) => e.eventType === 'DOCTOR_REGISTERED').length,
        1,
      );
    } finally {
      await api.close();
    }
  });

  it('TASK E: bootstrapAdmin emits failure audit on mid-step getUser error and cleans up leftover adminGen on revoke', async () => {
    const quietLogger = { log: () => {} };
    const docs = new Map();
    const audits = [];
    const auth = {
      calls: 0,
      async getUser(uid) {
        this.calls += 1;
        if (this.calls === 2) {
          throw new Error('Auth lookup transient outage');
        }
        return { uid, disabled: false, customClaims: {} };
      },
      async setCustomUserClaims() {},
      async revokeRefreshTokens() {},
    };
    const db = {
      collection(name) {
        return {
          doc(id) {
            const key = `${name}/${id}`;
            return {
              key,
              name,
              id,
              async get() {
                const d = docs.get(key);
                return { exists: d !== undefined, data: () => (d ? { ...d } : undefined) };
              },
              async set(data, options) {
                if (name === COLLECTIONS.AUDIT_LOGS) audits.push(data);
                docs.set(key, options?.merge && docs.has(key) ? { ...docs.get(key), ...data } : { ...data });
              },
            };
          },
        };
      },
      async runTransaction(fn) {
        const pending = [];
        const tx = {
          async get(ref) {
            return ref.get();
          },
          set(ref, data, options) {
            pending.push(() => ref.set(data, options));
          },
        };
        const out = await fn(tx);
        for (const w of pending) await w();
        return out;
      },
    };
    const FieldValue = { serverTimestamp: () => 'TS' };

    await assert.rejects(
      () => runAdminBootstrap({ auth, db, FieldValue, uid: 'adm-mid', confirmed: true, logger: quietLogger }),
      /Auth lookup transient outage/,
    );
    assert.equal(docs.get(`${COLLECTIONS.ADMINS}/adm-mid`).status, 'failed');
    assert.ok(docs.get(`${COLLECTIONS.ADMINS}/adm-mid`).lock);
    assert.equal(audits.some((e) => e.eventType === 'ADMIN_BOOTSTRAP_FAILED' && e.failureStage === 'pre_claim_check'), true);

    // Revoke cleans up leftover adminGen even when role !== 'admin'.
    const state = { claims: { adminGen: 2, team: 'sec' } };
    const cleanAuth = {
      async getUser(uid) {
        return { uid, disabled: false, customClaims: { ...state.claims } };
      },
      async setCustomUserClaims(_uid, claims) {
        state.claims = { ...claims };
      },
      async revokeRefreshTokens() {},
    };
    docs.set(`${COLLECTIONS.ADMINS}/adm-leftover`, {
      uid: 'adm-leftover',
      status: 'revoked',
      generation: 2,
      activeGeneration: null,
      lock: null,
    });
    const revRes = await runAdminBootstrap({
      auth: cleanAuth,
      db,
      FieldValue,
      uid: 'adm-leftover',
      confirmed: true,
      revoke: true,
      logger: quietLogger,
    });
    assert.equal(revRes.status, 'revoked');
    assert.deepEqual(state.claims, { team: 'sec' });
  });
});

describe('Phase 5 Audit Findings Remediation (Tasks 1–5)', () => {
  it('TASK 1: recovers pending doctor claim sync & token revocation idempotently via POST /admin/doctors/:uid/sync-auth', async () => {
    const env = createFakeEnv();
    env.addToken('tok-admin', {
      uid: 'adm-rec',
      email: 'admrec@lifecare.test',
      claims: { role: ROLES.ADMIN, adminGen: 1, email_verified: true },
    });
    env.addToken('tok-pat', { uid: 'pat-rec', email: 'patrec@lifecare.test' });
    env.seedDoc(COLLECTIONS.ADMINS, 'adm-rec', {
      uid: 'adm-rec',
      status: 'active',
      generation: 1,
      activeGeneration: 1,
    });
    env.addToken('tok-doc-stuck', {
      uid: 'doc-stuck',
      email: 'stuck@lifecare.test',
      claims: { role: ROLES.DOCTOR, doctorStatus: DOCTOR_STATUSES.VERIFIED, team: 'cardio' },
    });
    env.seedDoc(COLLECTIONS.DOCTORS, 'doc-stuck', {
      uid: 'doc-stuck',
      role: ROLES.DOCTOR,
      status: DOCTOR_STATUSES.SUSPENDED,
      fullName: 'Dr. Stuck',
      email: 'stuck@lifecare.test',
      claimSyncPending: true,
      tokenRevokePending: true,
      reconciliationRequired: true,
      failureStage: 'set_custom_claims,revoke_refresh_tokens',
      createdAt: new FakeTimestamp(env.now()),
    });

    const api = await startServer(env);
    try {
      // Non-admin denied.
      assert.equal(
        (await api.request('POST', '/admin/doctors/doc-stuck/sync-auth', { token: 'tok-pat' })).status,
        403,
      );

      // Admin queue exposes reconciliation flags.
      const queue = await api.request('GET', '/admin/verification-requests?status=suspended', {
        token: 'tok-admin',
      });
      assert.equal(queue.status, 200);
      assert.equal(queue.json.doctors[0].reconciliationRequired, true);
      assert.equal(queue.json.doctors[0].claimSyncPending, true);
      assert.equal(queue.json.doctors[0].tokenRevokePending, true);

      // First sync recovers claims (preserving unrelated 'team') + revokes tokens + clears flags.
      const recovered = await api.request('POST', '/admin/doctors/doc-stuck/sync-auth', {
        token: 'tok-admin',
      });
      assert.equal(recovered.status, 200);
      assert.equal(recovered.json.synced.claimUpdated, true);
      assert.equal(recovered.json.synced.tokensRevoked, true);
      assert.equal(recovered.json.doctor.reconciliationRequired, false);
      assert.equal(recovered.json.doctor.claimSyncPending, false);
      assert.equal(recovered.json.doctor.tokenRevokePending, false);
      assert.deepEqual(env.getClaims('doc-stuck'), {
        role: ROLES.DOCTOR,
        doctorStatus: DOCTOR_STATUSES.SUSPENDED,
        team: 'cardio',
      });
      assert.equal(env.revokedUids.includes('doc-stuck'), true);
      assert.equal(
        env.getAuditLogs().some((e) => e.eventType === 'AUTH_CLAIM_SYNC_RECOVERED'),
        true,
      );

      // Failure during retry keeps flags pending and returns 503.
      env.seedDoc(COLLECTIONS.DOCTORS, 'doc-fail', {
        uid: 'doc-fail',
        role: ROLES.DOCTOR,
        status: DOCTOR_STATUSES.SUSPENDED,
        fullName: 'Dr. Fail',
        claimSyncPending: false,
        tokenRevokePending: true,
        reconciliationRequired: true,
        createdAt: new FakeTimestamp(env.now()),
      });
      env.addToken('tok-doc-fail', {
        uid: 'doc-fail',
        email: 'fail@lifecare.test',
        claims: { role: ROLES.DOCTOR, doctorStatus: DOCTOR_STATUSES.SUSPENDED },
      });
      const origRevoke = env.auth.revokeRefreshTokens.bind(env.auth);
      env.auth.revokeRefreshTokens = async () => {
        throw new Error('Auth outage');
      };
      const failRes = await api.request('POST', '/admin/doctors/doc-fail/sync-auth', {
        token: 'tok-admin',
      });
      assert.equal(failRes.status, 503);
      assert.equal(env.getDoc(COLLECTIONS.DOCTORS, 'doc-fail').tokenRevokePending, true);
      env.auth.revokeRefreshTokens = origRevoke;
    } finally {
      await api.close();
    }
  });

  it('TASK 2: clamps negative rate-limit counters and sets Retry-After on transaction ABORTED contention', async () => {
    const env = createFakeEnv();
    const store = createFirestoreRateLimitStore({
      db: env.db,
      FieldValue: env.FieldValue,
      Timestamp: env.Timestamp,
    });
    const key = 'directory_read:pat-neg';
    env.seedDoc('rateLimits', hashRateLimitKey(key), {
      keyHash: hashRateLimitKey(key),
      count: -10,
      resetAtMs: env.now() + 60_000,
    });
    const res = await store.consume({
      key,
      windowMs: 60_000,
      maxRequests: 2,
      nowMs: env.now(),
    });
    assert.equal(res.allowed, true);
    assert.equal(res.remaining, 1);

    // Transaction ABORTED contention fails closed with 503 + Retry-After: 1.
    const contentionEnv = createFakeEnv();
    contentionEnv.rateLimitStore = {
      async consume() {
        const err = new Error('Transaction aborted due to contention');
        err.code = 10;
        throw err;
      },
    };
    contentionEnv.addToken('tok-pat', { uid: 'pat-c', email: 'c@lifecare.test' });
    const api = await startServer(contentionEnv);
    try {
      const r = await api.request('GET', '/consents/patient', { token: 'tok-pat' });
      assert.equal(r.status, 503);
      assert.equal(r.json.error.code, 'rate_limit_unavailable');
      assert.equal(r.headers.get('retry-after'), '1');
    } finally {
      await api.close();
    }
  });

  it('TASK 3: higher scan floor avoids empty page across 15 consecutive expired consents with limit=1', async () => {
    const env = createFakeEnv();
    env.addToken('tok-doc', {
      uid: 'doc-scan',
      email: 'scan@lifecare.test',
      claims: { role: ROLES.DOCTOR, doctorStatus: DOCTOR_STATUSES.VERIFIED },
    });
    env.seedDoc(COLLECTIONS.DOCTORS, 'doc-scan', {
      uid: 'doc-scan',
      role: ROLES.DOCTOR,
      status: DOCTOR_STATUSES.VERIFIED,
      fullName: 'Dr. Scan',
    });
    env.seedDoc(COLLECTIONS.USERS, 'pat-s', { patientId: 'LC-pat-s', fullName: 'Pat Scan' });
    for (let i = 0; i < 15; i += 1) {
      env.seedDoc(COLLECTIONS.PATIENT_CONSENTS, `con-old-${i}`, {
        consentId: `con-old-${i}`,
        patientUid: 'pat-s',
        doctorUid: 'doc-scan',
        scopeType: 'categories',
        allowedCategories: ['Other'],
        status: 'active',
        createdAt: new FakeTimestamp(env.now() + (100 - i) * 1000),
        expiresAt: new FakeTimestamp(env.now() - 1000),
        revokedAt: null,
      });
    }
    env.seedDoc(COLLECTIONS.PATIENT_CONSENTS, 'con-good-16', {
      consentId: 'con-good-16',
      patientUid: 'pat-s',
      doctorUid: 'doc-scan',
      scopeType: 'categories',
      allowedCategories: ['Other'],
      status: 'active',
      createdAt: new FakeTimestamp(env.now() + 1000),
      expiresAt: new FakeTimestamp(env.now() + 86_400_000),
      revokedAt: null,
    });

    const api = await startServer(env);
    try {
      const p1 = await api.request('GET', '/doctor/patients?limit=1', { token: 'tok-doc' });
      assert.equal(p1.status, 200);
      assert.deepEqual(p1.json.patients.map((p) => p.consentId), ['con-good-16']);
      assert.equal(p1.json.hasMore, false);
    } finally {
      await api.close();
    }
  });

  it('TASK 4: warns when App Check or email verification is disabled or ALLOWED_ORIGINS unset in hosted cloud env', () => {
    const warnings = [];
    logCloudSecurityOverrideWarnings(
      {
        K_CONFIGURATION: 'lifecare-api',
        REQUIRE_APP_CHECK: 'false',
        REQUIRE_EMAIL_VERIFICATION: 'false',
        ALLOWED_ORIGINS: '',
      },
      { warn: (msg) => warnings.push(msg) },
    );
    assert.equal(warnings.length, 3);
    assert.match(warnings[0], /REQUIRE_APP_CHECK=false/);
    assert.match(warnings[1], /REQUIRE_EMAIL_VERIFICATION=false/);
    assert.match(warnings[2], /ALLOWED_ORIGINS/);

    const localWarnings = [];
    logCloudSecurityOverrideWarnings(
      { FUNCTIONS_EMULATOR: 'true', REQUIRE_APP_CHECK: 'false' },
      { warn: (msg) => localWarnings.push(msg) },
    );
    assert.equal(localWarnings.length, 0);
  });

  it('TASK 5: keeps pending doctorVerificationRequests snapshot consistent on PATCH /doctors/me without touching reviewed requests', async () => {
    const env = createFakeEnv();
    env.addToken('tok-doc-pend', {
      uid: 'doc-p-sync',
      email: 'ps@lifecare.test',
      claims: { role: ROLES.DOCTOR, doctorStatus: DOCTOR_STATUSES.PENDING, email_verified: true },
    });
    env.seedDoc(COLLECTIONS.DOCTORS, 'doc-p-sync', {
      uid: 'doc-p-sync',
      role: ROLES.DOCTOR,
      status: DOCTOR_STATUSES.PENDING,
      fullName: 'Dr. Pend Sync',
      phoneNumber: '+1-555-0100',
      specialization: 'General',
      clinicName: 'Old Clinic',
      latestRequestId: 'req-pend-1',
    });
    env.seedDoc(COLLECTIONS.VERIFICATION_REQUESTS, 'req-pend-1', {
      requestId: 'req-pend-1',
      doctorUid: 'doc-p-sync',
      status: DOCTOR_STATUSES.PENDING,
      specialization: 'General',
      clinicName: 'Old Clinic',
    });

    const api = await startServer(env);
    try {
      const res = await api.request('PATCH', '/doctors/me', {
        token: 'tok-doc-pend',
        body: { specialization: 'Cardiology', clinicName: 'New Heart Clinic' },
      });
      assert.equal(res.status, 200);
      assert.equal(env.getDoc(COLLECTIONS.DOCTORS, 'doc-p-sync').clinicName, 'New Heart Clinic');
      assert.equal(env.getDoc(COLLECTIONS.VERIFICATION_REQUESTS, 'req-pend-1').clinicName, 'New Heart Clinic');
      assert.equal(env.getDoc(COLLECTIONS.VERIFICATION_REQUESTS, 'req-pend-1').specialization, 'Cardiology');
      assert.equal(env.getDoc(COLLECTIONS.DOCTOR_DIRECTORY, 'doc-p-sync'), undefined);

      // Previously reviewed (rejected) request snapshot must never be mutated.
      env.seedDoc(COLLECTIONS.VERIFICATION_REQUESTS, 'req-pend-1', {
        requestId: 'req-pend-1',
        doctorUid: 'doc-p-sync',
        status: DOCTOR_STATUSES.REJECTED,
        specialization: 'Archived',
        clinicName: 'Archived Clinic',
      });
      await api.request('PATCH', '/doctors/me', {
        token: 'tok-doc-pend',
        body: { clinicName: 'Another Clinic' },
      });
      assert.equal(env.getDoc(COLLECTIONS.VERIFICATION_REQUESTS, 'req-pend-1').clinicName, 'Archived Clinic');
    } finally {
      await api.close();
    }
  });
});

describe('Phase 5 Finalization Audit Fixes (M-1–M-3, L-1–L-8)', () => {
  it('M-1: suspended -> verified where setCustomUserClaims fails preserves pre-existing tokenRevokePending', async () => {
    const env = createFakeEnv();
    env.addToken('tok-admin', {
      uid: 'adm-m1',
      email: 'admm1@lifecare.test',
      claims: { role: ROLES.ADMIN, adminGen: 1, email_verified: true },
    });
    env.seedDoc(COLLECTIONS.ADMINS, 'adm-m1', {
      uid: 'adm-m1',
      status: 'active',
      generation: 1,
      activeGeneration: 1,
    });
    env.addToken('tok-doc-m1', {
      uid: 'doc-m1',
      email: 'm1@lifecare.test',
      claims: { role: ROLES.DOCTOR, doctorStatus: DOCTOR_STATUSES.VERIFIED },
    });
    env.seedDoc(COLLECTIONS.DOCTORS, 'doc-m1', {
      uid: 'doc-m1',
      role: ROLES.DOCTOR,
      status: DOCTOR_STATUSES.SUSPENDED,
      fullName: 'Dr. M1',
      email: 'm1@lifecare.test',
      authSyncVersion: 2,
      claimSyncPending: true,
      tokenRevokePending: true,
      reconciliationRequired: true,
      failureStage: 'set_custom_claims,revoke_refresh_tokens',
      createdAt: new FakeTimestamp(env.now()),
    });

    const origSet = env.auth.setCustomUserClaims.bind(env.auth);
    env.auth.setCustomUserClaims = async () => {
      throw new Error('Auth claim write failed');
    };

    const api = await startServer(env);
    try {
      const res = await api.request('POST', '/admin/doctors/doc-m1/decision', {
        token: 'tok-admin',
        body: {
          decision: 'verified',
          verificationMethod: 'official_council_portal',
          evidenceReference: 'COUNCIL-M1-2026',
        },
      });
      assert.equal(res.status, 503);
      const updated = env.getDoc(COLLECTIONS.DOCTORS, 'doc-m1');
      assert.equal(updated.status, DOCTOR_STATUSES.VERIFIED);
      assert.equal(updated.claimSyncPending, true);
      assert.equal(updated.tokenRevokePending, true);
      assert.equal(updated.reconciliationRequired, true);
      assert.match(updated.failureStage, /set_custom_claims/);
      assert.match(updated.failureStage, /revoke_refresh_tokens/);
    } finally {
      env.auth.setCustomUserClaims = origSet;
      await api.close();
    }
  });

  it('M-2 & M-3: syncDoctorAuthState skips stale claim writes and never emits AUTH_CLAIM_SYNC_RECOVERED on authSyncVersion race', async () => {
    const env = createFakeEnv();
    env.addToken('tok-admin', {
      uid: 'adm-m2',
      email: 'admm2@lifecare.test',
      claims: { role: ROLES.ADMIN, adminGen: 1, email_verified: true },
    });
    env.seedDoc(COLLECTIONS.ADMINS, 'adm-m2', {
      uid: 'adm-m2',
      status: 'active',
      generation: 1,
      activeGeneration: 1,
    });
    env.addToken('tok-doc-m2', {
      uid: 'doc-m2',
      email: 'm2@lifecare.test',
      claims: { role: ROLES.DOCTOR, doctorStatus: DOCTOR_STATUSES.PENDING },
    });
    env.seedDoc(COLLECTIONS.DOCTORS, 'doc-m2', {
      uid: 'doc-m2',
      role: ROLES.DOCTOR,
      status: DOCTOR_STATUSES.VERIFIED,
      fullName: 'Dr. M2',
      authSyncVersion: 3,
      claimSyncPending: true,
      tokenRevokePending: false,
      reconciliationRequired: true,
      failureStage: 'set_custom_claims',
      createdAt: new FakeTimestamp(env.now()),
    });

    const origGetUser = env.auth.getUser.bind(env.auth);
    let bumped = false;
    env.auth.getUser = async (uid) => {
      const user = await origGetUser(uid);
      if (uid === 'doc-m2' && !bumped) {
        bumped = true;
        // Simulate concurrent transition bumping authSyncVersion while getUser was in flight.
        env.seedDoc(COLLECTIONS.DOCTORS, 'doc-m2', {
          ...env.getDoc(COLLECTIONS.DOCTORS, 'doc-m2'),
          status: DOCTOR_STATUSES.SUSPENDED,
          authSyncVersion: 4,
          claimSyncPending: true,
          tokenRevokePending: true,
          reconciliationRequired: true,
          failureStage: 'set_custom_claims,revoke_refresh_tokens',
        });
      }
      return user;
    };

    const api = await startServer(env);
    try {
      const res = await api.request('POST', '/admin/doctors/doc-m2/sync-auth', {
        token: 'tok-admin',
      });
      assert.equal(res.status, 200);
      assert.equal(res.json.synced.skippedStaleClaim, true);
      assert.equal(res.json.synced.claimUpdated, false);
      assert.equal(res.json.synced.tokensRevoked, false);
      assert.equal(res.json.synced.alreadySynced, false);
      // Newer flags and claims must not be overwritten or falsely reported recovered.
      const latest = env.getDoc(COLLECTIONS.DOCTORS, 'doc-m2');
      assert.equal(latest.status, DOCTOR_STATUSES.SUSPENDED);
      assert.equal(latest.authSyncVersion, 4);
      assert.equal(latest.tokenRevokePending, true);
      assert.equal(latest.reconciliationRequired, true);
      assert.equal(env.getClaims('doc-m2').doctorStatus, DOCTOR_STATUSES.PENDING);
      assert.equal(
        env.getAuditLogs().some((e) => e.eventType === 'AUTH_CLAIM_SYNC_RECOVERED'),
        false,
      );
    } finally {
      env.auth.getUser = origGetUser;
      await api.close();
    }
  });

  it('L-1: registerDoctor retry and decideDoctorVerification emit AUTH_CLAIM_SYNC_RECOVERED when clearing prior flags', async () => {
    const env = createFakeEnv();
    env.addToken('tok-doc-l1', {
      uid: 'doc-l1',
      email: 'l1@lifecare.test',
      claims: { email_verified: true },
    });
    env.seedDoc(COLLECTIONS.DOCTORS, 'doc-l1', {
      uid: 'doc-l1',
      role: ROLES.DOCTOR,
      status: DOCTOR_STATUSES.PENDING,
      fullName: 'Dr. L1',
      email: 'l1@lifecare.test',
      latestRequestId: 'req-l1',
      authSyncVersion: 1,
      claimSyncPending: true,
      tokenRevokePending: false,
      reconciliationRequired: true,
      failureStage: 'set_custom_claims',
      createdAt: new FakeTimestamp(env.now()),
    });
    env.addToken('tok-admin-l1', {
      uid: 'adm-l1',
      email: 'adml1@lifecare.test',
      claims: { role: ROLES.ADMIN, adminGen: 1, email_verified: true },
    });
    env.seedDoc(COLLECTIONS.ADMINS, 'adm-l1', {
      uid: 'adm-l1',
      status: 'active',
      generation: 1,
      activeGeneration: 1,
    });
    env.addToken('tok-doc-l1b', {
      uid: 'doc-l1b',
      email: 'l1b@lifecare.test',
      claims: { role: ROLES.DOCTOR, doctorStatus: DOCTOR_STATUSES.PENDING },
    });
    env.seedDoc(COLLECTIONS.DOCTORS, 'doc-l1b', {
      uid: 'doc-l1b',
      role: ROLES.DOCTOR,
      status: DOCTOR_STATUSES.PENDING,
      fullName: 'Dr. L1B',
      email: 'l1b@lifecare.test',
      authSyncVersion: 1,
      claimSyncPending: true,
      tokenRevokePending: false,
      reconciliationRequired: true,
      failureStage: 'set_custom_claims',
      createdAt: new FakeTimestamp(env.now()),
    });

    const api = await startServer(env);
    try {
      const retryRes = await api.request('POST', '/doctors/register', {
        token: 'tok-doc-l1',
        body: {
          fullName: 'Dr. L1',
          phoneNumber: '+1-555-0100',
          registrationNumber: 'MC-L1-001',
          issuingCouncil: 'State Medical Council',
          specialization: 'Internal Medicine',
          clinicName: 'Metro Hospital',
        },
      });
      assert.equal(retryRes.status, 200);
      assert.equal(env.getDoc(COLLECTIONS.DOCTORS, 'doc-l1').claimSyncPending, false);
      assert.equal(
        env.getAuditLogs().some(
          (e) =>
            e.eventType === 'AUTH_CLAIM_SYNC_RECOVERED' &&
            e.doctorUid === 'doc-l1',
        ),
        true,
      );

      const decideRes = await api.request('POST', '/admin/doctors/doc-l1b/decision', {
        token: 'tok-admin-l1',
        body: {
          decision: 'verified',
          verificationMethod: 'official_council_portal',
          evidenceReference: 'COUNCIL-L1B-2026',
        },
      });
      assert.equal(decideRes.status, 200);
      assert.equal(env.getDoc(COLLECTIONS.DOCTORS, 'doc-l1b').claimSyncPending, false);
      assert.equal(
        env.getAuditLogs().some(
          (e) =>
            e.eventType === 'AUTH_CLAIM_SYNC_RECOVERED' &&
            e.doctorUid === 'doc-l1b',
        ),
        true,
      );
    } finally {
      await api.close();
    }
  });

  it('L-2: separates consent_revoke from consent_write and admin_read from admin_action rate-limit buckets', async () => {
    const env = createFakeEnv();
    env.addToken('tok-pat-l2', {
      uid: 'pat-l2',
      email: 'patl2@lifecare.test',
      claims: { email_verified: true },
    });
    env.seedDoc(COLLECTIONS.USERS, 'pat-l2', { patientId: 'LC-pat-l2', fullName: 'Pat L2' });
    env.seedDoc(COLLECTIONS.PATIENT_CONSENTS, 'con-l2', {
      consentId: 'con-l2',
      patientUid: 'pat-l2',
      doctorUid: 'doc-l2',
      status: 'active',
      scopeType: 'categories',
      allowedCategories: ['Other'],
      createdAt: new FakeTimestamp(env.now()),
      expiresAt: new FakeTimestamp(env.now() + 86_400_000),
      revokedAt: null,
    });
    env.addToken('tok-admin-l2', {
      uid: 'adm-l2',
      email: 'adml2@lifecare.test',
      claims: { role: ROLES.ADMIN, adminGen: 1, email_verified: true },
    });
    env.seedDoc(COLLECTIONS.ADMINS, 'adm-l2', {
      uid: 'adm-l2',
      status: 'active',
      generation: 1,
      activeGeneration: 1,
    });
    env.addToken('tok-doc-l2', {
      uid: 'doc-l2',
      email: 'docl2@lifecare.test',
      claims: { role: ROLES.DOCTOR, doctorStatus: DOCTOR_STATUSES.VERIFIED },
    });
    env.seedDoc(COLLECTIONS.DOCTORS, 'doc-l2', {
      uid: 'doc-l2',
      role: ROLES.DOCTOR,
      status: DOCTOR_STATUSES.VERIFIED,
      fullName: 'Dr. L2',
      createdAt: new FakeTimestamp(env.now()),
    });

    env.rateLimitStore = createInMemoryRateLimitStore();
    env.rateLimits = {
      CONSENT_WRITE: { windowMs: 60_000, maxRequests: 1 },
      CONSENT_REVOKE: { windowMs: 60_000, maxRequests: 5 },
      ADMIN_READ: { windowMs: 60_000, maxRequests: 1 },
      ADMIN_ACTION: { windowMs: 60_000, maxRequests: 5 },
    };
    const api = await startServer(env);
    try {
      // Exhaust CONSENT_WRITE.
      await api.request('POST', '/consents', {
        token: 'tok-pat-l2',
        body: {
          doctorUid: 'doc-l2',
          scopeType: 'categories',
          allowedCategories: ['Other'],
          expiresAt: new Date(env.now() + 86_400_000).toISOString(),
        },
      });
      const blockedWrite = await api.request('POST', '/consents', {
        token: 'tok-pat-l2',
        body: {
          doctorUid: 'doc-l2',
          scopeType: 'categories',
          allowedCategories: ['Other'],
          expiresAt: new Date(env.now() + 86_400_000).toISOString(),
        },
      });
      assert.equal(blockedWrite.status, 429);

      // Revoke MUST still succeed immediately under its own bucket.
      const revokeRes = await api.request('POST', '/consents/con-l2/revoke', {
        token: 'tok-pat-l2',
      });
      assert.equal(revokeRes.status, 200);

      // Exhaust ADMIN_READ; sync-auth (ADMIN_ACTION) MUST still succeed.
      assert.equal(
        (await api.request('GET', '/admin/audit-logs', { token: 'tok-admin-l2' })).status,
        200,
      );
      assert.equal(
        (await api.request('GET', '/admin/audit-logs', { token: 'tok-admin-l2' })).status,
        429,
      );
      const syncRes = await api.request('POST', '/admin/doctors/doc-l2/sync-auth', {
        token: 'tok-admin-l2',
      });
      assert.equal(syncRes.status, 200);
    } finally {
      await api.close();
    }
  });

  it('L-3 & L-4: createRateLimiter fails closed (503) in hosted cloud without store and rejects invalid limits', async () => {
    assert.throws(
      () =>
        createRateLimiter({
          store: null,
          bucketName: 'bad_window',
          windowMs: 0,
          maxRequests: 10,
        }),
      /windowMs/,
    );
    assert.throws(
      () =>
        createRateLimiter({
          store: null,
          bucketName: 'bad_max',
          windowMs: 1000,
          maxRequests: 0,
        }),
      /maxRequests/,
    );

    const hostedLimiter = createRateLimiter({
      store: null,
      bucketName: 'hosted_missing_store',
      windowMs: 60_000,
      maxRequests: 5,
      env: { K_CONFIGURATION: 'lifecare-api' },
    });
    const nextErr = await new Promise((resolve) => {
      hostedLimiter({}, { set() {} }, (err) => resolve(err));
    });
    assert.equal(nextErr?.status, 503);
    assert.equal(nextErr?.code, 'rate_limit_unavailable');
  });

  it('L-6: repeating sync-auth on already-synced suspended doctor is idempotent with no extra revoke or audit log', async () => {
    const env = createFakeEnv();
    env.addToken('tok-admin-l6', {
      uid: 'adm-l6',
      email: 'adml6@lifecare.test',
      claims: { role: ROLES.ADMIN, adminGen: 1, email_verified: true },
    });
    env.seedDoc(COLLECTIONS.ADMINS, 'adm-l6', {
      uid: 'adm-l6',
      status: 'active',
      generation: 1,
      activeGeneration: 1,
    });
    env.addToken('tok-doc-l6', {
      uid: 'doc-l6',
      email: 'docl6@lifecare.test',
      claims: { role: ROLES.DOCTOR, doctorStatus: DOCTOR_STATUSES.SUSPENDED },
    });
    env.seedDoc(COLLECTIONS.DOCTORS, 'doc-l6', {
      uid: 'doc-l6',
      role: ROLES.DOCTOR,
      status: DOCTOR_STATUSES.SUSPENDED,
      fullName: 'Dr. L6',
      claimSyncPending: false,
      tokenRevokePending: false,
      reconciliationRequired: false,
      createdAt: new FakeTimestamp(env.now()),
    });

    const api = await startServer(env);
    try {
      const res = await api.request('POST', '/admin/doctors/doc-l6/sync-auth', {
        token: 'tok-admin-l6',
      });
      assert.equal(res.status, 200);
      assert.equal(res.json.synced.alreadySynced, true);
      assert.equal(res.json.synced.claimUpdated, false);
      assert.equal(res.json.synced.tokensRevoked, false);
      assert.equal(env.revokedUids.includes('doc-l6'), false);
      assert.equal(env.getAuditLogs().length, 0);
    } finally {
      await api.close();
    }
  });

  it('L-8: malformed doctorDirectory entries missing text fields do not crash search', async () => {
    const env = createFakeEnv();
    env.addToken('tok-pat-l8', { uid: 'pat-l8', email: 'patl8@lifecare.test' });
    env.seedDoc(COLLECTIONS.DOCTOR_DIRECTORY, 'doc-malformed', {
      doctorUid: 'doc-malformed',
      fullName: null,
      specialization: 123,
      clinicName: undefined,
      issuingCouncil: {},
      status: DOCTOR_STATUSES.VERIFIED,
    });
    env.seedDoc(COLLECTIONS.DOCTOR_DIRECTORY, 'doc-good', {
      doctorUid: 'doc-good',
      fullName: 'Dr. Searchable',
      specialization: 'Cardiology',
      clinicName: 'Heart Center',
      issuingCouncil: 'State Council',
      status: DOCTOR_STATUSES.VERIFIED,
    });

    const api = await startServer(env);
    try {
      const res = await api.request('GET', '/doctors/verified?search=cardio', {
        token: 'tok-pat-l8',
      });
      assert.equal(res.status, 200);
      assert.deepEqual(
        res.json.doctors.map((d) => d.doctorUid),
        ['doc-good'],
      );
    } finally {
      await api.close();
    }
  });

  it('env.js: detects GAE_ENV as hosted cloud and logs startup warnings through createApiApp', () => {
    assert.equal(isHostedCloudEnvironment({ GAE_ENV: 'standard', FUNCTIONS_EMULATOR: 'true' }), true);
    assert.equal(isHostedCloudEnvironment({ FUNCTIONS_EMULATOR: 'true', K_SERVICE: 'api', K_REVISION: '1' }), false);

    const warnings = [];
    const origWarn = console.warn;
    console.warn = (msg) => warnings.push(msg);
    try {
      const env = createFakeEnv();
      createApiApp({
        auth: env.auth,
        db: env.db,
        FieldValue: env.FieldValue,
        Timestamp: env.Timestamp,
        corsEnv: { K_CONFIGURATION: 'lifecare-api', REQUIRE_APP_CHECK: 'false', ALLOWED_ORIGINS: '' },
      });
    } finally {
      console.warn = origWarn;
    }
    assert.equal(warnings.some((w) => /REQUIRE_APP_CHECK=false/.test(w)), true);
    assert.equal(warnings.some((w) => /ALLOWED_ORIGINS/.test(w)), true);
  });

  it('M-2: resolveCliProjectId requires both emulator hosts or explicit project ID and rejects partial/whitespace config', () => {
    // Both emulators set -> safe local fallback.
    const both = resolveCliProjectId({
      FIREBASE_AUTH_EMULATOR_HOST: '127.0.0.1:9099',
      FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080',
    });
    assert.equal(both.error, null);
    assert.equal(both.projectId, 'lifecare-b546d');
    assert.equal(both.isEmulator, true);

    // Partial configs must fail loudly and never fall back to production.
    assert.match(
      resolveCliProjectId({ FIREBASE_AUTH_EMULATOR_HOST: '127.0.0.1:9099' }).error,
      /Partial emulator configuration/,
    );
    assert.match(
      resolveCliProjectId({ FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080' }).error,
      /Partial emulator configuration/,
    );
    assert.match(
      resolveCliProjectId({
        FIREBASE_AUTH_EMULATOR_HOST: '   ',
        FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080',
      }).error,
      /empty or whitespace-only/,
    );
    assert.match(
      resolveCliProjectId({
        FIREBASE_AUTH_EMULATOR_HOST: '127.0.0.1:9099',
        FIRESTORE_EMULATOR_HOST: '   ',
      }).error,
      /empty or whitespace-only/,
    );

    // Neither emulator nor explicit project -> error.
    assert.match(resolveCliProjectId({}).error, /GCLOUD_PROJECT/);

    // Conflicting explicit project vars -> error.
    assert.match(
      resolveCliProjectId({
        GCLOUD_PROJECT: 'proj-a',
        FIREBASE_PROJECT_ID: 'proj-b',
      }).error,
      /Conflicting/,
    );

    // Explicit project outside emulators -> accepted.
    const explicit = resolveCliProjectId({ GCLOUD_PROJECT: 'lifecare-stg-1' });
    assert.equal(explicit.error, null);
    assert.equal(explicit.projectId, 'lifecare-stg-1');
    assert.equal(explicit.isEmulator, false);

    // F-4: IPv6 loopback accepted; non-loopback / invalid ports / schemes rejected.
    const ipv6 = resolveCliProjectId({
      FIREBASE_AUTH_EMULATOR_HOST: '[::1]:9099',
      FIRESTORE_EMULATOR_HOST: 'localhost:8080',
    });
    assert.equal(ipv6.error, null);
    assert.equal(ipv6.isEmulator, true);

    for (const badHosts of [
      { FIREBASE_AUTH_EMULATOR_HOST: 'evil.example:9099', FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080' },
      { FIREBASE_AUTH_EMULATOR_HOST: '127.0.0.1:9099', FIRESTORE_EMULATOR_HOST: '0.0.0.0:8080' },
      { FIREBASE_AUTH_EMULATOR_HOST: 'http://127.0.0.1:9099', FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080' },
      { FIREBASE_AUTH_EMULATOR_HOST: '127.0.0.1:99999', FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080' },
    ]) {
      assert.match(resolveCliProjectId(badHosts).error, /valid loopback host:port/);
    }
  });
});
