'use strict';

const { HttpError } = require('./errors');

const LOCAL_DEV_ORIGINS = Object.freeze([
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://localhost:4173',
  'http://127.0.0.1:4173',
]);

function normalizeOrigin(rawOrigin, { requireHttps = false } = {}) {
  if (typeof rawOrigin !== 'string') {
    return null;
  }
  const trimmed = rawOrigin.trim();
  if (!trimmed || trimmed === '*' || trimmed.includes('*')) {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    const protocolAllowed = requireHttps
      ? parsed.protocol === 'https:'
      : parsed.protocol === 'http:' || parsed.protocol === 'https:';
    if (!protocolAllowed) {
      return null;
    }
    if (
      parsed.username ||
      parsed.password ||
      parsed.pathname !== '/' ||
      parsed.search ||
      parsed.hash
    ) {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

function parseAllowedOrigins(rawValue, options = {}) {
  if (typeof rawValue !== 'string' || !rawValue.trim()) {
    return [];
  }
  const origins = new Set();
  for (const part of rawValue.split(',')) {
    const normalized = normalizeOrigin(part, options);
    if (normalized) {
      origins.add(normalized);
    }
  }
  return [...origins];
}

function isLocalDevEnvironment(env = process.env) {
  return (
    env.FUNCTIONS_EMULATOR === 'true' ||
    env.NODE_ENV === 'development' ||
    env.NODE_ENV === 'test'
  );
}

function resolveAllowedOrigins(env = process.env) {
  const isLocal = isLocalDevEnvironment(env);
  const configured = parseAllowedOrigins(env.ALLOWED_ORIGINS, {
    requireHttps: !isLocal,
  });
  if (isLocal) {
    return [...new Set([...LOCAL_DEV_ORIGINS, ...configured])];
  }
  return configured;
}

function createCorsOptions(env = process.env) {
  const requireHttps = !isLocalDevEnvironment(env);
  const allowedOriginSet = new Set(resolveAllowedOrigins(env));
  return {
    origin(requestOrigin, callback) {
      // Allow requests without an Origin header (CLI, server-to-server, same-origin).
      if (!requestOrigin) {
        return callback(null, true);
      }
      const normalized = normalizeOrigin(requestOrigin, { requireHttps });
      if (normalized && allowedOriginSet.has(normalized)) {
        return callback(null, true);
      }
      return callback(
        new HttpError(
          403,
          'cors_forbidden',
          'Cross-origin request is not allowed from this origin.',
        ),
      );
    },
  };
}

module.exports = {
  LOCAL_DEV_ORIGINS,
  normalizeOrigin,
  parseAllowedOrigins,
  isLocalDevEnvironment,
  resolveAllowedOrigins,
  createCorsOptions,
};
