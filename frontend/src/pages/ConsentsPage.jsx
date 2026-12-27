import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';

import { useAuth } from '../hooks/useAuth';
import { listMyAuditLogs } from '../services/auditService';
import { listPatientConsents, revokeConsent } from '../services/consentService';

function mergeUniqueBy(existing, incoming, keyName) {
  const seen = new Set(existing.map((item) => item[keyName]));
  const merged = [...existing];
  for (const item of incoming) {
    if (!seen.has(item[keyName])) {
      seen.add(item[keyName]);
      merged.push(item);
    }
  }
  return merged;
}

export function ConsentsPage() {
  const { currentUser } = useAuth();
  const [consents, setConsents] = useState([]);
  const [consentsCursor, setConsentsCursor] = useState(null);
  const [consentsHasMore, setConsentsHasMore] = useState(false);
  const [loadingMoreConsents, setLoadingMoreConsents] = useState(false);
  const [auditLogs, setAuditLogs] = useState([]);
  const [auditCursor, setAuditCursor] = useState(null);
  const [auditHasMore, setAuditHasMore] = useState(false);
  const [loadingMoreAudit, setLoadingMoreAudit] = useState(false);
  const [loading, setLoading] = useState(true);
  const [revokingId, setRevokingId] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const loadVersionRef = useRef(0);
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
      loadVersionRef.current += 1;
      actionVersionRef.current += 1;
    };
  }, []);

  const loadAll = useCallback(async () => {
    const version = ++loadVersionRef.current;
    const reqUid = currentUser?.uid || null;
    try {
      setLoading(true);
      setLoadingMoreConsents(false);
      setLoadingMoreAudit(false);
      setError('');
      const [consentRes, auditRes] = await Promise.all([
        listPatientConsents(currentUser),
        listMyAuditLogs(currentUser, 30),
      ]);
      if (
        isMountedRef.current &&
        loadVersionRef.current === version &&
        activeUidRef.current === reqUid
      ) {
        setConsents(consentRes.consents || []);
        setConsentsCursor(consentRes.nextCursor || null);
        setConsentsHasMore(
          Boolean(consentRes.hasMore && consentRes.nextCursor),
        );
        setAuditLogs(auditRes.logs || []);
        setAuditCursor(auditRes.nextCursor || null);
        setAuditHasMore(Boolean(auditRes.hasMore && auditRes.nextCursor));
      }
    } catch (err) {
      if (
        isMountedRef.current &&
        loadVersionRef.current === version &&
        activeUidRef.current === reqUid
      ) {
        setConsents([]);
        setConsentsCursor(null);
        setConsentsHasMore(false);
        setAuditLogs([]);
        setAuditCursor(null);
        setAuditHasMore(false);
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
  }, [currentUser]);

  useEffect(() => {
    let active = true;
    const version = ++loadVersionRef.current;
    const reqUid = currentUser?.uid || null;
    async function fetchInitial() {
      try {
        setLoading(true);
        setError('');
        setNotice('');
        setRevokingId('');
        setConsents([]);
        setConsentsCursor(null);
        setConsentsHasMore(false);
        setAuditLogs([]);
        setAuditCursor(null);
        setAuditHasMore(false);
        setLoadingMoreConsents(false);
        setLoadingMoreAudit(false);
        const [consentRes, auditRes] = await Promise.all([
          listPatientConsents(currentUser),
          listMyAuditLogs(currentUser, 30),
        ]);
        if (
          !active ||
          !isMountedRef.current ||
          loadVersionRef.current !== version ||
          activeUidRef.current !== reqUid
        ) {
          return;
        }
        setConsents(consentRes.consents || []);
        setConsentsCursor(consentRes.nextCursor || null);
        setConsentsHasMore(
          Boolean(consentRes.hasMore && consentRes.nextCursor),
        );
        setAuditLogs(auditRes.logs || []);
        setAuditCursor(auditRes.nextCursor || null);
        setAuditHasMore(Boolean(auditRes.hasMore && auditRes.nextCursor));
      } catch (err) {
        if (
          active &&
          isMountedRef.current &&
          loadVersionRef.current === version &&
          activeUidRef.current === reqUid
        ) {
          setConsents([]);
          setConsentsCursor(null);
          setConsentsHasMore(false);
          setAuditLogs([]);
          setAuditCursor(null);
          setAuditHasMore(false);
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
    fetchInitial();
    return () => {
      active = false;
    };
  }, [currentUser]);

  async function handleLoadMoreConsents() {
    if (!consentsHasMore || !consentsCursor || loadingMoreConsents) return;
    const version = loadVersionRef.current;
    const reqUid = currentUser?.uid || null;
    try {
      setLoadingMoreConsents(true);
      setError('');
      const res = await listPatientConsents(currentUser, {
        cursor: consentsCursor,
      });
      if (
        isMountedRef.current &&
        loadVersionRef.current === version &&
        activeUidRef.current === reqUid
      ) {
        setConsents((prev) =>
          mergeUniqueBy(prev, res.consents || [], 'consentId'),
        );
        setConsentsCursor(res.nextCursor || null);
        setConsentsHasMore(Boolean(res.hasMore && res.nextCursor));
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
        setLoadingMoreConsents(false);
      }
    }
  }

  async function handleLoadMoreAudit() {
    if (!auditHasMore || !auditCursor || loadingMoreAudit) return;
    const version = loadVersionRef.current;
    const reqUid = currentUser?.uid || null;
    try {
      setLoadingMoreAudit(true);
      setError('');
      const res = await listMyAuditLogs(currentUser, 30, auditCursor);
      if (
        isMountedRef.current &&
        loadVersionRef.current === version &&
        activeUidRef.current === reqUid
      ) {
        setAuditLogs((prev) =>
          mergeUniqueBy(prev, res.logs || [], 'eventId'),
        );
        setAuditCursor(res.nextCursor || null);
        setAuditHasMore(Boolean(res.hasMore && res.nextCursor));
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
        setLoadingMoreAudit(false);
      }
    }
  }

  async function handleRevoke(consentId) {
    const actionVersion = ++actionVersionRef.current;
    const reqUid = currentUser?.uid || null;
    setError('');
    setNotice('');
    try {
      setRevokingId(consentId);
      await revokeConsent(currentUser, consentId);
      if (
        !isMountedRef.current ||
        actionVersionRef.current !== actionVersion ||
        activeUidRef.current !== reqUid
      ) {
        return;
      }
      setNotice('Consent revoked. Future doctor access requests using this consent will be denied immediately.');
      await loadAll();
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
        setRevokingId('');
      }
    }
  }

  const activeConsents = consents.filter((c) => c.effectiveStatus === 'active');
  const expiredConsents = consents.filter((c) => c.effectiveStatus === 'expired');
  const revokedConsents = consents.filter((c) => c.effectiveStatus === 'revoked');

  function renderConsentGroup(title, items, allowRevoke) {
    return (
      <div className="records-list">
        <h3>{title}</h3>
        {items.length === 0 ? (
          <p className="records-empty">None</p>
        ) : (
          items.map((consent) => (
            <article className="record-card" key={consent.consentId}>
              <h3>{consent.doctorName || consent.doctorUid}</h3>
              <p>
                {consent.doctorSpecialization}
                {consent.doctorClinic ? ` · ${consent.doctorClinic}` : ''}
              </p>
              <p>
                Scope:{' '}
                {consent.scopeType === 'categories'
                  ? consent.allowedCategories.join(', ')
                  : `${consent.allowedRecordIds.length} specific record(s)`}
              </p>
              <p>
                Expires: {consent.expiresAt ? consent.expiresAt.slice(0, 10) : 'N/A'}
              </p>
              {consent.revokedAt && (
                <p>Revoked: {consent.revokedAt.slice(0, 10)}</p>
              )}
              <span>{consent.effectiveStatus.toUpperCase()}</span>
              {allowRevoke && (
                <button
                  className="profile-cancel-button"
                  type="button"
                  disabled={revokingId === consent.consentId}
                  onClick={() => handleRevoke(consent.consentId)}
                >
                  {revokingId === consent.consentId ? 'Revoking...' : 'Revoke Access'}
                </button>
              )}
            </article>
          ))
        )}
      </div>
    );
  }

  return (
    <section className="content-panel">
      <div className="records-heading">
        <div>
          <p className="section-kicker">PRIVACY CONTROL</p>
          <h2>Manage Doctor Consents</h2>
          <p>Review active, expired, and revoked access grants and revoke anytime.</p>
        </div>
        <Link className="records-retry-button" to="/dashboard/find-doctors">
          Find a Doctor
        </Link>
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

      {loading ? (
        <p className="records-loading">Loading consents...</p>
      ) : (
        <>
          {renderConsentGroup('Active Consents', activeConsents, true)}
          {renderConsentGroup('Expired Consents', expiredConsents, false)}
          {renderConsentGroup('Revoked Consents', revokedConsents, false)}
          {consentsHasMore && consentsCursor && (
            <div className="profile-actions">
              <button
                className="records-retry-button"
                type="button"
                disabled={loadingMoreConsents}
                onClick={handleLoadMoreConsents}
              >
                {loadingMoreConsents ? 'Loading more consents...' : 'Load More Consents'}
              </button>
            </div>
          )}

          <div className="records-list">
            <h3>Access & Consent Audit History</h3>
            {auditLogs.length === 0 ? (
              <p className="records-empty">No audit events recorded yet.</p>
            ) : (
              auditLogs.map((log) => (
                <article className="record-card" key={log.eventId}>
                  <h3>{log.eventType}</h3>
                  <p>Result: {log.result}</p>
                  {log.reasonCode && <p>Detail: {log.reasonCode}</p>}
                  <p>Time: {log.timestamp || 'Pending'}</p>
                </article>
              ))
            )}
          </div>
          {auditHasMore && auditCursor && (
            <div className="profile-actions">
              <button
                className="records-retry-button"
                type="button"
                disabled={loadingMoreAudit}
                onClick={handleLoadMoreAudit}
              >
                {loadingMoreAudit ? 'Loading more history...' : 'Load More Audit History'}
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
}

export default ConsentsPage;
