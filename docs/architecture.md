# LifeCare — Project Architecture

## 1. Project Overview

LifeCare is a Lifelong Digital Healthcare Record Management System (`lifecare-b546d`) designed to maintain an individual's medical history throughout their lifetime across three strictly separated portals:

1. **Patient Portal (`/dashboard/*`):** Registration, login, profile management (`LC-<uid>`), patient-submitted unverified medical records, verified doctor discovery, scoped time-limited consent grant/revocation, and personal audit history.
2. **Doctor Portal (`/doctor/*`):** Separate registration/login starting in `pending` verification, verification status & resubmission, profile management, read-only access to consented patient records via the backend API, and doctor audit history.
3. **Admin Portal (`/admin/*`):** Privileged doctor verification review (requiring independent external verification method and evidence reference), doctor suspension/rejection, and read-only server audit log inspection.

> **Important:** Local emulator development and verification are complete (`Phase 5A–5H`), but the application is **not deployed to production**. Production launch remains blocked on infrastructure prerequisites listed in Section 8.

## 2. Technology Stack

### Frontend (`frontend/`)
- React 19 + Vite 8 + JavaScript (JSX) + React Router DOM 7
- Firebase JS SDK (`firebase@^13.5.0`, Auth + Firestore; `firebase/app-check` available for production setup)
- Vitest + React Testing Library + ESLint

### Backend (`functions/`)
- Node.js (configured `engines.node: "22"`, local host tested on Node 26)
- Express.js 5 on Firebase Cloud Functions Gen 2 (`onRequest`, `cors: false`, `maxInstances: 10`, `region: "asia-south1"` — aligned with live Firestore `(default)` in Mumbai)
- `firebase-admin@13.10.0` (Auth, Firestore, App Check verifier) & `firebase-functions@6.6.0`
- Node.js built-in test runner (`node --test`), `@firebase/rules-unit-testing`, ESLint

## 3. System Architecture & Security Boundaries

- **Development (`import.meta.env.DEV === true`):** `frontend/src/firebase/firebase.js` connects to local Auth (`127.0.0.1:9099`) and Firestore (`127.0.0.1:8080`) emulators; `frontend/src/services/apiClient.js` defaults to `http://127.0.0.1:5001/lifecare-b546d/asia-south1/api` (unless `VITE_USE_FIREBASE_EMULATORS=false`).
- **Production Builds (`import.meta.env.DEV === false`):** Vite strips all loopback emulator endpoints from `frontend/dist/`; API calls require `VITE_API_BASE_URL` and fail closed (`503 api_unconfigured`) when unset, and missing `VITE_FIREBASE_*` or `VITE_RECAPTCHA_ENTERPRISE_SITE_KEY` fails closed to `<ConfigErrorScreen />`.
- **Direct Client-to-Firestore Access:** Strictly limited to patient-owned `users/{uid}`, patient-owned `medicalRecords/{recordId}`, doctor self-read `doctors/{uid}`, patient self-read `patientConsents/{consentId}`, and verified-only `doctorDirectory/{doctorUid}`. Doctors can **never** read `medicalRecords` or `patientConsents` directly via the client SDK.
- **Trusted Backend API (`functions/src/app.js`):**
  - Security headers (`X-Content-Type-Options`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'`, `Cache-Control: no-store`) set before `cors()` and `express.json({ limit: '32kb' })`.
  - Environment-aware CORS (`functions/src/lib/cors.js`): exact **`https://` origins only** in production via `ALLOWED_ORIGINS` (no wildcards, no HTTP, no paths/query/credentials); loopback HTTP origins permitted only in local emulator/dev/test mode.
  - Hosted-cloud vs. local-dev guard (`functions/src/lib/env.js`): deployed cloud markers (`K_CONFIGURATION`, `GAE_ENV`, or `K_SERVICE`/`K_REVISION`/`FUNCTION_TARGET` without `FUNCTIONS_EMULATOR="true"`) defeat any accidentally leaked `NODE_ENV=development` across CORS, App Check, and email verification simultaneously.
  - Firebase App Check (`functions/src/middleware/appCheck.js` + `frontend/src/firebase/firebase.js`): frontend integrates `firebase/app-check` (`ReCaptchaEnterpriseProvider` via `VITE_RECAPTCHA_ENTERPRISE_SITE_KEY`; debug tokens strictly dev-only) and attaches `X-Firebase-AppCheck` in `apiClient.js` (retries once on `app_check_invalid`; never signs out valid Auth sessions on App Check errors). Backend stays fail-closed by default outside local dev/emulator/test (`/health` exempt).
  - Authentication (`functions/src/middleware/auth.js`): `auth.verifyIdToken(token, true)` checks signature, expiry, revocation, and disabled status.
  - Email Verification (`createRequireEmailVerified`): fail-closed (`403 email_not_verified`) in production by default for doctor registration/resubmission, `PATCH /doctors/me`, consent grant, doctor PHI reads, and all `/admin/*` endpoints (consent **revocation** stays allowed for patient safety). `rejected`/`suspended` doctors cannot edit profile fields (`403 profile_update_forbidden`). Portals display `<EmailVerificationBanner />` with resend and reload/token refresh actions.
  - Rate Limiting (`functions/src/middleware/rateLimit.js`): `functions/index.js` wires `createFirestoreRateLimitStore` (atomic Firestore transactions, SHA-256 hashed bucket IDs in server-only `rateLimits/{bucketId}`, `expireAt` TTL Timestamp, `HTTP 429` + `Retry-After`, fail-closed `503` on outage) across **all** authenticated routes (including `GET /doctors/verified`, `GET /doctors/me`, `PATCH /doctors/me`, `GET /consents/patient`, and `GET /audit/me`). Cloud Armor / API Gateway edge protection remains recommended for high-volume unauthenticated DDoS.
  - Fenced Admin Gate (`createRequireActiveAdmin`): requires `role === "admin"`, `admins/{uid}.status === "active"`, **and** matching fencing token (`decoded.adminGen === admins/{uid}.activeGeneration`).
  - Post-commit Auth sync reconciliation: `registerDoctor`, `resubmitDoctorVerification`, and `decideDoctorVerification` flag `claimSyncPending`/`tokenRevokePending`/`reconciliationRequired`, emit non-PHI `AUTH_CLAIM_SYNC_FAILED` audit events, keep executing `revokeRefreshTokens` on reject/suspend even if claim sync fails, and return `503` (pending `registerDoctor` retries self-heal claim sync without duplicating audit rows).
  - Deduplicated 401 Session Handling (`apiClient.js` + `AuthContext.jsx`): simultaneous `401` responses (including `auth/id-token-revoked`) collapse to one `signOut`, stale `401`s from previous accounts are ignored, and `403` or App Check errors never sign out the user.

## 4. Database Architecture (Cloud Firestore)

| Collection | Client Access | Purpose |
|---|---|---|
| `users/{uid}` | Owner patient read/create/update (no delete; patient role only) | `patientId` (`LC-<uid>`), `fullName`, `phoneNumber` |
| `medicalRecords/{recordId}` | Owner patient read/create (strict schema, 6 categories, `YYYY-MM-DD`, `unverified`; no update/delete) | Patient-submitted medical history; doctor reads exclusively via backend |
| `doctors/{doctorUid}` | Owner doctor read only; server-only writes | Verification status, self-reported metadata, independent verification evidence |
| `doctorDirectory/{doctorUid}` | Auth read where `status == 'verified'`; server-only writes | Minimal non-PII public projection (no email/phone) |
| `doctorVerificationRequests/{requestId}` | Server-only (`allow read, write: if false`) | Verification submission & review history |
| `patientConsents/{consentId}` | Owner patient read only; server-only writes | Explicit scopes (`categories` or `records` only), max 365-day expiry, revocable |
| `admins/{adminUid}` | Server-only (`allow read, write: if false`) | `status`, `operationId`, `generation`, `activeGeneration`, `lock`, reconciliation flags |
| `auditLogs/{eventId}` | Server-only append-only (`allow read, write: if false`) | Non-PHI security & lifecycle audit trail |
| `rateLimits/{bucketId}` | Server-only (`allow read, write: if false`) | SHA-256 hashed rate-limit counters with `expireAt` TTL Timestamp |

### Composite Indexes (`firestore.indexes.json`)
- `medicalRecords`: `(patientUid ASC, createdAt DESC)` and `(patientUid ASC, category ASC, createdAt DESC)`
- `doctorDirectory`: `(status ASC, fullName ASC)`
- `doctors`: `(status ASC, createdAt DESC)`
- `patientConsents`: `(patientUid ASC, createdAt DESC)`, `(doctorUid ASC, status ASC)`, and `(doctorUid ASC, status ASC, createdAt DESC)`
- `auditLogs`: `(eventType ASC, timestamp DESC)`, `(doctorUid ASC, timestamp DESC)`, and `(patientUid ASC, timestamp DESC)`
- Declarative TTL (`fieldOverrides`): `rateLimits.expireAt` (`ttl: true`, `indexes: []`) — declared locally in `firestore.indexes.json` (**NOT** deployed or enabled in production `lifecare-b546d` yet)

### Server-Side Cursor Pagination (`functions/src/lib/pagination.js`)
Bounded (`limit` 1..100) document-ID cursor pagination via `startAfter(cursorSnap)` (with server-side ownership and filter validation; rejects invalid/cross-tenant/cross-filter cursors with `400 invalid_cursor`) is enforced on `/admin/verification-requests`, `/admin/audit-logs`, `/audit/me`, `/consents/patient`, `/doctors/verified` (bounded scan ordered by `fullName asc`), `/doctor/patients` (bounded scan skipping expired/missing consents so intermediate pages are not empty), and `/doctor/patients/:patientUid/records` (`categories` indexed query and `records` globally sorted `createdAt desc`). Patient direct SDK `getMedicalRecordsPage` enforces `startAfter` + `limit(pageSize + 1)` (max `100`) with `"Load More"` UI controls across all portals.

## 5. Out-of-Band Administrator Lifecycle (`functions/scripts/bootstrapAdmin.js`)

- Excluded from Cloud Functions deploy bundle via `firebase.json` (`"scripts"` ignored).
- Distributed per-UID Firestore lock (`admins/{uid}.lock`), monotonic `generation`, fencing token (`adminGen` / `activeGeneration`), live post-lock Auth claim re-read, and rollback stripping `role: "admin"` and `adminGen`.
- **Residual limitation:** Firebase Auth and Cloud Firestore do not share a transaction; a delayed Auth RPC after manual lock override can still write a stale Auth claim, though the fencing token prevents it from authorizing `/admin/*` even after a future re-grant.

## 6. Key Documentation
- [ADMIN_AND_VERIFICATION_RUNBOOK.md](ADMIN_AND_VERIFICATION_RUNBOOK.md) — Admin bootstrap, revoke, fencing migration, lock recovery, email verification, App Check, CORS, and manual verification SOP.
- [PHASE_5_SECURITY_AND_TESTING_REPORT.md](PHASE_5_SECURITY_AND_TESTING_REPORT.md) — Phase 5A–5G security audit and validation report.
- [PHASE_5H_REMAINING_WORK_REPORT.md](PHASE_5H_REMAINING_WORK_REPORT.md) — Phase 5H hardening, technical debt, dependency audit, and infrastructure assessment.

## 7. Local Development (Windows PowerShell)

```powershell
# Terminal 1 — Local Firebase Emulators (Auth, Firestore, Functions)
firebase.cmd emulators:start --only auth,firestore,functions --project lifecare-b546d

# Terminal 2 — Seed synthetic local emulator accounts (loopback-guarded)
$env:FIREBASE_AUTH_EMULATOR_HOST='127.0.0.1:9099'
$env:FIRESTORE_EMULATOR_HOST='127.0.0.1:8080'
node functions/scripts/seedEmulator.js

# Terminal 3 — Vite frontend
npm.cmd --prefix frontend run dev -- --host 127.0.0.1 --port 5173 --strictPort
```

## 8. Production-Readiness Blockers (Pending Infrastructure)
1. **Firebase Blaze plan** with budget alerts (required for Cloud Functions Gen 2 deployment and private Cloud Storage).
2. **Private Cloud Storage** (`storage.rules`) for encrypted doctor license uploads & patient report uploads.
3. **External regulatory verification registry** integration (current doctor credentials are self-reported metadata verified manually by admins).
4. **Production Firebase App Check site key** (`VITE_RECAPTCHA_ENTERPRISE_SITE_KEY` registered in Firebase App Check console — frontend integration is ready, key provisioning remains external).
5. **Edge DDoS rate limiting & Firestore TTL policy** (Firestore transactional rate-limit store is active across all authenticated routes; enable TTL policy on `rateLimits.expireAt` and add Cloud Armor / API Gateway for unauthenticated DDoS).
6. **Production `ALLOWED_ORIGINS`** (`https://` exact origins only) and real SMTP email verification delivery/templates.
7. **Dependency & runtime alignment:** Planned breaking upgrade from `firebase-admin@13.10.0` / `firebase-functions@6.6.0` (resolving transitive `uuid <11.1.1`), Node 22 parity, and JDK `>= 25` for `firebase-tools@16`.
