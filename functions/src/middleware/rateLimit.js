'use strict';

const { createHash } = require('node:crypto');
const { isHostedCloudEnvironment } = require('../lib/env');
const { HttpError } = require('../lib/errors');

function hashRateLimitKey(key) {
  return createHash('sha256').update(String(key)).digest('hex');
}

/**
 * Firestore-backed transactional distributed rate-limit store.
 *
 * Shared and atomic across Cloud Functions instances (maxInstances > 1) using
 * Firestore transactions, with SHA-256 hashed bucket IDs (no raw UIDs/IPs as
 * document IDs) and an `expireAt` Timestamp for Firestore TTL cleanup.
 *
 * Operational note: This protects authenticated routes consistently without
 * requiring an external Redis cluster, but extreme unauthenticated DDoS traffic
 * should still be stopped at the edge (Cloud Armor / API Gateway) to avoid
 * Firestore billing/contention spikes.
 */
function createFirestoreRateLimitStore({
  db,
  FieldValue,
  Timestamp,
  collectionName = 'rateLimits',
  ttlGraceMs = 60 * 1000,
}) {
  if (!db || !FieldValue || !Timestamp) {
    throw new Error(
      'Firestore rate-limit store requires db, FieldValue, and Timestamp.',
    );
  }

  return {
    distributed: true,
    async consume({ key, windowMs, maxRequests, nowMs }) {
      const keyHash = hashRateLimitKey(key);
      const bucketRef = db.collection(collectionName).doc(keyHash);

      return db.runTransaction(async (tx) => {
        const snap = await tx.get(bucketRef);
        const existing = snap.exists ? snap.data() : null;
        const existingResetMs =
          typeof existing?.resetAtMs === 'number' &&
          Number.isFinite(existing.resetAtMs) &&
          existing.resetAtMs > 0
            ? existing.resetAtMs
            : 0;

        if (!existing || nowMs >= existingResetMs) {
          const resetAtMs = nowMs + windowMs;
          tx.set(bucketRef, {
            keyHash,
            count: 1,
            resetAtMs,
            expireAt: Timestamp.fromMillis(resetAtMs + ttlGraceMs),
            updatedAt: FieldValue.serverTimestamp(),
          });
          return {
            allowed: true,
            remaining: Math.max(0, maxRequests - 1),
            resetAtMs,
          };
        }

        const existingCount =
          typeof existing.count === 'number' && Number.isFinite(existing.count)
            ? Math.max(0, Math.floor(existing.count))
            : 0;
        if (existingCount >= maxRequests) {
          return {
            allowed: false,
            remaining: 0,
            resetAtMs: existingResetMs,
          };
        }

        const nextCount = existingCount + 1;
        tx.set(
          bucketRef,
          {
            keyHash,
            count: nextCount,
            resetAtMs: existingResetMs,
            expireAt: Timestamp.fromMillis(existingResetMs + ttlGraceMs),
            updatedAt: FieldValue.serverTimestamp(),
          },
          { merge: true },
        );
        return {
          allowed: true,
          remaining: Math.max(0, maxRequests - nextCount),
          resetAtMs: existingResetMs,
        };
      });
    },
  };
}

/**
 * Local/test-only in-memory rate-limit store.
 * NOT suitable as a distributed production limiter across Cloud Functions
 * instances (maxInstances > 1).
 */
function createInMemoryRateLimitStore() {
  const buckets = new Map();

  return {
    distributed: false,
    async consume({ key, windowMs, maxRequests, nowMs }) {
      const existing = buckets.get(key);
      if (!existing || nowMs >= existing.resetAtMs) {
        const entry = { count: 1, resetAtMs: nowMs + windowMs };
        buckets.set(key, entry);
        return {
          allowed: true,
          remaining: Math.max(0, maxRequests - 1),
          resetAtMs: entry.resetAtMs,
        };
      }

      if (existing.count >= maxRequests) {
        return {
          allowed: false,
          remaining: 0,
          resetAtMs: existing.resetAtMs,
        };
      }

      existing.count += 1;
      return {
        allowed: true,
        remaining: Math.max(0, maxRequests - existing.count),
        resetAtMs: existing.resetAtMs,
      };
    },
    reset() {
      buckets.clear();
    },
  };
}

function createRateLimiter({
  store,
  bucketName,
  windowMs,
  maxRequests,
  env = process.env,
  now = () => Date.now(),
  keyBuilder = (req) => `${bucketName}:${req.user?.uid || req.ip || 'anon'}`,
}) {
  if (!Number.isFinite(windowMs) || windowMs < 1) {
    throw new Error(`Invalid rate-limit windowMs for ${bucketName}.`);
  }
  if (!Number.isInteger(maxRequests) || maxRequests < 1) {
    throw new Error(`Invalid rate-limit maxRequests for ${bucketName}.`);
  }
  return async function enforceRateLimit(req, res, next) {
    if (!store || typeof store.consume !== 'function') {
      if (isHostedCloudEnvironment(env)) {
        return next(
          new HttpError(
            503,
            'rate_limit_unavailable',
            'Service is temporarily unavailable. Please try again shortly.',
          ),
        );
      }
      return next();
    }
    try {
      const nowMs = now();
      const key = keyBuilder(req);
      const result = await store.consume({ key, windowMs, maxRequests, nowMs });
      const retryAfterSec = Math.max(
        1,
        Math.ceil((result.resetAtMs - nowMs) / 1000),
      );
      res.set('X-RateLimit-Limit', String(maxRequests));
      res.set('X-RateLimit-Remaining', String(result.remaining));
      if (!result.allowed) {
        res.set('Retry-After', String(retryAfterSec));
        return next(
          new HttpError(
            429,
            'rate_limit_exceeded',
            'Too many requests. Please wait a moment and try again.',
          ),
        );
      }
      return next();
    } catch (error) {
      const isContention =
        error?.code === 10 ||
        error?.code === 'aborted' ||
        error?.code === 'ABORTED';
      if (isContention) {
        res.set('Retry-After', '1');
        console.warn('Rate-limit transaction contention', { bucketName });
      }
      // Fail closed on rate-limit store outages or exhausted contention retries
      // so abuse cannot bypass limits.
      return next(
        new HttpError(
          503,
          'rate_limit_unavailable',
          'Service is temporarily unavailable. Please try again shortly.',
        ),
      );
    }
  };
}

const DEFAULT_RATE_LIMITS = Object.freeze({
  DOCTOR_REGISTER: Object.freeze({ windowMs: 60 * 60 * 1000, maxRequests: 10 }),
  DOCTOR_SELF_READ: Object.freeze({ windowMs: 60 * 1000, maxRequests: 60 }),
  DOCTOR_PROFILE_WRITE: Object.freeze({ windowMs: 60 * 1000, maxRequests: 20 }),
  DIRECTORY_READ: Object.freeze({ windowMs: 60 * 1000, maxRequests: 60 }),
  CONSENT_WRITE: Object.freeze({ windowMs: 60 * 1000, maxRequests: 30 }),
  CONSENT_REVOKE: Object.freeze({ windowMs: 60 * 1000, maxRequests: 60 }),
  CONSENT_READ: Object.freeze({ windowMs: 60 * 1000, maxRequests: 60 }),
  RECORD_READ: Object.freeze({ windowMs: 60 * 1000, maxRequests: 60 }),
  AUDIT_READ: Object.freeze({ windowMs: 60 * 1000, maxRequests: 60 }),
  ADMIN_READ: Object.freeze({ windowMs: 60 * 1000, maxRequests: 60 }),
  ADMIN_ACTION: Object.freeze({ windowMs: 60 * 1000, maxRequests: 60 }),
});

module.exports = {
  DEFAULT_RATE_LIMITS,
  hashRateLimitKey,
  createFirestoreRateLimitStore,
  createInMemoryRateLimitStore,
  createRateLimiter,
};
