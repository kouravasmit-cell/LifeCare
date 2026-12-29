# LifeCare — Phase 8, P8-3: Environment & Hosting Isolation Report

**Project:** LifeCare (`C:\Users\asmit\LifeCare`)
**Baseline Commit:** `54ec1c47b12ec0acaf5f45b08a4df7ce8f41d26e`
**Date:** `2026-12-29`
**Status:** **Implemented locally** (zero live Firebase changes, zero invented project IDs/domains/credentials, zero commits/pushes)

---

## 1. Local Changes Made

### 1.1 [`.firebaserc`](../.firebaserc) — Removed Bare Production Default
- **Before:** `{ "projects": { "default": "lifecare-b546d" } }` — running bare `firebase deploy` silently targeted **production**.
- **After:** `{ "projects": { "production": "lifecare-b546d" } }` — bare `firebase deploy` now fails closed with no default project. No fake `"staging"` project ID or `"targets"` mapping was fabricated.

### 1.2 [`firebase.json`](../firebase.json) — Separate `staging` and `production` Hosting Targets
- Converted `"hosting"` from a single shared object into two isolated target entries:
  - **`target: "staging"`:** `public: "frontend/dist"`, SPA rewrite `**` → `/index.html`, full security headers (`HSTS`, `nosniff`, `DENY`, `Referrer-Policy`, `COOP`, `Permissions-Policy`, `Cache-Control`), `connect-src` ending with documented fail-closed placeholder `https://<STAGING_API_ORIGIN_PLACEHOLDER>` (zero production API origin, zero wildcards).
  - **`target: "production"`:** `public: "frontend/dist"`, SPA rewrite `**` → `/index.html`, full security headers, preserving existing Firebase/reCAPTCHA `connect-src` origins (still fails closed until the real deployed production API origin is configured).
- Both targets preserve `/index.html` (`no-cache, no-store, must-revalidate`) and `/assets/**` (`public, max-age=31536000, immutable`).

### 1.3 [`scripts/preflight.js`](../scripts/preflight.js) — Bidirectional Isolation & Target Enforcement
- Added `containsStagingReference(value, stagingProjectId)` and enforced staging-in-production rejection across `VITE_*`, `ALLOWED_ORIGINS`, `functions/.env.lifecare-b546d`, `GOOGLE_APPLICATION_CREDENTIALS` (`project_id` and `client_email`), Hosting CSP directives, and Hosting site targets.
- Enforced production project-number match (`585872778176`) for `VITE_FIREBASE_MESSAGING_SENDER_ID` and `VITE_FIREBASE_APP_ID` in `--env production`.
- Added `resolveHostingConfig()` supporting Hosting target arrays: rejects missing/duplicate targets, missing SPA rewrite `**` → `/index.html`, missing `.firebaserc` `targets.<projectId>.hosting.<env>`, placeholder/`demo-*` site IDs, prod site ID in staging, staging site ID in production, and shared site IDs across staging & production.
- Added explicit `isPlaceholder()` check inside CSP `connect-src` tokens (catching `https://<STAGING_API_ORIGIN_PLACEHOLDER>`) and inside `ALLOWED_CUSTOM_AUTH_DOMAIN`.
- Added `.firebaserc` `"production"` alias validation (must equal `lifecare-b546d`; must not match `"staging"`).
- Added `validateFirestoreIndexes()` (deep schema check on `indexes` & `fieldOverrides`) and `validateFunctionsConfig()` (`source: "functions"`, `ignore` excludes `node_modules`/`test`/`scripts`, `functions/index.js` pins `region: 'asia-south1'` and `cors: false`).

## 2. Isolation Requirement Checklist (All 14 Items)

| # | Requirement | Status | Evidence |
| --- | --- | --- | --- |
| 1 | Explicit staging & production project selection | **Implemented locally** | `scripts/preflight.js` (`--env`, `--project`) |
| 2 | Reject prod project ID & number in staging | **Implemented locally** | `lifecare-b546d` / `585872778176` blocked |
| 3 | Reject staging project identifiers in production | **Implemented locally** | `containsStagingReference()` across env, CSP, GAC, targets |
| 4 | No implicit production fallback | **Implemented locally** | `firebaseConfig.js` throws; dev defaults stripped from builds |
| 5 | Validate Firebase Auth domain | **Implemented locally** | Strict suffix match or explicit `ALLOWED_CUSTOM_AUTH_DOMAIN` opt-in |
| 6 | Validate Storage bucket | **Implemented locally** | Strict `<projectId>.firebasestorage.app` / `.appspot.com` |
| 7 | Validate Firebase App ID & sender ID | **Implemented locally** | Format + match + prod `585872778176` lock |
| 8 | Validate Cloud Functions region & API origin | **Implemented locally** | `asia-south1` in `functions/index.js` + URL checks |
| 9 | Validate Hosting targets | **Implemented locally** | `resolveHostingConfig()` + `.firebaserc` target map |
| 10 | Validate CSP per environment | **Implemented locally** | Target-scoped `validateHostingCsp()` + duplicate/override fail-closed |
| 11 | Validate CORS allowlists | **Implemented locally** | Exact HTTPS origins only; cross-env identifiers rejected |
| 12 | Keep staging & production secrets separate | **Implemented locally** | `functions/.env.<projectId>` + `.env*` scanning + dual-source GAC |
| 13 | No secrets committed to Git | **Verified locally** | `.gitignore` + unchanged `scripts/secret-scan.js` |
| 14 | Bare `firebase deploy` must not silently target production | **Implemented locally** | `.firebaserc` `"default"` removed |

## 3. Verification Status & Remaining External Actions

- **Configured in Firebase:** **NO** (`.firebaserc` `staging` alias and `targets` wait for real staging project & Hosting site IDs).
- **Deployed:** **NO**.
- **Important Note:** Running `firebase deploy --only hosting:production` or `hosting:staging` now **intentionally fails** until `.firebaserc` `targets` are mapped to real site IDs and the real API origins replace placeholders in `firebase.json`.
- **Dev-only fallback note:** `frontend/src/firebase/firebase.js:17-19` and `frontend/src/services/apiClient.js:49` keep `lifecare-b546d` strictly inside `import.meta.env.DEV` branches (dead-code-eliminated in built bundles and verified by `bundle-scan.js`).
