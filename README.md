# LifeCare

LifeCare is a lifelong digital healthcare record management web application designed to help patients organize their profile information and maintain a centralized history of medical records.

## Project Overview

The current LifeCare application provides a Patient Portal supporting account registration and login, personal profile management with a persistent Patient ID, and patient-submitted medical record tracking backed by Firebase Authentication and Cloud Firestore.

## Technology Stack

- **Frontend:** React 19, Vite 8, JavaScript (JSX), CSS
- **Authentication:** Firebase Authentication (Email/Password)
- **Database:** Cloud Firestore
- **Local Development Tools:** Firebase Local Emulator Suite (Auth & Firestore), ESLint

## Implemented Features

### Patient Registration and Login
- Email and password registration and login (`createUserWithEmailAndPassword`, `signInWithEmailAndPassword`).
- Persistent authentication state via `onAuthStateChanged` and logout via `signOut`.
- Client-side validation and user-friendly authentication error handling.

### Patient Profile and Patient ID
- Automatic Patient ID generation (`LC-<uid>`) in `users/{uid}` on first sign-in or registration using a Firestore transaction.
- Profile viewing and editing for `fullName` and `phoneNumber` with client-side validation and Firestore rules enforcement.

### Patient Medical-Record Submission, Listing, and Persistence
- **Medical Records** dashboard section (`MedicalRecords` component and `medicalRecordsService.js`).
- **+ Add Record** form supporting record title, category (`Laboratory Report`, `Prescription`, `Radiology & Scans`, `Consultation`, `Vaccination`, `Other`), doctor name, hospital name, visit date, and diagnosis/notes.
- Automatic loading of the signed-in patient's records (`where('patientUid', '==', user.uid)` ordered by `createdAt` descending), clearing on sign-out, and persistence across page reloads.

### Patient-Level Data Isolation
- Firestore Security Rules (`firestore.rules`) isolate `users/{userId}` and `medicalRecords/{recordId}` by authenticated `request.auth.uid`.
- Patients can read and create only their own records; updating or deleting submitted medical records is disabled (`allow update, delete: if false;`).

## Verification Limitations

- All records submitted through the current Patient Portal are strictly marked `submittedByRole: 'patient'` and `verificationStatus: 'unverified'` (`Unverified – Patient Submitted`).
- Patients cannot mark records as verified, and doctor/provider record verification is not yet implemented.

## Local Development Setup (Windows PowerShell)

### Prerequisites
- Node.js (LTS recommended) and npm
- Firebase CLI (`firebase-tools`) and Java JDK (required by the local Firestore Emulator)

### 1. Install Frontend Dependencies
```powershell
cd C:\Users\asmit\LifeCare\frontend
npm.cmd install
```

### 2. Local Firebase Emulator Setup
Local emulator settings are defined in `firebase.json`, `.firebaserc`, `firestore.rules`, and `firestore.indexes.json`:
- **Auth Emulator:** `127.0.0.1:9099`
- **Firestore Emulator:** `127.0.0.1:8080`
- **Emulator UI:** `http://127.0.0.1:4000/`

In development mode (`import.meta.env.DEV`), `frontend/src/firebase/firebase.js` connects exclusively to the local Auth and Firestore emulators. **Emulator data is completely local and separate from production Firebase**—test accounts and records created while running `npm.cmd run dev` never touch production Firebase users or Firestore data. Production builds (`npm.cmd run build`) do not include emulator connections.

### 3. Start Emulators and Frontend in Separate Terminals

**Terminal 1 — Start Firebase Emulators (from project root):**
```powershell
cd C:\Users\asmit\LifeCare
firebase.cmd emulators:start --only auth,firestore
```

**Terminal 2 — Start Vite Development Server (from `frontend`):**
```powershell
cd C:\Users\asmit\LifeCare\frontend
npm.cmd run dev
```

Open the local Vite URL printed in Terminal 2 to use the app, and open `http://127.0.0.1:4000/` to inspect local Auth users and Firestore documents.

### 4. Lint and Production Build
```powershell
cd C:\Users\asmit\LifeCare\frontend
npm.cmd run lint
npm.cmd run build
```

> Note: Do not use `npm.cmd run preview` to test local emulator behavior—`vite preview` serves the production build, which does not connect to local emulators.

## Planned Features (Not Yet Implemented)

- Doctor Portal and doctor authentication/verification workflows
- Provider-submitted and clinically verified medical records
- Explicit, revocable patient consent and time-limited record-sharing grants
- Secure backend authorization (Node.js Cloud Functions + Firebase Admin SDK) and PHI access audit logs
- Medical report file uploads (`Upload Reports` is currently a UI placeholder)
- Connected doctor directory (`Doctor Information` is currently a UI placeholder)
