import { StrictMode } from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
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
  addMedicalRecord: vi.fn(),
  getMedicalRecords: vi.fn(),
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

vi.mock('./services/medicalRecordsService', () => ({
  addMedicalRecord: mocks.addMedicalRecord,
  getMedicalRecords: mocks.getMedicalRecords,
}));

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

function renderApp() {
  return render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}

async function openMedicalRecordsSection() {
  const nav = await screen.findByRole('navigation', {
    name: 'Dashboard navigation',
  });
  fireEvent.click(within(nav).getByRole('button', { name: /medical records/i }));
}

async function openProfileSection() {
  const nav = await screen.findByRole('navigation', {
    name: 'Dashboard navigation',
  });
  fireEvent.click(within(nav).getByRole('button', { name: /my profile/i }));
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

    expect(await screen.findByText('Create Your Account')).toBeInTheDocument();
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
