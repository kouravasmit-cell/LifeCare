import { getApp, getApps, initializeApp } from 'firebase/app';
import {
  getToken,
  initializeAppCheck,
  ReCaptchaEnterpriseProvider,
} from 'firebase/app-check';
import { getAuth, connectAuthEmulator } from 'firebase/auth';
import { getFirestore, connectFirestoreEmulator } from 'firebase/firestore';

import { resolveAppCheckSiteKey, resolveFirebaseConfig } from './firebaseConfig';

// Dev-only fallback values live inside an import.meta.env.DEV branch so Vite/
// Rolldown completely removes them from staging and production bundles.
const devEmulatorDefaults = import.meta.env.DEV
  ? {
      apiKey: 'demo-lifecare-local-api-key',
      authDomain: 'lifecare-b546d.firebaseapp.com',
      projectId: 'lifecare-b546d',
      storageBucket: 'lifecare-b546d.firebasestorage.app',
      messagingSenderId: '000000000000',
      appId: '1:000000000000:web:localemulatoronly',
    }
  : null;

function toClassifiedError(error, category, fallbackMessage) {
  const classified =
    error instanceof Error ? error : new Error(fallbackMessage);
  classified.category = category;
  return classified;
}

let firebaseConfigError = null;
let authInstance = null;
let dbInstance = null;
let appCheckInstance = null;

let firebaseConfig = null;
try {
  firebaseConfig = resolveFirebaseConfig(import.meta.env, devEmulatorDefaults);
} catch (error) {
  firebaseConfigError = toClassifiedError(
    error,
    'config',
    'Required Firebase environment configuration is missing or invalid.',
  );
}

let appInstance = null;
if (!firebaseConfigError) {
  try {
    appInstance =
      getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);
    authInstance = getAuth(appInstance);
    dbInstance = getFirestore(appInstance);

    if (import.meta.env.DEV) {
      const debugToken = (import.meta.env.VITE_APP_CHECK_DEBUG_TOKEN || '').trim();
      if (debugToken === 'true') {
        globalThis.FIREBASE_APPCHECK_DEBUG_TOKEN = true;
      } else if (debugToken) {
        globalThis.FIREBASE_APPCHECK_DEBUG_TOKEN = debugToken;
      }
    }

    // Connect to local emulators strictly during local development
    const useLocalEmulators =
      import.meta.env.DEV &&
      import.meta.env.VITE_USE_FIREBASE_EMULATORS !== 'false';

    if (useLocalEmulators) {
      if (!authInstance.emulatorConfig) {
        connectAuthEmulator(authInstance, 'http://127.0.0.1:9099');
        console.log('LifeCare: Connected to local Auth Emulator');
      }

      if (!globalThis.__lifecareFirestoreEmulatorConnected) {
        connectFirestoreEmulator(dbInstance, '127.0.0.1', 8080);
        globalThis.__lifecareFirestoreEmulatorConnected = true;
        console.log('LifeCare: Connected to local Firestore Emulator');
      }
    }
  } catch (error) {
    authInstance = null;
    dbInstance = null;
    firebaseConfigError = toClassifiedError(
      error,
      'init',
      'Firebase services failed to initialize.',
    );
  }
}

if (!firebaseConfigError && appInstance) {
  // Firebase App Check (reCAPTCHA Enterprise): required in non-dev builds so
  // missing configuration fails closed to ConfigErrorScreen instead of silently
  // booting with App Check disabled. Local dev/emulator remains optional.
  // Never invent a fake site key or enable debug tokens in production builds.
  appCheckInstance = globalThis.__lifecareAppCheckInstance || null;
  if (!appCheckInstance) {
    try {
      const recaptchaEnterpriseSiteKey = resolveAppCheckSiteKey(import.meta.env, {
        requireSiteKey: !import.meta.env.DEV,
      });
      if (recaptchaEnterpriseSiteKey) {
        appCheckInstance = initializeAppCheck(appInstance, {
          provider: new ReCaptchaEnterpriseProvider(recaptchaEnterpriseSiteKey),
          isTokenAutoRefreshEnabled: true,
        });
        globalThis.__lifecareAppCheckInstance = appCheckInstance;
      }
    } catch (error) {
      authInstance = null;
      dbInstance = null;
      appCheckInstance = null;
      firebaseConfigError = toClassifiedError(
        error,
        'app_check',
        'Application verification (App Check) failed to initialize.',
      );
    }
  }
}

export const auth = authInstance;
export const db = dbInstance;
export const appCheck = appCheckInstance;
export const isAppCheckConfigured = Boolean(appCheckInstance);
export { firebaseConfigError };

export async function getAppCheckToken({ forceRefresh = false } = {}) {
  if (!appCheckInstance) {
    return null;
  }
  try {
    const result = await getToken(appCheckInstance, forceRefresh);
    return result?.token || null;
  } catch {
    const error = new Error(
      'Application verification failed. Please refresh the page and try again.',
    );
    error.code = 'app_check_token_failed';
    error.status = 401;
    throw error;
  }
}
