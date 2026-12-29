# LifeCare Development Status & Session Handover

**Project Location:** `C:\Users\asmit\LifeCare`
**Firebase Project ID:** `lifecare-b546d` (`asia-south1`, Mumbai — live Firestore `(default)` location)
**Branch / Base Commit:** `main` at `f445311f7e52c229b8e00cb920785ebe612221c8` (`feat: complete Phase 6 deployment readiness and hardening`, pushed to `origin/main`)
**Working Tree Status:** Phase 7 P7-1 audit and P7-2 local remediation (`P7-2A`–`P7-2E`) completed and verified locally (**uncommitted**). **No production deploy, Firebase resource mutation, TTL activation, or billing change performed.**
**Deployment Verdict:** **`NOT READY FOR PRODUCTION DEPLOYMENT`** (and no isolated staging project exists yet).

---

## Completed & Verified Locally (Phases 1–7 P7-2)

- **Phases 1–4:** Patient, Doctor, and Admin portals, strict route/role guards, Express 5 Cloud Functions Gen 2 trusted API, scoped time-limited consent lifecycle, out-of-band `bootstrapAdmin.js`, and non-PHI audit trail.
- **Phase 5 (`4620eeb` → `0ec9290`):** Security audit & remediation (`0` Crit / `0` High / `0` unresolved Med): `adminGen`/`activeGeneration` fencing, `authSyncVersion` doctor Auth claim sync fencing, idempotent `sync-auth`, hosted-cloud fail-closed env detection, App Check frontend & backend wiring, server-side email verification + `<EmailVerificationBanner />`, distributed transactional Firestore rate limiting (`rateLimits/{sha256(key)}`), strict `https://`-only CORS, cursor pagination across 7 UI pages, and strict `firestore.rules`.
- **Phase 6 (`f445311`):** Env-driven `firebaseConfig.js`, `<ConfigErrorScreen />`, `firebase.json` Hosting + SPA rewrite + hardened headers/CSP/cache rules, `.env.example` templates, `.nvmrc`/`.node-version` (`22`), `.github/workflows/ci.yml` (Node `22`, Temurin JDK `25`, pinned `firebase-tools@15.39.0`), Vite 8 / Rolldown bundle splitting (all chunks `<500 kB`), `scripts/bundle-scan.js` (`index.html` + `assets/*.{js,css}`), `scripts/secret-scan.js`, and `scripts/preflight.js`.
- **Phase 7 P7-1 & P7-2 (local, uncommitted):**
  - **P7-1:** Live read-only audit uncovered CI `Backend` lint failure on `f445311` (run `52311028223`), `us-central1` vs. live `asia-south1` region mismatch, `DELETE_PROTECTION_DISABLED`, `POINT_IN_TIME_RECOVERY_DISABLED`, `0` backups/schedules, only `1/10` composite indexes live, stale `2026-12-10` Hosting release, and doc drift.
  - **P7-2A (Backend CI fix):** Added `eslint@^10.15.0` directly to `functions/package.json` `devDependencies` (locked `10.15.0`), updated `functions` `lint` script to standalone `eslint`, added `.firebaserc` to CI JSON validation, and verified clean `npm ci --prefix functions` + standalone lint pass. *(Live GitHub Actions rerun awaits commit/push.)*
  - **P7-2B (Doc drift):** Reconciled `README.md`, `LIFECARE_DEVELOPMENT_STATUS.md`, `docs/CI_CD_GUIDE.md`, `docs/DEPLOYMENT_RUNBOOK.md`, `docs/PRODUCTION_READINESS_CHECKLIST.md`, `docs/STAGING_SETUP_GUIDE.md`, `docs/OPERATIONS_AND_ROLLBACK.md`, `docs/architecture.md`, plus historical addenda on `PHASE_5_FINAL_REPORT.md` and `PHASE_6_EXECUTION_REPORT.md`.
  - **P7-2C (Region & App Check):** Aligned `functions/index.js` and `frontend/src/services/apiClient.js` dev emulator fallback to `asia-south1`; updated `scripts/bundle-scan.js` `EMULATOR_API_PATH` to catch both `/us-central1/api` and `/asia-south1/api` without false-positiving on deployed `https://asia-south1-<projectId>.cloudfunctions.net/api`; added `resolveAppCheckSiteKey` so non-dev builds missing `VITE_RECAPTCHA_ENTERPRISE_SITE_KEY` fail closed to `<ConfigErrorScreen />` (`category: 'app_check'`); added unit tests.
  - **P7-2D (Indexes & TTL):** Audited all `10` composite indexes (`9` active, `1` unused `patientConsents: doctorUid ASC, status ASC` recommended for removal); added local declarative TTL `fieldOverrides` entry for `rateLimits.expireAt` (`ttl: true`, `indexes: []`) validated by `firebase-tools@15.39.0` `validateSpec`. **TTL is NOT enabled in live `lifecare-b546d`.**

## Latest Verification Snapshot (Phase 7 P7-2E)

| Check | Result |
| --- | --- |
| Frontend lint / tests / build | PASS / **`110/110`** (`7` files) / PASS (`805ms`, zero `>500 kB` warnings; `index` `75.20 kB`, `firebase-firestore` `424.63 kB`) |
| Backend clean `npm ci` / lint / tests | PASS (`418` pkgs) / PASS (standalone ESLint `10.15.0`) / **`58/58`** (`11` suites) |
| Preflight & scan tests | **`11/11`** PASS |
| Firestore Rules Emulator (`demo-lifecare-ci`) | **`15/15`** PASS |
| `firestore.indexes.json` `validateSpec` | PASS (`10` indexes, `1` `fieldOverrides`) |
| Bundle scan / Secret scan / JSON / `git diff --check` | `22` files (`0` hits) / `339` files (`0` hits) / `5/5` OK / exit `0` |
| `npm audit --omit=dev` | `frontend/`: **`0`**; `functions/`: **`8` moderate** post-`npm ci` (earlier same-session run: **`9` moderate**; single `uuid <11.1.1` / `GHSA-w5hq-g745-h8pq` advisory) |
| Multi-emulator E2E (`auth,firestore,functions`) | Not executed (no cross-platform E2E harness committed in repo yet) |
| GitHub Actions CI (`f445311` run `52311028223`) | `FAILURE` at `Backend` `Lint backend` (fixed locally in P7-2A; pending push for live rerun) |

## Remaining Blockers (External / Pre-Launch)

- Isolated staging Firebase project + Blaze plan + budget alerts + least-privilege IAM (verify/enable Cloud Functions API on `lifecare-b546d`).
- Real custom domains, DNS/TLS, `ALLOWED_ORIGINS`, Firebase Auth Authorized Domains, HSTS subdomain check, and Hosting CSP exact API origin (`connect-src`).
- Separate staging/production reCAPTCHA Enterprise site keys and App Check enforcement.
- Verified sender domain / custom SMTP (SPF/DKIM/DMARC) and Auth email verification templates.
- Live Firestore deployment: `9` missing composite indexes, `DELETE_PROTECTION`, `PITR`, daily GCS backup exports + restore drill, and approved `rateLimits.expireAt` TTL activation.
- Cloud Armor / External ALB (or API Gateway), Cloud Monitoring uptime & log-based alerts, legal/privacy compliance review for `asia-south1`, stale `2026-12-10` Hosting replacement, canary smoke tests, and optional Storage/registry scope decisions.

## Key Documents
- [docs/PHASE_7_DEPLOYMENT_READINESS_AUDIT.md](docs/PHASE_7_DEPLOYMENT_READINESS_AUDIT.md)
- [docs/PHASE_7_P2_IMPLEMENTATION_REPORT.md](docs/PHASE_7_P2_IMPLEMENTATION_REPORT.md)
- [docs/PRODUCTION_READINESS_CHECKLIST.md](docs/PRODUCTION_READINESS_CHECKLIST.md)
- [docs/DEPLOYMENT_RUNBOOK.md](docs/DEPLOYMENT_RUNBOOK.md)
- [docs/STAGING_SETUP_GUIDE.md](docs/STAGING_SETUP_GUIDE.md)
- [docs/CI_CD_GUIDE.md](docs/CI_CD_GUIDE.md)
- [docs/OPERATIONS_AND_ROLLBACK.md](docs/OPERATIONS_AND_ROLLBACK.md)
- [docs/ADMIN_AND_VERIFICATION_RUNBOOK.md](docs/ADMIN_AND_VERIFICATION_RUNBOOK.md)
- [docs/architecture.md](docs/architecture.md)
