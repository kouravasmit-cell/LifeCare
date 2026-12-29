# LifeCare — Phase 8, P8-5: External Services Report

**Project:** LifeCare (`C:\Users\asmit\LifeCare`)
**Baseline Commit:** `54ec1c47b12ec0acaf5f45b08a4df7ce8f41d26e`
**Date:** `2026-12-29`
**Status:** **Planned / Owner approval pending** (**NO** paid services, DNS, SMTP, or edge resources provisioned)

---

## 1. SMTP & Transactional Email

- **Purpose:** Reliable delivery of Firebase Authentication **email verification** links (enforced server-side by `REQUIRE_EMAIL_VERIFICATION=true`) and **password reset** emails.
- **Provider Requirements (Staging vs. Production):**
  - **Staging:** Use a dedicated **sandbox SMTP sink** (e.g., Mailtrap / dedicated test domain) so synthetic canary tests cannot accidentally email real addresses or harm production sender reputation.
  - **Production:** Use a reputable transactional SMTP provider (e.g., Postmark, SES, Brevo, SendGrid) with TLS (`587`/`465`), bounce/complaint webhooks, and delivery SLA.
- **DNS Verification (required for custom sender domains):**
  - **SPF (`TXT`)** authorizing only the chosen SMTP provider.
  - **DKIM (`CNAME`/`TXT`)** cryptographic signing enabled (2048-bit recommended).
  - **DMARC (`TXT`)** starting at `p=none` with reporting (`rua=`), graduating to `p=quarantine` / `p=reject` once delivery is clean.
- **Templates & Action URLs:**
  - Point staging email-verification and password-reset action links **exclusively** to the staging HTTPS Hosting domain (never production).
  - Never include PHI or secrets in email subjects/bodies.
- **Delivery Monitoring:** Monitor SMTP provider bounce rate, deferrals, spam complaints, and user resend requests (app enforces 45s cooldown + rate limits).
- **Credential Handling:** **Never** commit or log SMTP API keys/passwords; configure directly inside Firebase Console Auth SMTP settings (or Secret Manager if sending custom emails later).

## 2. Authorized Domains, Custom Domains & CORS

- **Firebase Auth Authorized Domains (staging):** Allow **only** exact staging Hosting hostname(s) (`<STAGING_ID>.web.app` and/or owner-selected custom staging subdomain). Remove default `localhost` only if staging is not used with local dev servers; never add production domains.
- **Custom Domain Requirements (if chosen over `.web.app`):**
  - DNS `TXT` ownership verification + `A`/`AAAA`/`CNAME` pointing to Firebase Hosting.
  - Managed HTTPS TLS certificate provisioned & verified `ACTIVE`.
  - Confirm **all subdomains** serve HTTPS before relying on `Strict-Transport-Security: includeSubDomains`.
  - If using a custom Auth domain (`auth.<staging-domain>`), explicitly set `ALLOWED_CUSTOM_AUTH_DOMAIN` in preflight and verify Authorized Domains in Firebase Console.
- **CORS (`ALLOWED_ORIGINS`):** Untracked `functions/.env.<STAGING_ID>` containing exact comma-separated `https://` staging origin(s) only (zero wildcards, trailing slashes, paths, queries, or prod origins).

## 3. Cloud Monitoring & Alerting (Staging Plan)

No paid monitoring stack provisioned yet. Proposed alerts on staging (`<STAGING_ID>`) once P8-7 starts:

| Signal | Mechanism | Suggested Staging Alert Threshold |
| --- | --- | --- |
| **API availability** | Cloud Monitoring HTTPS Uptime Check on `GET /health` (`asia-south1`, 5-min interval) | Alert on 2 consecutive failures |
| **Cloud Functions 5xx errors** | Log-based metric / Cloud Run error-rate alert | `>= 5` errors in 5 min (or `> 5%` 5xx) |
| **Authentication / App Check failures** | Log-based metric on `401` (`app_check_*`, `unauthenticated`) | Spike `>= 20` in 5 min |
| **API latency** | Cloud Run request latency metric (p95) | `> 2000ms` sustained for 10 min |
| **Firestore errors** | Firestore `PERMISSION_DENIED` / `ABORTED` / `DEADLINE_EXCEEDED` metric | Rate-limit contention or `>= 5` `5xx`/unavailable in 5 min |
| **Budget notifications** | Cloud Billing Budget alerts (email/Pub/Sub) | **50% / 90% / 100%** actual + 100% forecasted *(alert only — no auto-cap)* |
| **Security startup warnings** | Log-based alert matching `SECURITY WARNING:` or `CONFIGURATION WARNING:` | **Immediate** alert (`>= 1` event) |

## 4. Edge Protection Evaluation (Cloud Armor vs. API Gateway vs. App-Level)

| Option | Architecture | Est. Complexity & Cost | Staging Recommendation | Production Recommendation |
| --- | --- | --- | --- | --- |
| **App-level Firestore rate limiter** *(implemented locally)* | Transactional SHA-256 buckets in `rateLimits/{hash}` inside `exports.api` (`maxInstances: 10`) | Already built; low incremental Firestore op cost | **Use on staging** | Keep as defense-in-depth layer |
| **Cloud Armor + External HTTPS Application Load Balancer** | Serverless NEG → External ALB → Cloud Armor WAF/rate-limit policy → Cloud Run (`exports.api`) | High complexity (ALB, SSL certs, NEG, IAM, ingress=`internal-and-cloud-load-balancing` lock); **significant fixed monthly base fee** (forwarding rules + policy + rules + traffic) | **Do NOT provision on staging** (avoids fixed cost) | **Evaluate before high-volume public launch** (best DDoS/WAF/edge rate-limit protection) |
| **API Gateway** | Managed OpenAPI gateway fronting Cloud Functions | Moderate complexity (OpenAPI spec, JWT/API-key mapping, extra hop); per-million-call fee | **Do NOT provision on staging** | Optional alternative; does **not** replace Cloud Armor WAF for DDoS/OWASP rules |

> **Pricing note:** Exact monthly `asia-south1` charges for External ALB + Cloud Armor depend on active forwarding rules, policies, and traffic volume — verify in the Google Cloud Pricing Calculator prior to enabling on production.

## 5. Status

- **Planned:** All SMTP, domain, monitoring, and edge-protection specs above.
- **Configured in Firebase / External Providers:** **NO (owner decisions & approval pending)**.
- **Paid Services Provisioned:** **ZERO**.
