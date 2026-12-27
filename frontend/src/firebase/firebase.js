import { getApp, getApps, initializeApp } from "firebase/app";
import {
  getToken,
  initializeAppCheck,
  ReCaptchaEnterpriseProvider,
} from "firebase/app-check";
import { getAuth, connectAuthEmulator } from "firebase/auth";
import { getFirestore, connectFirestoreEmulator } from "firebase/firestore";

// Firebase configuration
const firebaseConfig = {
  apiKey: "AIzaSyCCTA2UDqyoMo7Bk1YcTPBNyco1x7vWAJ4",
  authDomain: "lifecare-b546d.firebaseapp.com",
  projectId: "lifecare-b546d",
  storageBucket: "lifecare-b546d.firebasestorage.app",
  messagingSenderId: "585872778176",
  appId: "1:585872778176:web:a028710bd01f8b70685e25",
  measurementId: "G-7V2ZJ3WMVS",
};

// Initialize Firebase only once (safe across Vite HMR reloads)
const app = getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);

// Initialize Authentication and Firestore
export const auth = getAuth(app);
export const db = getFirestore(app);

// Optional Firebase App Check (reCAPTCHA Enterprise).
// Never invent a fake site key or enable debug tokens in production builds.
const recaptchaEnterpriseSiteKey = (
  import.meta.env.VITE_RECAPTCHA_ENTERPRISE_SITE_KEY || ""
).trim();

if (import.meta.env.DEV) {
  const debugToken = (import.meta.env.VITE_APP_CHECK_DEBUG_TOKEN || "").trim();
  if (debugToken === "true") {
    globalThis.FIREBASE_APPCHECK_DEBUG_TOKEN = true;
  } else if (debugToken) {
    globalThis.FIREBASE_APPCHECK_DEBUG_TOKEN = debugToken;
  }
}

let appCheckInstance = globalThis.__lifecareAppCheckInstance || null;
if (!appCheckInstance && recaptchaEnterpriseSiteKey) {
  appCheckInstance = initializeAppCheck(app, {
    provider: new ReCaptchaEnterpriseProvider(recaptchaEnterpriseSiteKey),
    isTokenAutoRefreshEnabled: true,
  });
  globalThis.__lifecareAppCheckInstance = appCheckInstance;
}

export const appCheck = appCheckInstance;
export const isAppCheckConfigured = Boolean(appCheckInstance);

export async function getAppCheckToken({ forceRefresh = false } = {}) {
  if (!appCheckInstance) {
    return null;
  }
  try {
    const result = await getToken(appCheckInstance, forceRefresh);
    return result?.token || null;
  } catch {
    const error = new Error(
      "Application verification failed. Please refresh the page and try again.",
    );
    error.code = "app_check_token_failed";
    error.status = 401;
    throw error;
  }
}

// Connect to local emulators during development only
if (import.meta.env.DEV) {
  if (!auth.emulatorConfig) {
    connectAuthEmulator(auth, "http://127.0.0.1:9099");
    console.log("LifeCare: Connected to local Auth Emulator");
  }

  if (!globalThis.__lifecareFirestoreEmulatorConnected) {
    connectFirestoreEmulator(db, "127.0.0.1", 8080);
    globalThis.__lifecareFirestoreEmulatorConnected = true;
    console.log("LifeCare: Connected to local Firestore Emulator");
  }
}
