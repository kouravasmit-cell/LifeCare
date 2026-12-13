import { initializeApp } from "firebase/app";
import { getAuth } from "firebase/auth";
import { getFirestore } from "firebase/firestore";

// For Firebase JS SDK v7.20.0 and later, measurementId is optional
const firebaseConfig = {
  apiKey: "AIzaSyCCTA2UDqyoMo7Bk1YcTPBNyco1x7vWAJ4",
  authDomain: "lifecare-b546d.firebaseapp.com",
  projectId: "lifecare-b546d",
  storageBucket: "lifecare-b546d.firebasestorage.app",
  messagingSenderId: "585872778176",
  appId: "1:585872778176:web:a028710bd01f8b70685e25",
  measurementId: "G-7V2ZJ3WMVS",
};

const app = initializeApp(firebaseConfig);

export const auth = getAuth(app);
export const db = getFirestore(app);
