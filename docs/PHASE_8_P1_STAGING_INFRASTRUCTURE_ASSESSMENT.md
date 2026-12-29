# LifeCare — Phase 8, P8-1: Staging Infrastructure Assessment

**Project:** LifeCare (`C:\Users\asmit\LifeCare`)
**Branch / Baseline Commit:** `main` at `54ec1c47b12ec0acaf5f45b08a4df7ce8f41d26e` (`security: complete Phase 7 final pre-deployment hardening`; GitHub Actions run [`52454588930`](https://github.com/kouravasmit-cell/LifeCare/actions/runs/52454588930) **`4/4 success`**)
**Approved Region:** `asia-south1` (Mumbai)
**Assessment Date:** `2026-12-29`
**Mode:** Read-only assessment (**no** project created, **no** billing enabled, **no** IAM changed, **no** deployments, **no** production changes)

**Status Labels:**
- **Configured in Firebase:** Production project `lifecare-b546d` only (verified read-only)
- **Planned:** Isolated staging project architecture (`lifecare-staging-<unique-suffix>`)
- **Blocked / Owner approval pending:** Staging project creation, Blaze billing, IAM, Functions inspection

---

## 1. Live Firebase Environment Assessment (Verified Read-Only, `2026-12-29`)

### 1.1 Accessible Firebase Projects
Command: `firebase.cmd projects:list --json` (`exit 0`)

| Project ID | Project Number | Display Name | State | Hosting Site |
| --- | --- | --- | --- | --- |
| `lifecare-b546d` | `585872778176` | `Lifecare` | `ACTIVE` | `lifecare-b546d` |

- **Staging exists?** **NO.** Zero staging projects exist or are accessible under the authenticated Firebase CLI account.

### 1.2 Production Project State (`lifecare-b546d`)
Verified read-only on `2026-12-29`:
- **Firestore `(default)`** (`firebase.cmd firestore:databases:get "(default)" --project lifecare-b546d --json`):
  - `locationId`: **`asia-south1`** (Mumbai)
  - `databaseEdition`: `STANDARD`
  - `type`: `FIRESTORE_NATIVE`
  - `concurrencyMode`: `PESSIMISTIC`
  - `freeTier`: `true`
  - `deleteProtectionState`: **`DELETE_PROTECTION_DISABLED`**
  - `pointInTimeRecoveryEnablement`: **`POINT_IN_TIME_RECOVERY_DISABLED`**
  - `versionRetentionPeriod`: `3600s`
- **Firestore Indexes & TTL** (`firebase.cmd firestore:indexes --project lifecare-b546d --json`):
  - Live composite indexes: **`1` of `10`** declared locally (`medicalRecords`: `patientUid ASC`, `createdAt DESC`, `__name__ DESC`, `SPARSE_ALL`). **`9` declared composite indexes are missing live.**
  - Live `fieldOverrides` (TTL): **`[]`** — `rateLimits.expireAt` TTL is **NOT** enabled live.
- **Firestore Backups & Schedules:**
  - `firestore:backups:list`: **`{}`** (`0` backups)
  - `firestore:backups:schedules:list`: **`[]`** (`0` schedules)
- **Hosting Sites** (`firebase.cmd hosting:sites:list --project lifecare-b546d --json`):
  - Single site: `lifecare-b546d` (`https://lifecare-b546d.web.app`, `DEFAULT_SITE`).
  - Last P7-1 verified release timestamp was `2026-12-10 21:01:16` (stale pre-Phase 4/5/6); `hosting:releases:list` is not supported in this CLI call so current live release state was not re-verified in P8-1.
- **Cloud Functions (`exports.api`):**
  - Source region in [functions/index.js](../functions/index.js): **`asia-south1`** (`cors: false`, `maxInstances: 10`).
  - Live probe `firebase.cmd functions:list --project lifecare-b546d --json`: **error** (`Failed to list functions for lifecare-b546d`, exit `1`). Exact cause (Blaze not active, Cloud Functions API disabled, or IAM permission) is **`NOT VERIFIED`** because `gcloud` is not installed locally (`GCLOUD_FOUND=False`).

### 1.3 Production / Staging Cross-Wiring Risk Inventory

| Source / File | Finding at Baseline `54ec1c4` | Risk Level | Planned P8-3 Mitigation |
| --- | --- | --- | --- |
| `.firebaserc` | Contains `"default": "lifecare-b546d"` and no `"staging"` or `"production"` alias | **High** | Remove `"default"`, declare `"production": "lifecare-b546d"`, and leave `"staging"` unconfigured until real project exists (so bare `firebase deploy` cannot silently target prod). |
| `firebase.json` | Single shared `hosting` object without `target: "staging"` / `target: "production"` | **High** | Convert to separate `staging` and `production` Hosting target entries with environment-specific CSPs; add target validation in `scripts/preflight.js`. |
| `scripts/preflight.js` | Rejects prod ID/number in staging, **does not** yet reject staging alias/IDs inside `--env production`, **does not** enforce `585872778176` in `--env production`, **does not** parse Hosting target arrays, and checks `firestore.indexes.json` / `functions/index.js` only lightly | **Medium** | Harden in P8-3 / P8-6 with regression tests. |
| `frontend/src/firebase/firebase.js:17-19` & `apiClient.js:49` | `lifecare-b546d` defaults exist strictly inside `if (import.meta.env.DEV)` branches | **Low** | Dead-code-eliminated in non-dev builds (verified by `bundle-scan.js`). Documented; local emulator DX preserved. |
| `functions/scripts/seedEmulator.js` & `bootstrapAdmin.js` | Dual-loopback emulator fallback only; outside emulators `bootstrapAdmin.js` hard-requires explicit `GCLOUD_PROJECT` | **Low** | No change required; operators must pass explicit staging project ID. |
| `functions/test/rules.test.js:27` | Fallback `'lifecare-b546d'` when running without `--project` | **Low** | CI and docs pass `--project demo-lifecare-ci` explicitly. |
| Local toolchain | `gcloud` missing locally (`GCLOUD_FOUND=False`); host JDK is `21.0.10` (`firebase-tools@16` drops `< 25`) | **Operational** | Install `gcloud` (or use GCP Cloud Shell) and upgrade JDK to `25+` before P8-7. |

---

## 2. Proposed Isolated Staging Architecture (`asia-south1`)

- **Staging Firebase Project:** Brand-new GCP/Firebase project `LifeCare Staging` (`lifecare-staging-<unique-suffix>` — availability **not** verified; distinct project number, never `lifecare-b546d` or `585872778176`).
- **Firestore `(default)`:** `FIRESTORE_NATIVE`, `STANDARD` edition, **`asia-south1` (Mumbai)** (immutable after creation), synthetic canary records only (**zero real PHI**).
- **Authentication:** Separate Auth tenant, `Email/Password` provider only, Authorized Domains restricted exclusively to staging Hosting hostname(s).
- **Cloud Functions Gen 2 (`exports.api`):** Deployed to **`asia-south1`**, `cors: false`, `maxInstances: 10` (or lower on staging if owner requests tighter cost cap), runtime env in untracked `functions/.env.<STAGING_PROJECT_ID>` (`ALLOWED_ORIGINS` = exact staging origin only, `REQUIRE_APP_CHECK=true`, `REQUIRE_EMAIL_VERIFICATION=true`).
- **Hosting:** Dedicated staging target (`hosting:staging`) mapped to the staging project's Hosting site, SPA rewrite `**` → `/index.html`, strict headers, single-origin `connect-src` allowing **only** the staging API origin.
- **Cloud Storage:** **NOT required** for metadata-only MVP. Keep user-upload Cloud Storage buckets and `storage.rules` unprovisioned on staging until file upload enters scope.
- **App Check:** Separate staging **reCAPTCHA Enterprise** website key restricted to staging hostname(s); `VITE_RECAPTCHA_ENTERPRISE_SITE_KEY` injected at build time; zero debug tokens in staging builds.
- **Monitoring:** Cloud Logging + Cloud Monitoring uptime check on `GET /health` + log-based alerts (5xx errors, Auth/App Check failures, latency, Firestore errors) + billing budget alerts.

---

## 3. Billing & Cost Analysis (No Billing Enabled)

- **Spark vs. Blaze:** Authentication, Firestore (within daily free tier), and Hosting (within free tier) operate on Spark. **Cloud Functions Gen 2 (`exports.api`), Cloud Build, Artifact Registry, scheduled Firestore backups, and PITR require the Blaze (pay-as-you-go) plan.**
- **Potential Paid Resources on Staging:**
  1. Cloud Functions Gen 2 / Cloud Run (`exports.api`) beyond monthly free tier
  2. Cloud Build minutes & Artifact Registry container storage (set cleanup policy to keep latest 2–3 images)
  3. Firestore reads/writes/deletes beyond free tier + TTL deletes (TTL deletes do **not** consume daily free delete quota)
  4. Firestore PITR (**no free tier**; billed continuously per GiB-month — keep off on disposable staging except during restore-drill testing) and GCS backup storage
  5. reCAPTCHA Enterprise assessments beyond free monthly tier
  6. Cloud Monitoring custom metrics / log volume beyond free tier
  7. External SMTP / transactional email provider (use sandbox/free tier for staging)
  8. **Keep disabled on staging:** Cloud Armor + External ALB, API Gateway, Memorystore Redis, user Cloud Storage buckets
- **Budget Alerts:** Configure Google Cloud Billing Budget alerts on the staging billing link at **50%**, **90%**, and **100%** (plus forecasted 100%).
- **CRITICAL COST WARNING:** **Google Cloud Billing budget alerts do NOT automatically cap spending or disable services.** Hard protection requires traffic limits (`maxInstances`), Artifact Registry cleanup policies, keeping paid add-ons disabled, and optional Pub/Sub programmatic controls if desired later.

---

## 4. Least-Privilege IAM Design

Separate **Developer**, **Deployer**, and **Administrator** responsibilities. Avoid `roles/owner` and `roles/editor` except for the single account-holder bootstrap/billing administrator where unavoidable.

| Persona / Principal | Scope | Recommended Minimal Roles | Forbidden |
| --- | --- | --- | --- |
| **Developer** (local/CI reader) | Repo / staging read-only | `roles/viewer` (optional, non-prod logs only: `roles/logging.viewer`) | No prod access, no deploy rights, no IAM admin, no SA key creation |
| **Functions Runtime SA** (`lifecare-api-runtime@<STAGING_ID>.iam.gserviceaccount.com`) | Staging project only | `roles/datastore.user`, `roles/firebaseauth.admin` (or narrower custom Auth role for `getUser`/claims/revoke), `roles/firebaseappcheck.tokenVerifier`, `roles/logging.logWriter` | Zero roles on `lifecare-b546d`; no `roles/editor` / `roles/owner` |
| **Deployment Principal** (manual operator initially; later GitHub OIDC WIF restricted to `staging` Environment) | Staging project only | `roles/firebase.developAdmin` (or scoped Hosting/Firestore rules/index deploy roles), `roles/cloudfunctions.developer`, `roles/iam.serviceAccountUser` (scoped strictly to the runtime SA), `roles/cloudbuild.builds.editor` (as required by Gen 2) | Zero roles on `lifecare-b546d`; no long-lived SA JSON keys |
| **Bootstrap Admin Operator** (out-of-band `bootstrapAdmin.js`) | Staging project only | Short-lived interactive ADC (`gcloud auth application-default login`) with `roles/datastore.user` + `roles/firebaseauth.admin` | Never commit or persist `serviceAccountKey.json` |
| **Project / Billing Administrator** (owner only) | Organization / Billing | Billing Account Admin, Project IAM Admin (MFA/2FA enforced, break-glass only) | Do not use daily for routine deploys |

---

## 5. Assessment Verdict

- **P8-1 Staging Infrastructure Assessment:** **`PASS`** *(read-only verification completed; live production facts refreshed; zero mutations)*
- **Staging Environment Exists:** **NO (`BLOCKED`)**
- **Owner Approval Pending:** Yes — proceed locally with P8-2 through P8-6 before presenting the staging provisioning/deployment gate.
