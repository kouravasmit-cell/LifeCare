import { useEffect, useState } from 'react';

import { useAuth } from '../../hooks/useAuth';
import { listAdminAuditLogs } from '../../services/adminService';

export function AdminAuditLogsPage() {
  const { currentUser } = useAuth();
  const [logs, setLogs] = useState([]);
  const [eventType, setEventType] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    async function load() {
      try {
        setLoading(true);
        setError('');
        const res = await listAdminAuditLogs(currentUser, eventType);
        if (active) setLogs(res.logs || []);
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
  }, [currentUser, eventType]);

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
              <p>Result: {entry.result}{entry.reasonCode ? ` · ${entry.reasonCode}` : ''}</p>
              <p>Time: {entry.timestamp || 'Pending'}</p>
              {entry.correlationId && <span>Ref: {entry.correlationId}</span>}
            </article>
          ))
        )}
      </div>
    </section>
  );
}

export default AdminAuditLogsPage;
