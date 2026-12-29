const REQUIRED_FIREBASE_ENV_KEYS = [
  ['apiKey', 'VITE_FIREBASE_API_KEY'],
  ['authDomain', 'VITE_FIREBASE_AUTH_DOMAIN'],
  ['projectId', 'VITE_FIREBASE_PROJECT_ID'],
  ['storageBucket', 'VITE_FIREBASE_STORAGE_BUCKET'],
  ['messagingSenderId', 'VITE_FIREBASE_MESSAGING_SENDER_ID'],
  ['appId', 'VITE_FIREBASE_APP_ID'],
];

function readTrimmed(env, key) {
  const value = env?.[key];
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * Resolve Firebase Web SDK configuration strictly from VITE_FIREBASE_* env vars.
 *
 * Development fallback defaults are NEVER embedded in this module so that
 * staging/production bundles cannot contain `lifecare-b546d` or demo API key
 * literals even as unreachable code. Callers may pass `devDefaults` strictly
 * inside an `import.meta.env.DEV` branch.
 */
export function resolveFirebaseConfig(env = {}, devDefaults = null) {
  const config = {};
  const missing = [];

  for (const [field, envKey] of REQUIRED_FIREBASE_ENV_KEYS) {
    const val = readTrimmed(env, envKey);
    if (val) {
      config[field] = val;
    } else if (devDefaults && typeof devDefaults[field] === 'string' && devDefaults[field].trim()) {
      config[field] = devDefaults[field].trim();
    } else {
      missing.push(envKey);
    }
  }

  if (missing.length > 0) {
    throw new Error(
      `Missing required Firebase configuration variable(s): ${missing.join(', ')}. ` +
        'Supply explicit VITE_FIREBASE_* values for staging and production builds.',
    );
  }

  const measurementId = readTrimmed(env, 'VITE_FIREBASE_MEASUREMENT_ID');
  if (measurementId) {
    config.measurementId = measurementId;
  }

  return config;
}

export function resolveAppCheckSiteKey(env = {}, { requireSiteKey = false } = {}) {
  const siteKey = readTrimmed(env, 'VITE_RECAPTCHA_ENTERPRISE_SITE_KEY');
  if (siteKey) {
    return siteKey;
  }
  if (requireSiteKey) {
    throw new Error(
      'Missing required App Check configuration variable: VITE_RECAPTCHA_ENTERPRISE_SITE_KEY. ' +
        'Staging and production builds must configure reCAPTCHA Enterprise App Check.',
    );
  }
  return '';
}

export { REQUIRED_FIREBASE_ENV_KEYS };
