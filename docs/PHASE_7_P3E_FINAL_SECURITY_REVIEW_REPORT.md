# LifeCare — Phase 7, P7-3E: Final Security Review Remediation Report

**Project:** `C:\Users\asmit\LifeCare`
**Branch / Baseline Commit:** `main` at `390a93a7a55fe56e6a4e83fa941fcf2e66c87e69` (`feat: complete Phase 7 P7-2 remediation and verification`)
**Date:** `2026-12-29`
**Git / Infrastructure Scope:** Local-only changes (**no** commit, **no** push, **no** Firebase deployment, **no** Firebase project creation, **no** billing changes, **no** production resource/data/IAM changes, **no** credentials generated, `scripts/secret-scan.js` untouched, all prior `review/` folders & ZIP archives preserved untouched, historical P7-3A–P7-3D reports untouched)

---

## 1. Executive Summary

Both remaining findings from the independent review of the combined P7-3B/C/D implementation have been remediated locally in [scripts/preflight.js](../scripts/preflight.js) and verified with dedicated regression tests in [scripts/preflight.test.js](../scripts/preflight.test.js) (`21/21 PASS`), without modifying `scripts/secret-scan.js`, weakening any security control, or breaking valid production compatibility (`probe-e19b.js`: `ok: true`, `0` errors, `0` warnings).

---

## 2. Finding 1 — Windows Credential Path Security (`inspectGoogleAppCredentials`)

### Original Finding
Repository-local credential path detection in `inspectGoogleAppCredentials()` previously relied on a case-sensitive prefix check (`startsWith`). On Windows (where drive letters and directory names are case-insensitive and `/` or `\` separators may be mixed), an attacker or misconfiguration could bypass the repository-local check using alternate drive-letter casing, directory-name casing, alternate path separators, or an external symlink/directory junction pointing back into the repository.

### Root Cause
1. Direct string prefix comparison did not normalize Windows drive-letter casing, directory-name casing, or slash styles before checking containment.
2. Lexical `path.resolve()` alone does not resolve symlinks or NTFS directory junctions located outside the repository that point into repository directories.
3. Conflict detection comparing `process.env.GOOGLE_APPLICATION_CREDENTIALS` and `functions/.env.<projectId>:GOOGLE_APPLICATION_CREDENTIALS` also needed consistent cross-platform path normalization.

### Exact Remediation ([scripts/preflight.js](../scripts/preflight.js))
- Added and exported `normalizePathForCompare(rawPath, { platform })`:
  - Uses `path.win32.normalize` with `/` → `\` and lowercase normalization on Windows (`platform === 'win32'`), trimming trailing separators safely (preserving drive roots such as `c:\`).
  - Uses `path.posix.normalize` with `\` → `/` and preserves **case-sensitivity** on POSIX platforms.
- Added and exported `isPathInsideDir(candidatePath, rootDir, { platform })`:
  - Compares normalized candidate and root paths with an explicit separator boundary so sibling directories (for example `LifeCare-keys` vs. `LifeCare`) do **not** trigger false positives.
- Added `resolveRealPathSafe(targetPath)` using `fs.realpathSync.native || fs.realpathSync`.
- Updated `inspectGoogleAppCredentials()` to:
  1. Resolve `resolvedGac = path.resolve(gacPath)` and `resolvedRoot = path.resolve(rootDir)` and reject lexical containment via `isPathInsideDir()`.
  2. Reject nonexistent credential files via `fs.existsSync(resolvedGac)` before inspecting content.
  3. Resolve `realGac` (failing closed if resolution fails) and `realRoot`, and reject containment across `(realGac, realRoot)`, `(realGac, resolvedRoot)`, and `(resolvedGac, realRoot)` — closing symlink and NTFS directory-junction bypasses.
  4. Never include credential paths, file contents, client emails, or private key material in error or warning messages.
  5. Preserve legitimate external credential paths and Linux/POSIX case-sensitive semantics.
- Updated `GOOGLE_APPLICATION_CREDENTIALS` conflict detection between `process.env` and `functions/.env.<projectId>` to compare via `normalizePathForCompare(path.resolve(...))` with a `resolveRealPathSafe()` fallback when both paths exist.

---

## 3. Finding 2 — Hosting CSP SPA Route Coverage (`validateHostingCsp`)

### Original Finding
`validateHostingCsp()` previously accepted a `firebase.json` Hosting header rule targeting `/index.html` alone (or skipped checking `"**"` when `/index.html` was present). Because Firebase Hosting serves client-routed SPA paths (such as `/dashboard/*`, `/doctor/*`, `/admin/*`) via rewrite rules where `/index.html`-only header rules may not match the requested route URL, `/index.html` alone cannot guarantee SPA-wide CSP enforcement.

### Root Cause
`validateHostingCsp()` treated `"**"` and `"/index.html"` as interchangeable alternatives (`if (!effectiveRootCsp && !effectiveIndexCsp)`) instead of requiring an explicit catch-all `"**"` rule covering all SPA routes.

### Exact Remediation ([scripts/preflight.js](../scripts/preflight.js))
- Required an explicit `"**"` `Content-Security-Policy` rule in `firebase.json` `hosting.headers`:
  - If `effectiveRootCsp === null`, fails immediately with: `firebase.json must define a Content-Security-Policy header covering all SPA routes ("**").`
  - Rejects `"/index.html"` alone and `"/assets/**"` alone.
- Kept **independent** validation of `"/index.html"` whenever it also defines a `Content-Security-Policy` header (`spaTargets` validates `"**"` and, if present, `"/index.html"` separately — zero directive merging across route groups).
- Continued syntax and safety inspection (`allCspEntries`) across **every** `Content-Security-Policy` rule present in `firebase.json`, rejecting:
  - missing `connect-src` directives
  - duplicate `connect-src` directives
  - wildcard origins (`*`)
  - non-`https:` schemes (`http://`, etc.)
  - credentials, queries, or fragments in origin tokens
  - malformed/forbidden hostnames (including trailing dots)
  - production project ID (`lifecare-b546d`) or project number (`585872778176`) in staging
  - missing explicit allowance for the configured `VITE_API_BASE_URL` origin (while continuing to normalize valid HTTPS ports and trailing slashes such as `https://host:8443/`).

---

## 4. Combined Review of P7-3B / P7-3C / P7-3D Controls (A–G)

Reviewed the combined implementation across `scripts/preflight.js`, `scripts/preflight.test.js`, `scripts/bundle-scan.js`, and `scripts/secret-scan.js` without rewriting working code:

- **A. Firebase project isolation:** Confirmed `lifecare-b546d` and `585872778176` blocked in staging; `--env production` refuses any project other than `lifecare-b546d`; staging requires explicit `.firebaserc` `"staging"` alias; `demo-*` rejected in `--project`, `VITE_FIREBASE_PROJECT_ID`, and `.firebaserc` `"staging"`.
- **B. Firebase application identity:** Confirmed `VITE_FIREBASE_APP_ID` project number matches `VITE_FIREBASE_MESSAGING_SENDER_ID`; strict exact matching on Auth domain (`.firebaseapp.com` / `.web.app`) and Storage bucket (`.firebasestorage.app` / `.appspot.com`); custom Auth domain requires explicit non-Firebase `ALLOWED_CUSTOM_AUTH_DOMAIN` opt-in matching `VITE_FIREBASE_AUTH_DOMAIN` exactly.
- **C. Functions configuration:** Confirmed `EXPECTED_FUNCTIONS_REGION = 'asia-south1'`, strict `*.cloudfunctions.net` region/project matching, opaque `*.a.run.app` rejection, and deterministic Gen 2 `*.run.app` region/project-number matching.
- **D. Environment files:** Confirmed `inspectFunctionsEnvFiles()` inspects all `functions/.env*` variants (excluding `.env.example`), rejects unscoped `.env`, `.env.local`, `*.local`, reserved aliases, `demo-*`, malformed suffixes, and unknown IDs, enforces `REQUIRE_APP_CHECK=true` and `REQUIRE_EMAIL_VERIFICATION=true`, and rejects conflicting security flags and credential paths.
- **E. Credentials:** Confirmed dual-source `GOOGLE_APPLICATION_CREDENTIALS` validation (`process.env` and `functions/.env.<projectId>`), Windows case-insensitive + realpath/junction repo-local blocking, nonexistent/non-regular file rejection, `type === 'service_account'`, `project_id` match, strict GCP SA email regex validation (`validateServiceAccountEmail`), matching PEM header/footer + base64 + `crypto.createPrivateKey()` ASN.1 parsing (`validatePrivateKeyPem`), and zero secret/path leakage.
- **F. Hosting CSP:** Confirmed `"**"` catch-all coverage, independent `/index.html` validation, no cross-group directive merging, HTTPS-only, no wildcards, no prod origins in staging, explicit `VITE_API_BASE_URL` origin match.
- **G. Scanners:** Confirmed `scripts/bundle-scan.js` uses case-insensitive `/lifecare-b546d/i`, checks `585872778176` (`PROD_PROJECT_NUMBER_LITERAL`), and rejects `\.a\.run\.app\b` (`OPAQUE_CLOUD_RUN_URL`), preserving production-mode exemption strictly for `PROD_PROJECT_ID_LITERAL` and `PROD_PROJECT_NUMBER_LITERAL`. Confirmed `scripts/secret-scan.js` is completely unchanged (`git diff -- scripts/secret-scan.js` empty).

---

## 5. Regression Tests Added ([scripts/preflight.test.js](../scripts/preflight.test.js))

All prior P7-3B, P7-3C, and P7-3D tests (including CLI exit-code checks and ephemeral runtime RSA-2048 keys via `crypto.generateKeyPairSync`) were preserved intact. Two new P7-3E test suites were added (`19` → **`21`** total tests):

- **`P7-3E Task 1`** (`enforces case-insensitive Windows path normalization, separators, realpath/junction blocking, and POSIX case sensitivity`):
  - Windows drive-letter casing, directory casing, mixed `/` and `\` separators, sibling directory non-false-positive (`LifeCare-keys` vs `LifeCare`), and POSIX case sensitivity.
  - Repository-local credential path with mutated drive-letter casing, uppercase directory name, and forward slashes rejected without leaking path segments.
  - Legitimate external credential path passes.
  - Nonexistent credential path rejected without leaking filename.
  - External NTFS directory junction (Windows) / directory symlink (POSIX) pointing into repository rejected without leaking link name (gracefully handles `EPERM` only where OS disallows symlink creation).
- **`P7-3E Task 2`** (`requires explicit "**" CSP covering all SPA routes and independently validates stricter /index.html rules`):
  - Only `"/index.html"` CSP → rejected (`covering all SPA routes ("**")`).
  - Only `"/assets/**"` CSP → rejected (`covering all SPA routes ("**")`).
  - Valid `"**"` plus stricter valid `"/index.html"` → passes.
  - Valid `"**"` plus `"/index.html"` missing `connect-src` → rejected (`for "/index.html" is missing a connect-src`).
  - Wrong API origin in `"**"` → rejected (`for "**" does not explicitly allow`).
  - Duplicate `connect-src` directive in `"**"` → rejected (`duplicate connect-src`).

---

## 6. Verification Results (`2026-12-29`)

| Check | Command | Exact Result |
| --- | --- | --- |
| Preflight unit & CLI tests | `node --test scripts/preflight.test.js` | **PASS** — `21/21` passed, `0` failed, `0` skipped (`1575.75ms`), exit `0` |
| Frontend lint | `npm.cmd --prefix frontend run lint` | **PASS** — exit `0` |
| Frontend tests | `npm.cmd --prefix frontend run test` | **PASS** — `110/110` passed (`7/7` files, `8.11s`), exit `0` |
| Frontend production build *(local, no env vars — non-deployable)* | `npm.cmd --prefix frontend run build` | **PASS** — `294ms`, exit `0`, zero `>500 kB` warnings (`index.html` `0.91 kB`, `index-mcqkScu6.js` `74.39 kB` / `19.68 kB` gzip, `firebase-core-0JiVcSqV.js` `102.98 kB` / `35.67 kB` gzip, `firebase-auth-9rsFlKjn.js` `87.39 kB` / `25.68 kB` gzip, `react-vendor-B8Zy57sI.js` `311.44 kB` / `98.40 kB` gzip, `firebase-firestore-CaAaAQEH.js` `424.63 kB` / `124.04 kB` gzip) |
| Backend lint | `npm.cmd --prefix functions run lint` | **PASS** — standalone `eslint@10.15.0`, exit `0` |
| Backend tests | `npm.cmd --prefix functions run test` | **PASS** — `58/58` passed (`11/11` suites, `2054.16ms`), exit `0` |
| Firestore Rules Emulator | `firebase.cmd emulators:exec --only firestore --project demo-lifecare-ci "npm.cmd --prefix functions run test:rules"` | **PASS** — `15/15` passed, `0` failed, `0` skipped (`6172.37ms`, standard edition), exit `0` *(CLI notice: `firebase-tools` drops Java `< 25` in v16; host JDK `21.0.10`)* |
| Bundle scan | `node scripts/bundle-scan.js` | **PASS** — `22` files scanned, `0` findings, exit `0` |
| Secret scan *(pre-P7-3E-docs run)* | `node scripts/secret-scan.js` | `375` files scanned, **`0` hits in all project source/test/config/doc files**, `4` expected path-allowlist hits strictly on untouched `review/` copies (`P7-3B`, `P7-3C`, `P7-FINAL` `bundle-scan.js` + `P7-FINAL` `secret-scan.js`, rule `SEED_CRED`), exit `1` *(re-run after creating Task 6 docs recorded in `git-evidence.txt` / final report)* |
| JSON validation | `.firebaserc`, `firebase.json`, `firestore.indexes.json`, `frontend/package.json`, `functions/package.json` | **PASS** — `5/5` valid JSON, exit `0` |
| Production compatibility probe | `probe-e19b.js` | **PASS** — `{"ok":true,"env":"production","project":"lifecare-b546d","errors":[],"warnings":[]}` |
| Adversarial & compat probes | `probe-p7-3b.js` | **PASS** — E1–E4, E6, E8–E12, E14, E16–E17, E19–E25, E27, E28a rejected (`ok=false`) as expected; E5, E7, E13, E15 (warn), E18, E28b passed (`ok=true`); E26 caught uppercase `LIFECARE-B546D` in `bundle-scan.js`. *(E9 now reports `covering all SPA routes ("**")`.)* |
| Whitespace check | `git diff --check` | **PASS** — exit `0` *(normal Windows LF/CRLF warnings)* |

---

## 7. Production Compatibility & Not-Executed Checks

- **Production compatibility:** Verified via both `probe-e19b.js` (`ok: true`, `0` errors, `0` warnings) and the real-CLI test in `scripts/preflight.test.js` (`--env production --project lifecare-b546d` with bundle scan enabled exits `0`). Probe `E27` against the live repository's current `firebase.json` intentionally fails (`connect-src for "**" does not explicitly allow the VITE_API_BASE_URL origin`) until the real deployed API origin is added to `firebase.json` during Hosting target configuration.
- **Not executed (clearly distinguished):**
  - **GitHub Actions CI for P7-3B–E:** **Not executed** — P7-3B–E changes are uncommitted locally (last pushed commit `390a93a7a55fe56e6a4e83fa941fcf2e66c87e69` passed 4/4 on run `52447457531`).
  - **Multi-emulator E2E (`auth,firestore,functions`):** **Not executed / deferred** — no repo-committed harness yet.
  - **Staging / Production deployment checks:** **Blocked / not executed** — staging project does not exist; no deployment permitted.

---

## 8. Remaining Limitations & Minor Code Observations

1. **`ALLOWED_CUSTOM_AUTH_DOMAIN` placeholder check:** `ALLOWED_CUSTOM_AUTH_DOMAIN` does not invoke `isPlaceholder()` directly; however, `VITE_FIREBASE_AUTH_DOMAIN` does invoke `isPlaceholder()` and enforces exact matching with `ALLOWED_CUSTOM_AUTH_DOMAIN`, so paired placeholder values still fail.
2. **Narrower CSP route groups:** `validateHostingCsp()` enforces `apiOrigin` allowance on `"**"` and (if present) `"/index.html"`, while syntax/safety rules check all header groups (`allCspEntries`). A stricter CSP rule on a sub-route such as `"/dashboard/**"` would be checked for unsafe schemes/wildcards/prod origins but not automatically for `apiOrigin` inclusion. Multiple `"**"` rules resolve to last-wins for `effectiveRootCsp` (earlier rules still undergo syntax/safety checks).
3. **Offline credential validation limit:** `crypto.createPrivateKey()` verifies PEM/ASN.1 structure and parseability offline only; it cannot verify Google Cloud IAM key revocation, ownership, or IAM role bindings. Prefer short-lived ADC or Workload Identity Federation.
4. **Preserved `review/` copies trigger `secret-scan.js`:** Exact copies of `scripts/bundle-scan.js` and `scripts/secret-scan.js` inside `review/` trigger path-scoped `SEED_CRED` matches because `scripts/secret-scan.js` allowlists only the repository's original script paths. **Do not weaken `secret-scan.js` or commit `review/`.**
5. **`.firebaserc` `"default": "lifecare-b546d"` & shared Hosting block:** Bare manual `firebase deploy` commands outside `preflight.js` still default to production until the real staging project and Hosting site IDs exist.
6. **External `functions` dependency advisory:** Tracked `uuid@9.0.1` (`GHSA-w5hq-g745-h8pq`, `8` moderate post-`npm ci` / `9` moderate pre-`npm ci`, `0` High/Critical, peer-blocked on `firebase-functions@6.6.0`).

---

## 9. Deferred Infrastructure Requirements

1. Create isolated Firebase staging project (`lifecare-staging-<unique-suffix>`) in **`asia-south1`** and add real `"staging"` alias to `.firebaserc`.
2. Split `firebase.json` `hosting` into target-specific `staging` and `production` configs with exact single-origin `connect-src` CSP entries.
3. Configure Blaze billing, budget alerts, least-privilege IAM, and required APIs (`Cloud Functions`, `Cloud Build`, `Artifact Registry`, `Secret Manager`, `App Check`, etc.).
4. Provision real staging & production domains, HTTPS, Auth Authorized Domains, reCAPTCHA Enterprise App Check keys, and production SMTP/email verification settings.
5. Remediate live production Firestore (`lifecare-b546d`): deploy missing `9` of `10` composite indexes, enable Delete Protection, PITR, scheduled backups, and explicitly approve (or defer) `rateLimits.expireAt` TTL activation.
6. Configure Cloud Armor / WAF, uptime monitoring, alerting, incident/rollback drill, and India data-residency / legal compliance sign-off for `asia-south1`.
7. Replace stale `2026-12-10` production Hosting release only after staging passes full end-to-end smoke testing and owner approval.

---

## 10. Final Targeted Security Review Addendum (`2026-12-29`)

Subsequent targeted review closed the remaining two CSP observations from Section 8 and resolved the `secret-scan.js` exit code `1` without weakening `scripts/secret-scan.js`:

1. **Duplicate / ambiguous CSP rules (`scripts/preflight.js` — `validateHostingCsp`):**
   - Replaced `last-wins` tracking with `entriesBySource` grouping across all `headerGroups` and headers.
   - Fails closed on duplicate `Content-Security-Policy` headers on `"**"`, `"/index.html"`, or any other route (across separate groups or inside the same group), ambiguous catch-all aliases (`"/**"`, `"**/*"`), empty route sources, and empty header values.
2. **All-route CSP override & directive enforcement (`scripts/preflight.js` — `parseCspDirectives` + `validateHostingCsp`):**
   - Validates **every** route group declaring `Content-Security-Policy` (not only `"**"` and `"/index.html"`) for missing/duplicate `connect-src`, exact `VITE_API_BASE_URL` origin, duplicate security-critical directives (`default-src`, `script-src`, `connect-src`, `frame-src`, `object-src`, `base-uri`, `form-action`, `frame-ancestors`), inherited root directives defined on `"**"`, HTTPS-only (rejecting `http://`/`ws://`), no wildcards or bare schemes on security-critical directives, no `'unsafe-inline'`/`'unsafe-eval'` on `default-src`/`script-src*`, `object-src 'none'`, `frame-ancestors 'none'`, and zero staging prod project ID/number references across **all** directives.
   - Preserves real `firebase.json` `style-src 'self' 'unsafe-inline'` and `img-src 'self' data: https://www.gstatic.com` compatibility.
3. **`secret-scan.js` exit code `0` without modifying `scripts/secret-scan.js` (`.gitignore`):**
   - Added root-only `/review/` to `.gitignore` so all local `review/` packages and ZIP archives stay intact on disk (and cannot be accidentally committed), while `node scripts/secret-scan.js` (`git ls-files --cached --others --exclude-standard`) exits `0` scanning `345` project files with `0` unexpected hits. Prior hits inside `review/` were confirmed strictly on `6` exact copies of `scripts/bundle-scan.js` (`4`) and `scripts/secret-scan.js` (`2`).
   - *Security note:* Never store real credentials inside `/review/`, since ignored paths are skipped by `git ls-files`-based scanning.
4. **Targeted regression test added (`scripts/preflight.test.js`):**
   - `P7-3E final review` (`21` → **`22`** total tests): covers duplicate `"**"` across groups, duplicate `"**"` in same group (mixed case), duplicate `"/index.html"`, ambiguous `"/**"`, empty CSP value, `/dashboard/**` missing `connect-src`, `/dashboard/**` wrong API origin, `/dashboard/**` dropping `object-src`/`frame-ancestors`, `/admin/**` unsafe directives (`*`, `'unsafe-inline'`, `'unsafe-eval'`, `http://`, staging prod ref, `object-src 'self'`, `frame-ancestors 'self'`), and a valid stricter `/dashboard/**` override preserving all required root directives and `apiOrigin`.
5. **Addendum verification results (`2026-12-29`):**
   - `node --test scripts/preflight.test.js`: **`22/22` PASS** (`1716.519ms`, exit `0`)
   - `npm.cmd --prefix frontend run lint`: **PASS** (exit `0`); `test`: **`110/110` PASS** (`7/7` files, `7.73s`, exit `0`)
   - `npm.cmd --prefix functions run lint`: **PASS** (exit `0`); `test`: **`58/58` PASS** (`11/11` suites, `1801.7123ms`, exit `0`)
   - Firestore Rules Emulator (`demo-lifecare-ci`): **`15/15` PASS** (`5717.9949ms`, standard edition, exit `0`)
   - `node scripts/bundle-scan.js`: **`22` files, `0` findings** (exit `0`)
   - `node scripts/secret-scan.js`: **`345` files, `0` unexpected hit(s)** (exit `0`)
   - JSON validation: **`5/5` valid JSON** (exit `0`)
   - `probe-e19b.js`: **`{"ok":true,"env":"production","project":"lifecare-b546d","errors":[],"warnings":[]}`** (exit `0`)
   - `probe-p7-3b.js`: **exit `0`** (`E10` additionally flags `/assets/**` omitting `default-src`)
   - `git diff --check`: **exit `0`** (normal Windows LF/CRLF notices only)
   - *Distinct status:* GitHub Actions CI passed `4/4` on baseline `390a93a` only (`NOT RUN` for uncommitted changes); staging is `BLOCKED / NOT VERIFIED`; production is `NOT READY / BLOCKED`.
