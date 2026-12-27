import { StrictMode } from 'react';
import { createMemoryRouter } from 'react-router-dom';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  auth: { currentUser: null },
  authListeners: new Set(),
  signOut: vi.fn(),
  createUserWithEmailAndPassword: vi.fn(),
  signInWithEmailAndPassword: vi.fn(),
  updateProfile: vi.fn(),
  onAuthStateChanged: vi.fn(),
  doc: vi.fn(),
  runTransaction: vi.fn(),
  updateDoc: vi.fn(),
  getMedicalRecords: vi.fn(),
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
