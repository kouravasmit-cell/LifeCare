import { useEffect, useState } from 'react';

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

  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const res = await getMyDoctorProfile(currentUser);
        if (!active) return;
        setDoctor(res.doctor);
        setDraft({
          phoneNumber: res.doctor.phoneNumber || '',
          specialization: res.doctor.specialization || '',
          clinicName: res.doctor.clinicName || '',
        });
      } catch (err) {
        if (active) setError(err.message);
      } finally {
        if (active) setLoading(false);
      }
    }
    load();
    return () => {
      active = false;
    };
  }, [currentUser]);

  async function handleSave(event) {
    event.preventDefault();
    setMessage('');
    setError('');
    try {
      setSaving(true);
      const res = await updateMyDoctorProfile(currentUser, draft);
      setDoctor(res.doctor);
      setMessage('Doctor profile updated.');
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  }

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
              required
            />
          </label>
          <button type="submit" disabled={saving}>
            {saving ? 'Saving...' : 'Save Changes'}
          </button>
        </form>
      )}
    </section>
  );
}

export default DoctorProfilePage;
