import { getApp, getApps, initializeApp } from "firebase/app";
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
