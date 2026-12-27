import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { useAuth } from '../hooks/useAuth';
import {
  MedicalRecordsContext,
  SAVE_RECORD_STATUS,
} from '../hooks/useMedicalRecords';
import {
  addMedicalRecord,
  getMedicalRecordErrorMessage,
  getMedicalRecordsPage,
} from '../services/medicalRecordsService';

function mergeUniqueRecords(existing, incoming) {
  const seen = new Set(existing.map((r) => r.id));
  const merged = [...existing];
  for (const item of incoming) {
    if (!seen.has(item.id)) {
      seen.add(item.id);
      merged.push(item);
    }
  }
  return merged;
}

const DEFAULT_LOAD_ERROR = 'Unable to load medical records. Please try again.';
const DEFAULT_SAVE_ERROR = 'Unable to save medical record. Please try again.';
const SAVED_REFRESH_FAILED_MESSAGE =
  'Your record was saved, but we could not refresh the list right now. Click Retry to reload your records without submitting it again.';

export function MedicalRecordsProvider({ children }) {
  const {
    currentUser,
    authSessionVersion,
    userRole,
    subscribeToAuthSessionChange,
  } = useAuth();

  const [medicalRecordsState, setMedicalRecordsState] = useState({
    ownerUid: null,
    sessionVersion: null,
    records: [],
    lastDoc: null,
    hasMore: false,
  });
  const [recordsLoading, setRecordsLoading] = useState(false);
  const [loadingMoreRecords, setLoadingMoreRecords] = useState(false);
  const [recordSaving, setRecordSaving] = useState(false);
  const [recordsError, setRecordsError] = useState('');
  const [saveError, setSaveError] = useState('');
  const [refreshNotice, setRefreshNotice] = useState('');

  const isMountedRef = useRef(true);
  const mountGenerationRef = useRef(0);
  const activeRecordsUidRef = useRef(null);
  const activeRecordsSessionVersionRef = useRef(0);
  const recordsRequestVersionRef = useRef(0);
  const recordsAddVersionRef = useRef(0);
  const savedWriteVersionRef = useRef(0);
  const inFlightAddRef = useRef(null);

  const isOperationActive = useCallback(
    (mountGeneration) =>
      isMountedRef.current && mountGenerationRef.current === mountGeneration,
    [],
  );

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

  const hasMoreRecords = Boolean(
    currentUserUid &&
      medicalRecordsState.ownerUid === currentUserUid &&
      medicalRecordsState.sessionVersion === authSessionVersion &&
      medicalRecordsState.hasMore &&
      medicalRecordsState.lastDoc,
  );

  const resetRecordsForSession = useCallback(
    (nextUid, nextSessionVersion, nextLoading) => {
      if (!isMountedRef.current) {
        return;
      }

      activeRecordsUidRef.current = nextUid;
      activeRecordsSessionVersionRef.current = nextSessionVersion;
      recordsRequestVersionRef.current += 1;
      recordsAddVersionRef.current += 1;
      savedWriteVersionRef.current += 1;
      inFlightAddRef.current = null;
      setMedicalRecordsState({
        ownerUid: null,
        sessionVersion: null,
        records: [],
        lastDoc: null,
        hasMore: false,
      });
      setRecordsError('');
      setSaveError('');
      setRefreshNotice('');
      setRecordSaving(false);
      setLoadingMoreRecords(false);
      setRecordsLoading(nextLoading);
    },
    [],
  );

  // Track provider mount lifetime so pending reads/writes never touch unmounted state.
  useEffect(() => {
    isMountedRef.current = true;
    mountGenerationRef.current += 1;

    return () => {
      isMountedRef.current = false;
      mountGenerationRef.current += 1;
      recordsRequestVersionRef.current += 1;
      recordsAddVersionRef.current += 1;
      savedWriteVersionRef.current += 1;
      inFlightAddRef.current = null;
    };
  }, []);

  useEffect(() => {
    return subscribeToAuthSessionChange(
      ({ uid, sessionVersion, isAuthenticated }) => {
        resetRecordsForSession(uid, sessionVersion, isAuthenticated);
      },
    );
  }, [subscribeToAuthSessionChange, resetRecordsForSession]);

  useEffect(() => {
    let isActive = true;
    const effectMountGeneration = mountGenerationRef.current;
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

    if (!currentUser || !targetUid || userRole !== 'patient') {
      if (
        isActive &&
        isOperationActive(effectMountGeneration) &&
        activeRecordsSessionVersionRef.current === targetSessionVersion &&
        (activeRecordsUidRef.current === null || userRole !== 'patient')
      ) {
        setMedicalRecordsState({
          ownerUid: null,
          sessionVersion: null,
          records: [],
          lastDoc: null,
          hasMore: false,
        });
        setRecordsError('');
        setSaveError('');
        setRefreshNotice('');
        setLoadingMoreRecords(false);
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
    const startSavedWriteVersion = savedWriteVersionRef.current;

    async function syncRecords() {
      setMedicalRecordsState((current) =>
        current.ownerUid === targetUid &&
        current.sessionVersion === targetSessionVersion
          ? current
          : {
              ownerUid: null,
              sessionVersion: null,
              records: [],
              lastDoc: null,
              hasMore: false,
            },
      );
      setRecordsLoading(true);
      setLoadingMoreRecords(false);
      setRecordsError('');

      try {
        const page = await getMedicalRecordsPage(currentUser);

        if (
          isActive &&
          isOperationActive(effectMountGeneration) &&
          activeRecordsUidRef.current === targetUid &&
          activeRecordsSessionVersionRef.current === targetSessionVersion &&
          recordsRequestVersionRef.current === requestVersion &&
          savedWriteVersionRef.current === startSavedWriteVersion
        ) {
          setMedicalRecordsState({
            ownerUid: targetUid,
            sessionVersion: targetSessionVersion,
            records: page.records,
            lastDoc: page.lastDoc,
            hasMore: Boolean(page.hasMore && page.lastDoc),
          });
          setRefreshNotice('');
        }
      } catch (error) {
        console.error('Error loading medical records:', error);

        if (
          isActive &&
          isOperationActive(effectMountGeneration) &&
          activeRecordsUidRef.current === targetUid &&
          activeRecordsSessionVersionRef.current === targetSessionVersion &&
          recordsRequestVersionRef.current === requestVersion
        ) {
          setMedicalRecordsState({
            ownerUid: null,
            sessionVersion: null,
            records: [],
            lastDoc: null,
            hasMore: false,
          });
          setRecordsError(
            getMedicalRecordErrorMessage(error, DEFAULT_LOAD_ERROR),
          );
        }
      } finally {
        if (
          isActive &&
          isOperationActive(effectMountGeneration) &&
          activeRecordsUidRef.current === targetUid &&
          activeRecordsSessionVersionRef.current === targetSessionVersion &&
          recordsRequestVersionRef.current === requestVersion
        ) {
          setRecordsLoading(false);
        }
      }
    }

    syncRecords();

    return () => {
      isActive = false;
    };
  }, [currentUser, authSessionVersion, userRole, isOperationActive]);

  const refreshRecords = useCallback(async () => {
    const targetUser = currentUser;
    const targetUid = targetUser?.uid || null;
    const targetSessionVersion = authSessionVersion;
    const startMountGeneration = mountGenerationRef.current;

    if (
      !targetUser ||
      !targetUid ||
      !isOperationActive(startMountGeneration) ||
      activeRecordsUidRef.current !== targetUid ||
      activeRecordsSessionVersionRef.current !== targetSessionVersion
    ) {
      return false;
    }

    const requestVersion = ++recordsRequestVersionRef.current;
    const startSavedWriteVersion = savedWriteVersionRef.current;
    setRecordsLoading(true);
    setLoadingMoreRecords(false);
    setRecordsError('');

    try {
      const page = await getMedicalRecordsPage(targetUser);

      if (
        isOperationActive(startMountGeneration) &&
        activeRecordsUidRef.current === targetUid &&
        activeRecordsSessionVersionRef.current === targetSessionVersion &&
        recordsRequestVersionRef.current === requestVersion &&
        savedWriteVersionRef.current === startSavedWriteVersion
      ) {
        setMedicalRecordsState({
          ownerUid: targetUid,
          sessionVersion: targetSessionVersion,
          records: page.records,
          lastDoc: page.lastDoc,
          hasMore: Boolean(page.hasMore && page.lastDoc),
        });
        setRefreshNotice('');
        return true;
      }
      return false;
    } catch (error) {
      console.error('Error loading medical records:', error);

      if (
        isOperationActive(startMountGeneration) &&
        activeRecordsUidRef.current === targetUid &&
        activeRecordsSessionVersionRef.current === targetSessionVersion &&
        recordsRequestVersionRef.current === requestVersion
      ) {
        setRecordsError(
          getMedicalRecordErrorMessage(error, DEFAULT_LOAD_ERROR),
        );
      }
      return false;
    } finally {
      if (
        isOperationActive(startMountGeneration) &&
        activeRecordsUidRef.current === targetUid &&
        activeRecordsSessionVersionRef.current === targetSessionVersion &&
        recordsRequestVersionRef.current === requestVersion
      ) {
        setRecordsLoading(false);
      }
    }
  }, [currentUser, authSessionVersion, isOperationActive]);

  const loadMoreRecords = useCallback(async () => {
    const targetUser = currentUser;
    const targetUid = targetUser?.uid || null;
    const targetSessionVersion = authSessionVersion;
    const startMountGeneration = mountGenerationRef.current;

    if (
      !targetUser ||
      !targetUid ||
      loadingMoreRecords ||
      !hasMoreRecords ||
      !isOperationActive(startMountGeneration) ||
      activeRecordsUidRef.current !== targetUid ||
      activeRecordsSessionVersionRef.current !== targetSessionVersion
    ) {
      return false;
    }

    const cursorDoc = medicalRecordsState.lastDoc;
    const requestVersion = ++recordsRequestVersionRef.current;
    const startSavedWriteVersion = savedWriteVersionRef.current;
    setLoadingMoreRecords(true);
    setRecordsError('');

    try {
      const page = await getMedicalRecordsPage(targetUser, { cursorDoc });
      if (
        isOperationActive(startMountGeneration) &&
        activeRecordsUidRef.current === targetUid &&
        activeRecordsSessionVersionRef.current === targetSessionVersion &&
        recordsRequestVersionRef.current === requestVersion &&
        savedWriteVersionRef.current === startSavedWriteVersion
      ) {
        setMedicalRecordsState((prev) =>
          prev.ownerUid === targetUid &&
          prev.sessionVersion === targetSessionVersion
            ? {
                ownerUid: targetUid,
                sessionVersion: targetSessionVersion,
                records: mergeUniqueRecords(prev.records, page.records),
                lastDoc: page.lastDoc,
                hasMore: Boolean(page.hasMore && page.lastDoc),
              }
            : prev,
        );
        return true;
      }
      return false;
    } catch (error) {
      console.error('Error loading additional medical records:', error);
      if (
        isOperationActive(startMountGeneration) &&
        activeRecordsUidRef.current === targetUid &&
        activeRecordsSessionVersionRef.current === targetSessionVersion &&
        recordsRequestVersionRef.current === requestVersion
      ) {
        setRecordsError(
          getMedicalRecordErrorMessage(error, DEFAULT_LOAD_ERROR),
        );
      }
      return false;
    } finally {
      if (
        isOperationActive(startMountGeneration) &&
        activeRecordsUidRef.current === targetUid &&
        activeRecordsSessionVersionRef.current === targetSessionVersion &&
        recordsRequestVersionRef.current === requestVersion
      ) {
        setLoadingMoreRecords(false);
      }
    }
  }, [
    currentUser,
    authSessionVersion,
    loadingMoreRecords,
    hasMoreRecords,
    medicalRecordsState.lastDoc,
    isOperationActive,
  ]);

  const clearSaveError = useCallback(() => {
    if (!isMountedRef.current) {
      return;
    }
    setSaveError('');
  }, []);

  const addRecord = useCallback(
    async (formData) => {
      const targetUser = currentUser;
      const targetUid = targetUser?.uid || null;
      const targetSessionVersion = authSessionVersion;
      const startMountGeneration = mountGenerationRef.current;

      if (!isOperationActive(startMountGeneration)) {
        return { status: SAVE_RECORD_STATUS.STALE };
      }

      if (
        !targetUser ||
        !targetUid ||
        activeRecordsUidRef.current !== targetUid ||
        activeRecordsSessionVersionRef.current !== targetSessionVersion
      ) {
        if (activeRecordsSessionVersionRef.current === targetSessionVersion) {
          setSaveError(DEFAULT_SAVE_ERROR);
          return {
            status: SAVE_RECORD_STATUS.SAVE_FAILED,
            error: DEFAULT_SAVE_ERROR,
          };
        }
        return { status: SAVE_RECORD_STATUS.STALE };
      }

      if (
        inFlightAddRef.current &&
        inFlightAddRef.current.uid === targetUid &&
        inFlightAddRef.current.sessionVersion === targetSessionVersion
      ) {
        return { status: SAVE_RECORD_STATUS.STALE };
      }

      const requestVersion = ++recordsRequestVersionRef.current;
      const addRequestVersion = ++recordsAddVersionRef.current;
      inFlightAddRef.current = {
        uid: targetUid,
        sessionVersion: targetSessionVersion,
        addRequestVersion,
      };
      setRecordSaving(true);
      setSaveError('');

      const isSameWriteSession = () =>
        isOperationActive(startMountGeneration) &&
        activeRecordsUidRef.current === targetUid &&
        activeRecordsSessionVersionRef.current === targetSessionVersion &&
        recordsAddVersionRef.current === addRequestVersion;

      try {
        await addMedicalRecord(targetUser, formData);

        if (!isSameWriteSession()) {
          return { status: SAVE_RECORD_STATUS.STALE };
        }

        // Advance savedWriteVersionRef so any read started before this write
        // completed cannot clear refreshNotice or mask the new record.
        savedWriteVersionRef.current += 1;

        // Write succeeded for the active session; if a concurrent refresh bumped
        // recordsRequestVersionRef, report saved_refresh_failed instead of stale
        // so the UI closes/resets the form and prevents duplicate submissions.
        if (recordsRequestVersionRef.current !== requestVersion) {
          setRefreshNotice(SAVED_REFRESH_FAILED_MESSAGE);
          return {
            status: SAVE_RECORD_STATUS.SAVED_REFRESH_FAILED,
            error: SAVED_REFRESH_FAILED_MESSAGE,
          };
        }

        try {
          const updatedPage = await getMedicalRecordsPage(targetUser);

          if (!isSameWriteSession()) {
            return { status: SAVE_RECORD_STATUS.STALE };
          }

          if (recordsRequestVersionRef.current !== requestVersion) {
            setRefreshNotice(SAVED_REFRESH_FAILED_MESSAGE);
            return {
              status: SAVE_RECORD_STATUS.SAVED_REFRESH_FAILED,
              error: SAVED_REFRESH_FAILED_MESSAGE,
            };
          }

          setMedicalRecordsState({
            ownerUid: targetUid,
            sessionVersion: targetSessionVersion,
            records: updatedPage.records,
            lastDoc: updatedPage.lastDoc,
            hasMore: Boolean(updatedPage.hasMore && updatedPage.lastDoc),
          });
          setRecordsError('');
          setRefreshNotice('');
          return { status: SAVE_RECORD_STATUS.SAVED, error: '' };
        } catch (refreshError) {
          console.error(
            'Error refreshing medical records after save:',
            refreshError,
          );

          if (!isSameWriteSession()) {
            return { status: SAVE_RECORD_STATUS.STALE };
          }

          setRefreshNotice(SAVED_REFRESH_FAILED_MESSAGE);
          return {
            status: SAVE_RECORD_STATUS.SAVED_REFRESH_FAILED,
            error: SAVED_REFRESH_FAILED_MESSAGE,
          };
        }
      } catch (error) {
        console.error('Error adding medical record:', error);

        if (!isSameWriteSession()) {
          return { status: SAVE_RECORD_STATUS.STALE };
        }

        const message = getMedicalRecordErrorMessage(error, DEFAULT_SAVE_ERROR);
        setSaveError(message);
        return {
          status: SAVE_RECORD_STATUS.SAVE_FAILED,
          error: message,
        };
      } finally {
        if (isSameWriteSession()) {
          inFlightAddRef.current = null;
          setRecordSaving(false);
        }
      }
    },
    [currentUser, authSessionVersion, isOperationActive],
  );

  const value = useMemo(
    () => ({
      records: visibleMedicalRecords,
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
    }),
    [
      visibleMedicalRecords,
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
    ],
  );

  return <MedicalRecordsContext value={value}>{children}</MedicalRecordsContext>;
}
