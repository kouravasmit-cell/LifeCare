# LifeCare

LifeCare is a lifelong digital healthcare record management web application supporting three strictly separated portals (**Patient**, **Doctor**, and **Admin**) backed by Firebase Authentication, Cloud Firestore, and a trusted Express 5 Cloud Functions Gen 2 API.

> **Deployment Status:** **NOT deployed to production** (and no isolated staging project exists yet). Local implementation, security hardening, and verification through Phase 7 P7-2 are complete; external infrastructure, compliance, and live CI rerun prerequisites remain blocked. See [docs/PHASE_7_DEPLOYMENT_READINESS_AUDIT.md](docs/PHASE_7_DEPLOYMENT_READINESS_AUDIT.md) and [docs/PHASE_7_P2_IMPLEMENTATION_REPORT.md](docs/PHASE_7_P2_IMPLEMENTATION_REPORT.md).

## Technology Stack

- **Frontend (`frontend/`):** React 19, Vite 8 (code-split chunks, zero `>500 kB` warnings), React Router DOM 7, Firebase JS SDK (`firebase@^13.5.0`, Auth, Firestore, App Check via reCAPTCHA Enterprise), Vitest, React Testing Library, ESLint
- **Backend (`functions/`):** Node.js `22` LTS (`engines.node: "22"`), Express 5 on Cloud Functions Gen 2 (`region: "asia-south1"` — aligned with live Firestore `(default)` in Mumbai, `cors: false`, `maxInstances: 10`), `firebase-admin@13.10.0`, `firebase-functions@6.6.0`, standalone ESLint (`^10.15.0`), Node built-in test runner, `@firebase/rules-unit-testing`
- **Security & CI Tooling:** `.github/workflows/ci.yml` (Node `22`, Temurin JDK `25`, pinned `firebase-tools@15.39.0`, read-only permissions, SHA-pinned actions), `scripts/preflight.js`, `scripts/bundle-scan.js`, `scripts/secret-scan.js`

## Implemented Features (Phases 1–7 P7-2)

- **Patient Portal (`/dashboard/*`):** Email/password auth, persistent Patient ID (`LC-<uid>`), profile management, patient-submitted unverified medical records (strict 6-category schema, `YYYY-MM-DD`, cursor pagination), verified doctor directory, scoped time-limited consent grant/revocation (`categories` or `records` only, max 365 days), and personal audit history.
- **Doctor Portal (`/doctor/*`):** Separate auth/registration starting in `pending` verification, self-reported metadata submission/resubmission, read-only consented patient & record access strictly through the backend API, and doctor audit history.
- **Admin Portal (`/admin/*`):** Fail-closed administrator gate (`role === "admin"`, `admins/{uid}.status === "active"`, and `adminGen`/`activeGeneration` fencing), verification review requiring external method + evidence reference, suspension/rejection with token revocation, idempotent Auth claim sync recovery (`POST /admin/doctors/:doctorUid/sync-auth`), and non-PHI audit logs.
- **Security Controls:** Fail-closed App Check (frontend non-dev `<ConfigErrorScreen />` + backend `REQUIRE_APP_CHECK=true`), server-side email verification (`REQUIRE_EMAIL_VERIFICATION=true`; consent revocation stays allowed), exact `https://`-only production CORS, transactional Firestore distributed rate limiting (`rateLimits/{sha256(key)}`), strict `firestore.rules` (default-deny; doctors blocked from direct `medicalRecords`/`patientConsents` reads; server-only `admins`/`auditLogs`/`doctorVerificationRequests`/`rateLimits`), and out-of-band `functions/scripts/bootstrapAdmin.js`.

## Known Scope Limitations & External Blockers

- Patient medical records are self-submitted metadata (`unverified`); doctor credential file uploads (`storage.rules` / private Cloud Storage) and automated medical council registry API integration are deferred.
- External blockers before production launch: isolated staging project, Blaze billing & budget alerts, least-privilege IAM, custom domains/HTTPS/CORS `ALLOWED_ORIGINS`, Hosting CSP exact API origin, reCAPTCHA Enterprise App Check keys, custom SMTP (SPF/DKIM/DMARC + Auth templates), Cloud Armor / API Gateway, live Firestore deployment (`9` missing composite indexes, `DELETE_PROTECTION`, `PITR`, daily GCS backups, `rateLimits.expireAt` TTL — declared locally only, **not** enabled live), Cloud Monitoring alerts, legal/privacy compliance review, and live canary smoke tests.
- Tracked dependency advisory: `functions/` carries **`8–9` moderate** transitive advisories (`uuid <11.1.1`, `GHSA-w5hq-g745-h8pq`), peer-blocked on `firebase-functions@6.6.0` (`frontend/` has `0` production advisories).

## Latest Local Verification (Phase 7 P7-2E)

- Frontend: `110/110` tests (`7` files), lint clean, smoke build `805ms` (zero `>500 kB` warnings), `bundle-scan` `22` files / `0` findings, `npm audit --omit=dev` `0` vulnerabilities
- Backend: clean `npm ci --prefix functions`, standalone lint clean, `58/58` tests (`11` suites), `npm audit --omit=dev` `8` moderate (earlier same-session run: `9` moderate)
- Rules & Tooling: Firestore Rules Emulator `15/15`, `preflight.test.js` `11/11`, `secret-scan` `339` files / `0` hits, `firestore.indexes.json` validated (`10` indexes, `1` `fieldOverrides` TTL declaration — local only), JSON validation `5/5`, `git diff --check` exit `0`
- **Pending live rerun:** GitHub Actions run `52311028223` on `f445311` failed at `Backend` `Lint backend` (fixed locally in P7-2A; awaits commit/push for live CI confirmation).

## Local Development Setup (Windows PowerShell)

```powershell
# Terminal 1 — Start Firebase Emulators (Auth, Firestore, Functions)
firebase.cmd emulators:start --only auth,firestore,functions --project lifecare-b546d

# Terminal 2 — Seed synthetic local emulator accounts (loopback-guarded)
$env:FIREBASE_AUTH_EMULATOR_HOST='127.0.0.1:9099'
$env:FIRESTORE_EMULATOR_HOST='127.0.0.1:8080'
node functions/scripts/seedEmulator.js

# Terminal 3 — Start Vite Development Server
npm.cmd --prefix frontend run dev -- --host 127.0.0.1 --port 5173 --strictPort
```

Emulator UI: `http://127.0.0.1:4000/`. Development mode connects exclusively to local emulators; non-dev builds strip emulator URLs and fail closed if required `VITE_FIREBASE_*` or `VITE_RECAPTCHA_ENTERPRISE_SITE_KEY` variables are missing.

## Key Documentation

- [docs/PHASE_7_DEPLOYMENT_READINESS_AUDIT.md](docs/PHASE_7_DEPLOYMENT_READINESS_AUDIT.md)
- [docs/PHASE_7_P2_IMPLEMENTATION_REPORT.md](docs/PHASE_7_P2_IMPLEMENTATION_REPORT.md)
- [docs/PRODUCTION_READINESS_CHECKLIST.md](docs/PRODUCTION_READINESS_CHECKLIST.md)
- [docs/DEPLOYMENT_RUNBOOK.md](docs/DEPLOYMENT_RUNBOOK.md)
- [docs/STAGING_SETUP_GUIDE.md](docs/STAGING_SETUP_GUIDE.md)
- [docs/CI_CD_GUIDE.md](docs/CI_CD_GUIDE.md)
- [docs/OPERATIONS_AND_ROLLBACK.md](docs/OPERATIONS_AND_ROLLBACK.md)
- [docs/ADMIN_AND_VERIFICATION_RUNBOOK.md](docs/ADMIN_AND_VERIFICATION_RUNBOOK.md)
- [docs/architecture.md](docs/architecture.md)
- [LIFECARE_DEVELOPMENT_STATUS.md](LIFECARE_DEVELOPMENT_STATUS.md)
