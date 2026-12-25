import { createContext, useContext } from 'react';

export const MedicalRecordsContext = createContext(null);

export function useMedicalRecords() {
  const context = useContext(MedicalRecordsContext);

  if (!context) {
    throw new Error('useMedicalRecords must be used within App.');
  }

  return context;
}
