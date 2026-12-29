# LifeCare — Region, Compliance, TTL, Edge Protection, Backups & Operations

**Status:** Operational design & preparation guide. No paid services, TTL policies, backups, alerts, or region migrations have been enabled on `lifecare-b546d`.

---

## 1. Domain, Region, Scope & Compliance Preparation (`P6-4`)

### Region Alignment
- **Current Functions configuration:** [functions/index.js](../functions/index.js) pins `region: 'asia-south1'` (Mumbai), `cors: false`, `maxInstances: 10`.
- **Verified live Firestore region (`2026-12-29`):** `lifecare-b546d` `(default)` (`STANDARD`, `FIRESTORE_NATIVE`) is located in **`asia-south1` (Mumbai)**. Cloud Functions source was aligned from `us-central1` to `asia-south1` locally in Phase 7 P7-2 (no production deploy or migration occurred). Confirm legal/data-residency requirements for `asia-south1` before deploying Functions.

### Domain & HTTPS Requirements
- Exact custom HTTPS domain(s) must be chosen separately for staging and production (**not invented here**).
- Configure TLS (managed automatically by Firebase Hosting for custom domains), add exact domain(s) to Firebase Auth **Authorized Domains**, restrict reCAPTCHA Enterprise keys to those hostnames, and set exact comma-separated `https://` origins in `ALLOWED_ORIGINS` (no trailing slash, wildcard, path, query, or `http://`).

### Scope Decisions Requiring User Input
1. **File uploads (Cloud Storage):** Current MVP stores structured metadata only. Confirm whether launch requires doctor license PDFs or patient medical file uploads (if yes, `storage.rules`, private GCS bucket, malware scanning, and backend signed URLs become launch blockers).
2. **External medical council registry:** Current workflow enforces manual out-of-band admin verification (method + 5–300 char evidence ref). Confirm whether automated registry API verification is required at launch.
3. **Target jurisdiction & compliance:** Before storing real medical records (PHI), obtain qualified legal/privacy counsel review covering applicable regulations (for example, India DPDP Act 2023 / HIPAA / GDPR depending on users and residency), Google Cloud BAA / Data Processing Addendum, data-residency mandates (which may require choosing a non-US Firestore/Functions region on a new project), patient consent retention/deletion policy, and breach-notification timelines. *(This document does **not** claim legal or regulatory compliance.)*

---

## 2. Firestore TTL & Edge Rate-Limiting Strategy (`P6-7`)

### Application-Level Rate Limiting (Already Implemented)
- Transactional Firestore store (`rateLimits/{sha256(key)}`) protects all authenticated routes across `maxInstances > 1`.
- Dedicated buckets separate `CONSENT_REVOKE` (`60/min`) from `CONSENT_WRITE` (`30/min`) and `ADMIN_READ` (`60/min`) from `ADMIN_ACTION` (`60/min`).
- Writes `expireAt` (`Timestamp`) equal to `resetAtMs + 60_000` ms grace period; clamps negative counters; fails closed (`503` + `Retry-After: 1`) on `ABORTED` transaction contention and missing store in hosted cloud.

### Enabling Firestore TTL on `rateLimits.expireAt`
> **Safety Note:** TTL permanently deletes expired documents asynchronously. Declarative TTL (`fieldOverrides` with `"ttl": true, "indexes": []`) is now defined locally in `firestore.indexes.json` — it is **NOT** enabled or deployed in live `lifecare-b546d` yet. Deploying `firebase deploy --only firestore:indexes` will activate it once approved.

Run via **GCP Cloud Shell** (or local `gcloud` once installed) to verify status or activate separately:
```bash
gcloud firestore fields ttls update expireAt \
  --collection-group=rateLimits \
  --enable-ttl \
  --project=<PROJECT_ID>
```
- **TTL behavior note:** Firestore TTL deletions are asynchronous (typically within 24 hours after `expireAt`), so application code still checks `nowMs >= existingResetMs` rather than relying on TTL for window enforcement. TTL prevents unbounded storage accumulation and cost growth.
- **Billing implication:** Firestore TTL deletions count as standard document delete operations (covered under Blaze pricing; monitor via budget alerts).

### Edge Protection Options (Unauthenticated Abuse & DDoS)
Firestore transactions protect authenticated routes reliably, **but** volumetric unauthenticated floods would invoke Functions and risk cost/contention spikes. Recommended options before public Internet exposure:

| Option | Capabilities | Billing / Complexity |
| --- | --- | --- |
| **External Application Load Balancer + Cloud Armor** (Recommended for healthcare production) | Per-IP rate limiting, WAF rules, geo-restrictions, bot/DDoS mitigation before invoking Cloud Run / Functions Gen 2 | Paid monthly base + traffic/rule fees (Blaze required); moderate setup |
| **API Gateway** | Managed API keys, quotas, request routing | Paid per-million calls beyond free tier; less flexible WAF than Cloud Armor |
| **Memorystore Redis (optional add-on)** | Sub-millisecond shared rate-limit store if authenticated Firestore transaction contention appears at high scale | Paid hourly instance + Serverless VPC Connector cost; defer until measured contention warrants it |

---

## 3. Backups, PITR & Restore Testing (`P6-8`)

1. **Firestore Point-in-Time Recovery (PITR):** Enable 7-day PITR on both staging and production Firestore databases (Blaze required; protects against accidental deletions/corrupt writes).
2. **Scheduled daily exports:** Configure Cloud Scheduler / managed Firestore exports to a **dedicated, versioned, uniform-bucket-level-access GCS backup bucket** in the same region (separate from any user-upload bucket). Apply Object Versioning / retention lock aligned with legal retention rules.
   ```bash
   gcloud firestore export gs://<YOUR_LOCKED_BACKUP_BUCKET>/<YYYY-MM-DD> \
     --project=<PROJECT_ID>
   ```
3. **Restore drill (required before launch and quarterly thereafter):**
   - Restore a recent export into an isolated **non-production** recovery project (never overwrite production directly).
   - Verify document counts across `users`, `medicalRecords`, `doctors`, `doctorDirectory`, `patientConsents`, `admins`, and `auditLogs` without exposing real PHI.
   - Measure actual Recovery Time Objective (RTO) and Recovery Point Objective (RPO) against operational targets.

---

## 4. Monitoring, Alerting & Security Event Telemetry (`P6-8`)

### Uptime & Service Health
- Uptime check every 1 minute on `GET https://<API_BASE_URL>/health` (expects HTTP `200`, `{"status":"ok","service":"lifecare-api"}`).
- Alert on Cloud Functions `api` error rate (`5xx > 1%` over 5 min), p95 latency spikes, cold-start anomalies, and instance saturation approaching `maxInstances: 10`.

### High-Priority Log-Based Metrics & Alerts (Zero PHI in Alerts)
- **`AUTH_CLAIM_SYNC_FAILED`:** Immediate alert — doctor Auth claim/token revocation requires admin `"Retry Auth Sync"` on `/admin/verifications`.
- **`ADMIN_BOOTSTRAP_FAILED`, `ADMIN_REVOKE_FAILED`, `ADMIN_ROLLBACK_FAILED`:** Page security owner immediately — inspect `admins/{uid}` and follow [ADMIN_AND_VERIFICATION_RUNBOOK.md](ADMIN_AND_VERIFICATION_RUNBOOK.md).
- **HTTP `503` spikes:** `rate_limit_unavailable` (check Firestore contention/outage), `app_check_unavailable`, or `reconciliation_required`.
- **HTTP `401` spikes:** `app_check_required` / `app_check_invalid` (indicates misconfigured frontend site key, clock skew, expired key, or automated abuse).
- **HTTP `429` spikes:** `rate_limit_exceeded` (identify abusive clients or legitimate limit pressure).
- **Startup override warnings:** Alert on any occurrence of `SECURITY WARNING:` or `CONFIGURATION WARNING:` in Cloud Run / Functions logs.
- **GCP Billing Budgets:** Alerts at 50%, 90%, and 100% of monthly spend caps.

---

## 5. Incident Response & Rollback Procedures (`P6-8`)

### Severity & Containment Summary
- **Suspected unauthorized PHI access / consent bug:** Immediately consider suspending affected doctor account(s) via `/admin/verifications` (deletes `doctorDirectory/{uid}`, updates Auth claim, revokes refresh tokens) and preserve `auditLogs` / Cloud Logging evidence. Never delete audit logs.
- **Compromised administrator:** Immediately revoke out-of-band with `GCLOUD_PROJECT=<PROJECT_ID> node functions/scripts/bootstrapAdmin.js --uid <UID> --revoke --confirm-admin-bootstrap`; verify `admins/{uid}.status === "revoked"` and `activeGeneration === null`. Check Auth claims for residual TOCTOU window if lock recovery was used.
- **Bad Hosting deploy (including CSP breakage):** Use Firebase Hosting Console **Rollback** (instant revert to prior release).
- **Bad Cloud Functions deploy:** Shift traffic back to the prior healthy Cloud Run revision (`gcloud run services update-traffic <SERVICE> --to-revisions=<PREV_REV>=100 --region=<REGION> --project=<PROJECT_ID>`) via Cloud Shell or `gcloud`, or revert Git commit and redeploy `functions:api`.
- **Bad Firestore Rules deploy:** Redeploy prior verified commit's `firestore.rules` **only** if it preserves strict isolation; never weaken rules to restore availability.
- **App Check / Email Verification outage:** Never permanently set `REQUIRE_APP_CHECK=false` or `REQUIRE_EMAIL_VERIFICATION=false`. Any emergency override must be time-boxed, ticketed, approved, and monitored via startup warning alerts.

### Operational Ownership & Access Hygiene
- Maintain named **Primary & Backup Platform Owners** and **Security / Incident Responder** before launch (separate least-privilege IAM identities; MFA/2SV enforced on all Google/Firebase/GitHub/DNS accounts; periodic quarterly access review).
- No shared admin credentials; never store service account keys on developer laptops or in Git.
