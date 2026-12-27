'use strict';

function isHostedCloudEnvironment(env = process.env) {
  // Real Cloud Run / Cloud Functions Gen 2 always injects K_CONFIGURATION (and
  // App Engine injects GAE_ENV). The local Firebase Functions emulator sets
  // FUNCTIONS_EMULATOR="true" alongside K_SERVICE, FUNCTION_TARGET, and literal
  // K_REVISION="1" — never K_CONFIGURATION or GAE_ENV.
  if (env.K_CONFIGURATION || env.GAE_ENV) {
    return true;
  }
  if (env.FUNCTIONS_EMULATOR === 'true') {
    return false;
  }
  return Boolean(env.K_SERVICE || env.K_REVISION || env.FUNCTION_TARGET);
}

/**
 * Local/emulator/test mode is strictly forbidden whenever hosted Cloud Run /
 * Cloud Functions runtime markers are present, so a leaked NODE_ENV value
 * cannot silently downgrade CORS, App Check, or email verification.
 */
function isLocalDevEnvironment(env = process.env) {
  if (isHostedCloudEnvironment(env)) {
    return false;
  }
  return (
    env.FUNCTIONS_EMULATOR === 'true' ||
    env.NODE_ENV === 'development' ||
    env.NODE_ENV === 'test'
  );
}

function isLocalCorsAllowed(env = process.env) {
  return isLocalDevEnvironment(env);
}

function isEmailVerificationRequired(env = process.env) {
  if (env.REQUIRE_EMAIL_VERIFICATION === 'true') {
    return true;
  }
  if (env.REQUIRE_EMAIL_VERIFICATION === 'false') {
    return false;
  }
  return !isLocalDevEnvironment(env);
}

function isAppCheckRequired(env = process.env) {
  if (env.REQUIRE_APP_CHECK === 'true') {
    return true;
  }
  if (env.REQUIRE_APP_CHECK === 'false') {
    return false;
  }
  return !isLocalDevEnvironment(env);
}

function logCloudSecurityOverrideWarnings(env = process.env, logger = console) {
  if (!isHostedCloudEnvironment(env) || !logger || typeof logger.warn !== 'function') {
    return;
  }
  if (env.REQUIRE_APP_CHECK === 'false') {
    logger.warn(
      'SECURITY WARNING: REQUIRE_APP_CHECK=false is set in a hosted cloud environment. Remove before production launch.',
    );
  }
  if (env.REQUIRE_EMAIL_VERIFICATION === 'false') {
    logger.warn(
      'SECURITY WARNING: REQUIRE_EMAIL_VERIFICATION=false is set in a hosted cloud environment. Remove after migration.',
    );
  }
  if (typeof env.ALLOWED_ORIGINS !== 'string' || !env.ALLOWED_ORIGINS.trim()) {
    logger.warn(
      'CONFIGURATION WARNING: ALLOWED_ORIGINS is unset in a hosted cloud environment. All cross-origin browser requests will be rejected.',
    );
  }
}

module.exports = {
  isHostedCloudEnvironment,
  isLocalDevEnvironment,
  isLocalCorsAllowed,
  isEmailVerificationRequired,
  isAppCheckRequired,
  logCloudSecurityOverrideWarnings,
};
