# LifeCare — Isolated Staging Environment Setup Guide

**Status:** **BLOCKED** — No isolated staging Firebase project exists yet, no Blaze billing upgrade has been enabled, and no staging credentials/domains have been supplied.
**Safety Rule:** **Never** reuse or alias `lifecare-b546d` as staging. `scripts/preflight.js` explicitly refuses `--env staging --project lifecare-b546d`.

---

## 1. Staging Project Requirements

1. Create a brand-new, isolated Firebase project (for example, pick your own unique `<YOUR_STAGING_PROJECT_ID>` in Firebase Console — do **not** invent or reuse `lifecare-b546d`).
2. Keep staging Auth users, Firestore data, App Check keys, Domains, and billing alerts completely separate from production.
3. Use **synthetic test accounts and records only** in staging (never real patient data).
4. Record the exact Firestore database location/region **at creation time** (cannot be changed later) and match `functions/index.js` (`region: 'asia-south1'` — Mumbai, aligned with live `lifecare-b546d` `(default)` — see [OPERATIONS_AND_ROLLBACK.md](OPERATIONS_AND_ROLLBACK.md)).

---

## 2. Add the Staging Alias to `.firebaserc`

Currently [.firebaserc](../.firebaserc) contains only `"default": "lifecare-b546d"`. Once the real staging project exists, update `.firebaserc` manually:

```json
{
  "projects": {
    "default": "lifecare-b546d",
    "staging": "<YOUR_STAGING_PROJECT_ID>"
  }
}
```

Verify `.firebaserc` `staging` does **not** match `lifecare-b546d` (also enforced by `scripts/preflight.js`).

---

## 3. Enable Required Firebase Services & Blaze Billing

1. **Authentication:** Enable **Email/Password** sign-in provider. Add the exact staging Hosting domain(s) under **Authentication → Settings → Authorized domains**.
2. **Cloud Firestore:** Create the database in **Standard edition** in the approved region. Do **not** start in open test mode; rules will be deployed from `firestore.rules`.
3. **Blaze Plan & Budget Alerts:** Required to deploy Cloud Functions Gen 2 (`exports.api`). Link a billing account and create strict GCP budget alerts at **50% / 90% / 100%** (plus email/PubSub notifications).
4. **Firebase Hosting:** Initialize the default Hosting site (or custom staging HTTPS domain) matching `firebase.json` (`"public": "frontend/dist"`, SPA rewrites, security headers/CSP).
5. **Cloud Storage (Deferred unless approved):** Do **not** create/expose public buckets; metadata-only MVP does not require Storage.

---

## 4. Least-Privilege IAM Recommendations

- **Functions runtime service account:** Grant only what `exports.api` requires:
  - Firestore read/write (`roles/datastore.user`)
  - Firebase Auth user/claim/revocation management (scoped custom role or `roles/firebaseauth.admin` — avoid Project Owner)
  - Firebase App Check token verification (`roles/firebaseappcheck.tokenVerifier` or project-scoped verifier permission)
  - Cloud Logging writer (`roles/logging.logWriter`)
- **Out-of-band `bootstrapAdmin.js` operator:** Use short-lived interactive Application Default Credentials (never commit `serviceAccountKey.json`). Always pass explicit `GCLOUD_PROJECT=<YOUR_STAGING_PROJECT_ID>` — `bootstrapAdmin.js` now refuses to run outside emulators without it.
- **No CI deploy credentials yet:** `.github/workflows/ci.yml` uses `permissions: { contents: read }` and zero Firebase secrets.

---

## 5. App Check, CORS & SMTP Configuration (Staging)

### A. Firebase App Check (reCAPTCHA Enterprise)
1. Enable **reCAPTCHA Enterprise** API in the **staging** GCP project.
2. Create a **staging-only** website key restricted to exact staging HTTPS hostname(s) (never share with production).
3. Register the staging web app in **Firebase Console → App Check** using that reCAPTCHA Enterprise key.
4. Supply its public site key as `VITE_RECAPTCHA_ENTERPRISE_SITE_KEY` at staging build time.
5. Keep `REQUIRE_APP_CHECK=true` (do **not** disable it or pass `VITE_APP_CHECK_DEBUG_TOKEN` in staging builds).

### B. CORS (`ALLOWED_ORIGINS`)
Create untracked `functions/.env.<YOUR_STAGING_PROJECT_ID>` (ignored by `.gitignore`; copy structure from [functions/.env.example](../functions/.env.example)):

```dotenv
ALLOWED_ORIGINS=https://<YOUR_STAGING_HOSTING_DOMAIN>
REQUIRE_APP_CHECK=true
REQUIRE_EMAIL_VERIFICATION=true
```

### C. SMTP & Email Verification Templates
1. Configure a verified staging sender domain (SPF, DKIM, and DMARC DNS records) or dedicated sandbox SMTP provider so verification emails do not silently drop or land in spam.
2. Customize **Authentication → Templates → Email address verification** to link back to the staging HTTPS domain.
3. Verify delivery, link completion, 45-second resend cooldown, and **Refresh Verification Status** end to end on staging.

---

## 6. Firestore TTL & Edge Protection Setup (Staging)

Because `gcloud` is not installed on the current local Windows workstation, run either in **GCP Cloud Shell** (with project selected) or after installing Google Cloud SDK:

```bash
# Enable Firestore TTL deletion on rateLimits.expireAt
gcloud firestore fields ttls update expireAt \
  --collection-group=rateLimits \
  --enable-ttl \
  --project=<YOUR_STAGING_PROJECT_ID>

# Confirm TTL status (may show CREATING -> ACTIVE)
gcloud firestore fields ttls list --project=<YOUR_STAGING_PROJECT_ID>
```

**Note:** `firestore.indexes.json` now declares `rateLimits.expireAt` TTL (`"ttl": true, "indexes": []`) locally; it is **NOT** active in production (`lifecare-b546d`) yet. Deploying `firestore:indexes` on staging will activate TTL there (permanent deletion of expired rate-limit buckets).

**Console alternative:** Firebase / GCP Console → Firestore → **TTL** → **Create policy** → Collection group: `rateLimits`, Timestamp field: `expireAt`.

---

## 7. Staging Frontend Build, Preflight & Ordered Deploy

Always run **preflight** before deploying (never omits `--env` or `--project`):

```powershell
# 1. Supply untracked staging env vars (from frontend/.env.example & functions/.env.example)
# 2. Build staging bundle (uses explicit VITE_FIREBASE_* — never falls back to lifecare-b546d)
npm.cmd --prefix frontend run build -- --mode staging

# 3. Verify preflight + bundle scan (must exit 0; refuses lifecare-b546d when --env staging)
node scripts/preflight.js --env staging --project <YOUR_STAGING_PROJECT_ID>

# 4. Deploy Rules & composite indexes FIRST
firebase.cmd deploy --only firestore:rules,firestore:indexes --project <YOUR_STAGING_PROJECT_ID>

# 5. Wait until ALL 10 composite indexes are READY (Cloud Shell / gcloud / Console)
gcloud firestore indexes composite list --project=<YOUR_STAGING_PROJECT_ID>

# 6. Deploy Functions Gen 2 API
firebase.cmd deploy --only functions:api --project <YOUR_STAGING_PROJECT_ID>

# 7. Deploy Hosting
firebase.cmd deploy --only hosting --project <YOUR_STAGING_PROJECT_ID>

# 8. Out-of-band staging canary admin bootstrap (explicit GCLOUD_PROJECT required)
$env:GCLOUD_PROJECT='<YOUR_STAGING_PROJECT_ID>'
node functions/scripts/bootstrapAdmin.js --uid <STAGING_CANARY_ADMIN_UID> --confirm-admin-bootstrap
```

---

## 8. Staging Canary Validation Checklist (P6-9 Gate)

Run using **synthetic canary accounts only**:
1. `GET /health` returns `200`; unauthorized `Origin` returns `403 cors_forbidden`; valid staging origin preflight succeeds.
2. Missing or invalid `X-Firebase-AppCheck` returns `401`; real staging browser requests succeed.
3. Unverified patient receives `403 email_not_verified` on `POST /consents` while `POST /consents/:id/revoke` still works; email link + refresh clears banner.
4. Unverified doctor blocked from `PATCH /doctors/me` and `/doctor/patients`; rejected/suspended doctor profile edits remain locked.
5. Patient A cannot read Patient B records (API or Firestore SDK); doctor cannot directly read `medicalRecords` or `patientConsents`; client cannot touch `admins`, `auditLogs`, `doctorVerificationRequests`, or `rateLimits`.
6. Patient grants consent → doctor reads permitted scope only → patient revokes → immediate `403` on retry.
7. Admin approves/suspends canary doctor with evidence reference; confirm `POST /admin/doctors/:uid/sync-auth` returns `alreadySynced: true`.
8. Pagination cursors, cross-tenant cursor rejection, `X-RateLimit-*` headers, `rateLimits` hashed docs with `expireAt`, and `429` + `Retry-After` work; logs contain zero PHI and zero startup security warning messages.
9. Test CSP headers on Hosting (login, register, verification link, reCAPTCHA Enterprise badge/token minting — zero console CSP violations). Before testing API calls against Hosting, add **only** the exact deployed staging API HTTPS origin to `connect-src` in `firebase.json` (broad `*.cloudfunctions.net` / `*.run.app` wildcards were intentionally removed in Phase 6 remediation). Also verify via `curl -I https://<YOUR_STAGING_HOSTING_DOMAIN>/dashboard/consents` that rewritten SPA HTML routes return `Cache-Control: no-cache, no-store, must-revalidate` while `/assets/*` returns `public, max-age=31536000, immutable`, and verify `style-src 'self' 'unsafe-inline'` necessity for reCAPTCHA Enterprise.
10. Test rollback of Hosting release and Functions revision (see [OPERATIONS_AND_ROLLBACK.md](OPERATIONS_AND_ROLLBACK.md)).
