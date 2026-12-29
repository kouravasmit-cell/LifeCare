# LifeCare — Runtime, CI/CD & Dependency Compatibility Guide

## 1. Runtime Version Pinning

| Runtime / Tool | Repository Pin | Current Local Host | Notes |
| --- | --- | --- | --- |
| Node.js | `22` ([.nvmrc](../.nvmrc), [.node-version](../.node-version), [functions/package.json](../functions/package.json)) | `v26.15.0` | CI runs Node `22` LTS to match Cloud Functions Gen 2 (`engines.node: "22"`). Install Node `22` locally with `nvm`/`fnm` for exact parity. |
| npm | Committed lockfiles (`npm ci`) | `11.21.3` | Always use `npm ci` in CI; never mutate lockfiles silently. |
| Java (JDK) | `25` in CI (`temurin`) | `JDK 21.0.10` | `firebase-tools@15.39.0` warns Java `< 25` drops in `firebase-tools@16`. Install JDK `25+` locally before upgrading CLI to v16. |
| Firebase CLI | `firebase-tools@15.39.0` in CI | `15.39.0` | Pinned in `.github/workflows/ci.yml` for reproducible emulator tests. All third-party GitHub Actions are pinned to verified full commit SHAs (`# v4`). |
| Google Cloud SDK (`gcloud`) | Optional locally / required for CLI ops | **Not installed** | Use GCP Cloud Shell or install `gcloud` for index polling, TTL updates, and Cloud Run traffic rollback. |

---

## 2. GitHub Actions CI Workflow ([.github/workflows/ci.yml](../.github/workflows/ci.yml))

Triggers on `push` and `pull_request` targeting `main`, with **read-only** `permissions: { contents: read }` and **zero Firebase credentials** (no automatic deployment):

1. **`hygiene` job (Node `22`):**
   - `git diff --check HEAD~1 HEAD` (with `fetch-depth: 2` so whitespace issues never get masked)
   - `node scripts/secret-scan.js` (scans tracked and non-ignored files without printing matched values)
2. **`frontend` job (Node `22`):**
   - `npm ci --prefix frontend`
   - `npm --prefix frontend run lint`
   - `npm --prefix frontend run test`
   - `npm --prefix frontend run build` using **synthetic non-deployable CI-only `VITE_FIREBASE_*` placeholders** (`demo-lifecare-ci`) and `VITE_API_BASE_URL=https://ci-smoke.invalid/api`
   - `node scripts/bundle-scan.js` (scans `frontend/dist/index.html` + `assets/*.{js,css}` for emulator URLs including `/us-central1/api` and `/asia-south1/api`, `lifecare-b546d`, `demo-lifecare-local-api-key`, private keys, seed passwords, debug tokens, service account refs)
   - `npm --prefix frontend audit --omit=dev --audit-level=high`
3. **`backend` job (Node `22`):**
   - `npm ci --prefix functions`
   - `npm --prefix functions run lint` *(standalone `eslint@10.15.0` devDependency in `functions/package.json` as of Phase 7 P7-2A — fixes the `f445311` CI failure caused by referencing `../frontend/node_modules/eslint/bin/eslint.js`)*
   - `npm --prefix functions test`
   - JSON validation (`.firebaserc`, `firebase.json`, `firestore.indexes.json`, `frontend/package.json`, `functions/package.json`)
   - `node --test scripts/preflight.test.js`
   - `npm --prefix functions audit --omit=dev --audit-level=high` (plus informational full audit output so the tracked `8–9` moderate `uuid` advisories stay visible)
4. **`firestore-rules` job (Node `22` + Temurin JDK `25`):**
   - `npm ci --prefix functions`
   - Installs pinned `firebase-tools@15.39.0`
   - Runs `firebase emulators:exec --only firestore --project demo-lifecare-ci "npm --prefix functions run test:rules"` (offline `demo-` project; no credentials needed)
   - *Note:* Multi-emulator E2E (`auth,firestore,functions`) currently runs via a local scratch script outside the repository and is not yet promoted into CI.

### Future Deployment Workflow (Not Enabled Yet)
Do **not** add an automated deploy job until:
- Staging project exists and passes manual staging validation (`P6-9`).
- Workload Identity Federation (OIDC — preferred over long-lived JSON keys) is configured per environment.
- GitHub Environments (`staging`, `production`) enforce required reviewers and branch protection on `main`.
- Secrets/variables are stored strictly per environment (`VITE_FIREBASE_*`, `VITE_API_BASE_URL`, `VITE_RECAPTCHA_ENTERPRISE_SITE_KEY`, `ALLOWED_ORIGINS`) — never printed in logs.

---

## 3. Local Tooling Scripts

- **Bundle scan:** `node scripts/bundle-scan.js` (scans `frontend/dist/index.html` and `frontend/dist/assets/*.{js,css}` for loopback/emulator URLs including `/us-central1/api` and `/asia-south1/api`, `lifecare-b546d`, `demo-lifecare-local-api-key`, private keys, local seed passwords, App Check debug literals, and `serviceAccountKey` refs; does **not** flag legitimate `https://asia-south1-<projectId>.cloudfunctions.net/api` URLs).
- **Deployment preflight (read-only; never deploys):**
  ```powershell
  node scripts/preflight.js --env staging --project <YOUR_STAGING_PROJECT_ID>
  node scripts/preflight.js --env production --project lifecare-b546d
  ```
  - Refuses missing `--env` or `--project`, unknown flags, `--flag=value` syntax, duplicate flags, and `--skip-bundle-scan` (skip is internal test-only).
  - Hard-refuses `--env staging --project lifecare-b546d`, `.firebaserc` staging alias pointing at `lifecare-b546d`, or mismatching `--project`.
  - Rejects placeholders (`<...>`, `YOUR_`, `.invalid`, `example`), HTTP/wildcard/loopback/unspecified (`localhost`, `127.*`, `[::1]`, `0.0.0.0`, `[::]`), empty `ALLOWED_ORIGINS` segments, query/fragment `VITE_API_BASE_URL`, mismatched `VITE_FIREBASE_PROJECT_ID`, `REQUIRE_APP_CHECK=false`, `REQUIRE_EMAIL_VERIFICATION=false`, and `VITE_APP_CHECK_DEBUG_TOKEN`.
  - Safely inspects `functions/.env.<projectId>` (when present) for disabled flags, invalid origins, malformed lines, and conflicts with `process.env` without ever printing values.
  - Checks `firebase.json` (`hosting.public === "frontend/dist"`, `functions.ignore` includes `"scripts"`, `firestore.rules`/`indexes`), `firestore.indexes.json`, and runs `bundle-scan.js`.
- **Preflight unit tests:** `node --test scripts/preflight.test.js`.

---

## 4. Dependency Security & `uuid` Advisory Decision

Verified via `npm audit --omit=dev`:
- **`frontend/`:** **`0` vulnerabilities** (`firebase@13.5.0`, `react@19.3.1`, `vite@8.4.2`, `vitest@5.1.2`).
- **`functions/`:** **`8` moderate** post-`npm ci` (earlier same-session run reported **`9` moderate** when npm included `firebase-functions` via peer traversal), all tracing to the single **`uuid@9.0.1`** advisory (`uuid <11.1.1`, `GHSA-w5hq-g745-h8pq`) transitively required by **`firebase-admin@13.10.0`** (`gaxios`, `google-gax`, `@google-cloud/firestore`, `teeny-request`, `@google-cloud/storage`, `retry-request`, `firebase-admin`, `uuid`, and optionally `firebase-functions`).
  - **Why not upgraded now:** Direct inspection of `functions/node_modules/firebase-functions/package.json` confirms `firebase-functions@6.6.0` declares `peerDependencies: { "firebase-admin": "^11.10.0 || ^12.0.0 || ^13.0.0" }`. Installing `firebase-admin@14.7.0` breaks peer compatibility and introduces a major breaking SDK change.
  - **Decision:** Do **not** force `--force` or override `uuid` blindly across major versions (`uuid@9` CJS vs `uuid@11` ESM/export changes). Track upstream `firebase-functions` releases adding `firebase-admin@^14.0.0` support; upgrade in a dedicated branch and re-run the entire backend, rules, and multi-emulator E2E suite.
  - **CI gate:** `--audit-level=high` blocks any new High/Critical advisories while the informational audit prints the tracked `8–9` moderate advisories.

---

## 5. Bundle Optimization Summary (`P6-3` / Updated `P7-2E`)

Configured in [frontend/vite.config.js](../frontend/vite.config.js) via Vite 8 / Rolldown `build.rolldownOptions.output.codeSplitting.groups` (zero new dependencies; all routes and auth flows preserved):

| Chunk | Phase 5 Baseline | Phase 7 P7-2E Verified (`npm run build`) |
| --- | --- | --- |
| Main app entry (`index-*.js`) | `989.58 kB` (`297.86 kB` gzip) | **`75.20 kB` (`19.81 kB` gzip)** (`-92.4%`) |
| `firebase-core-*.js` | Bundled in `index` | `102.98 kB` (`35.67 kB` gzip) |
| `firebase-auth-*.js` | Bundled in `index` | `87.39 kB` (`25.68 kB` gzip) |
| `react-vendor-*.js` | Bundled in `index` | `311.44 kB` (`98.40 kB` gzip) |
| `firebase-firestore-*.js` | Bundled in `index` | **`424.63 kB` (`124.04 kB` gzip)** |
| Total build time | `465ms` | `805ms` (**zero `>500 kB` warnings**) |

*(All chunks are now strictly under Vite's `500 kB` default threshold — zero circular chunk imports and zero warnings without raising `chunkSizeWarningLimit`. Live GitHub Actions rerun for commit `f445311` failed at `Backend` `Lint backend` on run `52311028223`; the P7-2A fix passed locally after clean `npm ci --prefix functions` and awaits push for live CI confirmation.)*
