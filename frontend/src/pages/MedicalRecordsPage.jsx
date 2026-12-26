import MedicalRecords from '../components/MedicalRecords';
import { useAuth } from '../hooks/useAuth';
import { useMedicalRecords } from '../hooks/useMedicalRecords';

export function MedicalRecordsPage() {
  const { currentUser, authSessionVersion } = useAuth();
  const {
    records,
    recordsLoading,
    recordSaving,
    recordsError,
    saveError,
    refreshNotice,
    refreshRecords,
    addRecord,
    clearSaveError,
  } = useMedicalRecords();

  const currentUserUid = currentUser?.uid || null;

  return (
    <MedicalRecords
      key={`${currentUserUid}:${authSessionVersion}`}
      records={records}
      recordsLoading={recordsLoading}
      recordSaving={recordSaving}
      recordsError={recordsError}
      saveError={saveError}
      refreshNotice={refreshNotice}
      onRefresh={refreshRecords}
      onAddRecord={addRecord}
      onClearSaveError={clearSaveError}
    />
  );
}

export default MedicalRecordsPage;
