import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';

import { useAuth } from '../hooks/useAuth';
import { useMedicalRecords } from '../hooks/useMedicalRecords';
import { grantConsent } from '../services/consentService';
import { listVerifiedDoctors } from '../services/doctorService';
import { MEDICAL_RECORD_CATEGORIES } from '../services/medicalRecordsService';

function getDefaultExpiryDate() {
  const date = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
  return date.toISOString().slice(0, 10);
}

function getMaxExpiryDate() {
  // Use 364 days so appending T23:59:59.999Z stays strictly within the 365-day
  // server-side limit regardless of the current UTC time of day.
  const date = new Date(Date.now() + 364 * 24 * 60 * 60 * 1000);
  return date.toISOString().slice(0, 10);
}

function mergeUniqueDoctors(existing, incoming) {
  const seen = new Set(existing.map((doc) => doc.doctorUid));
  const merged = [...existing];
  for (const doc of incoming) {
    if (!seen.has(doc.doctorUid)) {
      seen.add(doc.doctorUid);
      merged.push(doc);
    }
  }
  return merged;
}

export function FindDoctorsPage() {
  const { currentUser } = useAuth();
  const { records } = useMedicalRecords();

  const [search, setSearch] = useState('');
  const [activeSearch, setActiveSearch] = useState('');
  const [doctors, setDoctors] = useState([]);
  const [nextCursor, setNextCursor] = useState(null);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [selectedDoctor, setSelectedDoctor] = useState(null);
  const [scopeType, setScopeType] = useState('categories');
  const [selectedCategories, setSelectedCategories] = useState([
    MEDICAL_RECORD_CATEGORIES[0],
  ]);
  const [selectedRecordIds, setSelectedRecordIds] = useState([]);
  const [expiryDate, setExpiryDate] = useState(getDefaultExpiryDate);
  const [loading, setLoading] = useState(true);
  const [granting, setGranting] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const searchVersionRef = useRef(0);
  const grantVersionRef = useRef(0);
  const activeUidRef = useRef(currentUser?.uid || null);
  const isMountedRef = useRef(true);

  useEffect(() => {
    activeUidRef.current = currentUser?.uid || null;
  }, [currentUser]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      searchVersionRef.current += 1;
      grantVersionRef.current += 1;
    };
  }, []);

  useEffect(() => {
    let active = true;
    const requestVersion = ++searchVersionRef.current;
    const reqUid = currentUser?.uid || null;
    async function load() {
      try {
        setError('');
        setLoadingMore(false);
        const res = await listVerifiedDoctors(currentUser, '');
        if (
          active &&
          isMountedRef.current &&
          searchVersionRef.current === requestVersion &&
          activeUidRef.current === reqUid
        ) {
          setDoctors(res.doctors || []);
          setActiveSearch('');
          setNextCursor(res.nextCursor || null);
          setHasMore(Boolean(res.hasMore && res.nextCursor));
        }
      } catch (err) {
        if (
          active &&
          isMountedRef.current &&
          searchVersionRef.current === requestVersion &&
          activeUidRef.current === reqUid
        ) {
          setDoctors([]);
          setNextCursor(null);
          setHasMore(false);
          setError(err.message);
        }
      } finally {
        if (
          active &&
          isMountedRef.current &&
          searchVersionRef.current === requestVersion &&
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

  async function handleSearch(event) {
    event.preventDefault();
    const requestVersion = ++searchVersionRef.current;
    const reqUid = currentUser?.uid || null;
    const queryTerm = search;
    setError('');
    try {
      setLoading(true);
      setLoadingMore(false);
      setNextCursor(null);
      setHasMore(false);
      const res = await listVerifiedDoctors(currentUser, queryTerm);
      if (
        isMountedRef.current &&
        searchVersionRef.current === requestVersion &&
        activeUidRef.current === reqUid
      ) {
        setDoctors(res.doctors || []);
        setActiveSearch(queryTerm);
        setNextCursor(res.nextCursor || null);
        setHasMore(Boolean(res.hasMore && res.nextCursor));
      }
    } catch (err) {
      if (
        isMountedRef.current &&
        searchVersionRef.current === requestVersion &&
        activeUidRef.current === reqUid
      ) {
        setDoctors([]);
        setNextCursor(null);
        setHasMore(false);
        setError(err.message);
      }
    } finally {
      if (
        isMountedRef.current &&
        searchVersionRef.current === requestVersion &&
        activeUidRef.current === reqUid
      ) {
        setLoading(false);
      }
    }
  }

  async function handleLoadMore() {
    if (!hasMore || !nextCursor || loadingMore) return;
    const requestVersion = searchVersionRef.current;
    const reqUid = currentUser?.uid || null;
    try {
      setLoadingMore(true);
      setError('');
      const res = await listVerifiedDoctors(currentUser, activeSearch, {
        cursor: nextCursor,
      });
      if (
        isMountedRef.current &&
        searchVersionRef.current === requestVersion &&
        activeUidRef.current === reqUid
      ) {
        setDoctors((prev) => mergeUniqueDoctors(prev, res.doctors || []));
        setNextCursor(res.nextCursor || null);
        setHasMore(Boolean(res.hasMore && res.nextCursor));
      }
    } catch (err) {
      if (
        isMountedRef.current &&
        searchVersionRef.current === requestVersion &&
        activeUidRef.current === reqUid
      ) {
        setError(err.message);
      }
    } finally {
      if (
        isMountedRef.current &&
        searchVersionRef.current === requestVersion &&
        activeUidRef.current === reqUid
      ) {
        setLoadingMore(false);
      }
    }
  }

  function toggleCategory(category) {
    setSelectedCategories((current) =>
      current.includes(category)
        ? current.filter((c) => c !== category)
        : [...current, category],
    );
  }

  function toggleRecordId(id) {
    setSelectedRecordIds((current) =>
      current.includes(id)
        ? current.filter((item) => item !== id)
        : [...current, id],
    );
  }

  async function handleGrantSubmit(event) {
    event.preventDefault();
    if (!selectedDoctor) return;
    setError('');
    setNotice('');

    if (scopeType === 'categories' && selectedCategories.length === 0) {
      setError('Select at least one record category to share.');
      return;
    }
    if (scopeType === 'records' && selectedRecordIds.length === 0) {
      setError('Select at least one medical record to share.');
      return;
    }
    if (!expiryDate) {
      setError('Please select a consent expiry date.');
      return;
    }

    const expiresAt = new Date(`${expiryDate}T23:59:59.999Z`).toISOString();
    const grantVersion = ++grantVersionRef.current;
    const reqUid = currentUser?.uid || null;
    const targetDoctor = selectedDoctor;

    try {
      setGranting(true);
      await grantConsent(currentUser, {
        doctorUid: targetDoctor.doctorUid,
        scopeType,
        allowedCategories:
          scopeType === 'categories' ? selectedCategories : [],
        allowedRecordIds: scopeType === 'records' ? selectedRecordIds : [],
        expiresAt,
      });
      if (
        !isMountedRef.current ||
        grantVersionRef.current !== grantVersion ||
        activeUidRef.current !== reqUid
      ) {
        return;
      }
      setNotice(
        `Consent granted to ${targetDoctor.fullName} until ${expiryDate}. You can revoke it anytime under My Consents.`,
      );
      setSelectedDoctor(null);
      setSelectedRecordIds([]);
    } catch (err) {
      if (
        isMountedRef.current &&
        grantVersionRef.current === grantVersion &&
        activeUidRef.current === reqUid
      ) {
        setError(err.message);
      }
    } finally {
      if (
        isMountedRef.current &&
        grantVersionRef.current === grantVersion &&
        activeUidRef.current === reqUid
      ) {
        setGranting(false);
      }
    }
  }

  return (
    <section className="content-panel">
      <div className="records-heading">
        <div>
          <p className="section-kicker">VERIFIED DOCTORS</p>
          <h2>Find a Verified Doctor</h2>
          <p>
            Only administrator-verified doctors appear here. Grant scoped, time-limited consent (maximum 1 year).
          </p>
        </div>
        <Link className="records-retry-button" to="/dashboard/consents">
          Manage Consents
        </Link>
      </div>

      <form className="record-form" onSubmit={handleSearch}>
        <label>
          Search by name, specialization, or clinic
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Example: Cardiology"
          />
        </label>
        <button type="submit" disabled={loading}>
          {loading ? 'Searching...' : 'Search Doctors'}
        </button>
      </form>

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

      <div className="records-list">
        {loading ? (
          <p className="records-loading">Loading verified doctors...</p>
        ) : doctors.length === 0 ? (
          <p className="records-empty">
            {hasMore && nextCursor
              ? 'No matching verified doctors found in this batch. Click Load More Doctors to continue searching.'
              : 'No verified doctors match your search yet.'}
          </p>
        ) : (
          doctors.map((doctor) => (
            <article className="record-card" key={doctor.doctorUid}>
              <h3>{doctor.fullName}</h3>
              <p>{doctor.specialization}</p>
              <p>Clinic: {doctor.clinicName}</p>
              <p>Council: {doctor.issuingCouncil}</p>
              <span>Verified</span>
              <button
                className="profile-save-button"
                type="button"
                onClick={() => {
                  setSelectedDoctor(doctor);
                  setError('');
                  setNotice('');
                }}
              >
                Grant Consent
              </button>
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
            {loadingMore ? 'Loading more...' : 'Load More Doctors'}
          </button>
        </div>
      )}

      {selectedDoctor && (
        <form className="record-form" onSubmit={handleGrantSubmit}>
          <div>
            <p className="section-kicker">GRANT CONSENT</p>
            <h3>Authorize {selectedDoctor.fullName}</h3>
            <p>{selectedDoctor.specialization} · {selectedDoctor.clinicName}</p>
          </div>

          <label>
            Sharing Scope
            <select
              value={scopeType}
              onChange={(e) => setScopeType(e.target.value)}
            >
              <option value="categories">Selected Categories Only</option>
              <option value="records">Selected Specific Records Only</option>
            </select>
          </label>

          <label>
            Expiry Date (maximum 1 year)
            <input
              type="date"
              value={expiryDate}
              max={getMaxExpiryDate()}
              onChange={(e) => setExpiryDate(e.target.value)}
              required
            />
          </label>

          {scopeType === 'categories' ? (
            <fieldset className="consent-fieldset">
              <legend>Select Categories to Share</legend>
              {MEDICAL_RECORD_CATEGORIES.map((category) => (
                <label className="consent-checkbox" key={category}>
                  <input
                    type="checkbox"
                    checked={selectedCategories.includes(category)}
                    onChange={() => toggleCategory(category)}
                  />
                  {category}
                </label>
              ))}
            </fieldset>
          ) : (
            <fieldset className="consent-fieldset">
              <legend>Select Your Records to Share</legend>
              {records.length === 0 ? (
                <p>No medical records available to select yet.</p>
              ) : (
                records.map((rec) => (
                  <label className="consent-checkbox" key={rec.id}>
                    <input
                      type="checkbox"
                      checked={selectedRecordIds.includes(rec.id)}
                      onChange={() => toggleRecordId(rec.id)}
                    />
                    {rec.title} ({rec.category})
                  </label>
                ))
              )}
            </fieldset>
          )}

          <div className="profile-actions">
            <button type="submit" disabled={granting}>
              {granting ? 'Granting...' : 'Confirm & Grant Consent'}
            </button>
            <button
              className="profile-cancel-button"
              type="button"
              onClick={() => setSelectedDoctor(null)}
              disabled={granting}
            >
              Cancel
            </button>
          </div>
        </form>
      )}
    </section>
  );
}

export default FindDoctorsPage;
