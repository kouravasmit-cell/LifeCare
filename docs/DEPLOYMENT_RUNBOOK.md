# LifeCare — Future Deployment, Rollback & Smoke-Test Runbook

**Project:** LifeCare (`lifecare-b546d`)
**Functions Region:** `us-central1` (`exports.api`, `maxInstances: 10`, `cors: false`)
**Status:** Preparation guide ONLY. **Do not execute these commands until every blocking item in [PRODUCTION_READINESS_CHECKLIST.md](PRODUCTION_READINESS_CHECKLIST.md) is signed off.**

> **Security Notice:** All placeholders in angle brackets (`<...>`) must be supplied by the deployment operator. Never commit `.env.production`, service account keys, reCAPTCHA private keys, or admin credentials to Git.

---

## 1. Prerequisites & Pre-Deployment Checks

Run from `C:\Users\asmit\LifeCare` on a Node `22` LTS environment (recommended to match `functions/package.json` `"engines": { "node": "22" }`) and JDK `25+` (for emulator verification):

```powershell
# 1. Confirm clean Git state on expected commit
git status --short --branch
git rev-parse HEAD

# 2. Verify all local test, lint, and rule checks pass
npm.cmd --prefix frontend run test
npm.cmd --prefix frontend run lint
npm.cmd --prefix functions test
npm.cmd --prefix functions run lint
firebase.cmd emulators:exec --only firestore --project lifecare-b546d "npm.cmd --prefix functions run test:rules"

# 3. Verify dependency advisories (confirm no new Critical/High)
npm.cmd --prefix frontend audit --omit=dev
npm.cmd --prefix functions audit --omit=dev
```

Before deploying, confirm in Firebase / GCP Console:
- Firebase **Blaze** plan enabled with budget alerts (50% / 90% / 100%).
- **Firestore Point-in-Time Recovery (PITR)** and scheduled exports configured.
- **reCAPTCHA Enterprise** site key created for the exact production HTTPS domain(s) and registered in **Firebase App Check**.
- **Authorized Domains** in Firebase Authentication includes the exact production HTTPS domain(s); email verification template / custom SMTP verified.
- **Cloud Armor / API Gateway** (or equivalent edge rate limiter) planned/configured in front of the `api` endpoint.

---

## 2. Configure Environment Variables

### Backend (`functions/.env.lifecare-b546d` — NOT committed to Git)

```dotenv
# Comma-separated exact HTTPS origins ONLY (no trailing slashes, paths, wildcards, or http://)
ALLOWED_ORIGINS=https://<YOUR_PRODUCTION_DOMAIN>

# Keep fail-closed defaults enabled (omit or set explicitly to true)
REQUIRE_APP_CHECK=true
REQUIRE_EMAIL_VERIFICATION=true
```

Verify hosted cloud startup logs do **not** emit any of these warnings:
- `SECURITY WARNING: REQUIRE_APP_CHECK=false...`
- `SECURITY WARNING: REQUIRE_EMAIL_VERIFICATION=false...`
- `CONFIGURATION WARNING: ALLOWED_ORIGINS is unset...`

### Frontend (`frontend/.env.production` — NOT committed to Git)

```dotenv
# Public deployed Cloud Functions Gen 2 HTTPS URL (must NOT be 127.0.0.1 / emulator URL)
VITE_API_BASE_URL=https://<REGION>-lifecare-b546d.cloudfunctions.net/api

# Public reCAPTCHA Enterprise site key registered in Firebase App Check
VITE_RECAPTCHA_ENTERPRISE_SITE_KEY=<YOUR_RECAPTCHA_ENTERPRISE_SITE_KEY>
```

> Never set `VITE_APP_CHECK_DEBUG_TOKEN` in production builds (and `frontend/src/firebase/firebase.js` ignores it outside `import.meta.env.DEV`).

---

## 3. Build & Scan Production Frontend Bundle

```powershell
# Build with production environment variables
npm.cmd --prefix frontend run build

# Scan frontend/dist/assets for forbidden dev/emulator strings or secrets
node -e "const fs=require('fs'),p=require('path'); const dir='frontend/dist/assets'; const files=fs.readdirSync(dir).filter(x=>x.endsWith('.js')||x.endsWith('.css')); const pats=[/127\.0\.0\.1/,/localhost:5001/,/localhost:8080/,/localhost:9099/,/us-central1\/api/,/BEGIN PRIVATE KEY/,/LocalAdminOnly/,/LocalDoctorOnly/,/FIREBASE_APPCHECK_DEBUG_TOKEN/,/serviceAccountKey/i]; let hits=0; for (const f of files) { const c=fs.readFileSync(p.join(dir,f),'utf8'); for (const re of pats) { if (re.test(c)) { console.error('FORBIDDEN HIT:', f, re); hits++; } } } console.log('Scanned', files.length, 'files, hits:', hits); if (hits>0) process.exit(1);"
```

Note: If `VITE_API_BASE_URL` uses the default `cloudfunctions.net` hostname containing `/api` (not `us-central1/api` emulator path), inspect any match manually to confirm it is your HTTPS production URL and **not** a loopback emulator URL.

---

## 4. Deploy Backend, Firestore Rules, Indexes & TTL (Staged Order)

Always deploy to a **staging** project first, validate completely, and only then target `lifecare-b546d`.

```powershell
# 1. Deploy Firestore Rules and composite indexes FIRST
firebase.cmd deploy --only firestore:rules,firestore:indexes --project <PROJECT_ID>

# 2. Wait until ALL composite indexes show state=READY before serving traffic
gcloud firestore indexes composite list --project=<PROJECT_ID>

# 3. Enable Firestore TTL deletion policy on rateLimits.expireAt
gcloud firestore fields ttls update expireAt --collection-group=rateLimits --enable-ttl --project=<PROJECT_ID>

# 4. Deploy Cloud Functions Gen 2 API (scripts/ and test/ are excluded by firebase.json)
firebase.cmd deploy --only functions:api --project <PROJECT_ID>

# 5. Deploy Hosting (configure firebase.json hosting target/public="frontend/dist" and SPA rewrites before running)
#    Ensure Security Headers (HSTS, CSP, X-Content-Type-Options, X-Frame-Options) are configured in hosting headers.
firebase.cmd deploy --only hosting --project <PROJECT_ID>
```

> **Note:** Current `firebase.json` intentionally does not include a `hosting` block yet (no production deployment has been configured). Add `"hosting": { "public": "frontend/dist", ... }` with SPA rewrites to `/index.html` and security headers during deployment onboarding.

---

## 5. Out-of-Band Initial Administrator Bootstrap

Run strictly from a hardened operator terminal with short-lived privileged credentials (never inside Cloud Functions or GitHub Actions):

```powershell
cd C:\Users\asmit\LifeCare\functions
node scripts/bootstrapAdmin.js --uid <AUTH_UID> --confirm-admin-bootstrap
```

Confirm:
- Target UID has a **verified** email address and is **not** a doctor account.
- Output reports `status: "granted"` with `activeGeneration` matching Auth custom claim `adminGen`.
- `auditLogs` contains `ADMIN_BOOTSTRAP_INITIATED` and `ADMIN_BOOTSTRAP_COMPLETED`.
- Sign out and back in on the frontend to receive the new ID token carrying `role: "admin"` and `adminGen`.

See [ADMIN_AND_VERIFICATION_RUNBOOK.md](ADMIN_AND_VERIFICATION_RUNBOOK.md) for revoke, rollback, and lock-recovery procedures.

---

## 6. Monitoring, Alerting & Backup Configuration

Configure in Google Cloud Monitoring / Logging:
1. **Uptime check:** `GET https://<API_BASE_URL>/health` (expects HTTP `200`, `{"status":"ok","service":"lifecare-api"}`).
2. **Log-based alerts (high priority):**
   - `AUTH_CLAIM_SYNC_FAILED` (doctor Auth claim/token revocation failure requiring `"Retry Auth Sync"`).
   - `ADMIN_BOOTSTRAP_FAILED`, `ADMIN_REVOKE_FAILED`, `ADMIN_ROLLBACK_FAILED` (`reconciliationRequired: true`).
   - Elevated HTTP `503` (`rate_limit_unavailable`, `app_check_unavailable`, `reconciliation_required`).
   - Elevated HTTP `401` (`app_check_required`, `app_check_invalid`) after rollout.
   - Elevated HTTP `429` (`rate_limit_exceeded`).
   - Startup override warnings (`SECURITY WARNING:` / `CONFIGURATION WARNING:`).
3. **Backup & retention:**
   - Enable Firestore PITR (7-day window) + daily scheduled export to a dedicated, locked GCS backup bucket.
   - Periodically test restoring a backup to an isolated non-production project.

---

## 7. Post-Deployment Smoke Tests & Security Verification

Use **synthetic canary accounts only** (never real patient data):

1. **Health & CORS:**
   - `GET /health` returns `200`.
   - Request with unauthorized `Origin: https://evil.example` returns `403` (`cors_forbidden`) with no `Access-Control-Allow-Origin`.
   - Preflight from `https://<YOUR_PRODUCTION_DOMAIN>` succeeds.
2. **App Check Enforcement:**
   - Request to any non-`/health` endpoint **without** `X-Firebase-AppCheck` returns `401` (`app_check_required`).
   - Request with bogus `X-Firebase-AppCheck: invalid` returns `401` (`app_check_invalid`).
   - Browser portal requests with real reCAPTCHA Enterprise token succeed.
3. **Email Verification Enforcement:**
   - Unverified patient receives `403 email_not_verified` on `POST /consents` while `POST /consents/:id/revoke` still succeeds.
   - Unverified doctor receives `403 email_not_verified` on `PATCH /doctors/me` and `/doctor/patients`.
   - Completing verification email link + clicking **Refresh Verification Status** clears the banner and unlocks permitted actions.
4. **Role Isolation & Consent Lifecycle:**
   - Patient A grants consent to verified Doctor → Doctor reads only permitted records → Patient A revokes consent → immediate `403` on retry.
   - Patient A cannot read Patient B records (direct SDK or API).
   - Doctor cannot directly read `medicalRecords` or `patientConsents` via Firestore client SDK.
   - Client SDK cannot read/write `admins`, `auditLogs`, `doctorVerificationRequests`, or `rateLimits`.
5. **Admin Gate & Rate Limiting:**
   - Non-admin returns `403` on `/admin/verification-requests`, `/admin/audit-logs`, and `/admin/doctors/:uid/sync-auth`.
   - Admin approves/suspends synthetic doctor with evidence reference; verify `AUTH_CLAIM_SYNC_FAILED` does not fire; verify `X-RateLimit-Limit` / `X-RateLimit-Remaining` headers appear and hashed docs appear under `rateLimits` with `expireAt`.
   - Verify `POST /admin/doctors/:uid/sync-auth` returns `alreadySynced: true` for the synced canary doctor.

---

## 8. Rollback Procedures

- **Frontend Hosting rollback:** Use Firebase Hosting release history to roll back immediately to the previous known-good release (`firebase hosting:clone` or Console **Rollback**).
- **Cloud Functions rollback:** Revert to the previous Git tag/commit, re-verify tests, and redeploy `functions:api` — or shift Cloud Run traffic revision back to the prior healthy revision via `gcloud run services update-traffic`.
- **Firestore Rules rollback:** Redeploy the prior commit's `firestore.rules` only after confirming it does **not** weaken patient isolation or server-only collections. Never weaken rules to work around a bug.
- **Compromised Admin rollback:** Immediately run `node scripts/bootstrapAdmin.js --uid <AUTH_UID> --revoke --confirm-admin-bootstrap`, verify `admins/{uid}.status === "revoked"` and `activeGeneration === null`, and follow Section 7 of [ADMIN_AND_VERIFICATION_RUNBOOK.md](ADMIN_AND_VERIFICATION_RUNBOOK.md) if locked or degraded.
- **Compromised Doctor rollback:** Suspend via `/admin/verifications` (immediately deletes `doctorDirectory/{uid}`, blocks backend access, updates Auth claim, and revokes refresh tokens). If Auth sync fails, click **Retry Auth Sync** once Auth recovers.
- **Emergency App Check / Email Verification incident note:** Never disable `REQUIRE_APP_CHECK` or `REQUIRE_EMAIL_VERIFICATION` in production permanently. Any emergency rollback window must be time-boxed, ticketed, and monitored for the resulting startup security warnings.
