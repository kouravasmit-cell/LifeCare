# LifeCare — Phase 8, P8-2: Staging Project Provisioning Plan

**Project:** LifeCare (`C:\Users\asmit\LifeCare`)
**Baseline Commit:** `54ec1c47b12ec0acaf5f45b08a4df7ce8f41d26e`
**Date:** `2026-12-29`
**Status:** **Planned / Owner approval pending** (**NO** project created, **NO** billing enabled, **NO** APIs enabled, **NO** IAM changed)

> [!IMPORTANT]
> The suggested project ID `lifecare-staging-<unique-suffix>` is a **placeholder only**. Availability is **NOT verified** — choose a real unique lowercase ID (6–30 chars) in Firebase Console only after explicit owner approval.

---

## 1. Proposed Staging Project Blueprint

| Attribute | Proposed Value (Placeholder Until Approved) | Notes |
| --- | --- | --- |
| **Display Name** | `LifeCare Staging` | Visually distinct from production `Lifecare` |
| **Project ID** | `lifecare-staging-<unique-suffix>` | Must not be `lifecare-b546d`, must not start with `demo-` |
| **Project Number** | *(assigned by GCP upon creation)* | Must differ from production `585872778176` |
| **Approved Region** | **`asia-south1` (Mumbai)** | Firestore `(default)` location is immutable once created |
| **Firestore Edition / Mode** | `STANDARD` / `FIRESTORE_NATIVE` | Matches production `(default)` |
| **Firestore Delete Protection** | `ENABLED` | Enable before shared canary testing |
| **Firestore PITR** | `DISABLED` continuously on staging (enable briefly for restore drill) | PITR has no free tier; enable permanently on **production** |
| **Cloud Functions Gen 2** | `exports.api`, `region: 'asia-south1'`, `cors: false`, `maxInstances: 10` (or `2–3` for staging cost control) | Deployed with runtime SA `lifecare-api-runtime@<STAGING_ID>.iam.gserviceaccount.com` |
| **Firebase Hosting** | Logical target `staging` (`hosting:staging`) mapped to `<STAGING_ID>` default site (or custom staging HTTPS domain) | Separate from `hosting:production` |
| **Authentication** | `Email/Password` provider **only** | Authorized Domains = staging Hosting hostname(s) only |
| **App Check** | Separate **reCAPTCHA Enterprise** website key in staging project | Restricted strictly to staging HTTPS hostname(s); zero debug tokens |
| **Cloud Storage** | **Disabled** (not provisioned) | Metadata-only MVP does not use Storage |
| **Billing Plan** | **Blaze** (required for Cloud Functions Gen 2) | Budget alerts at **50% / 90% / 100%** (+ forecasted 100%); **does not hard-cap spend** |
| **Staging Domain(s)** | `<STAGING_ID>.web.app` (initial) or owner-supplied staging custom HTTPS subdomain | Do **not** invent real custom domain names |
| **SMTP / Email** | Separate sandbox/staging transactional provider or verified staging subdomain | SPF/DKIM/DMARC required for custom sender domains |
| **Data Policy** | **Synthetic test data only** | **Zero** production patient/doctor data copied into staging |

---

## 2. Project Creation Checklist (Owner Action — Requires Explicit Approval)

- [ ] Choose unique staging project ID (`lifecare-staging-<unique-suffix>`) and confirm availability.
- [ ] Confirm Google account has MFA/2FA enabled and owns **zero** accidental links to production credentials.
- [ ] Create Firebase project `LifeCare Staging` (`<STAGING_ID>`) in Firebase Console (**disable** Google Analytics unless explicitly needed).
- [ ] Record the newly assigned `<STAGING_PROJECT_NUMBER>` (verify `!== 585872778176`).
- [ ] Register one Web App (`LifeCare Staging Web`) and copy public SDK values into untracked `frontend/.env.staging`.

## 3. Billing & Quota Setup Checklist (Requires Explicit Approval)

- [ ] Link staging project to billing account (**Blaze** plan).
- [ ] Create GCP Cloud Billing Budget scoped strictly to `<STAGING_ID>` with email alerts at **50% / 90% / 100%** (actual) and **100% forecasted**.
- [ ] Configure **Artifact Registry cleanup policy** on the Cloud Functions Gen 2 image repository (retain latest `2–3` images, delete untagged/older images).
- [ ] Confirm staging quotas: keep `maxInstances` bounded (current `10`, optionally reduce staging via future config); verify daily free-tier expectations for canary traffic.
- [ ] Keep **Cloud Armor**, **External ALB**, **API Gateway**, **Memorystore**, **continuous PITR**, and **user Cloud Storage** disabled.

## 4. API Enablement Checklist

Enable only required APIs inside `<STAGING_ID>` (never on `lifecare-b546d`):
- [ ] `firebase.googleapis.com`
- [ ] `identitytoolkit.googleapis.com`
- [ ] `firestore.googleapis.com`
- [ ] `firebasehosting.googleapis.com`
- [ ] `firebaseappcheck.googleapis.com`
- [ ] `recaptchaenterprise.googleapis.com`
- [ ] `cloudfunctions.googleapis.com`
- [ ] `run.googleapis.com`
- [ ] `cloudbuild.googleapis.com`
- [ ] `artifactregistry.googleapis.com`
- [ ] `logging.googleapis.com`
- [ ] `monitoring.googleapis.com`
- [ ] `cloudbilling.googleapis.com` / `billingbudgets.googleapis.com`
- [ ] *(Conditional if prompted by Gen 2 CLI)* `eventarc.googleapis.com`, `pubsub.googleapis.com`

## 5. IAM Setup Checklist

- [ ] Create dedicated runtime SA: `lifecare-api-runtime@<STAGING_ID>.iam.gserviceaccount.com`.
- [ ] Grant minimal roles: `roles/datastore.user`, `roles/firebaseauth.admin` (or narrower custom Auth role), `roles/firebaseappcheck.tokenVerifier`, `roles/logging.logWriter`.
- [ ] Confirm runtime SA has **zero** roles on `lifecare-b546d` and **no** `roles/owner`/`roles/editor`.
- [ ] Grant deployment operator staging-only deploy roles (`roles/firebase.developAdmin`, `roles/cloudfunctions.developer`, `roles/iam.serviceAccountUser` on the runtime SA only, `roles/cloudbuild.builds.editor`).
- [ ] Do **not** generate long-lived JSON service-account keys; use short-lived interactive ADC (`gcloud auth application-default login`) or Workload Identity Federation (for future CI deploys).

## 6. Required Environment Variables (Untracked — Zero Secrets in Git)

**`frontend/.env.staging` (build-time, public Firebase client identifiers):**
- `VITE_FIREBASE_API_KEY`
- `VITE_FIREBASE_AUTH_DOMAIN` (`<STAGING_ID>.firebaseapp.com` or opted-in custom staging Auth domain via `ALLOWED_CUSTOM_AUTH_DOMAIN`)
- `VITE_FIREBASE_PROJECT_ID` (`<STAGING_ID>`)
- `VITE_FIREBASE_STORAGE_BUCKET` (`<STAGING_ID>.firebasestorage.app` or `<STAGING_ID>.appspot.com`)
- `VITE_FIREBASE_MESSAGING_SENDER_ID` (`<STAGING_PROJECT_NUMBER>`)
- `VITE_FIREBASE_APP_ID` (`1:<STAGING_PROJECT_NUMBER>:web:<hex>`)
- `VITE_API_BASE_URL` (`https://asia-south1-<STAGING_ID>.cloudfunctions.net/api`)
- `VITE_RECAPTCHA_ENTERPRISE_SITE_KEY` (staging-only key)
- Ensure `VITE_APP_CHECK_DEBUG_TOKEN` is **unset** and `VITE_USE_FIREBASE_EMULATORS` is **unset** / `false`.

**`functions/.env.<STAGING_ID>` (runtime — NEVER unscoped `functions/.env`):**
- `ALLOWED_ORIGINS=https://<STAGING_HOSTING_HOST>`
- `REQUIRE_APP_CHECK=true`
- `REQUIRE_EMAIL_VERIFICATION=true`

## 7. Rollback & Project Cleanup Strategy

- **Hosting rollback:** Firebase Console → Hosting → Release history → **Rollback** to previous staging release (or redeploy prior Git commit to `--only hosting:staging --project <STAGING_ID>`).
- **Functions rollback:** Pin/shift Cloud Run traffic to prior healthy revision in `<STAGING_ID>` (`gcloud run services update-traffic`) or redeploy previous known-good commit to `--only functions:api --project <STAGING_ID>`.
- **Firestore rules/indexes rollback:** Redeploy previous committed `firestore.rules`; composite indexes are additive and can be removed manually if unused.
- **Full staging teardown (if abandoned):**
  1. Disable Delete Protection on staging Firestore `(default)`.
  2. Confirm **target project ID !== `lifecare-b546d`** twice.
  3. Unlink staging billing account.
  4. Schedule staging GCP project shutdown/deletion (30-day soft recovery window).

## 8. Owner Decisions Required Before P8-7

1. **Exact unique staging project ID** (`lifecare-staging-<unique-suffix>`).
2. **Monthly staging billing budget amount** and notification email(s).
3. **Staging domain choice:** default `https://<STAGING_ID>.web.app` vs. custom staging subdomain (DNS access required).
4. **Staging SMTP provider:** sandbox (e.g., Mailtrap/SMTP sink) vs. real verified staging subdomain.
5. **Unused `patientConsents (doctorUid ASC, status ASC)` index:** keep or remove before deploying staging indexes.
6. **Staging `rateLimits.expireAt` TTL:** approve enabling via `firestore:indexes` deploy on staging (deletes expired rate-limit documents permanently).
7. **Staging `maxInstances`:** keep `10` (prod parity) or lower to `2–3` for tighter staging cost protection.
8. **Toolchain readiness:** install `gcloud` CLI (or plan to use GCP Cloud Shell) and JDK `25+`.
9. **Approval to create project, enable Blaze, configure IAM/APIs/App Check, and deploy staging.**

---

## 9. Verdict

- **P8-2 Staging Provisioning Plan:** **`PASS`** *(complete blueprint; zero live actions executed)*
- **Infrastructure State:** **`BLOCKED / OWNER APPROVAL PENDING`**
