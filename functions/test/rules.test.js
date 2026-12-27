'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { after, before, beforeEach, describe, it } = require('node:test');
const {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
} = require('@firebase/rules-unit-testing');
const {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} = require('firebase/firestore');

const PROJECT_ID =
  process.env.GCLOUD_PROJECT ||
  process.env.FIREBASE_PROJECT_ID ||
  'lifecare-b546d';
const RULES_PATH = path.resolve(__dirname, '../../firestore.rules');

let testEnv;

function parseEmulatorHost(envVar, fallbackHost, fallbackPort) {
  const raw = process.env[envVar];
  if (!raw) {
    return { host: fallbackHost, port: fallbackPort };
  }
  const [host, portText] = raw.split(':');
  return { host, port: Number(portText) };
}

describe('LifeCare Firestore Security Rules (Emulator)', () => {
  before(async () => {
    const { host, port } = parseEmulatorHost(
      'FIRESTORE_EMULATOR_HOST',
      '127.0.0.1',
      8080,
    );
    testEnv = await initializeTestEnvironment({
      projectId: PROJECT_ID,
      firestore: {
        rules: fs.readFileSync(RULES_PATH, 'utf8'),
        host,
        port,
      },
    });
  });

  beforeEach(async () => {
    await testEnv.clearFirestore();
    await testEnv.withSecurityRulesDisabled(async (context) => {
      const db = context.firestore();

      await setDoc(doc(db, 'users', 'pat-a'), {
        patientId: 'LC-pat-a',
        fullName: 'Patient A',
        phoneNumber: '555-0100',
      });
      await setDoc(doc(db, 'users', 'pat-b'), {
        patientId: 'LC-pat-b',
        fullName: 'Patient B',
        phoneNumber: '555-0200',
      });

      await setDoc(doc(db, 'medicalRecords', 'rec-a1'), {
        patientUid: 'pat-a',
        title: 'Patient A Blood Test',
        category: 'Laboratory Report',
        doctorName: 'Dr. Alpha',
        hospitalName: 'Alpha Clinic',
        visitDate: '2026-12-01',
        diagnosis: 'Confidential A',
        submittedByUid: 'pat-a',
        submittedByRole: 'patient',
        verificationStatus: 'unverified',
        createdAt: new Date('2026-12-01T00:00:00Z'),
      });
      await setDoc(doc(db, 'medicalRecords', 'rec-b1'), {
        patientUid: 'pat-b',
        title: 'Patient B X-Ray',
        category: 'Radiology & Scans',
        doctorName: 'Dr. Beta',
        hospitalName: 'Beta Clinic',
        visitDate: '2026-12-02',
        diagnosis: 'Confidential B',
        submittedByUid: 'pat-b',
        submittedByRole: 'patient',
        verificationStatus: 'unverified',
        createdAt: new Date('2026-12-02T00:00:00Z'),
      });

      await setDoc(doc(db, 'doctors', 'doc-1'), {
        uid: 'doc-1',
        status: 'pending',
        fullName: 'Dr. One',
      });
      await setDoc(doc(db, 'doctorDirectory', 'doc-verified'), {
        doctorUid: 'doc-verified',
        fullName: 'Dr. Verified',
        status: 'verified',
      });
      await setDoc(doc(db, 'doctorDirectory', 'doc-hidden'), {
        doctorUid: 'doc-hidden',
        fullName: 'Dr. Suspended',
        status: 'suspended',
      });

      await setDoc(doc(db, 'patientConsents', 'con-active'), {
        consentId: 'con-active',
        patientUid: 'pat-a',
        doctorUid: 'doc-1',
        status: 'active',
        expiresAt: new Date('2027-12-01T00:00:00Z'),
        revokedAt: null,
      });
      await setDoc(doc(db, 'patientConsents', 'con-revoked'), {
        consentId: 'con-revoked',
        patientUid: 'pat-a',
        doctorUid: 'doc-1',
        status: 'revoked',
        expiresAt: new Date('2027-12-01T00:00:00Z'),
        revokedAt: new Date('2026-12-10T00:00:00Z'),
      });
      await setDoc(doc(db, 'patientConsents', 'con-expired'), {
        consentId: 'con-expired',
        patientUid: 'pat-a',
        doctorUid: 'doc-1',
        status: 'active',
        expiresAt: new Date('2020-01-01T00:00:00Z'),
        revokedAt: null,
      });

      await setDoc(doc(db, 'auditLogs', 'evt-1'), {
        eventId: 'evt-1',
        eventType: 'RECORD_ACCESS_GRANTED',
        actorUid: 'doc-1',
        result: 'allowed',
      });

      await setDoc(doc(db, 'admins', 'admin-1'), {
        uid: 'admin-1',
        status: 'active',
      });
    });
  });

  after(async () => {
    if (testEnv) {
      await testEnv.cleanup();
    }
  });

  it('1. Patient A can read their own medical record', async () => {
    const db = testEnv.authenticatedContext('pat-a').firestore();
    await assertSucceeds(getDoc(doc(db, 'medicalRecords', 'rec-a1')));
  });

  it('2. Patient A cannot read Patient B medical record', async () => {
    const db = testEnv.authenticatedContext('pat-a').firestore();
    await assertFails(getDoc(doc(db, 'medicalRecords', 'rec-b1')));
  });

  it('3. Doctor cannot directly read patient medical records via client SDK', async () => {
    const db = testEnv
      .authenticatedContext('doc-1', { role: 'doctor', doctorStatus: 'verified' })
      .firestore();
    await assertFails(getDoc(doc(db, 'medicalRecords', 'rec-a1')));
  });

  it('4. Unauthenticated users cannot access protected records, profiles, consents, or audit logs', async () => {
    const db = testEnv.unauthenticatedContext().firestore();
    await assertFails(getDoc(doc(db, 'medicalRecords', 'rec-a1')));
    await assertFails(getDoc(doc(db, 'users', 'pat-a')));
    await assertFails(getDoc(doc(db, 'patientConsents', 'con-active')));
    await assertFails(getDoc(doc(db, 'auditLogs', 'evt-1')));
  });

  it('5. Patient cannot forge verified or doctor-submitted medical records', async () => {
    const db = testEnv.authenticatedContext('pat-a').firestore();
    await assertFails(
      setDoc(doc(db, 'medicalRecords', 'rec-forged'), {
        patientUid: 'pat-a',
        title: 'Forged Verified Record',
        category: 'Laboratory Report',
        doctorName: 'Dr. Fake',
        hospitalName: 'Fake Clinic',
        visitDate: '2026-12-01',
        diagnosis: 'Forged',
        submittedByUid: 'pat-a',
        submittedByRole: 'doctor',
        verificationStatus: 'verified',
        createdAt: serverTimestamp(),
      }),
    );

    await assertSucceeds(
      setDoc(doc(db, 'medicalRecords', 'rec-valid'), {
        patientUid: 'pat-a',
        title: 'Valid Record',
        category: 'Laboratory Report',
        doctorName: 'Dr. Real',
        hospitalName: 'Real Clinic',
        visitDate: '2026-12-05',
        diagnosis: 'Notes',
        submittedByUid: 'pat-a',
        submittedByRole: 'patient',
        verificationStatus: 'unverified',
        createdAt: serverTimestamp(),
      }),
    );
  });

  it('6. Patient cannot update existing medical records', async () => {
    const db = testEnv.authenticatedContext('pat-a').firestore();
    await assertFails(
      updateDoc(doc(db, 'medicalRecords', 'rec-a1'), { title: 'Tampered' }),
    );
  });

  it('7. Patient cannot delete existing medical records', async () => {
    const db = testEnv.authenticatedContext('pat-a').firestore();
    await assertFails(deleteDoc(doc(db, 'medicalRecords', 'rec-a1')));
  });

  it('8. Doctor cannot write or modify doctor verification status', async () => {
    const db = testEnv
      .authenticatedContext('doc-1', { role: 'doctor', doctorStatus: 'pending' })
      .firestore();
    await assertSucceeds(getDoc(doc(db, 'doctors', 'doc-1')));
    await assertFails(
      updateDoc(doc(db, 'doctors', 'doc-1'), { status: 'verified' }),
    );
    await assertFails(
      setDoc(doc(db, 'doctorDirectory', 'doc-1'), {
        doctorUid: 'doc-1',
        status: 'verified',
      }),
    );
    await assertFails(
      getDoc(doc(db, 'doctorVerificationRequests', 'req-1')),
    );
  });

  it('9. Consent privacy: doctors cannot read active/revoked/expired consent metadata or forge/modify consents; patient owner can read own only', async () => {
    const docDb = testEnv
      .authenticatedContext('doc-1', { role: 'doctor', doctorStatus: 'verified' })
      .firestore();
    await assertFails(getDoc(doc(docDb, 'patientConsents', 'con-active')));
    await assertFails(getDoc(doc(docDb, 'patientConsents', 'con-revoked')));
    await assertFails(getDoc(doc(docDb, 'patientConsents', 'con-expired')));
    await assertFails(
      setDoc(doc(docDb, 'patientConsents', 'con-forged'), {
        patientUid: 'pat-a',
        doctorUid: 'doc-1',
        status: 'active',
      }),
    );
    await assertFails(
      updateDoc(doc(docDb, 'patientConsents', 'con-active'), {
        scopeType: 'all',
      }),
    );

    const patADb = testEnv.authenticatedContext('pat-a').firestore();
    await assertSucceeds(getDoc(doc(patADb, 'patientConsents', 'con-active')));
    await assertFails(
      updateDoc(doc(patADb, 'patientConsents', 'con-active'), {
        status: 'revoked',
      }),
    );

    const patBDb = testEnv.authenticatedContext('pat-b').firestore();
    await assertFails(getDoc(doc(patBDb, 'patientConsents', 'con-active')));
  });

  it('10. Clients cannot read, write, modify, or delete audit logs', async () => {
    const patDb = testEnv.authenticatedContext('pat-a').firestore();
    const docDb = testEnv
      .authenticatedContext('doc-1', { role: 'doctor', doctorStatus: 'verified' })
      .firestore();

    await assertFails(getDoc(doc(patDb, 'auditLogs', 'evt-1')));
    await assertFails(getDoc(doc(docDb, 'auditLogs', 'evt-1')));
    await assertFails(
      setDoc(doc(patDb, 'auditLogs', 'evt-forged'), { eventType: 'FAKE' }),
    );
    await assertFails(
      updateDoc(doc(docDb, 'auditLogs', 'evt-1'), { result: 'denied' }),
    );
    await assertFails(deleteDoc(doc(patDb, 'auditLogs', 'evt-1')));
  });

  it('11. Existing patient profile isolation remains intact and non-verified directory entries stay hidden', async () => {
    const patADb = testEnv.authenticatedContext('pat-a').firestore();
    await assertSucceeds(getDoc(doc(patADb, 'users', 'pat-a')));
    await assertFails(getDoc(doc(patADb, 'users', 'pat-b')));
    await assertSucceeds(
      updateDoc(doc(patADb, 'users', 'pat-a'), { fullName: 'Patient A Updated' }),
    );
    await assertFails(
      updateDoc(doc(patADb, 'users', 'pat-a'), { patientId: 'LC-pat-b' }),
    );
    await assertFails(deleteDoc(doc(patADb, 'users', 'pat-a')));

    await assertSucceeds(getDoc(doc(patADb, 'doctorDirectory', 'doc-verified')));
    await assertFails(getDoc(doc(patADb, 'doctorDirectory', 'doc-hidden')));
  });

  it('12. Clients (including admin-claim tokens) cannot read or write admins/{uid} activation records', async () => {
    const anonDb = testEnv.unauthenticatedContext().firestore();
    const patDb = testEnv.authenticatedContext('pat-a').firestore();
    const docDb = testEnv
      .authenticatedContext('doc-1', { role: 'doctor', doctorStatus: 'verified' })
      .firestore();
    const admDb = testEnv
      .authenticatedContext('admin-1', { role: 'admin' })
      .firestore();

    for (const db of [anonDb, patDb, docDb, admDb]) {
      await assertFails(getDoc(doc(db, 'admins', 'admin-1')));
      await assertFails(
        setDoc(doc(db, 'admins', 'admin-self'), {
          uid: 'admin-self',
          status: 'active',
        }),
      );
      await assertFails(
        updateDoc(doc(db, 'admins', 'admin-1'), { status: 'active' }),
      );
      await assertFails(deleteDoc(doc(db, 'admins', 'admin-1')));
      await assertFails(getDoc(doc(db, 'rateLimits', 'bucket-1')));
      await assertFails(
        setDoc(doc(db, 'rateLimits', 'bucket-1'), { count: 0 }),
      );
    }
  });

  it('13. Enforces role-claim separation on users and medicalRecords writes (Phase 5E)', async () => {
    const docDb = testEnv
      .authenticatedContext('doc-new-uid', { role: 'doctor', doctorStatus: 'pending' })
      .firestore();
    const admDb = testEnv
      .authenticatedContext('admin-new-uid', { role: 'admin' })
      .firestore();

    for (const [uid, db] of [
      ['doc-new-uid', docDb],
      ['admin-new-uid', admDb],
    ]) {
      await assertFails(
        setDoc(doc(db, 'users', uid), {
          patientId: `LC-${uid}`,
          fullName: 'Role Bleed Attempt',
        }),
      );
      await assertFails(
        setDoc(doc(db, 'medicalRecords', `rec-${uid}`), {
          patientUid: uid,
          title: 'Illegal Record',
          category: 'Laboratory Report',
          doctorName: 'Dr. Self',
          hospitalName: 'Clinic',
          visitDate: '2026-12-27',
          diagnosis: 'Notes',
          submittedByUid: uid,
          submittedByRole: 'patient',
          verificationStatus: 'unverified',
          createdAt: serverTimestamp(),
        }),
      );
    }
  });

  it('14. Rejects unsupported category, invalid visitDate format, and whitespace-only title on medicalRecords create (Phase 5E)', async () => {
    const patDb = testEnv.authenticatedContext('pat-a').firestore();
    const base = {
      patientUid: 'pat-a',
      title: 'Valid Title',
      category: 'Laboratory Report',
      doctorName: 'Dr. Real',
      hospitalName: 'Clinic',
      visitDate: '2026-12-27',
      diagnosis: 'Notes',
      submittedByUid: 'pat-a',
      submittedByRole: 'patient',
      verificationStatus: 'unverified',
      createdAt: serverTimestamp(),
    };

    await assertFails(
      setDoc(doc(patDb, 'medicalRecords', 'rec-bad-cat'), {
        ...base,
        category: 'Unapproved Category',
      }),
    );
    await assertFails(
      setDoc(doc(patDb, 'medicalRecords', 'rec-bad-date'), {
        ...base,
        visitDate: '12-27-2026',
      }),
    );
    await assertFails(
      setDoc(doc(patDb, 'medicalRecords', 'rec-ws-title'), {
        ...base,
        title: '   \t  ',
      }),
    );
    await assertSucceeds(
      setDoc(doc(patDb, 'medicalRecords', 'rec-strict-ok'), base),
    );
    await assertFails(
      updateDoc(doc(patDb, 'users', 'pat-a'), { fullName: '   \t  ' }),
    );
    const newPatDb = testEnv.authenticatedContext('pat-ws-new').firestore();
    await assertFails(
      setDoc(doc(newPatDb, 'users', 'pat-ws-new'), {
        patientId: 'LC-pat-ws-new',
        fullName: '   \t  ',
      }),
    );
  });

  it('15. Collection queries do not leak unauthorized documents (Phase 5E)', async () => {
    const patADb = testEnv.authenticatedContext('pat-a').firestore();
    const docDb = testEnv
      .authenticatedContext('doc-1', { role: 'doctor', doctorStatus: 'verified' })
      .firestore();

    // Unscoped list queries on protected collections fail closed.
    await assertFails(getDocs(collection(patADb, 'medicalRecords')));
    await assertFails(getDocs(collection(patADb, 'patientConsents')));
    await assertFails(getDocs(collection(patADb, 'doctorDirectory')));
    await assertFails(getDocs(collection(docDb, 'medicalRecords')));
    await assertFails(getDocs(collection(docDb, 'patientConsents')));
    await assertFails(getDocs(collection(docDb, 'auditLogs')));
    await assertFails(getDocs(collection(docDb, 'admins')));

    // Properly scoped patient queries succeed and return only their own documents.
    const ownRecords = await assertSucceeds(
      getDocs(query(collection(patADb, 'medicalRecords'), where('patientUid', '==', 'pat-a'))),
    );
    if (ownRecords.size !== 1 || ownRecords.docs[0].id !== 'rec-a1') {
      throw new Error('Expected exactly pat-a medical record');
    }

    const otherRecords = getDocs(
      query(collection(patADb, 'medicalRecords'), where('patientUid', '==', 'pat-b')),
    );
    await assertFails(otherRecords);

    const verifiedDir = await assertSucceeds(
      getDocs(query(collection(patADb, 'doctorDirectory'), where('status', '==', 'verified'))),
    );
    if (verifiedDir.size !== 1 || verifiedDir.docs[0].id !== 'doc-verified') {
      throw new Error('Expected only verified doctor directory entry');
    }
  });
});
