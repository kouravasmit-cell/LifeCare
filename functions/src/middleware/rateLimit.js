'use strict';

const { HttpError } = require('../lib/errors');

/**
 * Local/test-only in-memory rate-limit store.
 * NOT suitable as a distributed production limiter across Cloud Functions
 * instances (maxInstances > 1). In production, enforce edge rate limiting via
 * Cloud Armor / API Gateway or inject a shared store (e.g., Redis/Memorystore).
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
  now = () => Date.now(),
  keyBuilder = (req) => `${bucketName}:${req.user?.uid || req.ip || 'anon'}`,
}) {
  return async function enforceRateLimit(req, res, next) {
    if (!store || typeof store.consume !== 'function') {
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
    } catch {
      // Fail open ONLY? No — fail closed on rate-limit store outages so abuse cannot bypass limits.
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
  CONSENT_WRITE: Object.freeze({ windowMs: 60 * 1000, maxRequests: 30 }),
  RECORD_READ: Object.freeze({ windowMs: 60 * 1000, maxRequests: 60 }),
  ADMIN_ACTION: Object.freeze({ windowMs: 60 * 1000, maxRequests: 60 }),
});

module.exports = {
  DEFAULT_RATE_LIMITS,
  createInMemoryRateLimitStore,
  createRateLimiter,
};
