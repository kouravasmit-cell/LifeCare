'use strict';

const {
  CONSENT_SCOPES,
  DOCTOR_STATUSES,
  MAX_ALLOWED_RECORD_IDS,
  MAX_CONSENT_DURATION_MS,
  MEDICAL_RECORD_CATEGORIES,
  VERIFICATION_METHODS,
} = require('./constants');
const { HttpError } = require('./errors');

const CATEGORY_SET = new Set(MEDICAL_RECORD_CATEGORIES);
const PHONE_PATTERN = /^\+?[\d\s().-]{7,20}$/;
const REGISTRATION_PATTERN = /^[A-Za-z0-9/().-]{3,50}$/;

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function requireTrimmedString(obj, field, { min = 1, max = 100, label }) {
  const raw = obj[field];
  if (typeof raw !== 'string') {
    throw new HttpError(400, 'invalid_input', `${label} must be text.`);
  }
  const value = raw.trim();
  if (value.length < min) {
    throw new HttpError(400, 'invalid_input', `${label} is required.`);
  }
  if (value.length > max) {
    throw new HttpError(
      400,
      'invalid_input',
      `${label} must be ${max} characters or fewer.`,
    );
  }
  return value;
}

function requireDocumentId(value, label = 'Identifier') {
  if (typeof value !== 'string') {
    throw new HttpError(400, 'invalid_input', `${label} is required.`);
  }
  const trimmed = value.trim();
  if (
    trimmed.length < 1 ||
    trimmed.length > 128 ||
    trimmed.includes('/') ||
    trimmed === '.' ||
    trimmed === '..'
  ) {
    throw new HttpError(400, 'invalid_input', `${label} is invalid.`);
  }
  return trimmed;
}

function validateDoctorRegistrationInput(body) {
  if (!isPlainObject(body)) {
    throw new HttpError(400, 'invalid_input', 'Invalid registration payload.');
  }

  const fullName = requireTrimmedString(body, 'fullName', {
    min: 2,
    max: 100,
    label: 'Full name',
  });
  const phoneNumber = requireTrimmedString(body, 'phoneNumber', {
    min: 7,
    max: 20,
    label: 'Phone number',
  });
  if (!PHONE_PATTERN.test(phoneNumber)) {
    throw new HttpError(
      400,
      'invalid_input',
      'Please enter a valid phone number.',
    );
  }

  const registrationNumber = requireTrimmedString(body, 'registrationNumber', {
    min: 3,
    max: 50,
    label: 'Medical registration number',
  });
  if (!REGISTRATION_PATTERN.test(registrationNumber)) {
    throw new HttpError(
      400,
      'invalid_input',
      'Medical registration number contains unsupported characters.',
    );
  }

  const issuingCouncil = requireTrimmedString(body, 'issuingCouncil', {
    min: 2,
    max: 120,
    label: 'Issuing medical council',
  });
  const specialization = requireTrimmedString(body, 'specialization', {
    min: 2,
    max: 100,
    label: 'Specialization',
  });
  const clinicName = requireTrimmedString(body, 'clinicName', {
    min: 2,
    max: 150,
    label: 'Clinic or hospital name',
  });

  return {
    fullName,
    phoneNumber,
    registrationNumber,
    issuingCouncil,
    specialization,
    clinicName,
  };
}

function validateDoctorProfileUpdateInput(body) {
  if (!isPlainObject(body)) {
    throw new HttpError(400, 'invalid_input', 'Invalid profile update payload.');
  }

  const allowedKeys = new Set(['phoneNumber', 'specialization', 'clinicName']);
  for (const key of Object.keys(body)) {
    if (!allowedKeys.has(key)) {
      throw new HttpError(
        400,
        'invalid_input',
        'One or more fields cannot be updated directly.',
      );
    }
  }

  const updates = {};
  if (Object.prototype.hasOwnProperty.call(body, 'phoneNumber')) {
    const phoneNumber = requireTrimmedString(body, 'phoneNumber', {
      min: 7,
      max: 20,
      label: 'Phone number',
    });
    if (!PHONE_PATTERN.test(phoneNumber)) {
      throw new HttpError(
        400,
        'invalid_input',
        'Please enter a valid phone number.',
      );
    }
    updates.phoneNumber = phoneNumber;
  }

  if (Object.prototype.hasOwnProperty.call(body, 'specialization')) {
    updates.specialization = requireTrimmedString(body, 'specialization', {
      min: 2,
      max: 100,
      label: 'Specialization',
    });
  }

  if (Object.prototype.hasOwnProperty.call(body, 'clinicName')) {
    updates.clinicName = requireTrimmedString(body, 'clinicName', {
      min: 2,
      max: 150,
      label: 'Clinic or hospital name',
    });
  }

  if (Object.keys(updates).length === 0) {
    throw new HttpError(400, 'invalid_input', 'No valid updates provided.');
  }

  return updates;
}

function validateAdminDecisionInput(body) {
  if (!isPlainObject(body)) {
    throw new HttpError(400, 'invalid_input', 'Invalid decision payload.');
  }

  const allowedDecisions = new Set([
    DOCTOR_STATUSES.VERIFIED,
    DOCTOR_STATUSES.REJECTED,
    DOCTOR_STATUSES.SUSPENDED,
  ]);
  const decision = typeof body.decision === 'string' ? body.decision.trim() : '';
  if (!allowedDecisions.has(decision)) {
    throw new HttpError(
      400,
      'invalid_input',
      'Decision must be verified, rejected, or suspended.',
    );
  }

  let reason = '';
  if (body.reason !== undefined) {
    if (typeof body.reason !== 'string') {
      throw new HttpError(400, 'invalid_input', 'Reason must be text.');
    }
    reason = body.reason.trim();
    if (reason.length > 500) {
      throw new HttpError(
        400,
        'invalid_input',
        'Reason must be 500 characters or fewer.',
      );
    }
  }

  if (
    (decision === DOCTOR_STATUSES.REJECTED ||
      decision === DOCTOR_STATUSES.SUSPENDED) &&
    reason.length < 3
  ) {
    throw new HttpError(
      400,
      'invalid_input',
      'A brief reason is required when rejecting or suspending a doctor.',
    );
  }

  let verificationMethod = null;
  let evidenceReference = null;
  if (decision === DOCTOR_STATUSES.VERIFIED) {
    const allowedMethods = new Set(VERIFICATION_METHODS);
    verificationMethod =
      typeof body.verificationMethod === 'string'
        ? body.verificationMethod.trim()
        : '';
    if (!allowedMethods.has(verificationMethod)) {
      throw new HttpError(
        400,
        'invalid_input',
        'A valid verification method is required to approve a doctor.',
      );
    }

    evidenceReference =
      typeof body.evidenceReference === 'string'
        ? body.evidenceReference.trim()
        : '';
    if (evidenceReference.length < 5 || evidenceReference.length > 300) {
      throw new HttpError(
        400,
        'invalid_input',
        'A verification evidence reference (5–300 characters) is required to approve a doctor.',
      );
    }
  }

  return { decision, reason, verificationMethod, evidenceReference };
}

function validateGrantConsentInput(body, nowMs) {
  if (!isPlainObject(body)) {
    throw new HttpError(400, 'invalid_input', 'Invalid consent payload.');
  }

  if (Object.prototype.hasOwnProperty.call(body, 'patientUid')) {
    throw new HttpError(
      400,
      'invalid_input',
      'Patient identity is derived from authentication and cannot be supplied.',
    );
  }

  const doctorUid = requireDocumentId(body.doctorUid, 'Doctor ID');
  const scopeType =
    typeof body.scopeType === 'string' ? body.scopeType.trim() : '';

  if (
    scopeType !== CONSENT_SCOPES.CATEGORIES &&
    scopeType !== CONSENT_SCOPES.RECORDS
  ) {
    throw new HttpError(
      400,
      'invalid_input',
      'Consent scope must be either "categories" or "records".',
    );
  }

  let allowedCategories = [];
  let allowedRecordIds = [];

  if (scopeType === CONSENT_SCOPES.CATEGORIES) {
    if (
      !Array.isArray(body.allowedCategories) ||
      body.allowedCategories.length === 0
    ) {
      throw new HttpError(
        400,
        'invalid_input',
        'Select at least one record category to share.',
      );
    }
    const unique = new Set();
    for (const item of body.allowedCategories) {
      if (typeof item !== 'string' || !CATEGORY_SET.has(item.trim())) {
        throw new HttpError(
          400,
          'invalid_input',
          'One or more selected categories are unsupported.',
        );
      }
      unique.add(item.trim());
    }
    allowedCategories = [...unique];
  } else {
    if (
      !Array.isArray(body.allowedRecordIds) ||
      body.allowedRecordIds.length === 0
    ) {
      throw new HttpError(
        400,
        'invalid_input',
        'Select at least one medical record to share.',
      );
    }
    if (body.allowedRecordIds.length > MAX_ALLOWED_RECORD_IDS) {
      throw new HttpError(
        400,
        'invalid_input',
        `You may select at most ${MAX_ALLOWED_RECORD_IDS} records per consent.`,
      );
    }
    const unique = new Set();
    for (const item of body.allowedRecordIds) {
      unique.add(requireDocumentId(item, 'Record ID'));
    }
    allowedRecordIds = [...unique];
  }

  if (typeof body.expiresAt !== 'string' || !body.expiresAt.trim()) {
    throw new HttpError(400, 'invalid_input', 'Consent expiry date is required.');
  }

  const expiresAtDate = new Date(body.expiresAt.trim());
  const expiresAtMs = expiresAtDate.getTime();
  if (!Number.isFinite(expiresAtMs)) {
    throw new HttpError(400, 'invalid_input', 'Consent expiry date is invalid.');
  }

  if (expiresAtMs <= nowMs) {
    throw new HttpError(
      400,
      'invalid_input',
      'Consent expiry date must be in the future.',
    );
  }

  if (expiresAtMs > nowMs + MAX_CONSENT_DURATION_MS) {
    throw new HttpError(
      400,
      'invalid_input',
      'Consent expiry date cannot exceed 1 year from today.',
    );
  }

  return {
    doctorUid,
    scopeType,
    allowedCategories,
    allowedRecordIds,
    expiresAtDate,
  };
}

function parseLimit(rawLimit, defaultLimit = 50, maxLimit = 100) {
  if (rawLimit === undefined) {
    return defaultLimit;
  }
  if (typeof rawLimit === 'number') {
    if (!Number.isSafeInteger(rawLimit) || rawLimit < 1) {
      throw new HttpError(400, 'invalid_input', 'Limit must be a positive integer.');
    }
    return Math.min(rawLimit, maxLimit);
  }
  if (typeof rawLimit !== 'string') {
    throw new HttpError(400, 'invalid_input', 'Limit must be a positive integer.');
  }
  const trimmed = rawLimit.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new HttpError(400, 'invalid_input', 'Limit must be a positive integer.');
  }
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new HttpError(400, 'invalid_input', 'Limit must be a positive integer.');
  }
  return Math.min(parsed, maxLimit);
}

function timestampToIso(value) {
  if (!value) {
    return null;
  }
  if (typeof value.toDate === 'function') {
    return value.toDate().toISOString();
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return new Date(value).toISOString();
  }
  if (typeof value === 'string') {
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
  }
  return null;
}

function timestampToMillis(value) {
  if (!value) {
    return null;
  }
  if (typeof value.toMillis === 'function') {
    return value.toMillis();
  }
  if (typeof value.toDate === 'function') {
    return value.toDate().getTime();
  }
  if (value instanceof Date) {
    return value.getTime();
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === 'string') {
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
}

module.exports = {
  isPlainObject,
  requireDocumentId,
  validateDoctorRegistrationInput,
  validateDoctorProfileUpdateInput,
  validateAdminDecisionInput,
  validateGrantConsentInput,
  parseLimit,
  timestampToIso,
  timestampToMillis,
};
