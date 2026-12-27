import { useEffect, useRef, useState } from 'react';

import { useAuth } from '../../hooks/useAuth';
import { listMyAuditLogs } from '../../services/auditService';

export function DoctorAccessHistoryPage() {
  const { currentUser } = useAuth();
  const [logs, setLogs] = useState([]);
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
      try {
        setLoading(true);
        setLoadingMore(false);
        setError('');
        setLogs([]);
        setNextCursor(null);
        setHasMore(false);
        const res = await listMyAuditLogs(currentUser, 50);
        if (
          active &&
          isMountedRef.current &&
          versionRef.current === version &&
          activeUidRef.current === reqUid
        ) {
          setLogs(res.logs || []);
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
          setLogs([]);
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
  }, [currentUser]);

  async function handleLoadMore() {
    if (!hasMore || !nextCursor || loadingMore) return;
    const version = ++versionRef.current;
    const reqUid = currentUser?.uid || null;
    try {
      setLoadingMore(true);
      setError('');
      const res = await listMyAuditLogs(currentUser, 50, nextCursor);
      if (
        isMountedRef.current &&
        versionRef.current === version &&
        activeUidRef.current === reqUid
      ) {
        setLogs((prev) => {
          const seen = new Set(prev.map((item) => item.eventId));
          return [...prev, ...(res.logs || []).filter((item) => !seen.has(item.eventId))];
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

  return (
    <section className="content-panel">
      <div className="records-heading">
        <div>
          <p className="section-kicker">AUDIT TRAIL</p>
          <h2>Access History</h2>
          <p>Server-recorded events for your doctor account (no PHI contents stored).</p>
        </div>
      </div>

      {error && (
        <p className="records-error" role="alert">
          {error}
        </p>
      )}

      <div className="records-list">
        {loading ? (
          <p className="records-loading">Loading access history...</p>
        ) : logs.length === 0 ? (
          <p className="records-empty">No audit events recorded yet.</p>
        ) : (
          logs.map((entry) => (
            <article className="record-card" key={entry.eventId}>
              <h3>{entry.eventType}</h3>
              <p>Result: {entry.result}</p>
              {entry.reasonCode && <p>Reason: {entry.reasonCode}</p>}
              <p>Time: {entry.timestamp || 'Pending'}</p>
              {entry.correlationId && <span>Ref: {entry.correlationId}</span>}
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

export default DoctorAccessHistoryPage;
