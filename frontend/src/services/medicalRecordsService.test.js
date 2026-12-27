import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  db: { __mockDb: true },
  collection: vi.fn(),
  addDoc: vi.fn(),
  getDocs: vi.fn(),
  query: vi.fn(),
  where: vi.fn(),
  orderBy: vi.fn(),
  limit: vi.fn(),
  startAfter: vi.fn(),
  serverTimestamp: vi.fn(() => ({ __serverTimestamp: true })),
}));

vi.mock('../firebase/firebase', () => ({
  db: mocks.db,
}));

vi.mock('firebase/firestore', () => ({
  collection: mocks.collection,
  addDoc: mocks.addDoc,
  getDocs: mocks.getDocs,
  query: mocks.query,
  where: mocks.where,
  orderBy: mocks.orderBy,
  limit: mocks.limit,
  startAfter: mocks.startAfter,
  serverTimestamp: mocks.serverTimestamp,
}));

import {
  addMedicalRecord,
  getMedicalRecordErrorMessage,
  getMedicalRecords,
  getMedicalRecordsPage,
  MEDICAL_RECORD_CATEGORIES,
  validateMedicalRecordInput,
} from './medicalRecordsService';

const validUser = { uid: 'uid-patient-1' };

const validInput = {
  title: '  Annual Blood Test  ',
  category: 'Laboratory Report',
  doctorName: '  Dr. Maya  ',
  hospitalName: '  City Clinic  ',
  visitDate: '2026-12-01',
  diagnosis: '  Normal panel  ',
};

describe('medicalRecordsService', () => {
  beforeEach(() => {
    mocks.collection.mockReset();
    mocks.collection.mockReturnValue({ path: 'medicalRecords' });
    mocks.addDoc.mockReset();
    mocks.addDoc.mockResolvedValue({ id: 'doc-1' });
    mocks.getDocs.mockReset();
    mocks.getDocs.mockResolvedValue({ docs: [] });
    mocks.query.mockReset();
    mocks.query.mockImplementation((...args) => ({ args }));
    mocks.where.mockReset();
    mocks.where.mockImplementation((...args) => ({ op: 'where', args }));
    mocks.orderBy.mockReset();
    mocks.orderBy.mockImplementation((...args) => ({ op: 'orderBy', args }));
    mocks.limit.mockReset();
    mocks.limit.mockImplementation((...args) => ({ op: 'limit', args }));
    mocks.startAfter.mockReset();
    mocks.startAfter.mockImplementation((...args) => ({ op: 'startAfter', args }));
    mocks.serverTimestamp.mockClear();
  });

  describe('validateMedicalRecordInput', () => {
    it('accepts and normalizes valid input and preserves the 6 supported categories', () => {
      expect(MEDICAL_RECORD_CATEGORIES).toEqual([
        'Laboratory Report',
        'Prescription',
        'Radiology & Scans',
        'Consultation',
        'Vaccination',
        'Other',
      ]);

      for (const category of MEDICAL_RECORD_CATEGORIES) {
        const result = validateMedicalRecordInput({ ...validInput, category });
        expect(result.valid).toBe(true);
        expect(result.data).toEqual({
          title: 'Annual Blood Test',
          category,
          doctorName: 'Dr. Maya',
          hospitalName: 'City Clinic',
          visitDate: '2026-12-01',
          diagnosis: 'Normal panel',
        });
      }
    });

    it('rejects non-plain form objects', () => {
      for (const invalid of [null, undefined, 'string', 42, [], new Date()]) {
        const result = validateMedicalRecordInput(invalid);
        expect(result.valid).toBe(false);
        expect(result.data).toBeNull();
        expect(result.errors.form).toBeTruthy();
      }
    });

    it('rejects non-string fields including invalid optional field types', () => {
      const result = validateMedicalRecordInput({
        title: 123,
        category: null,
        doctorName: ['Dr. A'],
        hospitalName: { name: 'Clinic' },
        visitDate: 20261201,
        diagnosis: false,
      });

      expect(result.valid).toBe(false);
      expect(result.errors.title).toBeTruthy();
      expect(result.errors.category).toBeTruthy();
      expect(result.errors.doctorName).toBeTruthy();
      expect(result.errors.hospitalName).toBeTruthy();
      expect(result.errors.visitDate).toBeTruthy();
      expect(result.errors.diagnosis).toBeTruthy();
    });

    it('treats omitted optional fields as empty strings', () => {
      const result = validateMedicalRecordInput({
        title: 'Vaccination Shot',
        category: 'Vaccination',
        visitDate: '2026-10-15',
      });

      expect(result.valid).toBe(true);
      expect(result.data).toEqual({
        title: 'Vaccination Shot',
        category: 'Vaccination',
        doctorName: '',
        hospitalName: '',
        visitDate: '2026-10-15',
        diagnosis: '',
      });
    });

    it('rejects whitespace-only titles and unsupported categories', () => {
      const result = validateMedicalRecordInput({
        ...validInput,
        title: '   \t  ',
        category: 'Dental',
      });

      expect(result.valid).toBe(false);
      expect(result.errors.title).toBe('Please enter a record title.');
      expect(result.errors.category).toBe(
        'Please choose a supported record category.',
      );
    });

    it('accepts exact maximum field lengths and rejects oversized values', () => {
      const maxValid = validateMedicalRecordInput({
        title: 'T'.repeat(100),
        category: 'Other',
        doctorName: 'D'.repeat(100),
        hospitalName: 'H'.repeat(150),
        visitDate: '2026-12-31',
        diagnosis: 'N'.repeat(2000),
      });
      expect(maxValid.valid).toBe(true);

      const oversized = validateMedicalRecordInput({
        title: 'T'.repeat(101),
        category: 'Other',
        doctorName: 'D'.repeat(101),
        hospitalName: 'H'.repeat(151),
        visitDate: '2026-12-31',
        diagnosis: 'N'.repeat(2001),
      });
      expect(oversized.valid).toBe(false);
      expect(oversized.errors.title).toBeTruthy();
      expect(oversized.errors.doctorName).toBeTruthy();
      expect(oversized.errors.hospitalName).toBeTruthy();
      expect(oversized.errors.diagnosis).toBeTruthy();
    });

    it('validates real calendar dates including leap years', () => {
      const validDates = [
        '2024-02-29',
        '2000-02-29',
        '2026-01-01',
        '2026-12-31',
        '  2026-04-30  ',
      ];
      for (const visitDate of validDates) {
        expect(
          validateMedicalRecordInput({ ...validInput, visitDate }).valid,
        ).toBe(true);
      }

      const invalidDates = [
        '',
        '2025-02-29',
        '1900-02-29',
        '2026-04-31',
        '2026-13-01',
        '2026-00-10',
        '2026-01-00',
        '2026-1-5',
        '2026/01/05',
        '0000-01-01',
      ];
      for (const visitDate of invalidDates) {
        const result = validateMedicalRecordInput({ ...validInput, visitDate });
        expect(result.valid).toBe(false);
        expect(result.errors.visitDate).toBeTruthy();
      }
    });
  });

  describe('addMedicalRecord', () => {
    it('rejects missing user or missing uid without calling Firestore', async () => {
      await expect(addMedicalRecord(null, validInput)).rejects.toThrow(
        'User authentication is required.',
      );
      await expect(addMedicalRecord({}, validInput)).rejects.toThrow(
        'User authentication is required.',
      );
      expect(mocks.collection).not.toHaveBeenCalled();
      expect(mocks.addDoc).not.toHaveBeenCalled();
    });

    it('rejects invalid input before making any Firestore call', async () => {
      await expect(
        addMedicalRecord(validUser, { ...validInput, title: '   ' }),
      ).rejects.toMatchObject({
        code: 'validation-error',
        message: 'Please enter a record title.',
      });
      expect(mocks.collection).not.toHaveBeenCalled();
      expect(mocks.addDoc).not.toHaveBeenCalled();
    });

    it('writes the exact Firestore payload with authenticated UID ownership fields', async () => {
      await addMedicalRecord(validUser, validInput);

      expect(mocks.collection).toHaveBeenCalledWith(mocks.db, 'medicalRecords');
      expect(mocks.addDoc).toHaveBeenCalledTimes(1);
      expect(mocks.addDoc).toHaveBeenCalledWith(
        { path: 'medicalRecords' },
        {
          patientUid: 'uid-patient-1',
          title: 'Annual Blood Test',
          category: 'Laboratory Report',
          doctorName: 'Dr. Maya',
          hospitalName: 'City Clinic',
          visitDate: '2026-12-01',
          diagnosis: 'Normal panel',
          submittedByUid: 'uid-patient-1',
          submittedByRole: 'patient',
          verificationStatus: 'unverified',
          createdAt: { __serverTimestamp: true },
        },
      );
      const writtenRecord = mocks.addDoc.mock.calls[0][1];
      expect(Object.keys(writtenRecord).sort()).toEqual([
        'category',
        'createdAt',
        'diagnosis',
        'doctorName',
        'hospitalName',
        'patientUid',
        'submittedByRole',
        'submittedByUid',
        'title',
        'verificationStatus',
        'visitDate',
      ]);
    });
  });

  describe('getMedicalRecords', () => {
    it('rejects missing user or missing uid without calling Firestore', async () => {
      await expect(getMedicalRecords(null)).rejects.toThrow(
        'User authentication is required.',
      );
      await expect(getMedicalRecords({ uid: '' })).rejects.toThrow(
        'User authentication is required.',
      );
      expect(mocks.getDocs).not.toHaveBeenCalled();
    });

    it('queries by patientUid ordered by createdAt desc and preserves historical categories', async () => {
      mocks.getDocs.mockResolvedValueOnce({
        docs: [
          {
            id: 'rec-old',
            data: () => ({
              patientUid: 'uid-patient-1',
              title: 'Legacy Record',
              category: 'Historical Category',
              verificationStatus: 'unverified',
            }),
          },
        ],
      });

      const records = await getMedicalRecords(validUser);

      expect(mocks.collection).toHaveBeenCalledWith(mocks.db, 'medicalRecords');
      expect(mocks.where).toHaveBeenCalledWith(
        'patientUid',
        '==',
        'uid-patient-1',
      );
      expect(mocks.orderBy).toHaveBeenCalledWith('createdAt', 'desc');
      expect(mocks.limit).toHaveBeenCalledWith(100);
      expect(mocks.query).toHaveBeenCalledTimes(1);
      expect(records).toEqual([
        {
          id: 'rec-old',
          patientUid: 'uid-patient-1',
          title: 'Legacy Record',
          category: 'Historical Category',
          verificationStatus: 'unverified',
        },
      ]);
    });

    it('paginates with limit + 1 and startAfter cursor in getMedicalRecordsPage', async () => {
      const doc1 = { id: 'rec-1', data: () => ({ patientUid: 'uid-p', title: 'R1' }) };
      const doc2 = { id: 'rec-2', data: () => ({ patientUid: 'uid-p', title: 'R2' }) };
      const doc3 = { id: 'rec-3', data: () => ({ patientUid: 'uid-p', title: 'R3' }) };
      mocks.getDocs
        .mockResolvedValueOnce({ docs: [doc1, doc2, doc3] })
        .mockResolvedValueOnce({ docs: [doc3] });

      const page1 = await getMedicalRecordsPage({ uid: 'uid-p' }, { pageSize: 2 });
      expect(mocks.limit).toHaveBeenCalledWith(3);
      expect(page1.records.map((r) => r.id)).toEqual(['rec-1', 'rec-2']);
      expect(page1.hasMore).toBe(true);
      expect(page1.lastDoc).toBe(doc2);

      const page2 = await getMedicalRecordsPage(
        { uid: 'uid-p' },
        { pageSize: 2, cursorDoc: page1.lastDoc },
      );
      expect(mocks.startAfter).toHaveBeenCalledWith(doc2);
      expect(page2.records.map((r) => r.id)).toEqual(['rec-3']);
      expect(page2.hasMore).toBe(false);
      expect(page2.lastDoc).toBeNull();
    });
  });

  describe('getMedicalRecordErrorMessage', () => {
    it('maps known Firebase error codes safely without exposing internals', () => {
      expect(
        getMedicalRecordErrorMessage({
          code: 'permission-denied',
          message: 'Internal Firestore stack',
        }),
      ).toBe('You do not have permission to access these medical records.');
      expect(
        getMedicalRecordErrorMessage({ code: 'failed-precondition' }),
      ).toBe(
        'Medical records are temporarily unavailable. Please try again later.',
      );
      expect(getMedicalRecordErrorMessage({ code: 'unavailable' })).toBe(
        'Unable to connect. Check your internet connection and try again.',
      );
      expect(
        getMedicalRecordErrorMessage({ code: 'network-request-failed' }),
      ).toBe(
        'Unable to connect. Check your internet connection and try again.',
      );
      expect(getMedicalRecordErrorMessage({ code: 'invalid-argument' })).toBe(
        'Please check the medical record details and try again.',
      );
      expect(
        getMedicalRecordErrorMessage(
          { code: 'validation-error', message: 'Please enter a record title.' },
          'Fallback',
        ),
      ).toBe('Please enter a record title.');
      expect(
        getMedicalRecordErrorMessage(
          new Error('Raw secret error'),
          'Unable to save medical record. Please try again.',
        ),
      ).toBe('Unable to save medical record. Please try again.');
    });
  });
});
