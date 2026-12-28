# LifeCare — Phase 6 Execution Plan (Infrastructure & Staging Readiness)

**Project:** LifeCare — Patient Medical Records Management System (`C:\Users\asmit\LifeCare`)
**Branch / Verified Commit:** `main` at `0ec9290` (`security: finalize Phase 5 remediation and readiness docs`)
**Firebase Project ID:** `lifecare-b546d`
**Status:** Local implementation & preparation (`P6-1`–`P6-8`) **complete**; external/infrastructure tasks (`P6-4`–`P6-10`) prepared and **BLOCKED** on staging project, Blaze billing, domains, keys, and legal/compliance sign-off.
**Current Verdict:** Code-level Phase 5 security hardening is **complete** (`PASS WITH CONDITIONS`); Phase 6 production readiness is **NOT READY FOR PRODUCTION**.

> See [PHASE_6_EXECUTION_REPORT.md](PHASE_6_EXECUTION_REPORT.md) for the task-by-task execution summary and verification evidence.

---

## 1. Current Project Readiness & Configuration Review

### Completed Phase 5 Foundation (`0ec9290`)
- Independent post-`4620eeb` audit closed with `0` Critical, `0` High, and `0` unresolved Medium findings (`M-1`–`M-3` and `L-1`–`L-11` fixed and verified).
- Key security controls implemented and verified locally:
  - Fail-closed `/admin/*` gate with `adminGen` / `activeGeneration` fencing, distributed per-UID locking, and out-of-band `bootstrapAdmin.js` (excluded from Functions deploy via `firebase.json`).
  - Monotonic `authSyncVersion` checks protecting doctor Auth claim/revocation updates and idempotent `POST /admin/doctors/:doctorUid/sync-auth`.
  - Fail-closed hosted-cloud environment detection (`functions/src/lib/env.js`) and startup override warnings.
  - Firebase App Check frontend (`ReCaptchaEnterpriseProvider`) and backend (`appCheck.js`, default `REQUIRE_APP_CHECK=true` in hosted cloud, `/health` exempt).
  - Server-side email verification (`REQUIRE_EMAIL_VERIFICATION=true` default in hosted cloud; consent revocation stays allowed) plus `<EmailVerificationBanner />` (45s cooldown, UID-keyed reset).
  - Shared transactional Firestore rate limiting (`rateLimits/{sha256(key)}` with `expireAt` TTL field) across all authenticated routes, with separate `CONSENT_REVOKE` and `ADMIN_READ` buckets and fail-closed `503`.
  - Strict exact `https://`-only production `ALLOWED_ORIGINS` enforcement (`cors: false` on Cloud Functions v2 wrapper).
  - Bounded cursor pagination across backend endpoints and all 7 UI pages, strict `firestore.rules` (server-only `admins`, `auditLogs`, `doctorVerificationRequests`, `rateLimits`), and composite indexes in `firestore.indexes.json`.
- Verified Phase 5 test suite baseline (`0ec9290`):
  - Frontend tests: `103/103` | Backend tests: `57/57` | Frontend & backend lint: `0` errors / `0` warnings
  - Frontend build: `465ms` (`index-D_1RxEIq.js`, `989.58 kB` / `297.86 kB` gzip)
  - Firestore Rules Emulator: `15/15` | Live Multi-Emulator E2E (`auth,firestore,functions`): `10/10`
  - Bundle scan: `16` files, `0` hits | Secret scan: `48` files, `0` unexpected hits | `git diff --check`: exit `0`

### Current Firebase & Repository Configuration Gaps (Direct Inspection)
1. **`.firebaserc`:** Contains only `"default": "lifecare-b546d"`. No `"staging"` project alias is defined.
2. **`firebase.json`:**
   - Configures `firestore` (`firestore.rules`, `firestore.indexes.json`), `functions` (`source: "functions"`, `codebase: "default"`, ignoring `node_modules`, `.git`, `firebase-debug.log`, `firebase-debug.*.log`, `test`, `scripts`), and `emulators` (`auth: 9099`, `firestore: 8080`, `functions: 5001`, `ui: 4000`, `singleProjectMode: true`).
   - **Missing `hosting` block:** No `public: "frontend/dist"`, SPA rewrite (`** -> /index.html`), cache rules, or security headers (`Strict-Transport-Security`, `Content-Security-Policy`, `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`).
   - **Missing `storage` block:** No `storage.rules` configured (uploads are intentionally deferred).
3. **`frontend/src/firebase/firebase.js`:** **Hardcodes the `lifecare-b546d` web SDK config** (`apiKey`, `authDomain`, `projectId`, `storageBucket`, `messagingSenderId`, `appId`, `measurementId`). A staging Hosting build would still connect to `lifecare-b546d` Auth/Firestore unless parameterized via `VITE_FIREBASE_*` environment variables with safe fallback/validation.
4. **`functions/index.js`:** Pins `region: 'us-central1'`, `cors: false`, and `maxInstances: 10`. Firestore database location and healthcare data-residency requirements must be verified against `us-central1` before deploying Functions.
5. **No CI/CD or `.env.example` templates:** No `.github/workflows/` directory, no `frontend/.env.example`, and no `functions/.env.example` exist.
6. **Root `package-lock.json`:** Empty placeholder (`name: "LifeCare"`, `packages: 0`) with no root `package.json`; verify whether it can be removed later during hygiene cleanup.
7. **Unused/untracked check:** `firestore-debug.log` exists locally at repo root (properly ignored by `.gitignore`).

---

## 2. Runtime, CLI & Dependency Compatibility Matrix

| Component | Configured / Required | Observed Local Host | Status & Action |
| --- | --- | --- | --- |
| Node.js | `functions/package.json`: `"engines": { "node": "22" }` | `v26.15.0` | **Mismatch (Action Required):** Pin Node `22.x` LTS in CI/build environments and verify backend tests, lint, and emulator load under Node `22`. |
| npm | Standard lockfile install | `11.21.3` | Compatible. |
| Java (JDK) | `firebase-tools@15.39.0` warns Java `< 25` drops in `firebase-tools@16` | `JDK 21.0.10` (`C:\Program Files\Java\jdk-21.0.10\bin\java.exe`) | **Warning (Action Required before CLI v16):** Works today; plan JDK `25+` install in dev/CI before upgrading to `firebase-tools@16`. |
| Firebase CLI | `firebase.cmd` | `15.39.0` | Compatible locally; requires outside-sandbox access for `configstore` on Windows. |
| Google Cloud SDK (`gcloud`) | Referenced in [DEPLOYMENT_RUNBOOK.md](DEPLOYMENT_RUNBOOK.md) (index polling, TTL enablement, Cloud Run traffic rollback) | **Not installed** | **Missing:** Install `gcloud` on operator workstation (or run those commands in GCP Cloud Shell) before staging/production deployment. |
| `firebase-admin` / `firebase-functions` | `^13.5.0` / `^6.6.0` | Resolved: `13.10.0` / `6.6.0` | `firebase-functions@6.6.0` peerDeps: `firebase-admin: ^11.10.0 \|\| ^12.0.0 \|\| ^13.0.0`. Breaking `firebase-admin@14.7.0` cannot be installed safely until `firebase-functions` adds `^14.0.0` peer support. |
| `express` / `cors` | `^5.1.0` / `^2.8.5` | Resolved: `5.3.0` / `2.8.6` | Current and verified. |
| `uuid` (`functions/`) | Transitive via `firebase-admin@13.10.0` / `firebase-functions@6.6.0` | `9.0.1` (`9` moderate advisories, `GHSA-w5hq-g745-h8pq`) | **Tracked (Non-Blocking):** No non-breaking patch on `firebase-admin@13.x`; monitor upstream `firebase-functions` upgrade. |
| `frontend/` stack | `firebase ^13.5.0`, `react ^19.3.1`, `vite ^8.4.0`, `vitest ^5.1.2` | Resolved: `13.5.0`, `19.3.1`, `8.4.2`, `5.1.2` (`0` prod advisories) | Current; optional `manualChunks` optimization to reduce ~989.58 kB main bundle warning. |

---

## 3. All Remaining Blockers (Categorized)

### A. Can Be Completed Locally (Zero Billing / Zero External Accounts)
1. **Multi-environment Firebase config parameterization:** Update `frontend/src/firebase/firebase.js` to read `VITE_FIREBASE_*` environment variables (preserving explicit staging vs. production separation and zero emulator URLs in prod bundles), and prepare staging/production `.firebaserc` alias structure (using placeholder or real staging ID only once created).
2. **Firebase Hosting configuration (`firebase.json`):** Add the `hosting` block (`public: "frontend/dist"`, SPA rewrites to `/index.html`, and strict HTTP security headers: HSTS, CSP compatible with Firebase Auth + reCAPTCHA Enterprise, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy`).
3. **Environment templates:** Add committed `frontend/.env.example` and `functions/.env.example` documenting every variable with safe placeholder values (no secrets).
4. **CI workflow (`.github/workflows/ci.yml`):** Pin Node `22` LTS and JDK `25` to run frontend test/lint/build, backend test/lint, Firestore Rules Emulator tests, JSON validation, bundle scan, and `npm audit --omit=dev` on every PR/push (read-only checks — no auto-deploy).
5. **Hosting & CSP emulator verification + bundle optimization (optional):** Validate Hosting headers/CSP compatibility locally (reCAPTCHA Enterprise origins, Firebase Auth domains) and optionally add Vite `manualChunks` to clear the ~989.58 kB bundle warning.
6. **Runbook / `gcloud` fallback update:** Document Cloud Console / Cloud Shell equivalents for every `gcloud` step in [DEPLOYMENT_RUNBOOK.md](DEPLOYMENT_RUNBOOK.md) (or verify after installing `gcloud`).
7. **Deferred local scaffolding (only if scope approved):** Author draft `storage.rules` + emulator rules tests (if uploads enter scope) and `fullNameLower` backfill script design (optional case-insensitive doctor search).

### B. Requires Firebase Console, GCP, Billing, External Credentials, or Domain Setup
1. **Staging Firebase project creation & Blaze plan** (or budget-capped test project) + **Production Blaze plan** with GCP budget alerts (50% / 90% / 100%).
2. **Least-privilege IAM review** for Cloud Functions runtime service account and short-lived operator credentials for `bootstrapAdmin.js`.
3. **Data residency & region confirmation:** Verify Firestore DB region vs. `functions/index.js` `region: 'us-central1'` and target jurisdiction (e.g., HIPAA / DPDP / GDPR).
4. **Registered domain & DNS:** Decide exact staging and production HTTPS domain(s) → set `ALLOWED_ORIGINS` and Firebase Auth Authorized Domains.
5. **Firebase App Check + reCAPTCHA Enterprise:** Create reCAPTCHA Enterprise site key(s) restricted to the real HTTPS domain(s), register web app in Firebase App Check, and supply `VITE_RECAPTCHA_ENTERPRISE_SITE_KEY` at build time.
6. **Firestore TTL policy:** Enable TTL deletion on `rateLimits.expireAt`.
7. **Edge rate limiting & DDoS protection:** Provision Cloud Armor + External Application Load Balancer or API Gateway in front of `exports.api` (paid networking / Blaze).
8. **Email verification deliverability / SMTP:** Configure verified sender domain (SPF/DKIM/DMARC), Firebase Auth email templates, and optional custom SMTP provider.
9. **Backups, monitoring & alerting:** Enable Firestore PITR (7-day window), scheduled daily exports to a locked GCS bucket, `/health` uptime check, and log-based alerts (`AUTH_CLAIM_SYNC_FAILED`, `ADMIN_*_FAILED`, `503`, `401 app_check_*`, `429`, startup override warnings).
10. **Production environment secrets/config provisioning:** Supply real `ALLOWED_ORIGINS`, `VITE_API_BASE_URL`, `VITE_RECAPTCHA_ENTERPRISE_SITE_KEY`, and `VITE_FIREBASE_*` exclusively in the deployment environment (never in Git).
11. **Live staging & production canary smoke tests** + **compliance/legal sign-off** before ingesting real PHI.

### C. Conditional Scope Blockers (Decision Required)
- **Private Cloud Storage + `storage.rules`:** Required **only** if doctor license PDFs or patient report file uploads are included in launch scope (not needed for metadata-only MVP).
- **External medical council registry integration:** Required **only** if automated registry verification is mandated (manual out-of-band admin verification with method + evidence ref is already enforced).

### D. Non-Blocking Tracked Technical Debt
- `functions/` `9` moderate transitive `uuid@9.0.1` advisories (`GHSA-w5hq-g745-h8pq`; blocked on upstream `firebase-functions` supporting `firebase-admin@14`).
- Residual Auth/Firestore TOCTOU window (mitigated by `adminGen`/`activeGeneration` fencing and `authSyncVersion`; documented manual claim check after forced lock recovery).
- Vite single-chunk warning (~989.58 kB / 297.86 kB gzip).
- Case-sensitive doctor directory sorting (`fullName ASC`) pending `fullNameLower` backfill migration.
- Empty root `package-lock.json` (`packages: 0`) and patient placeholder screens (`Upload Reports`, `Doctor Information`).

---

## 4. Exact Task Sequence & Dependency Graph

```text
P6-1  Local Config Prep: firebase.json hosting+headers, .env.example files, env-driven firebaseConfig
  │
  ├──► P6-2  Local CI Workflow (.github/workflows/ci.yml: Node 22 + JDK 25 + tests/rules/lint/build/scan)
  ├──► P6-3  Local Bundle & Hygiene (optional manualChunks, CSP header audit, gcloud/Cloud Shell doc note)
  │
  ▼
P6-4  External Decisions & Accounts: domain, region/residency, MVP scope (uploads? registry?), compliance
  │
  ▼
P6-5  Staging Project & Billing: create staging project, link Blaze + budget alerts, least-privilege IAM, install/auth gcloud (or Cloud Shell)
  │
  ├──► P6-6  Staging External Security Setup: Auth domains + SMTP/templates, reCAPTCHA Enterprise + App Check, ALLOWED_ORIGINS
  │
  ▼
P6-7  Staging Deployment (ordered): Firestore rules+indexes → wait READY → TTL rateLimits.expireAt → Functions api → Hosting → bootstrapAdmin
  │
  ▼
P6-8  Staging Verification: monitoring/alerts, PITR+export test, full Section 7 smoke tests with synthetic canary accounts
  │
  ▼
P6-9  Production Provisioning & Edge Protection: Blaze+budgets+IAM, Cloud Armor/API Gateway, App Check prod key, DNS+TLS, SMTP, PITR+backups+alerts
  │
  ▼
P6-10 Production Launch Gate: staged deploy + READY indexes + TTL + Functions + Hosting + bootstrapAdmin + canary smoke tests + go-live sign-off
```

### Detailed Workstreams
- **P6-1 (Local, no billing):** Parameterize `frontend/src/firebase/firebase.js` with `VITE_FIREBASE_*` (retaining clean dev/fail-closed behavior), add `hosting` block (SPA rewrite + security headers/CSP) to `firebase.json`, and create `frontend/.env.example` and `functions/.env.example`. Validate build, bundle scan, and all existing tests.
- **P6-2 (Local, no billing):** Add `.github/workflows/ci.yml` pinned to Node `22` LTS and JDK `25` running frontend/backend tests, lint, build, Firestore Rules Emulator tests, JSON checks, bundle scan, and `npm audit --omit=dev`.
- **P6-3 (Local, no billing):** Optional Vite `manualChunks` split, verify CSP compatibility with Firebase Auth popups/iframes and reCAPTCHA Enterprise (`www.google.com`, `www.gstatic.com`, `*.googleapis.com`), document Cloud Shell equivalents for `gcloud` steps in `DEPLOYMENT_RUNBOOK.md`, and audit empty root `package-lock.json`.
- **P6-4 (Decisions):** Confirm real staging/production domains, cloud region (`us-central1` vs. regional residency), launch scope (metadata-only MVP vs. Storage uploads; manual admin review vs. external registry API), and privacy/regulatory obligations.
- **P6-5 (External / Billing):** Create isolated staging Firebase project (`lifecare-staging` or chosen ID), add alias in `.firebaserc`, link Blaze with budget alerts, apply least-privilege IAM roles, and install `gcloud` locally or prepare GCP Cloud Shell.
- **P6-6 (External):** Provision staging reCAPTCHA Enterprise key + App Check registration, add staging domain to Firebase Auth Authorized Domains, verify email verification delivery/templates (and custom SMTP if ready), and prepare staging env vars (`ALLOWED_ORIGINS`, `VITE_*`).
- **P6-7 (Staging Deploy):** Execute [DEPLOYMENT_RUNBOOK.md](DEPLOYMENT_RUNBOOK.md) Section 4–5 strictly on staging: rules + indexes → confirm all 10 composite indexes `state=READY` → enable `rateLimits.expireAt` TTL → deploy `functions:api` → build/scan/deploy Hosting → run `bootstrapAdmin.js` for staging canary admin.
- **P6-8 (Staging Validation):** Configure staging uptime checks, log-based alerts, PITR, and test export/restore; execute every canary check in [DEPLOYMENT_RUNBOOK.md](DEPLOYMENT_RUNBOOK.md) Section 7 (CORS, App Check, email verification, consent revoke, patient isolation, admin fencing, `sync-auth`, rate limits + TTL doc fields).
- **P6-9 (Production Prep):** Mirror verified config on `lifecare-b546d`: Blaze + budget alerts, least-privilege IAM, Cloud Armor / API Gateway, production reCAPTCHA Enterprise key + App Check, custom domain + TLS + `ALLOWED_ORIGINS`, SPF/DKIM/DMARC + SMTP, PITR + daily GCS backup exports + monitoring/on-call alerts.
- **P6-10 (Production Deploy & Sign-Off):** Deploy in staged order (rules/indexes → READY → TTL → Functions → Hosting → out-of-band `bootstrapAdmin.js`), run synthetic canary smoke tests, verify zero startup security warning logs, and hold real-user onboarding until sign-off.

---

## 5. Parallelizable Tasks

- **Immediately (zero external dependencies):** `P6-1`, `P6-2`, and `P6-3` can run in parallel *except* keep `firebase.json` and `frontend/vite.config.js` single-owner; `P6-4` (domain/region/scope/compliance decisions) can proceed concurrently with all local tasks.
- **After `P6-5` (staging project exists):** The following are independent and can proceed in parallel:
  - reCAPTCHA Enterprise + Firebase App Check registration (`P6-6a`).
  - Domain DNS / Authorized Domains + SMTP / email template setup (`P6-6b`).
  - IAM review + budget alerts + Cloud Monitoring notification channels (`P6-5b`).
  - If scope includes uploads: `storage.rules` authoring & emulator tests (`P6-S`, separate track).
- **Strict sequential gates (never parallelize):**
  - `firebaseConfig` parameterization (`P6-1`) **must** finish before any staging build.
  - Composite indexes **must** reach `READY` before serving Functions traffic (`P6-7`).
  - Staging verification (`P6-8`) **must** pass before production rollout (`P6-10`).
  - Production `VITE_RECAPTCHA_ENTERPRISE_SITE_KEY` **must** exist before deploying production Hosting (otherwise backend `REQUIRE_APP_CHECK=true` locks out all users with `401`).

---

## 6. Required Accounts & External Prerequisites

1. **Google / Firebase Account** with Owner/Editor + IAM Admin roles (separate least-privilege operator for `bootstrapAdmin.js`).
2. **GCP Billing Account** (for Firebase Blaze plan, Cloud Functions Gen 2, Cloud Armor / Load Balancer, GCS exports, budget alerts).
3. **Domain Registrar / DNS Admin** access (staging + production HTTPS domains, Firebase Hosting TLS verification, SPF/DKIM/DMARC records).
4. **Google Cloud reCAPTCHA Enterprise** enabled on staging and production projects (separate site keys per environment).
5. **SMTP / Transactional Email Provider** (recommended over default Firebase Auth sender for deliverability).
6. **GitHub Repository Settings** (if adding branch protection requiring `P6-2` CI checks to pass before merging to `main`).
7. **Legal / Compliance Reviewer** (target jurisdiction healthcare privacy review, BAA/data-processing terms, data-residency approval, retention policy).
8. **Conditional:** Official medical council registry API account (only if automated verification is required).

---

## 7. Risks & Rollback Considerations

| Risk | Severity | Mitigation & Rollback |
| --- | --- | --- |
| **Hardcoded prod `firebaseConfig` in staging build** | **High** | Parameterize `frontend/src/firebase/firebase.js` in `P6-1` and assert `projectId` in staging smoke tests before writing any data. |
| **App Check lockout (`401 app_check_required`)** | **High** | Never deploy frontend without real `VITE_RECAPTCHA_ENTERPRISE_SITE_KEY`; validate on staging first. Time-boxed emergency rollback requires ticketed review and triggers startup warning logs. |
| **CORS lockout (`403 cors_forbidden`)** | **High** | Set exact `https://` `ALLOWED_ORIGINS` (no trailing slash/path/wildcard) matching Hosting origin before flipping traffic; monitor startup `CONFIGURATION WARNING`. |
| **CSP breaking Firebase Auth or reCAPTCHA Enterprise** | **Medium** | Test Hosting CSP headers on staging across login, registration, email verification, and App Check token minting; use Hosting Release **Rollback** if assets/scripts are blocked. |
| **Missing composite indexes (`FAILED_PRECONDITION`)** | **Medium** | Deploy `firestore:rules,firestore:indexes` first and verify all 10 indexes are `state=READY` before Functions deploy. |
| **Unauthenticated Firestore rate-limit bill/contention spike** | **High** | Keep `maxInstances: 10` + GCP budget alerts + Cloud Armor/API Gateway before public launch; `rateLimits` fails closed (`503` + `Retry-After: 1`) under contention. |
| **Region mismatch / data residency non-compliance** | **Medium** | Confirm Firestore DB location and legal residency rules before deploying `exports.api` (`us-central1` is currently pinned). |
| **Node `26` vs. Node `22` subtle runtime divergence** | **Medium** | Pin Node `22` LTS in CI (`P6-2`) and run full backend + rules + E2E verification before staging deploy. |
| **Residual Auth/Firestore TOCTOU window** | **Low–Med** | `adminGen` / `activeGeneration` fencing and `authSyncVersion` keep backend fail-closed; follow [ADMIN_AND_VERIFICATION_RUNBOOK.md](ADMIN_AND_VERIFICATION_RUNBOOK.md) after any forced lock recovery. |
| **Rollback readiness** | — | Hosting: instant release clone/rollback. Functions: `gcloud run services update-traffic` or revert commit + redeploy (Cloud Shell usable until `gcloud` installed). Firestore Rules: never weaken rules to recover. Admin/Doctor compromise: revoke via `bootstrapAdmin.js` or suspend via `/admin/verifications`. |

---

## 8. Staging Deployment Requirements

Before executing any staging deploy:
- `P6-1` and `P6-2` merged and passing on Node `22` LTS + JDK `25`.
- Dedicated **non-production** Firebase staging project created (completely separate Auth users & Firestore DB from `lifecare-b546d`).
- Staging Blaze billing + tight budget alert configured.
- Real staging `ALLOWED_ORIGINS`, `VITE_FIREBASE_*`, `VITE_API_BASE_URL`, and staging reCAPTCHA Enterprise site key provisioned outside Git.
- `REQUIRE_APP_CHECK=true` and `REQUIRE_EMAIL_VERIFICATION=true` kept enabled (no shortcuts in staging).
- All 10 composite indexes in `state=READY` and TTL enabled on `rateLimits.expireAt`.
- Synthetic canary accounts only (zero real patient data).

---

## 9. Production Deployment Entry Criteria

Every item below must be **verified and signed off** before deploying `lifecare-b546d`:
1. `P6-8` staging deployment and **all** Section 7 smoke tests in [DEPLOYMENT_RUNBOOK.md](DEPLOYMENT_RUNBOOK.md) passed with zero unresolved Critical/High/Medium findings.
2. Node `22` LTS CI pipeline green (`frontend` tests/lint/build, `functions` tests/lint, Firestore Rules Emulator, bundle scan, secret scan, `npm audit --omit=dev` showing no Critical/High).
3. Production Blaze plan linked with budget alerts, least-privilege IAM, and Cloud Armor / API Gateway active.
4. Production domain DNS + TLS, exact `https://` `ALLOWED_ORIGINS`, Authorized Domains, verified sender/SMTP (SPF/DKIM/DMARC), and production reCAPTCHA Enterprise App Check key verified.
5. Production `firestore.rules` + all 10 composite indexes `READY` + Firestore TTL enabled on `rateLimits.expireAt`.
6. Firestore PITR + daily locked GCS backup export enabled **and** restore procedure validated on a non-production project.
7. Monitoring uptime check (`/health`) and high-priority log-based alerts (`AUTH_CLAIM_SYNC_FAILED`, `ADMIN_*_FAILED`, `503`, `401 app_check_*`, `429`, startup override warnings) tested.
8. Explicit data-residency / privacy / compliance approval completed (and `storage.rules` + malware scanning complete if file uploads are in launch scope).
9. Named operator confirmed for out-of-band `bootstrapAdmin.js` and incident response / rollback procedures.

---

## 10. Recommended First Implementation Task

**Start with `P6-1` — Local Deployment Configuration Preparation** (zero billing, zero console changes, unblocks every downstream staging step):

1. Parameterize `frontend/src/firebase/firebase.js` with `VITE_FIREBASE_*` environment variables (preventing a future staging build from accidentally hitting `lifecare-b546d` Auth/Firestore while preserving local dev behavior).
2. Add the `hosting` block to `firebase.json` (`public: "frontend/dist"`, SPA rewrite to `/index.html`, and strict HTTP security headers/CSP compatible with Firebase Auth and reCAPTCHA Enterprise).
3. Create committed `frontend/.env.example` and `functions/.env.example` templates with placeholder values only (no secrets or invented production domains).
4. Add unit/build checks verifying zero emulator URLs or leaked secrets in `frontend/dist/`.

`P6-1` removes the highest-severity configuration gap discovered in this review (hardcoded project config + missing Hosting block), carries zero infrastructure cost, and sets up `P6-2` (Node `22` / JDK `25` CI workflow) immediately afterwards.
