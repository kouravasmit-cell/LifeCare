# LifeCare — Phase 9, Task 1: Multi-Emulator End-to-End Testing Foundation

**Project:** LifeCare (`C:\Users\asmit\LifeCare`)
**Branch / Baseline Commit:** `main` at `ce1361ff68c2f5402fb3961fc5baaa95b34c89ef` (`security: complete zero-cost Phase 8 preparation`)
**Date:** `2026-12-29`
**Mode:** Local-only zero-cost implementation (**no** commit, **no** push, **no** deploy, **no** billing, **no** staging project, **no** production changes, **no** new npm dependencies)

---

## 1. Existing Infrastructure Audit Findings

- **Already configured in [firebase.json](../firebase.json):**
  - `auth`: `127.0.0.1:9099`
  - `firestore`: `127.0.0.1:8080` (`firestore.rules` + `firestore.indexes.json`)
  - `functions`: `127.0.0.1:5001` (`exports.api`, `region: 'asia-south1'`, `cors: false`)
  - `ui`: `127.0.0.1:4000`, `singleProjectMode: true`
- **Frontend emulator connection:** [firebase.js](../frontend/src/firebase/firebase.js) connects to `http://127.0.0.1:9099` and `127.0.0.1:8080` strictly when `import.meta.env.DEV && VITE_USE_FIREBASE_EMULATORS !== 'false'`. [apiClient.js](../frontend/src/services/apiClient.js) routes to `http://127.0.0.1:5001/<projectId>/asia-south1/api` strictly in the same dev-only branch.
- **Backend emulator connection:** [env.js](../functions/src/lib/env.js) recognizes `FUNCTIONS_EMULATOR === 'true'` (without `K_CONFIGURATION` or `GAE_ENV`) as local dev mode; `firebase-admin` automatically talks to `FIREBASE_AUTH_EMULATOR_HOST` and `FIRESTORE_EMULATOR_HOST`.
- **Existing test commands:** `frontend` (`lint`, `test`, `build`); `functions` (`lint`, `test`, `test:rules`); `scripts/preflight.test.js`.
- **Gaps found:** No multi-emulator (`auth,firestore,functions`) E2E test suite, no E2E runner with overlap/port guards, and no CI E2E job.
- **Port conflict / overlap risk:** Concurrent runs collide on `9099`, `8080`, and `5001`.
- **Cleanup strategy:** Auth & Firestore Emulator REST reset endpoints (`DELETE /emulator/v1/projects/demo-lifecare-e2e/...`).

---

## 2. E2E Architecture & Security Guarantees

- **Zero new dependencies:** Reuses `firebase` (`13.5.1`), `firebase-admin` (`13.5.0`), Node.js built-in `node:test`, `node:assert/strict`, `node:net`, `node:crypto`, `fetch`, and `firebase-tools@15.39.0`.
- **Strict isolation guards (fail closed):**
  - [scripts/run-e2e.js](../scripts/run-e2e.js) hard-pins `E2E_PROJECT_ID = 'demo-lifecare-e2e'`, clears `GOOGLE_APPLICATION_CREDENTIALS`, acquires an exclusive temp lockfile (`os.tmpdir()/lifecare-e2e.lock`) with stale-PID recovery, checks that `9099`/`8080`/`5001` are free before start, runs `firebase emulators:exec --only auth,firestore,functions --project demo-lifecare-e2e "node --test functions/test/e2e.test.js"`, shuts down all emulators cleanly, and propagates exact non-zero exit codes.
  - [functions/test/e2e.test.js](../functions/test/e2e.test.js) aborts immediately unless project ID starts with `demo-` and **all three** emulator hosts (`FIREBASE_AUTH_EMULATOR_HOST`, `FIRESTORE_EMULATOR_HOST`, `FUNCTIONS_EMULATOR_HOST`) point to loopback (`127.0.0.1` / `localhost`).
- **No production fallback, no real data, no hardcoded secrets:** Separate named client SDK app instances (`deleteApp()` cleanup), dynamic runtime synthetic passwords (`crypto.randomBytes(12)`), and complete Auth + Firestore emulator wipe in `beforeEach` and `after`.
- **Real rules & real API:** Client SDK operations execute against live `firestore.rules`; HTTP calls execute against real `exports.api` (`http://127.0.0.1:5001/demo-lifecare-e2e/asia-south1/api`) with live token-revocation checking (`verifyIdToken(token, true)`).

---

## 3. E2E Test Scenarios Implemented ([functions/test/e2e.test.js](../functions/test/e2e.test.js))

1. **A. Authentication:** Patient registration, login, invalid password rejection, logout (`auth.currentUser === null`), and unauthenticated Firestore/API denials (`permission-denied` / `401 unauthenticated`).
2. **B. Patient profile:** Create `users/{uid}` (`LC-${uid}`), read own, update permitted fields (`fullName`, `phoneNumber`), reject `patientId` modification, and reject Patient B cross-patient read/update.
3. **C. Medical records:** Create authorized patient record (`verificationStatus: 'unverified'`), query own records, verify ownership fields, deny Patient B read/query/spoofed write, and deny forged `verified` create, update, and delete.
4. **D. Doctor access and consent:** Seed synthetic active admin (`admins/{uid}` + `adminGen: 1`), register 2 doctors via `POST /doctors/register` (`201`), approve both via `POST /admin/doctors/:uid/decision` (`200`), confirm direct doctor SDK reads of `medicalRecords` & `patientConsents` fail, confirm Doctor 1 without consent gets `403`, grant category-scoped consent via `POST /consents` (`201`), confirm Doctor 1 receives **only** permitted `Laboratory Report` record (`rec-lab-1`, hiding `Prescription`), confirm Doctor 2 cannot reuse Doctor 1's consent (`403`), revoke via `POST /consents/:id/revoke` (`200`), confirm immediate post-revoke `403`, and verify `/audit/me` (`logs`) contains `CONSENT_GRANTED`, `RECORD_ACCESS_GRANTED`, `RECORD_ACCESS_DENIED`, and `CONSENT_REVOKED` with **zero PHI**.
5. **E. Cloud Functions/API:** `/health` (`200` + `nosniff`, `DENY`, `no-store`, `x-correlation-id`), invalid JWT (`401`), unknown route (`404`), patient→doctor/admin (`403`), doctor→patient (`403`), invalid consent `scopeType: 'all'` (`400 invalid_input`), and disabled account token rejected with `401` via live `checkRevoked=true`.

---

## 4. Local Commands & CI Integration

### Local Execution
```powershell
# From repository root:
node scripts/run-e2e.js

# Or via functions package script:
npm.cmd --prefix functions run test:e2e
```

### CI Integration ([.github/workflows/ci.yml](../.github/workflows/ci.yml))
Added parallel job `multi-emulator-e2e` (`Multi-Emulator E2E (Auth + Firestore + Functions Gen 2)`):
- Inherits `permissions: { contents: read }` (zero deploy permissions, zero secrets, zero paid services).
- Uses Node.js `22`, Temurin JDK `25`, `npm ci --prefix functions`, pinned `firebase-tools@15.39.0`, and `node scripts/run-e2e.js` (`demo-lifecare-e2e`).
- **CI status:** Added locally only (**not yet executed on GitHub Actions**, as no commit/push was performed).

---

## 5. Exact Verification Results (`2026-12-29`)

| Check | Exact Result | Exit Code |
| --- | --- | --- |
| `node scripts/run-e2e.js` (`auth,firestore,functions`, `demo-lifecare-e2e`) | **PASS** — `5/5` suites (`A` `5901.99ms`, `B` `827.1618ms`, `C` `347.3706ms`, `D` `2397.0193ms`, `E` `147.2115ms`; total `11644.1806ms`) | `0` |
| `npm.cmd --prefix frontend run lint` | **PASS** | `0` |
| `npm.cmd --prefix frontend run test` | **PASS** — `110/110` (`7/7` files, `7.76s`) | `0` |
| `npm.cmd --prefix functions run lint` *(includes `e2e.test.js`)* | **PASS** | `0` |
| `npm.cmd --prefix functions run test` | **PASS** — `58/58` (`11/11` suites, `1666.8919ms`) | `0` |
| `node --test scripts/preflight.test.js` | **PASS** — `23/23` (`1801.1407ms`) | `0` |
| Firestore Rules Emulator (`demo-lifecare-ci`) | **PASS** — `15/15` (`5635.7421ms`, standard edition; JDK `21.0.10` notice) | `0` |
| `node scripts/bundle-scan.js` | **PASS** — `22` files scanned, `0` findings | `0` |
| `node scripts/secret-scan.js` *(pre-report run)* | **PASS** — `356` files scanned, `0` unexpected hit(s) | `0` |
| JSON validation (`.firebaserc`, `firebase.json`, `firestore.indexes.json`, `frontend/package.json`, `functions/package.json`) | **PASS** — `5/5` valid JSON | `0` |
| `git diff --check` | **PASS** (normal Windows LF/CRLF notices only) | `0` |

*(No frontend source changed; frontend production build was not re-run in Phase 9 Task 1.)*

---

## 6. Known Limitations & Troubleshooting

1. **Emulator-mode security flags:** Under `FUNCTIONS_EMULATOR === 'true'`, `appCheck` and `emailVerified` enforcement default to `false` (and local dev CORS allows localhost) per [env.js](../functions/src/lib/env.js). App Check and email-verification fail-closed behavior remain covered by unit tests (`functions/test/phase5.test.js`) and **still must be verified live on staging (P8-7)**.
2. **Host JDK / Node notices:** Local host runs Node `26.15.0` and JDK `21.0.10` (`firebase-tools@16` will drop Java `< 25`; CI pins Node `22` and Temurin JDK `25`).
3. **Browser UI E2E not yet included:** This foundation covers real Auth SDK + real Firestore SDK + real Firestore Rules + real Cloud Functions Gen 2 HTTP API. Headless browser rendering (e.g., Playwright against Vite) can be layered on top in a future task if desired.
4. **Windows `cmd.exe` quoting:** `scripts/run-e2e.js` uses `windowsVerbatimArguments: true` so `firebase.cmd emulators:exec` preserves `"node --test functions/test/e2e.test.js"` without stripping inner quotes.
5. **Port in use (`EADDRINUSE`):** Stop any lingering emulator processes occupying `127.0.0.1:9099`, `8080`, or `5001` before rerunning.
6. **Stale lockfile:** If a prior run was force-killed (`SIGKILL`), `scripts/run-e2e.js` automatically detects dead PIDs and reclaims `os.tmpdir()/lifecare-e2e.lock`.
7. **Emulator debug logs:** Emulator runs generate `firebase-debug.log` and `firestore-debug.log` (both excluded by `.gitignore` `*.log`).
8. **CI verification pending:** The new `multi-emulator-e2e` job in `.github/workflows/ci.yml` has **not** run on GitHub Actions yet (commit/push not authorized).

---

## 7. Security Confirmations & Verdict

- **Phase 5, 6, 7, and 8 protections:** Intact (`firestore.rules`, `firestore.indexes.json`, `.firebaserc`, `firebase.json`, `functions/index.js`, `functions/src/**`, `scripts/preflight.js`, `scripts/bundle-scan.js`, and `scripts/secret-scan.js` untouched).
- **Functions packaging:** `firebase.json` `functions.ignore` already excludes `"test"` and `"scripts"`, so `functions/test/e2e.test.js` cannot be deployed.
- **Cost & production safety:** **$0 spent**; zero billing, zero staging creation, zero deployment, zero credentials created, production `lifecare-b546d` untouched.
- **Verdict:** **`PASS WITH CONDITIONS`** *(full multi-emulator E2E suite implemented and executed `5/5` green locally; conditions: CI run of the new `multi-emulator-e2e` job awaits owner-approved commit/push, and browser-driven UI / live App Check / live email-verification checks remain outside offline emulator scope).*
