import { useEffect, useRef, useState } from 'react';

import { useAuth } from '../../hooks/useAuth';
import {
  getMyDoctorProfile,
  resubmitDoctorVerification,
} from '../../services/doctorService';

export function DoctorVerificationPage() {
  const { currentUser, refreshAuthClaims } = useAuth();
  const [doctor, setDoctor] = useState(null);
  const [request, setRequest] = useState(null);
  const [form, setForm] = useState(null);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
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
        setRequest(null);
        setForm(null);
        setError('');
        setNotice('');
        const res = await getMyDoctorProfile(currentUser);
        if (!active || !isMountedRef.current || activeUidRef.current !== reqUid) return;
        setDoctor(res.doctor);
        setRequest(res.latestRequest);
        setForm({
          fullName: res.doctor.fullName || '',
          phoneNumber: res.doctor.phoneNumber || '',
          registrationNumber: res.doctor.registrationNumber || '',
          issuingCouncil: res.doctor.issuingCouncil || '',
          specialization: res.doctor.specialization || '',
          clinicName: res.doctor.clinicName || '',
        });
      } catch (err) {
        if (active && isMountedRef.current && activeUidRef.current === reqUid) {
          setDoctor(null);
          setRequest(null);
          setForm(null);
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

  async function handleResubmit(event) {
    event.preventDefault();
    const actionVersion = ++actionVersionRef.current;
    const reqUid = currentUser?.uid || null;
    setError('');
    setNotice('');
    try {
      setSubmitting(true);
      const res = await resubmitDoctorVerification(currentUser, form);
      if (
        !isMountedRef.current ||
        actionVersionRef.current !== actionVersion ||
        activeUidRef.current !== reqUid
      ) {
        return;
      }
      setDoctor(res.doctor);
      setRequest((prev) => ({ ...(prev || {}), status: 'pending', reviewNotes: '' }));
      await refreshAuthClaims().catch(() => {});
      if (
        isMountedRef.current &&
        actionVersionRef.current === actionVersion &&
        activeUidRef.current === reqUid
      ) {
        setNotice('Verification request resubmitted for administrator review.');
      }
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
        setSubmitting(false);
      }
    }
  }

  if (loading) {
    return <p className="records-loading">Loading verification status...</p>;
  }

  return (
    <section className="content-panel">
      <div className="records-heading">
        <div>
          <p className="section-kicker">VERIFICATION</p>
          <h2>Account Status: {(doctor?.status || 'pending').toUpperCase()}</h2>
          <p>
            Doctor accounts can only access consented patient records after administrator approval.
          </p>
        </div>
      </div>

      {error && (
        <p className="records-error" role="alert">
          {error}
        </p>
      )}
      {notice && (
        <p className="records-notice" role="status">
          {notice}
        </p>
      )}

      {doctor && (
        <div className="profile-details">
          <div className="detail-row">
            <span>Medical Registration No.</span>
            <strong>{doctor.registrationNumber}</strong>
          </div>
          <div className="detail-row">
            <span>Issuing Council</span>
            <strong>{doctor.issuingCouncil}</strong>
          </div>
          <div className="detail-row">
            <span>Supporting Documents</span>
            <strong>Metadata only (file uploads deferred until Blaze Storage is enabled)</strong>
          </div>
          {request?.reviewNotes && (
            <div className="detail-row">
              <span>Admin Review Notes</span>
              <strong>{request.reviewNotes}</strong>
            </div>
          )}
        </div>
      )}

      {doctor?.status === 'rejected' && form && (
        <form className="record-form" onSubmit={handleResubmit}>
          <label>
            Full Name
            <input
              value={form.fullName}
              onChange={(e) => setForm((f) => ({ ...f, fullName: e.target.value }))}
              required
            />
          </label>
          <label>
            Phone Number
            <input
              value={form.phoneNumber}
              onChange={(e) => setForm((f) => ({ ...f, phoneNumber: e.target.value }))}
              required
            />
          </label>
          <label>
            Registration Number
            <input
              value={form.registrationNumber}
              onChange={(e) =>
                setForm((f) => ({ ...f, registrationNumber: e.target.value }))
              }
              required
            />
          </label>
          <label>
            Issuing Medical Council
            <input
              value={form.issuingCouncil}
              onChange={(e) =>
                setForm((f) => ({ ...f, issuingCouncil: e.target.value }))
              }
              required
            />
          </label>
          <label>
            Specialization
            <input
              value={form.specialization}
              onChange={(e) =>
                setForm((f) => ({ ...f, specialization: e.target.value }))
              }
              required
            />
          </label>
          <label>
            Clinic / Hospital
            <input
              value={form.clinicName}
              onChange={(e) => setForm((f) => ({ ...f, clinicName: e.target.value }))}
              required
            />
          </label>
          <button type="submit" disabled={submitting}>
            {submitting ? 'Resubmitting...' : 'Resubmit for Verification'}
          </button>
        </form>
      )}
    </section>
  );
}

export default DoctorVerificationPage;
