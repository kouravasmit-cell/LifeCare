'use strict';

const { isLocalDevEnvironment } = require('../lib/cors');
const { HttpError } = require('../lib/errors');

function isAppCheckRequired(env = process.env) {
  if (env.REQUIRE_APP_CHECK === 'true') {
    return true;
  }
  if (env.REQUIRE_APP_CHECK === 'false') {
    return false;
  }
  // Fail closed in production by default; stay non-blocking only in local
  // emulator/dev/test runs unless explicitly enabled.
  return !isLocalDevEnvironment(env);
}

function createRequireAppCheck(appCheck, env = process.env) {
  const required = isAppCheckRequired(env);

  return async function requireAppCheck(req, _res, next) {
    if (!required) {
      return next();
    }
    if (!appCheck || typeof appCheck.verifyToken !== 'function') {
      return next(
        new HttpError(
          503,
          'app_check_unavailable',
          'App verification is temporarily unavailable.',
        ),
      );
    }

    const token = req.get('x-firebase-appcheck');
    if (typeof token !== 'string' || !token.trim()) {
      return next(
        new HttpError(
          401,
          'app_check_required',
          'Application verification token is required.',
        ),
      );
    }

    try {
      await appCheck.verifyToken(token.trim());
      return next();
    } catch {
      return next(
        new HttpError(
          401,
          'app_check_invalid',
          'Application verification token is invalid or expired.',
        ),
      );
    }
  };
}

module.exports = {
  isAppCheckRequired,
  createRequireAppCheck,
};
