# LifeCare — Phase 7, P7-3A: Staging Project Preparation & Isolation Review

**Project Directory:** `C:\Users\asmit\LifeCare`
**Branch / Verified Commit:** `main` at `390a93a7a55fe56e6a4e83fa941fcf2e66c87e69` (`feat: complete Phase 7 P7-2 remediation and verification`; GitHub Actions run [`52447457531`](https://github.com/kouravasmit-cell/LifeCare/actions/runs/52447457531) **`4/4 success`**)
**Date:** `2026-12-29`
**Scope:** Read-only planning & safety review (**no** Firebase project created, **no** billing enabled, **no** deploys, **no** `.firebaserc` or code changes, **no** commits/pushes)

**Target Architecture Decisions:**
- Existing production project: **`lifecare-b546d`** (project number `585872778176`, live Firestore `(default)` in `asia-south1`)
- Intended staging display name: **`LifeCare Staging`**
- Placeholder staging project ID: **`lifecare-staging-<unique-suffix>`** *(must be chosen when creating the project; do **not** treat this placeholder as a real ID)*
- Intended staging region: **`asia-south1` (Mumbai)** for both Firestore and Cloud Functions Gen 2

---

## 1. Current Infrastructure & Configuration Audit Findings

### 1.1 Existing Live Production State (`lifecare-b546d`)
Verified read-only in Phase 7 P7-1 (`2026-12-29`):
- **Projects accessible:** Only `lifecare-b546d` (`585872778176`, `ACTIVE`). No staging project exists.
- **Web app:** `LifeCare web` (`1:585872778176:web:a028710bd01f8b70685e25`, `ACTIVE`).
- **Firestore `(default)`:** `STANDARD`, `FIRESTORE_NATIVE`, location **`asia-south1`**, `DELETE_PROTECTION_DISABLED`, `POINT_IN_TIME_RECOVERY_DISABLED`, `3600s` retention, `0` backups, `0` backup schedules, `1` of `10` composite indexes live, `fieldOverrides: []`.
- **Hosting:** `https://lifecare-b546d.web.app` (`App ID: --` unlinked), live channel last released `2026-12-10 21:01:16` (pre-Phase 4/5/6).
- **Cloud Functions:** `firebase.cmd functions:list` failed (`Failed to list functions for lifecare-b546d`); Blaze plan and IAM bindings remain `NOT VERIFIED` directly (`gcloud` is not installed locally).

### 1.2 Complete Audit of Production Project References (`lifecare-b546d` & `585872778176`)

| File / Line | Reference | Classification | Risk to Staging Isolation |
| --- | --- | --- | --- |
| `.firebaserc:3` | `"default": "lifecare-b546d"` | Active CLI default | **High operator risk:** running `firebase deploy` without `-P staging` / `--project <staging>` targets **production**. |
| `frontend/src/firebase/firebase.js:17-19` | `lifecare-b546d` (`authDomain`, `projectId`, `storageBucket`) | Dev-only fallback inside `if (import.meta.env.DEV)` | **Low** (dead-code-eliminated in non-dev builds; verified by `bundle-scan.js`). |
| `frontend/src/services/apiClient.js:49` | `import.meta.env.VITE_FIREBASE_PROJECT_ID \|\| 'lifecare-b546d'` | Dev-only fallback inside `import.meta.env.DEV` | **Low** (never active in non-dev builds; disabled when `VITE_USE_FIREBASE_EMULATORS=false`). |
| `functions/scripts/bootstrapAdmin.js:1453` | `return { projectId: 'lifecare-b546d', isEmulator: true }` | Strict dual-loopback emulator fallback | **Low** (outside emulators, `resolveCliProjectId` hard-requires explicit `GCLOUD_PROJECT` or `FIREBASE_PROJECT_ID`). |
| `functions/scripts/seedEmulator.js:48` | `process.env.GCLOUD_PROJECT \|\| 'lifecare-b546d'` | Strict dual-loopback emulator script | **Low** (hard-fails unless both Auth and Firestore hosts are loopback). |
| `functions/test/rules.test.js:27` | Fallback `'lifecare-b546d'` | Local emulator test default | **Low** (CI passes `--project demo-lifecare-ci`; consider changing fallback to `'demo-lifecare-ci'` later). |
| `scripts/preflight.js:8` | `PRODUCTION_PROJECT_ID = 'lifecare-b546d'` | Safety guard constant | **Intentional safeguard.** |
| `scripts/bundle-scan.js:21` | `PROD_PROJECT_ID_LITERAL: /lifecare-b546d/` | Safety scanner rule | **Intentional safeguard** (rejects `lifecare-b546d` unless `--env production --project lifecare-b546d`). |
| `firebaseConfig.test.js`, `apiClient.test.js`, `phase5.test.js`, `preflight.test.js` | Assertions referencing `lifecare-b546d` | Unit tests | **None** (safety regression tests). |
| `docs/PHASE_7_DEPLOYMENT_READINESS_AUDIT.md` | `585872778176` (prod project number) | Audit doc only | **None** (zero code references to `585872778176` today — **recommended addition to `bundle-scan.js` & `preflight.js`**). |

### 1.3 Key Structural Configuration Findings
- **`firebase.json` is single-site / shared Hosting CSP:** It contains one `hosting` block without `target` separation (`staging` vs. `production`). Because `connect-src` omits broad `*.cloudfunctions.net` / `*.run.app` wildcards, staging and production **each need their own exact deployed API origin** in `connect-src`. Putting both origins in one shared CSP would reduce isolation.
- **`functions/index.js`:** Pins `region: 'asia-south1'`, `cors: false`, `maxInstances: 10`. Compatible with multi-project deploys without editing source (region matches both staging and production target).
- **`firestore.indexes.json`:** Declares `10` composite indexes (`9` actively queried, `1` unused `patientConsents: doctorUid ASC, status ASC`) and **declarative TTL** (`fieldOverrides`: `rateLimits.expireAt`, `ttl: true`, `indexes: []`). Validated by `firebase-tools@15.39.0` `validateSpec`. **Warning:** deploying `firestore:indexes` to staging will activate TTL deletion on staging's `rateLimits`.
- **`.github/workflows/ci.yml`:** Strictly read-only (`permissions: { contents: read }`), zero Firebase credentials, zero deploy steps, uses synthetic `demo-lifecare-ci` placeholders. Clean baseline for future environment-gated deploy workflows (after manual staging passes).
- **`.gitignore`:** Properly excludes `.env`, `.env.*` (except `!.env.example`), `.firebase/`, `serviceAccountKey.json`, `*-service-account*.json`, and `*.log`.

### 1.4 Proven Preflight Safety Gap (Task 6 Discovery)
A read-only local check executed against `scripts/preflight.js` with `--env staging --project lifecare-stg-check` proved that **`runPreflight()` returned `ok: true`** even when the following variables pointed straight at **production (`lifecare-b546d` / `585872778176`)**:
- `VITE_FIREBASE_AUTH_DOMAIN`: `lifecare-b546d.firebaseapp.com` — **not caught**
- `VITE_FIREBASE_STORAGE_BUCKET`: `lifecare-b546d.firebasestorage.app` — **not caught**
- `VITE_FIREBASE_MESSAGING_SENDER_ID`: `585872778176` — **not caught**
- `VITE_FIREBASE_APP_ID`: `1:585872778176:web:a028710bd01f8b70685e25` — **not caught**
- `VITE_API_BASE_URL`: `https://asia-south1-lifecare-b546d.cloudfunctions.net/api` — **not caught**
- `ALLOWED_ORIGINS`: `https://lifecare-b546d.web.app` — **not caught**

*(With bundle scanning enabled, `bundle-scan.js` would catch literal `lifecare-b546d` in the JS bundle, **but** it does NOT inspect `ALLOWED_ORIGINS`, `585872778176`, or `1:585872778176:...`, nor does `preflight.js` catch unscoped `functions/.env`, `demo-` project IDs, or missing `.firebaserc` staging alias as hard errors.)*

---

## 2. Staging Architecture

```text
  [Operator Browser / Synthetic Canary Users Only — ZERO Real PHI]
          │
          ▼
  Staging Firebase Hosting (https://<STAGING_PROJECT_ID>.web.app or custom staging HTTPS domain)
    - Built with frontend/.env.staging (VITE_FIREBASE_* for staging only)
    - Single-origin CSP connect-src pointing ONLY to staging API origin
    - Staging reCAPTCHA Enterprise site key -> X-Firebase-AppCheck
          │
          ├── Direct SDK (isolated staging Auth & Firestore rules)
          │     └── Staging Firebase Auth (Email/Password; staging Authorized Domains only)
          │     └── Staging Cloud Firestore (Standard, asia-south1, synthetic data only)
          │
          └── HTTPS API (Authorization: Bearer <staging ID token> + X-Firebase-AppCheck)
                ▼
  Staging Cloud Functions Gen 2 (exports.api, region: asia-south1, maxInstances: 10, cors: false)
    - Runtime env: functions/.env.<STAGING_PROJECT_ID> (ALLOWED_ORIGINS = staging origin ONLY)
    - REQUIRE_APP_CHECK=true, REQUIRE_EMAIL_VERIFICATION=true
    - Runtime SA: staging-only least-privilege IAM (no cross-project roles to lifecare-b546d)
    - Rate limits: staging Firestore rateLimits/{sha256(key)} + expireAt TTL
```

---

## 3. Production / Staging Isolation Matrix

| Isolation Layer | Production (`lifecare-b546d`) | Staging (`lifecare-staging-<unique-suffix>`) | Isolation Guarantee & Cross-Wiring Control |
| --- | --- | --- | --- |
| **1. Firebase Project ID & Number** | `lifecare-b546d` (`585872778176`) | Brand-new project `lifecare-staging-<unique-suffix>` (distinct project number) | Separate GCP project boundary; zero shared VPC/IAM/default service accounts. |
| **2. Firebase Authentication** | Production users & admins | Synthetic canary users only (`Email/Password` enabled separately) | Separate Auth tenant/keys; production ID tokens fail signature/audience check on staging. |
| **3. Cloud Firestore Database** | `(default)` in `asia-south1`, real records (once launched) | `(default)` in `asia-south1`, synthetic test data only | Completely separate databases, rules releases, indexes, TTL, backups, and PITR. |
| **4. Cloud Functions (`exports.api`)** | `https://asia-south1-lifecare-b546d.cloudfunctions.net/api` | `https://asia-south1-<STAGING_PROJECT_ID>.cloudfunctions.net/api` | Separate Cloud Run service, runtime SA, logs, scaling (`maxInstances: 10` or lower on staging), and env config. |
| **5. App Check & reCAPTCHA Enterprise** | Prod-only site key restricted to prod domain(s) | Staging-only site key restricted to staging hostname(s) | Separate reCAPTCHA Enterprise API & keys; staging tokens rejected by prod and vice versa. |
| **6. Hosting Site / Domain & CSP** | `lifecare-b546d.web.app` / prod custom domain; prod-only `connect-src` | `<STAGING_PROJECT_ID>.web.app` / staging custom domain; staging-only `connect-src` | Use per-environment Hosting target configs (or exact build-time CSP injection) so staging never allows prod API origin. |
| **7. Environment Variables & Secrets** | Untracked `frontend/.env.production` & `functions/.env.lifecare-b546d` | Untracked `frontend/.env.staging` & `functions/.env.<STAGING_PROJECT_ID>` | Never create unscoped `functions/.env` (Firebase CLI loads it into **all** projects!). |
| **8. API Origins & CORS (`ALLOWED_ORIGINS`)** | Exact prod `https://` origin(s) only | Exact staging `https://` origin(s) only | Zero wildcards; staging rejects prod origins and prod rejects staging origins (`403 cors_forbidden`). |
| **9. Email / SMTP & Templates** | Prod verified sender domain (SPF/DKIM/DMARC), prod action URL | Separate staging sandbox SMTP / Mailtrap / staging sender subdomain & staging action URL | Prevents test verification emails from hitting real users or hurting prod sender reputation. |
| **10. No Production Fallback** | Explicit `VITE_FIREBASE_*` + `VITE_RECAPTCHA_ENTERPRISE_SITE_KEY` | Same fail-closed runtime guards (`ConfigErrorScreen`) | Dev defaults (`lifecare-b546d`, `demo-lifecare-local-api-key`) live strictly inside `if (import.meta.env.DEV)` and are stripped from built bundles. |

---

## 4. Cost & Billing Review (No Billing Enabled Yet)

### 4.1 Spark (No-Cost) vs. Blaze (Pay-As-You-Go) Requirements

| LifeCare Service | Spark Plan | Blaze Plan | Required for Staging? |
| --- | --- | --- | --- |
| Firebase Authentication (`Email/Password`) | Included (standard limits) | Same free tier + pay-as-you-go above tier | Yes (included) |
| Cloud Firestore (Standard DB, rules, indexes) | Included (1 GiB storage, 50k reads / 20k writes / 20k deletes per day, 10 GiB egress/mo) | Same daily free tier; pay-as-you-go beyond | Yes (covered inside free tier for canary tests) |
| Firebase Hosting (static SPA) | Included (10 GB storage, ~360 MB/day transfer) | Same free tier; pay-as-you-go beyond | Yes (covered inside free tier for canary tests) |
| **Cloud Functions Gen 2 (`exports.api`)** | **NOT allowed** | **Required** (includes monthly free tier: 2M invocations + compute allowances across Cloud Run/Functions; build/storage APIs billed beyond free tier) | **Yes — Blaze required** |
| **Firestore TTL (`rateLimits.expireAt`)** | Not applicable / billing required for deletes beyond free quota | Standard delete pricing (TTL deletes do **not** use the free daily delete quota) | Optional initially; low cost on canary volume |
| **Firestore PITR & Scheduled GCS Backups** | **NOT allowed** | **Required** (PITR has **no free tier**; billed continuously per GiB-month of active data/change logs; GCS backup storage billed per GiB-month) | Optional on disposable staging (enable temporarily to test restore drill, then disable if desired) |
| **Artifact Registry (Gen 2 build images)** | Not applicable | Free tier (0.5 GB/mo); old build images accumulate cost unless cleanup policy is set | **Set cleanup policy** (keep last 2–3 images) |
| **Cloud Storage for Firebase (`storage.rules`)** | Limited / not used | Pay-as-you-go | **Keep disabled** (metadata-only MVP) |
| **reCAPTCHA Enterprise** | Free monthly assessment tier | Pay-as-you-go above free threshold | Enable on staging only when App Check setup begins |
| **Cloud Armor / External ALB / API Gateway** | **NOT allowed** | Paid base monthly fee + rule/traffic charges | **Keep disabled on staging** (test logic via app limiter; provision for production public launch) |
| **Custom SMTP / Transactional Email** | External provider | Free/sandbox tier for staging tests | Use sandbox/low-tier provider for staging |

> **Pricing note:** Unit rates above the free tier vary by GCP region (**`asia-south1` Mumbai** vs. `us-central1`). Confirm exact `asia-south1` rates in the Google Cloud Pricing Calculator before linking a billing account.

### 4.2 Spending Safeguards & Budget Alerts (Staging)
- Set a tight staging **GCP Cloud Billing Budget** (for example, low monthly test cap chosen by owner) with email/Pub/Sub alerts at **50% / 90% / 100%** (plus **forecasted 100%**).
- Note: GCP billing budgets **alert** rather than automatically shutting off billing; consider lowering staging `maxInstances` (e.g., `2`–`3` via env/config later if desired, or keeping `10` for parity while capping traffic) and adding an **Artifact Registry cleanup policy** so Cloud Functions Gen 2 container images do not silently exceed the free tier.
- **Keep disabled on staging until explicitly needed:** Cloud Storage buckets, Cloud Armor + External ALB, API Gateway, Memorystore Redis, continuous PITR (enable briefly for backup/restore drill testing), and Eventarc triggers (LifeCare uses HTTPS `onRequest` only).

---

## 5. Region, IAM & Security Design (`asia-south1`)

### 5.1 Region Alignment
- **Firestore `(default)`:** Create in **`asia-south1` (Mumbai)** (`STANDARD` edition, `FIRESTORE_NATIVE`) — **immutable after creation**.
- **Cloud Functions Gen 2 (`exports.api`):** Already pinned to **`asia-south1`** in `functions/index.js`. Zero cross-region Firestore hop.
- **GCS backup bucket (when testing exports):** Create in **`asia-south1`** (single-region, uniform bucket-level access, public access prevention enforced).

### 5.2 App Check, Auth, CORS & Hosting CSP
- **App Check:** Separate **reCAPTCHA Enterprise** website key in the staging GCP project restricted strictly to the staging HTTPS domain(s) (never prod domains, never `localhost`). Keep `REQUIRE_APP_CHECK=true`. Never set `VITE_APP_CHECK_DEBUG_TOKEN` in staging builds.
- **Auth Authorized Domains:** Add **only** exact staging Hosting hostname(s) (never production domains). Disable unused sign-in providers (enable `Email/Password` only).
- **CORS (`ALLOWED_ORIGINS`):** Set exact comma-separated `https://` staging origin(s) in `functions/.env.<STAGING_PROJECT_ID>` (no wildcards, trailing slashes, paths, queries, or `http://`).
- **Hosting CSP (`connect-src`):** Add **only** the exact deployed staging API origin (`https://asia-south1-<STAGING_PROJECT_ID>.cloudfunctions.net` or staging custom API domain) — **do not** add `*.cloudfunctions.net`, `*.run.app`, or the production API origin. Use separate Hosting config/targets so staging and production never share each other's API origins in CSP. Verify `style-src 'self' 'unsafe-inline'` necessity against live reCAPTCHA Enterprise on staging.
- **HSTS:** Keep `includeSubDomains` only after confirming every subdomain under the chosen staging custom domain serves HTTPS.

### 5.3 Least-Privilege IAM (Staging)
- **Functions runtime service account** (prefer a dedicated SA `lifecare-api-runtime@<STAGING_PROJECT_ID>.iam.gserviceaccount.com` instead of the default Compute Engine Editor SA):
  - `roles/datastore.user` (Firestore read/write/transactions)
  - `roles/firebaseauth.admin` (or a narrower custom role covering `getUser`, `setCustomUserClaims`, `revokeRefreshTokens`, `verifyIdToken` revocation check)
  - `roles/firebaseappcheck.tokenVerifier` (or equivalent minimal App Check verify permission)
  - `roles/logging.logWriter`
  - **Zero** roles granted on `lifecare-b546d`!
- **Out-of-band `bootstrapAdmin.js` operator:** Short-lived interactive ADC (`gcloud auth application-default login` scoped to `<STAGING_PROJECT_ID>`), explicit `GCLOUD_PROJECT=<STAGING_PROJECT_ID>`. Never commit or store `serviceAccountKey.json`.
- **Future CI/CD deployer (only after manual staging passes):** Workload Identity Federation (OIDC) scoped to GitHub Environment `staging` with required reviewers — never long-lived JSON keys.

### 5.4 Backup, Recovery & Data Residency / Privacy
- **Staging data policy:** **Synthetic canary data ONLY — never real PHI.**
- **Backup & Delete Protection:** Enable `DELETE_PROTECTION` on staging before any shared testing; run at least one test `gcloud firestore export` → restore drill into an isolated recovery DB/project before production launch (and enable 7-day PITR + daily scheduled exports on **production** before real PHI).
- **Privacy & compliance review:** Confirm with qualified legal/privacy counsel whether `asia-south1` (Mumbai) satisfies target jurisdiction obligations (e.g., India DPDP Act 2023, HIPAA/BAA if serving US users, GDPR if EU users), data-retention/deletion rules, and breach-notification SOPs. *(This document does not assert legal compliance.)*

---

## 6. Required Configuration Plan (Placeholders Only — No Fabricated Values)

### 6.1 Proposed `.firebaserc` Structure (Apply ONLY After Real Staging Project Exists)
```json
{
  "projects": {
    "default": "lifecare-b546d",
    "staging": "<YOUR_REAL_STAGING_PROJECT_ID>"
  }
}
```
> **Optional extra safety:** Consider removing `"default"` (or adding explicit `-P <alias>` / `--project <id>` wrappers in npm scripts) once staging exists, so a bare `firebase deploy` can never silently hit `lifecare-b546d`. *(Do not modify `.firebaserc` until the real staging project is created and approved.)*

### 6.2 Proposed Staging Environment Variables Checklist

**Frontend build-time (`frontend/.env.staging` — untracked, ignored by `.gitignore`):**
| Variable | Staging Value Rule |
| --- | --- |
| `VITE_FIREBASE_API_KEY` | From staging web app SDK config (**never** prod key) |
| `VITE_FIREBASE_AUTH_DOMAIN` | `<STAGING_PROJECT_ID>.firebaseapp.com` (or custom staging Auth domain) |
| `VITE_FIREBASE_PROJECT_ID` | `<STAGING_PROJECT_ID>` (**never** `lifecare-b546d`, never `demo-*`) |
| `VITE_FIREBASE_STORAGE_BUCKET` | `<STAGING_PROJECT_ID>.firebasestorage.app` |
| `VITE_FIREBASE_MESSAGING_SENDER_ID` | Staging project number (**never** `585872778176`) |
| `VITE_FIREBASE_APP_ID` | Staging web app ID (**never** prod `1:585872778176:...`) |
| `VITE_FIREBASE_MEASUREMENT_ID` | *(Optional)* Omit if Analytics is disabled on staging |
| `VITE_API_BASE_URL` | `https://asia-south1-<STAGING_PROJECT_ID>.cloudfunctions.net/api` (exact HTTPS, no query/hash) |
| `VITE_RECAPTCHA_ENTERPRISE_SITE_KEY` | Staging-only reCAPTCHA Enterprise site key |
| `VITE_USE_FIREBASE_EMULATORS` | Unset (or `false`) |
| `VITE_APP_CHECK_DEBUG_TOKEN` | **MUST be unset** |

**Backend runtime (`functions/.env.<STAGING_PROJECT_ID>` — untracked, NEVER unscoped `functions/.env`):**
| Variable | Staging Value Rule |
| --- | --- |
| `ALLOWED_ORIGINS` | Exact comma-separated `https://` staging Hosting origin(s) (**never** prod origin, no `*`, no trailing slash) |
| `REQUIRE_APP_CHECK` | `true` (explicit; never `false`) |
| `REQUIRE_EMAIL_VERIFICATION` | `true` (explicit; never `false`) |

### 6.3 Required GitHub Actions Secrets & Variables (Future Deploy Workflow ONLY — Not Enabled Yet)
Current `.github/workflows/ci.yml` needs **zero** secrets. Only **after** manual staging (`P7-3B`/`P7-3C`) passes and you introduce an environment-gated deploy workflow with **GitHub Environment `staging`** (required reviewers, `main` branch restriction):
- **Auth (preferred — zero JSON keys):** Repository/Environment variables `GCP_WORKLOAD_IDENTITY_PROVIDER`, `GCP_STAGING_DEPLOY_SA`, `STAGING_PROJECT_ID`.
- **Environment `staging` secrets/vars (frontend public client config treated cleanly per-env, never printed in logs):** `VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_AUTH_DOMAIN`, `VITE_FIREBASE_PROJECT_ID`, `VITE_FIREBASE_STORAGE_BUCKET`, `VITE_FIREBASE_MESSAGING_SENDER_ID`, `VITE_FIREBASE_APP_ID`, `VITE_API_BASE_URL`, `VITE_RECAPTCHA_ENTERPRISE_SITE_KEY`, `ALLOWED_ORIGINS`.
- **Never store in GitHub Actions:** `bootstrapAdmin.js` privileged credentials, service account JSON keys, or production secrets inside the `staging` environment.

### 6.4 Required Google Cloud / Firebase APIs (Staging Project)
Core APIs needed for LifeCare (`exports.api` HTTPS Gen 2 + Firestore + Auth + Hosting + App Check):
- `firebase.googleapis.com` (Firebase Management API)
- `identitytoolkit.googleapis.com` (Firebase Authentication)
- `firestore.googleapis.com` (Cloud Firestore)
- `firebasehosting.googleapis.com` (Firebase Hosting)
- `firebaseappcheck.googleapis.com` (Firebase App Check)
- `recaptchaenterprise.googleapis.com` (reCAPTCHA Enterprise)
- `cloudfunctions.googleapis.com` (Cloud Functions API)
- `run.googleapis.com` (Cloud Run Admin API — executes Gen 2 functions)
- `cloudbuild.googleapis.com` (Cloud Build API — builds function container)
- `artifactregistry.googleapis.com` (Artifact Registry API — stores built container)
- `logging.googleapis.com` (Cloud Logging)
- `monitoring.googleapis.com` (Cloud Monitoring — uptime check & log alerts)
- `cloudbilling.googleapis.com` / `billingbudgets.googleapis.com` (Budget alerts)
- *Conditional / not strictly needed for HTTPS-only `onRequest`:* `eventarc.googleapis.com` and `pubsub.googleapis.com` (Firebase CLI may auto-prompt for Gen 2 setup; enable only if required by CLI). `storage-component.googleapis.com` is used internally by Cloud Build/Functions staging bucket; keep user-upload **Cloud Storage for Firebase** rules/buckets unprovisioned unless uploads enter scope.

### 6.5 Required Indexes & TTL Configuration (Staging)
- **Composite indexes (`firestore.indexes.json`):** `9` active indexes (`medicalRecords` ×2, `doctorDirectory` ×1, `doctors` ×1, `patientConsents` ×2, `auditLogs` ×3). Wait for **all** indexes to reach `state=READY` before serving traffic. *(Recommend removing unused `patientConsents: doctorUid ASC, status ASC` index before first deploy after user approval.)*
- **TTL (`rateLimits.expireAt`):** Already declared in `firestore.indexes.json` `fieldOverrides` (`"ttl": true, "indexes": []`). **Warning:** Deploying `firestore:indexes` activates TTL deletion asynchronously on staging (permanent deletion of expired rate-limit docs — safe for ephemeral buckets, confirm approval before deploying).

### 6.6 Proposed Ordered Staging Setup Sequence
1. *(Local hardening first — recommended P7-3A follow-up PR before any staging deploy):* Close the Task 6 preflight gaps in `scripts/preflight.js`, `scripts/bundle-scan.js`, and `firebase.json` Hosting target separation (Section 7 below).
2. Owner creates new Firebase project `LifeCare Staging` (`lifecare-staging-<unique-suffix>`) in Firebase Console; **do not** touch `lifecare-b546d`.
3. Owner enables **Blaze** on staging only, configures **50% / 90% / 100%** billing budget alerts, and configures **Artifact Registry cleanup policy**.
4. Owner creates staging **Cloud Firestore (`STANDARD`, `asia-south1` Mumbai)** with **Delete Protection enabled**, initializes **Firebase Authentication (`Email/Password` only)**, registers staging **Web App**, and initializes **Firebase Hosting** site.
5. Owner enables required APIs (Section 6.4) and creates least-privilege staging Functions runtime SA (Section 5.3).
6. Owner configures staging **reCAPTCHA Enterprise** site key + **Firebase App Check**, staging **Authorized Domains**, and staging **SMTP / Auth email verification template** (SPF/DKIM/DMARC if using a custom domain).
7. Add real staging ID to `.firebaserc` (`"staging": "<REAL_ID>"`), create untracked `frontend/.env.staging` & `functions/.env.<REAL_ID>`, and configure staging-specific Hosting CSP `connect-src`.
8. Install/use **Node `22`**, **JDK `25+`**, and **`gcloud`** (or GCP Cloud Shell).
9. Build staging bundle (`npm.cmd --prefix frontend run build -- --mode staging`) and run **`node scripts/preflight.js --env staging --project <REAL_ID>`** — must exit **`0`**.
10. Staged deploy (with explicit `--project <REAL_ID>` every time):
    - `firebase.cmd deploy --only firestore:rules,firestore:indexes --project <REAL_ID>` → wait until **all** composite indexes are `READY` and confirm TTL status.
    - `firebase.cmd deploy --only functions:api --project <REAL_ID>` → confirm `/health` returns `200` and zero `SECURITY WARNING:` / `CONFIGURATION WARNING:` startup logs.
    - `firebase.cmd deploy --only hosting --project <REAL_ID>` → verify `curl -I` SPA `Cache-Control: no-store` and `/assets/**` `immutable`.
11. Run out-of-band `bootstrapAdmin.js` with `GCLOUD_PROJECT=<REAL_ID>` for a **synthetic staging canary admin** (never a prod admin).
12. Execute full 10-point staging canary checklist ([STAGING_SETUP_GUIDE.md](STAGING_SETUP_GUIDE.md) Section 8), including CSP, App Check, CORS, email verification, consent revoke, patient isolation, `sync-auth`, rate limits + TTL fields, and Hosting/Functions rollback drill.

---

## 7. Safety Validation & Recommended Preflight Enhancements (Task 6)

| Safety Check | Currently Enforced? | Evidence / Exact Gap |
| --- | --- | --- |
| Staging `--project lifecare-b546d` refused | **YES** | `scripts/preflight.js:194-198` (`Staging preflight REFUSED`) |
| `.firebaserc` `staging` alias = `lifecare-b546d` or mismatched refused | **YES** | `scripts/preflight.js:339-354` |
| Missing `VITE_FIREBASE_*` (6 vars) or `ALLOWED_ORIGINS` | **YES** | `scripts/preflight.js:222-241` + runtime `ConfigErrorScreen` |
| Missing `VITE_RECAPTCHA_ENTERPRISE_SITE_KEY` | **YES** | Both `scripts/preflight.js:18` **and** runtime `resolveAppCheckSiteKey` (`ConfigErrorScreen`, `category: 'app_check'`) |
| `REQUIRE_APP_CHECK=false` / `REQUIRE_EMAIL_VERIFICATION=false` / non-boolean | **YES** | `scripts/preflight.js:269-294` (both `process.env` and `functions/.env.<projectId>`) |
| Loopback / HTTP / wildcard / placeholder / debug token | **YES** | `scripts/preflight.js:76-119, 296-300` + `scripts/bundle-scan.js` |
| Built JS/CSS/HTML containing `lifecare-b546d` in staging | **YES** | `scripts/bundle-scan.js:21` (rejected unless `--env production --project lifecare-b546d`) |
| **Cross-wired prod values in `VITE_FIREBASE_AUTH_DOMAIN`, `STORAGE_BUCKET`, `MESSAGING_SENDER_ID`, `APP_ID`, `API_BASE_URL`, or `ALLOWED_ORIGINS`** | **NO — GAP** | **Proven live in P7-3A:** `runPreflight(..., _internalSkipBundleScan: true)` returned **`ok: true`** with all 6 fields pointing at `lifecare-b546d` / `585872778176`! |
| **Production project number `585872778176` in bundle scan** | **NO — GAP** | `scripts/bundle-scan.js` checks `lifecare-b546d` only, not `585872778176`. |
| **Unscoped `functions/.env` warning/rejection** | **NO — GAP** | Firebase CLI loads `functions/.env` for *all* projects; `preflight.js` only inspects `functions/.env.<projectId>`. |
| **`demo-*` project ID rejected in staging/prod** | **NO — GAP** | Regex `/^[a-z][a-z0-9-]{4,29}$/` accepts `demo-lifecare-ci`. |
| **Missing `.firebaserc` `"staging"` alias as hard error** | **NO (warning only)** | `scripts/preflight.js:346-350` warns instead of failing. |
| **Hosting CSP `connect-src` matches `VITE_API_BASE_URL` origin (and excludes prod origin in staging)** | **NO — GAP** | Not verified by `preflight.js`; single shared `firebase.json` Hosting block. |
| **Operator `GOOGLE_APPLICATION_CREDENTIALS` / ADC check & `bootstrapAdmin.js` prod confirmation** | **NO — GAP** | No guard checking `GOOGLE_APPLICATION_CREDENTIALS` doesn't reference `lifecare-b546d` during staging ops (never print key contents; check `project_id` field only if user-opted-in). |
| **`.firebaserc` `"default": "lifecare-b546d"` typo protection** | **NO — GAP** | Bare `firebase deploy` defaults to production. |

### Recommended Hardening Patch (Before First Staging Deploy — e.g., P7-3A-Fix)
1. Tighten `scripts/preflight.js` to reject (when `--env staging`): `lifecare-b546d` **or** `585872778176` in *any* `VITE_*` or `ALLOWED_ORIGINS` value; `demo-` project IDs; unscoped `functions/.env` presence; missing `.firebaserc` `staging` alias; and `VITE_API_BASE_URL` region mismatch (when using `cloudfunctions.net`) or origin missing from Hosting CSP `connect-src`.
2. Add `PROD_PROJECT_NUMBER_LITERAL` (`/585872778176/`) to `scripts/bundle-scan.js` (skipped only when `--env production --project lifecare-b546d`).
3. Split `firebase.json` Hosting into explicit target configs (or per-environment CSP generation) so staging Hosting CSP strictly permits **only** staging's API origin.
4. Add unit tests covering cross-wired `585872778176`, `ALLOWED_ORIGINS=https://lifecare-b546d.web.app`, `demo-*`, and unscoped `functions/.env`.

---

## 8. Risks & Unresolved Decisions

| Risk / Decision | Impact | Owner Action Required |
| --- | --- | --- |
| **Cross-wired staging env/origins passing preflight** | **High** | Apply Section 7 preflight hardening before building/deploying staging. |
| **Accidental deploy to `lifecare-b546d` via `.firebaserc` `default`** | **High** | Always pass `--project <REAL_STAGING_ID>` (or remove `"default"` once staging exists); enable GitHub branch/env gates later. |
| **Shared Hosting CSP mixing staging & prod API origins** | **Medium** | Decide between separate Hosting targets in `firebase.json` or build-time `firebase.json` CSP check per env. |
| **Staging billing overrun (Blaze required for Gen 2)** | **Medium** | Set tight 50%/90%/100% budgets + Artifact Registry image cleanup policy; keep Cloud Armor/Storage/continuous PITR off on staging. |
| **Unused `patientConsents (doctorUid, status)` composite index** | **Low** | Confirm whether to remove from `firestore.indexes.json` before deploying staging indexes. |
| **Real staging project ID, domains & SMTP provider** | **Blocker** | Owner must pick unique staging ID, decide default `.web.app` vs. custom staging HTTPS domain, and select staging sandbox SMTP. |
| **Legal/privacy compliance for `asia-south1`** | **Blocker (prod)** | Confirm target jurisdiction (e.g., DPDP Act 2023 / HIPAA / GDPR) and Google Cloud DPA/BAA before any real PHI. |
| **Local `gcloud` & Node `22` / JDK `25` missing** | **Operational** | Install `gcloud` (or use GCP Cloud Shell) for index polling, TTL checks, IAM, and Cloud Run traffic rollback. |
| **Tracked `functions` `uuid@9.0.1` advisory (`8–9` moderate)** | **Low–Med** | Continue monitoring upstream `firebase-functions` for `firebase-admin@^14.0.0` peer support. |

---

## 9. Final Readiness Verdict

- **P7-3A Staging Preparation & Isolation Plan:** **`READY FOR OWNER REVIEW`** *(plan complete; **do not create staging or deploy yet** until Section 7 preflight hardening and owner decisions in Section 8 are reviewed)*
- **Staging Deployment Readiness:** **`BLOCKED`** *(staging project does not exist; Blaze/budgets/IAM/domains/App Check/SMTP unprovisioned; Section 7 preflight cross-wiring gaps documented for remediation)*
- **Production Deployment Readiness:** **`NOT READY FOR PRODUCTION DEPLOYMENT`**
