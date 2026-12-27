import { StrictMode } from 'react';
import { createMemoryRouter } from 'react-router-dom';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  auth: { currentUser: null },
  authListeners: new Set(),
  signOut: vi.fn(),
  createUserWithEmailAndPassword: vi.fn(),
  sendEmailVerification: vi.fn(),
  signInWithEmailAndPassword: vi.fn(),
  updateProfile: vi.fn(),
  onAuthStateChanged: vi.fn(),
  doc: vi.fn(),
  runTransaction: vi.fn(),
  updateDoc: vi.fn(),
  getMedicalRecords: vi.fn(),
  getMedicalRecordsPage: vi.fn(),
  addMedicalRecord: vi.fn(),
  apiRequest: vi.fn(),
  unauthorizedHandler: null,
}));

vi.mock('./firebase/firebase', () => ({
  auth: mocks.auth,
  db: {},
}));

vi.mock('firebase/auth', () => ({
  createUserWithEmailAndPassword: mocks.createUserWithEmailAndPassword,
  onAuthStateChanged: mocks.onAuthStateChanged,
  sendEmailVerification: mocks.sendEmailVerification,
  signInWithEmailAndPassword: mocks.signInWithEmailAndPassword,
  signOut: mocks.signOut,
  updateProfile: mocks.updateProfile,
}));

vi.mock('firebase/firestore', () => ({
  doc: mocks.doc,
  runTransaction: mocks.runTransaction,
  updateDoc: mocks.updateDoc,
}));

vi.mock('./services/medicalRecordsService', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    getMedicalRecords: mocks.getMedicalRecords,
    getMedicalRecordsPage: async (user, opts) => {
      if (mocks.getMedicalRecordsPage.getMockImplementation()) {
        return mocks.getMedicalRecordsPage(user, opts);
      }
      const records = await mocks.getMedicalRecords(user);
      return { records, lastDoc: null, hasMore: false };
    },
    addMedicalRecord: mocks.addMedicalRecord,
  };
});

vi.mock('./services/apiClient', () => ({
  apiRequest: mocks.apiRequest,
  getApiBaseUrl: () => 'http://127.0.0.1:5001/test',
  registerUnauthorizedHandler: vi.fn((cb) => {
    mocks.unauthorizedHandler = cb;
    return () => {
      if (mocks.unauthorizedHandler === cb) {
        mocks.unauthorizedHandler = null;
      }
    };
  }),
}));

import { AuthProvider } from './context/AuthContext.jsx';
import { appRoutes } from './routes/appRoutes.jsx';
import App from './App.jsx';

function emitAuthState(user) {
  mocks.auth.currentUser = user;
  for (const listener of [...mocks.authListeners]) {
    listener(user);
  }
}

function renderAt(path) {
  const router = createMemoryRouter(appRoutes, { initialEntries: [path] });
  const utils = render(
    <StrictMode>
      <AuthProvider>
        <App router={router} />
      </AuthProvider>
    </StrictMode>,
  );
  return { ...utils, router };
}

describe('Phase 5B — Authentication Hardening & Route Separation', () => {
  beforeEach(() => {
    mocks.auth.currentUser = null;
    mocks.authListeners.clear();
    mocks.onAuthStateChanged.mockImplementation((_auth, cb) => {
      mocks.authListeners.add(cb);
      return () => mocks.authListeners.delete(cb);
    });
    mocks.doc.mockImplementation((_db, col, id) => ({ col, id }));
    mocks.runTransaction.mockImplementation(async (_db, fn) =>
      fn({
        get: async (ref) => ({
          data: () => ({
            patientId: `LC-${ref.id}`,
            fullName: 'Synthetic User',
            phoneNumber: '555-0100',
          }),
        }),
        set: vi.fn(),
      }),
    );
    mocks.signOut.mockImplementation(async () => emitAuthState(null));
    mocks.signInWithEmailAndPassword.mockReset();
    mocks.createUserWithEmailAndPassword.mockReset();
    mocks.updateProfile.mockReset();
    mocks.getMedicalRecords.mockResolvedValue([]);
    mocks.apiRequest.mockReset();
  });

  afterEach(() => {
    mocks.auth.currentUser = null;
    mocks.authListeners.clear();
  });

  it('fails closed without creating a patient profile if getIdTokenResult rejects', async () => {
    const doctorWithClaimError = {
      uid: 'doc-claim-err',
      email: 'doc.err@lifecare.test',
      displayName: 'Dr. Err',
      getIdToken: vi.fn().mockResolvedValue('tok-valid'),
      getIdTokenResult: vi
        .fn()
        .mockRejectedValue(new Error('Transient token claim decode error')),
    };

    const view = renderAt('/dashboard');
    await act(async () => emitAuthState(doctorWithClaimError));

    expect(await screen.findByText('Welcome Back')).toBeInTheDocument();
    expect(mocks.signOut).toHaveBeenCalledTimes(1);
    expect(mocks.runTransaction).not.toHaveBeenCalled();
    expect(mocks.getMedicalRecords).not.toHaveBeenCalled();
    expect(view.router.state.location.pathname).toBe('/login');
  });

  it('signs out and clears UI when getIdToken fails with auth/user-disabled or auth/user-token-expired', async () => {
    for (const code of ['auth/user-disabled', 'auth/user-token-expired']) {
      mocks.signOut.mockClear();
      mocks.runTransaction.mockClear();
      const failingUser = {
        uid: `uid-${code}`,
        email: 'user@lifecare.test',
        getIdToken: vi.fn().mockRejectedValue({ code }),
        getIdTokenResult: vi.fn(),
      };

      const view = renderAt('/admin/audit-logs');
      await act(async () => emitAuthState(failingUser));

      expect(await screen.findByText('Welcome Back')).toBeInTheDocument();
      expect(mocks.signOut).toHaveBeenCalledTimes(1);
      expect(mocks.runTransaction).not.toHaveBeenCalled();
      expect(mocks.apiRequest).not.toHaveBeenCalled();
      view.unmount();
    }
  });

  it('returns generic non-enumerating error message on invalid credentials', async () => {
    mocks.signInWithEmailAndPassword.mockRejectedValueOnce({
      code: 'auth/invalid-credential',
    });

    renderAt('/login');
    await act(async () => emitAuthState(null));

    fireEvent.change(await screen.findByLabelText('Email Address'), {
      target: { value: 'nobody@lifecare.test' },
    });
    fireEvent.change(screen.getByLabelText('Password'), {
      target: { value: 'wrong-pass-123' },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Log In' }));
    });

    expect(
      await screen.findByText(
        'The email or password is incorrect. Please try again.',
      ),
    ).toBeInTheDocument();
  });

  it('keeps rejected doctors locked out of patient records and routes doctors away from /admin', async () => {
    const rejectedDoctor = {
      uid: 'doc-rejected',
      email: 'rejected@lifecare.test',
      displayName: 'Dr. Rejected',
      getIdToken: vi.fn().mockResolvedValue('tok-rej'),
      getIdTokenResult: vi.fn().mockResolvedValue({
        claims: { role: 'doctor', doctorStatus: 'rejected' },
      }),
    };

    const view = renderAt('/admin/verifications');
    await act(async () => emitAuthState(rejectedDoctor));
    expect(await screen.findByText(/verification request was rejected/i)).toBeInTheDocument();
    expect(view.router.state.location.pathname).toBe('/doctor');

    await act(async () => {
      await view.router.navigate('/doctor/patients');
    });
    expect(await screen.findByText('Patient access is locked')).toBeInTheDocument();
    expect(screen.getByText('rejected')).toBeInTheDocument();
    expect(mocks.apiRequest).not.toHaveBeenCalled();
  });

  it('stops loading spinner if doctor registration fails and signOut also throws', async () => {
    const newDoctor = {
      uid: 'doc-orphan',
      email: 'orphan@lifecare.test',
      displayName: 'Dr. Orphan',
      getIdToken: vi.fn().mockResolvedValue('tok-orphan'),
      getIdTokenResult: vi.fn().mockResolvedValue({ claims: {} }),
    };
    mocks.createUserWithEmailAndPassword.mockImplementationOnce(async () => {
      emitAuthState(newDoctor);
      return { user: newDoctor };
    });
    mocks.updateProfile.mockResolvedValueOnce(undefined);
    mocks.apiRequest.mockRejectedValueOnce(new Error('Backend unavailable'));
    mocks.signOut.mockRejectedValueOnce(new Error('SignOut failed'));

    renderAt('/doctor/register');
    await act(async () => emitAuthState(null));

    fireEvent.change(await screen.findByLabelText('Full Name'), {
      target: { value: 'Dr. Orphan' },
    });
    fireEvent.change(screen.getByLabelText('Work Email'), {
      target: { value: 'orphan@lifecare.test' },
    });
    fireEvent.change(screen.getByLabelText('Phone Number'), {
      target: { value: '+1-555-0199' },
    });
    fireEvent.change(screen.getByLabelText('Medical Registration Number'), {
      target: { value: 'MC-2026-888' },
    });
    fireEvent.change(screen.getByLabelText('Issuing Medical Council'), {
      target: { value: 'State Council' },
    });
    fireEvent.change(screen.getByLabelText('Specialization'), {
      target: { value: 'General Medicine' },
    });
    fireEvent.change(screen.getByLabelText('Clinic or Hospital Name'), {
      target: { value: 'City Clinic' },
    });
    fireEvent.change(screen.getByLabelText('Password'), {
      target: { value: 'password123' },
    });
    fireEvent.change(screen.getByLabelText('Confirm Password'), {
      target: { value: 'password123' },
    });

    await act(async () => {
      fireEvent.click(
        screen.getByRole('button', { name: 'Submit Doctor Registration' }),
      );
    });

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Backend unavailable',
    );
  });

  it('redirects admins away from patient /dashboard and /doctor routes to /admin', async () => {
    const adminUser = {
      uid: 'admin-1',
      email: 'admin@lifecare.test',
      displayName: 'Admin One',
      getIdToken: vi.fn().mockResolvedValue('tok-admin'),
      getIdTokenResult: vi.fn().mockResolvedValue({
        claims: { role: 'admin' },
      }),
    };

    const view = renderAt('/dashboard/medical-records');
    await act(async () => emitAuthState(adminUser));
    expect(await screen.findByText('Doctor Verification & Audit')).toBeInTheDocument();
    expect(view.router.state.location.pathname).toBe('/admin');

    await act(async () => {
      await view.router.navigate('/doctor/patients');
    });
    expect(await screen.findByText('Doctor Verification & Audit')).toBeInTheDocument();
    expect(view.router.state.location.pathname).toBe('/admin');
    expect(mocks.runTransaction).not.toHaveBeenCalled();
    expect(mocks.getMedicalRecords).not.toHaveBeenCalled();
  });
});

describe('Phase 5C — Consent & Record Access Isolation', () => {
  const createDeferred = () => {
    let resolve;
    let reject;
    const promise = new Promise((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  };

  beforeEach(() => {
    mocks.auth.currentUser = null;
    mocks.authListeners.clear();
    mocks.onAuthStateChanged.mockImplementation((_auth, cb) => {
      mocks.authListeners.add(cb);
      return () => mocks.authListeners.delete(cb);
    });
    mocks.doc.mockImplementation((_db, col, id) => ({ col, id }));
    mocks.runTransaction.mockImplementation(async (_db, fn) =>
      fn({
        get: async (ref) => ({
          data: () => ({
            patientId: `LC-${ref.id}`,
            fullName: ref.id === 'pat-a' ? 'Patient A' : 'Patient B',
            phoneNumber: '555-0100',
          }),
        }),
        set: vi.fn(),
      }),
    );
    mocks.getMedicalRecords.mockResolvedValue([]);
    mocks.apiRequest.mockReset();
  });

  afterEach(() => {
    mocks.auth.currentUser = null;
    mocks.authListeners.clear();
  });

  it('ignores stale out-of-order doctor search responses and enforces 364-day max picker date', async () => {
    const patientA = {
      uid: 'pat-a',
      email: 'a@lifecare.test',
      displayName: 'Patient A',
      getIdToken: vi.fn().mockResolvedValue('tok-a'),
      getIdTokenResult: vi.fn().mockResolvedValue({ claims: {} }),
    };

    const slowSearch = createDeferred();
    const fastSearch = createDeferred();

    mocks.apiRequest.mockImplementation((_user, path) => {
      if (path === '/doctors/verified') {
        return Promise.resolve({
          doctors: [
            {
              doctorUid: 'doc-initial',
              fullName: 'Dr. Initial',
              specialization: 'General',
              clinicName: 'Clinic',
              issuingCouncil: 'Council',
              status: 'verified',
            },
          ],
        });
      }
      if (path.includes('Cardio')) {
        return slowSearch.promise;
      }
      return fastSearch.promise;
    });

    renderAt('/dashboard/find-doctors');
    await act(async () => emitAuthState(patientA));
    expect(await screen.findByText('Dr. Initial')).toBeInTheDocument();

    const searchInput = screen.getByLabelText(
      /Search by name, specialization, or clinic/i,
    );
    const searchForm = searchInput.closest('form');
    fireEvent.change(searchInput, { target: { value: 'Cardio' } });
    fireEvent.submit(searchForm);
    fireEvent.change(searchInput, { target: { value: 'Neuro' } });
    fireEvent.submit(searchForm);

    await act(async () => {
      fastSearch.resolve({
        doctors: [
          {
            doctorUid: 'doc-neuro',
            fullName: 'Dr. Neuro',
            specialization: 'Neurology',
            clinicName: 'Brain Clinic',
            issuingCouncil: 'Council',
            status: 'verified',
          },
        ],
      });
    });
    expect(await screen.findByText('Dr. Neuro')).toBeInTheDocument();

    // Slow earlier search resolves afterwards and must NOT overwrite Dr. Neuro.
    await act(async () => {
      slowSearch.resolve({
        doctors: [
          {
            doctorUid: 'doc-cardio-stale',
            fullName: 'Dr. Cardio Stale',
            specialization: 'Cardiology',
            clinicName: 'Heart Clinic',
            issuingCouncil: 'Council',
            status: 'verified',
          },
        ],
      });
    });
    expect(screen.getByText('Dr. Neuro')).toBeInTheDocument();
    expect(screen.queryByText('Dr. Cardio Stale')).not.toBeInTheDocument();

    // Max selectable expiry date + T23:59:59.999Z must stay strictly <= now + 365 days.
    fireEvent.click(screen.getByRole('button', { name: 'Grant Consent' }));
    const expiryInput = screen.getByLabelText(/Expiry Date/i);
    const maxIso = new Date(`${expiryInput.getAttribute('max')}T23:59:59.999Z`).getTime();
    expect(maxIso).toBeLessThanOrEqual(Date.now() + 365 * 24 * 60 * 60 * 1000);
  });

  it('isolates Patient A consents from Patient B when switching accounts mid-request', async () => {
    const patientA = {
      uid: 'pat-a',
      email: 'a@lifecare.test',
      displayName: 'Patient A',
      getIdToken: vi.fn().mockResolvedValue('tok-a'),
      getIdTokenResult: vi.fn().mockResolvedValue({ claims: {} }),
    };
    const patientB = {
      uid: 'pat-b',
      email: 'b@lifecare.test',
      displayName: 'Patient B',
      getIdToken: vi.fn().mockResolvedValue('tok-b'),
      getIdTokenResult: vi.fn().mockResolvedValue({ claims: {} }),
    };

    const deferredConsentsA = createDeferred();
    mocks.apiRequest.mockImplementation((user, path) => {
      if (user.uid === 'pat-a' && path === '/consents/patient') {
        return deferredConsentsA.promise;
      }
      if (user.uid === 'pat-b' && path === '/consents/patient') {
        return Promise.resolve({
          consents: [
            {
              consentId: 'con-b',
              doctorUid: 'doc-b',
              doctorName: 'Dr. Beta Only',
              doctorSpecialization: 'Dermatology',
              doctorClinic: 'Skin Clinic',
              scopeType: 'categories',
              allowedCategories: ['Prescription'],
              allowedRecordIds: [],
              status: 'active',
              effectiveStatus: 'active',
              expiresAt: '2027-06-01T00:00:00.000Z',
              revokedAt: null,
            },
          ],
        });
      }
      return Promise.resolve({ logs: [] });
    });

    renderAt('/dashboard/consents');
    await act(async () => emitAuthState(patientA));
    expect(screen.getByText('Loading consents...')).toBeInTheDocument();

    await act(async () => emitAuthState(patientB));
    expect(await screen.findByText('Dr. Beta Only')).toBeInTheDocument();

    await act(async () => {
      deferredConsentsA.resolve({
        consents: [
          {
            consentId: 'con-a',
            doctorUid: 'doc-a',
            doctorName: 'Dr. Alpha Secret',
            doctorSpecialization: 'Oncology',
            doctorClinic: 'Alpha Clinic',
            scopeType: 'categories',
            allowedCategories: ['Laboratory Report'],
            allowedRecordIds: [],
            status: 'active',
            effectiveStatus: 'active',
            expiresAt: '2027-06-01T00:00:00.000Z',
            revokedAt: null,
          },
        ],
      });
    });

    expect(screen.getByText('Dr. Beta Only')).toBeInTheDocument();
    expect(screen.queryByText('Dr. Alpha Secret')).not.toBeInTheDocument();
  });
});

describe('Phase 5H Task B — API 401 Deduplication & Account Switch Safety', () => {
  beforeEach(() => {
    mocks.auth.currentUser = null;
    mocks.authListeners.clear();
    mocks.unauthorizedHandler = null;
    mocks.onAuthStateChanged.mockImplementation((_auth, cb) => {
      mocks.authListeners.add(cb);
      return () => mocks.authListeners.delete(cb);
    });
    mocks.doc.mockImplementation((_db, col, id) => ({ col, id }));
    mocks.runTransaction.mockImplementation(async (_db, fn) =>
      fn({
        get: async (ref) => ({
          data: () => ({
            patientId: `LC-${ref.id}`,
            fullName: ref.id === 'pat-a' ? 'Patient A' : 'Patient B',
            phoneNumber: '555-0100',
          }),
        }),
        set: vi.fn(),
      }),
    );
    mocks.signOut.mockImplementation(async () => emitAuthState(null));
    mocks.getMedicalRecords.mockResolvedValue([]);
    mocks.apiRequest.mockResolvedValue({ consents: [], logs: [] });
  });

  afterEach(() => {
    mocks.auth.currentUser = null;
    mocks.authListeners.clear();
  });

  it('deduplicates simultaneous 401 notifications into a single signOut and redirects cleanly without looping', async () => {
    const patientA = {
      uid: 'pat-a',
      email: 'a@lifecare.test',
      displayName: 'Patient A',
      getIdToken: vi.fn().mockResolvedValue('tok-a'),
      getIdTokenResult: vi.fn().mockResolvedValue({ claims: {} }),
    };

    const view = renderAt('/dashboard/consents');
    await act(async () => emitAuthState(patientA));
    expect(await screen.findByText('Manage Doctor Consents')).toBeInTheDocument();
    expect(typeof mocks.unauthorizedHandler).toBe('function');

    await act(async () => {
      mocks.unauthorizedHandler({ uid: 'pat-a', status: 401, code: 'unauthenticated' });
      mocks.unauthorizedHandler({ uid: 'pat-a', status: 401, code: 'unauthenticated' });
      mocks.unauthorizedHandler({ uid: 'pat-a', status: 401, code: 'unauthenticated' });
    });

    expect(mocks.signOut).toHaveBeenCalledTimes(1);
    expect(await screen.findByText('Welcome Back')).toBeInTheDocument();
    expect(view.router.state.location.pathname).toBe('/login');
  });

  it('ignores a delayed 401 from Account A after switching to Account B', async () => {
    const patientA = {
      uid: 'pat-a',
      email: 'a@lifecare.test',
      displayName: 'Patient A',
      getIdToken: vi.fn().mockResolvedValue('tok-a'),
      getIdTokenResult: vi.fn().mockResolvedValue({ claims: {} }),
    };
    const patientB = {
      uid: 'pat-b',
      email: 'b@lifecare.test',
      displayName: 'Patient B',
      getIdToken: vi.fn().mockResolvedValue('tok-b'),
      getIdTokenResult: vi.fn().mockResolvedValue({ claims: {} }),
    };

    const view = renderAt('/dashboard/consents');
    await act(async () => emitAuthState(patientA));
    expect(await screen.findByText('Manage Doctor Consents')).toBeInTheDocument();

    await act(async () => emitAuthState(patientB));
    expect(await screen.findByText('Patient B')).toBeInTheDocument();

    // Delayed 401 originating from Account A must NOT sign out Account B.
    await act(async () => {
      mocks.unauthorizedHandler({ uid: 'pat-a', status: 401, code: 'unauthenticated' });
    });

    expect(mocks.signOut).not.toHaveBeenCalled();
    expect(view.router.state.location.pathname).toBe('/dashboard/consents');
    expect(screen.getByText('Patient B')).toBeInTheDocument();
  });
});

describe('Phase 5 Final Remediation — Email Verification UI, Locked Doctor Profile & Load More Pagination', () => {
  beforeEach(() => {
    mocks.auth.currentUser = null;
    mocks.authListeners.clear();
    mocks.onAuthStateChanged.mockImplementation((_auth, cb) => {
      mocks.authListeners.add(cb);
      return () => mocks.authListeners.delete(cb);
    });
    mocks.doc.mockImplementation((_db, col, id) => ({ col, id }));
    mocks.runTransaction.mockImplementation(async (_db, fn) =>
      fn({
        get: async (ref) => ({
          data: () => ({
            patientId: `LC-${ref.id}`,
            fullName: 'Verified Tester',
            phoneNumber: '555-0100',
          }),
        }),
        set: vi.fn(),
      }),
    );
    mocks.sendEmailVerification.mockReset();
    mocks.signOut.mockImplementation(async () => emitAuthState(null));
    mocks.getMedicalRecords.mockResolvedValue([]);
    mocks.getMedicalRecordsPage.mockReset();
    mocks.apiRequest.mockReset();
  });

  afterEach(() => {
    mocks.auth.currentUser = null;
    mocks.authListeners.clear();
  });

  it('shows verification banner for unverified user, sends email, refreshes verified state, and keeps consent revoke enabled', async () => {
    let isVerified = false;
    const unverifiedPatient = {
      uid: 'pat-unver',
      email: 'unver@lifecare.test',
      displayName: 'Unverified Pat',
      get emailVerified() {
        return isVerified;
      },
      reload: vi.fn(async () => {
        isVerified = true;
      }),
      getIdToken: vi.fn().mockResolvedValue('tok-u'),
      getIdTokenResult: vi.fn(async () => ({
        claims: { email_verified: isVerified },
      })),
    };
    mocks.sendEmailVerification.mockResolvedValueOnce(undefined);
    mocks.apiRequest.mockImplementation(async (_u, path) => {
      if (path.startsWith('/consents/patient')) {
        return {
          consents: [
            {
              consentId: 'con-u1',
              doctorUid: 'doc-1',
              doctorName: 'Dr. One',
              doctorSpecialization: 'GP',
              doctorClinic: 'Clinic',
              scopeType: 'categories',
              allowedCategories: ['Laboratory Report'],
              allowedRecordIds: [],
              status: 'active',
              effectiveStatus: 'active',
              expiresAt: '2027-06-01T00:00:00.000Z',
              revokedAt: null,
            },
          ],
          hasMore: false,
          nextCursor: null,
        };
      }
      return { logs: [], hasMore: false, nextCursor: null };
    });

    renderAt('/dashboard/consents');
    await act(async () => emitAuthState(unverifiedPatient));
    expect(await screen.findByText(/Email verification required/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Revoke Access' })).toBeEnabled();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Resend Verification Email' }));
    });
    expect(mocks.sendEmailVerification).toHaveBeenCalledTimes(1);
    expect(await screen.findByText(/Verification email sent/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Resend in \d+s/i })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Refresh Verification Status' })).toBeEnabled();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Refresh Verification Status' }));
    });
    expect(unverifiedPatient.reload).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/Email verification required/i)).not.toBeInTheDocument();
  });

  it('shows Admin Auth reconciliation status and calls sync-auth on Retry Auth Sync; renders empty-batch pagination hints', async () => {
    const admin = {
      uid: 'adm-sync-ui',
      email: 'admsync@lifecare.test',
      displayName: 'Admin Sync',
      emailVerified: true,
      getIdToken: vi.fn().mockResolvedValue('tok-a'),
      getIdTokenResult: vi.fn().mockResolvedValue({ claims: { role: 'admin', email_verified: true } }),
    };
    let synced = false;
    mocks.apiRequest.mockImplementation(async (_u, path, opts) => {
      if (path.startsWith('/admin/verification-requests')) {
        return {
          doctors: [
            {
              uid: 'doc-sync-ui',
              fullName: 'Dr. Sync UI',
              email: 's@t',
              registrationNumber: 'R1',
              issuingCouncil: 'C',
              specialization: 'GP',
              clinicName: 'CL',
              status: 'suspended',
              reconciliationRequired: !synced,
              claimSyncPending: !synced,
              tokenRevokePending: !synced,
            },
          ],
          hasMore: false,
          nextCursor: null,
        };
      }
      if (path === '/admin/doctors/doc-sync-ui/sync-auth' && opts?.method === 'POST') {
        synced = true;
        return { synced: { claimUpdated: true, tokensRevoked: true, alreadySynced: false } };
      }
      return { patients: [], doctors: [], hasMore: true, nextCursor: 'next-batch-1' };
    });

    const view = renderAt('/admin/verifications');
    await act(async () => emitAuthState(admin));
    expect(await screen.findByText(/Auth sync reconciliation required/i)).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Retry Auth Sync' }));
    });
    expect(await screen.findByText(/Auth claims and session state synchronized/i)).toBeInTheDocument();
    expect(screen.queryByText(/Auth sync reconciliation required/i)).not.toBeInTheDocument();
    view.unmount();

    const doc = {
      uid: 'doc-empty-batch',
      email: 'eb@lifecare.test',
      displayName: 'Dr. Empty Batch',
      emailVerified: true,
      getIdToken: vi.fn().mockResolvedValue('tok-d'),
      getIdTokenResult: vi.fn().mockResolvedValue({ claims: { role: 'doctor', doctorStatus: 'verified', email_verified: true } }),
    };
    const docView = renderAt('/doctor/patients');
    await act(async () => emitAuthState(doc));
    expect(
      await screen.findByText(/No active patient consents found in this batch/i),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Load More' })).toBeInTheDocument();
    docView.unmount();

    const pat = {
      uid: 'pat-empty-batch',
      email: 'peb@lifecare.test',
      displayName: 'Pat Empty Batch',
      emailVerified: true,
      getIdToken: vi.fn().mockResolvedValue('tok-p'),
      getIdTokenResult: vi.fn().mockResolvedValue({ claims: { email_verified: true } }),
    };
    renderAt('/dashboard/find-doctors');
    await act(async () => emitAuthState(pat));
    expect(
      await screen.findByText(/No matching verified doctors found in this batch/i),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Load More Doctors' })).toBeInTheDocument();
  });

  it('locks DoctorProfilePage form for suspended doctors', async () => {
    const suspendedDoc = {
      uid: 'doc-sus',
      email: 'sus@lifecare.test',
      displayName: 'Dr. Suspended',
      emailVerified: true,
      getIdToken: vi.fn().mockResolvedValue('tok-s'),
      getIdTokenResult: vi.fn().mockResolvedValue({
        claims: { role: 'doctor', doctorStatus: 'suspended', email_verified: true },
      }),
    };
    mocks.apiRequest.mockResolvedValue({
      doctor: {
        uid: 'doc-sus',
        fullName: 'Dr. Suspended',
        status: 'suspended',
        registrationNumber: 'MC-SUS',
        issuingCouncil: 'Council',
        phoneNumber: '+1-555-0100',
        specialization: 'Cardiology',
        clinicName: 'Clinic',
      },
    });

    renderAt('/doctor/profile');
    await act(async () => emitAuthState(suspendedDoc));
    expect(
      await screen.findByText(/Profile editing is locked while your account is suspended/i),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save Changes' })).toBeDisabled();
  });

  it('paginates ConsentsPage (consents + audit) and FindDoctorsPage with Load More and deduplication', async () => {
    const pat = {
      uid: 'pat-pag',
      email: 'pag@lifecare.test',
      displayName: 'Pat Pag',
      emailVerified: true,
      getIdToken: vi.fn().mockResolvedValue('tok-p'),
      getIdTokenResult: vi.fn().mockResolvedValue({ claims: { email_verified: true } }),
    };

    mocks.apiRequest.mockImplementation(async (_u, path) => {
      if (path === '/consents/patient') {
        return {
          consents: [
            {
              consentId: 'c1',
              doctorUid: 'd1',
              doctorName: 'Dr. Consent 1',
              doctorSpecialization: 'GP',
              doctorClinic: 'C1',
              scopeType: 'categories',
              allowedCategories: ['Other'],
              allowedRecordIds: [],
              status: 'active',
              effectiveStatus: 'active',
              expiresAt: '2027-06-01T00:00:00.000Z',
              revokedAt: null,
            },
          ],
          hasMore: true,
          nextCursor: 'c1',
        };
      }
      if (path === '/consents/patient?cursor=c1') {
        return {
          consents: [
            {
              consentId: 'c1',
              doctorUid: 'd1',
              doctorName: 'Dr. Consent 1',
              doctorSpecialization: 'GP',
              doctorClinic: 'C1',
              scopeType: 'categories',
              allowedCategories: ['Other'],
              allowedRecordIds: [],
              status: 'active',
              effectiveStatus: 'active',
              expiresAt: '2027-06-01T00:00:00.000Z',
              revokedAt: null,
            },
            {
              consentId: 'c2',
              doctorUid: 'd2',
              doctorName: 'Dr. Consent 2',
              doctorSpecialization: 'GP',
              doctorClinic: 'C2',
              scopeType: 'categories',
              allowedCategories: ['Other'],
              allowedRecordIds: [],
              status: 'active',
              effectiveStatus: 'active',
              expiresAt: '2027-06-01T00:00:00.000Z',
              revokedAt: null,
            },
          ],
          hasMore: false,
          nextCursor: null,
        };
      }
      if (path === '/audit/me?limit=30') {
        return {
          logs: [{ eventId: 'e1', eventType: 'CONSENT_GRANTED', result: 'allowed', timestamp: '2026-12-27T00:00:00Z' }],
          hasMore: true,
          nextCursor: 'e1',
        };
      }
      if (path === '/audit/me?limit=30&cursor=e1') {
        return {
          logs: [{ eventId: 'e2', eventType: 'CONSENT_REVOKED', result: 'allowed', timestamp: '2026-12-26T00:00:00Z' }],
          hasMore: false,
          nextCursor: null,
        };
      }
      if (path === '/doctors/verified') {
        return {
          doctors: [{ doctorUid: 'd1', fullName: 'Dr. Alpha', specialization: 'Cardio', clinicName: 'H1', issuingCouncil: 'C', status: 'verified' }],
          hasMore: true,
          nextCursor: 'd1',
        };
      }
      if (path === '/doctors/verified?cursor=d1') {
        return {
          doctors: [{ doctorUid: 'd2', fullName: 'Dr. Beta', specialization: 'Neuro', clinicName: 'H2', issuingCouncil: 'C', status: 'verified' }],
          hasMore: false,
          nextCursor: null,
        };
      }
      return {};
    });

    const view = renderAt('/dashboard/consents');
    await act(async () => emitAuthState(pat));
    expect(await screen.findByText('Dr. Consent 1')).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Load More Consents' }));
    });
    expect(await screen.findByText('Dr. Consent 2')).toBeInTheDocument();
    expect(screen.getAllByText('Dr. Consent 1')).toHaveLength(1);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Load More Audit History' }));
    });
    expect(await screen.findByText('CONSENT_REVOKED')).toBeInTheDocument();

    await act(async () => {
      await view.router.navigate('/dashboard/find-doctors');
    });
    expect(await screen.findByText('Dr. Alpha')).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Load More Doctors' }));
    });
    expect(await screen.findByText('Dr. Beta')).toBeInTheDocument();
  });

  it('paginates AdminVerificationsPage, AdminAuditLogsPage, DoctorPatientsPage, DoctorMedicalRecordsPage, DoctorAccessHistoryPage, and patient MedicalRecords', async () => {
    const admin = {
      uid: 'adm-pag',
      email: 'adm@lifecare.test',
      displayName: 'Admin Pag',
      emailVerified: true,
      getIdToken: vi.fn().mockResolvedValue('tok-a'),
      getIdTokenResult: vi.fn().mockResolvedValue({ claims: { role: 'admin', email_verified: true } }),
    };
    mocks.apiRequest.mockImplementation(async (_u, path) => {
      if (path === '/admin/verification-requests?status=pending') {
        return {
          doctors: [{ uid: 'v1', fullName: 'Dr. Pending 1', email: '1@t', registrationNumber: 'R1', issuingCouncil: 'C', specialization: 'GP', clinicName: 'CL', status: 'pending' }],
          hasMore: true,
          nextCursor: 'v1',
        };
      }
      if (path === '/admin/verification-requests?status=pending&cursor=v1') {
        return {
          doctors: [{ uid: 'v2', fullName: 'Dr. Pending 2', email: '2@t', registrationNumber: 'R2', issuingCouncil: 'C', specialization: 'GP', clinicName: 'CL', status: 'pending' }],
          hasMore: false,
          nextCursor: null,
        };
      }
      if (path === '/admin/audit-logs') {
        return {
          logs: [{ eventId: 'a1', eventType: 'DOCTOR_REGISTERED', actorRole: 'doctor', actorUid: 'd1', result: 'allowed' }],
          hasMore: true,
          nextCursor: 'a1',
        };
      }
      if (path === '/admin/audit-logs?cursor=a1') {
        return {
          logs: [{ eventId: 'a2', eventType: 'ADMIN_REVOKED', actorRole: 'system', actorUid: 'sys', result: 'allowed' }],
          hasMore: false,
          nextCursor: null,
        };
      }
      if (path === '/doctor/patients') {
        return {
          patients: [{ consentId: 'cp1', patientUid: 'p1', patientName: 'Pat One', scopeType: 'categories', allowedCategories: ['Other'], allowedRecordCount: 0, expiresAt: '2027-06-01T00:00:00Z' }],
          hasMore: true,
          nextCursor: 'cp1',
        };
      }
      if (path === '/doctor/patients?cursor=cp1') {
        return {
          patients: [{ consentId: 'cp2', patientUid: 'p2', patientName: 'Pat Two', scopeType: 'categories', allowedCategories: ['Other'], allowedRecordCount: 0, expiresAt: '2027-06-01T00:00:00Z' }],
          hasMore: false,
          nextCursor: null,
        };
      }
      if (path === '/doctor/patients/p1/records?consentId=cp1') {
        return {
          patient: { patientUid: 'p1', patientName: 'Pat One' },
          records: [{ id: 'mr1', title: 'Rec Page 1', category: 'Other', verificationStatus: 'unverified' }],
          hasMore: true,
          nextCursor: 'mr1',
        };
      }
      if (path === '/doctor/patients/p1/records?consentId=cp1&cursor=mr1') {
        return {
          patient: { patientUid: 'p1', patientName: 'Pat One' },
          records: [{ id: 'mr2', title: 'Rec Page 2', category: 'Other', verificationStatus: 'unverified' }],
          hasMore: false,
          nextCursor: null,
        };
      }
      if (path === '/audit/me?limit=50') {
        return {
          logs: [{ eventId: 'da1', eventType: 'RECORD_ACCESS_GRANTED', result: 'allowed' }],
          hasMore: true,
          nextCursor: 'da1',
        };
      }
      if (path === '/audit/me?limit=50&cursor=da1') {
        return {
          logs: [{ eventId: 'da2', eventType: 'RECORD_ACCESS_DENIED', result: 'denied' }],
          hasMore: false,
          nextCursor: null,
        };
      }
      return {};
    });

    const view = renderAt('/admin/verifications');
    await act(async () => emitAuthState(admin));
    expect(await screen.findByText('Dr. Pending 1')).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Load More' }));
    });
    expect(await screen.findByText('Dr. Pending 2')).toBeInTheDocument();

    await act(async () => {
      await view.router.navigate('/admin/audit-logs');
    });
    expect(
      await screen.findByRole('heading', { name: 'DOCTOR_REGISTERED' }),
    ).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Load More' }));
    });
    expect(
      await screen.findByRole('heading', { name: 'ADMIN_REVOKED' }),
    ).toBeInTheDocument();
    view.unmount();

    const doctor = {
      uid: 'doc-pag',
      email: 'doc@lifecare.test',
      displayName: 'Dr. Pag',
      emailVerified: true,
      getIdToken: vi.fn().mockResolvedValue('tok-d'),
      getIdTokenResult: vi.fn().mockResolvedValue({ claims: { role: 'doctor', doctorStatus: 'verified', email_verified: true } }),
    };
    const docView = renderAt('/doctor/patients');
    await act(async () => emitAuthState(doctor));
    expect(await screen.findByText('Pat One')).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Load More' }));
    });
    expect(await screen.findByText('Pat Two')).toBeInTheDocument();

    await act(async () => {
      await docView.router.navigate('/doctor/patients/p1/records?consentId=cp1');
    });
    expect(await screen.findByText('Rec Page 1')).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Load More' }));
    });
    expect(await screen.findByText('Rec Page 2')).toBeInTheDocument();

    await act(async () => {
      await docView.router.navigate('/doctor/access-history');
    });
    expect(await screen.findByText('RECORD_ACCESS_GRANTED')).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Load More' }));
    });
    expect(await screen.findByText('RECORD_ACCESS_DENIED')).toBeInTheDocument();
    docView.unmount();

    const pat = {
      uid: 'pat-rec-pag',
      email: 'rec@lifecare.test',
      displayName: 'Pat Rec',
      emailVerified: true,
      getIdToken: vi.fn().mockResolvedValue('tok-pr'),
      getIdTokenResult: vi.fn().mockResolvedValue({ claims: { email_verified: true } }),
    };
    const fakeCursor = { id: 'r1' };
    mocks.getMedicalRecordsPage.mockImplementation(async (_u, opts) => {
      if (!opts?.cursorDoc) {
        return {
          records: [{ id: 'r1', patientUid: 'pat-rec-pag', title: 'Patient Rec 1', category: 'Other', verificationStatus: 'unverified' }],
          lastDoc: fakeCursor,
          hasMore: true,
        };
      }
      return {
        records: [{ id: 'r2', patientUid: 'pat-rec-pag', title: 'Patient Rec 2', category: 'Other', verificationStatus: 'unverified' }],
        lastDoc: null,
        hasMore: false,
      };
    });
    renderAt('/dashboard/medical-records');
    await act(async () => emitAuthState(pat));
    expect(await screen.findByText('Patient Rec 1')).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Load More Records' }));
    });
    expect(await screen.findByText('Patient Rec 2')).toBeInTheDocument();
  });

  it('L-10: resets EmailVerificationBanner cooldown and feedback when switching accounts', async () => {
    const pat1 = {
      uid: 'pat-banner-1',
      email: 'b1@lifecare.test',
      displayName: 'Banner One',
      emailVerified: false,
      getIdToken: vi.fn().mockResolvedValue('tok-b1'),
      getIdTokenResult: vi.fn().mockResolvedValue({ claims: { email_verified: false } }),
    };
    const pat2 = {
      uid: 'pat-banner-2',
      email: 'b2@lifecare.test',
      displayName: 'Banner Two',
      emailVerified: false,
      getIdToken: vi.fn().mockResolvedValue('tok-b2'),
      getIdTokenResult: vi.fn().mockResolvedValue({ claims: { email_verified: false } }),
    };
    mocks.sendEmailVerification.mockResolvedValueOnce(undefined);
    mocks.apiRequest.mockResolvedValue({ consents: [], logs: [], hasMore: false, nextCursor: null });

    renderAt('/dashboard/consents');
    await act(async () => emitAuthState(pat1));
    await act(async () => {
      fireEvent.click(await screen.findByRole('button', { name: 'Resend Verification Email' }));
    });
    expect(await screen.findByText(/Verification email sent/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Resend in \d+s/i })).toBeDisabled();

    await act(async () => emitAuthState(pat2));
    expect(screen.queryByText(/Verification email sent/i)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Resend Verification Email' })).toBeEnabled();
  });

  it('shows 503 reconciliation error alert when Retry Auth Sync fails on AdminVerificationsPage', async () => {
    const admin = {
      uid: 'adm-sync-fail',
      email: 'admsf@lifecare.test',
      displayName: 'Admin Fail',
      emailVerified: true,
      getIdToken: vi.fn().mockResolvedValue('tok-a'),
      getIdTokenResult: vi.fn().mockResolvedValue({ claims: { role: 'admin', email_verified: true } }),
    };
    mocks.apiRequest.mockImplementation(async (_u, path, opts) => {
      if (path.startsWith('/admin/verification-requests')) {
        return {
          doctors: [
            {
              uid: 'doc-sf',
              fullName: 'Dr. Sync Fail',
              email: 'sf@t',
              registrationNumber: 'R1',
              issuingCouncil: 'C',
              specialization: 'GP',
              clinicName: 'CL',
              status: 'suspended',
              reconciliationRequired: true,
              claimSyncPending: true,
              tokenRevokePending: true,
            },
          ],
          hasMore: false,
          nextCursor: null,
        };
      }
      if (path === '/admin/doctors/doc-sf/sync-auth' && opts?.method === 'POST') {
        throw new Error('Doctor Auth synchronization retry failed and still requires reconciliation.');
      }
      return {};
    });

    renderAt('/admin/verifications');
    await act(async () => emitAuthState(admin));
    await act(async () => {
      fireEvent.click(await screen.findByRole('button', { name: 'Retry Auth Sync' }));
    });
    expect(
      await screen.findByText(/Doctor Auth synchronization retry failed and still requires reconciliation/i),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry Auth Sync' })).toBeEnabled();
  });

  it('locks DoctorProfilePage form for rejected doctors', async () => {
    const rejectedDoc = {
      uid: 'doc-rej-lock',
      email: 'rejlock@lifecare.test',
      displayName: 'Dr. Rej Lock',
      emailVerified: true,
      getIdToken: vi.fn().mockResolvedValue('tok-rl'),
      getIdTokenResult: vi.fn().mockResolvedValue({
        claims: { role: 'doctor', doctorStatus: 'rejected', email_verified: true },
      }),
    };
    mocks.apiRequest.mockResolvedValue({
      doctor: {
        uid: 'doc-rej-lock',
        fullName: 'Dr. Rej Lock',
        status: 'rejected',
        registrationNumber: 'MC-REJ',
        issuingCouncil: 'Council',
        phoneNumber: '+1-555-0100',
        specialization: 'Cardiology',
        clinicName: 'Clinic',
      },
    });

    renderAt('/doctor/profile');
    await act(async () => emitAuthState(rejectedDoc));
    expect(
      await screen.findByText(/Profile editing is locked while your account is rejected/i),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save Changes' })).toBeDisabled();
  });
});
