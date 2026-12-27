import { StrictMode } from 'react';
import { createBrowserRouter, createMemoryRouter } from 'react-router-dom';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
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
  addMedicalRecord: vi.fn(),
  getMedicalRecords: vi.fn(),
  getMedicalRecordsPage: vi.fn(),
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
    addMedicalRecord: mocks.addMedicalRecord,
    getMedicalRecords: mocks.getMedicalRecords,
    getMedicalRecordsPage: async (user, opts) => {
      if (mocks.getMedicalRecordsPage.mockImplementation.length > 0 && mocks.getMedicalRecordsPage.getMockImplementation()) {
        return mocks.getMedicalRecordsPage(user, opts);
      }
      const records = await mocks.getMedicalRecords(user);
      return { records, lastDoc: null, hasMore: false };
    },
  };
});

import { AuthProvider } from './context/AuthContext.jsx';
import { MedicalRecordsProvider } from './context/MedicalRecordsContext.jsx';
import { useAuth } from './hooks/useAuth.js';
import { useMedicalRecords } from './hooks/useMedicalRecords.js';
import { appRoutes } from './routes/appRoutes.jsx';
import { AppRouter } from './routes/AppRouter.jsx';
import App from './App.jsx';

const patientA = {
  uid: 'uid-a',
  email: 'patient.a@example.com',
  displayName: 'Patient A',
};

const patientB = {
  uid: 'uid-b',
  email: 'patient.b@example.com',
  displayName: 'Patient B',
};

const recordA = {
  id: 'rec-a1',
  patientUid: 'uid-a',
  title: 'Patient A Blood Test',
  category: 'Laboratory Report',
  doctorName: 'Dr. Alpha',
  hospitalName: 'Alpha Clinic',
  visitDate: '2026-12-01',
  diagnosis: 'Confidential Patient A note',
  submittedByUid: 'uid-a',
  submittedByRole: 'patient',
  verificationStatus: 'unverified',
};

const recordB = {
  id: 'rec-b1',
  patientUid: 'uid-b',
  title: 'Patient B X-Ray',
  category: 'Radiology & Scans',
  doctorName: 'Dr. Beta',
  hospitalName: 'Beta Hospital',
  visitDate: '2026-12-02',
  diagnosis: 'Confidential Patient B note',
  submittedByUid: 'uid-b',
  submittedByRole: 'patient',
  verificationStatus: 'unverified',
};

const recordAPending = {
  id: 'rec-a2',
  patientUid: 'uid-a',
  title: 'Patient A Pending Record',
  category: 'Laboratory Report',
  doctorName: 'Dr. Alpha',
  hospitalName: 'Alpha Clinic',
  visitDate: '2026-12-20',
  diagnosis: 'Pending submission note',
  submittedByUid: 'uid-a',
  submittedByRole: 'patient',
  verificationStatus: 'unverified',
};

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function emitAuthState(user) {
  mocks.auth.currentUser = user;
  for (const listener of [...mocks.authListeners]) {
    listener(user);
  }
}

function renderApp(initialPath = '/') {
  const router = createMemoryRouter(appRoutes, {
    initialEntries: [initialPath],
  });
  return render(
    <StrictMode>
      <AuthProvider>
        <App router={router} />
      </AuthProvider>
    </StrictMode>,
  );
}

function renderMemoryApp(initialEntries = ['/']) {
  const router = createMemoryRouter(appRoutes, { initialEntries });
  const utils = render(
    <StrictMode>
      <AuthProvider>
        <App router={router} />
      </AuthProvider>
    </StrictMode>,
  );
  return { ...utils, router };
}

async function openMedicalRecordsSection() {
  const nav = await screen.findByRole('navigation', {
    name: 'Dashboard navigation',
  });
  fireEvent.click(within(nav).getByRole('link', { name: /medical records/i }));
}

async function openProfileSection() {
  const nav = await screen.findByRole('navigation', {
    name: 'Dashboard navigation',
  });
  fireEvent.click(within(nav).getByRole('link', { name: /my profile/i }));
}

function fillNewRecordForm(title, visitDate) {
  fireEvent.click(screen.getByRole('button', { name: '+ Add Record' }));
  fireEvent.change(screen.getByLabelText('Record Title'), {
    target: { value: title },
  });
  fireEvent.change(screen.getByLabelText('Visit Date'), {
    target: { value: visitDate },
  });
}

describe('App patient account-switch record isolation', () => {
  let consoleErrorSpy;

  beforeEach(() => {
    window.history.pushState({}, '', '/');
    mocks.auth.currentUser = null;
    mocks.authListeners.clear();
    consoleErrorSpy = null;

    mocks.onAuthStateChanged.mockImplementation((_auth, callback) => {
      mocks.authListeners.add(callback);
      return () => {
        mocks.authListeners.delete(callback);
      };
    });

    mocks.doc.mockImplementation((_db, collectionName, id) => ({
      collectionName,
      id,
    }));

    mocks.runTransaction.mockImplementation(async (_db, updateFn) =>
      updateFn({
        get: async (ref) => ({
          data: () => ({
            patientId: `LC-${ref.id}`,
            fullName: ref.id === patientA.uid ? 'Patient A' : 'Patient B',
            phoneNumber: ref.id === patientA.uid ? '555-0100' : '555-0200',
          }),
        }),
        set: vi.fn(),
      }),
    );

    mocks.updateDoc.mockResolvedValue(undefined);

    mocks.signOut.mockImplementation(async () => {
      emitAuthState(null);
    });

    mocks.getMedicalRecords.mockResolvedValue([]);
    mocks.addMedicalRecord.mockResolvedValue({ id: 'new-rec' });
  });

  afterEach(() => {
    if (consoleErrorSpy) {
      consoleErrorSpy.mockRestore();
      consoleErrorSpy = null;
    }
    mocks.auth.currentUser = null;
    mocks.authListeners.clear();
  });

  it("1. displays Patient A's records correctly", async () => {
    mocks.getMedicalRecords.mockImplementation(async (user) =>
      user.uid === patientA.uid ? [recordA] : [],
    );

    renderApp();
    await act(async () => {
      emitAuthState(patientA);
    });

    await openMedicalRecordsSection();

    expect(await screen.findByText('Patient A Blood Test')).toBeInTheDocument();
    expect(screen.getByText('Doctor: Dr. Alpha')).toBeInTheDocument();
    expect(screen.getByText('Hospital: Alpha Clinic')).toBeInTheDocument();
    expect(screen.getByText('Confidential Patient A note')).toBeInTheDocument();
    expect(screen.queryByText('Patient B X-Ray')).not.toBeInTheDocument();
  });

  it("2. immediately hides Patient A's records when switching A -> B while B's query is pending", async () => {
    const deferredB = createDeferred();
    mocks.getMedicalRecords.mockImplementation((user) => {
      if (user.uid === patientA.uid) {
        return Promise.resolve([recordA]);
      }
      return deferredB.promise;
    });

    renderApp();
    await act(async () => {
      emitAuthState(patientA);
    });
    await openMedicalRecordsSection();
    expect(await screen.findByText('Patient A Blood Test')).toBeInTheDocument();

    await act(async () => {
      emitAuthState(patientB);
    });

    expect(await screen.findByText('Loading medical records...')).toBeInTheDocument();
    expect(screen.queryByText('Patient A Blood Test')).not.toBeInTheDocument();

    await act(async () => {
      deferredB.resolve([recordB]);
    });

    expect(await screen.findByText('Patient B X-Ray')).toBeInTheDocument();
    expect(screen.queryByText('Patient A Blood Test')).not.toBeInTheDocument();
  });

  it("3. prevents a delayed Patient A query from overwriting Patient B's records", async () => {
    const deferredA = createDeferred();
    const deferredB = createDeferred();
    mocks.getMedicalRecords.mockImplementation((user) =>
      user.uid === patientA.uid ? deferredA.promise : deferredB.promise,
    );

    renderApp();
    await act(async () => {
      emitAuthState(patientA);
    });
    await openMedicalRecordsSection();
    expect(screen.getByText('Loading medical records...')).toBeInTheDocument();

    await act(async () => {
      emitAuthState(patientB);
    });
    await act(async () => {
      deferredB.resolve([recordB]);
    });
    expect(await screen.findByText('Patient B X-Ray')).toBeInTheDocument();

    await act(async () => {
      deferredA.resolve([recordA]);
    });

    expect(screen.getByText('Patient B X-Ray')).toBeInTheDocument();
    expect(screen.queryByText('Patient A Blood Test')).not.toBeInTheDocument();
  });

  it("4. does not reveal Patient A's records when Patient B's query fails", async () => {
    consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.getMedicalRecords.mockImplementation((user) => {
      if (user.uid === patientA.uid) {
        return Promise.resolve([recordA]);
      }
      return Promise.reject(new Error('Simulated Firestore failure'));
    });

    renderApp();
    await act(async () => {
      emitAuthState(patientA);
    });
    await openMedicalRecordsSection();
    expect(await screen.findByText('Patient A Blood Test')).toBeInTheDocument();

    await act(async () => {
      emitAuthState(patientB);
    });

    expect(
      await screen.findByText(
        'Unable to load medical records. Please try again.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText('Patient A Blood Test')).not.toBeInTheDocument();
    expect(
      screen.getByText('No medical records have been added yet.'),
    ).toBeInTheDocument();
  });

  it('5. clears records and patient-specific errors on logout', async () => {
    consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    let shouldFailSave = true;
    mocks.getMedicalRecords.mockImplementation(async (user) =>
      user.uid === patientA.uid ? [recordA] : [],
    );
    mocks.addMedicalRecord.mockImplementation(async () => {
      if (shouldFailSave) {
        throw new Error('Save failed');
      }
      return { id: 'saved' };
    });

    renderApp();
    await act(async () => {
      emitAuthState(patientA);
    });
    await openMedicalRecordsSection();
    expect(await screen.findByText('Patient A Blood Test')).toBeInTheDocument();

    fillNewRecordForm('Patient A Draft', '2026-12-20');
    fireEvent.click(screen.getByRole('button', { name: 'Save Record' }));
    expect(
      await screen.findByText(
        'Unable to save medical record. Please try again.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByText('Patient A Blood Test')).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /log out/i }));
    });

    expect(await screen.findByText('Welcome Back')).toBeInTheDocument();
    expect(screen.queryByText('Patient A Blood Test')).not.toBeInTheDocument();
    expect(
      screen.queryByText('Unable to save medical record. Please try again.'),
    ).not.toBeInTheDocument();

    shouldFailSave = false;
    mocks.getMedicalRecords.mockResolvedValue([]);
    await act(async () => {
      emitAuthState(patientA);
    });
    await openMedicalRecordsSection();

    expect(
      await screen.findByText('No medical records have been added yet.'),
    ).toBeInTheDocument();
    expect(screen.queryByText('Patient A Blood Test')).not.toBeInTheDocument();
    expect(
      screen.queryByText('Unable to save medical record. Please try again.'),
    ).not.toBeInTheDocument();
  });

  it("6. displays only Patient A's records when switching B -> A (and ignores stale earlier A loads)", async () => {
    const staleDeferredA = createDeferred();
    const deferredB = createDeferred();
    const freshDeferredA = createDeferred();
    let aCalls = 0;

    mocks.getMedicalRecords.mockImplementation((user) => {
      if (user.uid === patientA.uid) {
        aCalls += 1;
        return aCalls === 1 ? staleDeferredA.promise : freshDeferredA.promise;
      }
      return deferredB.promise;
    });

    renderApp();
    // Initial A load remains pending (stale).
    await act(async () => {
      emitAuthState(patientA);
    });
    await openMedicalRecordsSection();

    // Switch A -> B and resolve B.
    await act(async () => {
      emitAuthState(patientB);
    });
    await act(async () => {
      deferredB.resolve([recordB]);
    });
    expect(await screen.findByText('Patient B X-Ray')).toBeInTheDocument();

    // Switch B -> A; B must disappear immediately while fresh A loads.
    await act(async () => {
      emitAuthState(patientA);
    });
    expect(await screen.findByText('Loading medical records...')).toBeInTheDocument();
    expect(screen.queryByText('Patient B X-Ray')).not.toBeInTheDocument();

    // Resolve stale A query with wrong/outdated data (must be ignored).
    await act(async () => {
      staleDeferredA.resolve([
        { ...recordA, id: 'rec-stale', title: 'Stale Patient A Record' },
      ]);
    });
    expect(screen.queryByText('Stale Patient A Record')).not.toBeInTheDocument();
    expect(screen.getByText('Loading medical records...')).toBeInTheDocument();

    // Resolve fresh A query.
    await act(async () => {
      freshDeferredA.resolve([recordA]);
    });
    expect(await screen.findByText('Patient A Blood Test')).toBeInTheDocument();
    expect(screen.queryByText('Patient B X-Ray')).not.toBeInTheDocument();
    expect(screen.queryByText('Stale Patient A Record')).not.toBeInTheDocument();
  });

  it("7. prevents a pending Patient A record submission from modifying Patient B's UI", async () => {
    consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const deferredAdd = createDeferred();
    const deferredRefreshA = createDeferred();
    let aFetchCount = 0;

    mocks.addMedicalRecord.mockImplementation(() => deferredAdd.promise);
    mocks.getMedicalRecords.mockImplementation((user) => {
      if (user.uid === patientA.uid) {
        aFetchCount += 1;
        return aFetchCount === 1
          ? Promise.resolve([recordA])
          : deferredRefreshA.promise;
      }
      return Promise.resolve([recordB]);
    });

    renderApp();
    await act(async () => {
      emitAuthState(patientA);
    });
    await openMedicalRecordsSection();
    expect(await screen.findByText('Patient A Blood Test')).toBeInTheDocument();

    fillNewRecordForm('Patient A Pending Record', '2026-12-20');
    fireEvent.click(screen.getByRole('button', { name: 'Save Record' }));
    expect(screen.getByRole('button', { name: 'Saving...' })).toBeDisabled();

    // Switch to Patient B while Patient A's addMedicalRecord is still pending.
    await act(async () => {
      emitAuthState(patientB);
    });

    expect(await screen.findByText('Patient B X-Ray')).toBeInTheDocument();
    expect(screen.queryByText('Patient A Blood Test')).not.toBeInTheDocument();
    expect(
      screen.queryByText('Patient A Pending Record'),
    ).not.toBeInTheDocument();
    // Form draft and Saving... state were reset by key={currentUserUid} & resetRecordsForUid.
    expect(screen.getByRole('button', { name: '+ Add Record' })).toBeInTheDocument();
    expect(screen.queryByLabelText('Record Title')).not.toBeInTheDocument();

    // Resolve Patient A's pending add and verify it does not trigger refresh or touch B's UI.
    await act(async () => {
      deferredAdd.resolve({ id: 'rec-a2' });
    });
    expect(aFetchCount).toBe(1);
    expect(screen.getByText('Patient B X-Ray')).toBeInTheDocument();
    expect(
      screen.queryByText('Unable to save medical record. Please try again.'),
    ).not.toBeInTheDocument();

    // Also test switching to Patient B during the post-add refresh query.
    const deferredAdd2 = createDeferred();
    const deferredRefreshB = createDeferred();
    let refreshBStarted = false;
    mocks.addMedicalRecord.mockImplementationOnce(() => deferredAdd2.promise);
    mocks.getMedicalRecords.mockImplementationOnce((user) => {
      if (user.uid === patientB.uid) {
        refreshBStarted = true;
      }
      return deferredRefreshB.promise;
    });
    mocks.getMedicalRecords.mockImplementationOnce(() => Promise.resolve([recordA]));

    fillNewRecordForm('Patient B Pending Record', '2026-12-21');
    fireEvent.click(screen.getByRole('button', { name: 'Save Record' }));
    await act(async () => {
      deferredAdd2.resolve({ id: 'rec-b2' });
    });
    // Confirm the post-add refresh query for Patient B actually started before switching to A.
    expect(refreshBStarted).toBe(true);
    expect(mocks.getMedicalRecords).toHaveBeenLastCalledWith(patientB);

    // Now post-add getMedicalRecords(patientB) is pending; switch to Patient A.
    await act(async () => {
      emitAuthState(patientA);
    });
    expect(await screen.findByText('Patient A Blood Test')).toBeInTheDocument();
    expect(screen.queryByText('Patient B X-Ray')).not.toBeInTheDocument();

    await act(async () => {
      deferredRefreshB.resolve([recordB, recordAPending]);
    });
    expect(screen.getByText('Patient A Blood Test')).toBeInTheDocument();
    expect(screen.queryByText('Patient B X-Ray')).not.toBeInTheDocument();
    expect(
      screen.queryByText('Patient A Pending Record'),
    ).not.toBeInTheDocument();
  });

  it('hardening: ignores a late logout completion after another patient has signed in', async () => {
    const deferredSignOut = createDeferred();
    const deferredB = createDeferred();
    mocks.signOut.mockImplementationOnce(() => deferredSignOut.promise);
    mocks.getMedicalRecords.mockImplementation((user) =>
      user.uid === patientA.uid ? Promise.resolve([recordA]) : deferredB.promise,
    );

    renderApp();
    await act(async () => {
      emitAuthState(patientA);
    });
    await openMedicalRecordsSection();
    expect(await screen.findByText('Patient A Blood Test')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /log out/i }));
    // Simulate Patient B signing in before handleLogout's await resumes.
    await act(async () => {
      emitAuthState(patientB);
    });
    await act(async () => {
      deferredSignOut.resolve();
    });
    await act(async () => {
      deferredB.resolve([recordB]);
    });

    expect(await screen.findByText('Patient B X-Ray')).toBeInTheDocument();
    expect(screen.queryByText('Patient A Blood Test')).not.toBeInTheDocument();
  });

  it('hardening: filters out records whose patientUid does not match the active user', async () => {
    mocks.getMedicalRecords.mockImplementation(async (user) =>
      user.uid === patientB.uid ? [recordB, recordA] : [recordA],
    );

    renderApp();
    await act(async () => {
      emitAuthState(patientB);
    });
    await openMedicalRecordsSection();

    expect(await screen.findByText('Patient B X-Ray')).toBeInTheDocument();
    expect(screen.queryByText('Patient A Blood Test')).not.toBeInTheDocument();
  });

  it('recovers cleanly to login when a persisted session has an invalid refresh token', async () => {
    const staleUser = {
      uid: 'uid-stale',
      email: 'stale@example.com',
      displayName: 'Stale User',
      getIdToken: vi
        .fn()
        .mockRejectedValue({ code: 'auth/invalid-refresh-token' }),
    };

    renderApp();
    await act(async () => {
      emitAuthState(staleUser);
    });

    expect(await screen.findByText('Welcome Back')).toBeInTheDocument();
    expect(mocks.signOut).toHaveBeenCalledTimes(1);
    expect(mocks.runTransaction).not.toHaveBeenCalled();
    expect(mocks.getMedicalRecords).not.toHaveBeenCalled();
  });

  it("ignores Patient A's delayed profile save success after switching to Patient B", async () => {
    const deferredSave = createDeferred();
    mocks.updateDoc.mockImplementationOnce(() => deferredSave.promise);

    renderApp();
    await act(async () => {
      emitAuthState(patientA);
    });
    await openProfileSection();
    expect(await screen.findByText('555-0100')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Edit Details' }));
    fireEvent.change(screen.getByLabelText('Full Name'), {
      target: { value: 'Alice Updated' },
    });
    fireEvent.change(screen.getByLabelText('Phone Number'), {
      target: { value: '555-9999' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));

    expect(mocks.updateDoc).toHaveBeenCalledTimes(1);
    expect(mocks.updateDoc).toHaveBeenCalledWith(
      { collectionName: 'users', id: patientA.uid },
      { fullName: 'Alice Updated', phoneNumber: '555-9999' },
    );
    expect(screen.getByRole('button', { name: 'Saving...' })).toBeDisabled();

    // Switch directly A -> B while Patient A's profile save is still pending.
    await act(async () => {
      emitAuthState(patientB);
    });
    expect(await screen.findByText('555-0200')).toBeInTheDocument();
    expect(screen.getAllByText('Patient B').length).toBeGreaterThan(0);

    // Open edit mode as Patient B to verify A's resolution does not exit edit mode.
    fireEvent.click(screen.getByRole('button', { name: 'Edit Details' }));
    expect(screen.getByLabelText('Full Name')).toHaveValue('Patient B');
    expect(screen.getByRole('button', { name: 'Save Changes' })).toBeEnabled();

    await act(async () => {
      deferredSave.resolve();
    });

    expect(screen.getByLabelText('Full Name')).toHaveValue('Patient B');
    expect(screen.getByLabelText('Phone Number')).toHaveValue('555-0200');
    expect(screen.getByRole('button', { name: 'Save Changes' })).toBeEnabled();
    expect(screen.queryByText('Alice Updated')).not.toBeInTheDocument();
    expect(screen.queryByText('555-9999')).not.toBeInTheDocument();
    expect(
      screen.queryByText('Your profile has been saved.'),
    ).not.toBeInTheDocument();
  });

  it("ignores Patient A's delayed profile save rejection after switching to Patient B", async () => {
    const deferredSave = createDeferred();
    mocks.updateDoc.mockImplementationOnce(() => deferredSave.promise);

    renderApp();
    await act(async () => {
      emitAuthState(patientA);
    });
    await openProfileSection();
    expect(await screen.findByText('555-0100')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Edit Details' }));
    fireEvent.change(screen.getByLabelText('Full Name'), {
      target: { value: 'Alice Rejected' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    expect(screen.getByRole('button', { name: 'Saving...' })).toBeDisabled();

    await act(async () => {
      emitAuthState(patientB);
    });
    expect(await screen.findByText('555-0200')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Edit Details' }));

    await act(async () => {
      deferredSave.reject({ code: 'permission-denied' });
    });

    expect(screen.getByLabelText('Full Name')).toHaveValue('Patient B');
    expect(screen.getByLabelText('Phone Number')).toHaveValue('555-0200');
    expect(screen.getByRole('button', { name: 'Save Changes' })).toBeEnabled();
    expect(
      screen.queryByText('You do not have permission to update this profile.'),
    ).not.toBeInTheDocument();
  });

  it('ignores a pending profile save that settles after logout', async () => {
    const deferredSave = createDeferred();
    mocks.updateDoc.mockImplementationOnce(() => deferredSave.promise);

    renderApp();
    await act(async () => {
      emitAuthState(patientA);
    });
    await openProfileSection();
    expect(await screen.findByText('555-0100')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Edit Details' }));
    fireEvent.change(screen.getByLabelText('Full Name'), {
      target: { value: 'Alice After Logout' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    expect(screen.getByRole('button', { name: 'Saving...' })).toBeDisabled();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /log out/i }));
    });
    expect(await screen.findByText('Welcome Back')).toBeInTheDocument();

    await act(async () => {
      deferredSave.resolve();
    });

    await act(async () => {
      emitAuthState(patientB);
    });
    await openProfileSection();
    expect(await screen.findByText('555-0200')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Edit Details' })).toBeInTheDocument();
    expect(screen.queryByText('Alice After Logout')).not.toBeInTheDocument();
    expect(
      screen.queryByText('Your profile has been saved.'),
    ).not.toBeInTheDocument();
  });

  it('ignores a delayed Patient A profile load resolving after switching to Patient B', async () => {
    const deferredProfileA = createDeferred();
    mocks.runTransaction.mockImplementation(async (_db, updateFn) =>
      updateFn({
        get: async (ref) => {
          if (ref.id === patientA.uid) {
            return deferredProfileA.promise;
          }
          return {
            data: () => ({
              patientId: 'LC-uid-b',
              fullName: 'Patient B',
              phoneNumber: '555-0200',
            }),
          };
        },
        set: vi.fn(),
      }),
    );

    renderApp();
    await act(async () => {
      emitAuthState(patientA);
    });
    expect(
      screen.getByText('Loading your LifeCare account...'),
    ).toBeInTheDocument();

    await act(async () => {
      emitAuthState(patientB);
    });
    await openProfileSection();
    expect(await screen.findByText('LC-uid-b')).toBeInTheDocument();
    expect(screen.getByText('555-0200')).toBeInTheDocument();

    await act(async () => {
      deferredProfileA.resolve({
        data: () => ({
          patientId: 'LC-uid-a',
          fullName: 'Patient A Delayed',
          phoneNumber: '555-0199',
        }),
      });
    });

    expect(screen.getByText('LC-uid-b')).toBeInTheDocument();
    expect(screen.getByText('555-0200')).toBeInTheDocument();
    expect(screen.queryByText('LC-uid-a')).not.toBeInTheDocument();
    expect(screen.queryByText('Patient A Delayed')).not.toBeInTheDocument();
    expect(screen.queryByText('555-0199')).not.toBeInTheDocument();
  });

  it('ignores a pending medical-record query that resolves after logout', async () => {
    const deferredQueryA = createDeferred();
    mocks.getMedicalRecords.mockImplementation((user) =>
      user.uid === patientA.uid ? deferredQueryA.promise : Promise.resolve([]),
    );

    renderApp();
    await act(async () => {
      emitAuthState(patientA);
    });
    await openMedicalRecordsSection();
    expect(screen.getByText('Loading medical records...')).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /log out/i }));
    });
    expect(await screen.findByText('Welcome Back')).toBeInTheDocument();

    await act(async () => {
      deferredQueryA.resolve([recordA]);
    });

    await act(async () => {
      emitAuthState(patientB);
    });
    await openMedicalRecordsSection();
    expect(
      await screen.findByText('No medical records have been added yet.'),
    ).toBeInTheDocument();
    expect(screen.queryByText('Patient A Blood Test')).not.toBeInTheDocument();
  });

  it('ignores a pending medical-record submission that resolves after logout', async () => {
    const deferredAdd = createDeferred();
    let aFetchCount = 0;
    mocks.addMedicalRecord.mockImplementationOnce(() => deferredAdd.promise);
    mocks.getMedicalRecords.mockImplementation((user) => {
      if (user.uid === patientA.uid) {
        aFetchCount += 1;
        return Promise.resolve([recordA]);
      }
      return Promise.resolve([recordB]);
    });

    renderApp();
    await act(async () => {
      emitAuthState(patientA);
    });
    await openMedicalRecordsSection();
    expect(await screen.findByText('Patient A Blood Test')).toBeInTheDocument();

    fillNewRecordForm('Patient A Pending Logout', '2026-12-22');
    fireEvent.click(screen.getByRole('button', { name: 'Save Record' }));
    expect(screen.getByRole('button', { name: 'Saving...' })).toBeDisabled();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /log out/i }));
    });
    expect(await screen.findByText('Welcome Back')).toBeInTheDocument();

    await act(async () => {
      deferredAdd.resolve({ id: 'rec-a-after-logout' });
    });
    expect(aFetchCount).toBe(1);

    await act(async () => {
      emitAuthState(patientB);
    });
    await openMedicalRecordsSection();
    expect(await screen.findByText('Patient B X-Ray')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '+ Add Record' })).toBeEnabled();
    expect(screen.queryByText('Patient A Blood Test')).not.toBeInTheDocument();
    expect(
      screen.queryByText('Patient A Pending Logout'),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText('Unable to save medical record. Please try again.'),
    ).not.toBeInTheDocument();
  });

  it("ignores Patient A's pending medical-record submission rejection after switching to Patient B", async () => {
    consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const deferredAdd = createDeferred();
    mocks.addMedicalRecord.mockImplementationOnce(() => deferredAdd.promise);
    mocks.getMedicalRecords.mockImplementation((user) =>
      user.uid === patientA.uid
        ? Promise.resolve([recordA])
        : Promise.resolve([recordB]),
    );

    renderApp();
    await act(async () => {
      emitAuthState(patientA);
    });
    await openMedicalRecordsSection();
    expect(await screen.findByText('Patient A Blood Test')).toBeInTheDocument();

    fillNewRecordForm('Patient A Rejected Record', '2026-12-23');
    fireEvent.click(screen.getByRole('button', { name: 'Save Record' }));
    expect(screen.getByRole('button', { name: 'Saving...' })).toBeDisabled();

    await act(async () => {
      emitAuthState(patientB);
    });
    expect(await screen.findByText('Patient B X-Ray')).toBeInTheDocument();

    await act(async () => {
      deferredAdd.reject(new Error('Delayed submission failure'));
    });

    expect(screen.getByText('Patient B X-Ray')).toBeInTheDocument();
    expect(screen.queryByText('Patient A Blood Test')).not.toBeInTheDocument();
    expect(
      screen.queryByText('Unable to save medical record. Please try again.'),
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '+ Add Record' }));
    expect(screen.getByRole('button', { name: 'Save Record' })).toBeEnabled();
  });

  it('ignores a stale Patient A profile load resolving after A -> B -> A completes', async () => {
    const staleDeferredProfileA = createDeferred();
    const freshDeferredProfileA = createDeferred();
    let aProfileLoadCalls = 0;

    mocks.runTransaction.mockImplementation(async (_db, updateFn) =>
      updateFn({
        get: async (ref) => {
          if (ref.id === patientA.uid) {
            aProfileLoadCalls += 1;
            if (aProfileLoadCalls === 1) {
              return {
                data: () => ({
                  patientId: 'LC-uid-a',
                  fullName: 'Patient A Initial',
                  phoneNumber: '555-0100',
                }),
              };
            }
            if (aProfileLoadCalls === 2) {
              return staleDeferredProfileA.promise;
            }
            return freshDeferredProfileA.promise;
          }

          return {
            data: () => ({
              patientId: 'LC-uid-b',
              fullName: 'Patient B',
              phoneNumber: '555-0200',
            }),
          };
        },
        set: vi.fn(),
      }),
    );

    renderApp();

    // 1. Patient A authenticates and initial profile finishes loading.
    await act(async () => {
      emitAuthState(patientA);
    });
    await openProfileSection();
    expect(await screen.findByText('LC-uid-a')).toBeInTheDocument();
    expect(screen.getByText('555-0100')).toBeInTheDocument();
    expect(screen.getAllByText('Patient A Initial').length).toBeGreaterThan(0);

    // 2. Re-authenticate as Patient A (via sign-out/sign-in) to start a delayed profile load.
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /log out/i }));
    });
    expect(await screen.findByText('Welcome Back')).toBeInTheDocument();

    await act(async () => {
      emitAuthState(patientA);
    });
    expect(aProfileLoadCalls).toBe(2);
    expect(
      screen.getByText('Loading your LifeCare account...'),
    ).toBeInTheDocument();

    // 3-4. Switch to Patient B and confirm Patient B's profile loads successfully.
    await act(async () => {
      emitAuthState(patientB);
    });
    await openProfileSection();
    expect(await screen.findByText('LC-uid-b')).toBeInTheDocument();
    expect(screen.getByText('555-0200')).toBeInTheDocument();
    expect(screen.getAllByText('Patient B').length).toBeGreaterThan(0);

    // 5. Switch back to Patient A, starting a distinct new profile load.
    await act(async () => {
      emitAuthState(patientA);
    });
    expect(aProfileLoadCalls).toBe(3);
    expect(
      screen.getByText('Loading your LifeCare account...'),
    ).toBeInTheDocument();

    // 6. Complete the latest Patient A profile load.
    await act(async () => {
      freshDeferredProfileA.resolve({
        data: () => ({
          patientId: 'LC-uid-a-latest',
          fullName: 'Patient A Latest',
          phoneNumber: '555-0199',
        }),
      });
    });
    await openProfileSection();
    expect(await screen.findByText('LC-uid-a-latest')).toBeInTheDocument();
    expect(screen.getByText('555-0199')).toBeInTheDocument();
    expect(screen.getAllByText('Patient A Latest').length).toBeGreaterThan(0);
    expect(
      screen.queryByText('Loading your LifeCare account...'),
    ).not.toBeInTheDocument();

    // 7-8. Resolve the stale Patient A profile load from step 2 and confirm state is untouched.
    await act(async () => {
      staleDeferredProfileA.resolve({
        data: () => ({
          patientId: 'LC-uid-a-stale',
          fullName: 'Patient A Stale',
          phoneNumber: '555-0000',
        }),
      });
    });

    expect(screen.getByText('LC-uid-a-latest')).toBeInTheDocument();
    expect(screen.getByText('555-0199')).toBeInTheDocument();
    expect(screen.getAllByText('Patient A Latest').length).toBeGreaterThan(0);
    expect(screen.queryByText('LC-uid-a-stale')).not.toBeInTheDocument();
    expect(screen.queryByText('Patient A Stale')).not.toBeInTheDocument();
    expect(screen.queryByText('555-0000')).not.toBeInTheDocument();
    expect(
      screen.queryByText('Loading your LifeCare account...'),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText(
        'We could not load your Patient ID. Check your connection or contact support.',
      ),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText('Your profile has been saved.'),
    ).not.toBeInTheDocument();

    // Confirm edit draft reflects latest Patient A profile state.
    fireEvent.click(screen.getByRole('button', { name: 'Edit Details' }));
    expect(screen.getByLabelText('Full Name')).toHaveValue('Patient A Latest');
    expect(screen.getByLabelText('Phone Number')).toHaveValue('555-0199');
  });
});

describe('AuthContext lifecycle and session isolation', () => {
  let consoleErrorSpy;

  beforeEach(() => {
    window.history.pushState({}, '', '/');
    mocks.auth.currentUser = null;
    mocks.authListeners.clear();
    consoleErrorSpy = null;

    mocks.onAuthStateChanged.mockImplementation((_auth, callback) => {
      mocks.authListeners.add(callback);
      return () => {
        mocks.authListeners.delete(callback);
      };
    });

    mocks.doc.mockImplementation((_db, collectionName, id) => ({
      collectionName,
      id,
    }));

    mocks.runTransaction.mockImplementation(async (_db, updateFn) =>
      updateFn({
        get: async (ref) => ({
          data: () => ({
            patientId: `LC-${ref.id}`,
            fullName: ref.id === patientA.uid ? 'Patient A' : 'Patient B',
            phoneNumber: ref.id === patientA.uid ? '555-0100' : '555-0200',
          }),
        }),
        set: vi.fn(),
      }),
    );

    mocks.updateDoc.mockResolvedValue(undefined);
    mocks.signInWithEmailAndPassword.mockReset();
    mocks.createUserWithEmailAndPassword.mockReset();
    mocks.updateProfile.mockReset();
    mocks.signOut.mockReset();
    mocks.signOut.mockImplementation(async () => {
      emitAuthState(null);
    });
    mocks.getMedicalRecords.mockReset();
    mocks.getMedicalRecords.mockResolvedValue([]);
    mocks.addMedicalRecord.mockReset();
    mocks.addMedicalRecord.mockResolvedValue({ id: 'new-rec' });
  });

  afterEach(() => {
    if (consoleErrorSpy) {
      consoleErrorSpy.mockRestore();
      consoleErrorSpy = null;
    }
    mocks.auth.currentUser = null;
    mocks.authListeners.clear();
  });

  it('cleans up auth listeners properly under StrictMode and leaves none on unmount', async () => {
    const capturedListeners = [];
    mocks.onAuthStateChanged.mockImplementation((_auth, callback) => {
      capturedListeners.push(callback);
      mocks.authListeners.add(callback);
      return () => {
        mocks.authListeners.delete(callback);
      };
    });

    const { unmount } = renderApp();

    // StrictMode mounts, cleans up, and remounts the provider effect once.
    expect(mocks.onAuthStateChanged).toHaveBeenCalledTimes(2);
    expect(mocks.authListeners.size).toBe(1);
    expect(mocks.authListeners.has(capturedListeners[0])).toBe(false);
    expect(mocks.authListeners.has(capturedListeners[1])).toBe(true);

    unmount();
    expect(mocks.authListeners.size).toBe(0);

    // Calling a previously registered listener after unmount must be ignored.
    await act(async () => {
      capturedListeners[1](patientA);
    });
    expect(mocks.runTransaction).not.toHaveBeenCalled();
    expect(mocks.getMedicalRecords).not.toHaveBeenCalled();
  });

  it('handles login success and error feedback through AuthContext', async () => {
    mocks.signInWithEmailAndPassword.mockRejectedValueOnce({
      code: 'auth/wrong-password',
    });
    mocks.signInWithEmailAndPassword.mockImplementationOnce(async () => {
      emitAuthState(patientA);
      return { user: patientA };
    });

    renderApp('/login');
    await act(async () => {
      emitAuthState(null);
    });

    expect(screen.getByText('Welcome Back')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Email Address'), {
      target: { value: '  patient.a@example.com  ' },
    });
    fireEvent.change(screen.getByLabelText('Password'), {
      target: { value: 'wrongpass' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Log In' }));

    expect(
      await screen.findByText(
        'The email or password is incorrect. Please try again.',
      ),
    ).toBeInTheDocument();
    expect(mocks.signInWithEmailAndPassword).toHaveBeenCalledWith(
      mocks.auth,
      'patient.a@example.com',
      'wrongpass',
    );

    fireEvent.change(screen.getByLabelText('Password'), {
      target: { value: 'correctpass' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Log In' }));

    expect(await screen.findByText('Hello, Patient A')).toBeInTheDocument();
    expect(mocks.signInWithEmailAndPassword).toHaveBeenLastCalledWith(
      mocks.auth,
      'patient.a@example.com',
      'correctpass',
    );
  });

  it('handles registration through AuthContext with profile initialization and without duplicate session resets', async () => {
    const newUser = {
      uid: 'uid-new',
      email: 'new.patient@example.com',
      displayName: '',
    };

    mocks.createUserWithEmailAndPassword.mockImplementationOnce(async () => {
      mocks.auth.currentUser = newUser;
      return { user: newUser };
    });
    mocks.updateProfile.mockResolvedValueOnce(undefined);
    mocks.runTransaction.mockImplementationOnce(async (_db, updateFn) =>
      updateFn({
        get: async () => ({ data: () => ({}) }),
        set: vi.fn(),
      }),
    );

    renderApp('/register');
    await act(async () => {
      emitAuthState(null);
    });

    fireEvent.change(screen.getByLabelText('Full Name'), {
      target: { value: 'New Patient' },
    });
    fireEvent.change(screen.getByLabelText('Email Address'), {
      target: { value: 'new.patient@example.com' },
    });
    fireEvent.change(screen.getByLabelText('Password'), {
      target: { value: 'password123' },
    });
    fireEvent.change(screen.getByLabelText('Confirm Password'), {
      target: { value: 'password123' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create Account' }));

    expect(await screen.findByText('Hello, New Patient')).toBeInTheDocument();
    expect(mocks.createUserWithEmailAndPassword).toHaveBeenCalledWith(
      mocks.auth,
      'new.patient@example.com',
      'password123',
    );
    expect(mocks.updateProfile).toHaveBeenCalledWith(newUser, {
      displayName: 'New Patient',
    });

    await openProfileSection();
    expect(await screen.findByText('LC-uid-new')).toBeInTheDocument();
    expect(screen.getAllByText('New Patient').length).toBeGreaterThan(0);

    // Also verify registration when onAuthStateChanged fires during creation.
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /log out/i }));
    });
    fireEvent.click(
      await screen.findByRole('link', { name: 'Create an account' }),
    );

    const newUser2 = {
      uid: 'uid-new-2',
      email: 'second@example.com',
      displayName: '',
    };
    mocks.getMedicalRecords.mockClear();
    mocks.createUserWithEmailAndPassword.mockImplementationOnce(async () => {
      emitAuthState(newUser2);
      return { user: newUser2 };
    });
    mocks.updateProfile.mockResolvedValueOnce(undefined);
    mocks.runTransaction.mockImplementation(async (_db, updateFn) =>
      updateFn({
        get: async () => ({
          data: () => ({ fullName: 'Second Patient' }),
        }),
        set: vi.fn(),
      }),
    );

    fireEvent.change(screen.getByLabelText('Full Name'), {
      target: { value: 'Second Patient' },
    });
    fireEvent.change(screen.getByLabelText('Email Address'), {
      target: { value: 'second@example.com' },
    });
    fireEvent.change(screen.getByLabelText('Password'), {
      target: { value: 'password123' },
    });
    fireEvent.change(screen.getByLabelText('Confirm Password'), {
      target: { value: 'password123' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create Account' }));

    expect(await screen.findByText('Hello, Second Patient')).toBeInTheDocument();
    expect(mocks.getMedicalRecords).toHaveBeenCalledTimes(1);
    expect(mocks.getMedicalRecords).toHaveBeenCalledWith(newUser2);
  });

  it('does not overwrite an active session when a different auth switch happens during registration', async () => {
    const deferredProfile = createDeferred();
    const newUser = {
      uid: 'uid-new-stale',
      email: 'stale.new@example.com',
      displayName: '',
    };

    mocks.createUserWithEmailAndPassword.mockResolvedValueOnce({
      user: newUser,
    });
    mocks.updateProfile.mockResolvedValueOnce(undefined);
    mocks.runTransaction.mockImplementation(async (_db, updateFn) =>
      updateFn({
        get: async (ref) => {
          if (ref.id === newUser.uid) {
            return deferredProfile.promise;
          }
          return {
            data: () => ({
              patientId: 'LC-uid-b',
              fullName: 'Patient B',
              phoneNumber: '555-0200',
            }),
          };
        },
        set: vi.fn(),
      }),
    );

    renderApp('/register');
    await act(async () => {
      emitAuthState(null);
    });

    fireEvent.change(screen.getByLabelText('Full Name'), {
      target: { value: 'Stale Register' },
    });
    fireEvent.change(screen.getByLabelText('Email Address'), {
      target: { value: 'stale.new@example.com' },
    });
    fireEvent.change(screen.getByLabelText('Password'), {
      target: { value: 'password123' },
    });
    fireEvent.change(screen.getByLabelText('Confirm Password'), {
      target: { value: 'password123' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create Account' }));

    await act(async () => {
      emitAuthState(patientB);
    });
    expect(await screen.findByText('Hello, Patient B')).toBeInTheDocument();

    await act(async () => {
      deferredProfile.resolve({ data: () => ({}) });
    });
    expect(screen.getByText('Hello, Patient B')).toBeInTheDocument();
    expect(screen.queryByText('Hello, Stale Register')).not.toBeInTheDocument();
  });

  it('shows a logout error for the active user and suppresses stale logout errors after account switch', async () => {
    mocks.signOut.mockRejectedValueOnce(new Error('Network error'));

    renderApp();
    await act(async () => {
      emitAuthState(patientA);
    });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /log out/i }));
    });
    expect(
      await screen.findByText('We could not log you out. Please try again.'),
    ).toBeInTheDocument();
    expect(screen.getByText('Hello, Patient A')).toBeInTheDocument();

    // Switching to Patient B clears the prior user's dashboard notice.
    await act(async () => {
      emitAuthState(patientB);
    });
    expect(await screen.findByText('Hello, Patient B')).toBeInTheDocument();
    expect(
      screen.queryByText('We could not log you out. Please try again.'),
    ).not.toBeInTheDocument();

    // Late logout rejection after another patient signed in must not show an error on Patient A.
    const deferredSignOut = createDeferred();
    mocks.signOut.mockImplementationOnce(() => deferredSignOut.promise);
    fireEvent.click(screen.getByRole('button', { name: /log out/i }));
    await act(async () => {
      emitAuthState(patientA);
    });
    await act(async () => {
      deferredSignOut.reject(new Error('Late logout failure'));
    });
    expect(await screen.findByText('Hello, Patient A')).toBeInTheDocument();
    expect(
      screen.queryByText('We could not log you out. Please try again.'),
    ).not.toBeInTheDocument();

    // Fallback logout clear when auth.currentUser becomes null before onAuthStateChanged fires.
    mocks.signOut.mockImplementationOnce(async () => {
      mocks.auth.currentUser = null;
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /log out/i }));
    });
    expect(await screen.findByText('Welcome Back')).toBeInTheDocument();
  });

  it("immediately invalidates Patient A's records and pending submission before Patient B's getIdToken resolves", async () => {
    const deferredTokenB = createDeferred();
    const deferredAddA = createDeferred();
    const patientBWithToken = {
      ...patientB,
      getIdToken: () => deferredTokenB.promise,
    };
    let aFetchCount = 0;

    mocks.addMedicalRecord.mockImplementationOnce(() => deferredAddA.promise);
    mocks.getMedicalRecords.mockImplementation((user) => {
      if (user.uid === patientA.uid) {
        aFetchCount += 1;
        return Promise.resolve([recordA]);
      }
      return Promise.resolve([recordB]);
    });

    renderApp();
    await act(async () => {
      emitAuthState(patientA);
    });
    await openMedicalRecordsSection();
    expect(await screen.findByText('Patient A Blood Test')).toBeInTheDocument();

    fillNewRecordForm('Patient A In Flight', '2026-12-24');
    fireEvent.click(screen.getByRole('button', { name: 'Save Record' }));
    expect(screen.getByRole('button', { name: 'Saving...' })).toBeDisabled();

    // Switch to Patient B while Patient B's token check is still pending.
    await act(async () => {
      emitAuthState(patientBWithToken);
    });
    expect(
      screen.getByText('Loading your LifeCare account...'),
    ).toBeInTheDocument();
    expect(screen.queryByText('Patient A Blood Test')).not.toBeInTheDocument();

    // Patient A's submission resolves before B's token resolves: must NOT trigger a refresh query.
    await act(async () => {
      deferredAddA.resolve({ id: 'rec-a-inflight' });
    });
    expect(aFetchCount).toBe(1);

    // Finish Patient B's token check and confirm only B's records appear.
    await act(async () => {
      deferredTokenB.resolve('token-b');
    });
    await openMedicalRecordsSection();
    expect(await screen.findByText('Patient B X-Ray')).toBeInTheDocument();
    expect(screen.queryByText('Patient A Blood Test')).not.toBeInTheDocument();
    expect(
      screen.queryByText('Patient A In Flight'),
    ).not.toBeInTheDocument();
  });

  it('invalidates stale Patient A record queries and submissions across A -> B -> A while B token verification is pending', async () => {
    const staleQueryA = createDeferred();
    const staleAddA = createDeferred();
    const freshQueryA = createDeferred();
    const freshQueryA2 = createDeferred();
    const deferredTokenB = createDeferred();
    const deferredTokenB2 = createDeferred();
    let bTokenCount = 0;
    const patientBWithToken = {
      ...patientB,
      getIdToken: () => {
        bTokenCount += 1;
        return bTokenCount === 1
          ? deferredTokenB.promise
          : deferredTokenB2.promise;
      },
    };
    let aFetchCount = 0;

    mocks.addMedicalRecord.mockImplementationOnce(() => staleAddA.promise);
    mocks.getMedicalRecords.mockImplementation((user) => {
      if (user.uid === patientA.uid) {
        aFetchCount += 1;
        if (aFetchCount === 1) return staleQueryA.promise;
        if (aFetchCount === 2) return freshQueryA.promise;
        return freshQueryA2.promise;
      }
      return Promise.resolve([recordB]);
    });

    renderApp();
    await act(async () => {
      emitAuthState(patientA);
    });
    await openMedicalRecordsSection();
    expect(screen.getByText('Loading medical records...')).toBeInTheDocument();

    // Part 1: stale query from Session 1 across A -> B (token check still pending) -> A (Session 3).
    await act(async () => {
      emitAuthState(patientBWithToken);
    });
    expect(screen.queryByText('Patient A Blood Test')).not.toBeInTheDocument();

    await act(async () => {
      emitAuthState(patientA);
    });
    expect(aFetchCount).toBe(2);

    await act(async () => {
      staleQueryA.resolve([
        { ...recordA, id: 'rec-stale-s1', title: 'Session 1 Stale Record' },
      ]);
    });

    // Late resolution of B's token check must also be ignored.
    await act(async () => {
      deferredTokenB.resolve('token-b');
    });

    await openMedicalRecordsSection();
    expect(screen.queryByText('Session 1 Stale Record')).not.toBeInTheDocument();
    expect(screen.queryByText('Patient B X-Ray')).not.toBeInTheDocument();
    expect(screen.getByText('Loading medical records...')).toBeInTheDocument();

    await act(async () => {
      freshQueryA.resolve([recordA]);
    });
    expect(await screen.findByText('Patient A Blood Test')).toBeInTheDocument();
    expect(screen.queryByText('Session 1 Stale Record')).not.toBeInTheDocument();
    expect(screen.queryByText('Patient B X-Ray')).not.toBeInTheDocument();

    // Part 2: stale add submission from Session 3 across A -> B (token pending) -> A (Session 5).
    fillNewRecordForm('Session 3 Record', '2026-12-25');
    fireEvent.click(screen.getByRole('button', { name: 'Save Record' }));
    expect(screen.getByRole('button', { name: 'Saving...' })).toBeDisabled();

    await act(async () => {
      emitAuthState(patientBWithToken);
    });
    expect(screen.queryByText('Patient A Blood Test')).not.toBeInTheDocument();

    await act(async () => {
      emitAuthState(patientA);
    });
    expect(aFetchCount).toBe(3);

    // Resolving Session 3's submission must NOT trigger a refresh query in Session 5.
    await act(async () => {
      staleAddA.resolve({ id: 'rec-session-3' });
    });
    expect(aFetchCount).toBe(3);

    await act(async () => {
      deferredTokenB2.resolve('token-b-2');
    });

    await openMedicalRecordsSection();
    expect(screen.getByText('Loading medical records...')).toBeInTheDocument();
    await act(async () => {
      freshQueryA2.resolve([recordA]);
    });
    expect(await screen.findByText('Patient A Blood Test')).toBeInTheDocument();
    expect(screen.queryByText('Session 3 Record')).not.toBeInTheDocument();
    expect(screen.queryByText('Patient B X-Ray')).not.toBeInTheDocument();
  });

  it('prevents unsaved profile drafts from crossing accounts on A -> B switch', async () => {
    renderApp();
    await act(async () => {
      emitAuthState(patientA);
    });
    await openProfileSection();
    expect(await screen.findByText('555-0100')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Edit Details' }));
    fireEvent.change(screen.getByLabelText('Full Name'), {
      target: { value: 'Unsaved Patient A Draft' },
    });
    fireEvent.change(screen.getByLabelText('Phone Number'), {
      target: { value: '555-8888' },
    });

    await act(async () => {
      emitAuthState(patientB);
    });
    expect(await screen.findByText('555-0200')).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Edit Details' }),
    ).toBeInTheDocument();
    expect(
      screen.queryByText('Unsaved Patient A Draft'),
    ).not.toBeInTheDocument();
    expect(screen.queryByText('555-8888')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Edit Details' }));
    expect(screen.getByLabelText('Full Name')).toHaveValue('Patient B');
    expect(screen.getByLabelText('Phone Number')).toHaveValue('555-0200');
  });

  it('throws a clear error when App is rendered without AuthProvider', () => {
    consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => render(<App />)).toThrow(
      'useAuth must be used within an AuthProvider.',
    );
  });
});

describe('AuthContext Codex review regression fixes', () => {
  let consoleErrorSpy;

  beforeEach(() => {
    window.history.pushState({}, '', '/');
    mocks.auth.currentUser = null;
    mocks.authListeners.clear();
    consoleErrorSpy = null;

    mocks.onAuthStateChanged.mockImplementation((_auth, callback) => {
      mocks.authListeners.add(callback);
      return () => {
        mocks.authListeners.delete(callback);
      };
    });

    mocks.doc.mockImplementation((_db, collectionName, id) => ({
      collectionName,
      id,
    }));

    mocks.runTransaction.mockImplementation(async (_db, updateFn) =>
      updateFn({
        get: async (ref) => ({
          data: () => ({
            patientId: `LC-${ref.id}`,
            fullName: ref.id === patientA.uid ? 'Patient A' : 'Patient B',
            phoneNumber: ref.id === patientA.uid ? '555-0100' : '555-0200',
          }),
        }),
        set: vi.fn(),
      }),
    );

    mocks.updateDoc.mockResolvedValue(undefined);
    mocks.signInWithEmailAndPassword.mockReset();
    mocks.createUserWithEmailAndPassword.mockReset();
    mocks.updateProfile.mockReset();
    mocks.signOut.mockReset();
    mocks.signOut.mockImplementation(async () => {
      emitAuthState(null);
    });
    mocks.getMedicalRecords.mockReset();
    mocks.getMedicalRecords.mockResolvedValue([]);
    mocks.addMedicalRecord.mockReset();
    mocks.addMedicalRecord.mockResolvedValue({ id: 'new-rec' });
  });

  afterEach(() => {
    if (consoleErrorSpy) {
      consoleErrorSpy.mockRestore();
      consoleErrorSpy = null;
    }
    mocks.auth.currentUser = null;
    mocks.authListeners.clear();
  });

  function renderAuthHarness(sessionListener) {
    let authApi = null;

    function Consumer() {
      const auth = useAuth();
      authApi = auth;
      return (
        <div>
          <span data-testid="auth-loading">{String(auth.authLoading)}</span>
          <span data-testid="current-uid">{auth.currentUser?.uid || ''}</span>
          <span data-testid="patient-id">{auth.patientId}</span>
        </div>
      );
    }

    const result = render(
      <StrictMode>
        <AuthProvider>
          <Consumer />
        </AuthProvider>
      </StrictMode>,
    );

    const unsubscribeSession =
      authApi.subscribeToAuthSessionChange(sessionListener);

    return {
      ...result,
      getAuth: () => authApi,
      unsubscribeSession,
    };
  }

  it('FIX 1: ignores pending register resolution after AuthProvider unmounts without state updates or notifications', async () => {
    consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const sessionListener = vi.fn();
    const deferredCreate = createDeferred();
    const deferredProfile = createDeferred();
    const newUser = {
      uid: 'uid-unmount-reg',
      email: 'unmount@example.com',
      displayName: '',
    };

    mocks.createUserWithEmailAndPassword.mockImplementationOnce(
      () => deferredCreate.promise,
    );

    const { unmount, getAuth } = renderAuthHarness(sessionListener);
    await act(async () => {
      emitAuthState(null);
    });
    sessionListener.mockClear();

    const registerPromise = getAuth().register(
      'Unmount User',
      'unmount@example.com',
      'password123',
    );
    unmount();

    await act(async () => {
      deferredCreate.resolve({ user: newUser });
    });
    const registerResult = await registerPromise;

    expect(registerResult).toEqual({ success: false, stale: true });
    expect(mocks.updateProfile).not.toHaveBeenCalled();
    expect(mocks.runTransaction).not.toHaveBeenCalled();
    expect(sessionListener).not.toHaveBeenCalled();
    expect(consoleErrorSpy).not.toHaveBeenCalled();

    // Also verify unmounting while profile initialization is in flight.
    const sessionListener2 = vi.fn();
    const newUser2 = {
      uid: 'uid-unmount-reg-2',
      email: 'unmount2@example.com',
      displayName: '',
    };
    mocks.createUserWithEmailAndPassword.mockResolvedValueOnce({
      user: newUser2,
    });
    mocks.updateProfile.mockResolvedValueOnce(undefined);
    mocks.runTransaction.mockImplementationOnce(async (_db, updateFn) =>
      updateFn({
        get: async () => deferredProfile.promise,
        set: vi.fn(),
      }),
    );

    const second = renderAuthHarness(sessionListener2);
    await act(async () => {
      emitAuthState(null);
    });
    sessionListener2.mockClear();

    let registerPromise2;
    await act(async () => {
      registerPromise2 = second
        .getAuth()
        .register('Unmount User 2', 'unmount2@example.com', 'password123');
    });
    second.unmount();

    await act(async () => {
      deferredProfile.resolve({ data: () => ({}) });
    });
    expect(await registerPromise2).toEqual({ success: false, stale: true });
    expect(sessionListener2).not.toHaveBeenCalled();
    expect(consoleErrorSpy).not.toHaveBeenCalled();
  });

  it('FIX 1: ignores pending profile save resolution and rejection after AuthProvider unmounts', async () => {
    consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const sessionListener = vi.fn();
    const deferredSaveResolve = createDeferred();
    mocks.updateDoc.mockImplementationOnce(() => deferredSaveResolve.promise);

    const { unmount, getAuth } = renderAuthHarness(sessionListener);
    await act(async () => {
      emitAuthState(patientA);
    });
    expect(await screen.findByText('LC-uid-a')).toBeInTheDocument();
    sessionListener.mockClear();

    let savePromise;
    await act(async () => {
      savePromise = getAuth().updateProfileDetails({
        fullName: 'Updated After Unmount',
        phoneNumber: '555-9999',
      });
    });
    unmount();

    await act(async () => {
      deferredSaveResolve.resolve();
    });
    expect(await savePromise).toEqual({ success: false, stale: true });
    expect(sessionListener).not.toHaveBeenCalled();
    expect(consoleErrorSpy).not.toHaveBeenCalled();

    const sessionListener2 = vi.fn();
    const deferredSaveReject = createDeferred();
    mocks.updateDoc.mockImplementationOnce(() => deferredSaveReject.promise);

    const second = renderAuthHarness(sessionListener2);
    await act(async () => {
      emitAuthState(patientA);
    });
    expect(await screen.findByText('LC-uid-a')).toBeInTheDocument();
    sessionListener2.mockClear();

    let saveRejectPromise;
    await act(async () => {
      saveRejectPromise = second.getAuth().updateProfileDetails({
        fullName: 'Rejected After Unmount',
        phoneNumber: '555-8888',
      });
    });
    second.unmount();

    await act(async () => {
      deferredSaveReject.reject({ code: 'permission-denied' });
    });
    expect(await saveRejectPromise).toEqual({ success: false, stale: true });
    expect(sessionListener2).not.toHaveBeenCalled();
    expect(consoleErrorSpy).not.toHaveBeenCalled();
  });

  it('FIX 1: ignores pending logout rejection after AuthProvider unmounts without state updates or notifications', async () => {
    consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const sessionListener = vi.fn();
    const deferredSignOut = createDeferred();
    mocks.signOut.mockImplementationOnce(() => deferredSignOut.promise);

    const { unmount, getAuth } = renderAuthHarness(sessionListener);
    await act(async () => {
      emitAuthState(patientA);
    });
    expect(await screen.findByText('LC-uid-a')).toBeInTheDocument();
    sessionListener.mockClear();

    const logoutPromise = getAuth().logout();
    unmount();

    await act(async () => {
      deferredSignOut.reject(new Error('Sign-out failed after unmount'));
    });
    const logoutResult = await logoutPromise;

    expect(logoutResult).toEqual({
      success: false,
      cleared: false,
      stale: true,
    });
    expect(sessionListener).not.toHaveBeenCalled();
    expect(consoleErrorSpy).not.toHaveBeenCalled();
  });

  it('FIX 2: ignores a stale logout rejection (and resolution) after switching A -> B -> A', async () => {
    const deferredSignOutReject = createDeferred();
    mocks.getMedicalRecords.mockImplementation(async (user) =>
      user.uid === patientA.uid ? [recordA] : [recordB],
    );
    mocks.signOut.mockImplementationOnce(() => deferredSignOutReject.promise);

    renderApp();
    await act(async () => {
      emitAuthState(patientA);
    });
    expect(await screen.findByText('Hello, Patient A')).toBeInTheDocument();

    // Start logout in session A, then switch A -> B -> A before it rejects.
    fireEvent.click(screen.getByRole('button', { name: /log out/i }));
    await act(async () => {
      emitAuthState(patientB);
    });
    expect(await screen.findByText('Hello, Patient B')).toBeInTheDocument();

    await act(async () => {
      emitAuthState(patientA);
    });
    expect(await screen.findByText('Hello, Patient A')).toBeInTheDocument();

    await act(async () => {
      deferredSignOutReject.reject(new Error('Stale session A logout failure'));
    });

    expect(screen.getByText('Hello, Patient A')).toBeInTheDocument();
    expect(
      screen.queryByText('We could not log you out. Please try again.'),
    ).not.toBeInTheDocument();
    await openMedicalRecordsSection();
    expect(await screen.findByText('Patient A Blood Test')).toBeInTheDocument();

    // Also verify a stale logout resolution after A -> B -> A does not clear the new A session.
    const deferredSignOutResolve = createDeferred();
    mocks.signOut.mockImplementationOnce(() => deferredSignOutResolve.promise);
    fireEvent.click(screen.getByRole('button', { name: /log out/i }));
    await act(async () => {
      emitAuthState(patientB);
    });
    await act(async () => {
      emitAuthState(patientA);
    });
    mocks.auth.currentUser = null;
    await act(async () => {
      deferredSignOutResolve.resolve();
    });

    expect(screen.getByText('Patient A Blood Test')).toBeInTheDocument();
    expect(screen.queryByText('Welcome Back')).not.toBeInTheDocument();
  });

  it('FIX 3: performs only one profile initialization transaction when onAuthStateChanged fires during registration', async () => {
    const newUser = {
      uid: 'uid-reg-single',
      email: 'single.reg@example.com',
      displayName: '',
    };
    const deferredUpdateProfile = createDeferred();
    const transactionSet = vi.fn();

    mocks.createUserWithEmailAndPassword.mockImplementationOnce(async () => {
      emitAuthState(newUser);
      return { user: newUser };
    });
    mocks.updateProfile.mockImplementationOnce(
      () => deferredUpdateProfile.promise,
    );
    mocks.runTransaction.mockImplementation(async (_db, updateFn) =>
      updateFn({
        get: async () => ({ data: () => ({}) }),
        set: transactionSet,
      }),
    );

    renderApp('/register');
    await act(async () => {
      emitAuthState(null);
    });

    fireEvent.change(screen.getByLabelText('Full Name'), {
      target: { value: 'Single Init Patient' },
    });
    fireEvent.change(screen.getByLabelText('Email Address'), {
      target: { value: 'single.reg@example.com' },
    });
    fireEvent.change(screen.getByLabelText('Password'), {
      target: { value: 'password123' },
    });
    fireEvent.change(screen.getByLabelText('Confirm Password'), {
      target: { value: 'password123' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create Account' }));

    // While updateProfile is still pending, onAuthStateChanged must wait instead of calling ensurePatientProfile.
    await act(async () => {});
    expect(mocks.createUserWithEmailAndPassword).toHaveBeenCalledTimes(1);
    expect(mocks.updateProfile).toHaveBeenCalledTimes(1);
    expect(mocks.runTransaction).toHaveBeenCalledTimes(0);

    await act(async () => {
      deferredUpdateProfile.resolve();
    });

    expect(
      await screen.findByText('Hello, Single Init Patient'),
    ).toBeInTheDocument();
    expect(mocks.runTransaction).toHaveBeenCalledTimes(1);
    expect(transactionSet).toHaveBeenCalledTimes(1);
    expect(transactionSet).toHaveBeenCalledWith(
      { collectionName: 'users', id: 'uid-reg-single' },
      { patientId: 'LC-uid-reg-single', fullName: 'Single Init Patient' },
      { merge: true },
    );
    expect(mocks.getMedicalRecords).toHaveBeenCalledTimes(1);

    await openProfileSection();
    expect(await screen.findByText('LC-uid-reg-single')).toBeInTheDocument();
    expect(
      screen.getAllByText('Single Init Patient').length,
    ).toBeGreaterThan(0);
  });

  it('FIX 3: coalesces profile init when auth event arrives during transaction or never arrives during registration', async () => {
    // Sub-case A: auth event arrives while ensurePatientProfile transaction is pending.
    const userMidTx = {
      uid: 'uid-reg-mid-tx',
      email: 'midtx@example.com',
      displayName: '',
    };
    const deferredTx = createDeferred();
    const setMidTx = vi.fn();

    mocks.createUserWithEmailAndPassword.mockResolvedValueOnce({
      user: userMidTx,
    });
    mocks.updateProfile.mockResolvedValueOnce(undefined);
    mocks.runTransaction.mockImplementationOnce(async (_db, updateFn) =>
      updateFn({
        get: async () => deferredTx.promise,
        set: setMidTx,
      }),
    );

    renderApp('/register');
    await act(async () => {
      emitAuthState(null);
    });

    fireEvent.change(screen.getByLabelText('Full Name'), {
      target: { value: 'Mid Tx Patient' },
    });
    fireEvent.change(screen.getByLabelText('Email Address'), {
      target: { value: 'midtx@example.com' },
    });
    fireEvent.change(screen.getByLabelText('Password'), {
      target: { value: 'password123' },
    });
    fireEvent.change(screen.getByLabelText('Confirm Password'), {
      target: { value: 'password123' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create Account' }));

    await act(async () => {});
    expect(mocks.runTransaction).toHaveBeenCalledTimes(1);

    await act(async () => {
      emitAuthState(userMidTx);
    });
    expect(mocks.runTransaction).toHaveBeenCalledTimes(1);

    await act(async () => {
      deferredTx.resolve({ data: () => ({}) });
    });

    expect(await screen.findByText('Hello, Mid Tx Patient')).toBeInTheDocument();
    expect(mocks.runTransaction).toHaveBeenCalledTimes(1);
    expect(setMidTx).toHaveBeenCalledWith(
      { collectionName: 'users', id: 'uid-reg-mid-tx' },
      { patientId: 'LC-uid-reg-mid-tx', fullName: 'Mid Tx Patient' },
      { merge: true },
    );

    // Sub-case B: auth event does not arrive during registration, then arrives afterwards.
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /log out/i }));
    });
    fireEvent.click(
      await screen.findByRole('link', { name: 'Create an account' }),
    );

    const userDelayedAuth = {
      uid: 'uid-reg-delayed',
      email: 'delayed@example.com',
      displayName: '',
    };
    const setDelayed = vi.fn();
    mocks.runTransaction.mockClear();
    mocks.createUserWithEmailAndPassword.mockImplementationOnce(async () => {
      mocks.auth.currentUser = userDelayedAuth;
      return { user: userDelayedAuth };
    });
    mocks.updateProfile.mockResolvedValueOnce(undefined);
    mocks.runTransaction.mockImplementationOnce(async (_db, updateFn) =>
      updateFn({
        get: async () => ({ data: () => ({}) }),
        set: setDelayed,
      }),
    );

    fireEvent.change(screen.getByLabelText('Full Name'), {
      target: { value: 'Delayed Auth Patient' },
    });
    fireEvent.change(screen.getByLabelText('Email Address'), {
      target: { value: 'delayed@example.com' },
    });
    fireEvent.change(screen.getByLabelText('Password'), {
      target: { value: 'password123' },
    });
    fireEvent.change(screen.getByLabelText('Confirm Password'), {
      target: { value: 'password123' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create Account' }));

    expect(
      await screen.findByText('Hello, Delayed Auth Patient'),
    ).toBeInTheDocument();
    expect(mocks.runTransaction).toHaveBeenCalledTimes(1);

    await act(async () => {
      emitAuthState(userDelayedAuth);
    });
    expect(mocks.runTransaction).toHaveBeenCalledTimes(1);
    expect(setDelayed).toHaveBeenCalledWith(
      { collectionName: 'users', id: 'uid-reg-delayed' },
      { patientId: 'LC-uid-reg-delayed', fullName: 'Delayed Auth Patient' },
      { merge: true },
    );
  });

  it('FIX 3: falls back to initializing the profile once when updateProfile fails after auth event fires', async () => {
    const newUser = {
      uid: 'uid-reg-fallback',
      email: 'fallback@example.com',
      displayName: '',
    };
    const transactionSet = vi.fn();

    mocks.createUserWithEmailAndPassword.mockImplementationOnce(async () => {
      emitAuthState(newUser);
      return { user: newUser };
    });
    mocks.updateProfile.mockRejectedValueOnce({
      code: 'auth/network-request-failed',
    });
    mocks.runTransaction.mockImplementationOnce(async (_db, updateFn) =>
      updateFn({
        get: async () => ({ data: () => ({}) }),
        set: transactionSet,
      }),
    );

    renderApp('/register');
    await act(async () => {
      emitAuthState(null);
    });

    fireEvent.change(screen.getByLabelText('Full Name'), {
      target: { value: 'Fallback Patient' },
    });
    fireEvent.change(screen.getByLabelText('Email Address'), {
      target: { value: 'fallback@example.com' },
    });
    fireEvent.change(screen.getByLabelText('Password'), {
      target: { value: 'password123' },
    });
    fireEvent.change(screen.getByLabelText('Confirm Password'), {
      target: { value: 'password123' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create Account' }));

    expect(
      await screen.findByText('Hello, Fallback Patient'),
    ).toBeInTheDocument();
    expect(
      screen.queryByText('Loading your LifeCare account...'),
    ).not.toBeInTheDocument();
    expect(mocks.runTransaction).toHaveBeenCalledTimes(1);
    expect(transactionSet).toHaveBeenCalledWith(
      { collectionName: 'users', id: 'uid-reg-fallback' },
      { patientId: 'LC-uid-reg-fallback', fullName: 'Fallback Patient' },
      { merge: true },
    );
  });
});

describe('Phase 2 React Router navigation and route guards', () => {
  beforeEach(() => {
    window.history.pushState({}, '', '/');
    mocks.auth.currentUser = null;
    mocks.authListeners.clear();

    mocks.onAuthStateChanged.mockImplementation((_auth, callback) => {
      mocks.authListeners.add(callback);
      return () => {
        mocks.authListeners.delete(callback);
      };
    });

    mocks.doc.mockImplementation((_db, collectionName, id) => ({
      collectionName,
      id,
    }));

    mocks.runTransaction.mockImplementation(async (_db, updateFn) =>
      updateFn({
        get: async (ref) => ({
          data: () => ({
            patientId: `LC-${ref.id}`,
            fullName: ref.id === patientA.uid ? 'Patient A' : 'Patient B',
            phoneNumber: ref.id === patientA.uid ? '555-0100' : '555-0200',
          }),
        }),
        set: vi.fn(),
      }),
    );

    mocks.updateDoc.mockResolvedValue(undefined);
    mocks.signInWithEmailAndPassword.mockReset();
    mocks.createUserWithEmailAndPassword.mockReset();
    mocks.updateProfile.mockReset();
    mocks.signOut.mockReset();
    mocks.signOut.mockImplementation(async () => {
      emitAuthState(null);
    });
    mocks.getMedicalRecords.mockReset();
    mocks.getMedicalRecords.mockResolvedValue([]);
    mocks.addMedicalRecord.mockReset();
    mocks.addMedicalRecord.mockResolvedValue({ id: 'new-rec' });
  });

  afterEach(() => {
    mocks.auth.currentUser = null;
    mocks.authListeners.clear();
  });

  it('redirects unauthenticated root / and protected routes to /login and restores intended destination after login', async () => {
    mocks.getMedicalRecords.mockResolvedValue([recordA]);
    mocks.signInWithEmailAndPassword.mockImplementationOnce(async () => {
      emitAuthState(patientA);
      return { user: patientA };
    });

    const { router } = renderMemoryApp(['/dashboard/medical-records']);
    await act(async () => {
      emitAuthState(null);
    });

    expect(await screen.findByText('Welcome Back')).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/login');
    expect(screen.queryByText('Your Medical History')).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Email Address'), {
      target: { value: 'patient.a@example.com' },
    });
    fireEvent.change(screen.getByLabelText('Password'), {
      target: { value: 'password123' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Log In' }));

    expect(await screen.findByText('Patient A Blood Test')).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/dashboard/medical-records');
  });

  it('shows auth loading screen without flashing protected content before auth resolves', async () => {
    renderMemoryApp(['/dashboard/medical-records']);

    expect(
      screen.getByText('Loading your LifeCare account...'),
    ).toBeInTheDocument();
    expect(screen.queryByText('Your Medical History')).not.toBeInTheDocument();
    expect(screen.queryByText('Welcome Back')).not.toBeInTheDocument();

    await act(async () => {
      emitAuthState(null);
    });

    expect(await screen.findByText('Welcome Back')).toBeInTheDocument();
  });

  it('redirects authenticated users away from /login, /register, and / to /dashboard without loops', async () => {
    const loginView = renderMemoryApp(['/login']);
    await act(async () => {
      emitAuthState(patientA);
    });
    expect(await screen.findByText('Hello, Patient A')).toBeInTheDocument();
    expect(loginView.router.state.location.pathname).toBe('/dashboard');
    loginView.unmount();

    const registerView = renderMemoryApp(['/register']);
    await act(async () => {
      emitAuthState(patientA);
    });
    expect(await screen.findByText('Hello, Patient A')).toBeInTheDocument();
    expect(registerView.router.state.location.pathname).toBe('/dashboard');
    registerView.unmount();

    const rootView = renderMemoryApp(['/']);
    await act(async () => {
      emitAuthState(patientA);
    });
    expect(await screen.findByText('Hello, Patient A')).toBeInTheDocument();
    expect(rootView.router.state.location.pathname).toBe('/dashboard');
  });

  it('renders all nested dashboard routes, preserves active nav links, and supports back/forward navigation', async () => {
    const { router } = renderMemoryApp(['/dashboard']);
    await act(async () => {
      emitAuthState(patientA);
    });

    expect(await screen.findByText('Hello, Patient A')).toBeInTheDocument();
    const nav = screen.getByRole('navigation', {
      name: 'Dashboard navigation',
    });
    expect(within(nav).getByRole('link', { name: /overview/i })).toHaveAttribute(
      'aria-current',
      'page',
    );

    fireEvent.click(within(nav).getByRole('link', { name: /my profile/i }));
    expect(await screen.findByText('LC-uid-a')).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/dashboard/profile');
    expect(
      within(nav).getByRole('link', { name: /my profile/i }),
    ).toHaveAttribute('aria-current', 'page');

    fireEvent.click(within(nav).getByRole('link', { name: /upload reports/i }));
    expect(
      await screen.findByText('Report uploads are not set up yet'),
    ).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/dashboard/upload-reports');

    fireEvent.click(
      within(nav).getByRole('link', { name: /doctor information/i }),
    );
    expect(
      await screen.findByText('No doctor information has been added'),
    ).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/dashboard/doctor-information');

    fireEvent.click(within(nav).getByRole('link', { name: /medical records/i }));
    expect(await screen.findByText('Your Medical History')).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/dashboard/medical-records');

    // Back and forward history traversal inside the SPA router.
    await act(async () => {
      await router.navigate(-1);
    });
    expect(
      await screen.findByText('No doctor information has been added'),
    ).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/dashboard/doctor-information');

    await act(async () => {
      await router.navigate(1);
    });
    expect(await screen.findByText('Your Medical History')).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/dashboard/medical-records');
  });

  it('supports direct navigation/refresh on nested protected routes and public /register route', async () => {
    const publicReg = renderMemoryApp(['/register']);
    await act(async () => {
      emitAuthState(null);
    });
    expect(await screen.findByText('Create Your Account')).toBeInTheDocument();
    publicReg.unmount();

    const directUploads = renderMemoryApp(['/dashboard/upload-reports']);
    await act(async () => {
      emitAuthState(patientA);
    });
    expect(
      await screen.findByText('Report uploads are not set up yet'),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { level: 1, name: 'Upload Reports' }),
    ).toBeInTheDocument();
    directUploads.unmount();

    renderMemoryApp(['/dashboard/doctor-information']);
    await act(async () => {
      emitAuthState(patientA);
    });
    expect(
      await screen.findByText('No doctor information has been added'),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { level: 1, name: 'Doctor Information' }),
    ).toBeInTheDocument();
  });

  it('renders NotFoundPage for unknown routes for both unauthenticated and authenticated users', async () => {
    const signedOut = renderMemoryApp(['/does-not-exist']);
    await act(async () => {
      emitAuthState(null);
    });
    expect(await screen.findByText('Page Not Found')).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: 'Go to Log In' }),
    ).toHaveAttribute('href', '/login');
    signedOut.unmount();

    renderMemoryApp(['/dashboard/unknown-section']);
    await act(async () => {
      emitAuthState(patientA);
    });
    expect(await screen.findByText('Page Not Found')).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: 'Back to Dashboard' }),
    ).toHaveAttribute('href', '/dashboard');
  });

  it('ignores unsafe external redirect targets and clears destination state on logout', async () => {
    const externalRedirect = renderMemoryApp([
      { pathname: '/login', state: { from: '//evil.example/phish' } },
    ]);
    await act(async () => {
      emitAuthState(patientA);
    });
    expect(await screen.findByText('Hello, Patient A')).toBeInTheDocument();
    expect(externalRedirect.router.state.location.pathname).toBe('/dashboard');
    externalRedirect.unmount();

    const logoutTest = renderMemoryApp(['/dashboard/medical-records']);
    await act(async () => {
      emitAuthState(patientA);
    });
    expect(await screen.findByText('Your Medical History')).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /log out/i }));
    });
    expect(await screen.findByText('Welcome Back')).toBeInTheDocument();
    expect(logoutTest.router.state.location.pathname).toBe('/login');
    expect(logoutTest.router.state.location.state).toBeNull();

    await act(async () => {
      emitAuthState(patientB);
    });
    expect(await screen.findByText('Hello, Patient B')).toBeInTheDocument();
    expect(logoutTest.router.state.location.pathname).toBe('/dashboard');
  });

  it('FIX 1: creates one browser router and does not leave duplicate popstate listeners under StrictMode', async () => {
    const activePopstateListeners = new Set();
    const realAddEventListener = window.addEventListener.bind(window);
    const realRemoveEventListener = window.removeEventListener.bind(window);

    const addSpy = vi
      .spyOn(window, 'addEventListener')
      .mockImplementation((type, listener, options) => {
        if (type === 'popstate') {
          activePopstateListeners.add(listener);
        }
        return realAddEventListener(type, listener, options);
      });
    const removeSpy = vi
      .spyOn(window, 'removeEventListener')
      .mockImplementation((type, listener, options) => {
        if (type === 'popstate') {
          activePopstateListeners.delete(listener);
        }
        return realRemoveEventListener(type, listener, options);
      });

    window.history.pushState({}, '', '/dashboard');
    let browserRouter;
    let unmount;

    try {
      browserRouter = createBrowserRouter(appRoutes);
      const rendered = render(
        <StrictMode>
          <AuthProvider>
            <App router={browserRouter} />
          </AuthProvider>
        </StrictMode>,
      );
      unmount = rendered.unmount;

      await act(async () => {
        emitAuthState(patientA);
      });
      expect(await screen.findByText('Hello, Patient A')).toBeInTheDocument();
      // Only one popstate listener may be registered/active under StrictMode.
      expect(activePopstateListeners.size).toBe(1);

      const nav = screen.getByRole('navigation', {
        name: 'Dashboard navigation',
      });
      fireEvent.click(within(nav).getByRole('link', { name: /my profile/i }));
      expect(await screen.findByText('LC-uid-a')).toBeInTheDocument();
      expect(activePopstateListeners.size).toBe(1);

      unmount();
      unmount = null;
      // The singleton browser router owns the listener until dispose() is called.
      expect(activePopstateListeners.size).toBe(1);

      browserRouter.dispose();
      browserRouter = null;
      expect(activePopstateListeners.size).toBe(0);
    } finally {
      if (unmount) {
        unmount();
      }
      if (browserRouter) {
        browserRouter.dispose();
      }
      addSpy.mockRestore();
      removeSpy.mockRestore();
    }
  });

  it('FIX 2: validates redirect destinations strictly using same-origin URL resolution', async () => {
    const rejectedDestinations = [
      '//evil.example/phish',
      '/\\evil.example',
      '/\\\\evil.example',
      'https://evil.example/phish',
      { pathname: 'http://[invalid' },
      '/login?redirect=1',
      '/register/',
      '/\t/evil.example',
    ];

    for (const from of rejectedDestinations) {
      const view = renderMemoryApp([{ pathname: '/login', state: { from } }]);
      await act(async () => {
        emitAuthState(patientA);
      });
      expect(await screen.findByText('Hello, Patient A')).toBeInTheDocument();
      expect(view.router.state.location.pathname).toBe('/dashboard');
      expect(view.router.state.location.search).toBe('');
      view.unmount();
    }

    // Valid internal dashboard destination without query string.
    const validPath = renderMemoryApp([
      {
        pathname: '/login',
        state: { from: '/dashboard/profile' },
      },
    ]);
    await act(async () => {
      emitAuthState(patientA);
    });
    expect(await screen.findByText('LC-uid-a')).toBeInTheDocument();
    expect(validPath.router.state.location.pathname).toBe('/dashboard/profile');
    validPath.unmount();

    // Valid internal destination with query string (object form matching ProtectedRoute).
    const validQuery = renderMemoryApp([
      {
        pathname: '/login',
        state: {
          from: {
            pathname: '/dashboard/medical-records',
            search: '?tab=recent&page=2',
            hash: '#history',
          },
        },
      },
    ]);
    await act(async () => {
      emitAuthState(patientA);
    });
    expect(await screen.findByText('Your Medical History')).toBeInTheDocument();
    expect(validQuery.router.state.location.pathname).toBe(
      '/dashboard/medical-records',
    );
    expect(validQuery.router.state.location.search).toBe('?tab=recent&page=2');
    expect(validQuery.router.state.location.hash).toBe('#history');
    validQuery.unmount();
  });
});

describe('Phase 3 MedicalRecordsProvider reliability and lifecycle', () => {
  let consoleErrorSpy;

  beforeEach(() => {
    window.history.pushState({}, '', '/');
    mocks.auth.currentUser = null;
    mocks.authListeners.clear();
    consoleErrorSpy = null;

    mocks.onAuthStateChanged.mockImplementation((_auth, callback) => {
      mocks.authListeners.add(callback);
      return () => {
        mocks.authListeners.delete(callback);
      };
    });

    mocks.doc.mockImplementation((_db, collectionName, id) => ({
      collectionName,
      id,
    }));

    mocks.runTransaction.mockImplementation(async (_db, updateFn) =>
      updateFn({
        get: async (ref) => ({
          data: () => ({
            patientId: `LC-${ref.id}`,
            fullName: ref.id === patientA.uid ? 'Patient A' : 'Patient B',
            phoneNumber: ref.id === patientA.uid ? '555-0100' : '555-0200',
          }),
        }),
        set: vi.fn(),
      }),
    );

    mocks.updateDoc.mockResolvedValue(undefined);
    mocks.signInWithEmailAndPassword.mockReset();
    mocks.createUserWithEmailAndPassword.mockReset();
    mocks.updateProfile.mockReset();
    mocks.signOut.mockReset();
    mocks.signOut.mockImplementation(async () => {
      emitAuthState(null);
    });
    mocks.getMedicalRecords.mockReset();
    mocks.getMedicalRecords.mockResolvedValue([]);
    mocks.addMedicalRecord.mockReset();
    mocks.addMedicalRecord.mockResolvedValue({ id: 'new-rec' });
  });

  afterEach(() => {
    if (consoleErrorSpy) {
      consoleErrorSpy.mockRestore();
      consoleErrorSpy = null;
    }
    mocks.auth.currentUser = null;
    mocks.authListeners.clear();
  });

  it('throws a clear error when useMedicalRecords is used outside MedicalRecordsProvider', () => {
    consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    function BareConsumer() {
      useMedicalRecords();
      return null;
    }

    expect(() => render(<BareConsumer />)).toThrow(
      'useMedicalRecords must be used within a MedicalRecordsProvider.',
    );
  });

  it('handles partial save (saved_refresh_failed) without showing save error and Retry only reads', async () => {
    consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    let fetchCount = 0;
    mocks.getMedicalRecords.mockImplementation(async () => {
      fetchCount += 1;
      if (fetchCount === 1) {
        return [recordA];
      }
      if (fetchCount === 2) {
        throw new Error('Transient post-add refresh failure');
      }
      return [recordA, recordAPending];
    });
    mocks.addMedicalRecord.mockResolvedValueOnce({ id: 'rec-a2' });

    renderMemoryApp(['/dashboard/medical-records']);
    await act(async () => {
      emitAuthState(patientA);
    });
    expect(await screen.findByText('Patient A Blood Test')).toBeInTheDocument();

    fillNewRecordForm('Patient A Pending Record', '2026-12-20');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save Record' }));
    });

    expect(mocks.addMedicalRecord).toHaveBeenCalledTimes(1);
    expect(
      await screen.findByText(
        /Your record was saved, but we could not refresh the list right now/i,
      ),
    ).toBeInTheDocument();
    expect(
      screen.queryByText('Unable to save medical record. Please try again.'),
    ).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Record Title')).not.toBeInTheDocument();
    expect(screen.getByText('Patient A Blood Test')).toBeInTheDocument();

    // Retry must call only getMedicalRecords, never addMedicalRecord again.
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    });
    expect(mocks.addMedicalRecord).toHaveBeenCalledTimes(1);
    expect(fetchCount).toBe(3);
    expect(
      await screen.findByText('Patient A Pending Record'),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(/Your record was saved, but we could not refresh/i),
    ).not.toBeInTheDocument();
  });

  it('keeps form open with draft on genuine save failure and does not trigger refresh', async () => {
    consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.getMedicalRecords.mockResolvedValueOnce([recordA]);
    mocks.addMedicalRecord.mockRejectedValueOnce({ code: 'permission-denied' });

    renderMemoryApp(['/dashboard/medical-records']);
    await act(async () => {
      emitAuthState(patientA);
    });
    expect(await screen.findByText('Patient A Blood Test')).toBeInTheDocument();

    fillNewRecordForm('Keep My Draft', '2026-12-20');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save Record' }));
    });

    expect(
      await screen.findByText(
        'You do not have permission to access these medical records.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Record Title')).toHaveValue('Keep My Draft');
    expect(mocks.getMedicalRecords).toHaveBeenCalledTimes(1);
  });

  it('prevents an older superseded refresh request from clearing a newer request loading state', async () => {
    const request1 = createDeferred();
    const request2 = createDeferred();
    let callCount = 0;

    mocks.getMedicalRecords.mockImplementation(() => {
      callCount += 1;
      if (callCount === 1) return request1.promise;
      return request2.promise;
    });

    let recordsApi = null;
    function Consumer() {
      recordsApi = useMedicalRecords();
      return (
        <span data-testid="records-loading">
          {String(recordsApi.recordsLoading)}
        </span>
      );
    }

    render(
      <StrictMode>
        <AuthProvider>
          <MedicalRecordsProvider>
            <Consumer />
          </MedicalRecordsProvider>
        </AuthProvider>
      </StrictMode>,
    );

    await act(async () => {
      emitAuthState(patientA);
    });
    expect(screen.getByTestId('records-loading')).toHaveTextContent('true');

    // Start request 2 while request 1 is still pending.
    let refreshPromise;
    await act(async () => {
      refreshPromise = recordsApi.refreshRecords();
    });
    expect(callCount).toBe(2);
    expect(screen.getByTestId('records-loading')).toHaveTextContent('true');

    // Resolving superseded request 1 must NOT clear request 2's loading state.
    await act(async () => {
      request1.resolve([{ ...recordA, title: 'Outdated Request 1' }]);
    });
    expect(screen.getByTestId('records-loading')).toHaveTextContent('true');

    await act(async () => {
      request2.resolve([recordA]);
      await refreshPromise;
    });
    expect(screen.getByTestId('records-loading')).toHaveTextContent('false');
    expect(recordsApi.records).toEqual([recordA]);
  });

  it('ignores pending reads and submissions that settle after MedicalRecordsProvider unmounts', async () => {
    consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const deferredRead = createDeferred();
    const deferredAdd = createDeferred();
    mocks.getMedicalRecords.mockImplementationOnce(() => deferredRead.promise);
    mocks.addMedicalRecord.mockImplementationOnce(() => deferredAdd.promise);

    let recordsApi = null;
    function Consumer() {
      recordsApi = useMedicalRecords();
      return <span>{String(recordsApi.recordsLoading)}</span>;
    }

    const first = render(
      <StrictMode>
        <AuthProvider>
          <MedicalRecordsProvider>
            <Consumer />
          </MedicalRecordsProvider>
        </AuthProvider>
      </StrictMode>,
    );

    await act(async () => {
      emitAuthState(patientA);
    });
    expect(mocks.getMedicalRecords).toHaveBeenCalledTimes(1);
    first.unmount();

    await act(async () => {
      deferredRead.resolve([recordA]);
    });
    expect(consoleErrorSpy).not.toHaveBeenCalled();

    // Pending addMedicalRecord settling after unmount must return stale and skip follow-up read.
    mocks.getMedicalRecords.mockClear();
    mocks.getMedicalRecords.mockResolvedValueOnce([recordA]);
    const second = render(
      <StrictMode>
        <AuthProvider>
          <MedicalRecordsProvider>
            <Consumer />
          </MedicalRecordsProvider>
        </AuthProvider>
      </StrictMode>,
    );

    await act(async () => {
      emitAuthState(patientA);
    });
    expect(mocks.getMedicalRecords).toHaveBeenCalledTimes(1);

    let addPromise;
    await act(async () => {
      addPromise = recordsApi.addRecord({
        title: 'After Unmount Record',
        category: 'Laboratory Report',
        doctorName: '',
        hospitalName: '',
        visitDate: '2026-12-20',
        diagnosis: '',
      });
    });
    second.unmount();

    await act(async () => {
      deferredAdd.resolve({ id: 'rec-after-unmount' });
    });
    expect(await addPromise).toEqual({ status: 'stale' });
    expect(mocks.getMedicalRecords).toHaveBeenCalledTimes(1);
    expect(consoleErrorSpy).not.toHaveBeenCalled();
  });

  it('returns saved_refresh_failed (never stale) and closes form when an overlapping refresh supersedes a successful write', async () => {
    consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const deferredAdd = createDeferred();
    const deferredOverlappingRefresh = createDeferred();
    let getCalls = 0;

    mocks.getMedicalRecords.mockImplementation(() => {
      getCalls += 1;
      if (getCalls === 1) {
        return Promise.reject(new Error('Initial load failed'));
      }
      if (getCalls === 2) {
        return deferredOverlappingRefresh.promise;
      }
      return Promise.resolve([recordA, recordAPending]);
    });
    mocks.addMedicalRecord.mockImplementationOnce(() => deferredAdd.promise);

    let recordsApi = null;
    function CaptureApi() {
      recordsApi = useMedicalRecords();
      return null;
    }

    const router = createMemoryRouter(appRoutes, {
      initialEntries: ['/dashboard/medical-records'],
    });
    render(
      <StrictMode>
        <AuthProvider>
          <MedicalRecordsProvider>
            <CaptureApi />
            <AppRouter router={router} />
          </MedicalRecordsProvider>
        </AuthProvider>
      </StrictMode>,
    );

    // 1. Wait for initial load error and Retry button.
    await act(async () => {
      emitAuthState(patientA);
    });
    expect(
      await screen.findByText(
        'Unable to load medical records. Please try again.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeEnabled();

    // 2-4. Open Add Record form and start saving while keeping Firestore write pending.
    fillNewRecordForm('Race Safe Record', '2026-12-20');
    fireEvent.click(screen.getByRole('button', { name: 'Save Record' }));
    expect(screen.getByRole('button', { name: 'Saving...' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeDisabled();

    // 5. Trigger an overlapping refresh directly through the provider path.
    let overlappingRefreshPromise;
    await act(async () => {
      overlappingRefreshPromise = recordsApi.refreshRecords();
    });
    expect(getCalls).toBe(2);

    // 6. Resolve the Firestore write successfully.
    await act(async () => {
      deferredAdd.resolve({ id: 'rec-race-safe' });
    });

    // Resolve the overlapping refresh that predated the write.
    await act(async () => {
      deferredOverlappingRefresh.resolve([recordA]);
      await overlappingRefreshPromise;
    });

    // 7-8. Must report saved/refresh-needed, never stale or save-failed, and close/reset the form.
    expect(
      await screen.findByText(
        /Your record was saved, but we could not refresh the list right now/i,
      ),
    ).toBeInTheDocument();
    expect(
      screen.queryByText('Unable to save medical record. Please try again.'),
    ).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Record Title')).not.toBeInTheDocument();

    // 9-10. Retry must only call getMedicalRecords; addMedicalRecord was called exactly once.
    const addCallsBeforeRetry = mocks.addMedicalRecord.mock.calls.length;
    expect(addCallsBeforeRetry).toBe(1);
    const getCallsBeforeRetry = getCalls;
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    });
    expect(getCalls).toBe(getCallsBeforeRetry + 1);
    expect(mocks.addMedicalRecord).toHaveBeenCalledTimes(1);
    expect(
      await screen.findByText('Patient A Pending Record'),
    ).toBeInTheDocument();
  });

  it('also returns saved_refresh_failed when a post-save read is superseded by a concurrent refresh', async () => {
    const deferredPostSaveRead = createDeferred();
    const deferredOverlappingRefresh = createDeferred();
    let getCalls = 0;

    mocks.getMedicalRecords.mockImplementation(() => {
      getCalls += 1;
      if (getCalls === 1) return Promise.resolve([recordA]);
      if (getCalls === 2) return deferredPostSaveRead.promise;
      return deferredOverlappingRefresh.promise;
    });
    mocks.addMedicalRecord.mockResolvedValueOnce({ id: 'rec-post-read-race' });

    let recordsApi = null;
    function Consumer() {
      recordsApi = useMedicalRecords();
      return null;
    }

    render(
      <StrictMode>
        <AuthProvider>
          <MedicalRecordsProvider>
            <Consumer />
          </MedicalRecordsProvider>
        </AuthProvider>
      </StrictMode>,
    );

    await act(async () => {
      emitAuthState(patientA);
    });
    expect(getCalls).toBe(1);

    let addPromise;
    await act(async () => {
      addPromise = recordsApi.addRecord({
        title: 'Post Save Race',
        category: 'Laboratory Report',
        doctorName: '',
        hospitalName: '',
        visitDate: '2026-12-20',
        diagnosis: '',
      });
    });
    expect(getCalls).toBe(2);

    // Supersede the post-save read with a concurrent refresh before the post-save read resolves.
    let refreshPromise;
    await act(async () => {
      refreshPromise = recordsApi.refreshRecords();
    });
    expect(getCalls).toBe(3);

    await act(async () => {
      deferredPostSaveRead.resolve([recordA, recordAPending]);
    });
    expect(await addPromise).toMatchObject({
      status: 'saved_refresh_failed',
    });
    expect(recordsApi.refreshNotice).toMatch(/Your record was saved/i);
    expect(recordsApi.saveError).toBe('');
    // Superseded post-save read must NOT overwrite records state.
    expect(recordsApi.records).toEqual([recordA]);

    await act(async () => {
      deferredOverlappingRefresh.resolve([recordA, recordAPending]);
      await refreshPromise;
    });
    expect(mocks.addMedicalRecord).toHaveBeenCalledTimes(1);
    expect(recordsApi.records).toEqual([recordA, recordAPending]);
  });
});
