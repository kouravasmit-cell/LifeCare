# LifeCare — Phase 8, P8-6: Staging Deployment Preflight Report

**Project:** LifeCare (`C:\Users\asmit\LifeCare`)
**Baseline Commit:** `54ec1c47b12ec0acaf5f45b08a4df7ce8f41d26e`
**Date:** `2026-12-29`
**Status:** **Implemented locally & verified (`PASS` offline)** — actual staging deployment **BLOCKED** pending owner approval and real staging project creation.

---

## 1. Complete 19-Point Preflight Safeguard Matrix (`scripts/preflight.js`)

| # | Preflight Check | Enforced? | Behavior |
| --- | --- | --- | --- |
| 1 | Explicit staging project ID (`--env staging --project <ID>`) | **Yes** | Rejects missing ID, malformed shape, `demo-*`, and `lifecare-b546d`. |
| 2 | Correct project number | **Yes** | Rejects `585872778176` in staging; **requires** `585872778176` in production. |
| 3 | Correct region (`asia-south1`) | **Yes** | Enforced on `*.cloudfunctions.net`, deterministic Gen 2 `*.run.app`, and `functions/index.js`. |
| 4 | Correct Firebase Auth domain | **Yes** | Exact `<projectId>.firebaseapp.com` / `.web.app` or explicit non-Firebase `ALLOWED_CUSTOM_AUTH_DOMAIN` opt-in (with `isPlaceholder()` check). |
| 5 | Correct App ID & sender ID | **Yes** | Web App ID format + exact match against numeric `VITE_FIREBASE_MESSAGING_SENDER_ID`. |
| 6 | Correct Storage bucket | **Yes** | Exact `<projectId>.firebasestorage.app` or `.appspot.com` only. |
| 7 | Correct API origin | **Yes** | Exact HTTPS URL (no loopback/query/hash/trailing-dot/opaque `*.a.run.app`). |
| 8 | Correct Hosting target | **Yes (P8-3/P8-6)** | `resolveHostingConfig()` requires matching target entry in `firebase.json`, SPA rewrite `**` → `/index.html`, and valid isolated `.firebaserc` `targets.<projectId>.hosting.<env>` (rejects shared/prod/placeholder/`demo-*` sites). |
| 9 | Correct CSP | **Yes** | Duplicate/ambiguous `"**"` or route rules fail closed; `"**"` mandatory; every CSP route enforces `connect-src`, exact `apiOrigin`, inherited root directives, HTTPS-only, no wildcards/placeholders/`'unsafe-inline'`/`'unsafe-eval'` in script directives, `object-src 'none'`, `frame-ancestors 'none'`. |
| 10 | Correct CORS allowlist (`ALLOWED_ORIGINS`) | **Yes** | Exact HTTPS origins only; rejects wildcards/trailing slashes/prod IDs in staging/staging IDs in prod. |
| 11 | Required App Check settings | **Yes** | Requires `VITE_RECAPTCHA_ENTERPRISE_SITE_KEY` + explicit `REQUIRE_APP_CHECK=true` + rejects debug tokens. |
| 12 | Required environment variables | **Yes** | All 8 `REQUIRED_FRONTEND_ENV`, `ALLOWED_ORIGINS`, `REQUIRE_APP_CHECK=true`, `REQUIRE_EMAIL_VERIFICATION=true`. |
| 13 | No production secrets in staging | **Yes** | Scans `VITE_*`, `ALLOWED_ORIGINS`, and `functions/.env*` for PEM/API-key/PAT/AWS/JWT/debug patterns; blocks unscoped `.env`/`.env.local`/alias files; validates dual-source `GOOGLE_APPLICATION_CREDENTIALS` (Windows case-insensitive + symlink/junction blocking + SA email + `crypto.createPrivateKey()`). |
| 14 | No cross-env project references | **Yes (P8-3/P8-6)** | Rejects prod ID/number in staging **and** staging alias/`lifecare-staging` in production across env vars, CSP, GAC, and Hosting targets. |
| 15 | Correct Firestore indexes | **Yes (P8-6)** | `validateFirestoreIndexes()` validates `collectionGroup`, `queryScope`, non-empty `fields`, valid `order`/`arrayConfig`, and `fieldOverrides` structure. |
| 16 | Correct Functions configuration | **Yes (P8-6)** | `validateFunctionsConfig()` requires `source: "functions"`, `ignore` excluding `node_modules`/`test`/`scripts`, `functions/index.js` pinning `region: 'asia-south1'` and `cors: false`. |
| 17 | Required GitHub Actions checks | **Documented gate** | Preflight stays strictly offline (no network calls). Operator must confirm `4/4 success` CI run for target commit SHA before deploying (`54ec1c4` passed run `52454588930`). |
| 18 | Clean build output | **Yes** | Runs `scanDistDirectory()` (`index.html` + `assets/*.{js,css}`), blocking loopback/emulator/demo-key/opaque-run-app/prod-ID/prod-number leaks in staging. |
| 19 | No accidental production deploy target | **Yes (P8-3)** | `.firebaserc` `"default"` removed (`"production": "lifecare-b546d"` only); real repo fails closed for both staging (`Missing "staging" alias`, placeholder CSP) and production (`E27`: missing `targets` + API origin). |

## 2. Test Coverage Added (`scripts/preflight.test.js`)

New test `P8-3 / P8-6` (`22` → **`23`** total tests) covers:
- Valid isolated targeted `staging` and `production` configs pass.
- Staging project identifier rejected inside production (`ALLOWED_ORIGINS`).
- Wrong project number rejected inside production (`VITE_FIREBASE_MESSAGING_SENDER_ID`, `VITE_FIREBASE_APP_ID`).
- Production / shared Hosting site ID rejected inside staging target.
- Missing SPA rewrite, placeholder CSP origin (`https://<STAGING_API_ORIGIN_PLACEHOLDER>`), missing `functions.ignore` (`node_modules`), wrong `functions/index.js` region/CORS, invalid `firestore.indexes.json` `queryScope`/`fields`/`fieldOverrides`.
- **Actual repository root** fails closed for `--env staging` (no invented alias/site/API).

All prior negative tests (missing project ID, wrong project ID, prod project in staging, wrong API origin, invalid CSP, missing App Check, missing env vars, invalid SA JSON, CLI exit codes) remain green.

## 3. Exact Local Verification Results (`2026-12-29`)

| Check | Exact Result | Exit Code |
| --- | --- | --- |
| `node --test scripts/preflight.test.js` | **PASS** — `23/23` (`0` fail, `0` skipped, `1668.1041ms`) | `0` |
| `npm.cmd --prefix frontend run lint` | **PASS** | `0` |
| `npm.cmd --prefix frontend run test` | **PASS** — `110/110` (`7/7` files, `7.66s`) | `0` |
| `npm.cmd --prefix frontend run build` *(no env vars — non-deployable local check)* | **PASS** — `274ms`, zero `>500 kB` warnings | `0` |
| `npm.cmd --prefix functions run lint` | **PASS** — standalone `eslint@10.15.0` | `0` |
| `npm.cmd --prefix functions run test` | **PASS** — `58/58` (`11/11` suites, `2040.3786ms`) | `0` |
| Firestore Rules Emulator (`demo-lifecare-ci`) | **PASS** — `15/15` (`6326.9172ms`, standard edition; JDK `21.0.10` notice) | `0` |
| `node scripts/bundle-scan.js` | **PASS** — `22` files scanned, `0` findings | `0` |
| `node scripts/secret-scan.js` | **PASS** — `354` files scanned, `0` unexpected hit(s) | `0` |
| JSON validation (`.firebaserc`, `firebase.json`, `firestore.indexes.json`, `frontend/package.json`, `functions/package.json`) | **PASS** — `5/5` valid JSON | `0` |
| Production compatibility probe (`probe-e19b.js`) | **PASS** — `{"ok":true,"env":"production","project":"lifecare-b546d","errors":[],"warnings":[]}` | `0` |
| Staging/adversarial probes (`probe-p7-3b.js`) | **PASS** — `E27` now also reports missing `.firebaserc` `targets."lifecare-b546d".hosting."production"` | `0` |
| `git diff --check` | **PASS** (normal Windows LF/CRLF notices only) | `0` |

## 4. P8-7 Owner Approval Gate (STOPPED HERE)

**Before executing ANY staging project creation, billing change, live configuration, or deployment, explicit owner approval is required for:**
- **Exact staging project ID & number:** *(to be chosen by owner — e.g., `lifecare-staging-<unique-suffix>`)*
- **Project ownership & billing:** Owner confirms MFA-protected account ownership, Blaze link, monthly budget cap (`50% / 90% / 100%` alerts — does not auto-cap), and Artifact Registry cleanup policy.
- **IAM:** Runtime SA (`lifecare-api-runtime@<STAGING_ID>.iam.gserviceaccount.com`) + staging-only deploy operator roles (zero prod access).
- **Region & services:** `asia-south1`, Firestore `STANDARD` (`DELETE_PROTECTION` enabled, PITR off continuously), Functions Gen 2 `exports.api`, Hosting target `hosting:staging`, Auth `Email/Password` only, separate reCAPTCHA Enterprise App Check key, sandbox SMTP.
- **Indexes & TTL decision:** Confirm removing or keeping unused `patientConsents (doctorUid, status)` index; explicitly approve `rateLimits.expireAt` TTL activation on staging.
- **Planned commands after approval (explicit `--project <REAL_STAGING_ID>` everywhere):**
  1. `firebase.cmd target:apply hosting staging <REAL_STAGING_SITE_ID> --project <REAL_STAGING_ID>`
  2. `npm.cmd --prefix frontend run build -- --mode staging`
  3. `node scripts/preflight.js --env staging --project <REAL_STAGING_ID>` *(must exit `0`)*
  4. `firebase.cmd deploy --only firestore:rules,firestore:indexes --project <REAL_STAGING_ID>`
  5. Verify all composite indexes reach `READY`
  6. `firebase.cmd deploy --only functions:api --project <REAL_STAGING_ID>`
  7. `firebase.cmd deploy --only hosting:staging --project <REAL_STAGING_ID>`
  8. Out-of-band `bootstrapAdmin.js` with `GCLOUD_PROJECT=<REAL_STAGING_ID>` for synthetic canary admin only.
- **Rollback plan:** Hosting release rollback, Cloud Run revision traffic pin, prior `firestore.rules` redeploy; full staging project shutdown only after double-checking `projectId !== lifecare-b546d`.
