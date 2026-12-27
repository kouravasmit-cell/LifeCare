import { useEffect, useRef, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';

import { useAuth } from '../../hooks/useAuth';
import { getAuthorizedPatientRecords } from '../../services/doctorService';

const INITIAL_STATE = {
  scopeKey: '',
  data: null,
  nextCursor: null,
  hasMore: false,
  loadingMore: false,
  error: '',
  status: 'loading',
};

export function DoctorMedicalRecordsPage() {
  const { currentUser } = useAuth();
  const { patientUid } = useParams();
  const [searchParams] = useSearchParams();
  const consentId = searchParams.get('consentId') || '';
  const currentUserUid = currentUser?.uid || '';
  const scopeKey = `${currentUserUid}::${patientUid || ''}::${consentId}`;

  const [recordState, setRecordState] = useState(INITIAL_STATE);
  const requestVersionRef = useRef(0);
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      requestVersionRef.current += 1;
    };
  }, []);

  useEffect(() => {
    let active = true;
    const requestVersion = ++requestVersionRef.current;

    if (!currentUser || !patientUid || !consentId) {
      return () => {
        active = false;
      };
    }

    async function load() {
      setRecordState({
        scopeKey,
        data: null,
        nextCursor: null,
        hasMore: false,
        loadingMore: false,
        error: '',
        status: 'loading',
      });

      try {
        const res = await getAuthorizedPatientRecords(
          currentUser,
          patientUid,
          consentId,
        );
        if (
          active &&
          isMountedRef.current &&
          requestVersionRef.current === requestVersion
        ) {
          setRecordState({
            scopeKey,
            data: res,
            nextCursor: res.nextCursor || null,
            hasMore: Boolean(res.hasMore && res.nextCursor),
            loadingMore: false,
            error: '',
            status: 'loaded',
          });
        }
      } catch (err) {
        if (
          active &&
          isMountedRef.current &&
          requestVersionRef.current === requestVersion
        ) {
          setRecordState({
            scopeKey,
            data: null,
            nextCursor: null,
            hasMore: false,
            loadingMore: false,
            error:
              err?.message ||
              'Unable to load authorized medical records. Please try again.',
            status: 'error',
          });
        }
      }
    }

    load();
    return () => {
      active = false;
    };
  }, [currentUser, patientUid, consentId, scopeKey]);

  async function handleLoadMore() {
    if (
      !currentUser ||
      !patientUid ||
      !consentId ||
      recordState.scopeKey !== scopeKey ||
      !recordState.hasMore ||
      !recordState.nextCursor ||
      recordState.loadingMore
    ) {
      return;
    }
    const requestVersion = ++requestVersionRef.current;
    const targetScopeKey = scopeKey;
    setRecordState((prev) =>
      prev.scopeKey === targetScopeKey ? { ...prev, loadingMore: true, error: '' } : prev,
    );
    try {
      const res = await getAuthorizedPatientRecords(
        currentUser,
        patientUid,
        consentId,
        { cursor: recordState.nextCursor },
      );
      if (isMountedRef.current && requestVersionRef.current === requestVersion) {
        setRecordState((prev) =>
          prev.scopeKey === targetScopeKey
            ? {
                scopeKey: targetScopeKey,
                data: {
                  ...res,
                  records: (() => {
                    const existing = prev.data?.records || [];
                    const seen = new Set(existing.map((item) => item.id));
                    return [
                      ...existing,
                      ...(res.records || []).filter((item) => !seen.has(item.id)),
                    ];
                  })(),
                },
                nextCursor: res.nextCursor || null,
                hasMore: Boolean(res.hasMore && res.nextCursor),
                loadingMore: false,
                error: '',
                status: 'loaded',
              }
            : prev,
        );
      }
    } catch (err) {
      if (isMountedRef.current && requestVersionRef.current === requestVersion) {
        setRecordState((prev) =>
          prev.scopeKey === targetScopeKey
            ? {
                ...prev,
                loadingMore: false,
                error:
                  err?.message ||
                  'Unable to load additional medical records. Please try again.',
              }
            : prev,
        );
      }
    }
  }

  // Render-time scope guard: never display data from a previous patient or consent,
  // even for a single render before effects run or after a new request fails.
  const isCurrentScope =
    Boolean(currentUserUid && patientUid && consentId) &&
    recordState.scopeKey === scopeKey;
  const activeData = isCurrentScope ? recordState.data : null;
  const activeError = !consentId
    ? 'An active patient consent ID is required to view records.'
    : isCurrentScope
      ? recordState.error
      : '';
  const isLoading = Boolean(
    currentUserUid &&
      patientUid &&
      consentId &&
      (!isCurrentScope || recordState.status === 'loading'),
  );
  const canLoadMore = Boolean(
    isCurrentScope && recordState.hasMore && recordState.nextCursor,
  );

  return (
    <section className="content-panel">
      <div className="records-heading">
        <div>
          <p className="section-kicker">READ-ONLY AUTHORIZED ACCESS</p>
          <h2>{activeData?.patient?.patientName || 'Patient Medical Records'}</h2>
          <p>
            Every access request is authorized server-side and logged in the audit trail.
          </p>
        </div>
        <Link className="records-retry-button" to="/doctor/patients">
          Back to Patients
        </Link>
      </div>

      {activeError && (
        <p className="records-error" role="alert">
          {activeError}
        </p>
      )}

      <div className="records-list">
        {isLoading ? (
          <p className="records-loading">Verifying consent and loading records...</p>
        ) : !activeData || activeData.records.length === 0 ? (
          <p className="records-empty">
            No authorized medical records are available under this consent.
          </p>
        ) : (
          activeData.records.map((record) => (
            <article className="record-card" key={record.id}>
              <h3>{record.title || 'Untitled Record'}</h3>
              <p>{record.category || 'Uncategorized'}</p>
              <p>Doctor: {record.doctorName || 'Not provided'}</p>
              <p>Hospital: {record.hospitalName || 'Not provided'}</p>
              <p>Visit date: {record.visitDate || 'Not provided'}</p>
              {record.diagnosis ? <p>{record.diagnosis}</p> : null}
              <span>
                {record.verificationStatus === 'verified'
                  ? 'Verified'
                  : 'Unverified – Patient Submitted'}
              </span>
            </article>
          ))
        )}
      </div>
      {canLoadMore && (
        <div className="profile-actions">
          <button
            className="records-retry-button"
            type="button"
            disabled={recordState.loadingMore}
            onClick={handleLoadMore}
          >
            {recordState.loadingMore ? 'Loading more...' : 'Load More'}
          </button>
        </div>
      )}
    </section>
  );
}

export default DoctorMedicalRecordsPage;
