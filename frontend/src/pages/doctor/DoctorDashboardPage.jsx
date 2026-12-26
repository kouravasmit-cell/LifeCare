import { Link } from 'react-router-dom';

import { useAuth } from '../../hooks/useAuth';

const STATUS_COPY = {
  pending:
    'Your medical credentials are awaiting administrator review. You cannot view patient records until verified.',
  verified:
    'Your account is verified. You can view records only for patients who have granted active, unexpired consent.',
  rejected:
    'Your verification request was rejected. Review the notes in Verification and resubmit accurate details.',
  suspended:
    'Your doctor account is currently suspended. All patient-record access is disabled.',
};

export function DoctorDashboardPage() {
  const { currentUser, doctorStatus, refreshAuthClaims } = useAuth();
  const status = doctorStatus || 'pending';

  return (
    <>
      <section className="welcome-panel">
        <div className="welcome-copy">
          <p className="welcome-kicker">DOCTOR ACCOUNT STATUS: {status.toUpperCase()}</p>
          <h2>Welcome, {currentUser?.displayName || currentUser?.email || 'Doctor'}</h2>
          <p>{STATUS_COPY[status] || STATUS_COPY.pending}</p>
        </div>
        <div className="welcome-symbol" aria-hidden="true">
          +
        </div>
      </section>

      <div className="section-heading">
        <div>
          <p className="section-kicker">ACTIONS</p>
          <h2>Doctor Workspace</h2>
        </div>
        <button
          className="records-retry-button"
          type="button"
          onClick={() => refreshAuthClaims().catch(() => {})}
        >
          Refresh Status
        </button>
      </div>

      <div className="dashboard-cards">
        <Link className="dashboard-card" to="/doctor/verification">
          <span className="card-icon" aria-hidden="true">✓</span>
          <span className="dashboard-card-title">Verification Status</span>
          <span className="dashboard-card-description">
            Review council registration status and admin review notes.
          </span>
          <span className="card-arrow" aria-hidden="true">→</span>
        </Link>

        <Link className="dashboard-card" to="/doctor/patients">
          <span className="card-icon card-icon-records" aria-hidden="true">▤</span>
          <span className="dashboard-card-title">Consented Patients</span>
          <span className="dashboard-card-description">
            View patients who granted active, revocable consent.
          </span>
          <span className="card-arrow" aria-hidden="true">→</span>
        </Link>

        <Link className="dashboard-card" to="/doctor/profile">
          <span className="card-icon card-icon-uploads" aria-hidden="true">◉</span>
          <span className="dashboard-card-title">My Profile</span>
          <span className="dashboard-card-description">
            View and update your clinic contact details.
          </span>
          <span className="card-arrow" aria-hidden="true">→</span>
        </Link>

        <Link className="dashboard-card" to="/doctor/access-history">
          <span className="card-icon card-icon-doctors" aria-hidden="true">↺</span>
          <span className="dashboard-card-title">Access History</span>
          <span className="dashboard-card-description">
            Inspect your server-recorded audit history.
          </span>
          <span className="card-arrow" aria-hidden="true">→</span>
        </Link>
      </div>
    </>
  );
}

export default DoctorDashboardPage;
