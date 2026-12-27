'use strict';

/**
 * LOCAL EMULATOR-ONLY seed script.
 * Hard-fails unless both FIREBASE_AUTH_EMULATOR_HOST and FIRESTORE_EMULATOR_HOST
 * are set to loopback addresses (127.0.0.1 or localhost).
 *
 * Usage (with emulators running):
 *   set FIREBASE_AUTH_EMULATOR_HOST=127.0.0.1:9099
 *   set FIRESTORE_EMULATOR_HOST=127.0.0.1:8080
 *   node scripts/seedEmulator.js
 */
const { initializeApp, getApps } = require('firebase-admin/app');
const { getAuth } = require('firebase-admin/auth');
const { getFirestore, FieldValue } = require('firebase-admin/firestore');

const {
  ADMIN_STATUSES,
  COLLECTIONS,
  DOCTOR_STATUSES,
  ROLES,
} = require('../src/lib/constants');

function assertLocalEmulatorHost(envName) {
  const value = process.env[envName];
  if (!value) {
    throw new Error(`${envName} must be set. Refusing to run against production.`);
  }
  if (!/^(127\.0\.0\.1|localhost):\d+$/.test(value)) {
    throw new Error(
      `${envName} (${value}) is not a local loopback host. Refusing to run.`,
    );
  }
}

async function ensureEmulatorUser(auth, email, password, displayName) {
  try {
    return await auth.getUserByEmail(email);
  } catch {
    return auth.createUser({ email, password, displayName });
  }
}

async function main() {
  assertLocalEmulatorHost('FIREBASE_AUTH_EMULATOR_HOST');
  assertLocalEmulatorHost('FIRESTORE_EMULATOR_HOST');

  const projectId = process.env.GCLOUD_PROJECT || 'lifecare-b546d';
  if (getApps().length === 0) {
    initializeApp({ projectId });
  }

  const auth = getAuth();
  const db = getFirestore();

  // Synthetic test accounts ONLY (for local emulator testing — never real credentials/data).
  const adminPassword =
    process.env.SEED_ADMIN_PASSWORD || 'LocalAdminOnly!2026';
  const adminUser = await ensureEmulatorUser(
    auth,
    'admin.emulator@lifecare.test',
    adminPassword,
    'Local Emulator Admin',
  );
  await auth.setCustomUserClaims(adminUser.uid, {
    role: ROLES.ADMIN,
    adminGen: 1,
  });
  await db.collection(COLLECTIONS.ADMINS).doc(adminUser.uid).set({
    uid: adminUser.uid,
    status: ADMIN_STATUSES.ACTIVE,
    operationId: 'seed-emulator-admin',
    generation: 1,
    activeGeneration: 1,
    lock: null,
    reconciliationRequired: false,
    failureStage: null,
    activatedAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  });

  const doctorUser = await ensureEmulatorUser(
    auth,
    'doctor.pending.emulator@lifecare.test',
    process.env.SEED_DOCTOR_PASSWORD || 'LocalDoctorOnly!2026',
    'Dr. Test Pending',
  );
  await auth.setCustomUserClaims(doctorUser.uid, {
    role: ROLES.DOCTOR,
    doctorStatus: DOCTOR_STATUSES.PENDING,
  });

  const doctorRef = db.collection(COLLECTIONS.DOCTORS).doc(doctorUser.uid);
  const doctorSnap = await doctorRef.get();
  if (!doctorSnap.exists) {
    const now = FieldValue.serverTimestamp();
    await doctorRef.set({
      uid: doctorUser.uid,
      role: ROLES.DOCTOR,
      fullName: 'Dr. Test Pending',
      email: doctorUser.email,
      phoneNumber: '+1-555-0101',
      registrationNumber: 'EMU-REG-0001',
      issuingCouncil: 'Emulator Medical Council',
      specialization: 'General Medicine',
      clinicName: 'Local Test Clinic',
      status: DOCTOR_STATUSES.PENDING,
      statusReason: '',
      verifiedAt: null,
      verifiedByUid: null,
      latestRequestId: 'emu-req-0001',
      createdAt: now,
      updatedAt: now,
    });
    await db
      .collection(COLLECTIONS.VERIFICATION_REQUESTS)
      .doc('emu-req-0001')
      .set({
        requestId: 'emu-req-0001',
        doctorUid: doctorUser.uid,
        fullName: 'Dr. Test Pending',
        email: doctorUser.email,
        registrationNumber: 'EMU-REG-0001',
        issuingCouncil: 'Emulator Medical Council',
        specialization: 'General Medicine',
        clinicName: 'Local Test Clinic',
        supportingDocumentsStatus: 'deferred_metadata_only',
        status: DOCTOR_STATUSES.PENDING,
        reviewNotes: '',
        reviewedByUid: null,
        submittedAt: now,
        reviewedAt: null,
      });
  }

  console.log('Seeded local emulator accounts:');
  console.log(`  Admin:  ${adminUser.email} (uid: ${adminUser.uid})`);
  console.log(`  Doctor: ${doctorUser.email} (uid: ${doctorUser.uid}, status: pending)`);
}

main().catch((error) => {
  console.error('Emulator seed aborted:', error.message);
  process.exit(1);
});
