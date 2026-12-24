# LifeCare – Project Architecture

## 1. Project Overview

LifeCare is a Lifelong Digital Healthcare Record Management System designed to maintain an individual's medical history throughout their lifetime.

The current implementation delivers the **Patient Portal** (patient registration, login, profile management with a Patient ID, and patient-submitted unverified medical records) backed by Firebase Authentication and Cloud Firestore, with full local development support via the Firebase Local Emulator Suite.

## 2. Technology Stack

### Frontend
- React 19
- Vite 8
- JavaScript (JSX)
- CSS

### Backend & Local Development Services
LifeCare currently communicates directly from the React frontend to Firebase services via the Firebase JS SDK. A Node.js Cloud Functions backend is planned for future Doctor Portal workflows and is not yet implemented.

- Firebase Authentication (Email/Password)
- Cloud Firestore
- Firebase JavaScript SDK (`v13.5.0`)
- Firebase Local Emulator Suite (`auth` on `127.0.0.1:9099`, `firestore` on `127.0.0.1:8080`, Emulator UI on `127.0.0.1:4000`)

## 3. System Architecture

The application currently follows a client-to-Firebase architecture, with environment-gated local emulator routing during development:

- **Development (`import.meta.env.DEV === true`):** `frontend/src/firebase/firebase.js` initializes the Firebase app once (`getApps()`) and connects `auth` (`127.0.0.1:9099`) and `db` (`127.0.0.1:8080`) using HMR-safe guards. Test data stays strictly in local emulators.
- **Production Builds (`import.meta.env.DEV === false`):** Emulator connection code is excluded from the built bundle (`frontend/dist/`), targeting Firebase project `lifecare-b546d`.

### Current Modules
1. **Authentication & Session Layer (`frontend/src/App.jsx`):** Handles registration, login, logout, validation, error mapping, and `onAuthStateChanged` session restoration.
2. **Patient Profile Management (`frontend/src/App.jsx`):** Runs a Firestore transaction (`ensurePatientProfile`) on `users/{uid}` to generate/preserve `patientId` (`LC-<uid>`) and manage `fullName` and `phoneNumber`.
3. **Medical Records Module (`frontend/src/components/MedicalRecords.jsx`, `frontend/src/services/medicalRecordsService.js`):** Allows signed-in patients to submit unverified medical records and view their history ordered by `createdAt` descending.
4. **Placeholder Dashboard Sections (`frontend/src/App.jsx`):** `Upload Reports` and `Doctor Information` are UI placeholders only.

## 4. Database Architecture (Cloud Firestore)

### Collection: `users`
- **Document ID:** Firebase Auth `uid`
- **Fields:** `patientId` (`LC-<uid>`), `fullName`, `phoneNumber`

### Collection: `medicalRecords`
- **Document ID:** Auto-generated
- **Fields:**
  - `patientUid`: Owner patient's Firebase Auth `uid`
  - `title`: Record title (1–100 chars)
  - `category`: Record category (`<= 50` chars)
  - `doctorName`: Free-text clinician name (`<= 100` chars)
  - `hospitalName`: Free-text facility name (`<= 150` chars)
  - `visitDate`: `YYYY-MM-DD` string (10 chars)
  - `diagnosis`: Diagnosis or notes (`<= 2000` chars)
  - `submittedByUid`: Submitter's `uid`
  - `submittedByRole`: `"patient"`
  - `verificationStatus`: `"unverified"`
  - `createdAt`: Firestore server timestamp (`request.time`)
- **Composite Index (`firestore.indexes.json`):** `medicalRecords` (`patientUid` `ASCENDING`, `createdAt` `DESCENDING`).

## 5. Current Security Baseline (`firestore.rules`)

### `users/{userId}`
- Authenticated ownership required (`request.auth != null && request.auth.uid == userId`).
- Users can read, create (exact allowed keys and `patientId == 'LC-' + request.auth.uid`), and update only `fullName` and `phoneNumber` (with immutable `patientId`).
- Deletion is disabled (`allow delete: if false;`).

### `medicalRecords/{recordId}`
- Patients can read only records where `resource.data.patientUid == request.auth.uid`.
- Patients can create records only with all required keys, `patientUid == request.auth.uid`, `submittedByUid == request.auth.uid`, `submittedByRole == 'patient'`, `verificationStatus == 'unverified'`, validated field types/lengths, and `createdAt == request.time`.
- Client updates and deletions are disabled (`allow update, delete: if false;`), preventing patients from altering submitted records or spoofing verified status.

## 6. Planned Architecture Enhancements (Not Yet Implemented)

- **Role Isolation & Routing:** Separate `AuthContext` and client routes (`/patient/*` vs. `/doctor/*`), gating `ensurePatientProfile` so doctor accounts do not create patient profiles.
- **Doctor Verification & Custom Claims:** Server-side doctor credential verification assigning Firebase Auth custom claims via Node.js Cloud Functions + Firebase Admin SDK.
- **Explicit Patient Consent:** Revocable, time-limited `accessGrants` controlling which doctor can view/add/verify specific patient records.
- **Secure Backend Authorization & Audit Logging:** Node.js Cloud Functions mediating doctor PHI reads, verified record creation, patient-record verification, and append-only `auditLogs`.
- **File Uploads & Bundle Optimization:** Firebase Storage (`storage.rules`) for `Upload Reports` and Vite code-splitting to address the ~827 KB single-chunk bundle warning.
