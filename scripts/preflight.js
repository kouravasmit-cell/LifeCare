'use strict';

const fs = require('node:fs');
const path = require('node:path');

const { scanDistDirectory } = require('./bundle-scan');

const PRODUCTION_PROJECT_ID = 'lifecare-b546d';

const REQUIRED_FRONTEND_ENV = [
  'VITE_FIREBASE_API_KEY',
  'VITE_FIREBASE_AUTH_DOMAIN',
  'VITE_FIREBASE_PROJECT_ID',
  'VITE_FIREBASE_STORAGE_BUCKET',
  'VITE_FIREBASE_MESSAGING_SENDER_ID',
  'VITE_FIREBASE_APP_ID',
  'VITE_API_BASE_URL',
  'VITE_RECAPTCHA_ENTERPRISE_SITE_KEY',
];

const REQUIRED_BACKEND_ENV = ['ALLOWED_ORIGINS'];

const FORBIDDEN_HOSTNAMES = new Set([
  'localhost',
  '127.0.0.1',
  '[::1]',
  '::1',
  '0.0.0.0',
  '[::]',
  '::',
  '[::ffff:7f00:1]',
  '::ffff:7f00:1',
  '[::ffff:0:0]',
  '::ffff:0:0',
]);

function parseArgs(argv) {
  const parsed = { env: '', project: '', errors: [] };
  const seen = new Set();

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (typeof arg !== 'string') {
      parsed.errors.push('Invalid non-string CLI argument.');
      continue;
    }
    if (arg.startsWith('--') && arg.includes('=')) {
      parsed.errors.push(
        `Unsupported "--flag=value" syntax (${arg.split('=')[0]}). Use "--flag value" instead.`,
      );
      continue;
    }
    if (arg === '--env' || arg === '--project') {
      if (seen.has(arg)) {
        parsed.errors.push(`Duplicate CLI flag: ${arg}.`);
      }
      seen.add(arg);
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        parsed.errors.push(`Missing value for CLI flag: ${arg}.`);
        continue;
      }
      parsed[arg.slice(2)] = next;
      i += 1;
      continue;
    }
    parsed.errors.push(`Unknown or unsupported CLI argument: ${arg}.`);
  }

  return parsed;
}

function isPlaceholder(value) {
  return (
    /<[^>]+>/.test(value) ||
    /\bYOUR_/i.test(value) ||
    /\.invalid\b/i.test(value) ||
    /\bplaceholder\b/i.test(value) ||
    /\bexample\b/i.test(value)
  );
}

function isForbiddenHost(hostname) {
  const lower = String(hostname || '').toLowerCase();
  return (
    FORBIDDEN_HOSTNAMES.has(lower) ||
    /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(lower) ||
    /^\[?::ffff:7f[0-9a-f]{2}:[0-9a-f]{1,4}\]?$/.test(lower) ||
    /^\[?::ffff:127\.\d{1,3}\.\d{1,3}\.\d{1,3}\]?$/.test(lower)
  );
}

function validateHttpsUrl(rawUrl, label, { forbidPathQueryHash = false } = {}) {
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    return `${label} contains an invalid URL.`;
  }
  if (url.protocol !== 'https:') {
    return `${label} must use https:// only.`;
  }
  if (url.username || url.password) {
    return `${label} must not contain credentials.`;
  }
  if (isForbiddenHost(url.hostname)) {
    return `${label} must not point to a loopback or unspecified address.`;
  }
  if (rawUrl.includes('*')) {
    return `${label} must not contain wildcards (*).`;
  }
  if (forbidPathQueryHash) {
    if (rawUrl !== url.origin || url.pathname !== '/' || url.search || url.hash) {
      return `${label} entries must be exact origins (no trailing slash, path, query, or hash).`;
    }
  } else if (url.search || url.hash) {
    return `${label} must not contain query strings or fragments.`;
  }
  return null;
}

function parseEnvFileSafe(filePath) {
  const values = {};
  const errors = [];
  const raw = fs.readFileSync(filePath, 'utf8');
  const lines = raw.split(/\r?\n/);

  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIndex = trimmed.indexOf('=');
    if (eqIndex <= 0) {
      errors.push(`Malformed entry in ${path.basename(filePath)} at line ${i + 1}.`);
      continue;
    }
    const key = trimmed.slice(0, eqIndex).trim();
    if (!/^[A-Z_][A-Z0-9_]*$/.test(key)) {
      errors.push(`Invalid key name in ${path.basename(filePath)} at line ${i + 1}.`);
      continue;
    }
    let val = trimmed.slice(eqIndex + 1).trim();
    if (
      val.length >= 2 &&
      ((val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'")))
    ) {
      val = val.slice(1, -1);
    }
    if (Object.prototype.hasOwnProperty.call(values, key)) {
      errors.push(`Duplicate key ${key} in ${path.basename(filePath)}.`);
      continue;
    }
    values[key] = val;
  }

  return { values, errors };
}

function validateAllowedOriginsValue(rawValue, label = 'ALLOWED_ORIGINS') {
  const errors = [];
  const parts = rawValue.split(',');
  let count = 0;
  for (const part of parts) {
    const origin = part.trim();
    if (!origin) {
      errors.push(`${label} must not contain empty entries.`);
      continue;
    }
    count += 1;
    if (isPlaceholder(origin)) {
      errors.push(`Placeholder value detected in ${label}.`);
      continue;
    }
    const err = validateHttpsUrl(origin, label, { forbidPathQueryHash: true });
    if (err) errors.push(err);
  }
  if (count === 0) {
    errors.push(`${label} must list at least one exact HTTPS origin.`);
  }
  return errors;
}

function runPreflight({
  argv = [],
  env = process.env,
  rootDir = path.resolve(__dirname, '..'),
  _internalSkipBundleScan = false,
} = {}) {
  const args = parseArgs(argv);
  const errors = [...args.errors];
  const warnings = [];

  if (args.env !== 'staging' && args.env !== 'production') {
    errors.push('Explicit --env staging or --env production is required.');
  }
  if (!args.project || !/^[a-z][a-z0-9-]{4,29}$/.test(args.project)) {
    errors.push('Explicit valid --project <firebase-project-id> is required.');
  }
  if (args.env === 'staging' && args.project === PRODUCTION_PROJECT_ID) {
    errors.push(
      `Staging preflight REFUSED: --project cannot be the production project (${PRODUCTION_PROJECT_ID}).`,
    );
  }

  // Safely inspect functions/.env.<projectId> if present (never log values).
  let fileBackendEnv = {};
  if (args.project && /^[a-z][a-z0-9-]{4,29}$/.test(args.project)) {
    const envFilePath = path.join(rootDir, 'functions', `.env.${args.project}`);
    if (fs.existsSync(envFilePath)) {
      const parsedFile = parseEnvFileSafe(envFilePath);
      errors.push(...parsedFile.errors);
      fileBackendEnv = parsedFile.values;
      for (const key of ['ALLOWED_ORIGINS', 'REQUIRE_APP_CHECK', 'REQUIRE_EMAIL_VERIFICATION']) {
        const procVal = typeof env[key] === 'string' ? env[key].trim() : '';
        const fileVal = typeof fileBackendEnv[key] === 'string' ? fileBackendEnv[key].trim() : '';
        if (procVal && fileVal && procVal !== fileVal) {
          errors.push(
            `Conflicting configuration for ${key} between environment and functions/.env.${args.project}.`,
          );
        }
      }
    }
  }

  for (const key of REQUIRED_FRONTEND_ENV) {
    const val = typeof env[key] === 'string' ? env[key].trim() : '';
    if (!val) {
      errors.push(`Missing required frontend env var: ${key}`);
    } else if (isPlaceholder(val)) {
      errors.push(`Placeholder value detected in env var: ${key}`);
    }
  }

  for (const key of REQUIRED_BACKEND_ENV) {
    const procVal = typeof env[key] === 'string' ? env[key].trim() : '';
    const fileVal = typeof fileBackendEnv[key] === 'string' ? fileBackendEnv[key].trim() : '';
    const effective = procVal || fileVal;
    if (!effective) {
      errors.push(`Missing required backend env var: ${key}`);
    }
  }

  const viteProject = (env.VITE_FIREBASE_PROJECT_ID || '').trim();
  if (args.project && viteProject && viteProject !== args.project) {
    errors.push(
      `VITE_FIREBASE_PROJECT_ID does not match --project (${args.project}).`,
    );
  }

  const apiBaseUrl = (env.VITE_API_BASE_URL || '').trim();
  if (apiBaseUrl && !isPlaceholder(apiBaseUrl)) {
    const apiErr = validateHttpsUrl(apiBaseUrl, 'VITE_API_BASE_URL', {
      forbidPathQueryHash: false,
    });
    if (apiErr) errors.push(apiErr);
  }

  const allowedOriginsProc = typeof env.ALLOWED_ORIGINS === 'string' ? env.ALLOWED_ORIGINS.trim() : '';
  const allowedOriginsFile = typeof fileBackendEnv.ALLOWED_ORIGINS === 'string' ? fileBackendEnv.ALLOWED_ORIGINS.trim() : '';
  if (allowedOriginsProc) {
    errors.push(...validateAllowedOriginsValue(allowedOriginsProc, 'ALLOWED_ORIGINS'));
  }
  if (allowedOriginsFile) {
    errors.push(
      ...validateAllowedOriginsValue(
        allowedOriginsFile,
        `functions/.env.${args.project}:ALLOWED_ORIGINS`,
      ),
    );
  }

  for (const flagKey of ['REQUIRE_APP_CHECK', 'REQUIRE_EMAIL_VERIFICATION']) {
    if (Object.prototype.hasOwnProperty.call(env, flagKey)) {
      const procFlag = typeof env[flagKey] === 'string' ? env[flagKey].trim() : String(env[flagKey] ?? '');
      if (procFlag === 'false') {
        errors.push(`${flagKey}=false is forbidden by preflight.`);
      } else if (procFlag !== '' && procFlag !== 'true') {
        errors.push(`${flagKey} must be explicitly "true" when set (invalid boolean value).`);
      }
    }
    if (Object.prototype.hasOwnProperty.call(fileBackendEnv, flagKey)) {
      const fileFlag = String(fileBackendEnv[flagKey] ?? '').trim();
      if (fileFlag === 'false') {
        errors.push(
          `${flagKey}=false in functions/.env.${args.project} is forbidden by preflight.`,
        );
      } else if (fileFlag !== 'true') {
        errors.push(
          `${flagKey} in functions/.env.${args.project} must be explicitly "true" when set (invalid boolean value).`,
        );
      }
    }
  }

  if ((env.VITE_APP_CHECK_DEBUG_TOKEN || '').trim()) {
    errors.push(
      'VITE_APP_CHECK_DEBUG_TOKEN must not be set for staging or production builds.',
    );
  }
  if (env.VITE_USE_FIREBASE_EMULATORS === 'true') {
    warnings.push(
      'VITE_USE_FIREBASE_EMULATORS=true is ignored in non-dev builds; unset it to keep config clean.',
    );
  }

  // Validate firebase.json and firestore.indexes.json structure.
  const firebaseJsonPath = path.join(rootDir, 'firebase.json');
  const indexesJsonPath = path.join(rootDir, 'firestore.indexes.json');
  try {
    const fb = JSON.parse(fs.readFileSync(firebaseJsonPath, 'utf8'));
    if (fb?.hosting?.public !== 'frontend/dist') {
      errors.push('firebase.json hosting.public must be "frontend/dist".');
    }
    const fnEntry = Array.isArray(fb?.functions) ? fb.functions[0] : fb?.functions;
    const ignored = Array.isArray(fnEntry?.ignore) ? fnEntry.ignore : [];
    if (!ignored.includes('scripts')) {
      errors.push('firebase.json functions.ignore must exclude "scripts".');
    }
    if (!fb?.firestore?.rules || !fb?.firestore?.indexes) {
      errors.push('firebase.json must declare firestore.rules and firestore.indexes.');
    }
  } catch (err) {
    errors.push(`Unable to parse firebase.json: ${err.message}`);
  }

  try {
    const idx = JSON.parse(fs.readFileSync(indexesJsonPath, 'utf8'));
    if (!Array.isArray(idx?.indexes) || idx.indexes.length === 0) {
      errors.push('firestore.indexes.json must contain composite index definitions.');
    }
  } catch (err) {
    errors.push(`Unable to parse firestore.indexes.json: ${err.message}`);
  }

  // Validate .firebaserc alias alignment for staging.
  const rcPath = path.join(rootDir, '.firebaserc');
  if (fs.existsSync(rcPath)) {
    try {
      const rc = JSON.parse(fs.readFileSync(rcPath, 'utf8'));
      const stagingAlias = rc?.projects?.staging;
      if (stagingAlias === PRODUCTION_PROJECT_ID) {
        errors.push(
          `.firebaserc "staging" alias must NOT point to production (${PRODUCTION_PROJECT_ID}).`,
        );
      }
      if (args.env === 'staging') {
        if (!stagingAlias) {
          warnings.push(
            'No "staging" alias found in .firebaserc yet; add it once the isolated staging project is created.',
          );
        } else if (args.project && stagingAlias !== args.project) {
          errors.push(
            `.firebaserc "staging" alias (${stagingAlias}) does not match --project (${args.project}).`,
          );
        }
      }
    } catch (err) {
      errors.push(`Unable to parse .firebaserc: ${err.message}`);
    }
  }

  if (!_internalSkipBundleScan) {
    try {
      const distDir = path.join(rootDir, 'frontend', 'dist');
      const allowProdProjectId =
        args.env === 'production' && args.project === PRODUCTION_PROJECT_ID;
      const { findings } = scanDistDirectory(distDir, { allowProdProjectId });
      for (const hit of findings) {
        errors.push(`Forbidden bundle pattern in ${hit.file}: ${hit.rule}`);
      }
    } catch (err) {
      errors.push(err.message);
    }
  }

  return {
    ok: errors.length === 0,
    env: args.env,
    project: args.project,
    errors,
    warnings,
  };
}

if (require.main === module) {
  const result = runPreflight({ argv: process.argv.slice(2), env: process.env });
  for (const w of result.warnings) {
    console.warn(`PREFLIGHT WARNING: ${w}`);
  }
  if (!result.ok) {
    for (const e of result.errors) {
      console.error(`PREFLIGHT ERROR: ${e}`);
    }
    console.error(
      `Deployment preflight FAILED (${result.errors.length} error(s)). Do NOT deploy.`,
    );
    process.exit(1);
  }
  console.log(
    `Deployment preflight PASSED for env="${result.env}" project="${result.project}".`,
  );
  console.log(
    'Note: Preflight performs local checks only and never executes firebase deploy.',
  );
}

module.exports = {
  PRODUCTION_PROJECT_ID,
  REQUIRED_BACKEND_ENV,
  REQUIRED_FRONTEND_ENV,
  parseArgs,
  parseEnvFileSafe,
  validateHttpsUrl,
  validateAllowedOriginsValue,
  runPreflight,
};
