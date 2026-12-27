# LifeCare Development Status & Session Handover

**Project Location:** `C:\Users\asmit\LifeCare`  
**Firebase Project ID:** `lifecare-b546d`  
**Last Committed Checkpoint:** `c6265cc` (`feat: implement Phase 4 doctor portal and secure access`)  
**Working Tree Status:** Phase 5A–5H security hardening, tests, and documentation are applied locally and **uncommitted** (no Git commit, push, deploy, or billing upgrade performed).

## Completed & Verified Locally (Phases 1–5H)

- **Patient, Doctor, and Admin Portals:** Separate routes, role guards (`ProtectedRoute`, `RoleRoute`, `PublicRoute`), lazy-loaded Doctor/Admin routes, account-switch isolation, and request-version/mount guards on async pages.
- **Trusted Backend API (`functions/`):** Express 5 Cloud Functions Gen 2 backend mediating doctor registration/resubmission, admin verification decisions, patient consent grant/revocation, scoped medical record reads, and audit logs.
- **Security Hardening (Phase 5A–5H):**
  - Admin fencing-token authorization (`adminGen` claim matched against `admins/{uid}.activeGeneration`) on top of fail-closed `admins/{uid}.status === "active"` and per-UID Firestore locking.
  - Live Auth claim re-read after lock acquisition, rollback stripping `role: "admin"` and `adminGen`, doctor `ROLE_CONFLICT` guard, and strict CLI flag parsing in `bootstrapAdmin.js`.
  - Fixed Firestore read-before-write transaction ordering bug in `adminService.decideDoctorVerification` (caught by live emulator E2E).
  - Deduplicated API HTTP `401` session handling in `apiClient.js` and `AuthContext.jsx` (ignores stale `401`s from previous accounts; never signs out on `403`).
  - Fail-closed `getIdTokenResult()` handling and safe doctor registration failure flow in `AuthContext.jsx`.
  - Server-side cursor pagination (`limit` 1..100, `startAfter(cursorSnap)`, cross-tenant/cross-filter cursor rejection) across admin verification requests, admin audit logs, `/audit/me`, `/consents/patient`, `/doctor/patients`, and `/doctor/patients/:patientUid/records` (+ `limit(100)` cap on patient direct SDK reads and `"Load More"` UI controls).
  - Fail-closed server-side email verification middleware (`REQUIRE_EMAIL_VERIFICATION`, default `true` in production; consent revocation stays allowed).
  - Fail-closed Firebase App Check middleware contract (`REQUIRE_APP_CHECK`, default `true` in production; `/health` exempt; non-blocking in local emulator/dev/test).
  - Injectable rate-limiting middleware contract (`HTTP 429` + `Retry-After`, fail-closed `503` on store outage; no fake production in-memory limiter).
  - Exact **`https://`-only** production `ALLOWED_ORIGINS` validation (no wildcards, HTTP, paths, query strings, or credentials).
  - Strict `firestore.rules` (patient role-claim separation, 6-category allowlist, `YYYY-MM-DD` regex, non-whitespace title, server-only `admins`/`auditLogs`/`doctorVerificationRequests`, doctor blocked from direct `medicalRecords`/`patientConsents` reads).
  - Updated `frontend/index.html` title to `LifeCare — Secure Medical Records`; `firebase.json` excludes `scripts/` from deploy bundles.
  - Production build verified clean of loopback emulator endpoints and secrets.

## Known Limitations & Pending Production Requirements

- **Not Deployed / Not Production-Ready Yet:** Local tests and emulators pass (`PASS WITH CONDITIONS`), but production launch requires external infrastructure.
- **Residual Auth/Firestore TOCTOU:** Auth custom claims and Firestore do not share a transaction; manual lock override can still leave a stale Auth claim briefly, though `adminGen`/`activeGeneration` fencing prevents unauthorized `/admin/*` access even after re-grant.
- **Blaze Plan Features Deferred:** Cloud Functions Gen 2 deployment, private Cloud Storage (`storage.rules`) for doctor license & patient report uploads, external medical registry integration.
- **Production Edge Protections Deferred:** Distributed rate limiting (Cloud Armor / API Gateway / Redis), Firebase App Check provider registration (reCAPTCHA Enterprise + frontend `initializeAppCheck`), `ALLOWED_ORIGINS` (`https://`), and real email verification UX/delivery.
- **Dependency Advisory:** `functions/` carries 9 moderate transitive advisories via `uuid <11.1.1` (`firebase-admin@13.10.0`); remediation requires breaking `firebase-admin@14.7.0` (incompatible with `firebase-functions@6.6.0` peerDeps). `frontend/` has `0` production vulnerabilities.
- **Toolchain Warnings:** Vite single-chunk warning (~961 kB main bundle), `firebase-tools` Java `< 25` warning, Node `22` engine vs. host Node `26.15.0`.
- **Minor UI/Feature Items:** Patient `Upload Reports`, `Doctor Information` dashboard card copy, and pagination button for patients with >100 direct-SDK records remain future enhancements.

## Reports & Runbooks
- `docs/PHASE_5_SECURITY_AND_TESTING_REPORT.md`
- `docs/PHASE_5H_REMAINING_WORK_REPORT.md`
- `docs/ADMIN_AND_VERIFICATION_RUNBOOK.md`
- `docs/architecture.md`

## Quick Start for Local Development (Windows PowerShell)

```powershell
# Terminal 1 — Firebase Emulators
firebase.cmd emulators:start --only auth,firestore,functions --project lifecare-b546d

# Terminal 2 — Seed synthetic local emulator accounts
$env:FIREBASE_AUTH_EMULATOR_HOST='127.0.0.1:9099'
$env:FIRESTORE_EMULATOR_HOST='127.0.0.1:8080'
node functions/scripts/seedEmulator.js

# Terminal 3 — Vite Frontend
npm.cmd --prefix frontend run dev -- --host 127.0.0.1 --port 5173 --strictPort
```

Emulator UI is available at `http://127.0.0.1:4000/`.
