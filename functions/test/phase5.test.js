'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

const { createApiApp } = require('../src/app');
const { resolveAllowedOrigins, normalizeOrigin } = require('../src/lib/cors');
const { createInMemoryRateLimitStore } = require('../src/middleware/rateLimit');
const {
  AdminOperationError,
  parseArgs,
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
