import { createContext, useContext } from 'react';

export const SAVE_RECORD_STATUS = Object.freeze({
  SAVED: 'saved',
  SAVED_REFRESH_FAILED: 'saved_refresh_failed',
  SAVE_FAILED: 'save_failed',
  STALE: 'stale',
});

export const MedicalRecordsContext = createContext(null);

export function useMedicalRecords() {
  const context = useContext(MedicalRecordsContext);

  if (!context) {
    throw new Error(
      'useMedicalRecords must be used within a MedicalRecordsProvider.',
    );
  }

  return context;
}
