import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { useAuth } from './hooks/useAuth';
import { MedicalRecordsContext } from './hooks/useMedicalRecords';
import { AppRouter } from './routes/AppRouter';
import {
  addMedicalRecord,
  getMedicalRecords,
} from './services/medicalRecordsService';
import './App.css';

function App({ router }) {
  const { currentUser, authSessionVersion, subscribeToAuthSessionChange } =
    useAuth();

  const [medicalRecordsState, setMedicalRecordsState] = useState({
    ownerUid: null,
    sessionVersion: null,
    records: [],
  });
  const [recordsLoading, setRecordsLoading] = useState(false);
  const [recordSaving, setRecordSaving] = useState(false);
  const [recordsError, setRecordsError] = useState('');
  const [dashboardNotice, setDashboardNotice] = useState('');

  const activeRecordsUidRef = useRef(null);
  const activeRecordsSessionVersionRef = useRef(0);
  const recordsRequestVersionRef = useRef(0);
  const recordsAddVersionRef = useRef(0);

  const currentUserUid = currentUser?.uid || null;
  const visibleMedicalRecords = useMemo(
    () =>
      currentUserUid &&
      medicalRecordsState.ownerUid === currentUserUid &&
      medicalRecordsState.sessionVersion === authSessionVersion
        ? medicalRecordsState.records.filter(
            (record) => record?.patientUid === currentUserUid,
          )
        : [],
    [currentUserUid, medicalRecordsState, authSessionVersion],
  );

  const resetRecordsForSession = useCallback(
    (nextUid, nextSessionVersion, nextLoading) => {
      activeRecordsUidRef.current = nextUid;
      activeRecordsSessionVersionRef.current = nextSessionVersion;
      recordsRequestVersionRef.current += 1;
      recordsAddVersionRef.current += 1;
      setMedicalRecordsState({
        ownerUid: null,
        sessionVersion: null,
        records: [],
      });
      setRecordsError('');
      setRecordSaving(false);
      setRecordsLoading(nextLoading);
    },
    [],
  );

  useEffect(() => {
    return subscribeToAuthSessionChange(
      ({ uid, sessionVersion, isAuthenticated }) => {
        resetRecordsForSession(uid, sessionVersion, isAuthenticated);
        setDashboardNotice('');
      },
    );
  }, [subscribeToAuthSessionChange, resetRecordsForSession]);

  useEffect(() => {
    let isActive = true;
    const targetUid = currentUser?.uid || null;
    const targetSessionVersion = authSessionVersion;

    if (targetSessionVersion < activeRecordsSessionVersionRef.current) {
      return () => {
        isActive = false;
      };
    }

    if (targetSessionVersion > activeRecordsSessionVersionRef.current) {
      activeRecordsUidRef.current = targetUid;
      activeRecordsSessionVersionRef.current = targetSessionVersion;
    }

    if (!currentUser || !targetUid) {
      if (
        isActive &&
        activeRecordsUidRef.current === null &&
        activeRecordsSessionVersionRef.current === targetSessionVersion
      ) {
        setMedicalRecordsState({
          ownerUid: null,
          sessionVersion: null,
          records: [],
        });
        setRecordsError('');
        setRecordsLoading(false);
      }
      return () => {
        isActive = false;
      };
    }

    if (
      activeRecordsUidRef.current !== targetUid ||
      activeRecordsSessionVersionRef.current !== targetSessionVersion
    ) {
      return () => {
        isActive = false;
      };
    }

    const requestVersion = ++recordsRequestVersionRef.current;

    async function syncRecords() {
      setMedicalRecordsState((current) =>
        current.ownerUid === targetUid &&
        current.sessionVersion === targetSessionVersion
          ? current
          : { ownerUid: null, sessionVersion: null, records: [] },
      );
      setRecordsLoading(true);
      setRecordsError('');

      try {
        const records = await getMedicalRecords(currentUser);

        if (
          isActive &&
          activeRecordsUidRef.current === targetUid &&
          activeRecordsSessionVersionRef.current === targetSessionVersion &&
          recordsRequestVersionRef.current === requestVersion
        ) {
          setMedicalRecordsState({
            ownerUid: targetUid,
            sessionVersion: targetSessionVersion,
            records,
          });
        }
      } catch (error) {
        console.error('Error loading medical records:', error);

        if (
          isActive &&
          activeRecordsUidRef.current === targetUid &&
          activeRecordsSessionVersionRef.current === targetSessionVersion &&
          recordsRequestVersionRef.current === requestVersion
        ) {
          setMedicalRecordsState({
            ownerUid: null,
            sessionVersion: null,
            records: [],
          });
          setRecordsError('Unable to load medical records. Please try again.');
        }
      } finally {
        if (
          isActive &&
          activeRecordsUidRef.current === targetUid &&
          activeRecordsSessionVersionRef.current === targetSessionVersion
        ) {
          setRecordsLoading(false);
        }
      }
    }

    syncRecords();

    return () => {
      isActive = false;
    };
  }, [currentUser, authSessionVersion]);

  const handleAddMedicalRecord = useCallback(
    async (formData) => {
      const targetUser = currentUser;
      const targetUid = targetUser?.uid || null;
      const targetSessionVersion = authSessionVersion;

      if (
        !targetUser ||
        !targetUid ||
        activeRecordsUidRef.current !== targetUid ||
        activeRecordsSessionVersionRef.current !== targetSessionVersion
      ) {
        if (activeRecordsSessionVersionRef.current === targetSessionVersion) {
          setRecordsError('Unable to save medical record. Please try again.');
        }
        return false;
      }

      const requestVersion = ++recordsRequestVersionRef.current;
      const addRequestVersion = ++recordsAddVersionRef.current;
      setRecordSaving(true);
      setRecordsError('');

      try {
        await addMedicalRecord(targetUser, formData);

        if (
          activeRecordsUidRef.current !== targetUid ||
          activeRecordsSessionVersionRef.current !== targetSessionVersion ||
          recordsRequestVersionRef.current !== requestVersion
        ) {
          return false;
        }

        const updatedRecords = await getMedicalRecords(targetUser);

        if (
          activeRecordsUidRef.current !== targetUid ||
          activeRecordsSessionVersionRef.current !== targetSessionVersion ||
          recordsRequestVersionRef.current !== requestVersion
        ) {
          return false;
        }

        setMedicalRecordsState({
          ownerUid: targetUid,
          sessionVersion: targetSessionVersion,
          records: updatedRecords,
        });
        return true;
      } catch (error) {
        console.error('Error adding medical record:', error);

        if (
          activeRecordsUidRef.current === targetUid &&
          activeRecordsSessionVersionRef.current === targetSessionVersion &&
          recordsRequestVersionRef.current === requestVersion
        ) {
          setRecordsError('Unable to save medical record. Please try again.');
        }
        return false;
      } finally {
        if (
          activeRecordsUidRef.current === targetUid &&
          activeRecordsSessionVersionRef.current === targetSessionVersion &&
          recordsAddVersionRef.current === addRequestVersion
        ) {
          setRecordSaving(false);
        }
      }
    },
    [currentUser, authSessionVersion],
  );

  const recordsContextValue = useMemo(
    () => ({
      records: visibleMedicalRecords,
      recordsLoading,
      recordSaving,
      recordsError,
      dashboardNotice,
      setDashboardNotice,
      onAddRecord: handleAddMedicalRecord,
    }),
    [
      visibleMedicalRecords,
      recordsLoading,
      recordSaving,
      recordsError,
      dashboardNotice,
      handleAddMedicalRecord,
    ],
  );

  return (
    <MedicalRecordsContext value={recordsContextValue}>
      <AppRouter router={router} />
    </MedicalRecordsContext>
  );
}

export default App;
