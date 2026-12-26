import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';

import { useAuth } from '../../hooks/useAuth';
import { listAuthorizedPatients } from '../../services/doctorService';

export function DoctorPatientsPage() {
  const { currentUser, doctorStatus } = useAuth();
  const [patients, setPatients] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    async function load() {
      if (doctorStatus !== 'verified') {
        setLoading(false);
        return;
      }
      try {
        const res = await listAuthorizedPatients(currentUser);
        if (active) setPatients(res.patients || []);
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
  }, [currentUser, doctorStatus]);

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
            No patients have granted you active consent yet.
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
    </section>
  );
}

export default DoctorPatientsPage;
