import {
  addDoc,
  collection,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  startAfter,
  where,
} from 'firebase/firestore';

import { db } from '../firebase/firebase';

export const MAX_MEDICAL_RECORDS_PAGE_SIZE = 100;

export const MEDICAL_RECORD_CATEGORIES = Object.freeze([
  'Laboratory Report',
  'Prescription',
  'Radiology & Scans',
  'Consultation',
  'Vaccination',
  'Other',
]);

const ALLOWED_CATEGORY_SET = new Set(MEDICAL_RECORD_CATEGORIES);
const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isValidCalendarDate(dateString) {
  const match = DATE_PATTERN.exec(dateString);
  if (!match) {
    return false;
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);

  if (year < 1 || month < 1 || month > 12 || day < 1) {
    return false;
  }

  const isLeapYear = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const daysInMonth = [
    31,
    isLeapYear ? 29 : 28,
    31,
    30,
    31,
    30,
    31,
    31,
    30,
    31,
    30,
    31,
  ][month - 1];

  return day <= daysInMonth;
}

export function validateMedicalRecordInput(formData) {
  if (!isPlainObject(formData)) {
    return {
      valid: false,
      errors: { form: 'Please provide valid medical record details.' },
      data: null,
    };
  }

  const errors = {};

  let title = '';
  if (typeof formData.title !== 'string') {
    errors.title = 'Please enter a valid record title.';
  } else {
    title = formData.title.trim();
    if (title.length === 0) {
      errors.title = 'Please enter a record title.';
    } else if (title.length > 100) {
      errors.title = 'Record title must be 100 characters or fewer.';
    }
  }

  let category = '';
  if (typeof formData.category !== 'string') {
    errors.category = 'Please choose a valid category.';
  } else {
    category = formData.category.trim();
    if (!ALLOWED_CATEGORY_SET.has(category)) {
      errors.category = 'Please choose a supported record category.';
    }
  }

  let doctorName = '';
  if (formData.doctorName !== undefined) {
    if (typeof formData.doctorName !== 'string') {
      errors.doctorName = 'Doctor name must be text.';
    } else {
      doctorName = formData.doctorName.trim();
      if (doctorName.length > 100) {
        errors.doctorName = 'Doctor name must be 100 characters or fewer.';
      }
    }
  }

  let hospitalName = '';
  if (formData.hospitalName !== undefined) {
    if (typeof formData.hospitalName !== 'string') {
      errors.hospitalName = 'Hospital name must be text.';
    } else {
      hospitalName = formData.hospitalName.trim();
      if (hospitalName.length > 150) {
        errors.hospitalName = 'Hospital name must be 150 characters or fewer.';
      }
    }
  }

  let visitDate = '';
  if (typeof formData.visitDate !== 'string') {
    errors.visitDate = 'Please enter a valid visit date.';
  } else {
    visitDate = formData.visitDate.trim();
    if (!visitDate) {
      errors.visitDate = 'Please select a visit date.';
    } else if (!isValidCalendarDate(visitDate)) {
      errors.visitDate = 'Please enter a valid calendar date (YYYY-MM-DD).';
    }
  }

  let diagnosis = '';
  if (formData.diagnosis !== undefined) {
    if (typeof formData.diagnosis !== 'string') {
      errors.diagnosis = 'Diagnosis or notes must be text.';
    } else {
      diagnosis = formData.diagnosis.trim();
      if (diagnosis.length > 2000) {
        errors.diagnosis =
          'Diagnosis or notes must be 2000 characters or fewer.';
      }
    }
  }

  if (Object.keys(errors).length > 0) {
    return {
      valid: false,
      errors,
      data: null,
    };
  }

  return {
    valid: true,
    errors: {},
    data: {
      title,
      category,
      doctorName,
      hospitalName,
      visitDate,
      diagnosis,
    },
  };
}

export function getMedicalRecordErrorMessage(
  error,
  fallback = 'Unable to process medical records. Please try again.',
) {
  if (error?.code === 'validation-error' && typeof error.message === 'string') {
    return error.message;
  }

  switch (error?.code) {
    case 'permission-denied':
      return 'You do not have permission to access these medical records.';
    case 'failed-precondition':
      return 'Medical records are temporarily unavailable. Please try again later.';
    case 'unavailable':
    case 'network-request-failed':
      return 'Unable to connect. Check your internet connection and try again.';
    case 'invalid-argument':
      return 'Please check the medical record details and try again.';
    default:
      return fallback;
  }
}

// Save a patient-submitted medical record
export async function addMedicalRecord(user, formData) {
  if (!user?.uid) {
    throw new Error('User authentication is required.');
  }

  const validation = validateMedicalRecordInput(formData);
  if (!validation.valid) {
    const firstMessage =
      Object.values(validation.errors)[0] ||
      'Please check the medical record details and try again.';
    const error = new Error(firstMessage);
    error.code = 'validation-error';
    error.validationErrors = validation.errors;
    throw error;
  }

  const { title, category, doctorName, hospitalName, visitDate, diagnosis } =
    validation.data;

  const record = {
    patientUid: user.uid,
    title,
    category,
    doctorName,
    hospitalName,
    visitDate,
    diagnosis,
    submittedByUid: user.uid,
    submittedByRole: 'patient',
    verificationStatus: 'unverified',
    createdAt: serverTimestamp(),
  };

  const recordsRef = collection(db, 'medicalRecords');

  return addDoc(recordsRef, record);
}

// Retrieve a single cursor-paginated page of records belonging to the signed-in patient.
export async function getMedicalRecordsPage(
  user,
  { pageSize = MAX_MEDICAL_RECORDS_PAGE_SIZE, cursorDoc = null } = {},
) {
  if (!user?.uid) {
    throw new Error('User authentication is required.');
  }

  const safeLimit =
    Number.isSafeInteger(pageSize) && pageSize > 0
      ? Math.min(pageSize, MAX_MEDICAL_RECORDS_PAGE_SIZE)
      : MAX_MEDICAL_RECORDS_PAGE_SIZE;

  const recordsRef = collection(db, 'medicalRecords');
  const constraints = [
    where('patientUid', '==', user.uid),
    orderBy('createdAt', 'desc'),
  ];
  if (cursorDoc) {
    constraints.push(startAfter(cursorDoc));
  }
  constraints.push(limit(safeLimit + 1));

  const snapshot = await getDocs(query(recordsRef, ...constraints));
  const hasMore = snapshot.docs.length > safeLimit;
  const pageDocs = hasMore ? snapshot.docs.slice(0, safeLimit) : snapshot.docs;
  const records = pageDocs.map((document) => ({
    id: document.id,
    ...document.data(),
  }));

  return {
    records,
    lastDoc: hasMore && pageDocs.length > 0 ? pageDocs[pageDocs.length - 1] : null,
    hasMore,
  };
}

// Retrieve records belonging to the signed-in patient (bounded page limit)
export async function getMedicalRecords(
  user,
  pageLimit = MAX_MEDICAL_RECORDS_PAGE_SIZE,
) {
  if (!user?.uid) {
    throw new Error('User authentication is required.');
  }

  const safeLimit =
    Number.isSafeInteger(pageLimit) && pageLimit > 0
      ? Math.min(pageLimit, MAX_MEDICAL_RECORDS_PAGE_SIZE)
      : MAX_MEDICAL_RECORDS_PAGE_SIZE;

  const recordsRef = collection(db, 'medicalRecords');

  const recordsQuery = query(
    recordsRef,
    where('patientUid', '==', user.uid),
    orderBy('createdAt', 'desc'),
    limit(safeLimit),
  );

  const snapshot = await getDocs(recordsQuery);

  return snapshot.docs.map((document) => ({
    id: document.id,
    ...document.data(),
  }));
}
