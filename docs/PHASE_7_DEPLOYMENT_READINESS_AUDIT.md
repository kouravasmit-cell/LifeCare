# LifeCare — Phase 7 Deployment Readiness Audit (P7-1)

**Project:** LifeCare — Patient Medical Records Management System (`C:\Users\asmit\LifeCare`)
**Audit Scope:** P7-1 Final Deployment Readiness Audit (read-only; zero deployments, zero production mutations, zero billing changes, zero commits)
**Audited Date:** `2026-12-29`
**Branch / Verified Commit:** `main` at `f445311f7e52c229b8e00cb920785ebe612221c8` (`feat: complete Phase 6 deployment readiness and hardening`, pushed to `origin/main`)
**Firebase Project ID:** `lifecare-b546d` (project number `585872778176`)

---

## 1. Overall Deployment Verdict

> **VERDICT: `NOT READY FOR PRODUCTION DEPLOYMENT` (and `NOT READY FOR STAGING DEPLOYMENT` — no staging project exists)**

Code-level security hardening from Phases 5 and 6 remains strong (`0` Critical / `0` High / `0` unresolved Medium application-code findings; frontend `108/108`, backend `58/58`, preflight `10/10`, lint clean locally, secret scan `337` files / `0` hits, bundle scan `22` files / `0` hits, `frontend` prod audit `0` vulnerabilities).

However, **live read-only verification in P7-1 uncovered 4 critical new facts that block even a safe initial deployment**, in addition to the already-known external prerequisites:

1. **GitHub Actions CI is `FAILURE` on `f445311`** (run [`52311028223`](https://github.com/kouravasmit-cell/LifeCare/actions/runs/52311028223)): the `Backend` job failed at **`Lint backend`** (skipping backend tests, JSON validation, preflight unit tests, and backend dependency audit) because `functions/package.json` invokes `../frontend/node_modules/eslint/bin/eslint.js` while the CI `backend` job only installs `functions` dependencies.
2. **Critical region mismatch discovered on live `lifecare-b546d`:** live Firestore `(default)` is located in **`asia-south1` (Mumbai)**, whereas `functions/index.js` pins **`region: 'us-central1'` (Iowa)**. Deploying Functions unchanged causes cross-continent latency, egress charges, and potential data-residency conflicts.
3. **Live Firestore lacks safety, backup, index, and TTL readiness:** `lifecare-b546d` `(default)` has `DELETE_PROTECTION_DISABLED`, `POINT_IN_TIME_RECOVERY_DISABLED` (`3600s` retention), **0 backups**, **0 backup schedules**, only **1 of 10** composite indexes deployed, and `fieldOverrides: []` (no TTL override for `rateLimits.expireAt`).
4. **No isolated staging project & stale live Hosting release:** only `lifecare-b546d` exists under the authenticated Firebase account; Cloud Functions listing returned `Failed to list functions for lifecare-b546d` (API/Blaze plan not confirmed); and the live Hosting site (`https://lifecare-b546d.web.app`) still serves a pre-Phase-4/5/6 release from **`2026-12-10 21:01:16`**.

---

## 2. Classification Summary Matrix

Every audit item is classified using exactly one of: **`READY`**, **`PREPARED`**, **`BLOCKED`**, or **`NOT VERIFIED`**.

| Domain | Audit Item | Classification | Evidence Summary |
| --- | --- | --- | --- |
| **Project Config** | Local `.firebaserc` & `lifecare-b546d` active project | **`READY`** | `.firebaserc` JSON OK; `firebase.cmd projects:list --json` confirms `lifecare-b546d` (`585872778176`, `ACTIVE`); web app `LifeCare web` (`1:585872778176:web:a028710bd01f8b70685e25`, `ACTIVE`). |
| **Project Config** | Isolated staging Firebase project & alias | **`BLOCKED`** | Only `lifecare-b546d` accessible; `.firebaserc` lacks `"staging"` alias; `preflight.js` refuses `--env staging --project lifecare-b546d`. |
| **Project Config** | Env-driven frontend config & `.env.example` templates | **`PREPARED`** | `firebaseConfig.js`, `ConfigErrorScreen.jsx`, `frontend/.env.example`, `functions/.env.example`, `preflight.js` (`10/10` tests pass). Fails closed with 9 missing-env errors when unset. |
| **Project Config** | Real staging / production `.env` values & Secret Manager | **`BLOCKED`** | No untracked `.env.staging`, `.env.production`, or `functions/.env.<projectId>` files provisioned. |
| **Project Config** | Firebase Blaze billing plan & GCP budget alerts | **`NOT VERIFIED`** *(billing plan)* / **`BLOCKED`** *(prerequisite)* | `gcloud` not installed; Firebase CLI cannot query billing tier directly. `functions:list` failed (`Failed to list functions for lifecare-b546d`), consistent with API/Blaze unenabled. Confirm Blaze + budgets in GCP Console before deploy. |
| **Project Config** | Least-privilege runtime IAM & operator ADC setup | **`NOT VERIFIED`** | No `gcloud` or IAM API access locally. Must be configured & reviewed in GCP IAM prior to deploy. |
| **Firestore** | Local `firestore.rules` (security rules source) | **`READY`** | 260-line ruleset reviewed: default-deny, strict patient isolation, doctor blocked from direct `medicalRecords`/`patientConsents`, server-only `admins`/`auditLogs`/`doctorVerificationRequests`/`rateLimits`. CI `firestore-rules` job passed (`45s`, Node `22` + JDK `25`). |
| **Firestore** | Live deployed Firestore Rules (`lifecare-b546d`) | **`NOT VERIFIED`** | Installed Firebase CLI does not provide a read-only rules dump without Console/REST inspection; verify live rules match commit `f445311` before any traffic. |
| **Firestore** | Local `firestore.indexes.json` query coverage | **`READY`** | 10 composite indexes defined; all 9 active backend/frontend compound queries match an index (`1` extra unused legacy index on `patientConsents: doctorUid ASC, status ASC`). |
| **Firestore** | Live deployed Firestore composite indexes | **`BLOCKED`** | `firebase.cmd firestore:indexes --project lifecare-b546d` shows only **1** index live (`medicalRecords`: `patientUid ASC, createdAt DESC, __name__ DESC`). **9 of 10** indexes are missing live. |
| **Firestore** | Firestore TTL policy on `rateLimits.expireAt` | **`BLOCKED`** | Backend writes `expireAt` Timestamp (`rateLimit.js:58,87`), but `fieldOverrides: []` both locally and live. Console-level TTL cannot be verified without `gcloud`/Console; policy not declared in IaC. |
| **Firestore** | Database Delete Protection (`(default)`) | **`BLOCKED`** | Live metadata reports **`DELETE_PROTECTION_DISABLED`**. |
| **Cloud Functions** | Express 5 Gen 2 API code, tests & deploy bundle ignore | **`PREPARED`** | `functions/index.js` sets `cors: false`, `maxInstances: 10`; `firebase.json` excludes `scripts` & `test`; `58/58` backend tests pass; local lint clean. |
| **Cloud Functions** | Region alignment (Functions vs. Firestore) | **`BLOCKED`** | **`functions/index.js:40` pins `us-central1` (Iowa)** while live Firestore `(default)` is **`asia-south1` (Mumbai)**. Cross-continent mismatch. |
| **Cloud Functions** | Live Functions deployment (`exports.api`) | **`BLOCKED`** | `firebase.cmd functions:list --project lifecare-b546d --json` returned `Failed to list functions for lifecare-b546d`. Not deployed. |
| **Cloud Functions** | Node `22` / JDK `25` / `gcloud` workstation parity | **`PREPARED`** | `.nvmrc`/`.node-version` (`22`) & CI pinned (`Node 22`, `JDK 25`, `firebase-tools@15.39.0`). Local host runs `Node v26.15.0`, `JDK 21.0.10`, `firebase-tools@15.39.0`; **`gcloud` and `gh` missing**. |
| **Cloud Functions** | Production dependency audit (`npm audit --omit=dev`) | **`PREPARED`** | Live check today: `frontend/`: **`0` vulnerabilities**; `functions/`: **`9` moderate** transitive (`uuid <11.1.1`, `GHSA-w5hq-g745-h8pq`), peer-blocked on `firebase-functions@6.6.0` (`firebase-admin: ^11.10.0 \|\| ^12.0.0 \|\| ^13.0.0`). Zero High/Critical. |
| **Cloud Functions** | `bootstrapAdmin.js` out-of-band admin tooling | **`PREPARED`** | Hardened (`resolveCliProjectId` loopback checks, locking, `adminGen` fencing, excluded from deploy bundle). Ready for operator use once deployed. |
| **Private Storage** | Metadata-only MVP upload deferral & UI disclosure | **`READY`** | Code/UI explicitly states document uploads are deferred (`doctorService.js:292`, Doctor/Admin UI copy). No unguarded upload endpoints exist. |
| **Private Storage** | `storage.rules`, private GCS bucket & malware scanning | **`BLOCKED`** *(if uploads in launch scope)* | Absent from repo (`firebase.json` has no `storage` block, no `storage.rules`). Conditional on MVP scope decision. |
| **Private Storage** | Live Cloud Storage bucket state (`lifecare-b546d`) | **`NOT VERIFIED`** | Cannot inspect live GCS bucket settings/public-access prevention without `gcloud`/Console. |
| **Hosting** | `firebase.json` Hosting block, headers & cache rules | **`PREPARED`** | `public: "frontend/dist"`, SPA rewrite, HSTS (`includeSubDomains`), `X-Content-Type-Options`, `X-Frame-Options: DENY`, `Referrer-Policy`, `COOP: same-origin-allow-popups`, `Permissions-Policy`, immutable `/assets/**` and `no-store` HTML cache rules. |
| **Hosting** | Hosting CSP `connect-src` deployed API origin | **`BLOCKED`** | `firebase.json` CSP intentionally omits `*.cloudfunctions.net`/`*.run.app` wildcards, so **no deployed API origin is currently allowed** in `connect-src`. Must add exact origin once deployed. |
| **Hosting** | Local production build & bundle scan | **`PREPARED`** | `frontend/dist` verified: `22` files scanned, `0` findings (`bundle-scan.js`), valid UTF-8 `index.html`, split chunks (`index` `73.75 kB`, `firebase-firestore` `424.64 kB`, zero `>500 kB` warnings). Must rebuild with real env vars before deploying. |
| **Hosting** | Live Hosting site (`https://lifecare-b546d.web.app`) | **`BLOCKED`** | `hosting:channel:list` shows `live` channel last released **`2026-12-10 21:01:16`** (stale pre-Phase-4/5/6 build) and `hosting:sites:list` shows `App ID: --` (unlinked). |
| **Hosting** | Live HTTP response headers on `lifecare-b546d.web.app` | **`NOT VERIFIED`** | No live HTTP probe performed; current `firebase.json` headers are not yet deployed. |
| **App Check** | Frontend `ReCaptchaEnterpriseProvider` & backend gate | **`PREPARED`** | Fail-closed default `REQUIRE_APP_CHECK=true` in hosted cloud (`/health` exempt); debug tokens stripped in non-dev; retry once on `app_check_invalid`; no sign-out on App Check failure. *(Minor note: missing site key skips `initializeAppCheck` without showing `ConfigErrorScreen`; `preflight.js` blocks this.)* |
| **App Check** | reCAPTCHA Enterprise key & live App Check console setup | **`BLOCKED`** | No site key provisioned; domains unassigned; live App Check enforcement state **`NOT VERIFIED`**. |
| **CORS & Email** | Backend CORS enforcement (`cors: false` + exact HTTPS) | **`READY`** | Express CORS rejects `http://`, wildcards, paths, query strings, fragments, and credentials in hosted cloud; logs startup warning if unset. |
| **CORS & Email** | Production `ALLOWED_ORIGINS` env value | **`BLOCKED`** | Unset (production/staging domains not decided). Cross-origin requests will fail closed (`403 cors_forbidden`) until configured. |
| **CORS & Email** | Backend & UI email verification enforcement | **`READY`** | Fail-closed default `REQUIRE_EMAIL_VERIFICATION=true` in hosted cloud (consent revocation stays permitted for unverified patients); `<EmailVerificationBanner />` has 45s cooldown + UID-keyed reset. |
| **CORS & Email** | Custom SMTP, SPF/DKIM/DMARC & Auth email templates | **`BLOCKED`** | `AuthContext.jsx:872` calls `sendEmailVerification(targetUser)` with default Firebase template (no `actionCodeSettings`). Live sender/SMTP/DNS records **`NOT VERIFIED`**. |
| **Domain & HTTPS** | Custom domains, DNS, TLS & HSTS subdomain audit | **`BLOCKED`** | No custom staging/production domain configured (only default `https://lifecare-b546d.web.app` exists). Confirm all subdomains serve HTTPS before keeping `includeSubDomains`. |
| **Domain & HTTPS** | Firebase Auth Authorized Domains | **`NOT VERIFIED`** | Cannot inspect live Auth Authorized Domains without Console/API access. |
| **Domain & HTTPS** | Cloud Armor / External ALB / API Gateway (edge DDoS) | **`BLOCKED`** | Not provisioned; requires Blaze billing + networking setup. Only in-app Firestore authenticated rate limiting exists today. |
| **Backups & Ops** | Firestore Point-in-Time Recovery (PITR) | **`BLOCKED`** | Live database reports **`POINT_IN_TIME_RECOVERY_DISABLED`** (`Version Retention Period: 3600s`). |
| **Backups & Ops** | Firestore backups & scheduled exports | **`BLOCKED`** | Live `firestore:backups:list`: **`No backups found.`**; `firestore:backups:schedules:list`: **`No backup schedules for database (default) found.`** |
| **Backups & Ops** | Restore drill on isolated non-production project | **`BLOCKED`** | No backups and no non-production recovery project exist. |
| **Backups & Ops** | Uptime check, log-based alerts & billing alerts | **`NOT VERIFIED`** *(console)* / **`BLOCKED`** *(prerequisite)* | Documented in runbooks (`OPERATIONS_AND_ROLLBACK.md`); cannot verify or create without GCP Monitoring / `gcloud`. |
| **Backups & Ops** | Rollback runbooks & operational procedures | **`PREPARED`** | Hosting, Functions traffic-shift, Rules, Admin revoke, and Doctor suspend procedures documented (`DEPLOYMENT_RUNBOOK.md`, `ADMIN_AND_VERIFICATION_RUNBOOK.md`, `OPERATIONS_AND_ROLLBACK.md`). Live rollback drill **not exercised**. |
| **CI Pipeline** | GitHub Actions workflow (`f445311` run `52311028223`) | **`BLOCKED`** | **`conclusion: "failure"`**. `Hygiene` (`SUCCESS`), `Frontend` (`SUCCESS`), `Firestore Rules Emulator` (`SUCCESS`, Node `22` + JDK `25`), **`Backend` (`FAILURE` at `Lint backend`; Steps 6–10 skipped)**. See Section 4. |
| **CI Pipeline** | Branch protection & GitHub Environments | **`NOT VERIFIED`** | Requires repository admin permissions (unauthenticated API returns HTTP `403` for admin metadata/logs). |
| **CI Pipeline** | Multi-emulator E2E (`auth,firestore,functions`) in CI | **`PREPARED`** *(backlog)* | Local-only scratch harness per `PHASE_6_EXECUTION_REPORT.md`; not yet committed as a cross-platform `demo-lifecare-ci` repo script. |
| **Compliance** | Privacy/regulatory review (DPDP/HIPAA/GDPR, BAA, residency) | **`BLOCKED`** | External legal/compliance sign-off not completed. Live Firestore region is `asia-south1` (Mumbai), requiring explicit jurisdiction/residency confirmation. |
| **Compliance** | External medical council registry API | **`PREPARED`** *(manual MVP)* / **`BLOCKED`** *(if automated)* | Manual out-of-band admin verification (method + 5–300 char evidence ref) is enforced. Automated API deferred pending decision/credentials. |

---

## 3. Completed Checks with Direct Evidence

All checks below were executed strictly read-only on `2026-12-29` against `C:\Users\asmit\LifeCare` at commit `f445311f7e52c229b8e00cb920785ebe612221c8` (no files edited, no production mutations):

| Check | Command / Source | Result |
| --- | --- | --- |
| Git baseline & hygiene | `git rev-parse HEAD`, `git status --short`, `git diff --check` | `f445311f7e52c229b8e00cb920785ebe612221c8`, clean working tree (pre-report), `git diff --check` exit `0` |
| JSON config validation | Node `JSON.parse` on `.firebaserc`, `firebase.json`, `firestore.indexes.json`, `frontend/package.json`, `functions/package.json` | **5/5 OK** |
| Frontend tests | `npm.cmd --prefix frontend run test` | **108/108 PASS** (`7/7` files, `10.71s`) |
| Backend tests | `npm.cmd --prefix functions test` | **58/58 PASS** (`11/11` suites, `6.74s`) |
| Preflight & scan tests | `node --test scripts/preflight.test.js` | **10/10 PASS** (`1/1` suite, `205.9ms`) |
| Frontend lint | `npm.cmd --prefix frontend run lint` | **PASS** (exit `0`) |
| Backend lint (local host) | `npm.cmd --prefix functions run lint` | **PASS** (exit `0` — succeeds locally only because `frontend/node_modules` happens to exist) |
| Secret scan | `node scripts/secret-scan.js` | **PASS** (`337` files scanned, `0` unexpected hits) |
| Bundle scan | `node scripts/bundle-scan.js` | **PASS** (`22` files scanned, `0` findings; valid UTF-8 `dist/index.html`) |
| Preflight fail-closed checks | `node scripts/preflight.js --env production --project lifecare-b546d` & `--env staging --project lifecare-b546d` | Both exited `1`: prod flagged 9 missing env vars; staging explicitly refused `lifecare-b546d` (`10` errors + missing `.firebaserc` alias warning) |
| Dependency audit (`frontend`) | `npm.cmd --prefix frontend audit --omit=dev` | **0 vulnerabilities** |
| Dependency audit (`functions`) | `npm.cmd --prefix functions audit --omit=dev` | **9 moderate** (`uuid <11.1.1`, `GHSA-w5hq-g745-h8pq`, transitive via `firebase-admin@13.10.0` / `firebase-functions@6.6.0`; fix requires breaking `firebase-admin@14.7.0`) |
| Toolchain inspection | `node -v`, `npm.cmd -v`, `JAVA_HOME`, `firebase.cmd --version`, `Get-Command gcloud/gh` | Node `v26.15.0`, npm `11.21.3`, `JAVA_HOME=C:\Program Files\Java\jdk-21.0.10\`, Firebase CLI `15.39.0`, **`gcloud`: missing**, **`gh`: missing** |
| Firestore query-to-index audit | Cross-checked all `.collection()/.where()/.orderBy()` in `functions/src/services/*.js` & `frontend/src/**` vs. `firestore.indexes.json` | **9/9** compound queries covered by `firestore.indexes.json` (`10` indexes total; `1` extra unused index `patientConsents: doctorUid ASC, status ASC`) |
| Live Firebase project & app | `firebase.cmd projects:list --json`, `firebase.cmd apps:list --project lifecare-b546d --json` | Only `lifecare-b546d` (`585872778176`, `ACTIVE`); web app `LifeCare web` (`ACTIVE`) |
| Live Firestore DB metadata | `firebase.cmd firestore:databases:get "(default)" --project lifecare-b546d` | `STANDARD`, `FIRESTORE_NATIVE`, **`asia-south1`**, created `2026-12-11T15:20:44.477045Z`, `DELETE_PROTECTION_DISABLED`, `POINT_IN_TIME_RECOVERY_DISABLED`, retention `3600s` |
| Live Firestore indexes & TTL | `firebase.cmd firestore:indexes --project lifecare-b546d` | **1** composite index (`medicalRecords: patientUid ASC, createdAt DESC, __name__ DESC`), `fieldOverrides: []` |
| Live Firestore backups | `firebase.cmd firestore:backups:list`, `firestore:backups:schedules:list` | `No backups found.`; `No backup schedules for database (default) found.` |
| Live Hosting sites & channels | `firebase.cmd hosting:sites:list`, `hosting:channel:list` | `lifecare-b546d` (`https://lifecare-b546d.web.app`), `App ID: --`, live channel released **`2026-12-10 21:01:16`** |
| Live Cloud Functions | `firebase.cmd functions:list --project lifecare-b546d --json` | Exit `1`: `Failed to list functions for lifecare-b546d` |
| GitHub Actions CI (`f445311`) | GitHub REST API `/actions/runs?per_page=5` & `/actions/runs/52311028223/jobs` | Run `52311028223` **`failure`** (3 jobs passed, `Backend` failed at Step 5 `Lint backend`; raw log download HTTP `403` admin-only) |
| Sensitive local file check | Root/depth-1 scan + `git check-ignore -v firestore-debug.log` | No `.env`, service account JSON, or private keys; `firestore-debug.log` ignored via `.gitignore:17:*.log` |

*Note:* Firestore Rules Emulator (`15/15`) and multi-emulator E2E (`10/10`) were **not** re-run locally on this turn because `firestore-rules` **passed live in GitHub Actions on JDK `25` + Node `22`** (`45s`) for this exact commit, and no code or rules files changed.

---

## 4. Detailed Root Cause — CI Pipeline Failure on `f445311`

GitHub Actions run [`52311028223`](https://github.com/kouravasmit-cell/LifeCare/actions/runs/52311028223) (`push` on `main`, `2026-12-28T14:04:27Z`):

| Job | ID | Duration | Result |
| --- | --- | --- | --- |
| Hygiene (Whitespace & Secret Scan) | `161781403186` | `5s` | **SUCCESS** |
| Frontend (Node 22 — Lint, Test, Build & Bundle Scan) | `161781403271` | `22s` | **SUCCESS** |
| Firestore Rules Emulator (Node 22 + JDK 25) | `161781403238` | `45s` | **SUCCESS** |
| Backend (Node 22 — Lint, Test, Preflight & Dependency Audit) | `161781402701` | `11s` | **FAILURE** at Step 5 (`Lint backend`); Steps 6–10 **SKIPPED** |

- **Direct structural defect confirmed from repository source:**
  - `functions/package.json` line 12:
    `"lint": "node ../frontend/node_modules/eslint/bin/eslint.js --config eslint.config.js index.js src scripts test"`
  - `.github/workflows/ci.yml` lines 83–101 (`backend` job): runs `npm ci --prefix functions`, **never** `npm ci --prefix frontend`.
  - Therefore `../frontend/node_modules/eslint/bin/eslint.js` does not exist on the clean Ubuntu runner. (`functions/eslint.config.js` has zero external plugin imports — it only needs ESLint itself.)
- **Transparency note:** Fetching `/actions/jobs/161781402701/logs` via unauthenticated API returned HTTP `403` (`Must have admin rights to Repository.`), so the exact stderr line was not fetched directly, though the structural cause is unambiguous.

---

## 5. Additional Code Hygiene & Documentation Drift Found

Non-blocking items discovered during this audit (recorded without modifying files):

1. **`functions/index.js` vs `scripts/bundle-scan.js`:** if Functions is aligned to `asia-south1`, update `EMULATOR_API_PATH` in `scripts/bundle-scan.js` (currently `/us-central1\/api/`) accordingly (loopback/port rules already catch emulator URLs regardless of region).
2. **`frontend/src/firebase/firebase.js`:** omitting `VITE_RECAPTCHA_ENTERPRISE_SITE_KEY` at build time silently sets `isAppCheckConfigured = false` instead of rendering `ConfigErrorScreen` (safe only when `scripts/preflight.js` gates builds).
3. **`firebase.json` CSP `style-src 'self' 'unsafe-inline'`:** keep tracked for tightening/verification against reCAPTCHA Enterprise on live staging.
4. **Empty root `package-lock.json` (`packages: 0`):** leftover placeholder with no root `package.json`.
5. **Unused legacy composite index:** `firestore.indexes.json` includes `patientConsents` (`doctorUid ASC, status ASC`) with no `orderBy`; harmless, can be reviewed before launch.
6. **Documentation drift to reconcile:**
   - `docs/PHASE_5_FINAL_REPORT.md` and `docs/PHASE_6_EXECUTION_REPORT.md` cite **`8` moderate** `functions` advisories; live `npm audit --omit=dev` today (matching `PRODUCTION_READINESS_CHECKLIST.md` and `CI_CD_GUIDE.md`) reports **`9` moderate** (includes `firebase-functions` in the chain).
   - `docs/CI_CD_GUIDE.md` Section 5 and `docs/PRODUCTION_READINESS_CHECKLIST.md:141` still show old chunk sizes (`index` `72.22 kB`, `firebase-firestore` `504.98 kB`, `firebase-core` `13.84 kB`); actual `frontend/dist/assets` and `PHASE_6_EXECUTION_REPORT.md` show `index` `73.75 kB`, `firebase-core` `94.11 kB`, `firebase-firestore` `424.64 kB` (zero `>500 kB` warnings).
   - `docs/CI_CD_GUIDE.md` Section 3 says `bundle-scan.js` scans `frontend/dist/assets/*.{js,css}`, omitting `frontend/dist/index.html`.
   - `docs/PHASE_6_EXECUTION_REPORT.md` header says `"Uncommitted working tree"` (now committed & pushed at `f445311`).
   - `LIFECARE_DEVELOPMENT_STATUS.md` and `README.md` are outdated (Phase 5 and Phase 2/3 snapshots respectively).

---

## 6. Remaining Blockers Summary

### A. Code / Repository Blockers (Fixable Locally in P7-2, Zero Billing)
1. **Broken CI `Backend` job (`functions/package.json` `lint` cross-package path):** blocks green CI and skips backend tests, JSON validation, preflight unit tests, and backend dependency audit on GitHub.
2. **Functions region mismatch (`functions/index.js:40` `us-central1` vs. live Firestore `asia-south1`):** requires explicit region decision (recommended: align `functions/index.js` to `asia-south1` if keeping `lifecare-b546d` in Mumbai, after residency confirmation).
3. **Hosting CSP `connect-src` missing API origin:** must be parameterized/updated with the exact deployed Cloud Functions HTTPS origin (no wildcards) once region/project/custom domain are finalized.
4. **Documentation drift & optional `firestore.indexes.json` `fieldOverrides` TTL IaC:** reconcile `9` moderate / chunk sizes / status docs; optionally declare `rateLimits.expireAt` TTL inside `firestore.indexes.json` `fieldOverrides` (and remove/keep legacy index).

### B. External Infrastructure, Billing, Console & Legal Blockers
1. **Isolated staging Firebase project** (new project ID + Blaze plan + budget alerts + Auth Email/Password + Authorized Domains + Firestore Standard in approved region + `.firebaserc` `"staging"` alias).
2. **Production Blaze plan, budget alerts (50%/90%/100%) & least-privilege IAM** on `lifecare-b546d` (and verify/enable Cloud Functions API).
3. **Custom domains, DNS & HTTPS** for staging and production (`ALLOWED_ORIGINS`, Firebase Auth Authorized Domains, HSTS `includeSubDomains` check across all subdomains, reCAPTCHA Enterprise domain restrictions).
4. **Firebase App Check + reCAPTCHA Enterprise** (separate staging & production site keys; console registration; `VITE_RECAPTCHA_ENTERPRISE_SITE_KEY`).
5. **Email verification deliverability / SMTP** (verified sender domain, SPF/DKIM/DMARC, branded Auth verification email template, optional custom SMTP / `actionCodeSettings`).
6. **Live Firestore indexes (`9` missing), TTL (`rateLimits.expireAt`), Delete Protection (`DELETE_PROTECTION_DISABLED` -> enable), PITR (`POINT_IN_TIME_RECOVERY_DISABLED` -> enable), daily locked GCS backups & non-prod restore drill.**
7. **Cloud Armor + External ALB (or API Gateway)** for unauthenticated edge rate limiting & DDoS protection.
8. **Cloud Monitoring uptime check (`/health`), log-based security/reliability alerts (zero PHI), incident owners & rollback drill.**
9. **Production env/secret provisioning** (`ALLOWED_ORIGINS`, `VITE_FIREBASE_*`, `VITE_API_BASE_URL`, `VITE_RECAPTCHA_ENTERPRISE_SITE_KEY`) outside Git + `scripts/preflight.js` pass + fresh production build replacing the stale `2026-12-10` Hosting release.
10. **Legal / privacy / compliance sign-off** (e.g., India DPDP Act 2023 / HIPAA / GDPR, Google Cloud BAA/DPA, data residency matching `asia-south1`, retention & breach-notification SOPs).
11. **Conditional scope blockers:** Private Cloud Storage (`storage.rules`, private bucket, malware scanning, signed URLs) if file uploads enter launch scope; automated medical council registry API if manual admin verification is not accepted.
12. **Live staging & production canary smoke tests** (`DEPLOYMENT_RUNBOOK.md` Section 7) + GitHub branch protection requiring all 4 CI jobs green.

---

## 7. Exact External Actions Required (Owner Checklist)

Do **not** invent IDs, domains, or keys. Complete these in order:

1. **Architecture & Compliance Decisions:**
   - Confirm target jurisdiction & compliance requirements for **`asia-south1` (Mumbai)** Firestore location (cannot be moved in-place on `lifecare-b546d`).
   - Confirm real **staging** and **production** HTTPS domain(s).
   - Confirm launch scope: metadata-only MVP vs. file uploads (Cloud Storage); manual admin verification vs. automated registry API.
2. **Workstation / Operator Tooling:**
   - Install **Node `22` LTS**, **JDK `25+`**, and **Google Cloud SDK (`gcloud`)** (or plan to run `gcloud` commands in GCP Cloud Shell).
   - Confirm named primary & backup platform owners and enable MFA/2SV on Google, Firebase, GitHub, and DNS accounts.
3. **GitHub Repository Settings:**
   - Once P7-2 fixes CI, enable branch protection on `main` requiring `Hygiene`, `Frontend`, `Backend`, and `Firestore Rules Emulator` to pass.
4. **Isolated Staging Project Setup (see [STAGING_SETUP_GUIDE.md](STAGING_SETUP_GUIDE.md)):**
   - Create a separate staging Firebase project (never `lifecare-b546d`) in the approved region; record real ID in `.firebaserc` as `"staging"`.
   - Enable Blaze + budget alerts, Auth Email/Password + Authorized Domains, least-privilege IAM, staging reCAPTCHA Enterprise + App Check, staging `ALLOWED_ORIGINS`, verified sender/SMTP + email templates, Delete Protection, PITR, TTL on `rateLimits.expireAt`.
5. **Production Project Hardening (`lifecare-b546d` — only after staging passes):**
   - Confirm/enable Blaze + budget alerts + Cloud Functions API + least-privilege IAM.
   - Enable Firestore **Delete Protection**, **PITR (7-day)**, **daily GCS backup schedule** (dedicated locked bucket in `asia-south1`), and run a **restore drill** on a non-production project.
   - Provision **Cloud Armor + External ALB** (or API Gateway).
   - Provision production **reCAPTCHA Enterprise** key + **Firebase App Check**, custom domain DNS + TLS, **Authorized Domains**, **SPF/DKIM/DMARC + SMTP**, **Auth templates**, and **Cloud Monitoring** uptime + log-based alerts.
   - Confirm live deployed `firestore.rules` and `storage` bucket state in Firebase / GCP Console.
   - Run ordered staged deployment (`rules + indexes` → wait all 10 `READY` → `TTL` → `functions:api` → `hosting` → out-of-band `bootstrapAdmin.js`) and full synthetic canary smoke tests.

---

## 8. Recommended P7-2 Implementation Steps (Safe Local Preparation, Zero Billing)

Keep P7-2 strictly local and non-destructive (no deploy, no billing, no prod changes):

1. **Fix broken CI `Backend` job (highest priority):**
   - Add `eslint` directly to `functions/package.json` `devDependencies` (matching existing ESLint version) and update `functions/package.json` `"lint"` to `eslint --config eslint.config.js index.js src scripts test` (decouples `functions` from `../frontend/node_modules`).
   - Re-verify `npm ci --prefix functions`, `npm --prefix functions run lint`, `npm --prefix functions test`, `scripts/preflight.test.js`, and push when approved so GitHub Actions run passes all **4/4** jobs (`Backend` unskipped!).
2. **Align Cloud Functions region with live Firestore (`asia-south1`):**
   - *After confirming `asia-south1` (Mumbai) is the desired production residency region*, update `region: 'us-central1'` → `region: 'asia-south1'` in `functions/index.js` (and keep emulator tests green; update `scripts/bundle-scan.js` pattern to catch `asia-south1/api` as well as `us-central1/api`).
3. **Prepare Firestore TTL IaC & index review:**
   - Optionally add `fieldOverrides` entry for `rateLimits` / `expireAt` (`ttl: true`) in `firestore.indexes.json` so TTL is version-controlled alongside composite indexes (verify emulator compatibility first), and decide whether to keep or remove the unused `patientConsents` (`doctorUid ASC, status ASC`) index.
4. **Tighten minor frontend fail-closed App Check guard (optional, evaluate UX):**
   - Decide whether non-dev builds missing `VITE_RECAPTCHA_ENTERPRISE_SITE_KEY` should render `ConfigErrorScreen` (`category: 'app_check'`) rather than deferring failure to backend `401 app_check_required`.
5. **Reconcile documentation drift:**
   - Update `docs/PHASE_6_EXECUTION_REPORT.md` (committed SHA `f445311`, `9` moderate), `docs/CI_CD_GUIDE.md` (latest chunk sizes, `index.html` in `bundle-scan.js`), `docs/PRODUCTION_READINESS_CHECKLIST.md` (`424.64 kB` Firestore chunk, `asia-south1` finding, Delete Protection, live 1/10 indexes), `docs/DEPLOYMENT_RUNBOOK.md` (`asia-south1` note), `LIFECARE_DEVELOPMENT_STATUS.md`, and `README.md`.
   - Remove empty root `package-lock.json` if confirmed unused.
6. **Promote multi-emulator E2E (`auth,firestore,functions`) into repository CI (recommended follow-up):**
   - Replace the external scratch script with a cross-platform `demo-lifecare-ci` E2E test script inside the repo and add a CI job once P7-2 CI fix is green.
7. **Hold P7-3 (Staging Deploy) until:** P7-2 CI is 4/4 green AND the user completes Section 7 Steps 1–4 (isolated staging project, region sign-off, Blaze + budgets, domain, App Check key, SMTP).

---

## 9. P7-2 Remediation Addendum (`2026-12-29` — Original P7-1 Findings Preserved Above)

Local remediation completed without deployment, billing changes, production mutations, TTL activation, commits, or pushes. See [PHASE_7_P2_IMPLEMENTATION_REPORT.md](PHASE_7_P2_IMPLEMENTATION_REPORT.md) for full evidence.

| Original P7-1 Finding | P7-2 Action Taken | Updated Status |
| --- | --- | --- |
| CI `Backend` job failed at `Lint backend` (run `52311028223` on `f445311`) | Added standalone `eslint@^10.15.0` to `functions/package.json` `devDependencies`, updated `lint` script to local `eslint`, added `.firebaserc` to CI JSON check; verified clean `npm ci --prefix functions` + `lint` + `58/58` tests locally | **`PREPARED`** locally — **live GitHub Actions rerun still `BLOCKED` until commit/push** |
| Functions region mismatch (`us-central1` vs. live Firestore `asia-south1`) | Aligned `functions/index.js` and `frontend/src/services/apiClient.js` dev fallback to `asia-south1`; updated `scripts/bundle-scan.js` `EMULATOR_API_PATH` to catch `/us-central1/api` and `/asia-south1/api` without false-positiving on deployed URLs | **`READY`** locally — **production Functions deploy still `BLOCKED` on Blaze/env/staging** |
| Non-dev build missing `VITE_RECAPTCHA_ENTERPRISE_SITE_KEY` silently skipped App Check init | Added `resolveAppCheckSiteKey` in `firebaseConfig.js` and fail-closed `<ConfigErrorScreen />` (`category: 'app_check'`) handling in `firebase.js` + unit test | **`READY`** locally — **live App Check key still `BLOCKED`** |
| `firestore.indexes.json` `fieldOverrides: []` (TTL not declared in IaC) + unused `patientConsents` index | Added declarative TTL `fieldOverrides` entry for `rateLimits.expireAt` (`ttl: true`, `indexes: []`), validated via `firebase-tools@15.39.0` `validateSpec` (`10 indexes, 1 fieldOverrides`); documented `patientConsents (doctorUid, status)` safe for removal | **`PREPARED`** locally — **TTL NOT enabled in live `lifecare-b546d`; `9/10` indexes still `BLOCKED` on deploy approval** |
| Documentation drift (`8` vs `9` moderate, chunk sizes, `index.html`, region, Phase 5–7 status) | Reconciled `README.md`, `LIFECARE_DEVELOPMENT_STATUS.md`, `CI_CD_GUIDE.md`, `DEPLOYMENT_RUNBOOK.md`, `PRODUCTION_READINESS_CHECKLIST.md`, `STAGING_SETUP_GUIDE.md`, `OPERATIONS_AND_ROLLBACK.md`, `architecture.md`, and added addenda on `PHASE_5_FINAL_REPORT.md` & `PHASE_6_EXECUTION_REPORT.md` | **`READY`** |
| External infrastructure, staging project, domains, CSP API origin, SMTP, Delete Protection, PITR, backups, Cloud Armor, Monitoring, compliance, stale Hosting | Unchanged (out of scope for local P7-2) | Still **`BLOCKED`** / **`NOT VERIFIED`** |

**Updated Overall Verdict:** **`NOT READY FOR PRODUCTION DEPLOYMENT`** (code-level P7-2 remediation: **`PASS WITH CONDITIONS`** — pending commit/push for live CI confirmation and all external infrastructure prerequisites).
