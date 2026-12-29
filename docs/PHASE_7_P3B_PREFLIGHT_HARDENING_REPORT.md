# LifeCare — Phase 7, P7-3B: Deployment Preflight & Environment Isolation Hardening Report

**Project:** LifeCare (`C:\Users\asmit\LifeCare`)
**Branch / Starting Commit:** `main` at `390a93a7a55fe56e6a4e83fa941fcf2e66c87e69`
**Date:** `2026-12-29`
**Git / Infra Actions:** Local-only changes (**no** Firebase project created, **no** billing enabled, **no** deploys, **no** `.firebaserc` or `firebase.json` edits, **no** credentials/keys generated, **no** commits/pushes)

---

## 1. Original Vulnerabilities (from P7-3A Audit)

1. **Cross-wired production values passed staging preflight (`High`):** Running `runPreflight` with `--env staging --project lifecare-stg-check` (`_internalSkipBundleScan: true`) returned **`ok: true`** even when `VITE_FIREBASE_AUTH_DOMAIN`, `VITE_FIREBASE_STORAGE_BUCKET`, `VITE_FIREBASE_MESSAGING_SENDER_ID` (`585872778176`), `VITE_FIREBASE_APP_ID` (`1:585872778176:web:a028710bd01f8b70685e25`), `VITE_API_BASE_URL`, and `ALLOWED_ORIGINS` all pointed directly at production (`lifecare-b546d` / `585872778176`).
2. **Production project number absent from bundle scanner (`Medium`):** `scripts/bundle-scan.js` detected `lifecare-b546d` only, missing `585872778176` (`messagingSenderId` / `appId`).
3. **Unscoped `functions/.env` unchecked (`High`):** Firebase CLI loads unscoped `functions/.env` into **every** project deploy (`staging` and `production`); `preflight.js` only inspected `functions/.env.<projectId>`.
4. **Missing `.firebaserc` `"staging"` alias was warning-only (`Medium`):** Staging preflight did not hard-fail when `.firebaserc` lacked an isolated `"staging"` alias.
5. **`demo-*` emulator project IDs accepted (`Medium`):** The regex `/^[a-z][a-z0-9-]{4,29}$/` permitted `demo-lifecare-ci` as a staging/production target.
6. **Implicit `REQUIRE_APP_CHECK` / `REQUIRE_EMAIL_VERIFICATION` omission (`Low–Med`):** Omitting the flags passed preflight rather than requiring explicit `"true"` configuration.
7. **No Hosting CSP `connect-src` isolation check (`Medium`):** `preflight.js` did not verify that `firebase.json` `connect-src` excludes production API origins during staging, forbids broad wildcards, or explicitly permits `VITE_API_BASE_URL`'s origin.
8. **No `GOOGLE_APPLICATION_CREDENTIALS` cross-project/repo-path check (`Medium`):** `preflight.js` did not check whether `GOOGLE_APPLICATION_CREDENTIALS` pointed inside the repository or referenced `lifecare-b546d` during staging.
9. **Wrong-project production guard & Cloud Functions region check absent (`Low–Med`):** `--env production` did not enforce `--project === lifecare-b546d`, and `VITE_API_BASE_URL` did not check `asia-south1` or matching project segment on `*.cloudfunctions.net`.

---

## 2. Fixes Implemented

### [scripts/preflight.js](../scripts/preflight.js)
- **Project identity validation (`P7-3B-1`):**
  - Added constants `PRODUCTION_PROJECT_NUMBER = '585872778176'` and `EXPECTED_FUNCTIONS_REGION = 'asia-south1'`.
  - Refused `demo-*` project IDs in `--project`, `VITE_FIREBASE_PROJECT_ID`, and `.firebaserc` `"staging"` alias.
  - Refused `--env production` targeting any project other than `lifecare-b546d` (preserving `--env staging` refusal of `lifecare-b546d`).
  - Rejected `lifecare-b546d` and `585872778176` across **all** `VITE_*` variables, `ALLOWED_ORIGINS`, and every key in `functions/.env.<projectId>` during `--env staging` (errors name only the key, **never** the value).
  - Enforced bare-hostname validation and project match for `VITE_FIREBASE_AUTH_DOMAIN` (`.firebaseapp.com`, `.web.app`) and `VITE_FIREBASE_STORAGE_BUCKET` (`.firebasestorage.app`, `.appspot.com`).
  - Enforced numeric `VITE_FIREBASE_MESSAGING_SENDER_ID`, Web App ID format (`1:<projectNumber>:web:<hex>`), exact project-number match between `VITE_FIREBASE_APP_ID` and `VITE_FIREBASE_MESSAGING_SENDER_ID`, and explicit staging rejection of production project number `585872778176`.
  - Validated `*.cloudfunctions.net` `VITE_API_BASE_URL` region (`asia-south1`) and project match using non-greedy regex `/^([a-z]+-[a-z]+\d+)-([a-z][a-z0-9-]+)$/i` *(fixed greedy regex bug caught during P7-3B testing!)*.
- **Environment & secrets isolation (`P7-3B-2`):**
  - Hard-failed on unscoped `functions/.env`; warned on unscoped `frontend/.env`.
  - Required explicit `REQUIRE_APP_CHECK=true` and `REQUIRE_EMAIL_VERIFICATION=true` in either `process.env` or `functions/.env.<projectId>` (still rejecting `"false"`, invalid values, and conflicts).
  - Rejected private key headers (`PRIVATE_KEY_HEADER`), `serviceAccountKey`, and `FIREBASE_APPCHECK_DEBUG_TOKEN` references inside any `VITE_*`, `ALLOWED_ORIGINS`, or `functions/.env.<projectId>` value — **without printing values**.
  - Safely inspected `GOOGLE_APPLICATION_CREDENTIALS` (when set): rejects paths inside the repository directory (both staging & production), rejects `project_id === "lifecare-b546d"` in staging, and rejects any mismatched `project_id` (never prints key contents or paths).
- **Firebase project selection (`P7-3B-3`):**
  - Preserved `.firebaserc` untouched (`"default": "lifecare-b546d"` — no invented staging ID/alias).
  - Promoted missing `.firebaserc` `"staging"` alias to a **hard error** in `--env staging`; verified `.firebaserc` `"default"` matches `lifecare-b546d` in `--env production`; emitted a clear warning during staging preflight reminding operators that `.firebaserc` `"default"` still points to production and every CLI command must pass `--project <staging-id>`.
  - Confirmed via `git grep` and `package.json` inspection that zero `firebase deploy` wrapper scripts exist in the repo.
- **Hosting CSP isolation check (`P7-3B-4`):**
  - Added `extractCspConnectSrcTokens(firebaseConfig)` inspecting `firebase.json` `hosting.headers` `Content-Security-Policy` `connect-src`.
  - Fails on any wildcard (`*`), fails during `--env staging` if `connect-src` references `lifecare-b546d` or `585872778176`, and fails if `connect-src` omits the exact `VITE_API_BASE_URL` origin.

### [scripts/bundle-scan.js](../scripts/bundle-scan.js)
- Added `PROD_PROJECT_NUMBER_LITERAL` (`/585872778176/`). Both `PROD_PROJECT_ID_LITERAL` and `PROD_PROJECT_NUMBER_LITERAL` are skipped **strictly** when `allowProdProjectId` is `true` (`--env production --project lifecare-b546d`).

### [scripts/preflight.test.js](../scripts/preflight.test.js)
- Expanded from `11` to **`14`** comprehensive tests covering every P7-3B-5 requirement (using dynamically assembled synthetic marker `'-----BEGIN ' + 'PRIVATE KEY-----'` so `secret-scan.js` stays strictly zero-exemption).

---

## 3. Safe Hosting & CSP Isolation Strategy (`P7-3B-4`)

`firebase.json` was **not** altered to add nonexistent Hosting targets/site IDs. Safe future strategy once the real staging Firebase project and Hosting site exist:
1. Convert `firebase.json` `"hosting"` from a single object into a target array (`target: "staging"` and `target: "production"`), mapped in `.firebaserc` `"targets"` strictly to the real site IDs (`<REAL_STAGING_SITE_ID>` and `lifecare-b546d`).
2. Give `target: "staging"` a `connect-src` containing **only** `https://asia-south1-<REAL_STAGING_PROJECT_ID>.cloudfunctions.net` (or staging custom API domain) — **zero** production origins.
3. Give `target: "production"` a `connect-src` containing **only** `https://asia-south1-lifecare-b546d.cloudfunctions.net` (or production custom API domain) — **zero** staging origins.
4. Keep `scripts/preflight.js` enforcing wildcard-free single-origin `connect-src` and extend `extractCspConnectSrcTokens` to select the matching `target` entry once array targets are introduced.
5. Deploy Hosting strictly with explicit target + project: `firebase.cmd deploy --only hosting:staging --project <REAL_STAGING_PROJECT_ID>`.

---

## 4. Regression & Full Verification Results

| Check | Exact Result |
| --- | --- |
| Live P7-3A repro retest (`--env staging` with 6 prod refs) | **FAIL (expected — `ok: false`, `12` exact errors; previously `ok: true`!)** |
| `node --test scripts/preflight.test.js` | **PASS (`14/14`, `1/1` suite, `577.2ms`)** |
| `npm.cmd --prefix functions run lint` | **PASS** (exit `0`) |
| `npm.cmd --prefix functions test` | **PASS (`58/58`, `11/11` suites, `1.76s`)** |
| `npm.cmd --prefix frontend run lint` | **PASS** (exit `0`) |
| `npm.cmd --prefix frontend run test` | **PASS (`110/110`, `7/7` files, `8.15s`)** |
| `npm.cmd --prefix frontend run build` *(no env vars — non-deployable local output)* | **PASS (`302ms`, zero `>500 kB` warnings)** |
| `node scripts/bundle-scan.js` | **PASS (`22` files scanned, `0` findings)** |
| `node scripts/secret-scan.js` | **PASS (`341` files scanned, `0` unexpected hits)** *(note: initial test run caught literal private-key header in `preflight.test.js` and report prose; fixed cleanly without weakening scanner)* |
| JSON validation (`.firebaserc`, `firebase.json`, `firestore.indexes.json`, `frontend/package.json`, `functions/package.json`) | **PASS (`5/5` OK)** |
| `git diff --check` | **PASS** (exit `0`; normal LF/CRLF warnings on Windows) |

*(Note: Firestore Rules Emulator and GitHub Actions were not re-run in P7-3B because `firestore.rules`, `firestore.indexes.json`, `functions/src/**`, and `.github/workflows/ci.yml` were untouched; `preflight.test.js` runs inside the CI `backend` job once pushed.)*

---

## 5. Files Changed

- **Modified (3):** `scripts/bundle-scan.js`, `scripts/preflight.js`, `scripts/preflight.test.js`
- **Untracked (2):** `docs/PHASE_7_P3A_STAGING_PREPARATION_REPORT.md` (prior P7-3A step), `docs/PHASE_7_P3B_PREFLIGHT_HARDENING_REPORT.md` (this report)
- **Untouched:** `.firebaserc`, `firebase.json`, `firestore.rules`, `firestore.indexes.json`, `functions/**`, `frontend/**`, `.github/workflows/ci.yml`

---

## 6. Independent Review & Bugs Caught During Verification

1. **Greedy Cloud Functions hostname regex (caught & fixed):** Initial regex `/^([a-z0-9-]+)-([a-z][a-z0-9-]+)\.cloudfunctions\.net$/i` greedily parsed `asia-south1-lifecare-stg-test` as region `asia-south1-lifecare-stg` and project `test`, failing the valid staging pass test. Replaced with `/^([a-z]+-[a-z]+\d+)-([a-z][a-z0-9-]+)$/i` anchored to the numeric suffix of GCP region IDs (`asia-south1`, `us-central1`, etc.).
2. **Literal private key marker in unit test & report prose (caught & fixed):** `secret-scan.js` correctly flagged the PEM private-key header in the new `preflight.test.js` fixture and report prose. Assembled dynamically in the test and described symbolically in the report instead of weakening `secret-scan.js`.
3. **Zero secret leakage confirmed:** Errors report only env var names, file basenames, and rule identifiers — verified via synthetic secret markers (`DO-NOT-PRINT-ORIGIN-SECRET-999`, `SYNTHETIC-LEAK-CHECK-XYZ123`).

---

## 7. Remaining Limitations

1. `.firebaserc` still keeps `"default": "lifecare-b546d"`, so a bare manual `firebase deploy` without `--project` would still target production (`preflight.js` cannot intercept bare CLI commands run outside it).
2. `firebase.json` still uses a single shared `hosting` block (safe target-splitting waits for the real staging project/site ID in P7-3C); `extractCspConnectSrcTokens` will need target selection once converted to an array.
3. Preflight cannot verify live Firebase Console state (API keys belonging to prod vs. staging project when key text doesn't contain `lifecare-b546d`, Auth Authorized Domains, live App Check enforcement, live billing/IAM, or live SMTP).
4. Note: `VITE_API_BASE_URL` using a **custom domain** (non-`cloudfunctions.net`) cannot be automatically region-checked from hostname alone (must be verified on staging smoke test).
5. `ALLOWED_ORIGINS` multi-site `*.web.app` hostnames not containing `lifecare-b546d` are permitted (to allow legitimate `app-<staging>.web.app` sites); verify exact staging site ownership during staging setup.
6. Local `functions` `uuid@9.0.1` advisory (`8–9` moderate, peer-blocked) and external P7-3C prerequisites remain unchanged.

---

## 8. Final Verdict

- **P7-3B Preflight & Environment Isolation Hardening:** **`PASS`** *(all P7-3B-1 through P7-3B-5 requirements implemented and verified; exact P7-3A cross-wiring repro now fails with `12` explicit errors; `14/14` preflight tests green)*
- **Staging / Production Deployment Readiness:** **`NOT READY FOR PRODUCTION DEPLOYMENT`** *(staging project does not exist yet; Hosting target split and all external prerequisites remain pending)*
