import { useEffect, useState } from 'react';

import { useAuth } from '../../hooks/useAuth';
import { listMyAuditLogs } from '../../services/auditService';

export function DoctorAccessHistoryPage() {
  const { currentUser } = useAuth();
  const [logs, setLogs] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const res = await listMyAuditLogs(currentUser, 50);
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
  }, [currentUser]);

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
    </section>
  );
}

export default DoctorAccessHistoryPage;
