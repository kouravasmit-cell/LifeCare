import { useState } from 'react';

import { useAuth } from '../hooks/useAuth';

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

export function ProfilePage() {
  const {
    currentUser,
    authSessionVersion,
    patientId,
    patientProfileError,
    profileDetails,
    profileSaving,
    profileMessage,
    profileMessageType,
    updateProfileDetails,
    clearProfileMessage,
  } = useAuth();

  const currentUserUid = currentUser?.uid || null;
  const userName =
    profileDetails.fullName ||
    currentUser?.displayName ||
    currentUser?.email ||
    'LifeCare member';

  return (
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
  );
}

export default ProfilePage;
