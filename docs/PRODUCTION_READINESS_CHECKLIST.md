# LifeCare — Production-Readiness Checklist

**Project:** LifeCare (`lifecare-b546d`)
**Prepared:** Phase 7 P7-2 (local remediation/CI fix/region alignment/declarative TTL complete; **NOT deployed**)
**Deployment Readiness Verdict:** **NOT READY FOR PRODUCTION** until all items marked **Blocks Deployment: Yes** are completed externally.

> **Important:** Do not deploy Functions, Hosting, or Firestore Rules, do not enable billing, and do not publish credentials until every blocking prerequisite below is reviewed and signed off.

---

## Summary Table (13 Prerequisites)

| # | Area | Current Status | Blocks Deployment? | Billing / External Setup? |
| --- | --- | --- | --- | --- |
| 1 | Firebase App Check & reCAPTCHA Enterprise | Code wired; backend fail-closed (`REQUIRE_APP_CHECK=true`) + frontend fails closed to `<ConfigErrorScreen />` in non-dev when key missing; no site key provisioned | **Yes** | External provider (Google Cloud / reCAPTCHA Enterprise) |
| 2 | Firestore TTL for `rateLimits.expireAt` | `expireAt` Timestamp written by store; **declarative `fieldOverrides` (`ttl: true`, `indexes: []`) added locally in `firestore.indexes.json` — NOT enabled in live `lifecare-b546d`** | **Yes** (operational/cost hygiene) | GCP / approved `firestore:indexes` deploy |
| 3 | Cloud Armor or API Gateway | Not provisioned (in-app Firestore limiter protects authenticated routes only) | **Yes** (for public Internet exposure) | Billing (Cloud Armor / API Gateway / Blaze) |
| 4 | Firebase Blaze plan & IAM permissions | Not enabled (project remains on current plan; nothing upgraded) | **Yes** | Billing (Blaze plan) + IAM review |
| 5 | Private Cloud Storage & Storage Rules | Deferred (metadata-only credentials; no `storage.rules` deployed) | **Conditional** (Yes if document uploads required at launch) | Billing (Blaze / GCS) |
| 6 | Production CORS / `ALLOWED_ORIGINS` | Strict exact `https://`-only parser enforced; unset in production env | **Yes** | Production domain decision + Functions env var |
| 7 | SMTP & email verification delivery | Server-side enforcement (`REQUIRE_EMAIL_VERIFICATION=true`) & UI banner complete; default Firebase sender only | **Yes** (deliverability & sender domain) | External DNS / SMTP provider (optional custom SMTP) |
| 8 | External medical council registry | Deferred (manual external verification workflow enforced with method + evidence ref) | **Conditional** (No for manual-review MVP; Yes for automated verification) | External regulatory registry access/contract |
| 9 | Node.js, Firebase Functions & Java runtime | `.nvmrc`/`.node-version` (`22`) & `.github/workflows/ci.yml` (Node `22` + JDK `25`) added; `f445311` CI failed on `Backend` lint (fixed locally in P7-2A — pending push rerun); local host runs Node `v26.15.0` & JDK `21.0.10` (`gcloud` missing) | **Yes** (live CI rerun & local parity) | None (push + toolchain / Cloud Shell) |
| 10 | Dependency vulnerabilities & upgrades | `frontend/`: `0` advisories; `functions/`: `8–9` moderate transitive (`uuid <11.1.1`, `GHSA-w5hq-g745-h8pq`; `8` post-`npm ci`, `9` pre-`npm ci` peer traversal) | **No** (monitored) / **Review before GA** | None (upstream `firebase-functions` upgrade) |
| 11 | Production env vars & secrets | Env-driven `firebaseConfig` (`VITE_FIREBASE_*` fails closed non-dev), `frontend/.env.example`, `functions/.env.example`, and `scripts/preflight.js` ready; real values unset | **Yes** | Environment config / Secret Manager |
| 12 | Backup, rollback & monitoring procedures | Runbooks written; automated Firestore backups, alerts, and budget alerts not configured | **Yes** | Billing (Cloud Storage exports / Monitoring / Budgets) |
| 13 | Production smoke tests & security verification | Automated unit/rules/emulator E2E pass locally; no staging/prod run yet | **Yes** (post-deploy gate) | Staging/production environment access |

---

## Detailed Item-by-Item Assessment

### 1. Firebase App Check and reCAPTCHA Enterprise
- **Current status:** Implemented in code. Frontend (`frontend/src/firebase/firebase.js`) initializes `ReCaptchaEnterpriseProvider` when `VITE_RECAPTCHA_ENTERPRISE_SITE_KEY` is provided and attaches `X-Firebase-AppCheck` in `frontend/src/services/apiClient.js` (retries once with `forceRefresh: true` on `app_check_invalid`). Backend (`functions/src/middleware/appCheck.js`) defaults to fail-closed `REQUIRE_APP_CHECK=true` in hosted cloud environments (`/health` exempt). Debug tokens are stripped outside `import.meta.env.DEV`.
- **What is missing:** No reCAPTCHA Enterprise key or Firebase App Check web registration exists yet.
- **Required action:** Register the LifeCare web app in Firebase Console under App Check using **reCAPTCHA Enterprise**, restrict allowed domains to the real production HTTPS domain(s), set `VITE_RECAPTCHA_ENTERPRISE_SITE_KEY` during the frontend production build, and verify token acceptance in staging before opening traffic.
- **Credentials / billing / external setup:** Google Cloud project access, reCAPTCHA Enterprise key creation (free tier quota applies; billing required beyond free threshold), real production domain.
- **Blocks deployment:** **Yes** — without `VITE_RECAPTCHA_ENTERPRISE_SITE_KEY`, production backend rejects all non-`/health` browser API requests with HTTP `401` (`app_check_required`).

### 2. Firestore TTL for `rateLimits.expireAt`
- **Current status:** `functions/src/middleware/rateLimit.js` writes `expireAt` (`Timestamp`) on every SHA-256 hashed bucket document under server-only `rateLimits/{bucketId}` (`allow read, write: if false;` in `firestore.rules`). Negative counters are clamped safely; transaction `ABORTED` contention fails closed with `503` and `Retry-After: 1`.
- **What is missing:** No Firestore TTL deletion policy is enabled on the live project, so expired bucket documents would accumulate indefinitely and incur storage cost.
- **Required action:** Enable a Firestore TTL policy on collection group `rateLimits`, field `expireAt` in GCP / Firebase Console or via `gcloud firestore fields ttls update expireAt --collection-group=rateLimits --enable-ttl --project=lifecare-b546d`.
- **Credentials / billing / external setup:** GCP Firestore Admin permissions; standard Firestore billing applies (Blaze).
- **Blocks deployment:** **Yes** (operational/cost control required before sustained traffic).

### 3. Cloud Armor or API Gateway (Edge Rate Limiting & DDoS Protection)
- **Current status:** All authenticated API routes enforce shared transactional Firestore rate limits (`rateLimits`), with dedicated buckets separating `consent_revoke` from `consent_write` and `admin_read` from `admin_action`. `createRateLimiter` fails closed (`503`) if a store is missing in hosted cloud environments.
- **What is missing:** Edge-layer unauthenticated request throttling and volumetric DDoS protection (Cloud Armor or API Gateway / Load Balancer). High-volume unauthenticated floods hitting Firestore transactions directly could exhaust billing budgets or trigger transaction contention (`503`).
- **Required action:** Place Cloud Functions Gen 2 (`api`) behind a Google Cloud External Application Load Balancer + Cloud Armor WAF/rate-limiting policy (or API Gateway / Memorystore Redis for high-throughput endpoints).
- **Credentials / billing / external setup:** Paid GCP networking / Cloud Armor / API Gateway billing (Blaze plan + IAM permissions).
- **Blocks deployment:** **Yes** (strongly required before public Internet launch of healthcare workloads).

### 4. Firebase Blaze Plan and Required IAM Permissions
- **Current status:** Project remains on its existing plan; no billing upgrade was performed. `firebase.json` is configured for Firestore rules/indexes and Cloud Functions Gen 2 (`asia-south1`, aligned locally with live Firestore `(default)` in Mumbai; `maxInstances: 10`, `cors: false`, `scripts/` and `test/` excluded from deploy bundle). Live `lifecare-b546d` has only `1` of `10` composite indexes deployed, `DELETE_PROTECTION_DISABLED`, `POINT_IN_TIME_RECOVERY_DISABLED`, `0` backups/schedules, `functions:list` returning error, and a stale `2026-12-10` Hosting release.
- **What is missing:** Blaze billing account, budget alerts, and least-privilege runtime IAM roles.
- **Required action:** Link a Blaze billing account, configure strict GCP budget alerts (e.g., 50% / 90% / 100% thresholds) and spend monitoring, grant the Functions runtime service account only required roles (Firestore User, Firebase Auth Admin scoped to custom claims & token revocation, App Check Verifier, Logging Writer), and run `bootstrapAdmin.js` strictly from a locked-down operator workstation using temporary privileged credentials (never committed keys).
- **Credentials / billing / external setup:** Firebase Blaze billing account, GCP Billing Admin / Project IAM Admin approval.
- **Blocks deployment:** **Yes** — Cloud Functions Gen 2 deployment requires Blaze.

### 5. Private Cloud Storage and Storage Rules
- **Current status:** Deferred by design. Doctor verification collects self-reported metadata only (`registrationNumber`, `issuingCouncil`, `clinicName`, `specialization`), and patient records store structured metadata without binary file uploads. No `storage.rules` or Storage bucket provisioning exists in this repository.
- **What is missing:** Private GCS bucket, `storage.rules` (owner/authorized-access-only, MIME/size limits, malware scanning), signed download URLs via backend authorization, and retention/encryption policy.
- **Required action:** If launch scope requires uploading doctor licenses or patient PDFs/images, provision a private Cloud Storage bucket (uniform bucket-level access, public access prevention enforced), author and emulator-test `storage.rules`, and integrate virus scanning and server-mediated signed URLs before enabling uploads.
- **Credentials / billing / external setup:** Firebase Blaze / Cloud Storage billing + security review.
- **Blocks deployment:** **Conditional** — does **not** block a metadata-only MVP; **blocks** launch if file uploads are promised to users.

### 6. Production CORS / `ALLOWED_ORIGINS`
- **Current status:** Outer Cloud Functions v2 `cors` is disabled (`cors: false` in `functions/index.js`). Express enforces `functions/src/lib/cors.js`, which requires exact `https://` origins in production (rejects `http://`, wildcards `*`, paths, query strings, hashes, credentials, and malformed URLs) and logs a startup warning if unset in hosted cloud environments.
- **What is missing:** No production domain or `ALLOWED_ORIGINS` value has been assigned.
- **Required action:** Decide the exact production HTTPS origin(s) (never invent or wildcard them), set `ALLOWED_ORIGINS=https://<your-domain>` on the Cloud Functions Gen 2 service configuration, and verify preflight rejection for unauthorized origins during smoke testing.
- **Credentials / billing / external setup:** Registered production domain + TLS certificate (Firebase Hosting provides TLS for custom domains).
- **Blocks deployment:** **Yes** — when unset, all cross-origin browser API requests fail closed with HTTP `403` (`cors_forbidden`).

### 7. SMTP and Email Verification Delivery
- **Current status:** Server-side `REQUIRE_EMAIL_VERIFICATION` defaults to `true` in hosted cloud environments across `POST /doctors/register`, `POST /doctors/me/resubmit`, `PATCH /doctors/me`, `POST /consents`, `GET /doctor/patients`, `GET /doctor/patients/:patientUid/records`, and `/admin/*`. `POST /consents/:consentId/revoke` intentionally stays permitted for unverified accounts. `<EmailVerificationBanner />` provides resend (45-second cooldown) and `reload()` + `getIdTokenResult(true)` refresh.
- **What is missing:** Custom verified sender domain / SMTP configuration, DKIM/SPF/DMARC DNS records, and branded action URL templates in Firebase Authentication (default Firebase Auth emails may land in spam or show generic sender names).
- **Required action:** Configure an authenticated sender domain or custom SMTP provider in Firebase Authentication → Templates, configure SPF/DKIM/DMARC records, add the real production domain to Authorized Domains in Firebase Authentication, and test end-to-end delivery and link completion across major email providers.
- **Credentials / billing / external setup:** DNS control + SMTP provider account (if moving off Firebase default sender).
- **Blocks deployment:** **Yes** — reliable email verification delivery is mandatory because unverified accounts are blocked fail-closed from core mutations.

### 8. External Medical Council Registry Integration
- **Current status:** Deferred. The platform explicitly labels doctor registration fields as **self-reported (unverified)** and requires an administrator to select a verification method (`manual_registry_lookup`, `official_council_portal`, `institutional_confirmation`, `phone_callback`) and record a 5–300 character external evidence reference before approving.
- **What is missing:** Automated API integration against national/state medical council registries (and webhook/periodic re-verification for license expiry or disciplinary actions).
- **Required action:** Document formal manual SOP sign-off for MVP, or procure API credentials/agreements with official issuing medical council registries for automated credential verification.
- **Credentials / billing / external setup:** External regulatory agreements, API credentials, and legal/compliance approval.
- **Blocks deployment:** **Conditional** — **No** if manual out-of-band admin verification is accepted for initial pilot; **Yes** if automated verification is required by policy or regulation.

### 9. Node.js, Firebase Functions and Java Runtime Compatibility
- **Current status:** `functions/package.json` pins `"engines": { "node": "22" }` for Cloud Functions Gen 2 (`firebase-functions@^6.6.0`, `firebase-admin@^13.5.0`). The local Windows host runs Node `v26.15.0` and triggers a `firebase-tools` deprecation warning for Java `< 25` (upcoming `firebase-tools@16`).
- **What is missing:** Verified CI/deployment build running on exact Node `22.x` LTS and JDK `25+` for reproducible emulator runs.
- **Required action:** Pin Node `22` LTS in CI/CD pipelines and verify `npm.cmd --prefix functions test`, `npm.cmd --prefix functions run lint`, and `firebase emulators:exec` under Node `22` and JDK `25+`. Plan an eventual upgrade when `firebase-functions` adds native Node `24`/`26` and `firebase-admin@14` support.
- **Credentials / billing / external setup:** None (developer/CI environment setup).
- **Blocks deployment:** **Yes** (must verify build/tests against the actual deployed Node `22` runtime before launch).

### 10. Dependency Vulnerabilities and Upgrades
- **Current status:** Verified via `npm audit --omit=dev`:
  - `frontend/`: **`0` vulnerabilities**
  - `functions/`: **`8` moderate** post-`npm ci` (**`9` moderate** pre-`npm ci` when npm included `firebase-functions` via peer traversal), all tracing to `uuid <11.1.1` (`GHSA-w5hq-g745-h8pq`, transitive via `firebase-admin@13.10.0` / `firebase-functions@6.6.0` → `@google-cloud/firestore`, `@google-cloud/storage`, `gaxios`, `google-gax`, `teeny-request`, `retry-request`).
  - **Fix assessment:** `npm audit` recommends a breaking upgrade to `firebase-admin@14.7.0`, which conflicts with `firebase-functions@6.6.0` peer dependencies. No non-breaking patch exists in `firebase-admin@13.x`. LifeCare does not pass untrusted input into `uuid.v4`/RNG seeding in ways exposed by `GHSA-w5hq-g745-h8pq`, though transitive upgrades must still be tracked.
- **What is missing:** Upstream `firebase-functions` release compatible with `firebase-admin@14` (plus optional Vite bundle code splitting to resolve the ~989 kB main chunk warning).
- **Required action:** Monitor `firebase-functions` and `firebase-admin` releases, re-run `npm audit --omit=dev` on every release, and upgrade only after running the full backend + rules + multi-emulator E2E suite.
- **Credentials / billing / external setup:** None.
- **Blocks deployment:** **No** (no Critical/High advisories; moderate transitive advisory documented and accepted provisionally with monitoring).

### 11. Production Environment Variables and Secrets
- **Current status:** No secrets, private keys, service account JSON files, or `.env` files are committed. `.gitignore` excludes `.env`, `.env.*`, `serviceAccountKey.json`, `*.log`, `node_modules/`, `dist/`, and `.firebase/`. `frontend/src/firebase/firebaseConfig.js` requires explicit `VITE_FIREBASE_*` in non-dev builds (never falls back to `lifecare-b546d`). Templates live in `frontend/.env.example` and `functions/.env.example`; `scripts/preflight.js` enforces exact project/origin/flag checks before any deploy.
- **Required backend variables (Cloud Functions Gen 2):**
  - `ALLOWED_ORIGINS` — comma-separated exact `https://` origin(s) (required).
  - `REQUIRE_APP_CHECK` — omit or set `true` (default fail-closed in hosted cloud; startup warning logged if `false`).
  - `REQUIRE_EMAIL_VERIFICATION` — omit or set `true` (default fail-closed in hosted cloud; startup warning logged if `false`).
- **Required frontend build-time variables (`frontend/.env.staging` / `frontend/.env.production` — public client config only, never server secrets):**
  - `VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_AUTH_DOMAIN`, `VITE_FIREBASE_PROJECT_ID`, `VITE_FIREBASE_STORAGE_BUCKET`, `VITE_FIREBASE_MESSAGING_SENDER_ID`, `VITE_FIREBASE_APP_ID` (optional `VITE_FIREBASE_MEASUREMENT_ID`).
  - `VITE_API_BASE_URL` — deployed HTTPS URL of the `api` Cloud Function (never an emulator URL).
  - `VITE_RECAPTCHA_ENTERPRISE_SITE_KEY` — reCAPTCHA Enterprise site key from Item 1.
  - Never set `VITE_APP_CHECK_DEBUG_TOKEN` in staging or production builds (ignored outside `import.meta.env.DEV` and rejected by `scripts/preflight.js`).
- **What is missing:** Actual staging/production values provisioned in the deployment environment.
- **Required action:** Store production config in GCP Secret Manager / Cloud Functions environment config (never in Git) and verify the built `frontend/dist/` bundle contains no emulator URLs or secrets before Hosting deploy.
- **Credentials / billing / external setup:** Deployment operator credentials + real domains/keys.
- **Blocks deployment:** **Yes**.

### 12. Backup, Rollback and Monitoring Procedures
- **Current status:** Operational procedures for admin bootstrap, revoke, rollback, lock recovery, and doctor Auth sync retry are documented in [ADMIN_AND_VERIFICATION_RUNBOOK.md](ADMIN_AND_VERIFICATION_RUNBOOK.md). Deployment and rollback steps are documented in [DEPLOYMENT_RUNBOOK.md](DEPLOYMENT_RUNBOOK.md).
- **What is missing:** Automated daily Firestore scheduled exports to a versioned backup bucket, Point-in-Time Recovery (PITR) enablement, Cloud Logging log-based metrics/alerts (for `AUTH_CLAIM_SYNC_FAILED`, `ADMIN_BOOTSTRAP_FAILED`, `ADMIN_REVOKE_FAILED`, `ADMIN_ROLLBACK_FAILED`, `503 rate_limit_unavailable`, `401 app_check_*`, and `429`), uptime checks on `/health`, and HIPAA/DPDP/regulatory compliance review (BAA / data residency / retention).
- **Required action:** Enable Firestore PITR + scheduled exports, configure alerting channels, establish on-call incident response, and complete legal/privacy compliance review appropriate to the target jurisdiction before ingesting real patient data.
- **Credentials / billing / external setup:** Blaze billing, Cloud Monitoring notification channels, legal/compliance sign-off.
- **Blocks deployment:** **Yes** — never store real PHI without tested backups, alerting, and regulatory sign-off.

### 13. Production Smoke Tests and Security Verification
- **Current status:** Full unit, rules, and local multi-emulator E2E tests pass (see [PHASE_5_FINAL_REPORT.md](PHASE_5_FINAL_REPORT.md)).
- **What is missing:** Verification against a live **staging** environment matching production flags (`REQUIRE_APP_CHECK=true`, `REQUIRE_EMAIL_VERIFICATION=true`, exact HTTPS `ALLOWED_ORIGINS`, Firestore TTL enabled, deployed composite indexes).
- **Required action:** Execute the complete smoke-test checklist in Section 7 of [DEPLOYMENT_RUNBOOK.md](DEPLOYMENT_RUNBOOK.md) on staging first, then on production using dedicated synthetic canary accounts (never real patient data).
- **Credentials / billing / external setup:** Staging Firebase project / credentials.
- **Blocks deployment:** **Yes** (mandatory release gate before real user onboarding).

---

## Non-Blocking Technical Debt / Residual Limitations

- **Residual Auth/Firestore TOCTOU window:** Firebase Auth custom claims and Cloud Firestore do not share a distributed transaction. While `adminGen` / `activeGeneration` fencing and `authSyncVersion` checks ensure revoked admins and stale doctor transitions cannot regain unauthorized backend access, operators performing manual lock recovery must still inspect live Auth custom claims and `tokensValidAfterTime`.
- **Vite main chunk size warning:** Resolved completely — Phase 6/7 code splitting reduced `index-*.js` from ~`989.58 kB` to **`75.20 kB` (`19.81 kB` gzip)** and `firebase-firestore-*.js` to **`424.63 kB` (`124.04 kB` gzip)** (zero `>500 kB` warnings without raising `chunkSizeWarningLimit`).
- **See also:** [PHASE_7_DEPLOYMENT_READINESS_AUDIT.md](PHASE_7_DEPLOYMENT_READINESS_AUDIT.md), [PHASE_7_P2_IMPLEMENTATION_REPORT.md](PHASE_7_P2_IMPLEMENTATION_REPORT.md), [STAGING_SETUP_GUIDE.md](STAGING_SETUP_GUIDE.md), [CI_CD_GUIDE.md](CI_CD_GUIDE.md), [OPERATIONS_AND_ROLLBACK.md](OPERATIONS_AND_ROLLBACK.md), and [PHASE_6_EXECUTION_PLAN.md](PHASE_6_EXECUTION_PLAN.md).
- **Case-insensitive doctor directory sorting:** `listVerifiedDoctors` orders by `fullName ASC` (case-sensitive UTF-8) for compatibility with existing documents lacking `fullNameLower`; add a `fullNameLower` backfill migration before switching ordering.
- **Patient portal placeholders:** `Upload Reports` and `Doctor Information` screens remain future feature scope.
