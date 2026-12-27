import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  createUserWithEmailAndPassword,
  onAuthStateChanged,
  sendEmailVerification,
  signInWithEmailAndPassword,
  signOut,
  updateProfile,
} from 'firebase/auth';
import {
  doc,
  runTransaction,
  updateDoc,
} from 'firebase/firestore';

import { auth, db } from '../firebase/firebase';
import { AuthContext } from '../hooks/useAuth';
import { registerUnauthorizedHandler } from '../services/apiClient';
import { registerDoctorProfile } from '../services/doctorService';

const INVALID_SESSION_AUTH_CODES = new Set([
  'auth/invalid-refresh-token',
  'auth/user-token-expired',
  'auth/id-token-revoked',
  'auth/user-not-found',
  'auth/user-disabled',
]);

async function ensurePatientProfile(user, registrationName = '') {
  const profileRef = doc(db, 'users', user.uid);

  return runTransaction(db, async (transaction) => {
    const profileSnapshot = await transaction.get(profileRef);
    const profileData = profileSnapshot.data() || {};
    const updates = {};
    let patientId = profileData.patientId;

    if (Object.prototype.hasOwnProperty.call(profileData, 'patientId')) {
      if (typeof patientId !== 'string' || patientId.trim().length === 0) {
        throw new Error(
          'An existing Patient ID field is invalid and was not changed.',
        );
      }
    } else {
      patientId = `LC-${user.uid}`;
      updates.patientId = patientId;
    }

    if (
      registrationName &&
      !Object.prototype.hasOwnProperty.call(profileData, 'fullName')
    ) {
      updates.fullName = registrationName;
    }

    if (Object.keys(updates).length > 0) {
      transaction.set(profileRef, updates, { merge: true });
    }

    return { ...profileData, ...updates, patientId };
  });
}

function getProfileErrorMessage(error) {
  if (error.code === 'permission-denied') {
    return 'You do not have permission to update this profile.';
  }

  if (error.code === 'unavailable' || error.code === 'network-request-failed') {
    return 'Unable to connect. Check your internet connection and try again.';
  }

  return 'We could not save your profile. Please try again.';
}

function getAuthErrorMessage(error) {
  switch (error.code) {
    case 'auth/email-already-in-use':
      return 'An account with this email already exists. Try logging in instead.';
    case 'auth/invalid-email':
      return 'Please enter a valid email address.';
    case 'auth/invalid-credential':
    case 'auth/user-not-found':
    case 'auth/wrong-password':
      return 'The email or password is incorrect. Please try again.';
    case 'auth/weak-password':
      return 'Choose a stronger password with at least 8 characters.';
    case 'auth/too-many-requests':
      return 'Too many attempts. Please wait a little and try again.';
    case 'auth/network-request-failed':
      return 'Unable to connect. Check your internet connection and try again.';
    case 'auth/user-disabled':
      return 'This account is disabled. Please contact support.';
    default:
      return 'We could not complete your request. Please try again.';
  }
}

function isMatchingRegistration(registration, user) {
  if (!registration || !user?.uid) {
    return false;
  }

  if (registration.uid) {
    return registration.uid === user.uid;
  }

  const userEmail = (user.email || '').trim().toLowerCase();
  return Boolean(userEmail && registration.email === userEmail);
}

function startProfileInitialization(registration, user, fallbackName = '') {
  if (registration) {
    if (!registration.profilePromise) {
      registration.profilePromise = ensurePatientProfile(
        user,
        fallbackName || registration.fullName,
      );
    }
    return registration.profilePromise;
  }

  return ensurePatientProfile(user, fallbackName);
}

export function AuthProvider({ children }) {
  const [currentUser, setCurrentUser] = useState(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [authSessionVersion, setAuthSessionVersion] = useState(0);
  const [userRole, setUserRole] = useState(null);
  const [doctorStatus, setDoctorStatus] = useState(null);
  const [emailVerified, setEmailVerified] = useState(null);
  const [patientId, setPatientId] = useState('');
  const [patientProfileError, setPatientProfileError] = useState('');
  const [profileDetails, setProfileDetails] = useState({
    fullName: '',
    phoneNumber: '',
  });
  const [profileSaving, setProfileSaving] = useState(false);
  const [profileMessage, setProfileMessage] = useState('');
  const [profileMessageType, setProfileMessageType] = useState('error');

  const isMountedRef = useRef(true);
  const mountGenerationRef = useRef(0);
  const profileLoadVersionRef = useRef(0);
  const activeProfileUidRef = useRef(null);
  const profileSaveVersionRef = useRef(0);
  const authSessionVersionRef = useRef(0);
  const authEventRef = useRef(0);
  const hasReceivedAuthStateRef = useRef(false);
  const lastAuthUidRef = useRef(null);
  const authSessionListenersRef = useRef(new Set());
  const activeRegistrationRef = useRef(null);
  const activeDoctorRegistrationRef = useRef(null);
  const unauthorizedSignOutRef = useRef(null);

  const isOperationActive = useCallback(
    (mountGeneration) =>
      isMountedRef.current && mountGenerationRef.current === mountGeneration,
    [],
  );

  const clearPendingRegistration = useCallback((registration = null) => {
    const target = registration || activeRegistrationRef.current;
    if (!target) {
      return;
    }

    target.resolveReady(null);
    if (activeRegistrationRef.current === target) {
      activeRegistrationRef.current = null;
    }
  }, []);

  const subscribeToAuthSessionChange = useCallback((listener) => {
    authSessionListenersRef.current.add(listener);
    return () => {
      authSessionListenersRef.current.delete(listener);
    };
  }, []);

  const advanceAuthSession = useCallback((nextUid, isAuthenticated) => {
    if (!isMountedRef.current) {
      return authSessionVersionRef.current;
    }

    const nextSessionVersion = ++authSessionVersionRef.current;
    setAuthSessionVersion(nextSessionVersion);
    for (const listener of [...authSessionListenersRef.current]) {
      listener({
        uid: nextUid,
        sessionVersion: nextSessionVersion,
        isAuthenticated,
      });
    }
    return nextSessionVersion;
  }, []);

  const resetProfileForUid = useCallback((nextUid) => {
    if (!isMountedRef.current) {
      return profileLoadVersionRef.current;
    }

    activeProfileUidRef.current = nextUid;
    profileLoadVersionRef.current += 1;
    profileSaveVersionRef.current += 1;
    setPatientId('');
    setPatientProfileError('');
    setProfileDetails({ fullName: '', phoneNumber: '' });
    setProfileSaving(false);
    setProfileMessage('');
    setProfileMessageType('error');
    return profileLoadVersionRef.current;
  }, []);

  const clearProfileMessage = useCallback(() => {
    if (!isMountedRef.current) {
      return;
    }

    setProfileMessage('');
    setProfileMessageType('error');
  }, []);

  useEffect(() => {
    return registerUnauthorizedHandler(({ uid }) => {
      if (!isMountedRef.current || !uid) {
        return;
      }
      // Never let a delayed 401 from a previous account sign out the new account.
      if (
        activeProfileUidRef.current !== uid ||
        auth.currentUser?.uid !== uid
      ) {
        return;
      }
      const currentSessionVersion = authSessionVersionRef.current;
      const inFlight = unauthorizedSignOutRef.current;
      if (
        inFlight &&
        inFlight.uid === uid &&
        inFlight.sessionVersion === currentSessionVersion
      ) {
        return;
      }

      const startMountGeneration = mountGenerationRef.current;
      const startAuthEvent = authEventRef.current;
      const signOutPromise = Promise.resolve()
        .then(() => signOut(auth))
        .catch(() => {
          // Still clear invalid local session state even if Firebase signOut fails.
        })
        .finally(() => {
          if (
            unauthorizedSignOutRef.current &&
            unauthorizedSignOutRef.current.promise === signOutPromise
          ) {
            unauthorizedSignOutRef.current = null;
          }
          if (
            !isOperationActive(startMountGeneration) ||
            authEventRef.current !== startAuthEvent ||
            activeProfileUidRef.current !== uid ||
            authSessionVersionRef.current !== currentSessionVersion
          ) {
            return;
          }
          authEventRef.current += 1;
          lastAuthUidRef.current = null;
          advanceAuthSession(null, false);
          resetProfileForUid(null);
          setCurrentUser(null);
          setUserRole(null);
          setDoctorStatus(null);
          setEmailVerified(null);
          setAuthLoading(false);
        });

      unauthorizedSignOutRef.current = {
        uid,
        sessionVersion: currentSessionVersion,
        promise: signOutPromise,
      };
    });
  }, [advanceAuthSession, isOperationActive, resetProfileForUid]);

  useEffect(() => {
    let isActive = true;
    isMountedRef.current = true;
    const effectMountGeneration = ++mountGenerationRef.current;
    hasReceivedAuthStateRef.current = false;
    lastAuthUidRef.current = null;

    const unsubscribe = onAuthStateChanged(auth, async (user) => {
      if (!isActive || !isOperationActive(effectMountGeneration)) {
        return;
      }

      const nextUserUid = user?.uid || null;
      if (
        hasReceivedAuthStateRef.current &&
        nextUserUid === lastAuthUidRef.current
      ) {
        return;
      }

      const matchedRegistration = isMatchingRegistration(
        activeRegistrationRef.current,
        user,
      )
        ? activeRegistrationRef.current
        : null;

      if (matchedRegistration) {
        if (!matchedRegistration.uid) {
          matchedRegistration.uid = nextUserUid;
        }
      } else {
        clearPendingRegistration();
      }

      hasReceivedAuthStateRef.current = true;
      lastAuthUidRef.current = nextUserUid;
      const currentEvent = ++authEventRef.current;
      advanceAuthSession(nextUserUid, Boolean(user));
      const currentProfileEvent = resetProfileForUid(nextUserUid);

      if (!user) {
        setCurrentUser(null);
        setUserRole(null);
        setDoctorStatus(null);
        setEmailVerified(null);
        setAuthLoading(false);
        return;
      }

      const matchedDoctorRegistration = isMatchingRegistration(
        activeDoctorRegistrationRef.current,
        user,
      )
        ? activeDoctorRegistrationRef.current
        : null;

      if (matchedDoctorRegistration) {
        if (!matchedDoctorRegistration.uid) {
          matchedDoctorRegistration.uid = nextUserUid;
        }
        // Keep DoctorRegisterPage mounted until POST /doctors/register succeeds,
        // and never auto-provision a patient profile (users/{uid}) during signup.
        setCurrentUser(null);
        setUserRole(null);
        setDoctorStatus(null);
        setEmailVerified(null);
        setAuthLoading(false);
        return;
      }

      setCurrentUser(null);
      setUserRole(null);
      setDoctorStatus(null);
      setEmailVerified(null);
      setAuthLoading(true);

      let resolvedRole = 'patient';
      let resolvedDoctorStatus = null;
      let resolvedEmailVerified =
        typeof user.emailVerified === 'boolean' ? user.emailVerified : null;

      if (typeof user.getIdToken === 'function') {
        try {
          await user.getIdToken();
        } catch (error) {
          if (
            !isActive ||
            !isOperationActive(effectMountGeneration) ||
            currentEvent !== authEventRef.current ||
            currentProfileEvent !== profileLoadVersionRef.current
          ) {
            return;
          }

          if (INVALID_SESSION_AUTH_CODES.has(error?.code)) {
            if (matchedRegistration) {
              clearPendingRegistration(matchedRegistration);
            }
            authEventRef.current += 1;
            lastAuthUidRef.current = null;
            advanceAuthSession(null, false);
            resetProfileForUid(null);
            setCurrentUser(null);
            setUserRole(null);
            setDoctorStatus(null);
            setEmailVerified(null);
            setAuthLoading(false);
            try {
              await signOut(auth);
            } catch {
              // Keep the UI signed out even if clearing the stale session fails.
            }
            return;
          }
          if (
            error?.code === 'auth/network-request-failed' ||
            error?.code === 'auth/too-many-requests' ||
            error?.code === 'auth/internal-error'
          ) {
            console.warn('Temporary Auth token refresh issue:', error.code);
          }
        }

        if (
          !isActive ||
          !isOperationActive(effectMountGeneration) ||
          currentEvent !== authEventRef.current ||
          currentProfileEvent !== profileLoadVersionRef.current
        ) {
          return;
        }
      }

      // Check custom claims strictly as a UI routing hint (never as authorization).
      if (typeof user.getIdTokenResult === 'function') {
        try {
          const tokenResult = await user.getIdTokenResult();
          const claimRole = tokenResult?.claims?.role;
          if (claimRole === 'doctor' || claimRole === 'admin') {
            resolvedRole = claimRole;
            resolvedDoctorStatus = tokenResult?.claims?.doctorStatus || null;
          }
          if (typeof tokenResult?.claims?.email_verified === 'boolean') {
            resolvedEmailVerified = tokenResult.claims.email_verified;
          }
        } catch {
          if (
            !isActive ||
            !isOperationActive(effectMountGeneration) ||
            currentEvent !== authEventRef.current ||
            currentProfileEvent !== profileLoadVersionRef.current
          ) {
            return;
          }
          // Fail closed if role claims cannot be inspected so doctor/admin
          // accounts never fall through to auto-creating a patient profile.
          if (matchedRegistration) {
            clearPendingRegistration(matchedRegistration);
          }
          authEventRef.current += 1;
          lastAuthUidRef.current = null;
          advanceAuthSession(null, false);
          resetProfileForUid(null);
          setCurrentUser(null);
          setUserRole(null);
          setDoctorStatus(null);
          setEmailVerified(null);
          setAuthLoading(false);
          try {
            await signOut(auth);
          } catch {
            // Keep the UI signed out even if clearing the session fails.
          }
          return;
        }

        if (
          !isActive ||
          !isOperationActive(effectMountGeneration) ||
          currentEvent !== authEventRef.current ||
          currentProfileEvent !== profileLoadVersionRef.current
        ) {
          return;
        }
      }

      setCurrentUser(user);
      setUserRole(resolvedRole);
      setDoctorStatus(resolvedDoctorStatus);
      setEmailVerified(resolvedEmailVerified);

      if (resolvedRole !== 'patient') {
        setAuthLoading(false);
        return;
      }
      try {
        let profilePromise = null;
        if (matchedRegistration) {
          profilePromise =
            matchedRegistration.profilePromise ||
            (await matchedRegistration.ready);

          if (
            !isActive ||
            !isOperationActive(effectMountGeneration) ||
            currentEvent !== authEventRef.current ||
            currentProfileEvent !== profileLoadVersionRef.current
          ) {
            return;
          }
        }

        const profile = await (profilePromise ||
          startProfileInitialization(
            matchedRegistration,
            user,
            matchedRegistration?.fullName || '',
          ));

        if (
          isActive &&
          isOperationActive(effectMountGeneration) &&
          currentEvent === authEventRef.current &&
          currentProfileEvent === profileLoadVersionRef.current &&
          activeProfileUidRef.current === nextUserUid
        ) {
          setPatientId(profile.patientId);
          setProfileDetails({
            fullName:
              typeof profile.fullName === 'string' &&
              profile.fullName.trim().length > 0
                ? profile.fullName
                : user.displayName || matchedRegistration?.fullName || '',
            phoneNumber:
              typeof profile.phoneNumber === 'string'
                ? profile.phoneNumber
                : '',
          });
        }
      } catch {
        if (
          isActive &&
          isOperationActive(effectMountGeneration) &&
          currentEvent === authEventRef.current &&
          currentProfileEvent === profileLoadVersionRef.current &&
          activeProfileUidRef.current === nextUserUid
        ) {
          setPatientProfileError(
            'We could not load your Patient ID. Check your connection or contact support.',
          );
        }
      } finally {
        if (
          isActive &&
          isOperationActive(effectMountGeneration) &&
          currentEvent === authEventRef.current &&
          currentProfileEvent === profileLoadVersionRef.current &&
          activeProfileUidRef.current === nextUserUid
        ) {
          setAuthLoading(false);
        }
      }
    });

    return () => {
      isActive = false;
      isMountedRef.current = false;
      mountGenerationRef.current += 1;
      authEventRef.current += 1;
      authSessionVersionRef.current += 1;
      profileLoadVersionRef.current += 1;
      profileSaveVersionRef.current += 1;
      clearPendingRegistration();
      activeDoctorRegistrationRef.current = null;
      unsubscribe();
    };
  }, [
    advanceAuthSession,
    clearPendingRegistration,
    isOperationActive,
    resetProfileForUid,
  ]);

  const login = useCallback(
    async (email, password) => {
      const startMountGeneration = mountGenerationRef.current;

      try {
        const result = await signInWithEmailAndPassword(
          auth,
          email.trim(),
          password,
        );
        if (!isOperationActive(startMountGeneration)) {
          return { success: false, stale: true };
        }
        return { success: true, user: result?.user ?? null };
      } catch (error) {
        if (!isOperationActive(startMountGeneration)) {
          return { success: false, stale: true };
        }
        return {
          success: false,
          error,
          message: getAuthErrorMessage(error),
        };
      }
    },
    [isOperationActive],
  );

  const register = useCallback(
    async (fullName, email, password) => {
      const cleanName = fullName.trim();
      const cleanEmail = email.trim();
      const startMountGeneration = mountGenerationRef.current;
      const startAuthEvent = authEventRef.current;

      let resolveReady;
      const ready = new Promise((resolve) => {
        resolveReady = resolve;
      });
      const registration = {
        email: cleanEmail.toLowerCase(),
        fullName: cleanName,
        uid: null,
        profilePromise: null,
        ready,
        resolveReady,
      };
      activeRegistrationRef.current = registration;

      try {
        const result = await createUserWithEmailAndPassword(
          auth,
          cleanEmail,
          password,
        );
        if (!isOperationActive(startMountGeneration)) {
          return { success: false, stale: true };
        }

        registration.uid = result.user.uid;
        await updateProfile(result.user, { displayName: cleanName });
        if (!isOperationActive(startMountGeneration)) {
          return { success: false, stale: true };
        }

        if (
          authEventRef.current !== startAuthEvent &&
          activeProfileUidRef.current !== result.user.uid
        ) {
          return { success: false, stale: true };
        }

        const profilePromise = startProfileInitialization(
          registration,
          result.user,
          cleanName,
        );
        registration.resolveReady(profilePromise);

        const profile = await profilePromise;
        if (!isOperationActive(startMountGeneration)) {
          return { success: false, stale: true };
        }

        if (
          authEventRef.current !== startAuthEvent &&
          activeProfileUidRef.current !== result.user.uid
        ) {
          return { success: false, stale: true };
        }

        const needsSessionTransition =
          activeProfileUidRef.current !== result.user.uid;
        if (needsSessionTransition) {
          hasReceivedAuthStateRef.current = true;
          lastAuthUidRef.current = result.user.uid;
          advanceAuthSession(result.user.uid, true);
          activeProfileUidRef.current = result.user.uid;
          profileSaveVersionRef.current += 1;
          setProfileSaving(false);
          setProfileMessage('');
          setProfileMessageType('error');
        }

        profileLoadVersionRef.current += 1;
        setPatientProfileError('');
        setPatientId(profile.patientId);
        setProfileDetails({
          fullName:
            typeof profile.fullName === 'string' ? profile.fullName : cleanName,
          phoneNumber:
            typeof profile.phoneNumber === 'string' ? profile.phoneNumber : '',
        });
        setAuthLoading(false);
        setUserRole('patient');
        setDoctorStatus(null);
        setEmailVerified(
          typeof result.user?.emailVerified === 'boolean'
            ? result.user.emailVerified
            : null,
        );
        setCurrentUser(result.user);
        return { success: true, user: result.user };
      } catch (error) {
        if (!isOperationActive(startMountGeneration)) {
          return { success: false, stale: true };
        }

        return {
          success: false,
          error,
          message: getAuthErrorMessage(error),
        };
      } finally {
        clearPendingRegistration(registration);
      }
    },
    [advanceAuthSession, clearPendingRegistration, isOperationActive],
  );

  const registerDoctor = useCallback(
    async (profileData) => {
      const cleanEmail = (profileData?.email || '').trim();
      const cleanName = (profileData?.fullName || '').trim();
      const password = profileData?.password || '';
      const startMountGeneration = mountGenerationRef.current;
      const startAuthEvent = authEventRef.current;

      const doctorReg = {
        email: cleanEmail.toLowerCase(),
        uid: null,
      };
      activeDoctorRegistrationRef.current = doctorReg;

      let createdUser = null;
      try {
        const result = await createUserWithEmailAndPassword(
          auth,
          cleanEmail,
          password,
        );
        createdUser = result.user;
        doctorReg.uid = createdUser.uid;
        if (!isOperationActive(startMountGeneration)) {
          return { success: false, stale: true };
        }

        await updateProfile(createdUser, { displayName: cleanName });
        if (!isOperationActive(startMountGeneration)) {
          return { success: false, stale: true };
        }

        const apiResult = await registerDoctorProfile(createdUser, {
          ...profileData,
          fullName: cleanName,
        });
        if (!isOperationActive(startMountGeneration)) {
          return { success: false, stale: true };
        }

        // Refresh ID token to receive the server-assigned { role: 'doctor', doctorStatus: 'pending' } claim.
        if (typeof createdUser.getIdToken === 'function') {
          await createdUser.getIdToken(true);
        }

        if (
          authEventRef.current !== startAuthEvent &&
          activeProfileUidRef.current !== createdUser.uid
        ) {
          return { success: false, stale: true };
        }

        if (activeProfileUidRef.current !== createdUser.uid) {
          hasReceivedAuthStateRef.current = true;
          lastAuthUidRef.current = createdUser.uid;
          advanceAuthSession(createdUser.uid, true);
          activeProfileUidRef.current = createdUser.uid;
        }

        profileLoadVersionRef.current += 1;
        setUserRole('doctor');
        setDoctorStatus(apiResult?.doctor?.status || 'pending');
        setEmailVerified(
          typeof createdUser?.emailVerified === 'boolean'
            ? createdUser.emailVerified
            : null,
        );
        setCurrentUser(createdUser);
        setAuthLoading(false);
        return { success: true, user: createdUser, doctor: apiResult?.doctor };
      } catch (error) {
        if (!isOperationActive(startMountGeneration)) {
          return { success: false, stale: true };
        }

        // Avoid leaving an orphaned unconfigured Auth account signed in if backend registration fails.
        if (createdUser && auth.currentUser?.uid === createdUser.uid) {
          try {
            await signOut(auth);
          } catch {
            // If signOut fails, still clear local UI state so the user is never routed into /doctor.
            authEventRef.current += 1;
            lastAuthUidRef.current = null;
            advanceAuthSession(null, false);
            resetProfileForUid(null);
            setCurrentUser(null);
            setUserRole(null);
            setDoctorStatus(null);
            setEmailVerified(null);
            setAuthLoading(false);
          }
        } else {
          setAuthLoading(false);
        }

        return {
          success: false,
          error,
          message:
            error?.code?.startsWith?.('auth/')
              ? getAuthErrorMessage(error)
              : error?.message ||
                'Unable to complete doctor registration. Please try again.',
        };
      } finally {
        if (activeDoctorRegistrationRef.current === doctorReg) {
          activeDoctorRegistrationRef.current = null;
        }
      }
    },
    [advanceAuthSession, isOperationActive, resetProfileForUid],
  );

  const refreshAuthClaims = useCallback(async () => {
    if (!isMountedRef.current || !auth.currentUser) {
      return null;
    }
    const startMountGeneration = mountGenerationRef.current;
    const startAuthEvent = authEventRef.current;
    const startUid = auth.currentUser.uid;
    if (typeof auth.currentUser.getIdTokenResult !== 'function') {
      return null;
    }
    const tokenResult = await auth.currentUser.getIdTokenResult(true);
    if (
      !isOperationActive(startMountGeneration) ||
      authEventRef.current !== startAuthEvent ||
      auth.currentUser?.uid !== startUid
    ) {
      return null;
    }
    const claimRole = tokenResult?.claims?.role;
    const nextRole =
      claimRole === 'doctor' || claimRole === 'admin' ? claimRole : 'patient';
    const nextStatus = tokenResult?.claims?.doctorStatus || null;
    const nextVerified =
      typeof tokenResult?.claims?.email_verified === 'boolean'
        ? tokenResult.claims.email_verified
        : typeof auth.currentUser?.emailVerified === 'boolean'
          ? auth.currentUser.emailVerified
          : null;
    setUserRole(nextRole);
    setDoctorStatus(nextStatus);
    setEmailVerified(nextVerified);
    return {
      role: nextRole,
      doctorStatus: nextStatus,
      emailVerified: nextVerified,
    };
  }, [isOperationActive]);

  const resendVerificationEmail = useCallback(async () => {
    const targetUser = auth.currentUser;
    if (!isMountedRef.current || !targetUser) {
      return { success: false, message: 'Please sign in to verify your email.' };
    }
    const startMountGeneration = mountGenerationRef.current;
    const startAuthEvent = authEventRef.current;
    const startUid = targetUser.uid;
    try {
      await sendEmailVerification(targetUser);
      if (
        !isOperationActive(startMountGeneration) ||
        authEventRef.current !== startAuthEvent ||
        auth.currentUser?.uid !== startUid
      ) {
        return { success: false, stale: true };
      }
      return {
        success: true,
        message: 'Verification email sent. Check your inbox, then refresh your verification status.',
      };
    } catch (error) {
      if (
        !isOperationActive(startMountGeneration) ||
        authEventRef.current !== startAuthEvent ||
        auth.currentUser?.uid !== startUid
      ) {
        return { success: false, stale: true };
      }
      if (INVALID_SESSION_AUTH_CODES.has(error?.code)) {
        authEventRef.current += 1;
        lastAuthUidRef.current = null;
        advanceAuthSession(null, false);
        resetProfileForUid(null);
        setCurrentUser(null);
        setUserRole(null);
        setDoctorStatus(null);
        setEmailVerified(null);
        setAuthLoading(false);
        try {
          await signOut(auth);
        } catch {
          // Keep UI signed out even if clearing stale session fails.
        }
        return {
          success: false,
          message: 'Your session expired. Please sign in again.',
        };
      }
      return {
        success: false,
        message:
          error?.code === 'auth/too-many-requests'
            ? 'Too many verification emails requested. Please wait before trying again.'
            : error?.code === 'auth/network-request-failed'
              ? 'Unable to connect. Check your internet connection and try again.'
              : 'Could not send verification email right now. Please try again later.',
      };
    }
  }, [advanceAuthSession, isOperationActive, resetProfileForUid]);

  const refreshEmailVerification = useCallback(async () => {
    const targetUser = auth.currentUser;
    if (!isMountedRef.current || !targetUser) {
      return { success: false, message: 'Please sign in to refresh your session.' };
    }
    const startMountGeneration = mountGenerationRef.current;
    const startAuthEvent = authEventRef.current;
    const startUid = targetUser.uid;
    try {
      if (typeof targetUser.reload === 'function') {
        await targetUser.reload();
      }
      if (
        !isOperationActive(startMountGeneration) ||
        authEventRef.current !== startAuthEvent ||
        auth.currentUser?.uid !== startUid
      ) {
        return { success: false, stale: true };
      }
      let nextVerified =
        typeof auth.currentUser?.emailVerified === 'boolean'
          ? auth.currentUser.emailVerified
          : null;
      if (typeof auth.currentUser?.getIdTokenResult === 'function') {
        const tokenResult = await auth.currentUser.getIdTokenResult(true);
        if (
          !isOperationActive(startMountGeneration) ||
          authEventRef.current !== startAuthEvent ||
          auth.currentUser?.uid !== startUid
        ) {
          return { success: false, stale: true };
        }
        const claimRole = tokenResult?.claims?.role;
        const nextRole =
          claimRole === 'doctor' || claimRole === 'admin' ? claimRole : 'patient';
        setUserRole(nextRole);
        setDoctorStatus(tokenResult?.claims?.doctorStatus || null);
        if (typeof tokenResult?.claims?.email_verified === 'boolean') {
          nextVerified = tokenResult.claims.email_verified;
        }
      }
      setEmailVerified(nextVerified);
      return {
        success: true,
        emailVerified: nextVerified === true,
        message:
          nextVerified === true
            ? 'Email verified and session refreshed.'
            : 'Email is not verified yet. Open the link in your inbox, then refresh again.',
      };
    } catch (error) {
      if (
        !isOperationActive(startMountGeneration) ||
        authEventRef.current !== startAuthEvent ||
        auth.currentUser?.uid !== startUid
      ) {
        return { success: false, stale: true };
      }
      if (INVALID_SESSION_AUTH_CODES.has(error?.code)) {
        authEventRef.current += 1;
        lastAuthUidRef.current = null;
        advanceAuthSession(null, false);
        resetProfileForUid(null);
        setCurrentUser(null);
        setUserRole(null);
        setDoctorStatus(null);
        setEmailVerified(null);
        setAuthLoading(false);
        try {
          await signOut(auth);
        } catch {
          // Keep UI signed out even if clearing stale session fails.
        }
        return {
          success: false,
          message: 'Your session expired. Please sign in again.',
        };
      }
      return {
        success: false,
        message:
          error?.code === 'auth/too-many-requests'
            ? 'Too many attempts. Please wait a moment and try again.'
            : error?.code === 'auth/network-request-failed'
              ? 'Unable to connect. Check your internet connection and try again.'
              : 'Could not refresh verification status. Please try again.',
      };
    }
  }, [advanceAuthSession, isOperationActive, resetProfileForUid]);

  const logout = useCallback(async () => {
    const startMountGeneration = mountGenerationRef.current;
    const logoutAuthEvent = authEventRef.current;
    const logoutSessionVersion = authSessionVersionRef.current;
    const logoutUid = activeProfileUidRef.current;

    try {
      await signOut(auth);
      if (!isOperationActive(startMountGeneration)) {
        return { success: false, cleared: false, stale: true };
      }

      const isSameSession =
        authEventRef.current === logoutAuthEvent &&
        authSessionVersionRef.current === logoutSessionVersion &&
        activeProfileUidRef.current === logoutUid;
      const wasClearedByThisLogout =
        authEventRef.current === logoutAuthEvent + 1 &&
        authSessionVersionRef.current === logoutSessionVersion + 1 &&
        activeProfileUidRef.current === null;

      if (!auth.currentUser && (isSameSession || wasClearedByThisLogout)) {
        if (isSameSession && activeProfileUidRef.current !== null) {
          authEventRef.current += 1;
          lastAuthUidRef.current = null;
          advanceAuthSession(null, false);
          resetProfileForUid(null);
          setCurrentUser(null);
          setUserRole(null);
          setDoctorStatus(null);
          setEmailVerified(null);
          setAuthLoading(false);
        }
        return { success: true, cleared: true };
      }

      return { success: false, cleared: false, stale: true };
    } catch {
      if (
        !isOperationActive(startMountGeneration) ||
        authEventRef.current !== logoutAuthEvent ||
        authSessionVersionRef.current !== logoutSessionVersion
      ) {
        return { success: false, cleared: false, stale: true };
      }

      return {
        success: false,
        cleared: false,
        error: 'We could not log you out. Please try again.',
      };
    }
  }, [advanceAuthSession, isOperationActive, resetProfileForUid]);

  const updateProfileDetails = useCallback(
    async (draft) => {
      if (!isMountedRef.current) {
        return { success: false, stale: true };
      }

      const startMountGeneration = mountGenerationRef.current;
      setProfileMessage('');
      setProfileMessageType('error');

      const fullName = (draft?.fullName ?? '').trim();
      const phoneNumber = (draft?.phoneNumber ?? '').trim();

      if (!fullName) {
        setProfileMessage('Please enter your full name.');
        return { success: false, validationError: true };
      }

      if (fullName.length > 100) {
        setProfileMessage('Your full name must be 100 characters or fewer.');
        return { success: false, validationError: true };
      }

      if (phoneNumber && !/^\+?[\d\s().-]{7,20}$/.test(phoneNumber)) {
        setProfileMessage(
          'Enter a valid phone number, or leave the field blank.',
        );
        return { success: false, validationError: true };
      }

      const updates = {};
      if (fullName !== profileDetails.fullName) updates.fullName = fullName;
      if (phoneNumber !== profileDetails.phoneNumber) {
        updates.phoneNumber = phoneNumber;
      }

      if (Object.keys(updates).length === 0) {
        setProfileMessageType('success');
        setProfileMessage('There are no changes to save.');
        return { success: true, unchanged: true };
      }

      const targetUser = currentUser;
      const targetUid = targetUser?.uid || null;
      if (!targetUser || !targetUid) {
        setProfileMessageType('error');
        setProfileMessage('You do not have permission to update this profile.');
        return { success: false };
      }

      const targetSessionVersion = authSessionVersionRef.current;
      const saveVersion = ++profileSaveVersionRef.current;

      try {
        setProfileSaving(true);
        const profileRef = doc(db, 'users', targetUid);
        await updateDoc(profileRef, updates);

        if (
          !isOperationActive(startMountGeneration) ||
          activeProfileUidRef.current !== targetUid ||
          authSessionVersionRef.current !== targetSessionVersion ||
          profileSaveVersionRef.current !== saveVersion
        ) {
          return { success: false, stale: true };
        }

        setProfileDetails((currentDetails) => ({
          ...currentDetails,
          ...updates,
        }));
        setProfileMessageType('success');
        setProfileMessage('Your profile has been saved.');
        return { success: true };
      } catch (error) {
        if (
          isOperationActive(startMountGeneration) &&
          activeProfileUidRef.current === targetUid &&
          authSessionVersionRef.current === targetSessionVersion &&
          profileSaveVersionRef.current === saveVersion
        ) {
          setProfileMessageType('error');
          setProfileMessage(getProfileErrorMessage(error));
          return { success: false };
        }

        return { success: false, stale: true };
      } finally {
        if (
          isOperationActive(startMountGeneration) &&
          activeProfileUidRef.current === targetUid &&
          authSessionVersionRef.current === targetSessionVersion &&
          profileSaveVersionRef.current === saveVersion
        ) {
          setProfileSaving(false);
        }
      }
    },
    [currentUser, isOperationActive, profileDetails],
  );

  const value = useMemo(
    () => ({
      currentUser,
      authLoading,
      authSessionVersion,
      userRole,
      doctorStatus,
      emailVerified,
      patientId,
      patientProfileError,
      profileDetails,
      profileSaving,
      profileMessage,
      profileMessageType,
      subscribeToAuthSessionChange,
      login,
      register,
      registerDoctor,
      refreshAuthClaims,
      resendVerificationEmail,
      refreshEmailVerification,
      logout,
      updateProfileDetails,
      clearProfileMessage,
    }),
    [
      currentUser,
      authLoading,
      authSessionVersion,
      userRole,
      doctorStatus,
      emailVerified,
      patientId,
      patientProfileError,
      profileDetails,
      profileSaving,
      profileMessage,
      profileMessageType,
      subscribeToAuthSessionChange,
      login,
      register,
      registerDoctor,
      refreshAuthClaims,
      resendVerificationEmail,
      refreshEmailVerification,
      logout,
      updateProfileDetails,
      clearProfileMessage,
    ],
  );

  return <AuthContext value={value}>{children}</AuthContext>;
}
