import { useCallback, useEffect, useRef, useState } from 'react';

import { useAuth } from '../../hooks/useAuth';
import {
  decideDoctorVerification,
  listVerificationRequests,
  syncDoctorAuthState,
} from '../../services/adminService';

const VERIFICATION_METHOD_OPTIONS = [
  { value: 'manual_registry_lookup', label: 'Manual Registry Lookup' },
  { value: 'official_council_portal', label: 'Official Medical Council Portal' },
  { value: 'institutional_confirmation', label: 'Institutional Confirmation' },
  { value: 'phone_callback', label: 'Verified Phone Callback' },
];

export function AdminVerificationsPage() {
  const { currentUser } = useAuth();
  return (
    <AdminVerificationsContent
      key={currentUser?.uid || 'anon'}
      currentUser={currentUser}
    />
  );
}

function AdminVerificationsContent({ currentUser }) {
  const [statusFilter, setStatusFilter] = useState('pending');
  const [doctors, setDoctors] = useState([]);
  const [nextCursor, setNextCursor] = useState(null);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [reasonByUid, setReasonByUid] = useState({});
  const [methodByUid, setMethodByUid] = useState({});
  const [evidenceByUid, setEvidenceByUid] = useState({});
  const [busyUid, setBusyUid] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const loadVersionRef = useRef(0);
  const decisionVersionRef = useRef(0);
  const activeUidRef = useRef(currentUser?.uid || null);
  const isMountedRef = useRef(true);

  useEffect(() => {
    activeUidRef.current = currentUser?.uid || null;
  }, [currentUser]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      loadVersionRef.current += 1;
      decisionVersionRef.current += 1;
    };
  }, []);

  const loadDoctors = useCallback(async () => {
    const version = ++loadVersionRef.current;
    const reqUid = currentUser?.uid || null;
    try {
      setLoading(true);
      setLoadingMore(false);
      setError('');
      setNextCursor(null);
      setHasMore(false);
      const res = await listVerificationRequests(currentUser, statusFilter);
      if (
        isMountedRef.current &&
        loadVersionRef.current === version &&
        activeUidRef.current === reqUid
      ) {
        setDoctors(res.doctors || []);
        setNextCursor(res.nextCursor || null);
        setHasMore(Boolean(res.hasMore && res.nextCursor));
      }
    } catch (err) {
      if (
        isMountedRef.current &&
        loadVersionRef.current === version &&
        activeUidRef.current === reqUid
      ) {
        setDoctors([]);
        setNextCursor(null);
        setHasMore(false);
        setError(err.message);
      }
    } finally {
      if (
        isMountedRef.current &&
        loadVersionRef.current === version &&
        activeUidRef.current === reqUid
      ) {
        setLoading(false);
      }
    }
  }, [currentUser, statusFilter]);

  useEffect(() => {
    let active = true;
    const version = ++loadVersionRef.current;
    const reqUid = currentUser?.uid || null;
    async function fetchDoctors() {
      try {
        setLoading(true);
        setLoadingMore(false);
        setError('');
        setNotice('');
        setDoctors([]);
        setNextCursor(null);
        setHasMore(false);
        const res = await listVerificationRequests(currentUser, statusFilter);
        if (
          active &&
          isMountedRef.current &&
          loadVersionRef.current === version &&
          activeUidRef.current === reqUid
        ) {
          setDoctors(res.doctors || []);
          setNextCursor(res.nextCursor || null);
          setHasMore(Boolean(res.hasMore && res.nextCursor));
        }
      } catch (err) {
        if (
          active &&
          isMountedRef.current &&
          loadVersionRef.current === version &&
          activeUidRef.current === reqUid
        ) {
          setDoctors([]);
          setNextCursor(null);
          setHasMore(false);
          setError(err.message);
        }
      } finally {
        if (
          active &&
          isMountedRef.current &&
          loadVersionRef.current === version &&
          activeUidRef.current === reqUid
        ) {
          setLoading(false);
        }
      }
    }
    fetchDoctors();
    return () => {
      active = false;
    };
  }, [currentUser, statusFilter]);

  async function handleLoadMore() {
    if (!hasMore || !nextCursor || loadingMore) return;
    const version = ++loadVersionRef.current;
    const reqUid = currentUser?.uid || null;
    try {
      setLoadingMore(true);
      setError('');
      const res = await listVerificationRequests(currentUser, statusFilter, {
        cursor: nextCursor,
      });
      if (
        isMountedRef.current &&
        loadVersionRef.current === version &&
        activeUidRef.current === reqUid
      ) {
        setDoctors((prev) => {
          const seen = new Set(prev.map((d) => d.uid));
          return [...prev, ...(res.doctors || []).filter((d) => !seen.has(d.uid))];
        });
        setNextCursor(res.nextCursor || null);
        setHasMore(Boolean(res.hasMore && res.nextCursor));
      }
    } catch (err) {
      if (
        isMountedRef.current &&
        loadVersionRef.current === version &&
        activeUidRef.current === reqUid
      ) {
        setError(err.message);
      }
    } finally {
      if (
        isMountedRef.current &&
        loadVersionRef.current === version &&
        activeUidRef.current === reqUid
      ) {
        setLoadingMore(false);
      }
    }
  }

  async function handleDecision(doctorUid, decision) {
    setError('');
    setNotice('');

    const reason = (reasonByUid[doctorUid] || '').trim();
    const verificationMethod = methodByUid[doctorUid] || '';
    const evidenceReference = (evidenceByUid[doctorUid] || '').trim();

    if (decision === 'verified') {
      if (!verificationMethod) {
        setError('Select a verification method before approving a doctor.');
        return;
      }
      if (evidenceReference.length < 5) {
        setError(
          'Enter an external verification evidence reference (at least 5 characters) before approving.',
        );
        return;
      }
    }

    if (
      (decision === 'rejected' || decision === 'suspended') &&
      reason.length < 3
    ) {
      setError('Enter a brief reason before rejecting or suspending a doctor.');
      return;
    }

    const decisionVersion = ++decisionVersionRef.current;
    const reqUid = currentUser?.uid || null;
    try {
      setBusyUid(doctorUid);
      await decideDoctorVerification(currentUser, doctorUid, {
        decision,
        reason,
        verificationMethod,
        evidenceReference,
      });
      if (
        !isMountedRef.current ||
        decisionVersionRef.current !== decisionVersion ||
        activeUidRef.current !== reqUid
      ) {
        return;
      }
      setNotice(`Doctor ${doctorUid} updated to ${decision}.`);
      await loadDoctors();
    } catch (err) {
      if (
        isMountedRef.current &&
        decisionVersionRef.current === decisionVersion &&
        activeUidRef.current === reqUid
      ) {
        setError(err.message);
      }
    } finally {
      if (
        isMountedRef.current &&
        decisionVersionRef.current === decisionVersion &&
        activeUidRef.current === reqUid
      ) {
        setBusyUid('');
      }
    }
  }

  async function handleSyncAuth(doctorUid) {
    setError('');
    setNotice('');
    const decisionVersion = ++decisionVersionRef.current;
    const reqUid = currentUser?.uid || null;
    try {
      setBusyUid(doctorUid);
      const res = await syncDoctorAuthState(currentUser, doctorUid);
      if (
        !isMountedRef.current ||
        decisionVersionRef.current !== decisionVersion ||
        activeUidRef.current !== reqUid
      ) {
        return;
      }
      setNotice(
        res?.synced?.alreadySynced
          ? `Doctor ${doctorUid} Auth state is already synchronized.`
          : `Doctor ${doctorUid} Auth claims and session state synchronized.`,
      );
      await loadDoctors();
    } catch (err) {
      if (
        isMountedRef.current &&
        decisionVersionRef.current === decisionVersion &&
        activeUidRef.current === reqUid
      ) {
        setError(err.message);
      }
    } finally {
      if (
        isMountedRef.current &&
        decisionVersionRef.current === decisionVersion &&
        activeUidRef.current === reqUid
      ) {
        setBusyUid('');
      }
    }
  }

  return (
    <section className="content-panel">
      <div className="records-heading">
        <div>
          <p className="section-kicker">VERIFICATION QUEUE</p>
          <h2>Doctor Verification Review</h2>
          <p>
            Approve, reject, or suspend doctor accounts. Independent verification evidence is required to approve.
          </p>
        </div>
        <select
          aria-label="Filter doctor status"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
        >
          <option value="pending">Pending</option>
          <option value="verified">Verified</option>
          <option value="rejected">Rejected</option>
          <option value="suspended">Suspended</option>
          <option value="">All</option>
        </select>
      </div>

      <p className="records-notice" role="note">
        Self-reported credentials are not proof of identity or professional medical
        registration. Verify the doctor independently outside LifeCare (for example,
        via the issuing medical council registry) and record the verification method
        and evidence reference before approving. Document uploads require Blaze Cloud
        Storage and are deferred.
      </p>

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

      <div className="records-list">
        {loading ? (
          <p className="records-loading">Loading doctor accounts...</p>
        ) : doctors.length === 0 ? (
          <p className="records-empty">No doctor accounts in this status.</p>
        ) : (
          doctors.map((doctor) => (
            <article className="record-card" key={doctor.uid}>
              <h3>{doctor.fullName}</h3>
              <p>Email: {doctor.email}</p>
              <p>
                Registration (self-reported): {doctor.registrationNumber} ({doctor.issuingCouncil})
              </p>
              <p>{doctor.specialization} · {doctor.clinicName}</p>
              <p>
                Credential State:{' '}
                <strong>
                  {doctor.credentialVerificationState === 'independently_verified'
                    ? 'Independently Verified'
                    : doctor.credentialVerificationState === 'rejected'
                      ? 'Rejected'
                      : 'Self-Reported (Unverified)'}
                </strong>
              </p>
              {doctor.verifiedByUid && (
                <p>
                  Verified by: {doctor.verifiedByUid}
                  {doctor.verifiedAt ? ` on ${doctor.verifiedAt.slice(0, 10)}` : ''}
                </p>
              )}
              {doctor.verificationMethod && (
                <p>Method: {doctor.verificationMethod}</p>
              )}
              {doctor.evidenceReference && (
                <p>Evidence Ref: {doctor.evidenceReference}</p>
              )}
              <span>{doctor.status.toUpperCase()}</span>
              {(doctor.reconciliationRequired ||
                doctor.claimSyncPending ||
                doctor.tokenRevokePending) && (
                <div className="records-error" role="alert">
                  <p>
                    <strong>Auth sync reconciliation required:</strong>{' '}
                    {[
                      doctor.claimSyncPending ? 'claim sync pending' : '',
                      doctor.tokenRevokePending ? 'token revocation pending' : '',
                    ]
                      .filter(Boolean)
                      .join(', ') || doctor.failureStage || 'pending review'}
                    .
                  </p>
                  <button
                    className="records-retry-button"
                    type="button"
                    disabled={busyUid === doctor.uid}
                    onClick={() => handleSyncAuth(doctor.uid)}
                  >
                    {busyUid === doctor.uid ? 'Syncing...' : 'Retry Auth Sync'}
                  </button>
                </div>
              )}

              {(doctor.status === 'pending' || doctor.status === 'suspended') && (
                <>
                  <select
                    aria-label={`Verification method for ${doctor.fullName}`}
                    value={methodByUid[doctor.uid] || ''}
                    onChange={(e) =>
                      setMethodByUid((prev) => ({
                        ...prev,
                        [doctor.uid]: e.target.value,
                      }))
                    }
                  >
                    <option value="">Select verification method...</option>
                    {VERIFICATION_METHOD_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                  <input
                    type="text"
                    aria-label={`Evidence reference for ${doctor.fullName}`}
                    placeholder="External evidence reference (e.g., council registry ticket #)"
                    maxLength={300}
                    value={evidenceByUid[doctor.uid] || ''}
                    onChange={(e) =>
                      setEvidenceByUid((prev) => ({
                        ...prev,
                        [doctor.uid]: e.target.value,
                      }))
                    }
                  />
                </>
              )}

              <input
                type="text"
                aria-label={`Review reason for ${doctor.fullName}`}
                placeholder="Review reason (required for reject/suspend)"
                maxLength={500}
                value={reasonByUid[doctor.uid] || ''}
                onChange={(e) =>
                  setReasonByUid((prev) => ({
                    ...prev,
                    [doctor.uid]: e.target.value,
                  }))
                }
              />
              <div className="profile-actions">
                {(doctor.status === 'pending' || doctor.status === 'suspended') && (
                  <button
                    className="profile-save-button"
                    type="button"
                    disabled={busyUid === doctor.uid}
                    onClick={() => handleDecision(doctor.uid, 'verified')}
                  >
                    Approve
                  </button>
                )}
                {(doctor.status === 'pending' || doctor.status === 'suspended') && (
                  <button
                    className="profile-cancel-button"
                    type="button"
                    disabled={busyUid === doctor.uid}
                    onClick={() => handleDecision(doctor.uid, 'rejected')}
                  >
                    Reject
                  </button>
                )}
                {doctor.status === 'verified' && (
                  <button
                    className="profile-cancel-button"
                    type="button"
                    disabled={busyUid === doctor.uid}
                    onClick={() => handleDecision(doctor.uid, 'suspended')}
                  >
                    Suspend
                  </button>
                )}
              </div>
            </article>
          ))
        )}
      </div>
      {hasMore && nextCursor && (
        <div className="profile-actions">
          <button
            className="records-retry-button"
            type="button"
            disabled={loadingMore}
            onClick={handleLoadMore}
          >
            {loadingMore ? 'Loading more...' : 'Load More'}
          </button>
        </div>
      )}
    </section>
  );
}

export default AdminVerificationsPage;
