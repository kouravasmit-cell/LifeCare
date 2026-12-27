import MedicalRecords from '../components/MedicalRecords';
import { useAuth } from '../hooks/useAuth';
import { useMedicalRecords } from '../hooks/useMedicalRecords';

export function MedicalRecordsPage() {
  const { currentUser, authSessionVersion } = useAuth();
  const {
    records,
    recordsLoading,
    loadingMoreRecords,
    hasMoreRecords,
    recordSaving,
    recordsError,
    saveError,
    refreshNotice,
    refreshRecords,
    loadMoreRecords,
    addRecord,
    clearSaveError,
  } = useMedicalRecords();

  const currentUserUid = currentUser?.uid || null;

  return (
    <MedicalRecords
      key={`${currentUserUid}:${authSessionVersion}`}
      records={records}
      recordsLoading={recordsLoading}
      loadingMoreRecords={loadingMoreRecords}
      hasMoreRecords={hasMoreRecords}
      recordSaving={recordSaving}
      recordsError={recordsError}
      saveError={saveError}
      refreshNotice={refreshNotice}
      onRefresh={refreshRecords}
      onLoadMore={loadMoreRecords}
      onAddRecord={addRecord}
      onClearSaveError={clearSaveError}
    />
  );
}

export default MedicalRecordsPage;
