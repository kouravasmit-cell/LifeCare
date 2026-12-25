import { useCallback, useEffect, useRef, useState } from 'react';

import MedicalRecords from './components/MedicalRecords';
import { useAuth } from './hooks/useAuth';
import {
  addMedicalRecord,
  getMedicalRecords,
} from './services/medicalRecordsService';
import './App.css';

const dashboardSections = [
  { id: 'overview', label: 'Overview', icon: '⌂' },
  { id: 'profile', label: 'My Profile', icon: '◉' },
  { id: 'records', label: 'Medical Records', icon: '▤' },
  { id: 'uploads', label: 'Upload Reports', icon: '↑' },
  { id: 'doctors', label: 'Doctor Information', icon: '+' },
];

function ProfilePanel({
  currentUser,
  userName,
  patientId,
  patientProfileError,
  profileDetails,
  profileSaving,
  profileMessage,
  profileMessageType,
  onSaveProfile,
  onClearProfileMessage,
}) {
  const [profileDraft, setProfileDraft] = useState({
    fullName: '',
    phoneNumber: '',
  });
  const [isEditingProfile, setIsEditingProfile] = useState(false);

  const startProfileEdit = () => {
    setProfileDraft({ ...profileDetails });
    onClearProfileMessage();
    setIsEditingProfile(true);
  };

  const cancelProfileEdit = () => {
    setProfileDraft({ ...profileDetails });
    onClearProfileMessage();
    setIsEditingProfile(false);
  };

  const handleProfileSave = async (event) => {
    event.preventDefault();
    const result = await onSaveProfile(profileDraft);
    if (result?.success) {
      setIsEditingProfile(false);
    }
  };

  return (
    <section className="content-panel profile-panel">
      <div className="profile-heading">
        <span className="profile-avatar" aria-hidden="true">
          {userName.charAt(0).toUpperCase()}
        </span>
        <div>
          <p className="section-kicker">YOUR ACCOUNT</p>
          <h2>{userName}</h2>
          <p className="panel-intro">
            Update your contact details for your account.
          </p>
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
              <strong>
                {profileDetails.fullName || 'No name added to your account'}
              </strong>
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
  );
}

function App() {
  const {
    currentUser,
    authLoading,
    authSessionVersion,
    patientId,
    patientProfileError,
    profileDetails,
    profileSaving,
    profileMessage,
    profileMessageType,
    subscribeToAuthSessionChange,
    login,
    register,
    logout,
    updateProfileDetails,
    clearProfileMessage,
  } = useAuth();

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
    sessionVersion: null,
    records: [],
  });
  const [recordsLoading, setRecordsLoading] = useState(false);
  const [recordSaving, setRecordSaving] = useState(false);
  const [recordsError, setRecordsError] = useState('');
  const activeRecordsUidRef = useRef(null);
  const activeRecordsSessionVersionRef = useRef(0);
  const recordsRequestVersionRef = useRef(0);
  const recordsAddVersionRef = useRef(0);

  const currentUserUid = currentUser?.uid || null;
  const visibleMedicalRecords =
    currentUserUid &&
    medicalRecordsState.ownerUid === currentUserUid &&
    medicalRecordsState.sessionVersion === authSessionVersion
      ? medicalRecordsState.records.filter(
          (record) => record?.patientUid === currentUserUid,
        )
      : [];

  const resetRecordsForSession = useCallback(
    (nextUid, nextSessionVersion, nextLoading) => {
      activeRecordsUidRef.current = nextUid;
      activeRecordsSessionVersionRef.current = nextSessionVersion;
      recordsRequestVersionRef.current += 1;
      recordsAddVersionRef.current += 1;
      setMedicalRecordsState({
        ownerUid: null,
        sessionVersion: null,
        records: [],
      });
      setRecordsError('');
      setRecordSaving(false);
      setRecordsLoading(nextLoading);
    },
    [],
  );

  useEffect(() => {
    return subscribeToAuthSessionChange(
      ({ uid, sessionVersion, isAuthenticated }) => {
        resetRecordsForSession(uid, sessionVersion, isAuthenticated);
        setDashboardNotice('');
      },
    );
  }, [subscribeToAuthSessionChange, resetRecordsForSession]);

  useEffect(() => {
    let isActive = true;
    const targetUid = currentUser?.uid || null;
    const targetSessionVersion = authSessionVersion;

    if (targetSessionVersion < activeRecordsSessionVersionRef.current) {
      return () => {
        isActive = false;
      };
    }

    if (targetSessionVersion > activeRecordsSessionVersionRef.current) {
      activeRecordsUidRef.current = targetUid;
      activeRecordsSessionVersionRef.current = targetSessionVersion;
    }

    if (!currentUser || !targetUid) {
      if (
        isActive &&
        activeRecordsUidRef.current === null &&
        activeRecordsSessionVersionRef.current === targetSessionVersion
      ) {
        setMedicalRecordsState({
          ownerUid: null,
          sessionVersion: null,
          records: [],
        });
        setRecordsError('');
        setRecordsLoading(false);
      }
      return () => {
        isActive = false;
      };
    }

    if (
      activeRecordsUidRef.current !== targetUid ||
      activeRecordsSessionVersionRef.current !== targetSessionVersion
    ) {
      return () => {
        isActive = false;
      };
    }

    const requestVersion = ++recordsRequestVersionRef.current;

    async function syncRecords() {
      setMedicalRecordsState((current) =>
        current.ownerUid === targetUid &&
        current.sessionVersion === targetSessionVersion
          ? current
          : { ownerUid: null, sessionVersion: null, records: [] },
      );
      setRecordsLoading(true);
      setRecordsError('');

      try {
        const records = await getMedicalRecords(currentUser);

        if (
          isActive &&
          activeRecordsUidRef.current === targetUid &&
          activeRecordsSessionVersionRef.current === targetSessionVersion &&
          recordsRequestVersionRef.current === requestVersion
        ) {
          setMedicalRecordsState({
            ownerUid: targetUid,
            sessionVersion: targetSessionVersion,
            records,
          });
        }
      } catch (error) {
        console.error('Error loading medical records:', error);

        if (
          isActive &&
          activeRecordsUidRef.current === targetUid &&
          activeRecordsSessionVersionRef.current === targetSessionVersion &&
          recordsRequestVersionRef.current === requestVersion
        ) {
          setMedicalRecordsState({
            ownerUid: null,
            sessionVersion: null,
            records: [],
          });
          setRecordsError('Unable to load medical records. Please try again.');
        }
      } finally {
        if (
          isActive &&
          activeRecordsUidRef.current === targetUid &&
          activeRecordsSessionVersionRef.current === targetSessionVersion
        ) {
          setRecordsLoading(false);
        }
      }
    }

    syncRecords();

    return () => {
      isActive = false;
    };
  }, [currentUser, authSessionVersion]);

  const switchMode = () => {
    setIsRegistering((currentMode) => !currentMode);
    setMessage('');
    setPassword('');
    setConfirmPassword('');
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
        const result = await register(cleanName, cleanEmail, password);
        if (result.success) {
          setActiveSection('overview');
          setName('');
          setEmail('');
          setPassword('');
          setConfirmPassword('');
        } else if (!result.stale) {
          setMessage(result.message);
        }
      } else {
        const result = await login(cleanEmail, password);
        if (result.success) {
          setActiveSection('overview');
          setPassword('');
        } else {
          setMessage(result.message);
        }
      }
    } finally {
      setLoading(false);
    }
  };

  const handleAddMedicalRecord = async (formData) => {
    const targetUser = currentUser;
    const targetUid = targetUser?.uid || null;
    const targetSessionVersion = authSessionVersion;

    if (
      !targetUser ||
      !targetUid ||
      activeRecordsUidRef.current !== targetUid ||
      activeRecordsSessionVersionRef.current !== targetSessionVersion
    ) {
      if (activeRecordsSessionVersionRef.current === targetSessionVersion) {
        setRecordsError('Unable to save medical record. Please try again.');
      }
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
        activeRecordsSessionVersionRef.current !== targetSessionVersion ||
        recordsRequestVersionRef.current !== requestVersion
      ) {
        return false;
      }

      const updatedRecords = await getMedicalRecords(targetUser);

      if (
        activeRecordsUidRef.current !== targetUid ||
        activeRecordsSessionVersionRef.current !== targetSessionVersion ||
        recordsRequestVersionRef.current !== requestVersion
      ) {
        return false;
      }

      setMedicalRecordsState({
        ownerUid: targetUid,
        sessionVersion: targetSessionVersion,
        records: updatedRecords,
      });
      return true;
    } catch (error) {
      console.error('Error adding medical record:', error);

      if (
        activeRecordsUidRef.current === targetUid &&
        activeRecordsSessionVersionRef.current === targetSessionVersion &&
        recordsRequestVersionRef.current === requestVersion
      ) {
        setRecordsError('Unable to save medical record. Please try again.');
      }
      return false;
    } finally {
      if (
        activeRecordsUidRef.current === targetUid &&
        activeRecordsSessionVersionRef.current === targetSessionVersion &&
        recordsAddVersionRef.current === addRequestVersion
      ) {
        setRecordSaving(false);
      }
    }
  };

  const handleLogout = async () => {
    const result = await logout();
    if (result.cleared) {
      setDashboardNotice('');
      setIsRegistering(false);
      setActiveSection('overview');
      setMessage('');
      setEmail('');
      setPassword('');
    } else if (result.error) {
      setDashboardNotice(result.error);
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
              <ProfilePanel
                key={`${currentUserUid}:${authSessionVersion}`}
                currentUser={currentUser}
                userName={userName}
                patientId={patientId}
                patientProfileError={patientProfileError}
                profileDetails={profileDetails}
                profileSaving={profileSaving}
                profileMessage={profileMessage}
                profileMessageType={profileMessageType}
                onSaveProfile={updateProfileDetails}
                onClearProfileMessage={clearProfileMessage}
              />
            )}

            {activeSection === 'records' && (
              <>
                {recordsError && (
                  <p className="records-error" role="alert">
                    {recordsError}
                  </p>
                )}
                <MedicalRecords
                  key={`${currentUserUid}:${authSessionVersion}`}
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
