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
  registerUnauthorizedHandler: vi.fn(() => () => {}),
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

const patientUser = {
  uid: 'pat-1',
  email: 'patient@lifecare.test',
  displayName: 'Patient One',
  getIdToken: vi.fn().mockResolvedValue('tok-patient'),
  getIdTokenResult: vi.fn().mockResolvedValue({ claims: {} }),
};

const pendingDoctorUser = {
  uid: 'doc-pending',
  email: 'pending@lifecare.test',
  displayName: 'Dr. Pending',
  getIdToken: vi.fn().mockResolvedValue('tok-pending'),
  getIdTokenResult: vi.fn().mockResolvedValue({
    claims: { role: 'doctor', doctorStatus: 'pending' },
  }),
};

const suspendedDoctorUser = {
  uid: 'doc-suspended',
  email: 'suspended@lifecare.test',
  displayName: 'Dr. Suspended',
  getIdToken: vi.fn().mockResolvedValue('tok-suspended'),
  getIdTokenResult: vi.fn().mockResolvedValue({
    claims: { role: 'doctor', doctorStatus: 'suspended' },
  }),
};

const adminUser = {
  uid: 'admin-1',
  email: 'admin@lifecare.test',
  displayName: 'Admin One',
  getIdToken: vi.fn().mockResolvedValue('tok-admin'),
  getIdTokenResult: vi.fn().mockResolvedValue({
    claims: { role: 'admin' },
  }),
};

describe('Phase 4 Doctor Portal, Consent, Admin & Role Routing', () => {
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
            fullName: 'Patient One',
            phoneNumber: '555-0100',
          }),
        }),
        set: vi.fn(),
      }),
    );
    mocks.signOut.mockImplementation(async () => emitAuthState(null));
    mocks.getMedicalRecords.mockResolvedValue([]);
    mocks.apiRequest.mockReset();
    mocks.createUserWithEmailAndPassword.mockReset();
    mocks.updateProfile.mockReset();
  });

  afterEach(() => {
    mocks.auth.currentUser = null;
    mocks.authListeners.clear();
  });

  it('keeps patient accounts out of /doctor and /admin routes', async () => {
    const docAttempt = renderAt('/doctor');
    await act(async () => emitAuthState(patientUser));
    expect(await screen.findByText('Hello, Patient One')).toBeInTheDocument();
    expect(docAttempt.router.state.location.pathname).toBe('/dashboard');
    docAttempt.unmount();

    const adminAttempt = renderAt('/admin/verifications');
    await act(async () => emitAuthState(patientUser));
    expect(await screen.findByText('Hello, Patient One')).toBeInTheDocument();
    expect(adminAttempt.router.state.location.pathname).toBe('/dashboard');
  });

  it('locks patient access for pending and suspended doctors and skips patient profile/record fetches', async () => {
    const pendingView = renderAt('/doctor/patients');
    await act(async () => emitAuthState(pendingDoctorUser));
    expect(await screen.findByText('Patient access is locked')).toBeInTheDocument();
    expect(mocks.runTransaction).not.toHaveBeenCalled();
    expect(mocks.getMedicalRecords).not.toHaveBeenCalled();
    expect(mocks.apiRequest).not.toHaveBeenCalled();
    pendingView.unmount();

    renderAt('/doctor/patients');
    await act(async () => emitAuthState(suspendedDoctorUser));
    expect(await screen.findByText('Patient access is locked')).toBeInTheDocument();
    expect(screen.getByText('suspended')).toBeInTheDocument();
    expect(mocks.runTransaction).not.toHaveBeenCalled();
    expect(mocks.getMedicalRecords).not.toHaveBeenCalled();
  });

  it('redirects pending doctors away from patient /dashboard routes to /doctor', async () => {
    const view = renderAt('/dashboard/medical-records');
    await act(async () => emitAuthState(pendingDoctorUser));
    expect(
      await screen.findByText(/awaiting administrator review/i),
    ).toBeInTheDocument();
    expect(view.router.state.location.pathname).toBe('/doctor');
  });

  it('registers a doctor via backend API without auto-creating a patient profile', async () => {
    const newDoctor = {
      uid: 'doc-new',
      email: 'dr.new@lifecare.test',
      displayName: 'Dr. New',
      getIdToken: vi.fn().mockResolvedValue('tok-doc-new'),
      getIdTokenResult: vi.fn().mockResolvedValue({
        claims: { role: 'doctor', doctorStatus: 'pending' },
      }),
    };

    mocks.createUserWithEmailAndPassword.mockImplementationOnce(async () => {
      emitAuthState(newDoctor);
      return { user: newDoctor };
    });
    mocks.updateProfile.mockResolvedValueOnce(undefined);
    mocks.apiRequest.mockResolvedValueOnce({
      doctor: { uid: 'doc-new', status: 'pending' },
    });

    const view = renderAt('/doctor/register');
    await act(async () => emitAuthState(null));

    fireEvent.change(await screen.findByLabelText('Full Name'), {
      target: { value: 'Dr. New' },
    });
    fireEvent.change(screen.getByLabelText('Work Email'), {
      target: { value: 'dr.new@lifecare.test' },
    });
    fireEvent.change(screen.getByLabelText('Phone Number'), {
      target: { value: '+1-555-0199' },
    });
    fireEvent.change(screen.getByLabelText('Medical Registration Number'), {
      target: { value: 'MC-2026-999' },
    });
    fireEvent.change(screen.getByLabelText('Issuing Medical Council'), {
      target: { value: 'National Council' },
    });
    fireEvent.change(screen.getByLabelText('Specialization'), {
      target: { value: 'Pediatrics' },
    });
    fireEvent.change(screen.getByLabelText('Clinic or Hospital Name'), {
      target: { value: 'Kids Care' },
    });
    fireEvent.change(screen.getByLabelText('Password'), {
      target: { value: 'password123' },
    });
    fireEvent.change(screen.getByLabelText('Confirm Password'), {
      target: { value: 'password123' },
    });
    fireEvent.click(
      screen.getByRole('button', { name: 'Submit Doctor Registration' }),
    );

    expect(
      await screen.findByText(/awaiting administrator review/i),
    ).toBeInTheDocument();
    expect(view.router.state.location.pathname).toBe('/doctor');
    expect(mocks.apiRequest).toHaveBeenCalledWith(
      newDoctor,
      '/doctors/register',
      expect.objectContaining({ method: 'POST' }),
    );
    expect(mocks.runTransaction).not.toHaveBeenCalled();
  });

  it('allows patients to find verified doctors and grant/revoke scoped consent', async () => {
    mocks.apiRequest.mockImplementation(async (_user, path, options) => {
      if (path.startsWith('/doctors/verified')) {
        return {
          doctors: [
            {
              doctorUid: 'doc-ver-1',
              fullName: 'Dr. Verified',
              specialization: 'Cardiology',
              clinicName: 'Heart Center',
              issuingCouncil: 'State Council',
              status: 'verified',
            },
          ],
        };
      }
      if (path === '/consents' && options?.method === 'POST') {
        return { consent: { consentId: 'con-1', effectiveStatus: 'active' } };
      }
      if (path === '/consents/patient') {
        return {
          consents: [
            {
              consentId: 'con-1',
              doctorUid: 'doc-ver-1',
              doctorName: 'Dr. Verified',
              doctorSpecialization: 'Cardiology',
              doctorClinic: 'Heart Center',
              scopeType: 'categories',
              allowedCategories: ['Laboratory Report'],
              allowedRecordIds: [],
              status: 'active',
              effectiveStatus: 'active',
              expiresAt: '2027-01-25T23:59:59.999Z',
              revokedAt: null,
            },
          ],
        };
      }
      if (path.startsWith('/audit/me')) {
        return { logs: [] };
      }
      if (path === '/consents/con-1/revoke' && options?.method === 'POST') {
        return { consent: { consentId: 'con-1', effectiveStatus: 'revoked' } };
      }
      return {};
    });

    const findView = renderAt('/dashboard/find-doctors');
    await act(async () => emitAuthState(patientUser));
    expect(await screen.findByText('Dr. Verified')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Grant Consent' }));
    await act(async () => {
      fireEvent.click(
        screen.getByRole('button', { name: 'Confirm & Grant Consent' }),
      );
    });
    expect(
      await screen.findByText(/Consent granted to Dr. Verified/i),
    ).toBeInTheDocument();
    expect(mocks.apiRequest).toHaveBeenCalledWith(
      patientUser,
      '/consents',
      expect.objectContaining({
        method: 'POST',
        body: expect.objectContaining({
          doctorUid: 'doc-ver-1',
          scopeType: 'categories',
          allowedCategories: ['Laboratory Report'],
        }),
      }),
    );
    findView.unmount();

    renderAt('/dashboard/consents');
    await act(async () => emitAuthState(patientUser));
    expect(await screen.findByText('Dr. Verified')).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Revoke Access' }));
    });
    expect(
      await screen.findByText(/Consent revoked/i),
    ).toBeInTheDocument();
  });

  it('allows admin access to verification review and requires evidence metadata to approve', async () => {
    mocks.apiRequest.mockImplementation(async (_user, path) => {
      if (path.startsWith('/admin/verification-requests')) {
        return {
          doctors: [
            {
              uid: 'doc-pending',
              fullName: 'Dr. Pending Review',
              email: 'pending@lifecare.test',
              registrationNumber: 'MC-100',
              issuingCouncil: 'State Council',
              specialization: 'Neurology',
              clinicName: 'Brain Clinic',
              credentialVerificationState: 'self_reported_unverified',
              status: 'pending',
            },
          ],
        };
      }
      return { logs: [] };
    });

    const view = renderAt('/admin/verifications');
    await act(async () => emitAuthState(adminUser));
    expect(await screen.findByText('Dr. Pending Review')).toBeInTheDocument();
    expect(
      screen.getByText(/Self-reported credentials are not proof of identity/i),
    ).toBeInTheDocument();
    expect(screen.getByText('Self-Reported (Unverified)')).toBeInTheDocument();
    expect(mocks.runTransaction).not.toHaveBeenCalled();
    expect(mocks.getMedicalRecords).not.toHaveBeenCalled();

    // Approve without method/evidence is blocked client-side before API call.
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    expect(
      await screen.findByText(/Select a verification method/i),
    ).toBeInTheDocument();

    fireEvent.change(
      screen.getByLabelText('Verification method for Dr. Pending Review'),
      { target: { value: 'official_council_portal' } },
    );
    fireEvent.change(
      screen.getByLabelText('Evidence reference for Dr. Pending Review'),
      { target: { value: 'MC-LOOKUP-2026-42' } },
    );

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    });
    expect(mocks.apiRequest).toHaveBeenCalledWith(
      adminUser,
      '/admin/doctors/doc-pending/decision',
      expect.objectContaining({
        method: 'POST',
        body: {
          decision: 'verified',
          reason: '',
          verificationMethod: 'official_council_portal',
          evidenceReference: 'MC-LOOKUP-2026-42',
        },
      }),
    );
    view.unmount();
  });

  it('TASK 1: immediately hides Patient A records when switching patient UID or consent ID and ignores delayed stale responses', async () => {
    const createDeferred = () => {
      let resolve;
      let reject;
      const promise = new Promise((res, rej) => {
        resolve = res;
        reject = rej;
      });
      return { promise, resolve, reject };
    };

    const verifiedDoctorUser = {
      uid: 'doc-verified',
      email: 'verified@lifecare.test',
      displayName: 'Dr. Verified',
      getIdToken: vi.fn().mockResolvedValue('tok-verified'),
      getIdTokenResult: vi.fn().mockResolvedValue({
        claims: { role: 'doctor', doctorStatus: 'verified' },
      }),
    };

    const responseA = {
      patient: { patientUid: 'pat-a', patientName: 'Patient A' },
      records: [
        {
          id: 'rec-a',
          title: 'Confidential Patient A Record',
          category: 'Laboratory Report',
          doctorName: 'Dr. Alpha',
          hospitalName: 'Alpha Clinic',
          visitDate: '2026-12-01',
          diagnosis: 'Private A note',
          verificationStatus: 'unverified',
        },
      ],
    };
    const responseB = {
      patient: { patientUid: 'pat-b', patientName: 'Patient B' },
      records: [
        {
          id: 'rec-b',
          title: 'Confidential Patient B Record',
          category: 'Prescription',
          doctorName: 'Dr. Beta',
          hospitalName: 'Beta Clinic',
          visitDate: '2026-12-02',
          diagnosis: 'Private B note',
          verificationStatus: 'unverified',
        },
      ],
    };
    const responseC2 = {
      patient: { patientUid: 'pat-b', patientName: 'Patient B' },
      records: [
        {
          id: 'rec-b2',
          title: 'Consent 2 Patient B Record',
          category: 'Consultation',
          doctorName: 'Dr. Gamma',
          hospitalName: 'Gamma Clinic',
          visitDate: '2026-12-03',
          diagnosis: 'Consent 2 note',
          verificationStatus: 'unverified',
        },
      ],
    };

    const deferredBPending = createDeferred();
    const deferredALate = createDeferred();
    const deferredBFirst = createDeferred();
    const deferredConsent1Late = createDeferred();
    const deferredConsent2 = createDeferred();

    let callNum = 0;
    mocks.apiRequest.mockImplementation(async () => {
      callNum += 1;
      if (callNum === 1 || callNum === 2) return responseA; // StrictMode mount (2 calls) or single load
      return responseB;
    });

    // Scenario 1: A loads -> navigate to B (pending) -> A hidden immediately -> B denied -> A stays hidden.
    mocks.apiRequest.mockReset();
    mocks.apiRequest.mockImplementation((_user, path) => {
      if (path.includes('pat-a') && path.includes('con-a1')) {
        return Promise.resolve(responseA);
      }
      if (path.includes('pat-b') && path.includes('con-b1')) {
        return deferredBPending.promise;
      }
      return deferredALate.promise;
    });

    const view = renderAt('/doctor/patients/pat-a/records?consentId=con-a1');
    await act(async () => emitAuthState(verifiedDoctorUser));
    expect(
      await screen.findByText('Confidential Patient A Record'),
    ).toBeInTheDocument();

    // Navigate on the same mounted component from Patient A to Patient B.
    await act(async () => {
      await view.router.navigate(
        '/doctor/patients/pat-b/records?consentId=con-b1',
      );
    });
    expect(
      screen.getByText('Verifying consent and loading records...'),
    ).toBeInTheDocument();
    expect(
      screen.queryByText('Confidential Patient A Record'),
    ).not.toBeInTheDocument();
    expect(screen.queryByText('Patient A')).not.toBeInTheDocument();

    // Reject Patient B -> A must stay hidden and B's error renders.
    await act(async () => {
      deferredBPending.reject(new Error('Patient consent has been revoked.'));
    });
    expect(
      await screen.findByText('Patient consent has been revoked.'),
    ).toBeInTheDocument();
    expect(
      screen.queryByText('Confidential Patient A Record'),
    ).not.toBeInTheDocument();
    expect(screen.queryByText('Private A note')).not.toBeInTheDocument();

    // Scenario 2: Delayed A response resolves AFTER B finishes -> must NOT overwrite B.
    mocks.apiRequest.mockImplementation((_user, path) => {
      if (path.includes('pat-a') && path.includes('con-a-slow')) {
        return deferredALate.promise;
      }
      if (path.includes('pat-b') && path.includes('con-b-fast')) {
        return deferredBFirst.promise;
      }
      if (path.includes('pat-b') && path.includes('con-b-c1')) {
        return deferredConsent1Late.promise;
      }
      return deferredConsent2.promise;
    });

    await act(async () => {
      await view.router.navigate(
        '/doctor/patients/pat-a/records?consentId=con-a-slow',
      );
    });
    expect(
      screen.getByText('Verifying consent and loading records...'),
    ).toBeInTheDocument();

    await act(async () => {
      await view.router.navigate(
        '/doctor/patients/pat-b/records?consentId=con-b-fast',
      );
    });
    await act(async () => {
      deferredBFirst.resolve(responseB);
    });
    expect(
      await screen.findByText('Confidential Patient B Record'),
    ).toBeInTheDocument();

    await act(async () => {
      deferredALate.resolve(responseA);
    });
    expect(
      screen.getByText('Confidential Patient B Record'),
    ).toBeInTheDocument();
    expect(
      screen.queryByText('Confidential Patient A Record'),
    ).not.toBeInTheDocument();

    // Scenario 3: Only consentId changes (same patientUid pat-b: con-b-c1 -> con-b-c2).
    await act(async () => {
      await view.router.navigate(
        '/doctor/patients/pat-b/records?consentId=con-b-c1',
      );
    });
    expect(
      screen.getByText('Verifying consent and loading records...'),
    ).toBeInTheDocument();
    expect(
      screen.queryByText('Confidential Patient B Record'),
    ).not.toBeInTheDocument();

    await act(async () => {
      await view.router.navigate(
        '/doctor/patients/pat-b/records?consentId=con-b-c2',
      );
    });
    await act(async () => {
      deferredConsent2.resolve(responseC2);
    });
    expect(
      await screen.findByText('Consent 2 Patient B Record'),
    ).toBeInTheDocument();

    await act(async () => {
      deferredConsent1Late.resolve(responseB);
    });
    expect(
      screen.getByText('Consent 2 Patient B Record'),
    ).toBeInTheDocument();
    expect(
      screen.queryByText('Confidential Patient B Record'),
    ).not.toBeInTheDocument();
    view.unmount();
  });
});
