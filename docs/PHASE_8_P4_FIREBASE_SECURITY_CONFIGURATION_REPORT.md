# LifeCare — Phase 8, P8-4: Firebase Security Configuration Report

**Project:** LifeCare (`C:\Users\asmit\LifeCare`)
**Baseline Commit:** `54ec1c47b12ec0acaf5f45b08a4df7ce8f41d26e`
**Date:** `2026-12-29`
**Status:** **Prepared / Verified locally (rules & declarative config only — NO live Firestore/App Check changes applied)**

---

## 1. App Check Configuration (Staging vs. Production)

- **Separate keys required:** Provision two completely independent **reCAPTCHA Enterprise** website keys (one inside `<STAGING_PROJECT_ID>`, one inside `lifecare-b546d`), each restricted strictly to its exact HTTPS hostname(s).
- **Client enforcement (implemented locally):** `frontend/src/firebase/firebaseConfig.js` (`resolveAppCheckSiteKey(..., { requireSiteKey: !import.meta.env.DEV })`) fails closed to `ConfigErrorScreen` (`category: 'app_check'`) if `VITE_RECAPTCHA_ENTERPRISE_SITE_KEY` is missing in non-dev builds.
- **Server enforcement (implemented locally):** `functions/src/lib/env.js` defaults `isAppCheckRequired()` to `true` in hosted cloud environments; `scripts/preflight.js` hard-requires explicit `REQUIRE_APP_CHECK=true` and rejects `VITE_APP_CHECK_DEBUG_TOKEN`.
- **Rollout sequence on staging (P8-7):**
  1. Enable `recaptchaenterprise.googleapis.com` & `firebaseappcheck.googleapis.com` on staging.
  2. Register staging web app in App Check using staging reCAPTCHA Enterprise key.
  3. Set staging `VITE_RECAPTCHA_ENTERPRISE_SITE_KEY` in untracked `frontend/.env.staging`.
  4. Verify live browser mints valid `X-Firebase-AppCheck` tokens (no CSP violations) and unauthenticated/missing-token `curl` probes receive **`401`**.
  5. Monitor token-verification failure metrics in Cloud Logging before enforcing on production.

## 2. Cloud Firestore Configuration (`firestore.indexes.json` & Database Settings)

### 2.1 Composite Indexes Audit (`10` Declared vs. `1` Live on `lifecare-b546d`)
Read-only check on `lifecare-b546d` (`2026-12-29`): **`1` of `10`** live (`medicalRecords: patientUid ASC, createdAt DESC, __name__ DESC`). **Staging has not been created yet.**

| # | Collection | Fields | Status | Notes |
| --- | --- | --- | --- | --- |
| 1 | `medicalRecords` | `patientUid ASC, createdAt DESC` | Active query (live on prod) | Patient record timeline |
| 2 | `medicalRecords` | `patientUid ASC, category ASC, createdAt DESC` | Active query (missing live on prod) | Category-filtered records |
| 3 | `doctorDirectory` | `status ASC, fullName ASC` | Active query (missing live on prod) | Verified doctor search |
| 4 | `doctors` | `status ASC, createdAt DESC` | Active query (missing live on prod) | Admin verification queue |
| 5 | `patientConsents` | `patientUid ASC, createdAt DESC` | Active query (missing live on prod) | Patient consent list |
| 6 | `patientConsents` | `doctorUid ASC, status ASC, createdAt DESC` | Active query (missing live on prod) | Authorized patients list |
| 7 | `patientConsents` | `doctorUid ASC, status ASC` | **Unused candidate** | Recommend owner confirm removal before deploying staging indexes (kept untouched locally) |
| 8 | `auditLogs` | `eventType ASC, timestamp DESC` | Active query (missing live on prod) | Admin audit filter |
| 9 | `auditLogs` | `doctorUid ASC, timestamp DESC` | Active query (missing live on prod) | Doctor audit history |
| 10 | `auditLogs` | `patientUid ASC, timestamp DESC` | Active query (missing live on prod) | Patient audit history |

### 2.2 Declarative TTL (`rateLimits.expireAt`)
- Declared locally in [firestore.indexes.json](../firestore.indexes.json): `fieldOverrides` entry `{ collectionGroup: "rateLimits", fieldPath: "expireAt", ttl: true, indexes: [] }`.
- **Production live status (`2026-12-29`):** `fieldOverrides: []` (**NOT enabled live**).
- **Behavior & Approval Requirement:** TTL asynchronously **permanently deletes** documents once `expireAt` passes (ephemeral rate-limit buckets only — never PHI or `auditLogs`). TTL deletes do **not** consume the free daily delete quota. **Owner must explicitly approve before deploying `firestore:indexes` to staging or production.**

### 2.3 Delete Protection, PITR & Backup Strategy
- **Current production (`lifecare-b546d`, verified `2026-12-29`):** `DELETE_PROTECTION_DISABLED`, `POINT_IN_TIME_RECOVERY_DISABLED`, `0` backups, `0` backup schedules. **(Do NOT mutate in Phase 8.)**
- **Proposed staging (`P8-7`):**
  - **Delete Protection:** **ENABLED** at creation time.
  - **PITR:** **DISABLED** continuously (no free tier; enable briefly for one restore drill if budgeted).
  - **Backups:** Run **one manual export + restore drill** into an isolated test database/collection before signing off staging; schedule weekly/short-retention backups only if budget allows. Retention: `7–14 days` max for synthetic staging exports, auto-delete policy on GCS bucket in `asia-south1` (`uniform bucket-level access`, public access prevention enforced).
- **Production target (pre-launch, separate future approval):** Enable `DELETE_PROTECTION`, `7-day PITR`, and daily scheduled GCS backups in `asia-south1`.

## 3. Data Isolation & Security Rules Verification

- **No production data in staging:** Staging MUST use **synthetic test patients, synthetic doctors, and a synthetic canary admin** only — **zero** real PHI copied from `lifecare-b546d`.
- **Rules (`firestore.rules`, verified locally via emulator `15/15 PASS`):**
  - Patient-owned reads on `users/{uid}`, `medicalRecords` (`patientUid == auth.uid`), and `patientConsents` (`patientUid == auth.uid`).
  - Doctors **cannot** read `medicalRecords` or `patientConsents` directly via client SDK (must use trusted backend API with live consent checks).
  - Role-claim separation enforced on `users` and `medicalRecords`; unverified records only (`createdAt == request.time`, valid category/visitDate/title).
  - Clients **cannot** read or write `admins`, `auditLogs`, `doctorVerificationRequests`, or `rateLimits`.
  - Default deny catch-all `/{document=**}`.

## 4. Status Matrix

- **Implemented locally:** `firestore.rules`, `firestore.indexes.json` (plus `validateFirestoreIndexes()` in `scripts/preflight.js`), App Check client/server fail-closed guards.
- **Configured in Firebase (staging):** **NO (project does not exist)**.
- **Configured in Firebase (production):** Untouched (see Section 2 gaps — `9` indexes missing, Delete Protection/PITR/backups/TTL off).
- **Independently verified:** Emulator rules tests only (`15/15 PASS`); live staging checks **`BLOCKED`** pending P8-7.
