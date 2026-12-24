# LifeCare Development Status & Session Handover

**Project Location:** `C:\Users\asmit\LifeCare`  
**Frontend Directory:** `C:\Users\asmit\LifeCare\frontend`  
**Firebase Project ID:** `lifecare-b546d`

## Completed and Tested (Local Emulators)

- React 19 + Vite 8 + JavaScript frontend setup.
- Singleton/HMR-safe Firebase initialization in `frontend/src/firebase/firebase.js` with development-only connections to local Auth (`127.0.0.1:9099`) and Firestore (`127.0.0.1:8080`) emulators.
- Local Firebase Emulator Suite configuration (`firebase.json`, `.firebaserc`, `firestore.indexes.json`) with Auth (`9099`), Firestore (`8080`), and Emulator UI (`4000`).
- Patient registration, login, logout, and authentication persistence across browser page refreshes (verified against local Auth Emulator).
- Patient profile creation (`LC-<uid>` Patient ID), profile editing (`fullName`, `phoneNumber`), and persistence across reloads (verified against local Firestore Emulator).
- Medical Records component (`frontend/src/components/MedicalRecords.jsx`) and service (`frontend/src/services/medicalRecordsService.js`) with patient-submitted `unverified` records (`submittedByRole: "patient"`, `verificationStatus: "unverified"`).
- Composite Firestore index definition (`firestore.indexes.json`: `medicalRecords` on `patientUid` ASC, `createdAt` DESC) verified with local Firestore queries.
- Firestore security rules (`firestore.rules`) covering both `users/{userId}` and `medicalRecords/{recordId}`:
  - Enforces patient-level read/create isolation (`request.auth.uid`).
  - Blocks client updates and deletes on `medicalRecords` (`allow update, delete: if false;`).
  - Rejects client attempts to spoof `submittedByRole: "doctor"` or `verificationStatus: "verified"`.
- ESLint (`npm.cmd run lint`) and production build (`npm.cmd run build`) passing; production bundle verified free of local emulator endpoints.

## Known Limitations & Technical Debt

- **Large Frontend Bundle Warning:** `npm.cmd run build` emits a non-blocking Rollup/Vite chunk-size warning (~827 KB JS bundle, above the 500 KB threshold) because Firebase SDK modules are currently bundled into a single chunk without code-splitting.
- **Placeholder UI Tabs:** `Upload Reports` and `Doctor Information` sections in `frontend/src/App.jsx` remain UI placeholders.
- **Hardcoded Record Status Label:** `frontend/src/components/MedicalRecords.jsx` currently renders `"Unverified – Patient Submitted"` statically on record cards and will need dynamic status rendering when doctor-verified records are added.
- **Implicit Patient Profile Provisioning:** `onAuthStateChanged` in `frontend/src/App.jsx` automatically ensures a `users/{uid}` patient profile on any sign-in; this will need role-aware gating before introducing doctor accounts.
- **Production Rules/Index Deployment Pending:** Local `firestore.rules` and `firestore.indexes.json` have been verified against the local emulators; production Firebase deployment has not been performed.

## Planned / Unimplemented Features

- Doctor Portal UI and role-based routing (`AuthContext` + `react-router-dom`).
- Doctor authentication and server-side verification (Firebase Auth custom claims via Node.js Cloud Functions + Admin SDK).
- Explicit, revocable, time-limited patient consent grants for doctor access.
- Provider-submitted and verified medical records.
- Backend authorization and PHI access audit logging.
- Medical report file uploads (Firebase Storage + `storage.rules`).

## Quick Start for Local Development (Windows PowerShell)

**Terminal 1 — Firebase Emulators:**
```powershell
cd C:\Users\asmit\LifeCare
firebase.cmd emulators:start --only auth,firestore
```

**Terminal 2 — Vite Frontend:**
```powershell
cd C:\Users\asmit\LifeCare\frontend
npm.cmd run dev
```

Emulator UI is available at `http://127.0.0.1:4000/`.
