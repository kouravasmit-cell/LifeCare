import { useEffect, useRef, useState } from 'react';

import { useAuth } from '../../hooks/useAuth';
import { listAdminAuditLogs } from '../../services/adminService';

export function AdminAuditLogsPage() {
  const { currentUser } = useAuth();
  const [logs, setLogs] = useState([]);
  const [eventType, setEventType] = useState('');
  const [nextCursor, setNextCursor] = useState(null);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState('');
  const requestVersionRef = useRef(0);
  const activeUidRef = useRef(currentUser?.uid || null);
  const isMountedRef = useRef(true);

  useEffect(() => {
    activeUidRef.current = currentUser?.uid || null;
  }, [currentUser]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      requestVersionRef.current += 1;
    };
  }, []);

  useEffect(() => {
    let active = true;
    const version = ++requestVersionRef.current;
    const reqUid = currentUser?.uid || null;
    async function load() {
      try {
        setLoading(true);
        setLoadingMore(false);
        setError('');
        setLogs([]);
        setNextCursor(null);
        setHasMore(false);
        const res = await listAdminAuditLogs(currentUser, eventType);
        if (
          active &&
          isMountedRef.current &&
          requestVersionRef.current === version &&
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
          requestVersionRef.current === version &&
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
          requestVersionRef.current === version &&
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
  }, [currentUser, eventType]);

  async function handleLoadMore() {
    if (!hasMore || !nextCursor || loadingMore) return;
    const version = ++requestVersionRef.current;
    const reqUid = currentUser?.uid || null;
    try {
      setLoadingMore(true);
      setError('');
      const res = await listAdminAuditLogs(currentUser, eventType, {
        cursor: nextCursor,
      });
      if (
        isMountedRef.current &&
        requestVersionRef.current === version &&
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
        requestVersionRef.current === version &&
        activeUidRef.current === reqUid
      ) {
        setError(err.message);
      }
    } finally {
      if (
        isMountedRef.current &&
        requestVersionRef.current === version &&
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
          <p className="section-kicker">SECURITY MONITORING</p>
          <h2>Administrative Audit Logs</h2>
          <p>Read-only server-generated events. No medical record contents are stored here.</p>
        </div>
        <select
          aria-label="Filter event type"
          value={eventType}
          onChange={(e) => setEventType(e.target.value)}
        >
          <option value="">All Events</option>
          <option value="DOCTOR_REGISTERED">DOCTOR_REGISTERED</option>
          <option value="VERIFICATION_SUBMITTED">VERIFICATION_SUBMITTED</option>
          <option value="VERIFICATION_APPROVED">VERIFICATION_APPROVED</option>
          <option value="VERIFICATION_REJECTED">VERIFICATION_REJECTED</option>
          <option value="DOCTOR_SUSPENDED">DOCTOR_SUSPENDED</option>
          <option value="CONSENT_GRANTED">CONSENT_GRANTED</option>
          <option value="CONSENT_REVOKED">CONSENT_REVOKED</option>
          <option value="RECORD_ACCESS_GRANTED">RECORD_ACCESS_GRANTED</option>
          <option value="RECORD_ACCESS_DENIED">RECORD_ACCESS_DENIED</option>
          <option value="EXPIRED_CONSENT_ATTEMPT">EXPIRED_CONSENT_ATTEMPT</option>
          <option value="ADMIN_ACTION">ADMIN_ACTION</option>
          <option value="ADMIN_BOOTSTRAP_INITIATED">ADMIN_BOOTSTRAP_INITIATED</option>
          <option value="ADMIN_BOOTSTRAP_COMPLETED">ADMIN_BOOTSTRAP_COMPLETED</option>
          <option value="ADMIN_BOOTSTRAP_FAILED">ADMIN_BOOTSTRAP_FAILED</option>
          <option value="ADMIN_REVOKE_INITIATED">ADMIN_REVOKE_INITIATED</option>
          <option value="ADMIN_REVOKED">ADMIN_REVOKED</option>
          <option value="ADMIN_REVOKE_FAILED">ADMIN_REVOKE_FAILED</option>
          <option value="ADMIN_ROLLBACK_INITIATED">ADMIN_ROLLBACK_INITIATED</option>
          <option value="ADMIN_ROLLBACK_COMPLETED">ADMIN_ROLLBACK_COMPLETED</option>
          <option value="ADMIN_ROLLBACK_FAILED">ADMIN_ROLLBACK_FAILED</option>
          <option value="AUTH_CLAIM_SYNC_FAILED">AUTH_CLAIM_SYNC_FAILED</option>
          <option value="AUTH_CLAIM_SYNC_RECOVERED">AUTH_CLAIM_SYNC_RECOVERED</option>
        </select>
      </div>

      {error && (
        <p className="records-error" role="alert">
          {error}
        </p>
      )}

      <div className="records-list">
        {loading ? (
          <p className="records-loading">Loading audit logs...</p>
        ) : logs.length === 0 ? (
          <p className="records-empty">No matching audit events found.</p>
        ) : (
          logs.map((entry) => (
            <article className="record-card" key={entry.eventId}>
              <h3>{entry.eventType}</h3>
              <p>Actor: {entry.actorRole} ({entry.actorUid || 'n/a'})</p>
              {entry.targetUid && <p>Target UID: {entry.targetUid}</p>}
              {entry.operation && <p>Operation: {entry.operation}</p>}
              <p>Result: {entry.result}{entry.reasonCode ? ` · ${entry.reasonCode}` : ''}</p>
              {entry.failureStage && <p>Failure Stage: {entry.failureStage}</p>}
              {entry.reconciliationRequired && (
                <p><strong>Reconciliation Required</strong></p>
              )}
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

export default AdminAuditLogsPage;
