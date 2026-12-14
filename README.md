# LifeCare

LifeCare is a personal digital healthcare record management web application designed to help patients organize their profile information and maintain a centralized history of medical records.

## Project Overview

The current LifeCare frontend provides patient registration, authentication, personal profile management with a persistent Patient ID, and patient-submitted medical record tracking backed by Firebase Authentication and Cloud Firestore.

## Technologies Used

- **Frontend:** React 19, Vite 8, JavaScript (JSX), CSS
- **Authentication:** Firebase Authentication (Email/Password)
- **Database:** Cloud Firestore
- **Tooling:** ESLint

## Implemented Functionality

### Authentication
- Email and password account registration and login (`createUserWithEmailAndPassword`, `signInWithEmailAndPassword`).
- Session state tracking via `onAuthStateChanged`.
- User logout via `signOut`.
- Form validation and user-friendly authentication error messages.

### Patient Profile Management
- Automatic Patient ID generation (`LC-{uid}`) on first sign-in or registration using a Firestore transaction on the `users/{uid}` document.
- Profile viewing and editing for `fullName` and `phoneNumber` with client-side validation and Firestore persistence.

### Medical Records
- Dedicated **Medical Records** dashboard section (`MedicalRecords` component).
- Automatic loading of the signed-in patient's medical records when authenticated, and automatic state clearing on sign-out.
- **+ Add Record** form supporting record title, category (`Laboratory Report`, `Prescription`, `Radiology & Scans`, `Consultation`, `Vaccination`, `Other`), doctor name, hospital name, visit date, and diagnosis/notes.
- Responsive card-based record list with loading states, error alerts, and empty-state feedback.

## Firestore Integration

- **Project ID:** `lifecare-b546d`
- **`users` collection:** Stores patient profile documents keyed by the authenticated user's UID (`patientId`, `fullName`, `phoneNumber`).
- **`medicalRecords` collection:** Stores patient-submitted medical records with:
  - `patientUid`: Authenticated user's UID
  - `submittedByUid`: Authenticated user's UID
  - `submittedByRole`: `'patient'`
  - `verificationStatus`: `'unverified'`
  - `createdAt`: Firestore `serverTimestamp()`
- Records are queried per authenticated user (`where('patientUid', '==', user.uid)`) ordered by `createdAt` descending.
- **Composite Index Note:** Because the `medicalRecords` query filters by `patientUid` and orders by `createdAt` descending, Cloud Firestore may require a composite index (`patientUid` Ascending, `createdAt` Descending). If it has not been created yet, Firestore will log a `failed-precondition` error in the browser console with a direct link to create the index in Firebase Console.

## Current Verification Limitations

- All records submitted through the current interface are strictly marked as `submittedByRole: 'patient'` and `verificationStatus: 'unverified'`.
- Every record card displays `Unverified – Patient Submitted`.
- Patient-submitted records cannot be marked as verified from the client application.

## Getting Started Locally

### Prerequisites
- Node.js (LTS recommended) and npm

### Install Dependencies
```bash
cd frontend
npm install
```

### Start the Frontend Development Server
```bash
cd frontend
npm run dev
```

On Windows PowerShell, you can use `npm.cmd`:
```powershell
cd frontend
npm.cmd run dev
```

### Lint and Production Build
```bash
cd frontend
npm run lint
npm run build
```

## Current Project Limitations

- **Placeholder Dashboard Sections:** **Upload Reports** and **Doctor Information** are currently UI placeholders only.
- **Not Yet Implemented:**
  - Doctor authentication and doctor portals
  - Hospital accounts
  - Provider-submitted or verified medical records
  - Medical report file uploads (no Firebase Storage upload integration yet)
  - Parent/child account management or patient record-sharing authorization
- **Local Rules File vs. Published Rules:** The local `firestore.rules` file in the repository currently defines rules only for `users/{userId}`, while `medicalRecords` rules are managed as published in Firebase Console.
- **Live End-to-End Verification:** Automated linting and production builds pass, while live Firebase registration/login, Firestore record persistence, composite index verification, and multi-user isolation testing remain to be verified interactively against Firebase.
