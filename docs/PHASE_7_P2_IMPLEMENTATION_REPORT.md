# LifeCare — Phase 7 P7-2 Implementation & Verification Report

**Project:** LifeCare (`C:\Users\asmit\LifeCare`)
**Branch / Starting Commit:** `main` at `f445311f7e52c229b8e00cb920785ebe612221c8`
**Approved Target Region:** **`asia-south1` (Mumbai)** (matching live Firestore `(default)`)
**Date:** `2026-12-29`
**Git Actions:** Uncommitted local changes only (no commit, no push, no deploy, no billing change, no production mutation, no live TTL activation)

---

## 1. Executive Summary

All five P7-2 tasks (`P7-2A`–`P7-2E`) were executed locally without weakening any security control, test, lint rule, or CI gate, and without touching production Firebase resources or billing:

- **P7-2A (Backend CI failure):** Decoupled `functions` linting from `../frontend/node_modules` by adding `eslint@^10.15.0` directly to `functions/package.json` `devDependencies` and updating `lint` to invoke local `eslint`. Verified after a clean `npm ci --prefix functions`. Added `.firebaserc` to CI JSON validation. *(Live GitHub Actions rerun cannot happen until committed/pushed.)*
- **P7-2B (Documentation drift):** Reconciled `README.md`, `LIFECARE_DEVELOPMENT_STATUS.md`, `docs/CI_CD_GUIDE.md`, `docs/DEPLOYMENT_RUNBOOK.md`, `docs/PRODUCTION_READINESS_CHECKLIST.md`, `docs/STAGING_SETUP_GUIDE.md`, `docs/OPERATIONS_AND_ROLLBACK.md`, `docs/architecture.md`, and added historical reconciliation addenda on `docs/PHASE_5_FINAL_REPORT.md`, `docs/PHASE_6_EXECUTION_REPORT.md`, and `docs/PHASE_7_DEPLOYMENT_READINESS_AUDIT.md`.
- **P7-2C (Region alignment & App Check safeguard):** Aligned active local Cloud Functions region (`functions/index.js`) and local dev emulator fallback (`frontend/src/services/apiClient.js`) to **`asia-south1`**; updated `scripts/bundle-scan.js` `EMULATOR_API_PATH` to catch both `/us-central1/api` and `/asia-south1/api` without false-positiving on deployed `https://asia-south1-<projectId>.cloudfunctions.net/api`; added `resolveAppCheckSiteKey` so non-dev builds missing `VITE_RECAPTCHA_ENTERPRISE_SITE_KEY` fail closed to `<ConfigErrorScreen />` (`category: 'app_check'`) rather than booting silently without App Check.
- **P7-2D (Firestore indexes & declarative TTL):** Audited all `10` composite indexes against all live code queries (`9` used, `1` unused `patientConsents: doctorUid ASC, status ASC` recommended for safe removal); added local declarative TTL `fieldOverrides` entry for `rateLimits.expireAt` (`ttl: true`, `indexes: []`) in `firestore.indexes.json` and validated it via `firebase-tools@15.39.0`'s `FirestoreApi.validateSpec`. **TTL is NOT enabled on live `lifecare-b546d`.**
- **P7-2E (Final verification & independent review):** All executable local checks passed cleanly (`frontend` `110/110`, `functions` `58/58`, `preflight` `11/11`, Firestore Rules Emulator `15/15`, lint clean, smoke build `805ms` with zero `>500 kB` warnings, bundle scan `22` files / `0` hits, secret scan `339` files / `0` hits, `validateSpec` OK, JSON `5/5`, `git diff --check` exit `0`).

### Final Verdict: **`PASS WITH CONDITIONS`** *(for local P7-2 implementation)*
### Deployment Readiness Verdict: **`NOT READY FOR PRODUCTION DEPLOYMENT`** *(no staging project; external prerequisites pending; live CI rerun pending push)*

---

## 2. Task-by-Task Results (P7-2A through P7-2E)

| Task | Status | Evidence Summary |
| --- | --- | --- |
| **P7-2A** Fix backend GitHub Actions CI | **PASS (local; live rerun pending push)** | `eslint@^10.15.0` added to `functions/package.json` `devDependencies` (locked `10.15.0`); `npm ci --prefix functions --prefer-offline` (`added 418 packages in 35s`) + `npm --prefix functions run lint` exited `0`; `.firebaserc` added to CI JSON check; entire `.github/workflows/ci.yml` reviewed for clean-runner compatibility. |
| **P7-2B** Resolve documentation drift | **PASS** | Updated living docs with exact P7-2E counts, chunk sizes, `index.html` bundle-scan coverage, `asia-south1` region, `8–9` moderate `uuid` explanation, live `lifecare-b546d` audit findings, and external blockers; preserved historical evidence via dated addenda. |
| **P7-2C** Firebase config & App Check | **PASS** | `functions/index.js` & `apiClient.js` aligned to `asia-south1`; `bundle-scan.js` catches both `/us-central1/api` and `/asia-south1/api`; `resolveAppCheckSiteKey` + `firebase.js` fail closed on missing non-dev site key; 3 targeted tests added (`firebaseConfig.test.js`, `apiClient.test.js`, `preflight.test.js`). |
| **P7-2D** Firestore indexes & TTL | **PASS** | Full query-to-index matrix verified; unused `patientConsents (doctorUid, status)` index recommended safe for removal (kept unmodified pending approval); declarative `fieldOverrides` TTL for `rateLimits.expireAt` (`ttl: true`, `indexes: []`) added locally and passed `firebase-tools@15.39.0` `validateSpec`. Live TTL **NOT** enabled. |
| **P7-2E** Final verification & independent review | **PASS WITH CONDITIONS** | All executable suites green. Two items could not be executed locally: (1) live GitHub Actions rerun (no commit/push permitted), and (2) multi-emulator E2E (`auth,firestore,functions` — no cross-platform E2E harness committed in repo yet). |

---

## 3. Files Changed and Reasons

### Code, Config, CI & Tests (12 files)
- [functions/package.json](../functions/package.json) & [functions/package-lock.json](../functions/package-lock.json) — Added `eslint@^10.15.0` (locked `10.15.0`) to `devDependencies`; changed `lint` from `node ../frontend/node_modules/eslint/bin/eslint.js ...` to standalone `eslint --config eslint.config.js index.js src scripts test`. (`P7-2A`)
- [.github/workflows/ci.yml](../.github/workflows/ci.yml) — Added `.firebaserc` to the `backend` job's JSON validation step. (`P7-2A`)
- [functions/index.js](../functions/index.js) — Aligned `exports.api` `region` from `'us-central1'` to `'asia-south1'` (matching live Firestore `(default)` in Mumbai); updated TTL comment to reflect local declarative `fieldOverrides`. (`P7-2C`, `P7-2D`)
- [frontend/src/services/apiClient.js](../frontend/src/services/apiClient.js) — Aligned dev-only Functions emulator fallback path from `/us-central1/api` to `/asia-south1/api`. (`P7-2C`)
- [frontend/src/firebase/firebaseConfig.js](../frontend/src/firebase/firebaseConfig.js) — Added `resolveAppCheckSiteKey(env, { requireSiteKey })`. (`P7-2C`)
- [frontend/src/firebase/firebase.js](../frontend/src/firebase/firebase.js) — Required `VITE_RECAPTCHA_ENTERPRISE_SITE_KEY` when `!import.meta.env.DEV`, clearing `auth`/`db`/`appCheck` and routing to `<ConfigErrorScreen />` (`category: 'app_check'`) if missing. (`P7-2C`)
- [scripts/bundle-scan.js](../scripts/bundle-scan.js) — Updated `EMULATOR_API_PATH` from `/us-central1\/api/` to `/\/(?:us-central1|asia-south1)\/api\b/` so both emulator regions are caught without flagging deployed `https://asia-south1-<projectId>.cloudfunctions.net/api`. (`P7-2C`)
- [firestore.indexes.json](../firestore.indexes.json) — Added declarative TTL `fieldOverrides` entry for `rateLimits.expireAt` (`ttl: true`, `indexes: []`). **Local only — NOT deployed.** (`P7-2D`)
- [frontend/src/firebase/firebaseConfig.test.js](../frontend/src/firebase/firebaseConfig.test.js) — Added test for `resolveAppCheckSiteKey` fail-closed non-dev behavior and optional dev behavior. (`P7-2C`)
- [frontend/src/services/apiClient.test.js](../frontend/src/services/apiClient.test.js) — Added test verifying `asia-south1/api` dev emulator fallback. (`P7-2C`)
- [scripts/preflight.test.js](../scripts/preflight.test.js) — Updated synthetic `VITE_API_BASE_URL` fixture to `asia-south1`; added regression test proving `EMULATOR_API_PATH` catches `/asia-south1/api` and `/us-central1/api` without flagging deployed `https://asia-south1-<projectId>.cloudfunctions.net/api`. (`P7-2C`)

### Documentation (12 files)
- [README.md](../README.md), [LIFECARE_DEVELOPMENT_STATUS.md](../LIFECARE_DEVELOPMENT_STATUS.md) — Replaced outdated Phase 2/3 and Phase 5 snapshots with accurate Phase 7 P7-2 status.
- [docs/CI_CD_GUIDE.md](CI_CD_GUIDE.md) — Updated standalone ESLint, `.firebaserc` JSON check, `index.html` + dual-region `bundle-scan.js`, and latest verified chunk sizes.
- [docs/DEPLOYMENT_RUNBOOK.md](DEPLOYMENT_RUNBOOK.md), [docs/STAGING_SETUP_GUIDE.md](STAGING_SETUP_GUIDE.md), [docs/OPERATIONS_AND_ROLLBACK.md](OPERATIONS_AND_ROLLBACK.md), [docs/PRODUCTION_READINESS_CHECKLIST.md](PRODUCTION_READINESS_CHECKLIST.md), [docs/architecture.md](architecture.md) — Aligned to `asia-south1`, documented declarative TTL warning, live `lifecare-b546d` audit findings, and updated bundle/audit metrics.
- [docs/PHASE_5_FINAL_REPORT.md](PHASE_5_FINAL_REPORT.md), [docs/PHASE_6_EXECUTION_REPORT.md](PHASE_6_EXECUTION_REPORT.md), [docs/PHASE_7_DEPLOYMENT_READINESS_AUDIT.md](PHASE_7_DEPLOYMENT_READINESS_AUDIT.md) — Preserved historical findings verbatim and appended dated reconciliation addenda.
- `docs/PHASE_7_P2_IMPLEMENTATION_REPORT.md` — This report.

---

## 4. CI Failure Root Cause & Fix (`P7-2A`)

- **Observed failure:** GitHub Actions run [`52311028223`](https://github.com/kouravasmit-cell/LifeCare/actions/runs/52311028223) on `f445311f7e52c229b8e00cb920785ebe612221c8` passed `Hygiene` (`5s`), `Frontend` (`22s`), and `Firestore Rules Emulator` (`45s`, Node `22` + Temurin JDK `25`), and failed `Backend` at Step 5 (`Lint backend`, skipping Steps 6–10).
- **Root cause:** `functions/package.json` invoked `node ../frontend/node_modules/eslint/bin/eslint.js`, while the `backend` CI job only installs `functions` dependencies (`npm ci --prefix functions`). (`functions/eslint.config.js` has zero external plugin imports.)
- **Fix:** Added `eslint@^10.15.0` (locked `10.15.0`, compatible with `node: ^20.19.0 || ^22.13.0 || >=24`) to `functions/package.json` `devDependencies` and switched `lint` to `eslint --config eslint.config.js index.js src scripts test`.
- **Clean-runner YAML review (`.github/workflows/ci.yml`):**
  - `hygiene`: `fetch-depth: 2`, `git diff --check HEAD~1 HEAD`, `scripts/secret-scan.js` — self-contained (zero `frontend`/`functions` node_modules required).
  - `frontend`: `npm ci --prefix frontend`, `lint`, `test`, synthetic CI smoke `build` (`resolveAppCheckSiteKey` runs at browser runtime, NOT Vite build time, so CI build stays green without inventing a fake App Check key), `bundle-scan.js`, `audit --omit=dev --audit-level=high` — self-contained.
  - `backend`: `npm ci --prefix functions`, standalone `lint`, `test`, JSON validation (now includes `.firebaserc`), `node --test scripts/preflight.test.js`, `audit --omit=dev --audit-level=high`, informational audit — self-contained.
  - `firestore-rules`: `npm ci --prefix functions`, Temurin JDK `25`, pinned `firebase-tools@15.39.0`, `firebase emulators:exec --only firestore --project demo-lifecare-ci` — self-contained (already verified green on GitHub Actions).
  - All 3 actions remain SHA-pinned (`# v4`); `permissions: { contents: read }`; zero deploy secrets.
- **GitHub Actions status disclaimer:** **No new GitHub Actions run was triggered** because commits and pushes are forbidden in P7-2. Live CI status on `origin/main` remains `failure` on `f445311` until P7-2 is committed and pushed.

---

## 5. Region Alignment Evidence (`P7-2C`)

Classification of **every** `us-central1` reference discovered via `git grep -n "us-central1"`:

| Location | Classification | Action Taken |
| --- | --- | --- |
| `functions/index.js:40` | Active code | **Changed** `'us-central1'` → `'asia-south1'` |
| `frontend/src/services/apiClient.js:51` | Active dev fallback | **Changed** `/us-central1/api` → `/asia-south1/api` |
| `scripts/bundle-scan.js:14` | Active security scanner | **Changed** to `/\/(?:us-central1|asia-south1)\/api\b/` (blocks both emulator paths; allows deployed `https://asia-south1-<projectId>.cloudfunctions.net/api`) |
| `scripts/preflight.test.js:21` | Test fixture | **Changed** to `asia-south1` + added dual-region scanner regression test |
| `docs/architecture.md`, `DEPLOYMENT_RUNBOOK.md`, `OPERATIONS_AND_ROLLBACK.md`, `PRODUCTION_READINESS_CHECKLIST.md`, `STAGING_SETUP_GUIDE.md` | Living operational docs | **Updated** to `asia-south1` |
| `docs/PHASE_5_SECURITY_AND_TESTING_REPORT.md`, `PHASE_6_EXECUTION_PLAN.md`, `PHASE_6_EXECUTION_REPORT.md`, `PHASE_7_DEPLOYMENT_READINESS_AUDIT.md` | Historical audit records | **Preserved** original lines verbatim; addenda explain P7-2 alignment |
| `.agents/skills/**`, `.claude/skills/**` | Unrelated third-party skill docs | Left untouched |

*No deployed Cloud Functions exist/were altered, and live Firestore `(default)` in `asia-south1` was not touched.*

---

## 6. Firebase Configuration & App Check Review (`P7-2C`)

- **Missing Firebase config in non-dev builds:** `resolveFirebaseConfig(import.meta.env, devEmulatorDefaults)` throws when `devEmulatorDefaults` is `null` (`!import.meta.env.DEV`) and any of the 6 required `VITE_FIREBASE_*` keys is blank; `firebase.js` sets `firebaseConfigError` (`category: 'config'`) and renders accessible `<ConfigErrorScreen />` without connecting to `lifecare-b546d`.
- **Missing App Check config in non-dev builds (gap closed):** Previously `firebase.js` silently skipped `initializeAppCheck` if `VITE_RECAPTCHA_ENTERPRISE_SITE_KEY` was omitted outside `preflight.js`. Now `resolveAppCheckSiteKey(import.meta.env, { requireSiteKey: !import.meta.env.DEV })` throws in non-dev builds, nulls out `auth`/`db`/`appCheck`, and renders `<ConfigErrorScreen />` (`category: 'app_check'`). Local dev/emulator mode (`import.meta.env.DEV === true`) stays optional.
- **Debug tokens:** Strictly inside `if (import.meta.env.DEV)`; dead-code-eliminated from production builds and blocked by `bundle-scan.js` & `preflight.js`.
- **Backend App Check & env guards:** `functions/src/middleware/appCheck.js` and `functions/src/lib/env.js` stay fail-closed (`REQUIRE_APP_CHECK=true` default in hosted cloud; `/health` exempt; `K_CONFIGURATION`/`GAE_ENV` defeat leaked `NODE_ENV=development`). `scripts/preflight.js` rejects `REQUIRE_APP_CHECK=false` and `REQUIRE_EMAIL_VERIFICATION=false`. No fabricated keys or credentials were added anywhere.
- **Emulators:** Local Auth (`127.0.0.1:9099`), Firestore (`127.0.0.1:8080`), and Functions (`127.0.0.1:5001/<projectId>/asia-south1/api`) behavior preserved; `VITE_USE_FIREBASE_EMULATORS=false` still disables dev Functions fallback cleanly.

---

## 7. Firestore Indexes & Declarative TTL Review (`P7-2D`)

| # | Collection | Fields | Used By | Live on `lifecare-b546d`? | Recommendation |
| --- | --- | --- | --- | --- | --- |
| 1 | `medicalRecords` | `patientUid ASC, createdAt DESC` | `medicalRecordsService.js` | **YES** (only live index) | Keep |
| 2 | `medicalRecords` | `patientUid ASC, category ASC, createdAt DESC` | `recordAccessService.js:440` (`in` + `orderBy`) | **NO (missing)** | Deploy |
| 3 | `doctorDirectory` | `status ASC, fullName ASC` | `doctorService.js:675` | **NO (missing)** | Deploy |
| 4 | `doctors` | `status ASC, createdAt DESC` | `adminService.js:35-53` | **NO (missing)** | Deploy |
| 5 | `patientConsents` | `patientUid ASC, createdAt DESC` | `consentService.js:184` | **NO (missing)** | Deploy |
| 6 | `patientConsents` | `doctorUid ASC, status ASC, createdAt DESC` | `recordAccessService.js:112` | **NO (missing)** | Deploy |
| 7 | `patientConsents` | `doctorUid ASC, status ASC` | **NONE** (no query omits `orderBy('createdAt', 'desc')`) | **NO (not deployed)** | **Safe to remove** in a future cleanup (Firestore merges single-field indexes for pure equality, and Index #6 shares the same prefix) — left intact here to avoid unrequested index deletion |
| 8 | `auditLogs` | `eventType ASC, timestamp DESC` | `adminService.js:631-652` | **NO (missing)** | Deploy |
| 9 | `auditLogs` | `doctorUid ASC, timestamp DESC` | `auditService.js:37-39` | **NO (missing)** | Deploy |
| 10 | `auditLogs` | `patientUid ASC, timestamp DESC` | `auditService.js:37-39` | **NO (missing)** | Deploy |

- **Declarative TTL (`rateLimits.expireAt`):**
  - Schema verified against `firebase-tools@15.39.0` (`lib/firestore/api.js`): `"fieldOverrides": [{ "collectionGroup": "rateLimits", "fieldPath": "expireAt", "ttl": true, "indexes": [] }]`.
  - Validated locally with `new FirestoreApi().validateSpec(idx)` → **`OK: 10 indexes, 1 fieldOverrides`**.
  - `"indexes": []` exempts `expireAt` from single-field indexing per official Firestore best practice (avoids TTL deletion index churn; `rateLimits` is strictly point-accessed by SHA-256 doc ID, never queried on `expireAt`).
  - **CRITICAL:** **TTL is NOT enabled in live `lifecare-b546d`.** Deploying `firestore:indexes` activates TTL and permanently deletes expired `rateLimits` documents asynchronously (~24h window); require explicit approval before running `firebase deploy --only firestore:indexes`.

---

## 8. Full Verification Table (Exact Results, `2026-12-29`)

| Check | Exact Result |
| --- | --- |
| `npm.cmd ci --prefix functions --prefer-offline` | **PASS** (exit `0`; `added 418 packages in 35s`) |
| `npm.cmd --prefix functions run lint` (standalone `eslint@10.15.0`) | **PASS** (exit `0`; `0` errors / `0` warnings) |
| `npm.cmd --prefix functions test` | **PASS (`58/58`, `11/11` suites, `2.22s`)** |
| `npm.cmd --prefix frontend run lint` | **PASS** (exit `0`; `0` errors / `0` warnings) |
| `npm.cmd --prefix frontend run test` | **PASS (`110/110`, `7/7` files, `8.30s`)** |
| `npm.cmd --prefix frontend run build` *(synthetic CI smoke config)* | **PASS (`805ms`, zero `>500 kB` warnings)** — `index-BG9nIKc5.js` `75.20 kB` (`19.81 kB` gzip), `firebase-core-0JiVcSqV.js` `102.98 kB` (`35.67 kB` gzip), `firebase-auth-9rsFlKjn.js` `87.39 kB` (`25.68 kB` gzip), `react-vendor-B8Zy57sI.js` `311.44 kB` (`98.40 kB` gzip), `firebase-firestore-CaAaAQEH.js` `424.63 kB` (`124.04 kB` gzip) |
| `node scripts/bundle-scan.js` | **PASS** (`22` files scanned, `0` findings) |
| `node --test scripts/preflight.test.js` | **PASS (`11/11`, `1/1` suite, `254ms`)** |
| `node scripts/secret-scan.js` | **PASS** (`339` files scanned, `0` unexpected hits) |
| `firebase.cmd emulators:exec --only firestore --project demo-lifecare-ci "npm.cmd --prefix functions run test:rules"` | **PASS (`15/15`, `5.90s`, standard edition)** |
| `firebase-tools` `FirestoreApi.validateSpec` on `firestore.indexes.json` | **PASS** (`10 indexes, 1 fieldOverrides`) |
| JSON validation (`.firebaserc`, `firebase.json`, `firestore.indexes.json`, `frontend/package.json`, `functions/package.json`) | **PASS (`5/5` OK)** |
| `git diff --check` | **PASS** (exit `0`; normal LF/CRLF warnings on Windows) |
| `npm.cmd --prefix frontend audit --omit=dev` | **PASS (`0` vulnerabilities)** |
| `npm.cmd --prefix functions audit --omit=dev` | **WARN (`8` moderate post-`npm ci`; `9` moderate earlier same session)** — single `uuid <11.1.1` / `GHSA-w5hq-g745-h8pq` advisory; zero High/Critical |
| `npm.cmd --prefix functions ls firebase-functions firebase-admin uuid --all` | **PASS** (exit `0`; `firebase-functions@6.6.0`, `firebase-admin@13.10.0`, `uuid@9.0.1` deduped) |
| Multi-emulator E2E (`auth,firestore,functions`) | **NOT EXECUTED** — no cross-platform E2E script exists inside the repository (previous scratch harness lived outside repo) |
| Live GitHub Actions CI rerun | **NOT EXECUTED** — no commit/push allowed in P7-2; run `52311028223` on `f445311` remains `failure` until pushed |

---

## 9. Independent Review & Regression Check

- **Phase 5 security controls intact:** Zero modifications to `firestore.rules`, `functions/src/**`, or `functions/scripts/bootstrapAdmin.js` (`authSyncVersion`, `adminGen`/`activeGeneration`, CORS, rate limiting, email verification, App Check backend middleware, audit logging, and cursor pagination are 100% untouched).
- **No secrets or unintended artifacts:** `secret-scan.js` scanned `339` files with `0` hits; `bundle-scan.js` scanned `22` files with `0` hits; `frontend/dist` holds only synthetic non-deployable CI smoke build output (rebuild with real `.env.staging` / `.env.production` before any deploy).
- **No weakened gates:** All existing tests, rules, lint rules, and CI steps were preserved or tightened (added `.firebaserc` JSON check, standalone ESLint, dual-region bundle scan, and non-dev App Check fail-closed guard).
- **Remaining vulnerabilities & warnings:**
  - `functions/`: **`8–9` moderate** transitive advisories (`uuid@9.0.1` / `GHSA-w5hq-g745-h8pq`; peer-blocked on `firebase-functions@6.6.0` which requires `firebase-admin ^11.10.0 || ^12.0.0 || ^13.0.0`). Advisory count fluctuates between `8` and `9` depending on whether npm includes `firebase-functions` via peer traversal.
  - Local toolchain warnings: host Node `v26.15.0` vs. `engines.node: "22"`, JDK `21.0.10` (`firebase-tools@16` drops `< 25`), `npm warn install-scripts` for `@firebase/util` and `protobufjs`, `node-domexception` / `uuid@9.0.1` deprecation notices, missing `gcloud` and `gh`.

---

## 10. Remaining External Prerequisites & Deployment Blockers

1. Commit & push P7-2 changes (after user review) to confirm all **4/4** GitHub Actions jobs pass live, then enable branch protection on `main`.
2. Create isolated **staging** Firebase project in approved region + Blaze plan + budget alerts + `.firebaserc` `"staging"` alias.
3. Confirm/enable **Blaze plan**, **Cloud Functions API**, **budget alerts (50%/90%/100%)**, and **least-privilege IAM** on `lifecare-b546d`.
4. Decide custom HTTPS domains, DNS/TLS, `ALLOWED_ORIGINS`, Firebase Auth **Authorized Domains**, HSTS `includeSubDomains` check, and add exact deployed API origin to `firebase.json` Hosting CSP `connect-src`.
5. Provision separate staging and production **reCAPTCHA Enterprise** site keys + Firebase App Check registration (`VITE_RECAPTCHA_ENTERPRISE_SITE_KEY`).
6. Configure verified sender domain / **custom SMTP** (SPF/DKIM/DMARC) and Auth email verification templates.
7. Enable live Firestore **Delete Protection**, **PITR (7-day)**, **daily locked GCS backups** + non-prod restore drill, deploy **`9` missing composite indexes**, and obtain explicit approval before activating **`rateLimits.expireAt` TTL**.
8. Provision **Cloud Armor + External ALB** (or API Gateway), **Cloud Monitoring** uptime check (`/health`) and log-based security alerts, complete legal/privacy compliance review for `asia-south1`, replace stale `2026-12-10` Hosting release, and pass full staging + production synthetic canary smoke tests.
9. Conditional: private Cloud Storage (`storage.rules`, malware scanning, signed URLs) if file uploads enter launch scope; external medical council registry API if automated verification is mandated.

---

## 11. Deferred Work

- Cross-platform repo-committed multi-emulator E2E harness (`auth,firestore,functions` on `demo-lifecare-ci`) + CI job.
- Removal of unused `patientConsents` (`doctorUid ASC, status ASC`) composite index (recommended safe, deferred for explicit approval).
- Removal of empty root `package-lock.json` (`packages: 0`).
- Upstream `firebase-functions` upgrade compatible with `firebase-admin@^14.0.0` (resolves `uuid <11.1.1`).
- Live staging CSP tuning (verify `style-src 'self' 'unsafe-inline'` necessity for reCAPTCHA Enterprise).

---

## 12. Final Verdict

- **Phase 7 P7-2 Local Implementation & Verification:** **`PASS WITH CONDITIONS`** *(all 5 tasks completed locally; live CI rerun awaits commit/push; multi-emulator E2E harness deferred)*
- **Production / Staging Deployment Readiness:** **`NOT READY FOR PRODUCTION DEPLOYMENT`** *(external infrastructure, billing, keys, domains, compliance, backups, and live staging verification remain blocked)*
