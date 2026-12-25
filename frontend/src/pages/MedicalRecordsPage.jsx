import MedicalRecords from '../components/MedicalRecords';
import { useAuth } from '../hooks/useAuth';
import { useMedicalRecords } from '../hooks/useMedicalRecords';

export function MedicalRecordsPage() {
  const { currentUser, authSessionVersion } = useAuth();
  const { records, recordsLoading, recordSaving, recordsError, onAddRecord } =
    useMedicalRecords();

  const currentUserUid = currentUser?.uid || null;

  return (
    <>
      {recordsError && (
        <p className="records-error" role="alert">
          {recordsError}
        </p>
      )}
      <MedicalRecords
        key={`${currentUserUid}:${authSessionVersion}`}
        records={records}
        onAddRecord={onAddRecord}
        loading={recordSaving || recordsLoading}
      />
    </>
  );
}

export default MedicalRecordsPage;
