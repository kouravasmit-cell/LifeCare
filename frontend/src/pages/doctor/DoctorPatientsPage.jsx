import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';

import { useAuth } from '../../hooks/useAuth';
import { listAuthorizedPatients } from '../../services/doctorService';

export function DoctorPatientsPage() {
  const { currentUser, doctorStatus } = useAuth();
  const [patients, setPatients] = useState([]);
  const [nextCursor, setNextCursor] = useState(null);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState('');
  const versionRef = useRef(0);
  const activeUidRef = useRef(currentUser?.uid || null);
  const isMountedRef = useRef(true);

  useEffect(() => {
    activeUidRef.current = currentUser?.uid || null;
  }, [currentUser]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      versionRef.current += 1;
    };
  }, []);

  useEffect(() => {
    let active = true;
    const version = ++versionRef.current;
    const reqUid = currentUser?.uid || null;
    async function load() {
      if (doctorStatus !== 'verified') {
        setLoading(false);
        setLoadingMore(false);
        setPatients([]);
        setNextCursor(null);
        setHasMore(false);
        setError('');
        return;
      }
      try {
        setLoading(true);
        setLoadingMore(false);
        setError('');
        setPatients([]);
        setNextCursor(null);
        setHasMore(false);
        const res = await listAuthorizedPatients(currentUser);
        if (
          active &&
          isMountedRef.current &&
          versionRef.current === version &&
          activeUidRef.current === reqUid
        ) {
          setPatients(res.patients || []);
          setNextCursor(res.nextCursor || null);
          setHasMore(Boolean(res.hasMore && res.nextCursor));
        }
      } catch (err) {
        if (
          active &&
          isMountedRef.current &&
          versionRef.current === version &&
          activeUidRef.current === reqUid
        ) {
          setPatients([]);
          setNextCursor(null);
          setHasMore(false);
          setError(err.message);
        }
      } finally {
        if (
          active &&
          isMountedRef.current &&
          versionRef.current === version &&
          activeUidRef.current === reqUid
        ) {
          setLoading(false);
        }
      }
    }
    load();
    return () => {
      active = false;
    };
  }, [currentUser, doctorStatus]);

  async function handleLoadMore() {
    if (!hasMore || !nextCursor || loadingMore) return;
    const version = ++versionRef.current;
    const reqUid = currentUser?.uid || null;
    try {
      setLoadingMore(true);
      setError('');
      const res = await listAuthorizedPatients(currentUser, {
        cursor: nextCursor,
      });
      if (
        isMountedRef.current &&
        versionRef.current === version &&
        activeUidRef.current === reqUid
      ) {
        setPatients((prev) => {
          const seen = new Set(prev.map((item) => item.consentId));
          return [...prev, ...(res.patients || []).filter((item) => !seen.has(item.consentId))];
        });
        setNextCursor(res.nextCursor || null);
        setHasMore(Boolean(res.hasMore && res.nextCursor));
      }
    } catch (err) {
      if (
        isMountedRef.current &&
        versionRef.current === version &&
        activeUidRef.current === reqUid
      ) {
        setError(err.message);
      }
    } finally {
      if (
        isMountedRef.current &&
        versionRef.current === version &&
        activeUidRef.current === reqUid
      ) {
        setLoadingMore(false);
      }
    }
  }

  if (doctorStatus !== 'verified') {
    return (
      <section className="content-panel empty-panel">
        <span className="empty-icon" aria-hidden="true">!</span>
        <p className="section-kicker">VERIFICATION REQUIRED</p>
        <h2>Patient access is locked</h2>
        <p>
          Only verified, active doctors may view patients who have granted active consent.
          Current status: <strong>{doctorStatus || 'pending'}</strong>.
        </p>
      </section>
    );
  }

  return (
    <section className="content-panel">
      <div className="records-heading">
        <div>
          <p className="section-kicker">ACTIVE CONSENTS</p>
          <h2>Consented Patients</h2>
          <p>Only patients with active, unexpired consent appear below.</p>
        </div>
      </div>

      {error && (
        <p className="records-error" role="alert">
          {error}
        </p>
      )}

      <div className="records-list">
        {loading ? (
          <p className="records-loading">Loading consented patients...</p>
        ) : patients.length === 0 ? (
          <p className="records-empty">
            {hasMore && nextCursor
              ? 'No active patient consents found in this batch. Click Load More to continue checking older consents.'
              : 'No patients have granted you active consent yet.'}
          </p>
        ) : (
          patients.map((item) => (
            <article className="record-card" key={item.consentId}>
              <h3>{item.patientName}</h3>
              <p>
                Scope:{' '}
                {item.scopeType === 'categories'
                  ? item.allowedCategories.join(', ')
                  : `${item.allowedRecordCount} selected record(s)`}
              </p>
              <p>Expires: {item.expiresAt ? item.expiresAt.slice(0, 10) : 'Unknown'}</p>
              <Link
                className="not-found-link"
                to={`/doctor/patients/${encodeURIComponent(item.patientUid)}/records?consentId=${encodeURIComponent(item.consentId)}`}
              >
                View Authorized Records
              </Link>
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

export default DoctorPatientsPage;
