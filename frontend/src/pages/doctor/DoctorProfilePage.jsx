import { useEffect, useRef, useState } from 'react';

import { useAuth } from '../../hooks/useAuth';
import {
  getMyDoctorProfile,
  updateMyDoctorProfile,
} from '../../services/doctorService';

export function DoctorProfilePage() {
  const { currentUser } = useAuth();
  const [doctor, setDoctor] = useState(null);
  const [draft, setDraft] = useState({
    phoneNumber: '',
    specialization: '',
    clinicName: '',
  });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const actionVersionRef = useRef(0);
  const activeUidRef = useRef(currentUser?.uid || null);
  const isMountedRef = useRef(true);

  useEffect(() => {
    activeUidRef.current = currentUser?.uid || null;
  }, [currentUser]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      actionVersionRef.current += 1;
    };
  }, []);

  useEffect(() => {
    let active = true;
    const reqUid = currentUser?.uid || null;
    async function load() {
      try {
        setLoading(true);
        setDoctor(null);
        setDraft({
          phoneNumber: '',
          specialization: '',
          clinicName: '',
        });
        setMessage('');
        setError('');
        const res = await getMyDoctorProfile(currentUser);
        if (!active || !isMountedRef.current || activeUidRef.current !== reqUid) return;
        setDoctor(res.doctor);
        setDraft({
          phoneNumber: res.doctor.phoneNumber || '',
          specialization: res.doctor.specialization || '',
          clinicName: res.doctor.clinicName || '',
        });
      } catch (err) {
        if (active && isMountedRef.current && activeUidRef.current === reqUid) {
          setDoctor(null);
          setError(err.message);
        }
      } finally {
        if (active && isMountedRef.current && activeUidRef.current === reqUid) {
          setLoading(false);
        }
      }
    }
    load();
    return () => {
      active = false;
    };
  }, [currentUser]);

  async function handleSave(event) {
    event.preventDefault();
    if (doctor?.status === 'rejected' || doctor?.status === 'suspended') {
      setError('Rejected or suspended doctor accounts cannot update profile details.');
      return;
    }
    const actionVersion = ++actionVersionRef.current;
    const reqUid = currentUser?.uid || null;
    setMessage('');
    setError('');
    try {
      setSaving(true);
      const res = await updateMyDoctorProfile(currentUser, draft);
      if (
        !isMountedRef.current ||
        actionVersionRef.current !== actionVersion ||
        activeUidRef.current !== reqUid
      ) {
        return;
      }
      setDoctor(res.doctor);
      setMessage('Doctor profile updated.');
    } catch (err) {
      if (
        isMountedRef.current &&
        actionVersionRef.current === actionVersion &&
        activeUidRef.current === reqUid
      ) {
        setError(err.message);
      }
    } finally {
      if (
        isMountedRef.current &&
        actionVersionRef.current === actionVersion &&
        activeUidRef.current === reqUid
      ) {
        setSaving(false);
      }
    }
  }

  const profileLocked =
    doctor?.status === 'rejected' || doctor?.status === 'suspended';

  if (loading) {
    return <p className="records-loading">Loading doctor profile...</p>;
  }

  return (
    <section className="content-panel profile-panel">
      <div className="profile-heading">
        <div>
          <p className="section-kicker">VERIFIED IDENTITY</p>
          <h2>{doctor?.fullName || currentUser?.email}</h2>
          <p className="panel-intro">
            Status: <strong>{doctor?.status || 'unknown'}</strong>
          </p>
        </div>
      </div>

      {error && (
        <p className="records-error" role="alert">
          {error}
        </p>
      )}
      {message && (
        <p className="records-notice" role="status">
          {message}
        </p>
      )}

      {doctor && (
        <form className="record-form" onSubmit={handleSave}>
          {profileLocked && (
            <p className="records-notice" role="note">
              Profile editing is locked while your account is {doctor.status}.
              {doctor.status === 'rejected'
                ? ' Use the Verification page to resubmit updated credentials.'
                : ' Contact an administrator for review.'}
            </p>
          )}
          <label>
            Registration Number (read-only)
            <input value={doctor.registrationNumber} disabled />
          </label>
          <label>
            Issuing Medical Council (read-only)
            <input value={doctor.issuingCouncil} disabled />
          </label>
          <label>
            Phone Number
            <input
              value={draft.phoneNumber}
              onChange={(e) =>
                setDraft((d) => ({ ...d, phoneNumber: e.target.value }))
              }
              maxLength={20}
              disabled={profileLocked || saving}
              required
            />
          </label>
          <label>
            Specialization
            <input
              value={draft.specialization}
              onChange={(e) =>
                setDraft((d) => ({ ...d, specialization: e.target.value }))
              }
              maxLength={100}
              disabled={profileLocked || saving}
              required
            />
          </label>
          <label>
            Clinic / Hospital
            <input
              value={draft.clinicName}
              onChange={(e) =>
                setDraft((d) => ({ ...d, clinicName: e.target.value }))
              }
              maxLength={150}
              disabled={profileLocked || saving}
              required
            />
          </label>
          <button type="submit" disabled={profileLocked || saving}>
            {saving ? 'Saving...' : 'Save Changes'}
          </button>
        </form>
      )}
    </section>
  );
}

export default DoctorProfilePage;
