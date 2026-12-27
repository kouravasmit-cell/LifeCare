import { useRef, useState } from 'react';

import { SAVE_RECORD_STATUS } from '../hooks/useMedicalRecords';
import {
  MEDICAL_RECORD_CATEGORIES,
  validateMedicalRecordInput,
} from '../services/medicalRecordsService';

const EMPTY_FORM = {
  title: '',
  category: MEDICAL_RECORD_CATEGORIES[0],
  doctorName: '',
  hospitalName: '',
  visitDate: '',
  diagnosis: '',
};

function getVerificationLabel(verificationStatus) {
  if (verificationStatus === 'verified') {
    return 'Verified';
  }
  return 'Unverified – Patient Submitted';
}

function MedicalRecords({
  records,
  onAddRecord,
  onRefresh,
  onLoadMore,
  onClearSaveError,
  recordsLoading = false,
  loadingMoreRecords = false,
  hasMoreRecords = false,
  recordSaving = false,
  recordsError = '',
  saveError = '',
  refreshNotice = '',
}) {
  const [showForm, setShowForm] = useState(false);
  const [formData, setFormData] = useState(EMPTY_FORM);
  const [validationErrors, setValidationErrors] = useState({});
  const isSubmittingRef = useRef(false);

  function handleChange(event) {
    const { name, value } = event.target;

    setFormData((current) => ({
      ...current,
      [name]: value,
    }));

    setValidationErrors((current) => {
      if (!current[name] && !current.form) {
        return current;
      }
      const next = { ...current };
      delete next[name];
      delete next.form;
      return next;
    });

    if (saveError && typeof onClearSaveError === 'function') {
      onClearSaveError();
    }
  }

  function handleToggleForm() {
    if (recordSaving || isSubmittingRef.current) {
      return;
    }

    setValidationErrors({});
    if (saveError && typeof onClearSaveError === 'function') {
      onClearSaveError();
    }
    setShowForm((current) => !current);
  }

  async function handleSubmit(event) {
    event.preventDefault();

    if (recordSaving || isSubmittingRef.current) {
      return;
    }

    const validation = validateMedicalRecordInput(formData);
    if (!validation.valid) {
      setValidationErrors(validation.errors);
      return;
    }

    setValidationErrors({});
    isSubmittingRef.current = true;

    try {
      const result = await onAddRecord(validation.data);

      if (
        result?.status === SAVE_RECORD_STATUS.SAVED ||
        result?.status === SAVE_RECORD_STATUS.SAVED_REFRESH_FAILED
      ) {
        setFormData(EMPTY_FORM);
        setValidationErrors({});
        setShowForm(false);
      }
    } finally {
      isSubmittingRef.current = false;
    }
  }

  function handleRetry() {
    if (
      recordsLoading ||
      recordSaving ||
      isSubmittingRef.current ||
      typeof onRefresh !== 'function'
    ) {
      return;
    }
    onRefresh();
  }

  return (
    <section className="content-panel">
      <div className="records-heading">
        <div>
          <p className="section-kicker">MEDICAL RECORDS</p>
          <h2>Your Medical History</h2>
          <p>View and manage your submitted medical records.</p>
        </div>

        <button
          type="button"
          onClick={handleToggleForm}
          disabled={recordSaving}
        >
          {showForm ? 'Cancel' : '+ Add Record'}
        </button>
      </div>

      {refreshNotice && (
        <div className="records-notice" role="status">
          <p>{refreshNotice}</p>
          {typeof onRefresh === 'function' && (
            <button
              className="records-retry-button"
              type="button"
              onClick={handleRetry}
              disabled={recordsLoading || recordSaving}
            >
              {recordsLoading ? 'Retrying...' : 'Retry'}
            </button>
          )}
        </div>
      )}

      {recordsError && (
        <div className="records-error" role="alert">
          <p>{recordsError}</p>
          {typeof onRefresh === 'function' && (
            <button
              className="records-retry-button"
              type="button"
              onClick={handleRetry}
              disabled={recordsLoading || recordSaving}
            >
              {recordsLoading ? 'Retrying...' : 'Retry'}
            </button>
          )}
        </div>
      )}

      {showForm && (
        <form onSubmit={handleSubmit} className="record-form" noValidate>
          <label>
            Record Title
            <input
              name="title"
              value={formData.title}
              onChange={handleChange}
              maxLength={100}
              placeholder="Example: Blood Test"
              disabled={recordSaving}
              aria-invalid={Boolean(validationErrors.title)}
            />
            {validationErrors.title && (
              <span className="record-field-error" role="alert">
                {validationErrors.title}
              </span>
            )}
          </label>

          <label>
            Category
            <select
              name="category"
              value={formData.category}
              onChange={handleChange}
              disabled={recordSaving}
              aria-invalid={Boolean(validationErrors.category)}
            >
              {MEDICAL_RECORD_CATEGORIES.map((category) => (
                <option key={category} value={category}>
                  {category}
                </option>
              ))}
            </select>
            {validationErrors.category && (
              <span className="record-field-error" role="alert">
                {validationErrors.category}
              </span>
            )}
          </label>

          <label>
            Doctor Name
            <input
              name="doctorName"
              value={formData.doctorName}
              onChange={handleChange}
              maxLength={100}
              placeholder="Doctor's name"
              disabled={recordSaving}
              aria-invalid={Boolean(validationErrors.doctorName)}
            />
            {validationErrors.doctorName && (
              <span className="record-field-error" role="alert">
                {validationErrors.doctorName}
              </span>
            )}
          </label>

          <label>
            Hospital Name
            <input
              name="hospitalName"
              value={formData.hospitalName}
              onChange={handleChange}
              maxLength={150}
              placeholder="Hospital or clinic"
              disabled={recordSaving}
              aria-invalid={Boolean(validationErrors.hospitalName)}
            />
            {validationErrors.hospitalName && (
              <span className="record-field-error" role="alert">
                {validationErrors.hospitalName}
              </span>
            )}
          </label>

          <label>
            Visit Date
            <input
              type="date"
              name="visitDate"
              value={formData.visitDate}
              onChange={handleChange}
              disabled={recordSaving}
              aria-invalid={Boolean(validationErrors.visitDate)}
            />
            {validationErrors.visitDate && (
              <span className="record-field-error" role="alert">
                {validationErrors.visitDate}
              </span>
            )}
          </label>

          <label>
            Diagnosis or Notes
            <textarea
              name="diagnosis"
              value={formData.diagnosis}
              onChange={handleChange}
              maxLength={2000}
              placeholder="Enter relevant details"
              disabled={recordSaving}
              aria-invalid={Boolean(validationErrors.diagnosis)}
            />
            {validationErrors.diagnosis && (
              <span className="record-field-error" role="alert">
                {validationErrors.diagnosis}
              </span>
            )}
          </label>

          {validationErrors.form && (
            <p className="record-field-error record-form-error" role="alert">
              {validationErrors.form}
            </p>
          )}

          {saveError && (
            <p className="record-field-error record-form-error" role="alert">
              {saveError}
            </p>
          )}

          <button type="submit" disabled={recordSaving}>
            {recordSaving ? 'Saving...' : 'Save Record'}
          </button>
        </form>
      )}

      {!showForm && saveError && (
        <p className="records-error" role="alert">
          {saveError}
        </p>
      )}

      <div className="records-list">
        {recordsLoading && records.length > 0 && (
          <p className="records-refreshing" aria-live="polite">
            Refreshing medical records...
          </p>
        )}

        {recordsLoading && !showForm && records.length === 0 ? (
          <p className="records-loading" aria-live="polite">
            Loading medical records...
          </p>
        ) : records.length === 0 ? (
          <p className="records-empty">No medical records have been added yet.</p>
        ) : (
          records.map((record) => (
            <article className="record-card" key={record.id}>
              <h3>{record.title || 'Untitled Record'}</h3>
              <p>{record.category || 'Uncategorized'}</p>
              <p>Doctor: {record.doctorName || 'Not provided'}</p>
              <p>Hospital: {record.hospitalName || 'Not provided'}</p>
              <p>Visit date: {record.visitDate || 'Not provided'}</p>
              {record.diagnosis ? <p>{record.diagnosis}</p> : null}
              <span>{getVerificationLabel(record.verificationStatus)}</span>
            </article>
          ))
        )}
      </div>
      {hasMoreRecords && typeof onLoadMore === 'function' && (
        <div className="profile-actions">
          <button
            className="records-retry-button"
            type="button"
            disabled={loadingMoreRecords || recordsLoading || recordSaving}
            onClick={onLoadMore}
          >
            {loadingMoreRecords ? 'Loading more...' : 'Load More Records'}
          </button>
        </div>
      )}
    </section>
  );
}

export default MedicalRecords;
