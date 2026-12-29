'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const { scanDistDirectory } = require('./bundle-scan');

const PRODUCTION_PROJECT_ID = 'lifecare-b546d';
const PRODUCTION_PROJECT_NUMBER = '585872778176';
const EXPECTED_FUNCTIONS_REGION = 'asia-south1';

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

const ALL_FRONTEND_ENV_KEYS = [
  ...REQUIRED_FRONTEND_ENV,
  'VITE_FIREBASE_MEASUREMENT_ID',
];

const REQUIRED_BACKEND_ENV = ['ALLOWED_ORIGINS'];
const REQUIRED_SECURITY_FLAGS = [
  'REQUIRE_APP_CHECK',
  'REQUIRE_EMAIL_VERIFICATION',
];

const RESERVED_ENV_SUFFIXES = new Set([
  'local',
  'default',
  'staging',
  'stage',
  'prod',
  'production',
  'dev',
  'development',
  'test',
  'testing',
  'ci',
  'emulator',
  'emulators',
]);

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

const FORBIDDEN_SECRET_VALUE_PATTERNS = [
  { name: 'PRIVATE_KEY_HEADER', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { name: 'SERVICE_ACCOUNT_REF', re: /serviceAccountKey/i },
  { name: 'APPCHECK_DEBUG_TOKEN_REF', re: /FIREBASE_APPCHECK_DEBUG_TOKEN/i },
  { name: 'GITHUB_PAT', re: /ghp_[0-9A-Za-z]{36}/ },
  { name: 'AWS_KEY', re: /AKIA[0-9A-Z]{16}/ },
  { name: 'BEARER_JWT', re: /eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\./ },
];

const GOOGLE_API_KEY_PATTERN = {
  name: 'GOOGLE_API_KEY',
  re: /AIza[0-9A-Za-z_-]{35}/,
};

const SA_USER_MANAGED_EMAIL_RE =
  /^[a-z][a-z0-9-]{4,28}[a-z0-9]@([a-z][a-z0-9-]{4,29})\.iam\.gserviceaccount\.com$/;
const SA_APPSPOT_EMAIL_RE =
  /^([a-z][a-z0-9-]{4,29})@appspot\.gserviceaccount\.com$/;
const SA_COMPUTE_EMAIL_RE =
  /^(\d{6,15})-compute@developer\.gserviceaccount\.com$/;
const STRICT_DNS_HOSTNAME_RE =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;

function containsProdProjectId(value) {
  return String(value || '').toLowerCase().includes(PRODUCTION_PROJECT_ID);
}

function containsProdProjectNumber(value) {
  return String(value || '').includes(PRODUCTION_PROJECT_NUMBER);
}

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
  const stripped = lower.endsWith('.') ? lower.slice(0, -1) : lower;
  return (
    FORBIDDEN_HOSTNAMES.has(lower) ||
    FORBIDDEN_HOSTNAMES.has(stripped) ||
    /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(stripped) ||
    /^\[?::ffff:7f[0-9a-f]{2}:[0-9a-f]{1,4}\]?$/.test(stripped) ||
    /^\[?::ffff:127\.\d{1,3}\.\d{1,3}\.\d{1,3}\]?$/.test(stripped)
  );
}

function validateStrictHostname(rawHostname, label) {
  const hostname = String(rawHostname || '');
  if (!hostname) {
    return `${label} must contain a valid hostname.`;
  }
  if (/\s|\/|:|\?|\#|\*/.test(hostname)) {
    return `${label} must be a bare hostname with no scheme, port, path, query, whitespace, or wildcard.`;
  }
  if (hostname.startsWith('.') || hostname.endsWith('.') || hostname.includes('..')) {
    return `${label} must not contain leading, trailing, or consecutive dots.`;
  }
  if (isForbiddenHost(hostname)) {
    return `${label} must not point to a loopback or unspecified address.`;
  }
  if (!STRICT_DNS_HOSTNAME_RE.test(hostname)) {
    return `${label} contains a malformed hostname.`;
  }
  return null;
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
  if (rawUrl.includes('*')) {
    return `${label} must not contain wildcards (*).`;
  }
  if (isForbiddenHost(url.hostname)) {
    return `${label} must not point to a loopback or unspecified address.`;
  }
  const hostErr = validateStrictHostname(url.hostname, label);
  if (hostErr) {
    return hostErr;
  }
  if (url.port) {
    const portNum = Number(url.port);
    if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
      return `${label} contains an invalid port number.`;
    }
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

function validateProjectBoundHostname(
  rawValue,
  label,
  projectId,
  allowedSuffixes,
  { allowCustomHostname = false, customHostnameOptIn = '' } = {},
) {
  if (!rawValue || isPlaceholder(rawValue)) return [];
  const hostErr = validateStrictHostname(rawValue, label);
  if (hostErr) {
    return [hostErr];
  }
  const lower = rawValue.toLowerCase();
  const approvedHosts = allowedSuffixes.map((suffix) =>
    `${projectId}${suffix}`.toLowerCase(),
  );
  if (approvedHosts.includes(lower)) {
    return [];
  }
  if (allowCustomHostname && customHostnameOptIn) {
    const optInLower = customHostnameOptIn.trim().toLowerCase();
    const usesManagedSuffix = allowedSuffixes.some((suffix) =>
      lower.endsWith(suffix),
    );
    if (!usesManagedSuffix && lower === optInLower) {
      return [];
    }
  }
  return [
    `${label} must match an approved Firebase hostname for target project (${projectId}).`,
  ];
}

function validateValueSafety(
  key,
  val,
  { envName, label = key, allowGoogleApiKey = false },
) {
  const errors = [];
  if (typeof val !== 'string' || !val) return errors;

  for (const pattern of FORBIDDEN_SECRET_VALUE_PATTERNS) {
    if (pattern.re.test(val)) {
      errors.push(`Forbidden credential/debug pattern (${pattern.name}) detected in ${label}.`);
    }
  }
  if (!allowGoogleApiKey && GOOGLE_API_KEY_PATTERN.re.test(val)) {
    errors.push(`Forbidden credential/debug pattern (${GOOGLE_API_KEY_PATTERN.name}) detected in ${label}.`);
  }
  if (envName === 'staging') {
    if (containsProdProjectId(val)) {
      errors.push(`${label} must not reference the production project ID in staging.`);
    }
    if (containsProdProjectNumber(val)) {
      errors.push(`${label} must not reference the production project number in staging.`);
    }
  }
  return errors;
}

function inspectFunctionsEnvFiles(rootDir, targetProject, knownProjects) {
  const errors = [];
  const warnings = [];
  const functionsDir = path.join(rootDir, 'functions');
  if (!fs.existsSync(functionsDir) || !fs.statSync(functionsDir).isDirectory()) {
    return { errors, warnings };
  }

  for (const entry of fs.readdirSync(functionsDir)) {
    if (!/^\.env($|\.)/i.test(entry)) continue;
    if (entry === '.env.example') continue;

    if (entry === '.env') {
      errors.push(
        'Unscoped functions/.env detected. Firebase CLI loads it into every project deploy; use functions/.env.<projectId> instead.',
      );
      continue;
    }

    const suffix = entry.slice('.env.'.length);
    if (targetProject && entry === `.env.${targetProject}`) {
      continue;
    }

    const lowerSuffix = suffix.toLowerCase();
    if (
      lowerSuffix === 'local' ||
      lowerSuffix.endsWith('.local') ||
      RESERVED_ENV_SUFFIXES.has(lowerSuffix) ||
      /^demo-/i.test(suffix) ||
      !/^[a-z][a-z0-9-]{4,29}$/.test(suffix)
    ) {
      errors.push(
        `Unsafe or non-project-scoped env file detected: functions/${entry}. Only functions/.env.<projectId> is permitted.`,
      );
      continue;
    }

    if (!knownProjects.has(suffix)) {
      errors.push(
        `Unrecognized functions/${entry} does not match any project in .firebaserc.`,
      );
      continue;
    }

    warnings.push(
      `Sibling project env file present: functions/${entry} (not loaded for ${targetProject || 'target project'}).`,
    );
  }

  return { errors, warnings };
}

function parseCspDirectives(cspValue) {
  const directives = String(cspValue || '').split(';');
  const map = new Map();
  for (const dir of directives) {
    const parts = dir.trim().split(/\s+/).filter(Boolean);
    if (parts.length === 0) continue;
    const name = parts[0].toLowerCase();
    if (!map.has(name)) {
      map.set(name, []);
    }
    map.get(name).push(parts.slice(1));
  }
  return map;
}

const CSP_SECURITY_CRITICAL_DIRECTIVES = [
  'default-src',
  'script-src',
  'connect-src',
  'frame-src',
  'object-src',
  'base-uri',
  'form-action',
  'frame-ancestors',
];

const CSP_INHERITED_ROOT_DIRECTIVES = [
  'default-src',
  'script-src',
  'object-src',
  'base-uri',
  'form-action',
  'frame-ancestors',
];

const CSP_NO_WILDCARD_OR_SCHEME_DIRECTIVES = new Set([
  'default-src',
  'script-src',
  'script-src-elem',
  'script-src-attr',
  'connect-src',
  'frame-src',
  'object-src',
  'base-uri',
  'form-action',
  'frame-ancestors',
]);

const CSP_BARE_SCHEME_TOKENS = new Set([
  'http:',
  'https:',
  'data:',
  'blob:',
  'ws:',
  'wss:',
]);

const CSP_NO_UNSAFE_INLINE_DIRECTIVES = new Set([
  'default-src',
  'script-src',
  'script-src-elem',
  'script-src-attr',
]);

const CSP_NO_UNSAFE_EVAL_DIRECTIVES = new Set([
  'default-src',
  'script-src',
  'script-src-elem',
  'script-src-attr',
]);

const CSP_ALT_CATCH_ALL_SOURCES = new Set(['/**', '**/*']);

function validateHostingCsp(firebaseConfig, { envName, apiOrigin }) {
  const errors = [];
  const headerGroups = Array.isArray(firebaseConfig?.hosting?.headers)
    ? firebaseConfig.hosting.headers
    : [];

  const allCspEntries = [];
  const entriesBySource = new Map();

  for (const group of headerGroups) {
    const source = typeof group?.source === 'string' ? group.source.trim() : '';
    const headers = Array.isArray(group?.headers) ? group.headers : [];
    for (const h of headers) {
      if (String(h?.key || '').toLowerCase() !== 'content-security-policy') {
        continue;
      }
      const value = typeof h?.value === 'string' ? h.value : String(h?.value ?? '');
      const label = source || '<empty>';
      const entry = { source, label, value, directives: parseCspDirectives(value) };
      allCspEntries.push(entry);
      if (!entriesBySource.has(label)) {
        entriesBySource.set(label, []);
      }
      entriesBySource.get(label).push(entry);
    }
  }

  // Fail closed on duplicate or ambiguous Content-Security-Policy definitions on any route
  // (including "**" across separate headerGroups or within the same group), and reject
  // ambiguous catch-all aliases ("/**", "**/*").
  for (const [label, list] of entriesBySource.entries()) {
    if (list.length > 1) {
      errors.push(
        `firebase.json Hosting defines duplicate or ambiguous Content-Security-Policy headers for "${label}".`,
      );
    }
    if (label === '<empty>') {
      errors.push(
        'firebase.json Hosting Content-Security-Policy header must specify a non-empty route source.',
      );
    }
    if (CSP_ALT_CATCH_ALL_SOURCES.has(label)) {
      errors.push(
        `firebase.json Hosting defines an ambiguous catch-all Content-Security-Policy route ("${label}"); consolidate into the single "**" rule.`,
      );
    }
  }

  const rootEntries = entriesBySource.get('**') || [];
  const rootEntry = rootEntries.length === 1 ? rootEntries[0] : null;
  if (rootEntries.length === 0) {
    errors.push(
      'firebase.json must define a Content-Security-Policy header covering all SPA routes ("**").',
    );
  }

  // Validate EVERY route group declaring Content-Security-Policy so no route-specific
  // override (e.g., "/index.html", "/dashboard/**", "/assets/**") can weaken the root policy
  // or bypass API-origin and security checks.
  for (const entry of allCspEntries) {
    if (!entry.value.trim()) {
      errors.push(
        `firebase.json Hosting CSP for "${entry.label}" must not be empty.`,
      );
      continue;
    }

    for (const critical of CSP_SECURITY_CRITICAL_DIRECTIVES) {
      const occurrences = entry.directives.get(critical) || [];
      if (occurrences.length > 1) {
        errors.push(
          `firebase.json Hosting CSP for "${entry.label}" must not declare duplicate ${critical} directives.`,
        );
      }
    }

    // Ensure non-root CSP overrides do not silently drop security directives defined on "**".
    if (rootEntry && entry.label !== '**') {
      for (const reqDir of CSP_INHERITED_ROOT_DIRECTIVES) {
        if (rootEntry.directives.has(reqDir) && !entry.directives.has(reqDir)) {
          errors.push(
            `firebase.json Hosting CSP for "${entry.label}" weakens "**" by omitting the ${reqDir} directive.`,
          );
        }
      }
    }

    // Check unsafe tokens, schemes, wildcards, and staging prod references across ALL directives.
    for (const [dirName, lists] of entry.directives.entries()) {
      for (const tokens of lists) {
        for (const tok of tokens) {
          const lowerTok = tok.toLowerCase();
          if (
            envName === 'staging' &&
            (containsProdProjectId(tok) || containsProdProjectNumber(tok))
          ) {
            errors.push(
              `firebase.json Hosting CSP ${dirName} (${entry.label}) must not permit production API origins during staging preflight.`,
            );
          }

          if (lowerTok.startsWith('http://') || lowerTok.startsWith('ws://')) {
            errors.push(
              `firebase.json Hosting CSP ${dirName} (${entry.label}) must use https:// origins only.`,
            );
            continue;
          }

          if (CSP_NO_WILDCARD_OR_SCHEME_DIRECTIVES.has(dirName)) {
            if (tok.includes('*') || CSP_BARE_SCHEME_TOKENS.has(lowerTok)) {
              errors.push(
                `firebase.json Hosting CSP ${dirName} (${entry.label}) must not use wildcard origins.`,
              );
              continue;
            }
          }

          if (CSP_NO_UNSAFE_INLINE_DIRECTIVES.has(dirName) && lowerTok === "'unsafe-inline'") {
            errors.push(
              `firebase.json Hosting CSP ${dirName} (${entry.label}) must not allow 'unsafe-inline'.`,
            );
            continue;
          }

          if (CSP_NO_UNSAFE_EVAL_DIRECTIVES.has(dirName) && lowerTok === "'unsafe-eval'") {
            errors.push(
              `firebase.json Hosting CSP ${dirName} (${entry.label}) must not allow 'unsafe-eval'.`,
            );
            continue;
          }

          if (dirName === 'object-src' && lowerTok !== "'none'") {
            errors.push(
              `firebase.json Hosting CSP object-src (${entry.label}) must be 'none'.`,
            );
            continue;
          }

          if (dirName === 'frame-ancestors' && lowerTok !== "'none'") {
            errors.push(
              `firebase.json Hosting CSP frame-ancestors (${entry.label}) must be 'none'.`,
            );
            continue;
          }
        }
      }
    }

    // Strict connect-src validation (including required API origin) on every CSP route group.
    const connectSrcLists = entry.directives.get('connect-src') || [];
    if (connectSrcLists.length === 0) {
      errors.push(
        `firebase.json Hosting CSP for "${entry.label}" is missing a connect-src directive.`,
      );
      continue;
    }

    const normalizedOriginTokens = new Set();
    for (const tokens of connectSrcLists) {
      for (const tok of tokens) {
        if (tok === "'self'" || tok === "'none'") {
          continue;
        }
        if (tok.includes('*')) {
          // Wildcard error already reported above.
          continue;
        }
        let parsed;
        try {
          parsed = new URL(tok);
        } catch {
          errors.push(
            `firebase.json Hosting CSP connect-src (${entry.label}) contains an invalid origin token.`,
          );
          continue;
        }
        if (parsed.protocol !== 'https:') {
          if (parsed.protocol !== 'http:' && parsed.protocol !== 'ws:') {
            errors.push(
              `firebase.json Hosting CSP connect-src (${entry.label}) must use https:// origins only.`,
            );
          }
          continue;
        }
        if (parsed.username || parsed.password || parsed.search || parsed.hash) {
          errors.push(
            `firebase.json Hosting CSP connect-src (${entry.label}) must not contain credentials, queries, or fragments.`,
          );
          continue;
        }
        if (validateStrictHostname(parsed.hostname, `firebase.json Hosting CSP connect-src (${entry.label})`)) {
          errors.push(
            `firebase.json Hosting CSP connect-src (${entry.label}) contains a malformed or forbidden hostname.`,
          );
          continue;
        }
        // Accept exact origin or origin with trailing slash ("https://host/"),
        // while rejecting path-scoped tokens such as "https://host/api".
        if (parsed.pathname === '/') {
          normalizedOriginTokens.add(parsed.origin);
        }
      }
    }

    if (apiOrigin && connectSrcLists.length === 1 && !normalizedOriginTokens.has(apiOrigin)) {
      errors.push(
        `firebase.json Hosting CSP connect-src for "${entry.label}" does not explicitly allow the VITE_API_BASE_URL origin.`,
      );
    }
  }

  return errors;
}

function validatePrivateKeyPem(rawPrivateKey) {
  if (typeof rawPrivateKey !== 'string' || !rawPrivateKey.trim()) {
    return 'GOOGLE_APPLICATION_CREDENTIALS is missing a valid private_key field.';
  }
  const normalized = rawPrivateKey.replace(/\\n/g, '\n').trim();
  const match =
    /^-----BEGIN (PRIVATE KEY|RSA PRIVATE KEY)-----\r?\n([\s\S]+?)\r?\n-----END (PRIVATE KEY|RSA PRIVATE KEY)-----$/.exec(
      normalized,
    );
  if (!match || match[1] !== match[3]) {
    return 'GOOGLE_APPLICATION_CREDENTIALS private_key must be a complete PEM block with matching BEGIN and END markers.';
  }
  const body = match[2].replace(/\s+/g, '');
  if (!body || !/^[A-Za-z0-9+/=]+$/.test(body) || body.length < 32) {
    return 'GOOGLE_APPLICATION_CREDENTIALS private_key body is missing or malformed.';
  }
  try {
    crypto.createPrivateKey({ key: normalized, format: 'pem' });
  } catch {
    return 'GOOGLE_APPLICATION_CREDENTIALS private_key failed local PEM/key structure validation.';
  }
  return null;
}

function validateServiceAccountEmail(gacEmail, { envName, projectId, gacProject, expectedSenderId }) {
  if (!gacEmail) {
    return 'GOOGLE_APPLICATION_CREDENTIALS is missing a valid client_email.';
  }
  const lowerEmail = gacEmail.toLowerCase();
  if (envName === 'staging' && containsProdProjectId(lowerEmail)) {
    return 'GOOGLE_APPLICATION_CREDENTIALS client_email references the production project in staging.';
  }

  const userManaged = SA_USER_MANAGED_EMAIL_RE.exec(lowerEmail);
  if (userManaged) {
    const emailProject = userManaged[1];
    if (gacProject && emailProject !== gacProject.toLowerCase()) {
      return 'GOOGLE_APPLICATION_CREDENTIALS client_email project does not match project_id.';
    }
    if (projectId && emailProject !== projectId.toLowerCase()) {
      return `GOOGLE_APPLICATION_CREDENTIALS client_email project does not match --project (${projectId}).`;
    }
    return null;
  }

  const appspot = SA_APPSPOT_EMAIL_RE.exec(lowerEmail);
  if (appspot) {
    const emailProject = appspot[1];
    if (gacProject && emailProject !== gacProject.toLowerCase()) {
      return 'GOOGLE_APPLICATION_CREDENTIALS client_email project does not match project_id.';
    }
    if (projectId && emailProject !== projectId.toLowerCase()) {
      return `GOOGLE_APPLICATION_CREDENTIALS client_email project does not match --project (${projectId}).`;
    }
    return null;
  }

  const compute = SA_COMPUTE_EMAIL_RE.exec(lowerEmail);
  if (compute) {
    const computeNum = compute[1];
    if (envName === 'staging' && computeNum === PRODUCTION_PROJECT_NUMBER) {
      return 'GOOGLE_APPLICATION_CREDENTIALS client_email references the production project number in staging.';
    }
    if (expectedSenderId && /^\d{6,15}$/.test(expectedSenderId) && computeNum !== expectedSenderId) {
      return 'GOOGLE_APPLICATION_CREDENTIALS client_email project number does not match VITE_FIREBASE_MESSAGING_SENDER_ID.';
    }
    return null;
  }

  return 'GOOGLE_APPLICATION_CREDENTIALS client_email is not a valid GCP service-account email format.';
}

function normalizePathForCompare(rawPath, { platform = process.platform } = {}) {
  const isWin = platform === 'win32';
  const raw = String(rawPath || '');
  let normalized = isWin
    ? path.win32.normalize(raw.replace(/\//g, '\\'))
    : path.posix.normalize(raw.replace(/\\/g, '/'));
  if (isWin) {
    // Windows filesystems and drive letters are case-insensitive.
    normalized = normalized.toLowerCase();
    if (normalized.length > 3) {
      normalized = normalized.replace(/\\+$/, '');
    }
  } else if (normalized.length > 1) {
    normalized = normalized.replace(/\/+$/, '');
  }
  return normalized;
}

function isPathInsideDir(candidatePath, rootDir, { platform = process.platform } = {}) {
  const isWin = platform === 'win32';
  const sep = isWin ? '\\' : '/';
  const normCandidate = normalizePathForCompare(candidatePath, { platform });
  const normRoot = normalizePathForCompare(rootDir, { platform });
  if (!normCandidate || !normRoot) {
    return false;
  }
  if (normCandidate === normRoot) {
    return true;
  }
  const rootPrefix = normRoot.endsWith(sep) ? normRoot : `${normRoot}${sep}`;
  return normCandidate.startsWith(rootPrefix);
}

function resolveRealPathSafe(targetPath) {
  const realpathFn = fs.realpathSync.native || fs.realpathSync;
  return realpathFn(targetPath);
}

function inspectGoogleAppCredentials(
  gacPath,
  { envName, projectId, hasValidProjectShape, expectedSenderId = '', rootDir },
) {
  const errors = [];
  let resolvedGac;
  try {
    resolvedGac = path.resolve(gacPath);
  } catch {
    return ['GOOGLE_APPLICATION_CREDENTIALS contains an invalid path.'];
  }

  const resolvedRoot = path.resolve(rootDir);
  let flaggedRepoLocal = false;
  if (isPathInsideDir(resolvedGac, resolvedRoot)) {
    flaggedRepoLocal = true;
    errors.push(
      'GOOGLE_APPLICATION_CREDENTIALS must not point to a file inside the repository directory.',
    );
  }

  if (!fs.existsSync(resolvedGac)) {
    errors.push('GOOGLE_APPLICATION_CREDENTIALS points to a nonexistent file.');
    return errors;
  }

  let realGac;
  try {
    realGac = resolveRealPathSafe(resolvedGac);
  } catch {
    errors.push('Unable to resolve GOOGLE_APPLICATION_CREDENTIALS real path safely.');
    return errors;
  }

  let realRoot = resolvedRoot;
  try {
    realRoot = resolveRealPathSafe(resolvedRoot);
  } catch {
    realRoot = resolvedRoot;
  }

  if (
    !flaggedRepoLocal &&
    (isPathInsideDir(realGac, realRoot) ||
      isPathInsideDir(realGac, resolvedRoot) ||
      isPathInsideDir(resolvedGac, realRoot))
  ) {
    errors.push(
      'GOOGLE_APPLICATION_CREDENTIALS must not point to a file inside the repository directory.',
    );
  }

  let stat;
  try {
    stat = fs.statSync(realGac);
  } catch {
    errors.push('Unable to inspect GOOGLE_APPLICATION_CREDENTIALS file metadata safely.');
    return errors;
  }
  if (!stat.isFile()) {
    errors.push('GOOGLE_APPLICATION_CREDENTIALS must point to a regular JSON file.');
    return errors;
  }

  let gacJson;
  try {
    gacJson = JSON.parse(fs.readFileSync(realGac, 'utf8'));
  } catch {
    errors.push('GOOGLE_APPLICATION_CREDENTIALS is not valid JSON.');
    return errors;
  }

  if (!gacJson || typeof gacJson !== 'object' || Array.isArray(gacJson) || gacJson.type !== 'service_account') {
    errors.push('GOOGLE_APPLICATION_CREDENTIALS must have type "service_account".');
    return errors;
  }

  const gacProject = typeof gacJson.project_id === 'string' ? gacJson.project_id.trim() : '';
  const gacEmail = typeof gacJson.client_email === 'string' ? gacJson.client_email.trim() : '';
  const gacPrivateKey = typeof gacJson.private_key === 'string' ? gacJson.private_key : '';

  if (!gacProject) {
    errors.push('GOOGLE_APPLICATION_CREDENTIALS is missing required project_id.');
  } else if (!/^[a-z][a-z0-9-]{4,29}$/.test(gacProject)) {
    errors.push('GOOGLE_APPLICATION_CREDENTIALS project_id has an invalid format.');
  } else if (envName === 'staging' && gacProject === PRODUCTION_PROJECT_ID) {
    errors.push(
      'GOOGLE_APPLICATION_CREDENTIALS references the production project and is forbidden in staging.',
    );
  } else if (hasValidProjectShape && gacProject !== projectId) {
    errors.push(
      `GOOGLE_APPLICATION_CREDENTIALS project_id does not match --project (${projectId}).`,
    );
  }

  const emailErr = validateServiceAccountEmail(gacEmail, {
    envName,
    projectId: hasValidProjectShape ? projectId : '',
    gacProject,
    expectedSenderId,
  });
  if (emailErr) {
    errors.push(emailErr);
  }

  const pemErr = validatePrivateKeyPem(gacPrivateKey);
  if (pemErr) {
    errors.push(pemErr);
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
  const hasValidProjectShape =
    Boolean(args.project) && /^[a-z][a-z0-9-]{4,29}$/.test(args.project);
  if (!hasValidProjectShape) {
    errors.push('Explicit valid --project <firebase-project-id> is required.');
  }
  if (hasValidProjectShape && /^demo-/i.test(args.project)) {
    errors.push(
      'Project IDs starting with "demo-" are reserved for local/CI emulators and forbidden for real deployments.',
    );
  }
  if (args.env === 'staging' && args.project === PRODUCTION_PROJECT_ID) {
    errors.push(
      `Staging preflight REFUSED: --project cannot be the production project (${PRODUCTION_PROJECT_ID}).`,
    );
  }
  if (
    args.env === 'production' &&
    hasValidProjectShape &&
    args.project !== PRODUCTION_PROJECT_ID
  ) {
    errors.push(
      `Production preflight REFUSED: --project must be ${PRODUCTION_PROJECT_ID}.`,
    );
  }

  // Parse .firebaserc early so known project IDs can be validated alongside functions/.env.* files.
  const knownRcProjects = new Set();
  const rcPath = path.join(rootDir, '.firebaserc');
  if (!fs.existsSync(rcPath)) {
    if (args.env === 'staging') {
      errors.push('Missing .firebaserc with an explicit isolated "staging" project alias.');
    }
  } else {
    try {
      const rc = JSON.parse(fs.readFileSync(rcPath, 'utf8'));
      const projectEntries = rc?.projects && typeof rc.projects === 'object' ? rc.projects : {};
      for (const projId of Object.values(projectEntries)) {
        if (typeof projId === 'string' && projId.trim()) {
          knownRcProjects.add(projId.trim());
        }
      }
      const stagingAlias = typeof projectEntries.staging === 'string' ? projectEntries.staging.trim() : '';
      const defaultAlias = typeof projectEntries.default === 'string' ? projectEntries.default.trim() : '';
      if (stagingAlias === PRODUCTION_PROJECT_ID) {
        errors.push(
          `.firebaserc "staging" alias must NOT point to production (${PRODUCTION_PROJECT_ID}).`,
        );
      }
      if (stagingAlias && /^demo-/i.test(stagingAlias)) {
        errors.push(
          '.firebaserc "staging" alias must NOT use a "demo-" emulator project ID.',
        );
      }
      if (args.env === 'staging') {
        if (!stagingAlias) {
          errors.push(
            'Missing "staging" alias in .firebaserc; add the real isolated staging project ID before deploying staging.',
          );
        } else if (hasValidProjectShape && stagingAlias !== args.project) {
          errors.push(
            `.firebaserc "staging" alias (${stagingAlias}) does not match --project (${args.project}).`,
          );
        }
      }
      if (
        args.env === 'production' &&
        defaultAlias &&
        defaultAlias !== PRODUCTION_PROJECT_ID
      ) {
        errors.push(
          `.firebaserc "default" alias (${defaultAlias}) does not match production (${PRODUCTION_PROJECT_ID}).`,
        );
      }
      if (defaultAlias === PRODUCTION_PROJECT_ID && args.env === 'staging') {
        warnings.push(
          '.firebaserc "default" points to production (lifecare-b546d); always pass --project <staging-id> explicitly to every Firebase CLI command.',
        );
      }
    } catch (err) {
      errors.push(`Unable to parse .firebaserc: ${err.message}`);
    }
  }

  // Inspect all functions/.env* files to prevent unscoped/.env.local/alias overrides.
  const fnEnvAudit = inspectFunctionsEnvFiles(
    rootDir,
    hasValidProjectShape ? args.project : '',
    knownRcProjects,
  );
  errors.push(...fnEnvAudit.errors);
  warnings.push(...fnEnvAudit.warnings);

  // Warn on unscoped frontend/.env or frontend/.env.local (Vite loads both across modes).
  for (const name of ['.env', '.env.local']) {
    if (fs.existsSync(path.join(rootDir, 'frontend', name))) {
      warnings.push(
        `Unscoped frontend/${name} detected. Prefer mode-specific frontend/.env.staging or frontend/.env.production.`,
      );
    }
  }

  // Safely inspect functions/.env.<projectId> if present (never log values).
  let fileBackendEnv = {};
  if (hasValidProjectShape) {
    const envFilePath = path.join(rootDir, 'functions', `.env.${args.project}`);
    if (fs.existsSync(envFilePath)) {
      const parsedFile = parseEnvFileSafe(envFilePath);
      errors.push(...parsedFile.errors);
      fileBackendEnv = parsedFile.values;
      for (const [k, v] of Object.entries(fileBackendEnv)) {
        if (k === 'GOOGLE_APPLICATION_CREDENTIALS') {
          // Treat as a file path, not an embedded credential value (avoid false hits on
          // filenames like serviceAccountKey.json). Still block pasted secrets or prod refs.
          for (const pat of FORBIDDEN_SECRET_VALUE_PATTERNS) {
            if (pat.name === 'SERVICE_ACCOUNT_REF') continue;
            if (pat.re.test(v)) {
              errors.push(
                `Forbidden credential/debug pattern (${pat.name}) detected in functions/.env.${args.project}:${k}.`,
              );
            }
          }
          if (GOOGLE_API_KEY_PATTERN.re.test(v)) {
            errors.push(
              `Forbidden credential/debug pattern (${GOOGLE_API_KEY_PATTERN.name}) detected in functions/.env.${args.project}:${k}.`,
            );
          }
          if (args.env === 'staging') {
            if (containsProdProjectId(v)) {
              errors.push(
                `functions/.env.${args.project}:${k} must not reference the production project ID in staging.`,
              );
            }
            if (containsProdProjectNumber(v)) {
              errors.push(
                `functions/.env.${args.project}:${k} must not reference the production project number in staging.`,
              );
            }
          }
          continue;
        }
        errors.push(
          ...validateValueSafety(k, v, {
            envName: args.env,
            label: `functions/.env.${args.project}:${k}`,
            allowGoogleApiKey: false,
          }),
        );
      }
      for (const key of [
        'ALLOWED_ORIGINS',
        ...REQUIRED_SECURITY_FLAGS,
        'REQUIRE_GOOGLE_APPLICATION_CREDENTIALS',
      ]) {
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

  for (const key of ALL_FRONTEND_ENV_KEYS) {
    const val = typeof env[key] === 'string' ? env[key].trim() : '';
    if (!val) continue;
    // Public Firebase Web API key (AIza...) is intentionally allowed ONLY in VITE_FIREBASE_API_KEY.
    errors.push(
      ...validateValueSafety(key, val, {
        envName: args.env,
        allowGoogleApiKey: key === 'VITE_FIREBASE_API_KEY',
      }),
    );
  }

  for (const key of REQUIRED_BACKEND_ENV) {
    const procVal = typeof env[key] === 'string' ? env[key].trim() : '';
    const fileVal = typeof fileBackendEnv[key] === 'string' ? fileBackendEnv[key].trim() : '';
    const effective = procVal || fileVal;
    if (!effective) {
      errors.push(`Missing required backend env var: ${key}`);
    }
    if (procVal) {
      errors.push(
        ...validateValueSafety(key, procVal, {
          envName: args.env,
          allowGoogleApiKey: false,
        }),
      );
    }
  }

  const viteProject = (env.VITE_FIREBASE_PROJECT_ID || '').trim();
  if (viteProject && /^demo-/i.test(viteProject)) {
    errors.push(
      'VITE_FIREBASE_PROJECT_ID must not use a "demo-" emulator project ID.',
    );
  }
  if (args.project && viteProject && viteProject !== args.project) {
    errors.push(
      `VITE_FIREBASE_PROJECT_ID does not match --project (${args.project}).`,
    );
  }

  const customAuthDomainOptIn = (env.ALLOWED_CUSTOM_AUTH_DOMAIN || '').trim();
  if (customAuthDomainOptIn) {
    errors.push(
      ...validateValueSafety('ALLOWED_CUSTOM_AUTH_DOMAIN', customAuthDomainOptIn, {
        envName: args.env,
        allowGoogleApiKey: false,
      }),
    );
    const customErr = validateStrictHostname(
      customAuthDomainOptIn,
      'ALLOWED_CUSTOM_AUTH_DOMAIN',
    );
    if (customErr) {
      errors.push(customErr);
    } else if (
      ['.firebaseapp.com', '.web.app'].some((s) =>
        customAuthDomainOptIn.toLowerCase().endsWith(s),
      )
    ) {
      errors.push(
        'ALLOWED_CUSTOM_AUTH_DOMAIN must be a non-Firebase custom domain.',
      );
    } else {
      warnings.push(
        'ALLOWED_CUSTOM_AUTH_DOMAIN is opted in; confirm custom Auth domain and Authorized Domains in Firebase Console.',
      );
    }
  }

  if (hasValidProjectShape) {
    errors.push(
      ...validateProjectBoundHostname(
        (env.VITE_FIREBASE_AUTH_DOMAIN || '').trim(),
        'VITE_FIREBASE_AUTH_DOMAIN',
        args.project,
        ['.firebaseapp.com', '.web.app'],
        {
          allowCustomHostname: true,
          customHostnameOptIn: customAuthDomainOptIn,
        },
      ),
    );
    errors.push(
      ...validateProjectBoundHostname(
        (env.VITE_FIREBASE_STORAGE_BUCKET || '').trim(),
        'VITE_FIREBASE_STORAGE_BUCKET',
        args.project,
        ['.firebasestorage.app', '.appspot.com'],
        { allowCustomHostname: false },
      ),
    );
  }

  const senderId = (env.VITE_FIREBASE_MESSAGING_SENDER_ID || '').trim();
  const appId = (env.VITE_FIREBASE_APP_ID || '').trim();
  let appIdProjectNumber = null;
  if (senderId && !isPlaceholder(senderId) && !/^\d{6,15}$/.test(senderId)) {
    errors.push('VITE_FIREBASE_MESSAGING_SENDER_ID must be a numeric project number.');
  }
  if (appId && !isPlaceholder(appId)) {
    const appMatch = /^1:(\d{6,15}):web:[a-f0-9]+$/i.exec(appId);
    if (!appMatch) {
      errors.push('VITE_FIREBASE_APP_ID does not match expected Firebase Web App ID format.');
    } else {
      appIdProjectNumber = appMatch[1];
      if (args.env === 'staging' && appIdProjectNumber === PRODUCTION_PROJECT_NUMBER) {
        errors.push(
          'VITE_FIREBASE_APP_ID belongs to the production Firebase project and is forbidden in staging.',
        );
      }
      if (
        senderId &&
        /^\d{6,15}$/.test(senderId) &&
        senderId !== appIdProjectNumber
      ) {
        errors.push(
          'VITE_FIREBASE_APP_ID project number does not match VITE_FIREBASE_MESSAGING_SENDER_ID.',
        );
      }
    }
  }

  const apiBaseUrl = (env.VITE_API_BASE_URL || '').trim();
  let apiOrigin = null;
  if (apiBaseUrl && !isPlaceholder(apiBaseUrl)) {
    const apiErr = validateHttpsUrl(apiBaseUrl, 'VITE_API_BASE_URL', {
      forbidPathQueryHash: false,
    });
    if (apiErr) {
      errors.push(apiErr);
    } else {
      const parsedApi = new URL(apiBaseUrl);
      apiOrigin = parsedApi.origin;
      const hostLower = parsedApi.hostname.toLowerCase();

      if (hostLower.endsWith('.cloudfunctions.net')) {
        const prefix = hostLower.slice(0, -'.cloudfunctions.net'.length);
        const cfMatch = /^([a-z]+-[a-z]+\d+)-([a-z][a-z0-9-]+)$/i.exec(prefix);
        if (!cfMatch) {
          errors.push(
            'VITE_API_BASE_URL uses an unexpected Cloud Functions hostname structure.',
          );
        } else {
          const [, apiRegion, apiProject] = cfMatch;
          if (apiRegion !== EXPECTED_FUNCTIONS_REGION) {
            errors.push(
              `VITE_API_BASE_URL Cloud Functions region must be "${EXPECTED_FUNCTIONS_REGION}".`,
            );
          }
          if (hasValidProjectShape && apiProject !== args.project.toLowerCase()) {
            errors.push(
              `VITE_API_BASE_URL Cloud Functions project does not match --project (${args.project}).`,
            );
          }
        }
      } else if (hostLower.endsWith('.run.app')) {
        // Reject opaque legacy *.a.run.app URLs because project & full region cannot be verified.
        // Permit only deterministic regional Gen 2 URLs matching <service>-<projectNumber>.<region>.run.app.
        const runMatch = /^[a-z0-9-]+-(\d{6,15})\.([a-z]+-[a-z]+\d+)\.run\.app$/i.exec(
          hostLower,
        );
        if (!runMatch) {
          errors.push(
            'VITE_API_BASE_URL Cloud Run *.run.app URL cannot be verified for project and region isolation; use https://asia-south1-<projectId>.cloudfunctions.net/api or a deterministic regional Cloud Run URL.',
          );
        } else {
          const [, runProjectNumber, runRegion] = runMatch;
          if (runRegion !== EXPECTED_FUNCTIONS_REGION) {
            errors.push(
              `VITE_API_BASE_URL Cloud Run region must be "${EXPECTED_FUNCTIONS_REGION}".`,
            );
          }
          if (args.env === 'staging' && runProjectNumber === PRODUCTION_PROJECT_NUMBER) {
            errors.push(
              'VITE_API_BASE_URL Cloud Run URL belongs to the production project number and is forbidden in staging.',
            );
          }
          if (
            senderId &&
            /^\d{6,15}$/.test(senderId) &&
            runProjectNumber !== senderId
          ) {
            errors.push(
              'VITE_API_BASE_URL Cloud Run project number does not match VITE_FIREBASE_MESSAGING_SENDER_ID.',
            );
          }
        }
      }
    }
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

  for (const flagKey of REQUIRED_SECURITY_FLAGS) {
    const hasProc = Object.prototype.hasOwnProperty.call(env, flagKey);
    const hasFile = Object.prototype.hasOwnProperty.call(fileBackendEnv, flagKey);
    const procFlag = hasProc
      ? (typeof env[flagKey] === 'string' ? env[flagKey].trim() : String(env[flagKey] ?? ''))
      : '';
    const fileFlag = hasFile ? String(fileBackendEnv[flagKey] ?? '').trim() : '';

    if (hasProc) {
      if (procFlag === 'false') {
        errors.push(`${flagKey}=false is forbidden by preflight.`);
      } else if (procFlag !== '' && procFlag !== 'true') {
        errors.push(`${flagKey} must be explicitly "true" when set (invalid boolean value).`);
      }
    }
    if (hasFile) {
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
    if (procFlag !== 'true' && fileFlag !== 'true') {
      errors.push(
        `Missing explicit ${flagKey}=true in environment or functions/.env.${args.project || '<projectId>'}.`,
      );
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

  const procGacPath = (env.GOOGLE_APPLICATION_CREDENTIALS || '').trim();
  const fileGacPath =
    typeof fileBackendEnv.GOOGLE_APPLICATION_CREDENTIALS === 'string'
      ? fileBackendEnv.GOOGLE_APPLICATION_CREDENTIALS.trim()
      : '';
  let effectiveGacPath = '';
  if (procGacPath && fileGacPath) {
    let samePath =
      normalizePathForCompare(path.resolve(procGacPath)) ===
      normalizePathForCompare(path.resolve(fileGacPath));
    if (!samePath) {
      try {
        if (fs.existsSync(procGacPath) && fs.existsSync(fileGacPath)) {
          samePath =
            normalizePathForCompare(resolveRealPathSafe(procGacPath)) ===
            normalizePathForCompare(resolveRealPathSafe(fileGacPath));
        }
      } catch {
        samePath = false;
      }
    }
    if (!samePath) {
      errors.push(
        `Conflicting configuration for GOOGLE_APPLICATION_CREDENTIALS between environment and functions/.env.${args.project}.`,
      );
    } else {
      effectiveGacPath = procGacPath;
    }
  } else {
    effectiveGacPath = procGacPath || fileGacPath;
  }

  const requireGacFlag =
    env.REQUIRE_GOOGLE_APPLICATION_CREDENTIALS === 'true' ||
    fileBackendEnv.REQUIRE_GOOGLE_APPLICATION_CREDENTIALS === 'true';
  if (requireGacFlag && !effectiveGacPath && !(procGacPath && fileGacPath)) {
    errors.push(
      'GOOGLE_APPLICATION_CREDENTIALS is required when REQUIRE_GOOGLE_APPLICATION_CREDENTIALS=true.',
    );
  } else if (effectiveGacPath) {
    errors.push(
      ...inspectGoogleAppCredentials(effectiveGacPath, {
        envName: args.env,
        projectId: args.project,
        hasValidProjectShape,
        expectedSenderId: senderId,
        rootDir,
      }),
    );
  }

  // Validate firebase.json, Hosting CSP isolation, and firestore.indexes.json structure.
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
    errors.push(
      ...validateHostingCsp(fb, { envName: args.env, apiOrigin }),
    );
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
  EXPECTED_FUNCTIONS_REGION,
  PRODUCTION_PROJECT_ID,
  PRODUCTION_PROJECT_NUMBER,
  REQUIRED_BACKEND_ENV,
  REQUIRED_FRONTEND_ENV,
  REQUIRED_SECURITY_FLAGS,
  parseArgs,
  parseEnvFileSafe,
  validateStrictHostname,
  validateHttpsUrl,
  validateAllowedOriginsValue,
  validateProjectBoundHostname,
  validateHostingCsp,
  validatePrivateKeyPem,
  validateServiceAccountEmail,
  normalizePathForCompare,
  isPathInsideDir,
  inspectFunctionsEnvFiles,
  inspectGoogleAppCredentials,
  runPreflight,
};
