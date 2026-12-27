'use strict';

const { randomUUID } = require('node:crypto');
const {
  AUDIT_EVENT_TYPES,
  COLLECTIONS,
  CREDENTIAL_VERIFICATION_STATES,
  DOCTOR_STATUSES,
  ROLES,
} = require('../lib/constants');
const { HttpError } = require('../lib/errors');
const { writeAuditLogInTransaction } = require('../lib/audit');
const {
  validateDoctorProfileUpdateInput,
  validateDoctorRegistrationInput,
  timestampToIso,
} = require('../lib/validation');

function sanitizeDoctorProfile(doc) {
  return {
    uid: doc.uid,
    fullName: doc.fullName,
    email: doc.email,
    phoneNumber: doc.phoneNumber,
    registrationNumber: doc.registrationNumber,
    issuingCouncil: doc.issuingCouncil,
    specialization: doc.specialization,
    clinicName: doc.clinicName,
    credentialSource: doc.credentialSource || 'self_reported',
    credentialVerificationState:
      doc.credentialVerificationState ||
      CREDENTIAL_VERIFICATION_STATES.SELF_REPORTED,
    verificationMethod: doc.verificationMethod || null,
    evidenceReference: doc.evidenceReference || null,
    verificationOutcome: doc.verificationOutcome || null,
    verifiedByUid: doc.verifiedByUid || null,
    status: doc.status,
    statusReason: doc.statusReason || '',
    verifiedAt: timestampToIso(doc.verifiedAt),
    createdAt: timestampToIso(doc.createdAt),
    updatedAt: timestampToIso(doc.updatedAt),
  };
}

function sanitizeDirectoryEntry(doc) {
  return {
    doctorUid: doc.doctorUid,
    fullName: doc.fullName,
    specialization: doc.specialization,
    clinicName: doc.clinicName,
    issuingCouncil: doc.issuingCouncil,
    status: doc.status,
  };
}

async function setDoctorClaimsPreservingUnrelated(auth, uid, doctorStatus) {
  const authUser = await auth.getUser(uid);
  const existingClaims = { ...(authUser?.customClaims || {}) };
  await auth.setCustomUserClaims(uid, {
    ...existingClaims,
    role: ROLES.DOCTOR,
    doctorStatus,
  });
}

async function registerDoctor({ auth, db, FieldValue }, user, body, correlationId) {
  const input = validateDoctorRegistrationInput(body);
  const doctorUid = user.uid;
  const email = user.email || '';

  if (user.claims?.role === ROLES.ADMIN) {
    throw new HttpError(
      409,
      'role_conflict',
      'Administrator accounts cannot register as doctors.',
    );
  }

  const requestId = randomUUID();

  await db.runTransaction(async (tx) => {
    const patientRef = db.collection(COLLECTIONS.USERS).doc(doctorUid);
    const doctorRef = db.collection(COLLECTIONS.DOCTORS).doc(doctorUid);
    const adminRef = db.collection(COLLECTIONS.ADMINS).doc(doctorUid);

    const [patientSnap, doctorSnap, adminSnap] = await Promise.all([
      tx.get(patientRef),
      tx.get(doctorRef),
      tx.get(adminRef),
    ]);

    if (adminSnap.exists) {
      throw new HttpError(
        409,
        'role_conflict',
        'Administrator accounts cannot register as doctors.',
      );
    }

    if (patientSnap.exists) {
      throw new HttpError(
        409,
        'role_conflict',
        'This account is already registered as a patient. Use a separate email for a doctor account.',
      );
    }

    if (doctorSnap.exists) {
      throw new HttpError(
        409,
        'already_registered',
        'A doctor profile already exists for this account.',
      );
    }

    const now = FieldValue.serverTimestamp();
    const doctorDoc = {
      uid: doctorUid,
      role: ROLES.DOCTOR,
      fullName: input.fullName,
      email,
      phoneNumber: input.phoneNumber,
      registrationNumber: input.registrationNumber,
      issuingCouncil: input.issuingCouncil,
      specialization: input.specialization,
      clinicName: input.clinicName,
      credentialSource: 'self_reported',
      credentialVerificationState: CREDENTIAL_VERIFICATION_STATES.SELF_REPORTED,
      verificationMethod: null,
      evidenceReference: null,
      verificationOutcome: null,
      status: DOCTOR_STATUSES.PENDING,
      statusReason: '',
      verifiedAt: null,
      verifiedByUid: null,
      latestRequestId: requestId,
      createdAt: now,
      updatedAt: now,
    };

    const verificationRequestDoc = {
      requestId,
      doctorUid,
      fullName: input.fullName,
      email,
      registrationNumber: input.registrationNumber,
      issuingCouncil: input.issuingCouncil,
      specialization: input.specialization,
      clinicName: input.clinicName,
      credentialSource: 'self_reported',
      credentialVerificationState: CREDENTIAL_VERIFICATION_STATES.SELF_REPORTED,
      verificationMethod: null,
      evidenceReference: null,
      verificationOutcome: null,
      // File uploads are deferred until private Cloud Storage (Blaze) is approved.
      supportingDocumentsStatus: 'deferred_metadata_only',
      status: DOCTOR_STATUSES.PENDING,
      reviewNotes: '',
      reviewedByUid: null,
      submittedAt: now,
      reviewedAt: null,
    };

    tx.set(doctorRef, doctorDoc);
    tx.set(
      db.collection(COLLECTIONS.VERIFICATION_REQUESTS).doc(requestId),
      verificationRequestDoc,
    );

    writeAuditLogInTransaction(tx, db, FieldValue, {
      eventType: AUDIT_EVENT_TYPES.DOCTOR_REGISTERED,
      actorUid: doctorUid,
      actorRole: ROLES.DOCTOR,
      doctorUid,
      result: 'allowed',
      correlationId,
    });
    writeAuditLogInTransaction(tx, db, FieldValue, {
      eventType: AUDIT_EVENT_TYPES.VERIFICATION_SUBMITTED,
      actorUid: doctorUid,
      actorRole: ROLES.DOCTOR,
      doctorUid,
      result: 'allowed',
      correlationId,
    });
  });

  // Always start in pending status — never verified via registration.
  await setDoctorClaimsPreservingUnrelated(
    auth,
    doctorUid,
    DOCTOR_STATUSES.PENDING,
  );

  const saved = await db.collection(COLLECTIONS.DOCTORS).doc(doctorUid).get();
  return {
    doctor: sanitizeDoctorProfile(saved.data()),
    requestId,
  };
}

async function getMyDoctorProfile({ db }, user) {
  const doctorSnap = await db
    .collection(COLLECTIONS.DOCTORS)
    .doc(user.uid)
    .get();

  if (!doctorSnap.exists) {
    throw new HttpError(404, 'doctor_not_found', 'Doctor profile not found.');
  }

  const data = doctorSnap.data();
  let latestRequest = null;

  if (data.latestRequestId) {
    const reqSnap = await db
      .collection(COLLECTIONS.VERIFICATION_REQUESTS)
      .doc(data.latestRequestId)
      .get();
    if (reqSnap.exists) {
      const reqData = reqSnap.data();
      latestRequest = {
        requestId: reqData.requestId,
        status: reqData.status,
        supportingDocumentsStatus: reqData.supportingDocumentsStatus,
        reviewNotes: reqData.reviewNotes || '',
        submittedAt: timestampToIso(reqData.submittedAt),
        reviewedAt: timestampToIso(reqData.reviewedAt),
      };
    }
  }

  return {
    doctor: sanitizeDoctorProfile(data),
    latestRequest,
  };
}

async function updateMyDoctorProfile({ db, FieldValue }, user, body) {
  const updates = validateDoctorProfileUpdateInput(body);

  await db.runTransaction(async (tx) => {
    const doctorRef = db.collection(COLLECTIONS.DOCTORS).doc(user.uid);
    const doctorSnap = await tx.get(doctorRef);
    if (!doctorSnap.exists) {
      throw new HttpError(404, 'doctor_not_found', 'Doctor profile not found.');
    }

    const current = doctorSnap.data();
    const now = FieldValue.serverTimestamp();
    tx.update(doctorRef, {
      ...updates,
      updatedAt: now,
    });

    if (current.status === DOCTOR_STATUSES.VERIFIED) {
      const directoryRef = db
        .collection(COLLECTIONS.DOCTOR_DIRECTORY)
        .doc(user.uid);
      tx.set(
        directoryRef,
        {
          doctorUid: user.uid,
          fullName: current.fullName,
          specialization: updates.specialization || current.specialization,
          clinicName: updates.clinicName || current.clinicName,
          issuingCouncil: current.issuingCouncil,
          status: DOCTOR_STATUSES.VERIFIED,
          updatedAt: now,
        },
        { merge: true },
      );
    }
  });

  const updated = await db.collection(COLLECTIONS.DOCTORS).doc(user.uid).get();
  return { doctor: sanitizeDoctorProfile(updated.data()) };
}

async function resubmitDoctorVerification(
  { auth, db, FieldValue },
  user,
  body,
  correlationId,
) {
  const input = validateDoctorRegistrationInput(body);
  const requestId = randomUUID();

  await db.runTransaction(async (tx) => {
    const doctorRef = db.collection(COLLECTIONS.DOCTORS).doc(user.uid);
    const doctorSnap = await tx.get(doctorRef);
    if (!doctorSnap.exists) {
      throw new HttpError(404, 'doctor_not_found', 'Doctor profile not found.');
    }

    const current = doctorSnap.data();
    if (current.status !== DOCTOR_STATUSES.REJECTED) {
      throw new HttpError(
        409,
        'invalid_transition',
        'Only rejected verification requests can be resubmitted.',
      );
    }

    const now = FieldValue.serverTimestamp();
    tx.update(doctorRef, {
      fullName: input.fullName,
      phoneNumber: input.phoneNumber,
      registrationNumber: input.registrationNumber,
      issuingCouncil: input.issuingCouncil,
      specialization: input.specialization,
      clinicName: input.clinicName,
      credentialSource: 'self_reported',
      credentialVerificationState: CREDENTIAL_VERIFICATION_STATES.SELF_REPORTED,
      verificationMethod: null,
      evidenceReference: null,
      verificationOutcome: null,
      status: DOCTOR_STATUSES.PENDING,
      statusReason: '',
      latestRequestId: requestId,
      updatedAt: now,
    });

    tx.set(
      db.collection(COLLECTIONS.VERIFICATION_REQUESTS).doc(requestId),
      {
        requestId,
        doctorUid: user.uid,
        fullName: input.fullName,
        email: current.email || user.email || '',
        registrationNumber: input.registrationNumber,
        issuingCouncil: input.issuingCouncil,
        specialization: input.specialization,
        clinicName: input.clinicName,
        credentialSource: 'self_reported',
        credentialVerificationState:
          CREDENTIAL_VERIFICATION_STATES.SELF_REPORTED,
        verificationMethod: null,
        evidenceReference: null,
        verificationOutcome: null,
        supportingDocumentsStatus: 'deferred_metadata_only',
        status: DOCTOR_STATUSES.PENDING,
        reviewNotes: '',
        reviewedByUid: null,
        submittedAt: now,
        reviewedAt: null,
      },
    );

    writeAuditLogInTransaction(tx, db, FieldValue, {
      eventType: AUDIT_EVENT_TYPES.VERIFICATION_SUBMITTED,
      actorUid: user.uid,
      actorRole: ROLES.DOCTOR,
      doctorUid: user.uid,
      result: 'allowed',
      reasonCode: 'RESUBMITTED',
      correlationId,
    });
  });

  const latestSnap = await db.collection(COLLECTIONS.DOCTORS).doc(user.uid).get();
  if (latestSnap.exists && latestSnap.data().status === DOCTOR_STATUSES.PENDING) {
    await setDoctorClaimsPreservingUnrelated(
      auth,
      user.uid,
      DOCTOR_STATUSES.PENDING,
    );
  }

  return {
    doctor: sanitizeDoctorProfile(latestSnap.data()),
    requestId,
  };
}

async function listVerifiedDoctors({ db }, { search = '', limit = 50 }) {
  const snapshot = await db
    .collection(COLLECTIONS.DOCTOR_DIRECTORY)
    .where('status', '==', DOCTOR_STATUSES.VERIFIED)
    .limit(limit)
    .get();

  const needle = typeof search === 'string' ? search.trim().toLowerCase() : '';
  const doctors = snapshot.docs
    .map((doc) => sanitizeDirectoryEntry(doc.data()))
    .filter((doctor) => {
      if (!needle) return true;
      return (
        doctor.fullName.toLowerCase().includes(needle) ||
        doctor.specialization.toLowerCase().includes(needle) ||
        doctor.clinicName.toLowerCase().includes(needle)
      );
    });

  return { doctors };
}

module.exports = {
  sanitizeDoctorProfile,
  sanitizeDirectoryEntry,
  registerDoctor,
  getMyDoctorProfile,
  updateMyDoctorProfile,
  resubmitDoctorVerification,
  listVerifiedDoctors,
};
