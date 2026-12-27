import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';

import { useAuth } from '../hooks/useAuth';
import { listMyAuditLogs } from '../services/auditService';
import { listPatientConsents, revokeConsent } from '../services/consentService';

export function ConsentsPage() {
  const { currentUser } = useAuth();
  const [consents, setConsents] = useState([]);
  const [auditLogs, setAuditLogs] = useState([]);
  const [loading, setLoading] = useState(true);
  const [revokingId, setRevokingId] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const loadVersionRef = useRef(0);
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      loadVersionRef.current += 1;
    };
  }, []);

  const loadAll = useCallback(async () => {
    const version = ++loadVersionRef.current;
    try {
      setLoading(true);
      setError('');
      const [consentRes, auditRes] = await Promise.all([
        listPatientConsents(currentUser),
        listMyAuditLogs(currentUser, 30),
      ]);
      if (isMountedRef.current && loadVersionRef.current === version) {
        setConsents(consentRes.consents || []);
        setAuditLogs(auditRes.logs || []);
      }
    } catch (err) {
      if (isMountedRef.current && loadVersionRef.current === version) {
        setError(err.message);
      }
    } finally {
      if (isMountedRef.current && loadVersionRef.current === version) {
        setLoading(false);
      }
    }
  }, [currentUser]);

  useEffect(() => {
    let active = true;
    const version = ++loadVersionRef.current;
    async function fetchInitial() {
      try {
        setError('');
        const [consentRes, auditRes] = await Promise.all([
          listPatientConsents(currentUser),
          listMyAuditLogs(currentUser, 30),
        ]);
        if (
          !active ||
          !isMountedRef.current ||
          loadVersionRef.current !== version
        ) {
          return;
        }
        setConsents(consentRes.consents || []);
        setAuditLogs(auditRes.logs || []);
      } catch (err) {
        if (
          active &&
          isMountedRef.current &&
          loadVersionRef.current === version
        ) {
          setError(err.message);
        }
      } finally {
        if (
          active &&
          isMountedRef.current &&
          loadVersionRef.current === version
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

  async function handleRevoke(consentId) {
    setError('');
    setNotice('');
    try {
      setRevokingId(consentId);
      await revokeConsent(currentUser, consentId);
      setNotice('Consent revoked. Future doctor access requests using this consent will be denied immediately.');
      await loadAll();
    } catch (err) {
      setError(err.message);
    } finally {
      setRevokingId('');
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
        </>
      )}
    </section>
  );
}

export default ConsentsPage;
