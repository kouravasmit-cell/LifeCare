# LifeCare — Administrator Bootstrap, Lock Recovery & Verification Runbook

This runbook documents the out-of-band procedures required for Phase 4 operations.
Do not execute production bootstrap, revoke, or lock-recovery commands, or use real credentials, without explicit authorization.

---

## 1. Fail-Closed Administrator Authorization Gate & Fencing Token

Every `/admin/*` backend endpoint enforces **all three**:
1. A valid, non-revoked Firebase ID token carrying `role === "admin"` (`verifyIdToken(token, true)`).
2. A fresh Firestore read confirming `admins/{uid}.status === "active"`.
3. A matching **fencing-token generation**: `decoded.adminGen === admins/{uid}.activeGeneration` (positive integer).

`admins/{uid}` is server-only (`allow read, write: if false;` in `firestore.rules`).
If `admins/{uid}` is missing, `pending_activation`, `pending_revocation`, `revoked`, `failed`, or any unrecognized value — or if `activeGeneration` is missing/mismatched against the token's `adminGen` — or if the Firestore read fails — the backend **immediately denies access with HTTP `403` (`admin_inactive`)** even when an old ID token still carries `role: "admin"`.

> **Fencing migration note:** Any administrator account bootstrapped before Phase 5H lacks `adminGen` / `activeGeneration` and will be denied fail-closed until re-run through `bootstrapAdmin.js --uid <AUTH_UID> --confirm-admin-bootstrap` (grant is idempotent only when `adminGen === activeGeneration`).

---

## 2. Distributed Per-UID Operation Lock & Ownership Serialization

Grant and revoke operations are serialized per UID via a **Firestore transaction** on `admins/{uid}` (never an in-memory mutex):

- `lock`: `{ operationId, operation: "ADMIN_BOOTSTRAP" | "ADMIN_REVOKE", acquiredAt }` while active, or `null` when cleanly released.
- `generation`: monotonically increasing integer incremented on each lock acquisition.
- **No automatic lock takeover / TTL expiry:** If a process crashes or fails mid-operation, the lock stays held (fail-closed). Concurrent grant or revoke attempts fail immediately with `LOCK_CONFLICT` without touching Firebase Auth claims or emitting duplicate audit events.
- **Transactional ownership checks:** Before **every** Auth mutation (`setCustomUserClaims`, `revokeRefreshTokens`) and **every** status transition (`ACTIVE`, `REVOKED`, `FAILED`), the script verifies inside a Firestore transaction that `operationId`, `generation`, `lock.operationId`, and `status` still match the expected values. Any mismatch aborts with `STALE_OPERATION`.

### Residual Auth / Firestore Consistency Limitation (TOCTOU)
Firebase Auth and Cloud Firestore do **not** share a transaction:
- If an operator manually clears a lock and launches a newer revoke during the narrow millisecond window *after* a paused grant's ownership check finishes and *before* its Auth RPC lands, the stale Auth claim write (`{ role: "admin", adminGen: <oldGen> }`) could still reach Firebase Auth.
- Even in that window, the stale grant's post-RPC ownership check and final Firestore `ACTIVE` transition check ownership, `generation`, and `status === "pending_activation"` and **fail with `STALE_OPERATION`**, so `admins/{uid}` remains non-active (`activeGeneration: null`).
- Because of the **`adminGen` / `activeGeneration` fencing token**, even if the administrator is later re-granted at a newer generation (`gen + 2`), tokens minted from the stale Auth claim carry the old `adminGen` and remain permanently denied at `/admin/*`.
- After any forced lock recovery, always inspect Auth custom claims and `tokensValidAfterTime` to confirm no stale `role: "admin"` / `adminGen` claim landed (which could still affect the frontend UI routing hint on fresh sign-in).

---

## 3. Grant Administrator Sequence

```powershell
cd C:\Users\asmit\LifeCare\functions
node scripts/bootstrapAdmin.js --uid <AUTH_UID> --confirm-admin-bootstrap
```

Exact transitions:
1. Check Auth user & reject `ROLE_CONFLICT` if the account already has `role: "doctor"` or a `doctors/{uid}` profile; acquire transactional lock (`status = "pending_activation"`, `generation += 1`, `lock` set). Skips idempotently only when `customClaims.role === "admin"` **and** `admins/{uid}.status === "active"` **and** `Number.isInteger(admins/{uid}.activeGeneration)` **and** `customClaims.adminGen === admins/{uid}.activeGeneration` **and** `lock === null`.
2. Write `ADMIN_BOOTSTRAP_INITIATED`. On failure: move to `status = "failed"` (lock held, `reconciliationRequired = true`), attempt `ADMIN_BOOTSTRAP_FAILED` (`initiated_audit`), abort without modifying claims.
3. Verify lock ownership, **re-read live Auth claims** (preventing stale pre-lock snapshots from overwriting newer unrelated claims or bypassing doctor role conflict), then set `role: "admin"` and `adminGen: generation` preserving unrelated claims. On failure (`ownership_stale_pre_claim`, `pre_claim_check`, or `set_custom_claims`): move to `status = "failed"` for non-stale errors (lock held), attempt `ADMIN_BOOTSTRAP_FAILED`.
4. Verify lock ownership (emitting `ADMIN_BOOTSTRAP_FAILED` on `ownership_stale_post_claim` / `ownership_stale_pre_revoke`), then call `auth.revokeRefreshTokens(uid)`. On failure: run rollback (Section 6) and write `ADMIN_BOOTSTRAP_FAILED` (`revoke_refresh_tokens`).
5. Write `ADMIN_BOOTSTRAP_COMPLETED`. On failure: run rollback (Section 6) and write `ADMIN_BOOTSTRAP_FAILED` (`completion_audit`).
6. Verify lock ownership, set `status = "active"`, and release `lock = null` atomically. On `STALE_OPERATION`: abort without touching Auth or overwriting the newer operation. On Firestore error: run rollback (Section 6) and write `ADMIN_BOOTSTRAP_FAILED` (`activate_admin_status`).

---

## 4. Revoke Administrator Sequence

```powershell
cd C:\Users\asmit\LifeCare\functions
node scripts/bootstrapAdmin.js --uid <AUTH_UID> --revoke --confirm-admin-bootstrap
```

Exact transitions:
1. Acquire transactional lock and set `status = "pending_revocation"` and `activeGeneration = null` **first** (immediately blocking old admin ID tokens at `/admin/*` even if `revokeRefreshTokens` later fails). Skips idempotently only when `customClaims.role !== "admin"` **and** `customClaims.adminGen === undefined` **and** (`admins/{uid}` absent or `status === "revoked"`) **and** `lock === null`.
   - If another operation holds the lock (`LOCK_CONFLICT`), exits immediately **without touching Auth**.
   - If the initial Firestore `pending_revocation` write fails due to a Firestore outage, follows Section 5.
2. Write `ADMIN_REVOKE_INITIATED`. On failure: keep `status = "pending_revocation"` + lock held, attempt `ADMIN_REVOKE_FAILED` (`initiated_audit`).
3. Verify ownership, **re-read live Auth claims** (preventing a stale pre-lock snapshot from skipping `role: "admin"` or `adminGen` removal), and delete `role` and `adminGen` (preserving unrelated claims). On failure: keep `pending_revocation` + lock held, attempt `ADMIN_REVOKE_FAILED` (`ownership_stale_pre_claim`, `pre_claim_check`, or `remove_custom_claims`).
4. Verify ownership and call `auth.revokeRefreshTokens(uid)`. On failure: keep `pending_revocation` + lock held (old tokens stay blocked at `/admin/*`), attempt `ADMIN_REVOKE_FAILED` (`revoke_refresh_tokens`).
5. Write `ADMIN_REVOKED`. On failure: keep `pending_revocation` + lock held, attempt `ADMIN_REVOKE_FAILED` (`completion_audit`).
6. Verify ownership, set `status = "revoked"`, and release `lock = null` atomically. On failure: keep `pending_revocation` + lock held, attempt `ADMIN_REVOKE_FAILED` (`finalize_admin_status`).

---

## 5. Initial Revoke Status-Write Failure

If acquiring the lock / writing `pending_revocation` fails due to a Firestore error (not `LOCK_CONFLICT`), the script **does not silently exit**. It independently attempts:
1. Removing `role` and `adminGen` claims (preserving unrelated claims).
2. Calling `auth.revokeRefreshTokens(uid)`.
3. If either Auth safeguard fails, disabling the Firebase account with `auth.updateUser(uid, { disabled: true })` as an emergency session gate.
4. Writing `ADMIN_REVOKE_FAILED` (`failureStage` lists all failed stages, plus boolean `safeguards: { statusWritten, claimRemoved, tokensRevoked, accountDisabled, auditWritten }`).

**Guaranteed behavior:**
- The script **never reports successful revocation** when the initial Firestore write failed; it always throws `INITIAL_STATUS_WRITE_FAILED` with `reconciliationRequired = true`.
- If Firestore and an Auth safeguard fail but account disabling succeeds (or the account was already disabled), the backend's revocation-checking authentication middleware rejects that account's requests. Re-enable the account only after investigating and reconciling the administrator lifecycle state.
- If the Firestore write, an Auth safeguard, and account disabling all fail, immediate denial cannot be guaranteed: `admins/{uid}` may remain `"active"` and existing administrator ID tokens may continue authorizing `/admin/*` until token expiry or until a safeguard succeeds. The script reports this residual window as a critical error; treat it as an incident and restore Firestore or Auth availability immediately.

---

## 6. Rollback & Audit Consistency Rules

When grant steps 4, 5, or 6 fail (for non-stale errors):
1. Transactionally verify ownership and transition `status = "failed"` (keeping `lock` held, `reconciliationRequired = true`). If ownership was lost (`STALE_OPERATION`), abort immediately **without touching Auth**.
2. Write `ADMIN_ROLLBACK_INITIATED`. **If this audit write fails, rollback CANNOT be confirmed as successful** even if Auth claim restoration and token revocation both succeed.
3. Verify ownership and attempt to restore `previousClaims` (preserving unrelated claims and **stripping both `role: "admin"` and `adminGen`** if present so a rolled-back `"revoked"` account never retains an admin claim or fencing token).
4. Verify ownership and attempt `auth.revokeRefreshTokens(uid)`.
5. Confirm rollback **only if** `ADMIN_ROLLBACK_INITIATED`, claim restoration, token revocation, `ADMIN_ROLLBACK_COMPLETED`, **and** final `status = "revoked"` / lock release **all** succeed.
6. Otherwise keep `status = "failed"`, `reconciliationRequired = true`, `lock` held, attempt `ADMIN_ROLLBACK_FAILED` with exact `failureStage`, and return `confirmed: false` with a `CRITICAL` reconciliation error.

---

## 7. Lock Recovery & Emergency Manual Reconciliation

Only run after inspecting the UID's live Firebase Auth claims (`auth.getUser(uid)`), `tokensValidAfterTime`, Firestore `admins/{uid}` (`status`, `lock.operationId`, `generation`, `activeGeneration`, `failureStage`), and `auditLogs` (`targetUid`, `correlationId`):

```powershell
cd C:\Users\asmit\LifeCare\functions
node scripts/bootstrapAdmin.js --uid <AUTH_UID> --release-lock --expected-operation-id <OP_ID> --confirm-admin-bootstrap
```

- Runs inside a Firestore transaction verifying `lock.operationId === <OP_ID>`. If missing or mismatched, throws `LOCK_RECOVERY_FAILED` without modifying the lock.
- Writes an `ADMIN_ACTION` (`operation: "ADMIN_LOCK_RECOVERY"`, `reasonCode: "ADMIN_LOCK_RELEASED"`) audit log **in the same transaction**; if the audit write fails, the lock stays held.
- **Never sets `status = "active"`.** If `status` was `"active"` or `"pending_activation"`, recovery forces `status = "failed"` and `reconciliationRequired = true`.
- **Emergency recovery when both Firestore and Auth experienced an outage:**
  1. Restore connectivity to Firebase Auth and Firestore.
  2. Manually remove `role: "admin"` via Firebase Auth Admin SDK (preserving unrelated claims) and call `revokeRefreshTokens(uid)`.
  3. Confirm `admins/{uid}.status` is not `"active"`; release any abandoned lock with `--release-lock --expected-operation-id <OP_ID>`.
  4. Re-run `--revoke --confirm-admin-bootstrap` until Auth claims lack `role: "admin"`, refresh tokens are revoked, `ADMIN_REVOKED` is logged, and `admins/{uid}` shows `status: "revoked"`, `lock: null`.
  5. Never manually set `admins/{uid}.status = "active"` without completing the full grant sequence and confirming `ADMIN_BOOTSTRAP_COMPLETED`.

### Standard Audit Event Names
- `ADMIN_BOOTSTRAP_INITIATED`, `ADMIN_BOOTSTRAP_COMPLETED`, `ADMIN_BOOTSTRAP_FAILED`
- `ADMIN_REVOKE_INITIATED`, `ADMIN_REVOKED`, `ADMIN_REVOKE_FAILED`
- `ADMIN_ROLLBACK_INITIATED`, `ADMIN_ROLLBACK_COMPLETED`, `ADMIN_ROLLBACK_FAILED`
- `ADMIN_ACTION` (used with `operation: "ADMIN_LOCK_RECOVERY"` for manual lock recovery)
- `AUTH_CLAIM_SYNC_FAILED` (non-PHI reconciliation event when post-commit doctor claim sync or refresh-token revocation fails; paired with `claimSyncPending` / `tokenRevokePending` / `reconciliationRequired: true` and monotonic `authSyncVersion` on `doctors/{uid}`)
- `AUTH_CLAIM_SYNC_RECOVERED` (non-PHI event logged when pending doctor Auth flags are cleared via `POST /admin/doctors/:doctorUid/sync-auth`, `registerDoctor` pending retry, or `decideDoctorVerification` — never emitted when a stale `authSyncVersion` check skips reconciliation)

### Recovering Pending Doctor Auth Synchronization
If `/admin/verifications` displays **Auth sync reconciliation required** (`claimSyncPending` or `tokenRevokePending`), click **Retry Auth Sync** (calls `POST /admin/doctors/:doctorUid/sync-auth`). The endpoint is admin-only, idempotent (returns `alreadySynced: true` with no extra `revokeRefreshTokens` or audit log when already synchronized), preserves unrelated custom claims, uses monotonic `authSyncVersion` checks so concurrent transitions never overwrite newer claims/flags, never alters the doctor's Firestore verification status, clears pending flags **only** after claim sync and required token revocation succeed, and logs `AUTH_CLAIM_SYNC_RECOVERED` (or `AUTH_CLAIM_SYNC_FAILED` + `503` on continued failure).

Every event stores `eventId`, `eventType`, `actorUid`, `actorRole`, `targetUid`, `operation`, `failureStage`, `reconciliationRequired`, optional boolean `safeguards`, `result`, `reasonCode`, `correlationId`, and server `timestamp`. Tokens, secrets, and credentials are never logged.

### Audit Query Indexes, Pagination & Deployment Hygiene
- `firestore.indexes.json` defines composite indexes on `auditLogs` (`eventType ASC, timestamp DESC`, `doctorUid ASC, timestamp DESC`, `patientUid ASC, timestamp DESC`), `doctors` (`status ASC, createdAt DESC`), `patientConsents` (`patientUid ASC, createdAt DESC`, `doctorUid ASC, status ASC, createdAt DESC`), and `medicalRecords` (`patientUid ASC, createdAt DESC`, `patientUid ASC, category ASC, createdAt DESC`) so cursor-paginated queries (`limit` 1..100, `startAfter(cursorSnap)`) execute stably without scanning unauthorized docs.
- `/admin/audit-logs` exposes `targetUid`, `operation`, `failureStage`, `reconciliationRequired`, and `safeguards` for lifecycle incident triage.
- `firebase.json` excludes `scripts/` from the Cloud Functions deploy bundle so `bootstrapAdmin.js` and `seedEmulator.js` remain strictly out-of-band CLI tools.
- `bootstrapAdmin.js` rejects flag-like CLI values (`--uid --revoke`) and conflicting `--revoke --release-lock` flags, refuses granting admin to doctor accounts (`ROLE_CONFLICT`), and logs a warning if the target UID lacks a verified email.

---

## 8. Production Security Configuration (`ALLOWED_ORIGINS`, Email Verification, App Check & Rate Limiting)

Backend CORS is enforced in Express via [cors.js](../functions/src/lib/cors.js); outer Cloud Functions v2 `cors` is explicitly set to `false` in [index.js](../functions/index.js).

- **Local / Emulator mode** (`FUNCTIONS_EMULATOR === "true"`, `NODE_ENV === "development"`, or `NODE_ENV === "test"`): permits `http://localhost:5173`, `http://127.0.0.1:5173`, `http://localhost:4173`, and `http://127.0.0.1:4173`, plus any valid origins in `ALLOWED_ORIGINS`.
- **Production mode:** permits **only** exact **`https://`** origins explicitly listed in the comma-separated environment variable `ALLOWED_ORIGINS` (e.g., `ALLOWED_ORIGINS=https://your-production-domain.example`). **`http://` origins, wildcards (`*`), paths, query strings, hashes, credentials, and malformed URLs are rejected.**
- If `ALLOWED_ORIGINS` is unset in production, **all cross-origin browser requests are rejected** with HTTP `403` (`cors_forbidden`) and no `Access-Control-Allow-Origin` header.
- Requests without an `Origin` header (server-to-server, CLI, same-origin) remain allowed.

### Email Verification (`REQUIRE_EMAIL_VERIFICATION`)
- Defaults to **`true`** (fail-closed) outside local emulator/dev/test mode. Hosted Cloud Run / Cloud Functions Gen 2 markers (`K_CONFIGURATION`, `GAE_ENV`, or `K_SERVICE`/`K_REVISION`/`FUNCTION_TARGET` without `FUNCTIONS_EMULATOR="true"`) override leaked `NODE_ENV=development` values so all three gates stay fail-closed in cloud deployments.
- Enforced server-side (`403 email_not_verified`) on `POST /doctors/register`, `POST /doctors/me/resubmit`, `PATCH /doctors/me`, `POST /consents`, `GET /doctor/patients`, `GET /doctor/patients/:patientUid/records`, and all `/admin/*` endpoints. `POST /consents/:consentId/revoke` remains allowed for unverified accounts so patients can always revoke access. `rejected` and `suspended` doctors are also denied `PATCH /doctors/me` (`403 profile_update_forbidden`).
- The frontend displays `<EmailVerificationBanner />` inside Patient, Doctor, and Admin portals when `emailVerified === false`, providing resend (`sendEmailVerification`) and session refresh (`reload()` + `getIdTokenResult(true)`) controls.
- Temporary legacy migration override: set `REQUIRE_EMAIL_VERIFICATION=false` only during a documented transition window, never permanently.

### Firebase App Check (`REQUIRE_APP_CHECK`)
- Defaults to **`true`** (fail-closed) outside local emulator/dev/test mode (`/health` remains exempt).
- Requires the `X-Firebase-AppCheck` header verified via `firebase-admin/app-check` `getAppCheck().verifyToken(...)`. Returns `401` if missing/invalid, or `503` if verifier is unavailable.
- The React frontend initializes `ReCaptchaEnterpriseProvider` in `frontend/src/firebase/firebase.js` whenever `VITE_RECAPTCHA_ENTERPRISE_SITE_KEY` is configured (debug tokens strictly stripped outside `import.meta.env.DEV`), attaches `X-Firebase-AppCheck` in `apiClient.js`, retries once with `forceRefresh: true` on `app_check_invalid`, and never signs out valid Auth sessions on App Check errors.
- **Launch prerequisite:** Register the web app in Firebase App Check (reCAPTCHA Enterprise) and supply `VITE_RECAPTCHA_ENTERPRISE_SITE_KEY` before deploying; otherwise production rejects non-`/health` traffic fail-closed with `401 app_check_required`.

### Distributed Rate Limiting
- [functions/index.js](../functions/index.js) wires `createFirestoreRateLimitStore` ([rateLimit.js](../functions/src/middleware/rateLimit.js)) across **all** authenticated routes (including `GET /doctors/verified`, `GET /doctors/me`, `PATCH /doctors/me`, `GET /consents/patient`, and `GET /audit/me`), with dedicated buckets separating `consent_revoke` from `consent_write` and `admin_read` from `admin_action`, using Firestore transactions, SHA-256 hashed bucket IDs under server-only `rateLimits/{bucketId}`, `expireAt` Timestamps, `HTTP 429` + `Retry-After`, and fail-closed `503` on store outage (including when no store is configured in hosted cloud environments).
- **Startup override warnings:** `logCloudSecurityOverrideWarnings` logs explicit warnings at startup if `isHostedCloudEnvironment` is `true` and `REQUIRE_APP_CHECK=false`, `REQUIRE_EMAIL_VERIFICATION=false`, or `ALLOWED_ORIGINS` is unset. Never leave these overrides enabled in production.
- **Launch prerequisite:** Enable a **Firestore TTL policy** on `rateLimits.expireAt` in GCP Console, and configure **Cloud Armor / API Gateway** (or Memorystore Redis) at the edge for high-volume unauthenticated DDoS protection. Contended transactions (`ABORTED`) fail closed with `503` and `Retry-After: 1`.
- See [PRODUCTION_READINESS_CHECKLIST.md](PRODUCTION_READINESS_CHECKLIST.md) and [DEPLOYMENT_RUNBOOK.md](DEPLOYMENT_RUNBOOK.md) for the complete pre-launch checklist and future deployment commands.

---

## 9. Manual External Doctor Verification Procedure

All registration metadata submitted on `/doctor/register` is **self-reported and unverified**. Before approving in `/admin/verifications`, the administrator must:
1. Verify identity outside LifeCare (government ID or institutional check).
2. Verify registration number and active status via the issuing medical council's registry or official callback.
3. Confirm clinic affiliation and specialization match the registry record.
4. Confirm the account is not the administrator's own account (also enforced server-side).
5. Select **Verification Method** (`manual_registry_lookup`, `official_council_portal`, `institutional_confirmation`, or `phone_callback`).
6. Enter a non-PHI **Evidence Reference** (5–300 characters).
7. Click **Approve** to record `credentialVerificationState: "independently_verified"`, `verifiedByUid`, `verifiedAt`, `verificationMethod`, `evidenceReference`, and `verificationOutcome: "verified"`.

### Tooling Note (Java Runtime)
- Installed `firebase-tools` logs a warning that support for Java `< 25` will be dropped in `firebase-tools@16`. Local Firestore emulator tests continue running with the current JDK, and neither system Java nor `firebase-tools` was upgraded automatically.
- **Production prerequisites (deferred):** Firebase Blaze plan (with budget alerts) for Cloud Functions Gen 2 deployment, private Cloud Storage for encrypted license documents, external regulatory registry integration, and API rate limiting.
