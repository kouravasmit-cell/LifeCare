import { Link } from 'react-router-dom';

export function AdminDashboardPage() {
  return (
    <>
      <section className="welcome-panel">
        <div className="welcome-copy">
          <p className="welcome-kicker">ADMINISTRATOR CONSOLE</p>
          <h2>Doctor Verification & Audit</h2>
          <p>
            Review pending medical registrations, manage doctor account status, and inspect server-generated audit logs. Self-approval is prohibited by the backend.
          </p>
        </div>
        <div className="welcome-symbol" aria-hidden="true">
          +
        </div>
      </section>

      <div className="dashboard-cards">
        <Link className="dashboard-card" to="/admin/verifications">
          <span className="card-icon" aria-hidden="true">✓</span>
          <span className="dashboard-card-title">Doctor Verifications</span>
          <span className="dashboard-card-description">
            Approve, reject, or suspend doctor accounts.
          </span>
          <span className="card-arrow" aria-hidden="true">→</span>
        </Link>

        <Link className="dashboard-card" to="/admin/audit-logs">
          <span className="card-icon card-icon-records" aria-hidden="true">▤</span>
          <span className="dashboard-card-title">Audit Logs</span>
          <span className="dashboard-card-description">
            Inspect tamper-resistant server audit events.
          </span>
          <span className="card-arrow" aria-hidden="true">→</span>
        </Link>
      </div>
    </>
  );
}

export default AdminDashboardPage;
