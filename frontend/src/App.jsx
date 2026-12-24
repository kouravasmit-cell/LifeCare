import { useCallback, useEffect, useRef, useState } from 'react';
import {
  createUserWithEmailAndPassword,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signOut,
  updateProfile,
} from 'firebase/auth';
import {
  doc,
  runTransaction,
  updateDoc,
} from 'firebase/firestore';

import MedicalRecords from './components/MedicalRecords';

import {
  addMedicalRecord,
  getMedicalRecords,
} from './services/medicalRecordsService';
import { auth, db } from './firebase/firebase';
import './App.css';

const INVALID_SESSION_AUTH_CODES = new Set([
  'auth/invalid-refresh-token',
  'auth/user-token-expired',
  'auth/user-not-found',
  'auth/user-disabled',
]);

const dashboardSections = [
  { id: 'overview', label: 'Overview', icon: '⌂' },
  { id: 'profile', label: 'My Profile', icon: '◉' },
  { id: 'records', label: 'Medical Records', icon: '▤' },
  { id: 'uploads', label: 'Upload Reports', icon: '↑' },
  { id: 'doctors', label: 'Doctor Information', icon: '+' },
];

async function ensurePatientProfile(user, registrationName = '') {
  const profileRef = doc(db, 'users', user.uid);

  return runTransaction(db, async (transaction) => {
    const profileSnapshot = await transaction.get(profileRef);
    const profileData = profileSnapshot.data() || {};
    const updates = {};
    let patientId = profileData.patientId;

    if (Object.prototype.hasOwnProperty.call(profileData, 'patientId')) {
      if (typeof patientId !== 'string' || patientId.trim().length === 0) {
        throw new Error('An existing Patient ID field is invalid and was not changed.');
      }
    } else {
      patientId = `LC-${user.uid}`;
      updates.patientId = patientId;
    }

    if (
      registrationName &&
      !Object.prototype.hasOwnProperty.call(profileData, 'fullName')
    ) {
      updates.fullName = registrationName;
    }

    if (Object.keys(updates).length > 0) {
      transaction.set(profileRef, updates, { merge: true });
    }

    return { ...profileData, ...updates, patientId };
  });
}

function getProfileErrorMessage(error) {
  if (error.code === 'permission-denied') {
    return 'You do not have permission to update this profile.';
  }

  if (error.code === 'unavailable' || error.code === 'network-request-failed') {
    return 'Unable to connect. Check your internet connection and try again.';
  }

  return 'We could not save your profile. Please try again.';
}

function getAuthErrorMessage(error) {
  switch (error.code) {
    case 'auth/email-already-in-use':
      return 'An account with this email already exists. Try logging in instead.';
    case 'auth/invalid-email':
      return 'Please enter a valid email address.';
    case 'auth/invalid-credential':
    case 'auth/user-not-found':
    case 'auth/wrong-password':
      return 'The email or password is incorrect. Please try again.';
    case 'auth/weak-password':
      return 'Choose a stronger password with at least 8 characters.';
    case 'auth/too-many-requests':
      return 'Too many attempts. Please wait a little and try again.';
    case 'auth/network-request-failed':
      return 'Unable to connect. Check your internet connection and try again.';
    case 'auth/user-disabled':
      return 'This account is disabled. Please contact support.';
    default:
      return 'We could not complete your request. Please try again.';
  }
}

function App() {
  const [currentUser, setCurrentUser] = useState(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [patientId, setPatientId] = useState('');
  const [patientProfileError, setPatientProfileError] = useState('');
  const [profileDetails, setProfileDetails] = useState({ fullName: '', phoneNumber: '' });
  const [profileDraft, setProfileDraft] = useState({ fullName: '', phoneNumber: '' });
  const [isEditingProfile, setIsEditingProfile] = useState(false);
  const [profileSaving, setProfileSaving] = useState(false);
  const [profileMessage, setProfileMessage] = useState('');
  const [profileMessageType, setProfileMessageType] = useState('error');
  const profileLoadVersion = useRef(0);
  const activeProfileUidRef = useRef(null);
  const profileSaveVersionRef = useRef(0);
  const [isRegistering, setIsRegistering] = useState(true);
  const [activeSection, setActiveSection] = useState('overview');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [message, setMessage] = useState('');
  const [messageType, setMessageType] = useState('error');
  const [dashboardNotice, setDashboardNotice] = useState('');
  const [loading, setLoading] = useState(false);
  const [medicalRecordsState, setMedicalRecordsState] = useState({
    ownerUid: null,
    records: [],
  });
  const [recordsLoading, setRecordsLoading] = useState(false);
  const [recordSaving, setRecordSaving] = useState(false);
  const [recordsError, setRecordsError] = useState('');
  const activeRecordsUidRef = useRef(null);
  const recordsRequestVersionRef = useRef(0);
  const recordsAddVersionRef = useRef(0);

  const currentUserUid = currentUser?.uid || null;
  const visibleMedicalRecords =
    currentUserUid && medicalRecordsState.ownerUid === currentUserUid
      ? medicalRecordsState.records.filter(
          (record) => record?.patientUid === currentUserUid,
        )
      : [];

  const resetRecordsForUid = useCallback((nextUid, nextLoading) => {
    activeRecordsUidRef.current = nextUid;
    recordsRequestVersionRef.current += 1;
    recordsAddVersionRef.current += 1;
    setMedicalRecordsState({ ownerUid: null, records: [] });
    setRecordsError('');
    setRecordSaving(false);
    setRecordsLoading(nextLoading);
  }, []);

  const resetProfileForUid = useCallback((nextUid) => {
    activeProfileUidRef.current = nextUid;
    profileLoadVersion.current += 1;
    profileSaveVersionRef.current += 1;
    setPatientId('');
    setPatientProfileError('');
    setProfileDetails({ fullName: '', phoneNumber: '' });
    setProfileDraft({ fullName: '', phoneNumber: '' });
    setIsEditingProfile(false);
    setProfileSaving(false);
    setProfileMessage('');
    setProfileMessageType('error');
    return profileLoadVersion.current;
  }, []);

  useEffect(() => {
    let isActive = true;
    const targetUid = currentUser?.uid || null;
    activeRecordsUidRef.current = targetUid;
    const requestVersion = ++recordsRequestVersionRef.current;

    async function syncRecords() {
      if (!currentUser || !targetUid) {
        if (isActive) {
          setMedicalRecordsState({ ownerUid: null, records: [] });
          setRecordsError('');
          setRecordsLoading(false);
        }
        return;
      }

      setMedicalRecordsState((current) =>
        current.ownerUid === targetUid
          ? current
          : { ownerUid: null, records: [] },
      );
      setRecordsLoading(true);
      setRecordsError('');

      try {
        const records = await getMedicalRecords(currentUser);

        if (
          isActive &&
          activeRecordsUidRef.current === targetUid &&
          recordsRequestVersionRef.current === requestVersion
        ) {
          setMedicalRecordsState({
            ownerUid: targetUid,
            records,
          });
        }
      } catch (error) {
        console.error('Error loading medical records:', error);

        if (
          isActive &&
          activeRecordsUidRef.current === targetUid &&
          recordsRequestVersionRef.current === requestVersion
        ) {
          setMedicalRecordsState({ ownerUid: null, records: [] });
          setRecordsError('Unable to load medical records. Please try again.');
        }
      } finally {
        if (isActive && activeRecordsUidRef.current === targetUid) {
          setRecordsLoading(false);
        }
      }
    }

    syncRecords();

    return () => {
      isActive = false;
    };
  }, [currentUser]);
  useEffect(() => {
    let isActive = true;
    let authEvent = 0;
    let hasReceivedAuthState = false;
    let lastUserUid = null;
    const unsubscribe = onAuthStateChanged(auth, async (user) => {
      const nextUserUid = user?.uid || null;
      if (hasReceivedAuthState && nextUserUid === lastUserUid) {
        return;
      }

      hasReceivedAuthState = true;
      lastUserUid = nextUserUid;
      const currentEvent = ++authEvent;
      resetRecordsForUid(nextUserUid, Boolean(user));
      const currentProfileEvent = resetProfileForUid(nextUserUid);

      if (!user) {
        setCurrentUser(null);
        setAuthLoading(false);
        return;
      }

      setAuthLoading(true);
      if (typeof user.getIdToken === 'function') {
        try {
          await user.getIdToken();
        } catch (error) {
          if (
            !isActive ||
            currentEvent !== authEvent ||
            currentProfileEvent !== profileLoadVersion.current
          ) {
            return;
          }

          if (INVALID_SESSION_AUTH_CODES.has(error?.code)) {
            resetRecordsForUid(null, false);
            resetProfileForUid(null);
            setCurrentUser(null);
            setAuthLoading(false);
            try {
              await signOut(auth);
            } catch {
              // Keep the UI signed out even if clearing the stale session fails.
            }
            return;
          }
        }

        if (
          !isActive ||
          currentEvent !== authEvent ||
          currentProfileEvent !== profileLoadVersion.current
        ) {
          return;
        }
      }

      setCurrentUser(user);
      try {
        const profile = await ensurePatientProfile(user);
        if (
          isActive &&
          currentEvent === authEvent &&
          currentProfileEvent === profileLoadVersion.current &&
          activeProfileUidRef.current === nextUserUid
        ) {
          setPatientId(profile.patientId);
          setProfileDetails({
            fullName:
              typeof profile.fullName === 'string' &&
              profile.fullName.trim().length > 0
                ? profile.fullName
                : user.displayName || '',
            phoneNumber:
              typeof profile.phoneNumber === 'string' ? profile.phoneNumber : '',
          });
        }
      } catch {
        if (
          isActive &&
          currentEvent === authEvent &&
          currentProfileEvent === profileLoadVersion.current &&
          activeProfileUidRef.current === nextUserUid
        ) {
          setPatientProfileError(
            'We could not load your Patient ID. Check your connection or contact support.',
          );
        }
      } finally {
        if (
          isActive &&
          currentEvent === authEvent &&
          currentProfileEvent === profileLoadVersion.current &&
          activeProfileUidRef.current === nextUserUid
        ) {
          setAuthLoading(false);
        }
      }
    });

    return () => {
      isActive = false;
      unsubscribe();
    };
  }, [resetRecordsForUid, resetProfileForUid]);

  const switchMode = () => {
    setIsRegistering((currentMode) => !currentMode);
    setMessage('');
    setPassword('');
    setConfirmPassword('');
  };

  const startProfileEdit = () => {
    setProfileDraft({ ...profileDetails });
    setProfileMessage('');
    setProfileMessageType('error');
    setIsEditingProfile(true);
  };

  const cancelProfileEdit = () => {
    setProfileDraft({ ...profileDetails });
    setProfileMessage('');
    setProfileMessageType('error');
    setIsEditingProfile(false);
  };

  const handleProfileSave = async (event) => {
    event.preventDefault();
    setProfileMessage('');
    setProfileMessageType('error');

    const fullName = profileDraft.fullName.trim();
    const phoneNumber = profileDraft.phoneNumber.trim();

    if (!fullName) {
      setProfileMessage('Please enter your full name.');
      return;
    }

    if (fullName.length > 100) {
      setProfileMessage('Your full name must be 100 characters or fewer.');
      return;
    }

    if (phoneNumber && !/^\+?[\d\s().-]{7,20}$/.test(phoneNumber)) {
      setProfileMessage('Enter a valid phone number, or leave the field blank.');
      return;
    }

    const updates = {};
    if (fullName !== profileDetails.fullName) updates.fullName = fullName;
    if (phoneNumber !== profileDetails.phoneNumber) updates.phoneNumber = phoneNumber;

    if (Object.keys(updates).length === 0) {
      setProfileMessageType('success');
      setProfileMessage('There are no changes to save.');
      setIsEditingProfile(false);
      return;
    }

    const targetUser = currentUser;
    const targetUid = targetUser?.uid || null;
    if (!targetUser || !targetUid) {
      setProfileMessageType('error');
      setProfileMessage('You do not have permission to update this profile.');
      return;
    }

    const saveVersion = ++profileSaveVersionRef.current;

    try {
      setProfileSaving(true);
      const profileRef = doc(db, 'users', targetUid);
      await updateDoc(profileRef, updates);

      if (
        activeProfileUidRef.current !== targetUid ||
        profileSaveVersionRef.current !== saveVersion
      ) {
        return;
      }

      setProfileDetails((currentDetails) => ({ ...currentDetails, ...updates }));
      setProfileMessageType('success');
      setProfileMessage('Your profile has been saved.');
      setIsEditingProfile(false);
    } catch (error) {
      if (
        activeProfileUidRef.current === targetUid &&
        profileSaveVersionRef.current === saveVersion
      ) {
        setProfileMessageType('error');
        setProfileMessage(getProfileErrorMessage(error));
      }
    } finally {
      if (
        activeProfileUidRef.current === targetUid &&
        profileSaveVersionRef.current === saveVersion
      ) {
        setProfileSaving(false);
      }
    }
  };

  const handleSubmit = async (event) => {
    event.preventDefault();
    setMessage('');
    setMessageType('error');

    const cleanEmail = email.trim();
    const cleanName = name.trim();

    if (!cleanEmail) {
      setMessage('Please enter your email address.');
      return;
    }

    if (!password) {
      setMessage('Please enter your password.');
      return;
    }

    if (isRegistering) {
      if (!cleanName) {
        setMessage('Please enter your full name.');
        return;
      }

      if (cleanName.length > 100) {
        setMessage('Your full name must be 100 characters or fewer.');
        return;
      }

      if (password !== confirmPassword) {
        setMessage('Passwords do not match. Please check both fields.');
        return;
      }

      if (password.length < 8) {
        setMessage('Your password must contain at least 8 characters.');
        return;
      }
    }

    try {
      setLoading(true);

      if (isRegistering) {
        const result = await createUserWithEmailAndPassword(
          auth,
          cleanEmail,
          password,
        );
        await updateProfile(result.user, { displayName: cleanName });
        const profile = await ensurePatientProfile(result.user, cleanName);
        profileLoadVersion.current += 1;
        setPatientId(profile.patientId);
        setProfileDetails({
          fullName:
            typeof profile.fullName === 'string' ? profile.fullName : cleanName,
          phoneNumber:
            typeof profile.phoneNumber === 'string' ? profile.phoneNumber : '',
        });
        setAuthLoading(false);
        if (activeProfileUidRef.current !== result.user.uid) {
          activeProfileUidRef.current = result.user.uid;
          profileSaveVersionRef.current += 1;
          setProfileSaving(false);
        }
        if (activeRecordsUidRef.current !== result.user.uid) {
          resetRecordsForUid(result.user.uid, true);
        }
        setCurrentUser(result.user);
        setActiveSection('overview');
        setName('');
        setEmail('');
        setPassword('');
        setConfirmPassword('');
      } else {
        await signInWithEmailAndPassword(auth, cleanEmail, password);
        setActiveSection('overview');
        setPassword('');
      }
    } catch (error) {
      setMessage(getAuthErrorMessage(error));
    } finally {
      setLoading(false);
    }
  };

  const handleAddMedicalRecord = async (formData) => {
    const targetUser = currentUser;
    const targetUid = targetUser?.uid || null;

    if (!targetUser || !targetUid) {
      setRecordsError('Unable to save medical record. Please try again.');
      return false;
    }

    const requestVersion = ++recordsRequestVersionRef.current;
    const addRequestVersion = ++recordsAddVersionRef.current;
    setRecordSaving(true);
    setRecordsError('');

    try {
      await addMedicalRecord(targetUser, formData);

      if (
        activeRecordsUidRef.current !== targetUid ||
        recordsRequestVersionRef.current !== requestVersion
      ) {
        return false;
      }

      const updatedRecords = await getMedicalRecords(targetUser);

      if (
        activeRecordsUidRef.current !== targetUid ||
        recordsRequestVersionRef.current !== requestVersion
      ) {
        return false;
      }

      setMedicalRecordsState({
        ownerUid: targetUid,
        records: updatedRecords,
      });
      return true;
    } catch (error) {
      console.error('Error adding medical record:', error);

      if (
        activeRecordsUidRef.current === targetUid &&
        recordsRequestVersionRef.current === requestVersion
      ) {
        setRecordsError('Unable to save medical record. Please try again.');
      }
      return false;
    } finally {
      if (
        activeRecordsUidRef.current === targetUid &&
        recordsAddVersionRef.current === addRequestVersion
      ) {
        setRecordSaving(false);
      }
    }
  };

  const handleLogout = async () => {
    try {
      await signOut(auth);
      if (!auth.currentUser) {
        resetRecordsForUid(null, false);
        resetProfileForUid(null);
        setDashboardNotice('');
        setIsRegistering(false);
        setActiveSection('overview');
        setMessage('');
        setEmail('');
        setPassword('');
      }
    } catch {
      setDashboardNotice('We could not log you out. Please try again.');
    }
  };

  if (authLoading) {
    return (
      <main className="auth-loading" aria-live="polite">
        <span className="brand-mark">+</span>
        <p>Loading your LifeCare account...</p>
      </main>
    );
  }

  if (currentUser) {
    const userName =
      profileDetails.fullName ||
      currentUser.displayName ||
      currentUser.email ||
      'LifeCare member';
    const activeLabel = dashboardSections.find(
      (section) => section.id === activeSection,
    )?.label;

    return (
      <main className="dashboard-page">
        <aside className="dashboard-sidebar">
          <button
            className="dashboard-brand"
            type="button"
            onClick={() => setActiveSection('overview')}
          >
            LifeCare<span>+</span>
          </button>
          <p className="sidebar-caption">YOUR HEALTH SPACE</p>

          <nav className="dashboard-nav" aria-label="Dashboard navigation">
            {dashboardSections.map((section) => (
              <button
                className={`nav-item ${activeSection === section.id ? 'active' : ''}`}
                key={section.id}
                type="button"
                onClick={() => setActiveSection(section.id)}
                aria-current={activeSection === section.id ? 'page' : undefined}
              >
                <span className="nav-icon" aria-hidden="true">{section.icon}</span>
                {section.label}
              </button>
            ))}
          </nav>

          <div className="sidebar-user">
            <span className="user-avatar" aria-hidden="true">
              {userName.charAt(0).toUpperCase()}
            </span>
            <span className="sidebar-user-copy">
              <strong>{userName}</strong>
              <small>LifeCare member</small>
            </span>
          </div>
        </aside>

        <section className="dashboard-main">
          <header className="dashboard-topbar">
            <div>
              <span className="topbar-eyebrow">PERSONAL HEALTH PORTAL</span>
              <h1>{activeLabel}</h1>
            </div>
            <button className="logout-button" type="button" onClick={handleLogout}>
              <span aria-hidden="true">↪</span> Log out
            </button>
          </header>

          {dashboardNotice && (
            <p className="dashboard-alert" role="alert">{dashboardNotice}</p>
          )}

          <div className="dashboard-content">
            {activeSection === 'overview' && (
              <>
                <section className="welcome-panel">
                  <div className="welcome-copy">
                    <p className="welcome-kicker">WELCOME TO LIFECARE</p>
                    <h2>Hello, {userName.split('@')[0]}</h2>
                    <p>
                      Your personal healthcare space is ready. Visit a section to
                      manage your profile and health information.
                    </p>
                  </div>
                  <div className="welcome-symbol" aria-hidden="true">+</div>
                </section>

                <div className="section-heading">
                  <div>
                    <p className="section-kicker">YOUR ACCOUNT</p>
                    <h2>Explore your dashboard</h2>
                  </div>
                  <p className="section-helper">Choose a section to get started</p>
                </div>

                <div className="dashboard-cards">
                  {dashboardSections.slice(1).map((section) => (
                    <button
                      className="dashboard-card"
                      key={section.id}
                      type="button"
                      onClick={() => setActiveSection(section.id)}
                    >
                      <span className={`card-icon card-icon-${section.id}`} aria-hidden="true">
                        {section.icon}
                      </span>
                      <span className="dashboard-card-title">{section.label}</span>
                      <span className="dashboard-card-description">
                        {section.id === 'profile' && 'View your account details.'}
                        {section.id === 'records' && 'Your records will appear here when added.'}
                        {section.id === 'uploads' && 'Secure report uploads are not set up yet.'}
                        {section.id === 'doctors' && 'Doctor information will appear here when added.'}
                      </span>
                      <span className="card-arrow" aria-hidden="true">→</span>
                    </button>
                  ))}
                </div>
              </>
            )}

            {activeSection === 'profile' && (
              <section className="content-panel profile-panel">
                <div className="profile-heading">
                  <span className="profile-avatar" aria-hidden="true">
                    {userName.charAt(0).toUpperCase()}
                  </span>
                  <div>
                    <p className="section-kicker">YOUR ACCOUNT</p>
                    <h2>{userName}</h2>
                    <p className="panel-intro">Update your contact details for your account.</p>
                  </div>
                </div>
                {isEditingProfile ? (
                  <form
                    className="profile-edit-form is-editing"
                    onSubmit={handleProfileSave}
                  >
                    <div className="profile-details">
                      <div className="detail-row">
                        <label htmlFor="profile-full-name">Full Name</label>
                        <input
                          id="profile-full-name"
                          className="profile-edit-input"
                          type="text"
                          value={profileDraft.fullName}
                          onChange={(event) =>
                            setProfileDraft((draft) => ({
                              ...draft,
                              fullName: event.target.value,
                            }))
                          }
                          maxLength={100}
                          required
                        />
                      </div>
                      <div className="detail-row">
                        <span>Email Address</span>
                        <strong>{currentUser.email || 'No email available'}</strong>
                      </div>
                      <div className="detail-row">
                        <label htmlFor="profile-phone-number">Phone Number</label>
                        <input
                          id="profile-phone-number"
                          className="profile-edit-input"
                          type="tel"
                          value={profileDraft.phoneNumber}
                          onChange={(event) =>
                            setProfileDraft((draft) => ({
                              ...draft,
                              phoneNumber: event.target.value,
                            }))
                          }
                          maxLength={20}
                          placeholder="Optional"
                          autoComplete="tel"
                        />
                      </div>
                      <div className="detail-row">
                        <span>Patient ID</span>
                        <strong className={patientId ? 'patient-id-value' : undefined}>
                          {patientId || patientProfileError || 'Patient ID is loading...'}
                        </strong>
                      </div>
                    </div>

                    {profileMessage && (
                      <p
                        className={`profile-message ${profileMessageType}`}
                        role={profileMessageType === 'error' ? 'alert' : 'status'}
                      >
                        {profileMessage}
                      </p>
                    )}

                    <div className="profile-actions">
                      <button
                        key="save-profile"
                        className="profile-save-button"
                        type="submit"
                        disabled={profileSaving}
                      >
                        {profileSaving ? 'Saving...' : 'Save Changes'}
                      </button>
                      <button
                        key="cancel-profile"
                        className="profile-cancel-button"
                        type="button"
                        onClick={cancelProfileEdit}
                        disabled={profileSaving}
                      >
                        Cancel
                      </button>
                    </div>
                  </form>
                ) : (
                  <>
                    <div className="profile-details">
                      <div className="detail-row">
                        <span>Full Name</span>
                        <strong>{profileDetails.fullName || 'No name added to your account'}</strong>
                      </div>
                      <div className="detail-row">
                        <span>Email Address</span>
                        <strong>{currentUser.email || 'No email available'}</strong>
                      </div>
                      <div className="detail-row">
                        <span>Phone Number</span>
                        <strong>{profileDetails.phoneNumber || 'Not provided'}</strong>
                      </div>
                      <div className="detail-row">
                        <span>Patient ID</span>
                        <strong className={patientId ? 'patient-id-value' : undefined}>
                          {patientId || patientProfileError || 'Patient ID is loading...'}
                        </strong>
                      </div>
                    </div>

                    {profileMessage && (
                      <p
                        className={`profile-message ${profileMessageType}`}
                        role={profileMessageType === 'error' ? 'alert' : 'status'}
                      >
                        {profileMessage}
                      </p>
                    )}

                    <div className="profile-actions">
                      <button
                        key="edit-profile"
                        className="profile-save-button"
                        type="button"
                        onClick={startProfileEdit}
                      >
                        Edit Details
                      </button>
                    </div>
                  </>
                )}
              </section>
            )}

            {activeSection === 'records' && (
              <>
                {recordsError && (
                  <p className="records-error" role="alert">
                    {recordsError}
                  </p>
                )}
                <MedicalRecords
                  key={currentUserUid}
                  records={visibleMedicalRecords}
                  onAddRecord={handleAddMedicalRecord}
                  loading={recordSaving || recordsLoading}
                />
              </>
            )}

            {activeSection === 'uploads' && (
              <section className="content-panel empty-panel">
                <span className="empty-icon" aria-hidden="true">↑</span>
                <p className="section-kicker">UPLOAD REPORTS</p>
                <h2>Report uploads are not set up yet</h2>
                <p>
                  This section is a placeholder for future uploads. No files are
                  selected, uploaded, or stored.
                </p>
              </section>
            )}

            {activeSection === 'doctors' && (
              <section className="content-panel empty-panel">
                <span className="empty-icon" aria-hidden="true">+</span>
                <p className="section-kicker">DOCTOR INFORMATION</p>
                <h2>No doctor information has been added</h2>
                <p>
                  Doctor details are not connected to the project yet, so this
                  section is currently empty.
                </p>
              </section>
            )}
          </div>
          <footer className="dashboard-footer">LifeCare · Your health journey, thoughtfully organized</footer>
        </section>
      </main>
    );
  }

  return (
    <main className="register-page">
      <section className="register-card" aria-labelledby="form-title">
        <h1>LifeCare<span>+</span></h1>
        <h2 id="form-title">
          {isRegistering ? 'Create Your Account' : 'Welcome Back'}
        </h2>
        <p className="subtitle">
          {isRegistering
            ? 'Begin your lifelong healthcare journey with us.'
            : 'Log in to continue your healthcare journey.'}
        </p>

        <form onSubmit={handleSubmit}>
          {isRegistering && (
            <>
              <label htmlFor="full-name">Full Name</label>
              <input
                id="full-name"
                type="text"
                placeholder="Enter your full name"
                value={name}
                onChange={(event) => setName(event.target.value)}
                autoComplete="name"
                maxLength={100}
                required
              />
            </>
          )}

          <label htmlFor="email">Email Address</label>
          <input
            id="email"
            type="email"
            placeholder="Enter your email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            autoComplete="email"
            required
          />

          <label htmlFor="password">Password</label>
          <input
            id="password"
            type="password"
            placeholder={isRegistering ? 'Minimum 8 characters' : 'Enter your password'}
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            autoComplete={isRegistering ? 'new-password' : 'current-password'}
            minLength={isRegistering ? 8 : undefined}
            required
          />

          {isRegistering && (
            <>
              <label htmlFor="confirm-password">Confirm Password</label>
              <input
                id="confirm-password"
                type="password"
                placeholder="Confirm your password"
                value={confirmPassword}
                onChange={(event) => setConfirmPassword(event.target.value)}
                autoComplete="new-password"
                required
              />
            </>
          )}

          {message && (
            <p className={`message ${messageType}`} role={messageType === 'error' ? 'alert' : 'status'}>
              {message}
            </p>
          )}

          <button type="submit" disabled={loading}>
            {loading
              ? isRegistering
                ? 'Creating Account...'
                : 'Logging In...'
              : isRegistering
                ? 'Create Account'
                : 'Log In'}
          </button>
        </form>

        <p className="login-text">
          {isRegistering ? 'Already have an account?' : 'New to LifeCare?'}{' '}
          <button className="mode-switch" type="button" onClick={switchMode}>
            {isRegistering ? 'Log in' : 'Create an account'}
          </button>
        </p>
        <p className="privacy-text">Your health journey deserves secure care.</p>
      </section>
    </main>
  );
}

export default App;
