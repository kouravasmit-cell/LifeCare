# LifeCare — Phase 7, P7-3C: Security Remediation Report (Independent P7-3B Findings)

**Project:** `C:\Users\asmit\LifeCare`
**Branch / Base Commit:** `main` at `390a93a7a55fe56e6a4e83fa941fcf2e66c87e69`
**Date:** `2026-12-29`
**Review Source:** [review/P7-3B-SOURCE-REVIEW/REVIEW_README.md](../review/P7-3B-SOURCE-REVIEW/REVIEW_README.md) (preserved untouched)
**Git / Infra Actions:** Local-only changes (**no** deploy, **no** Firebase project creation, **no** production resource or billing changes, **no** commit/push)

---

## 1. Executive Summary

Every verified security concern from the independent P7-3B review (**E1–E4, E8–E10, E14, E16, E21–E22, E24, E26**) has been remediated in `scripts/preflight.js` and `scripts/bundle-scan.js` and covered by targeted regression tests plus 4 CLI exit-code tests in `scripts/preflight.test.js` (`17/17 PASS`), without weakening any security control or breaking valid production compatibility (**E19b**: `ok: true`, `0` errors, `0` warnings).

---

## 2. Finding-by-Finding Remediation Matrix

| Probe / Finding | Severity | Root Cause | Exact Remediation | Regression Test & Verified Result |
| --- | --- | --- | --- | --- |
| **E8** — Extra `http://` origin in CSP `connect-src` | `Medium` | `preflight.js` checked only wildcards, prod IDs, and API origin inclusion — never token schemes | `validateHostingCsp` now parses every URL token in every `connect-src` rule via `new URL()` and rejects any non-`https:` scheme, credentials, query/fragment, wildcard, malformed/forbidden hostname, or trailing dot (`'self'`/`'none'` allowed) | `P7-3C E8–E10 & E21` + probe **E8**: **`ok=false`** |
| **E9** — Missing `Content-Security-Policy` header | `Medium` | `extractCspConnectSrcTokens` returned `foundDirective: false`, silently skipping all CSP checks | `validateHostingCsp` hard-fails unless `firebase.json` defines a `Content-Security-Policy` header covering SPA HTML routes (`"**"` or `"/index.html"`) | `P7-3C E8–E10 & E21` + probe **E9**: **`ok=false`** |
| **E10** — `connect-src` merged across unrelated route groups | `Medium` | All header groups' tokens were flattened into one array, letting `/assets/**` satisfy `**` | `validateHostingCsp` tracks the **effective** CSP for `"**"` and `"/index.html"` separately and requires `apiOrigin` inside **each** effective SPA route's own `connect-src` (rejecting duplicate `connect-src` directives too) | `P7-3C E8–E10 & E21` + probe **E10**: **`ok=false`** |
| **E21** — Missing `connect-src` directive (`default-src 'self'` only) | `Medium` | Silently skipped when `connect-src` absent | Hard-fails when any effective SPA route CSP lacks `connect-src` | `P7-3C E8–E10 & E21` + probe **E21**: **`ok=false`** |
| **E7 / E5 / E6 / E12 / E13** — CSP trailing slash, HTTPS ports, path-scoped `/api`, mixed case | Positive/compat | Prior string `.includes(apiOrigin)` rejected valid CSP trailing-slash origin form (`https://host/`) | Normalizes valid HTTPS `connect-src` tokens with `parsed.pathname === '/'` to `parsed.origin` (accepts `https://host:8443/`, `https://host/`, and normalized `HTTPS://HOST`), while continuing to reject path-scoped tokens like `https://host/api` (**E12**) and mismatched ports (**E6**) | `P7-3C E8–E10 & E21` + probes **E5/E7/E13** (`ok=true`), **E6/E12** (`ok=false`) |
| **E14** — `functions/.env.local` & alias-named env files | `Medium` | Only exact `functions/.env` was checked | Added `inspectFunctionsEnvFiles` scanning every `functions/.env*` file (excluding `.env.example`): hard-fails on `.env`, `.env.local`, `*.local`, reserved aliases (`default`, `staging`, `stage`, `prod`, `production`, `dev`, `development`, `test`, `testing`, `ci`, `emulator`, `emulators`), `demo-*`, malformed suffixes, and unknown IDs not in `.firebaserc`; warns on sibling `.firebaserc` project env files; warns on unscoped `frontend/.env` and `frontend/.env.local` | `P7-3B / P7-3C E14 & E22` + probe **E14**: **`ok=false`** |
| **E1, E2, E3** — Trailing-dot hostnames bypassing domain/region checks | `Low–Med` | `endsWith('.firebaseapp.com')`, `.firebasestorage.app`, and `.cloudfunctions.net` returned `false` on trailing `.` | Added `validateStrictHostname` enforcing DNS label regex, rejecting leading/trailing/consecutive dots, schemes/paths/ports/wildcards, and loopback/unspecified hosts; applied across Auth domain, Storage bucket, `VITE_API_BASE_URL`, `ALLOWED_ORIGINS`, and CSP `connect-src` | `P7-3C E1–E4` + probes **E1/E2/E3**: **`ok=false`** |
| **E4** — Opaque Cloud Run `*.a.run.app` URLs bypassing region/project checks | `Low–Med` | Only `*.cloudfunctions.net` was parsed | Rejects unverifiable opaque `*.a.run.app` URLs in both `preflight.js` and `bundle-scan.js` (`OPAQUE_CLOUD_RUN_URL`); permits deterministic regional Gen 2 `*.run.app` URLs only when matching `<service>-<projectNumber>.asia-south1.run.app` and `VITE_FIREBASE_MESSAGING_SENDER_ID` (rejecting prod number `585872778176` in staging) | `P7-3C E1–E4` + `E26` + probe **E4**: **`ok=false`** (canonical matching `run.app` passes) |
| **E22** — Google API key (`AIza...`) & token patterns in backend env files | `Low–Med` | `FORBIDDEN_SECRET_VALUE_PATTERNS` only checked PEM header, `serviceAccountKey`, and debug token | Added `GOOGLE_API_KEY` (skipped **solely** for public `VITE_FIREBASE_API_KEY` client config; enforced on `functions/.env.<projectId>` and all other env vars), `GITHUB_PAT`, `AWS_KEY`, and `BEARER_JWT` — never printing matched values | `P7-3B / P7-3C E14 & E22` + probe **E22**: **`ok=false`** (valid `VITE_FIREBASE_API_KEY` still passes) |
| **E16 & E24** — Nonexistent `GOOGLE_APPLICATION_CREDENTIALS` & incomplete service-account JSON | `Low–Med` | Missing files skipped silently; JSON missing `project_id`/`client_email`/`private_key` passed | Added `inspectGoogleAppCredentials`: rejects repo-local paths, nonexistent files, non-regular files, invalid JSON, non-`service_account` type, missing/mismatched `project_id`, prod `project_id`/`client_email` in staging, missing `client_email`, and missing/non-PEM `private_key` (never prints contents or keys). Supports optional `REQUIRE_GOOGLE_APPLICATION_CREDENTIALS=true` | `P7-3B / P7-3C E16 & E24` + probes **E16/E24/E25**: **`ok=false`** (valid isolated staging SA JSON passes) |
| **E26** — Case-sensitive `PROD_PROJECT_ID_LITERAL` in `bundle-scan.js` | `Low` | Regex lacked `/i` flag | Changed `PROD_PROJECT_ID_LITERAL` to `/lifecare-b546d/i` (preserving `allowProdProjectId: true` exemption strictly for `--env production --project lifecare-b546d`) | `L-2 / P7-3B / P7-3C E26` + probe **E26**: detected `PROD_PROJECT_ID_LITERAL` |

---

## 3. Full Verification Results (`2026-12-29`)

| Check | Exact Result |
| --- | --- |
| `node --test scripts/preflight.test.js` | **PASS (`17/17`, `1/1` suite, `1.19s`)** — includes E1–E4, E8–E10, E14, E16, E21–E22, E24, E26, trailing-slash & port CSP positive tests, deterministic Cloud Run URL checks, and **4 CLI exit-code tests** (invalid staging → nonzero, invalid prod → nonzero, valid staging → `0`, valid prod → `0`) |
| `npm.cmd --prefix frontend run lint` | **PASS** (exit `0`) |
| `npm.cmd --prefix frontend run test` | **PASS (`110/110`, `7/7` files, `8.08s`)** |
| `npm.cmd --prefix functions run lint` | **PASS** (exit `0`) |
| `npm.cmd --prefix functions test` | **PASS (`58/58`, `11/11` suites, `1.78s`)** |
| `firebase.cmd emulators:exec --only firestore --project demo-lifecare-ci "npm.cmd --prefix functions run test:rules"` | **PASS (`15/15`, `6.76s`, standard edition)** |
| Live adversarial & compat probes (`probe-p7-3b.js` + `probe-e19b.js`) | **PASS** — E1–E4, E6, E8–E12, E14, E16–E17, E20–E25, E27, E28a rejected; **E5, E7, E13, E15 (warn), E18, E19b (`ok: true`, `0` errors, `0` warnings), E28b passed**; E26 caught uppercase project ID |
| `node scripts/bundle-scan.js` | **PASS** (`22` files scanned, `0` findings) |
| `node scripts/secret-scan.js` | **`1` path-allowlist hit strictly on untouched `review/P7-3B-SOURCE-REVIEW/bundle-scan.js` (`SEED_CRED`)** across `349` files — **`0` hits across all project source, test, config, and doc files** |
| JSON validation (`.firebaserc`, `firebase.json`, `firestore.indexes.json`, `frontend/package.json`, `functions/package.json`) | **PASS (`5/5` OK)** |
| `git diff --check` | **PASS** (exit `0`; normal LF/CRLF warnings on Windows) |

---

## 4. Changed Files

- **Modified (3):** `scripts/bundle-scan.js`, `scripts/preflight.js`, `scripts/preflight.test.js`
- **Created in P7-3C (1):** `docs/PHASE_7_P3C_SECURITY_REMEDIATION_REPORT.md`
- **Preserved untouched:** `docs/PHASE_7_P3A_STAGING_PREPARATION_REPORT.md`, `docs/PHASE_7_P3B_PREFLIGHT_HARDENING_REPORT.md`, `review/P7-3B-SOURCE-REVIEW/**`, `.firebaserc`, `firebase.json`, `firestore.rules`, `firestore.indexes.json`, `functions/**`, `frontend/**`, `.github/workflows/ci.yml`

---

## 5. Remaining Limitations

1. **Untouched `review/` package triggers `secret-scan.js`:** `review/P7-3B-SOURCE-REVIEW/bundle-scan.js` is an exact copy of `scripts/bundle-scan.js` whose `SEED_CRED` allowlist is path-scoped. Remove `review/` before any future commit/CI run (do **not** weaken `secret-scan.js`).
2. **`.firebaserc` `"default": "lifecare-b546d"`:** Bare manual `firebase deploy` commands run outside `preflight.js` still target production; always pass `--project <ID>` explicitly (or remove `"default"` once staging exists).
3. **Single shared `firebase.json` Hosting block:** Per-environment Hosting targets (`staging` vs. `production`) remain deferred until the real staging project/site ID exists.
4. **Offline preflight limits:** Cannot inspect live Firebase Console state (API key ownership in Google Cloud, Auth Authorized Domains, live App Check enforcement, live billing/IAM, or custom SMTP) and cannot verify arbitrary custom API domains' backing region from hostname alone.
5. **External blockers & `uuid` advisory:** Staging project creation, Blaze/budgets/IAM, domains/App Check keys/SMTP, live Firestore `9` missing composite indexes + Delete Protection + PITR + backups + approved TTL, Cloud Armor, Monitoring, legal compliance, and tracked `functions` `uuid@9.0.1` moderate advisory remain unchanged.
6. **GitHub Actions rerun:** Not executed (no commit/push permitted in P7-3C).

---

## 6. Final Verdict

- **P7-3C Independent Review Remediation:** **`PASS`** *(every verified finding E1–E4, E8–E10, E14, E16, E21–E22, E24, E26 fixed and regression-tested; `17/17` preflight tests, `4/4` CLI exit-code checks, `110/110` frontend, `58/58` backend, and `15/15` Firestore rules tests green; production compatibility preserved)*
- **Production / Staging Deployment Readiness:** **`NOT READY FOR PRODUCTION DEPLOYMENT`** *(external infrastructure and staging project prerequisites remain blocked)*
