'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const cp = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

let cachedTestPem = null;
function getEphemeralTestPem() {
  if (!cachedTestPem) {
    const { privateKey } = crypto.generateKeyPairSync('rsa', {
      modulusLength: 2048,
    });
    cachedTestPem = privateKey.export({ type: 'pkcs8', format: 'pem' });
  }
  return cachedTestPem;
}

const {
  PRODUCTION_PROJECT_ID,
  PRODUCTION_PROJECT_NUMBER,
  isPathInsideDir,
  normalizePathForCompare,
  runPreflight,
} = require('./preflight');
const { scanDistDirectory } = require('./bundle-scan');
const { isAllowedMatch } = require('./secret-scan');

function syntheticPemHeader() {
  return '-----BEGIN ' + 'PRIVATE KEY-----';
}

function syntheticGoogleApiKey() {
  return 'AIza' + '12345678901234567890123456789012345';
}

function validEnv(projectId, projectNumber = '123456789012') {
  return {
    VITE_FIREBASE_API_KEY: syntheticGoogleApiKey(),
    VITE_FIREBASE_AUTH_DOMAIN: `${projectId}.firebaseapp.com`,
    VITE_FIREBASE_PROJECT_ID: projectId,
    VITE_FIREBASE_STORAGE_BUCKET: `${projectId}.firebasestorage.app`,
    VITE_FIREBASE_MESSAGING_SENDER_ID: projectNumber,
    VITE_FIREBASE_APP_ID: `1:${projectNumber}:web:abc123def456`,
    VITE_API_BASE_URL: `https://asia-south1-${projectId}.cloudfunctions.net/api`,
    VITE_RECAPTCHA_ENTERPRISE_SITE_KEY: 'synthetic-site-key-value',
    ALLOWED_ORIGINS: `https://app-${projectId}.web.app`,
    REQUIRE_APP_CHECK: 'true',
    REQUIRE_EMAIL_VERIFICATION: 'true',
  };
}

function makeTempProject({
  firebaseRc = null,
  functionsEnv = null,
  extraFiles = {},
  csp = null,
  cspConnectSrc = null,
  headerGroups = null,
  noCsp = false,
  projectId = 'lifecare-stg-test',
  includeCleanDist = false,
  distJsContent = 'console.log("ok");',
} = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lifecare-pf-'));
  fs.mkdirSync(path.join(dir, 'functions'), { recursive: true });
  const hosting = { public: 'frontend/dist' };
  if (headerGroups) {
    hosting.headers = headerGroups;
  } else if (!noCsp) {
    const cspValue =
      csp ||
      `default-src 'self'; connect-src ${
        cspConnectSrc ||
        `'self' https://asia-south1-${projectId}.cloudfunctions.net`
      }`;
    hosting.headers = [
      {
        source: '**',
        headers: [
          {
            key: 'Content-Security-Policy',
            value: cspValue,
          },
        ],
      },
    ];
  }
  fs.writeFileSync(
    path.join(dir, 'firebase.json'),
    JSON.stringify({
      firestore: { rules: 'firestore.rules', indexes: 'firestore.indexes.json' },
      functions: [{ source: 'functions', ignore: ['node_modules', 'test', 'scripts'] }],
      hosting,
    }),
  );
  fs.writeFileSync(
    path.join(dir, 'firestore.indexes.json'),
    JSON.stringify({
      indexes: [
        {
          collectionGroup: 'auditLogs',
          queryScope: 'COLLECTION',
          fields: [
            { fieldPath: 'eventType', order: 'ASCENDING' },
            { fieldPath: 'timestamp', order: 'DESCENDING' },
          ],
        },
      ],
    }),
  );
  if (firebaseRc) {
    fs.writeFileSync(path.join(dir, '.firebaserc'), JSON.stringify(firebaseRc));
  }
  if (functionsEnv !== null) {
    fs.writeFileSync(path.join(dir, 'functions', `.env.${projectId}`), functionsEnv);
  }
  for (const [relPath, content] of Object.entries(extraFiles)) {
    const fullPath = path.join(dir, relPath);
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });
    fs.writeFileSync(fullPath, content);
  }
  if (includeCleanDist) {
    fs.mkdirSync(path.join(dir, 'frontend', 'dist', 'assets'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'frontend', 'dist', 'index.html'),
      '<!doctype html><title>LifeCare</title>',
    );
    fs.writeFileSync(
      path.join(dir, 'frontend', 'dist', 'assets', 'index.js'),
      distJsContent,
    );
  }
  return dir;
}

describe('deployment preflight & bundle scan (P6-3 / M-1 / L-2 / L-6 / P7-3B / P7-3C)', () => {
  it('fails when --env or --project is omitted', () => {
    const res = runPreflight({
      argv: [],
      env: validEnv('lifecare-stg-test'),
      _internalSkipBundleScan: true,
    });
    assert.equal(res.ok, false);
    assert.equal(res.errors.some((e) => /--env/.test(e)), true);
    assert.equal(res.errors.some((e) => /--project/.test(e)), true);
  });

  it('refuses staging preflight when project is the production project', () => {
    const res = runPreflight({
      argv: ['--env', 'staging', '--project', PRODUCTION_PROJECT_ID],
      env: validEnv(PRODUCTION_PROJECT_ID, PRODUCTION_PROJECT_NUMBER),
      _internalSkipBundleScan: true,
    });
    assert.equal(res.ok, false);
    assert.equal(res.errors.some((e) => /REFUSED/.test(e)), true);
  });

  it('M-1: rejects --skip-bundle-scan, unknown flags, --flag=value, duplicate flags, and missing values', () => {
    const cases = [
      [['--env', 'staging', '--project', 'lifecare-stg-test', '--skip-bundle-scan'], /Unknown or unsupported/],
      [['--env', 'staging', '--project', 'lifecare-stg-test', '--bogus'], /Unknown or unsupported/],
      [['--env=staging', '--project=lifecare-stg-test'], /--flag=value/],
      [['--env', 'staging', '--env', 'production', '--project', 'lifecare-stg-test'], /Duplicate CLI flag: --env/],
      [['--env', 'staging', '--project', 'lifecare-stg-test', '--project', 'other-proj'], /Duplicate CLI flag: --project/],
      [['--env', '--project', 'lifecare-stg-test'], /Missing value for CLI flag: --env/],
    ];
    for (const [argv, pattern] of cases) {
      const res = runPreflight({
        argv,
        env: validEnv('lifecare-stg-test'),
        _internalSkipBundleScan: true,
      });
      assert.equal(res.ok, false, `Expected failure for ${argv.join(' ')}`);
      assert.equal(
        res.errors.some((e) => pattern.test(e)),
        true,
        `Expected ${pattern} in ${JSON.stringify(res.errors)}`,
      );
    }
  });

  it('M-1: rejects localhost, 127.0.0.1, 127.0.0.2, [::1], 0.0.0.0, [::], query/hash API URLs, and empty ALLOWED_ORIGINS entries', () => {
    for (const host of ['localhost', '127.0.0.1', '127.0.0.2', '[::1]', '0.0.0.0', '[::]']) {
      const res = runPreflight({
        argv: ['--env', 'staging', '--project', 'lifecare-stg-test'],
        env: {
          ...validEnv('lifecare-stg-test'),
          ALLOWED_ORIGINS: `https://${host}`,
        },
        _internalSkipBundleScan: true,
      });
      assert.equal(res.ok, false, `Expected rejection for ${host}`);
      assert.equal(
        res.errors.some((e) => /loopback or unspecified/.test(e)),
        true,
        `Expected loopback/unspecified error for ${host}, got ${JSON.stringify(res.errors)}`,
      );
    }

    const qRes = runPreflight({
      argv: ['--env', 'staging', '--project', 'lifecare-stg-test'],
      env: {
        ...validEnv('lifecare-stg-test'),
        VITE_API_BASE_URL: 'https://api.stg-lifecare.app/api?foo=bar',
      },
      _internalSkipBundleScan: true,
    });
    assert.equal(qRes.ok, false);
    assert.equal(qRes.errors.some((e) => /query strings or fragments/.test(e)), true);

    const hRes = runPreflight({
      argv: ['--env', 'staging', '--project', 'lifecare-stg-test'],
      env: {
        ...validEnv('lifecare-stg-test'),
        VITE_API_BASE_URL: 'https://api.stg-lifecare.app/api#frag',
      },
      _internalSkipBundleScan: true,
    });
    assert.equal(hRes.ok, false);
    assert.equal(hRes.errors.some((e) => /query strings or fragments/.test(e)), true);

    const emptySegRes = runPreflight({
      argv: ['--env', 'staging', '--project', 'lifecare-stg-test'],
      env: {
        ...validEnv('lifecare-stg-test'),
        ALLOWED_ORIGINS: 'https://a-lifecare.app,,https://b-lifecare.app',
      },
      _internalSkipBundleScan: true,
    });
    assert.equal(emptySegRes.ok, false);
    assert.equal(emptySegRes.errors.some((e) => /empty entries/.test(e)), true);
  });

  it('F-3: rejects canonical IPv4-mapped IPv6 loopback/unspecified hosts and non-boolean REQUIRE_* values', () => {
    for (const host of ['[::ffff:7f00:1]', '[::ffff:7f00:2]', '[::ffff:0:0]']) {
      const res = runPreflight({
        argv: ['--env', 'staging', '--project', 'lifecare-stg-test'],
        env: {
          ...validEnv('lifecare-stg-test'),
          ALLOWED_ORIGINS: `https://${host}`,
        },
        _internalSkipBundleScan: true,
      });
      assert.equal(res.ok, false, `Expected rejection for ${host}`);
      assert.equal(
        res.errors.some((e) => /loopback or unspecified/.test(e)),
        true,
        `Expected loopback/unspecified error for ${host}, got ${JSON.stringify(res.errors)}`,
      );
    }

    for (const badBool of ['FALSE', '0', 'TRUE', 'yes']) {
      const res = runPreflight({
        argv: ['--env', 'staging', '--project', 'lifecare-stg-test'],
        env: {
          ...validEnv('lifecare-stg-test'),
          REQUIRE_APP_CHECK: badBool,
          REQUIRE_EMAIL_VERIFICATION: badBool,
        },
        _internalSkipBundleScan: true,
      });
      assert.equal(res.ok, false, `Expected rejection for REQUIRE_*=${badBool}`);
      assert.equal(res.errors.some((e) => /REQUIRE_APP_CHECK must be explicitly "true"/.test(e)), true);
      assert.equal(res.errors.some((e) => /REQUIRE_EMAIL_VERIFICATION must be explicitly "true"/.test(e)), true);
      assert.equal(res.errors.join('\n').includes(badBool), false);
    }

    const dir = makeTempProject({
      firebaseRc: { projects: { default: PRODUCTION_PROJECT_ID, staging: 'lifecare-stg-test' } },
      functionsEnv: 'ALLOWED_ORIGINS=https://app-lifecare-stg-test.web.app\nREQUIRE_APP_CHECK=FALSE\n',
    });
    try {
      const fileBoolRes = runPreflight({
        argv: ['--env', 'staging', '--project', 'lifecare-stg-test'],
        env: validEnv('lifecare-stg-test'),
        rootDir: dir,
        _internalSkipBundleScan: true,
      });
      assert.equal(fileBoolRes.ok, false);
      assert.equal(
        fileBoolRes.errors.some((e) => /REQUIRE_APP_CHECK in functions\/\.env.*must be explicitly "true"/.test(e)),
        true,
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('M-1: rejects .firebaserc staging alias mismatch', () => {
    const dir = makeTempProject({
      firebaseRc: { projects: { default: PRODUCTION_PROJECT_ID, staging: 'different-staging-id' } },
    });
    try {
      const res = runPreflight({
        argv: ['--env', 'staging', '--project', 'lifecare-stg-test'],
        env: validEnv('lifecare-stg-test'),
        rootDir: dir,
        _internalSkipBundleScan: true,
      });
      assert.equal(res.ok, false);
      assert.equal(res.errors.some((e) => /does not match --project/.test(e)), true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('L-6: inspects functions/.env.<projectId> safely, rejects conflicts and disabled flags, and never leaks values', () => {
    const secretMarker = 'DO-NOT-PRINT-ORIGIN-SECRET-999';
    const dir = makeTempProject({
      firebaseRc: { projects: { default: PRODUCTION_PROJECT_ID, staging: 'lifecare-stg-test' } },
      functionsEnv: [
        `ALLOWED_ORIGINS=https://${secretMarker}.invalid-host.app`,
        'REQUIRE_APP_CHECK=false',
      ].join('\n'),
    });
    try {
      const res = runPreflight({
        argv: ['--env', 'staging', '--project', 'lifecare-stg-test'],
        env: validEnv('lifecare-stg-test'),
        rootDir: dir,
        _internalSkipBundleScan: true,
      });
      assert.equal(res.ok, false);
      assert.equal(res.errors.some((e) => /Conflicting configuration for ALLOWED_ORIGINS/.test(e)), true);
      assert.equal(res.errors.some((e) => /REQUIRE_APP_CHECK=false in functions\/\.env/.test(e)), true);
      assert.equal(res.errors.join('\n').includes(secretMarker), false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('P7-3B: rejects production project number, App ID, Auth domain, Storage bucket, API URL, and ALLOWED_ORIGINS in staging', () => {
    const dir = makeTempProject({
      firebaseRc: { projects: { default: PRODUCTION_PROJECT_ID, staging: 'lifecare-stg-test' } },
      functionsEnv: [
        'ALLOWED_ORIGINS=https://app-lifecare-stg-test.web.app',
        'REQUIRE_APP_CHECK=true',
        'REQUIRE_EMAIL_VERIFICATION=true',
      ].join('\n'),
    });
    try {
      const cases = [
        ['VITE_FIREBASE_MESSAGING_SENDER_ID', PRODUCTION_PROJECT_NUMBER, /production project number/],
        ['VITE_FIREBASE_APP_ID', `1:${PRODUCTION_PROJECT_NUMBER}:web:a028710bd01f8b70685e25`, /production project number|production Firebase project/],
        ['VITE_FIREBASE_AUTH_DOMAIN', `${PRODUCTION_PROJECT_ID}.firebaseapp.com`, /production project ID|does not match the target project/],
        ['VITE_FIREBASE_STORAGE_BUCKET', `${PRODUCTION_PROJECT_ID}.firebasestorage.app`, /production project ID|does not match the target project/],
        ['VITE_API_BASE_URL', `https://asia-south1-${PRODUCTION_PROJECT_ID}.cloudfunctions.net/api`, /production project ID|does not match --project/],
        ['VITE_API_BASE_URL', 'https://us-central1-lifecare-stg-test.cloudfunctions.net/api', /region must be "asia-south1"/],
        ['ALLOWED_ORIGINS', `https://${PRODUCTION_PROJECT_ID}.web.app`, /production project ID/],
      ];
      for (const [key, value, pattern] of cases) {
        const res = runPreflight({
          argv: ['--env', 'staging', '--project', 'lifecare-stg-test'],
          env: {
            ...validEnv('lifecare-stg-test'),
            [key]: value,
          },
          rootDir: dir,
          _internalSkipBundleScan: true,
        });
        assert.equal(res.ok, false, `Expected staging rejection for ${key}=${value}`);
        assert.equal(
          res.errors.some((e) => pattern.test(e)),
          true,
          `Expected ${pattern} for ${key}, got ${JSON.stringify(res.errors)}`,
        );
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('P7-3C E1–E4: rejects trailing-dot hostnames, opaque *.a.run.app URLs, and enforces deterministic regional Cloud Run URLs', () => {
    const dir = makeTempProject({
      firebaseRc: { projects: { default: PRODUCTION_PROJECT_ID, staging: 'lifecare-stg-test' } },
      functionsEnv: 'ALLOWED_ORIGINS=https://app-lifecare-stg-test.web.app\nREQUIRE_APP_CHECK=true\nREQUIRE_EMAIL_VERIFICATION=true\n',
    });
    try {
      // E1: trailing dot on Auth domain
      const e1 = runPreflight({
        argv: ['--env', 'staging', '--project', 'lifecare-stg-test'],
        env: { ...validEnv('lifecare-stg-test'), VITE_FIREBASE_AUTH_DOMAIN: 'other-proj.firebaseapp.com.' },
        rootDir: dir,
        _internalSkipBundleScan: true,
      });
      assert.equal(e1.ok, false);
      assert.equal(e1.errors.some((e) => /trailing, or consecutive dots/.test(e)), true);

      // E2: trailing dot on Storage bucket
      const e2 = runPreflight({
        argv: ['--env', 'staging', '--project', 'lifecare-stg-test'],
        env: { ...validEnv('lifecare-stg-test'), VITE_FIREBASE_STORAGE_BUCKET: 'other-proj.firebasestorage.app.' },
        rootDir: dir,
        _internalSkipBundleScan: true,
      });
      assert.equal(e2.ok, false);
      assert.equal(e2.errors.some((e) => /trailing, or consecutive dots/.test(e)), true);

      // E3: trailing dot on Cloud Functions URL
      const e3 = runPreflight({
        argv: ['--env', 'staging', '--project', 'lifecare-stg-test'],
        env: { ...validEnv('lifecare-stg-test'), VITE_API_BASE_URL: 'https://asia-south1-other-proj.cloudfunctions.net./api' },
        rootDir: dir,
        _internalSkipBundleScan: true,
      });
      assert.equal(e3.ok, false);
      assert.equal(e3.errors.some((e) => /trailing, or consecutive dots/.test(e)), true);

      // E4: opaque Cloud Run *.a.run.app URL rejected
      const e4 = runPreflight({
        argv: ['--env', 'staging', '--project', 'lifecare-stg-test'],
        env: { ...validEnv('lifecare-stg-test'), VITE_API_BASE_URL: 'https://api-xyz-uc.a.run.app/api' },
        rootDir: dir,
        _internalSkipBundleScan: true,
      });
      assert.equal(e4.ok, false);
      assert.equal(e4.errors.some((e) => /Cloud Run \*\.run\.app URL cannot be verified/.test(e)), true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }

    // Deterministic regional Cloud Run URL: matching passes, prod/wrong-region fails
    const runDir = makeTempProject({
      firebaseRc: { projects: { default: PRODUCTION_PROJECT_ID, staging: 'lifecare-stg-test' } },
      cspConnectSrc: `'self' https://api-123456789012.asia-south1.run.app`,
      functionsEnv: 'ALLOWED_ORIGINS=https://app-lifecare-stg-test.web.app\nREQUIRE_APP_CHECK=true\nREQUIRE_EMAIL_VERIFICATION=true\n',
    });
    try {
      const okRun = runPreflight({
        argv: ['--env', 'staging', '--project', 'lifecare-stg-test'],
        env: {
          ...validEnv('lifecare-stg-test', '123456789012'),
          VITE_API_BASE_URL: 'https://api-123456789012.asia-south1.run.app/api',
        },
        rootDir: runDir,
        _internalSkipBundleScan: true,
      });
      assert.equal(okRun.ok, true, JSON.stringify(okRun.errors));

      const badRun = runPreflight({
        argv: ['--env', 'staging', '--project', 'lifecare-stg-test'],
        env: {
          ...validEnv('lifecare-stg-test', '123456789012'),
          VITE_API_BASE_URL: `https://api-${PRODUCTION_PROJECT_NUMBER}.us-central1.run.app/api`,
        },
        rootDir: runDir,
        _internalSkipBundleScan: true,
      });
      assert.equal(badRun.ok, false);
      assert.equal(badRun.errors.some((e) => /Cloud Run region must be "asia-south1"/.test(e)), true);
      assert.equal(badRun.errors.some((e) => /Cloud Run URL belongs to the production project number/.test(e)), true);
    } finally {
      fs.rmSync(runDir, { recursive: true, force: true });
    }
  });

  it('P7-3C E8–E10 & E21: enforces strict per-route Hosting CSP, rejects HTTP/missing CSP/missing connect-src, and supports ports & trailing slash', () => {
    // E8: extra http:// origin rejected
    const e8Dir = makeTempProject({
      firebaseRc: { projects: { default: PRODUCTION_PROJECT_ID, staging: 'lifecare-stg-test' } },
      cspConnectSrc: `'self' http://insecure.app https://asia-south1-lifecare-stg-test.cloudfunctions.net`,
      functionsEnv: 'ALLOWED_ORIGINS=https://app-lifecare-stg-test.web.app\nREQUIRE_APP_CHECK=true\nREQUIRE_EMAIL_VERIFICATION=true\n',
    });
    try {
      const e8 = runPreflight({
        argv: ['--env', 'staging', '--project', 'lifecare-stg-test'],
        env: validEnv('lifecare-stg-test'),
        rootDir: e8Dir,
        _internalSkipBundleScan: true,
      });
      assert.equal(e8.ok, false);
      assert.equal(e8.errors.some((e) => /must use https:\/\/ origins only/.test(e)), true);
    } finally {
      fs.rmSync(e8Dir, { recursive: true, force: true });
    }

    // E9: missing CSP header entirely rejected
    const e9Dir = makeTempProject({
      firebaseRc: { projects: { default: PRODUCTION_PROJECT_ID, staging: 'lifecare-stg-test' } },
      noCsp: true,
      functionsEnv: 'ALLOWED_ORIGINS=https://app-lifecare-stg-test.web.app\nREQUIRE_APP_CHECK=true\nREQUIRE_EMAIL_VERIFICATION=true\n',
    });
    try {
      const e9 = runPreflight({
        argv: ['--env', 'staging', '--project', 'lifecare-stg-test'],
        env: validEnv('lifecare-stg-test'),
        rootDir: e9Dir,
        _internalSkipBundleScan: true,
      });
      assert.equal(e9.ok, false);
      assert.equal(e9.errors.some((e) => /must define a Content-Security-Policy header/.test(e)), true);
    } finally {
      fs.rmSync(e9Dir, { recursive: true, force: true });
    }

    // E10: connect-src present only on /assets/** must NOT satisfy ** SPA route
    const e10Dir = makeTempProject({
      firebaseRc: { projects: { default: PRODUCTION_PROJECT_ID, staging: 'lifecare-stg-test' } },
      headerGroups: [
        { source: '**', headers: [{ key: 'Content-Security-Policy', value: "default-src 'self'; connect-src 'self'" }] },
        { source: '/assets/**', headers: [{ key: 'Content-Security-Policy', value: "connect-src 'self' https://asia-south1-lifecare-stg-test.cloudfunctions.net" }] },
      ],
      functionsEnv: 'ALLOWED_ORIGINS=https://app-lifecare-stg-test.web.app\nREQUIRE_APP_CHECK=true\nREQUIRE_EMAIL_VERIFICATION=true\n',
    });
    try {
      const e10 = runPreflight({
        argv: ['--env', 'staging', '--project', 'lifecare-stg-test'],
        env: validEnv('lifecare-stg-test'),
        rootDir: e10Dir,
        _internalSkipBundleScan: true,
      });
      assert.equal(e10.ok, false);
      assert.equal(e10.errors.some((e) => /for "\*\*" does not explicitly allow/.test(e)), true);
    } finally {
      fs.rmSync(e10Dir, { recursive: true, force: true });
    }

    // E21: default-src only without connect-src rejected
    const e21Dir = makeTempProject({
      firebaseRc: { projects: { default: PRODUCTION_PROJECT_ID, staging: 'lifecare-stg-test' } },
      csp: "default-src 'self'",
      functionsEnv: 'ALLOWED_ORIGINS=https://app-lifecare-stg-test.web.app\nREQUIRE_APP_CHECK=true\nREQUIRE_EMAIL_VERIFICATION=true\n',
    });
    try {
      const e21 = runPreflight({
        argv: ['--env', 'staging', '--project', 'lifecare-stg-test'],
        env: validEnv('lifecare-stg-test'),
        rootDir: e21Dir,
        _internalSkipBundleScan: true,
      });
      assert.equal(e21.ok, false);
      assert.equal(e21.errors.some((e) => /missing a connect-src directive/.test(e)), true);
    } finally {
      fs.rmSync(e21Dir, { recursive: true, force: true });
    }

    // Legitimate trailing slash and explicit HTTPS port allowed; path-scoped /api rejected
    const slashPortDir = makeTempProject({
      firebaseRc: { projects: { default: PRODUCTION_PROJECT_ID, staging: 'lifecare-stg-test' } },
      cspConnectSrc: `'self' https://asia-south1-lifecare-stg-test.cloudfunctions.net:8443/`,
      functionsEnv: 'ALLOWED_ORIGINS=https://app-lifecare-stg-test.web.app\nREQUIRE_APP_CHECK=true\nREQUIRE_EMAIL_VERIFICATION=true\n',
    });
    try {
      const okSlashPort = runPreflight({
        argv: ['--env', 'staging', '--project', 'lifecare-stg-test'],
        env: {
          ...validEnv('lifecare-stg-test'),
          VITE_API_BASE_URL: 'https://asia-south1-lifecare-stg-test.cloudfunctions.net:8443/api/',
        },
        rootDir: slashPortDir,
        _internalSkipBundleScan: true,
      });
      assert.equal(okSlashPort.ok, true, JSON.stringify(okSlashPort.errors));
    } finally {
      fs.rmSync(slashPortDir, { recursive: true, force: true });
    }

    const pathTokenDir = makeTempProject({
      firebaseRc: { projects: { default: PRODUCTION_PROJECT_ID, staging: 'lifecare-stg-test' } },
      cspConnectSrc: `'self' https://asia-south1-lifecare-stg-test.cloudfunctions.net/api`,
      functionsEnv: 'ALLOWED_ORIGINS=https://app-lifecare-stg-test.web.app\nREQUIRE_APP_CHECK=true\nREQUIRE_EMAIL_VERIFICATION=true\n',
    });
    try {
      const badPathToken = runPreflight({
        argv: ['--env', 'staging', '--project', 'lifecare-stg-test'],
        env: validEnv('lifecare-stg-test'),
        rootDir: pathTokenDir,
        _internalSkipBundleScan: true,
      });
      assert.equal(badPathToken.ok, false);
      assert.equal(badPathToken.errors.some((e) => /does not explicitly allow/.test(e)), true);
    } finally {
      fs.rmSync(pathTokenDir, { recursive: true, force: true });
    }
  });

  it('P7-3B / P7-3C E14 & E22: rejects missing staging alias, unscoped/.env.local/alias env files, demo-* IDs, missing REQUIRE_*, and AIza/PEM secrets', () => {
    const noAliasDir = makeTempProject({
      firebaseRc: { projects: { default: PRODUCTION_PROJECT_ID } },
      functionsEnv: 'ALLOWED_ORIGINS=https://app-lifecare-stg-test.web.app\nREQUIRE_APP_CHECK=true\nREQUIRE_EMAIL_VERIFICATION=true\n',
    });
    try {
      const res = runPreflight({
        argv: ['--env', 'staging', '--project', 'lifecare-stg-test'],
        env: validEnv('lifecare-stg-test'),
        rootDir: noAliasDir,
        _internalSkipBundleScan: true,
      });
      assert.equal(res.ok, false);
      assert.equal(res.errors.some((e) => /Missing "staging" alias in \.firebaserc/.test(e)), true);
    } finally {
      fs.rmSync(noAliasDir, { recursive: true, force: true });
    }

    const secretVal = 'SYNTHETIC-LEAK-CHECK-XYZ123';
    const googleKey = syntheticGoogleApiKey();
    const envIsoDir = makeTempProject({
      firebaseRc: { projects: { default: PRODUCTION_PROJECT_ID, staging: 'lifecare-stg-test' } },
      extraFiles: {
        'functions/.env': 'ALLOWED_ORIGINS=https://app-lifecare-stg-test.web.app\n',
        'functions/.env.local': 'REQUIRE_APP_CHECK=false\n',
        'functions/.env.staging': 'REQUIRE_EMAIL_VERIFICATION=false\n',
        'frontend/.env.local': 'VITE_UNUSED=1\n',
      },
      functionsEnv: [
        'ALLOWED_ORIGINS=https://app-lifecare-stg-test.web.app',
        'REQUIRE_APP_CHECK=true',
        'REQUIRE_EMAIL_VERIFICATION=true',
        `CUSTOM_PROD_LEAK=${PRODUCTION_PROJECT_ID}-${secretVal}`,
        `BAD_KEY=${syntheticPemHeader()}${secretVal}`,
        `EXTRA_KEY=${googleKey}`,
      ].join('\n'),
    });
    try {
      const res = runPreflight({
        argv: ['--env', 'staging', '--project', 'lifecare-stg-test'],
        env: validEnv('lifecare-stg-test'),
        rootDir: envIsoDir,
        _internalSkipBundleScan: true,
      });
      assert.equal(res.ok, false);
      assert.equal(res.errors.some((e) => /Unscoped functions\/\.env detected/.test(e)), true);
      assert.equal(res.errors.some((e) => /functions\/\.env\.local/.test(e)), true);
      assert.equal(res.errors.some((e) => /functions\/\.env\.staging/.test(e)), true);
      assert.equal(res.errors.some((e) => /CUSTOM_PROD_LEAK.*production project ID/.test(e)), true);
      assert.equal(res.errors.some((e) => /PRIVATE_KEY_HEADER.*BAD_KEY/.test(e)), true);
      assert.equal(res.errors.some((e) => /GOOGLE_API_KEY.*EXTRA_KEY/.test(e)), true);
      assert.equal(res.warnings.some((w) => /frontend\/\.env\.local/.test(w)), true);
      assert.equal(res.errors.join('\n').includes(secretVal), false);
      assert.equal(res.errors.join('\n').includes(googleKey), false);
    } finally {
      fs.rmSync(envIsoDir, { recursive: true, force: true });
    }

    const demoDir = makeTempProject({
      firebaseRc: { projects: { default: PRODUCTION_PROJECT_ID, staging: 'demo-lifecare-ci' } },
    });
    try {
      const res = runPreflight({
        argv: ['--env', 'staging', '--project', 'demo-lifecare-ci'],
        env: validEnv('demo-lifecare-ci'),
        rootDir: demoDir,
        _internalSkipBundleScan: true,
      });
      assert.equal(res.ok, false);
      assert.equal(res.errors.some((e) => /demo-/.test(e)), true);
    } finally {
      fs.rmSync(demoDir, { recursive: true, force: true });
    }

    const missingFlagDir = makeTempProject({
      firebaseRc: { projects: { default: PRODUCTION_PROJECT_ID, staging: 'lifecare-stg-test' } },
      functionsEnv: 'ALLOWED_ORIGINS=https://app-lifecare-stg-test.web.app\n',
    });
    try {
      const envWithoutFlags = { ...validEnv('lifecare-stg-test') };
      delete envWithoutFlags.REQUIRE_APP_CHECK;
      delete envWithoutFlags.REQUIRE_EMAIL_VERIFICATION;
      const res = runPreflight({
        argv: ['--env', 'staging', '--project', 'lifecare-stg-test'],
        env: envWithoutFlags,
        rootDir: missingFlagDir,
        _internalSkipBundleScan: true,
      });
      assert.equal(res.ok, false);
      assert.equal(res.errors.some((e) => /Missing explicit REQUIRE_APP_CHECK=true/.test(e)), true);
      assert.equal(res.errors.some((e) => /Missing explicit REQUIRE_EMAIL_VERIFICATION=true/.test(e)), true);
    } finally {
      fs.rmSync(missingFlagDir, { recursive: true, force: true });
    }
  });

  it('P7-3B / P7-3C E16 & E24: enforces CSP wildcard/prod rejection and validates GOOGLE_APPLICATION_CREDENTIALS paths & JSON structure', () => {
    const prodCspDir = makeTempProject({
      firebaseRc: { projects: { default: PRODUCTION_PROJECT_ID, staging: 'lifecare-stg-test' } },
      cspConnectSrc: `'self' https://asia-south1-${PRODUCTION_PROJECT_ID}.cloudfunctions.net`,
      functionsEnv: 'ALLOWED_ORIGINS=https://app-lifecare-stg-test.web.app\nREQUIRE_APP_CHECK=true\nREQUIRE_EMAIL_VERIFICATION=true\n',
    });
    const fakeCredDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lifecare-cred-'));
    const prodCredFile = path.join(fakeCredDir, 'prod-cred.json');
    const missingProjCred = path.join(fakeCredDir, 'no-proj.json');
    const validStgCred = path.join(fakeCredDir, 'stg-cred.json');
    fs.writeFileSync(
      prodCredFile,
      JSON.stringify({
        type: 'service_account',
        project_id: PRODUCTION_PROJECT_ID,
        client_email: `lifecare-sa@${PRODUCTION_PROJECT_ID}.iam.gserviceaccount.com`,
        private_key: getEphemeralTestPem(),
      }),
    );
    fs.writeFileSync(missingProjCred, JSON.stringify({ type: 'service_account' }));
    fs.writeFileSync(
      validStgCred,
      JSON.stringify({
        type: 'service_account',
        project_id: 'lifecare-stg-test',
        client_email: 'lifecare-sa@lifecare-stg-test.iam.gserviceaccount.com',
        private_key: getEphemeralTestPem(),
      }),
    );
    try {
      const res = runPreflight({
        argv: ['--env', 'staging', '--project', 'lifecare-stg-test'],
        env: {
          ...validEnv('lifecare-stg-test'),
          GOOGLE_APPLICATION_CREDENTIALS: prodCredFile,
        },
        rootDir: prodCspDir,
        _internalSkipBundleScan: true,
      });
      assert.equal(res.ok, false);
      assert.equal(res.errors.some((e) => /must not permit production API origins/.test(e)), true);
      assert.equal(res.errors.some((e) => /does not explicitly allow/.test(e)), true);
      assert.equal(res.errors.some((e) => /GOOGLE_APPLICATION_CREDENTIALS references the production project/.test(e)), true);
      assert.equal(res.errors.some((e) => /client_email references the production project/.test(e)), true);
      assert.equal(res.errors.join('\n').includes('SYNTHETIC'), false);

      // E16: nonexistent credential file rejected
      const e16 = runPreflight({
        argv: ['--env', 'staging', '--project', 'lifecare-stg-test'],
        env: {
          ...validEnv('lifecare-stg-test'),
          GOOGLE_APPLICATION_CREDENTIALS: path.join(fakeCredDir, 'does-not-exist.json'),
        },
        rootDir: prodCspDir,
        _internalSkipBundleScan: true,
      });
      assert.equal(e16.ok, false);
      assert.equal(e16.errors.some((e) => /nonexistent file/.test(e)), true);

      // E24: missing project_id / client_email / private_key rejected
      const e24 = runPreflight({
        argv: ['--env', 'staging', '--project', 'lifecare-stg-test'],
        env: {
          ...validEnv('lifecare-stg-test'),
          GOOGLE_APPLICATION_CREDENTIALS: missingProjCred,
        },
        rootDir: prodCspDir,
        _internalSkipBundleScan: true,
      });
      assert.equal(e24.ok, false);
      assert.equal(e24.errors.some((e) => /missing required project_id/.test(e)), true);
      assert.equal(e24.errors.some((e) => /missing a valid client_email/.test(e)), true);
      assert.equal(e24.errors.some((e) => /missing a valid private_key/.test(e)), true);

      // REQUIRE_GOOGLE_APPLICATION_CREDENTIALS=true without path rejected
      const reqGac = runPreflight({
        argv: ['--env', 'staging', '--project', 'lifecare-stg-test'],
        env: {
          ...validEnv('lifecare-stg-test'),
          REQUIRE_GOOGLE_APPLICATION_CREDENTIALS: 'true',
        },
        rootDir: prodCspDir,
        _internalSkipBundleScan: true,
      });
      assert.equal(reqGac.ok, false);
      assert.equal(reqGac.errors.some((e) => /GOOGLE_APPLICATION_CREDENTIALS is required/.test(e)), true);
    } finally {
      fs.rmSync(prodCspDir, { recursive: true, force: true });
      fs.rmSync(fakeCredDir, { recursive: true, force: true });
    }

    const okGacDir = makeTempProject({
      firebaseRc: { projects: { default: PRODUCTION_PROJECT_ID, staging: 'lifecare-stg-test' } },
      functionsEnv: 'ALLOWED_ORIGINS=https://app-lifecare-stg-test.web.app\nREQUIRE_APP_CHECK=true\nREQUIRE_EMAIL_VERIFICATION=true\n',
    });
    const okCredDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lifecare-okcred-'));
    const okCredFile = path.join(okCredDir, 'ok.json');
    fs.writeFileSync(
      okCredFile,
      JSON.stringify({
        type: 'service_account',
        project_id: 'lifecare-stg-test',
        client_email: 'lifecare-sa@lifecare-stg-test.iam.gserviceaccount.com',
        private_key: getEphemeralTestPem(),
      }),
    );
    try {
      const okGac = runPreflight({
        argv: ['--env', 'staging', '--project', 'lifecare-stg-test'],
        env: {
          ...validEnv('lifecare-stg-test'),
          GOOGLE_APPLICATION_CREDENTIALS: okCredFile,
        },
        rootDir: okGacDir,
        _internalSkipBundleScan: true,
      });
      assert.equal(okGac.ok, true, JSON.stringify(okGac.errors));
    } finally {
      fs.rmSync(okGacDir, { recursive: true, force: true });
      fs.rmSync(okCredDir, { recursive: true, force: true });
    }

    const wildcardCspDir = makeTempProject({
      firebaseRc: { projects: { default: PRODUCTION_PROJECT_ID, staging: 'lifecare-stg-test' } },
      cspConnectSrc: `'self' https://*.cloudfunctions.net`,
      functionsEnv: 'ALLOWED_ORIGINS=https://app-lifecare-stg-test.web.app\nREQUIRE_APP_CHECK=true\nREQUIRE_EMAIL_VERIFICATION=true\n',
    });
    try {
      const res = runPreflight({
        argv: ['--env', 'staging', '--project', 'lifecare-stg-test'],
        env: validEnv('lifecare-stg-test'),
        rootDir: wildcardCspDir,
        _internalSkipBundleScan: true,
      });
      assert.equal(res.ok, false);
      assert.equal(res.errors.some((e) => /must not use wildcard origins/.test(e)), true);
    } finally {
      fs.rmSync(wildcardCspDir, { recursive: true, force: true });
    }
  });

  it('P7-3D Task 1: rejects arbitrary Auth/Storage hostnames while allowing approved Firebase hostnames and explicit custom Auth opt-in', () => {
    const stgDir = makeTempProject({
      firebaseRc: { projects: { default: PRODUCTION_PROJECT_ID, staging: 'lifecare-stg-test' } },
      functionsEnv: 'ALLOWED_ORIGINS=https://app-lifecare-stg-test.web.app\nREQUIRE_APP_CHECK=true\nREQUIRE_EMAIL_VERIFICATION=true\n',
    });
    const prodDir = makeTempProject({
      projectId: PRODUCTION_PROJECT_ID,
      firebaseRc: { projects: { default: PRODUCTION_PROJECT_ID } },
      functionsEnv: `ALLOWED_ORIGINS=https://app-${PRODUCTION_PROJECT_ID}.web.app\nREQUIRE_APP_CHECK=true\nREQUIRE_EMAIL_VERIFICATION=true\n`,
    });
    try {
      // Arbitrary Auth hostname rejected without explicit opt-in
      const arbAuth = runPreflight({
        argv: ['--env', 'staging', '--project', 'lifecare-stg-test'],
        env: { ...validEnv('lifecare-stg-test'), VITE_FIREBASE_AUTH_DOMAIN: 'auth.unrelated-domain.org' },
        rootDir: stgDir,
        _internalSkipBundleScan: true,
      });
      assert.equal(arbAuth.ok, false);
      assert.equal(arbAuth.errors.some((e) => /VITE_FIREBASE_AUTH_DOMAIN must match an approved Firebase hostname/.test(e)), true);

      // Arbitrary Storage bucket rejected unconditionally
      const arbBucket = runPreflight({
        argv: ['--env', 'staging', '--project', 'lifecare-stg-test'],
        env: { ...validEnv('lifecare-stg-test'), VITE_FIREBASE_STORAGE_BUCKET: 'unrelated-bucket.org' },
        rootDir: stgDir,
        _internalSkipBundleScan: true,
      });
      assert.equal(arbBucket.ok, false);
      assert.equal(arbBucket.errors.some((e) => /VITE_FIREBASE_STORAGE_BUCKET must match an approved Firebase hostname/.test(e)), true);

      // Explicit custom Auth domain opt-in passes cleanly with warning
      const customOk = runPreflight({
        argv: ['--env', 'staging', '--project', 'lifecare-stg-test'],
        env: {
          ...validEnv('lifecare-stg-test'),
          VITE_FIREBASE_AUTH_DOMAIN: 'auth.lifecare-portal.org',
          ALLOWED_CUSTOM_AUTH_DOMAIN: 'auth.lifecare-portal.org',
        },
        rootDir: stgDir,
        _internalSkipBundleScan: true,
      });
      assert.equal(customOk.ok, true, JSON.stringify(customOk.errors));
      assert.equal(customOk.warnings.some((w) => /ALLOWED_CUSTOM_AUTH_DOMAIN/.test(w)), true);

      // Mismatched custom Auth opt-in still rejected
      const customMismatch = runPreflight({
        argv: ['--env', 'staging', '--project', 'lifecare-stg-test'],
        env: {
          ...validEnv('lifecare-stg-test'),
          VITE_FIREBASE_AUTH_DOMAIN: 'evil.unrelated.org',
          ALLOWED_CUSTOM_AUTH_DOMAIN: 'auth.lifecare-portal.org',
        },
        rootDir: stgDir,
        _internalSkipBundleScan: true,
      });
      assert.equal(customMismatch.ok, false);

      // Valid staging & prod approved alternate suffixes (.web.app, .appspot.com) pass
      const stgAlt = runPreflight({
        argv: ['--env', 'staging', '--project', 'lifecare-stg-test'],
        env: {
          ...validEnv('lifecare-stg-test'),
          VITE_FIREBASE_AUTH_DOMAIN: 'lifecare-stg-test.web.app',
          VITE_FIREBASE_STORAGE_BUCKET: 'lifecare-stg-test.appspot.com',
        },
        rootDir: stgDir,
        _internalSkipBundleScan: true,
      });
      assert.equal(stgAlt.ok, true, JSON.stringify(stgAlt.errors));

      const prodAlt = runPreflight({
        argv: ['--env', 'production', '--project', PRODUCTION_PROJECT_ID],
        env: {
          ...validEnv(PRODUCTION_PROJECT_ID, PRODUCTION_PROJECT_NUMBER),
          VITE_FIREBASE_AUTH_DOMAIN: `${PRODUCTION_PROJECT_ID}.web.app`,
          VITE_FIREBASE_STORAGE_BUCKET: `${PRODUCTION_PROJECT_ID}.appspot.com`,
        },
        rootDir: prodDir,
        _internalSkipBundleScan: true,
      });
      assert.equal(prodAlt.ok, true, JSON.stringify(prodAlt.errors));
    } finally {
      fs.rmSync(stgDir, { recursive: true, force: true });
      fs.rmSync(prodDir, { recursive: true, force: true });
    }
  });

  it('P7-3D Tasks 2 & 3: validates GAC from process.env and functions/.env.<projectId>, detects conflicts, malformed SA emails, and incomplete PEM keys', () => {
    const credDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lifecare-p3d-cred-'));
    // Filename intentionally contains "serviceAccountKey" to prove paths are NOT misread as embedded secret values.
    const validFile = path.join(credDir, 'staging-serviceAccountKey.json');
    const altValidFile = path.join(credDir, 'other-staging-key.json');
    const badEmailFile = path.join(credDir, 'bad-email.json');
    const wrongProjEmailFile = path.join(credDir, 'wrong-proj-email.json');
    const incompletePemFile = path.join(credDir, 'incomplete-pem.json');
    const validPem = getEphemeralTestPem();
    const truncatedPem = `${syntheticPemHeader()}\nAAAA`;

    fs.writeFileSync(
      validFile,
      JSON.stringify({
        type: 'service_account',
        project_id: 'lifecare-stg-test',
        client_email: 'lifecare-sa@lifecare-stg-test.iam.gserviceaccount.com',
        private_key: validPem,
      }),
    );
    fs.writeFileSync(
      altValidFile,
      JSON.stringify({
        type: 'service_account',
        project_id: 'lifecare-stg-test',
        client_email: 'lifecare-sa@lifecare-stg-test.iam.gserviceaccount.com',
        private_key: validPem,
      }),
    );
    fs.writeFileSync(
      badEmailFile,
      JSON.stringify({
        type: 'service_account',
        project_id: 'lifecare-stg-test',
        client_email: 'operator@gmail.com',
        private_key: validPem,
      }),
    );
    fs.writeFileSync(
      wrongProjEmailFile,
      JSON.stringify({
        type: 'service_account',
        project_id: 'lifecare-stg-test',
        client_email: 'lifecare-sa@other-project.iam.gserviceaccount.com',
        private_key: validPem,
      }),
    );
    fs.writeFileSync(
      incompletePemFile,
      JSON.stringify({
        type: 'service_account',
        project_id: 'lifecare-stg-test',
        client_email: 'lifecare-sa@lifecare-stg-test.iam.gserviceaccount.com',
        private_key: truncatedPem,
      }),
    );

    const fileGacDir = makeTempProject({
      firebaseRc: { projects: { default: PRODUCTION_PROJECT_ID, staging: 'lifecare-stg-test' } },
      functionsEnv: [
        'ALLOWED_ORIGINS=https://app-lifecare-stg-test.web.app',
        'REQUIRE_APP_CHECK=true',
        'REQUIRE_EMAIL_VERIFICATION=true',
        `GOOGLE_APPLICATION_CREDENTIALS=${validFile}`,
      ].join('\n'),
    });
    const badFileGacDir = makeTempProject({
      firebaseRc: { projects: { default: PRODUCTION_PROJECT_ID, staging: 'lifecare-stg-test' } },
      functionsEnv: [
        'ALLOWED_ORIGINS=https://app-lifecare-stg-test.web.app',
        'REQUIRE_APP_CHECK=true',
        'REQUIRE_EMAIL_VERIFICATION=true',
        `GOOGLE_APPLICATION_CREDENTIALS=${path.join(credDir, 'missing-key.json')}`,
      ].join('\n'),
    });
    const baseDir = makeTempProject({
      firebaseRc: { projects: { default: PRODUCTION_PROJECT_ID, staging: 'lifecare-stg-test' } },
      functionsEnv: 'ALLOWED_ORIGINS=https://app-lifecare-stg-test.web.app\nREQUIRE_APP_CHECK=true\nREQUIRE_EMAIL_VERIFICATION=true\n',
    });

    try {
      // Valid GAC via process.env (filename contains "serviceAccountKey")
      const viaEnv = runPreflight({
        argv: ['--env', 'staging', '--project', 'lifecare-stg-test'],
        env: { ...validEnv('lifecare-stg-test'), GOOGLE_APPLICATION_CREDENTIALS: validFile },
        rootDir: baseDir,
        _internalSkipBundleScan: true,
      });
      assert.equal(viaEnv.ok, true, JSON.stringify(viaEnv.errors));

      // Valid GAC via functions/.env.<projectId> (path NOT misread as embedded secret)
      const viaFile = runPreflight({
        argv: ['--env', 'staging', '--project', 'lifecare-stg-test'],
        env: validEnv('lifecare-stg-test'),
        rootDir: fileGacDir,
        _internalSkipBundleScan: true,
      });
      assert.equal(viaFile.ok, true, JSON.stringify(viaFile.errors));

      // Nonexistent GAC via functions/.env.<projectId> rejected without leaking path
      const missingViaFile = runPreflight({
        argv: ['--env', 'staging', '--project', 'lifecare-stg-test'],
        env: validEnv('lifecare-stg-test'),
        rootDir: badFileGacDir,
        _internalSkipBundleScan: true,
      });
      assert.equal(missingViaFile.ok, false);
      assert.equal(missingViaFile.errors.some((e) => /nonexistent file/.test(e)), true);
      assert.equal(missingViaFile.errors.join('\n').includes('missing-key.json'), false);

      // Conflicting GAC paths between process.env and functions/.env.<projectId>
      const conflict = runPreflight({
        argv: ['--env', 'staging', '--project', 'lifecare-stg-test'],
        env: { ...validEnv('lifecare-stg-test'), GOOGLE_APPLICATION_CREDENTIALS: altValidFile },
        rootDir: fileGacDir,
        _internalSkipBundleScan: true,
      });
      assert.equal(conflict.ok, false);
      assert.equal(conflict.errors.some((e) => /Conflicting configuration for GOOGLE_APPLICATION_CREDENTIALS/.test(e)), true);
      assert.equal(conflict.errors.join('\n').includes('other-staging-key.json'), false);
      assert.equal(conflict.errors.join('\n').includes('staging-serviceAccountKey.json'), false);

      // Malformed service-account email
      const badEmail = runPreflight({
        argv: ['--env', 'staging', '--project', 'lifecare-stg-test'],
        env: { ...validEnv('lifecare-stg-test'), GOOGLE_APPLICATION_CREDENTIALS: badEmailFile },
        rootDir: baseDir,
        _internalSkipBundleScan: true,
      });
      assert.equal(badEmail.ok, false);
      assert.equal(badEmail.errors.some((e) => /not a valid GCP service-account email format/.test(e)), true);

      // Service-account email belonging to wrong project
      const wrongProjEmail = runPreflight({
        argv: ['--env', 'staging', '--project', 'lifecare-stg-test'],
        env: { ...validEnv('lifecare-stg-test'), GOOGLE_APPLICATION_CREDENTIALS: wrongProjEmailFile },
        rootDir: baseDir,
        _internalSkipBundleScan: true,
      });
      assert.equal(wrongProjEmail.ok, false);
      assert.equal(wrongProjEmail.errors.some((e) => /client_email project does not match/.test(e)), true);

      // Incomplete PEM key rejected without printing key content
      const badPem = runPreflight({
        argv: ['--env', 'staging', '--project', 'lifecare-stg-test'],
        env: { ...validEnv('lifecare-stg-test'), GOOGLE_APPLICATION_CREDENTIALS: incompletePemFile },
        rootDir: baseDir,
        _internalSkipBundleScan: true,
      });
      assert.equal(badPem.ok, false);
      assert.equal(badPem.errors.some((e) => /complete PEM block with matching BEGIN and END markers/.test(e)), true);
      assert.equal(badPem.errors.join('\n').includes('AAAA'), false);
    } finally {
      fs.rmSync(credDir, { recursive: true, force: true });
      fs.rmSync(fileGacDir, { recursive: true, force: true });
      fs.rmSync(badFileGacDir, { recursive: true, force: true });
      fs.rmSync(baseDir, { recursive: true, force: true });
    }
  });

  it('P7-3E Task 1: enforces case-insensitive Windows path normalization, separators, realpath/junction blocking, and POSIX case sensitivity', () => {
    // Pure cross-platform normalization tests (Windows drive casing, dir casing, mixed slashes, sibling dir)
    assert.equal(
      isPathInsideDir('c:\\USERS\\ASMIT\\LIFECARE\\keys\\sa.json', 'C:\\Users\\asmit\\LifeCare', { platform: 'win32' }),
      true,
    );
    assert.equal(
      isPathInsideDir('c:/users/asmit/lifecare/keys/sa.json', 'C:\\Users\\asmit\\LifeCare\\', { platform: 'win32' }),
      true,
    );
    assert.equal(
      isPathInsideDir('c:\\Users\\asmit\\LifeCare-keys\\sa.json', 'C:\\Users\\asmit\\LifeCare', { platform: 'win32' }),
      false,
    );
    assert.equal(
      normalizePathForCompare('C:/Users/Asmit/LifeCare//keys/', { platform: 'win32' }),
      'c:\\users\\asmit\\lifecare\\keys',
    );
    // POSIX stays case-sensitive
    assert.equal(
      isPathInsideDir('/tmp/lifecare/sa.json', '/tmp/LifeCare', { platform: 'linux' }),
      false,
    );
    assert.equal(
      isPathInsideDir('/tmp/LifeCare/sa.json', '/tmp/LifeCare/', { platform: 'linux' }),
      true,
    );

    const repoDir = makeTempProject({
      firebaseRc: { projects: { default: PRODUCTION_PROJECT_ID, staging: 'lifecare-stg-test' } },
      functionsEnv: 'ALLOWED_ORIGINS=https://app-lifecare-stg-test.web.app\nREQUIRE_APP_CHECK=true\nREQUIRE_EMAIL_VERIFICATION=true\n',
    });
    const extDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lifecare-ext-cred-'));
    const repoKeyDir = path.join(repoDir, 'localKeys');
    fs.mkdirSync(repoKeyDir, { recursive: true });
    const repoKeyFile = path.join(repoKeyDir, 'sa.json');
    const extKeyFile = path.join(extDir, 'ext-sa.json');
    const validSaPayload = JSON.stringify({
      type: 'service_account',
      project_id: 'lifecare-stg-test',
      client_email: 'lifecare-sa@lifecare-stg-test.iam.gserviceaccount.com',
      private_key: getEphemeralTestPem(),
    });
    fs.writeFileSync(repoKeyFile, validSaPayload);
    fs.writeFileSync(extKeyFile, validSaPayload);

    let junctionLinkDir = null;
    try {
      // Repository-local path with alternate casing/separators on Windows
      const mutatedLocalPath =
        process.platform === 'win32'
          ? repoKeyFile.replace(/^[A-Za-z]:/, (d) =>
              d[0] === d[0].toUpperCase() ? d.toLowerCase() : d.toUpperCase(),
            ).replace(/\\/g, '/').replace('localKeys', 'LOCALKEYS')
          : repoKeyFile;
      const localRes = runPreflight({
        argv: ['--env', 'staging', '--project', 'lifecare-stg-test'],
        env: { ...validEnv('lifecare-stg-test'), GOOGLE_APPLICATION_CREDENTIALS: mutatedLocalPath },
        rootDir: repoDir,
        _internalSkipBundleScan: true,
      });
      assert.equal(localRes.ok, false);
      assert.equal(localRes.errors.some((e) => /inside the repository directory/.test(e)), true);
      assert.equal(localRes.errors.join('\n').includes('localKeys'), false);
      assert.equal(localRes.errors.join('\n').includes('LOCALKEYS'), false);

      // Legitimate external credential path passes
      const extRes = runPreflight({
        argv: ['--env', 'staging', '--project', 'lifecare-stg-test'],
        env: { ...validEnv('lifecare-stg-test'), GOOGLE_APPLICATION_CREDENTIALS: extKeyFile },
        rootDir: repoDir,
        _internalSkipBundleScan: true,
      });
      assert.equal(extRes.ok, true, JSON.stringify(extRes.errors));

      // Nonexistent credential path fails without printing path
      const missingRes = runPreflight({
        argv: ['--env', 'staging', '--project', 'lifecare-stg-test'],
        env: {
          ...validEnv('lifecare-stg-test'),
          GOOGLE_APPLICATION_CREDENTIALS: path.join(extDir, 'does-not-exist-secret.json'),
        },
        rootDir: repoDir,
        _internalSkipBundleScan: true,
      });
      assert.equal(missingRes.ok, false);
      assert.equal(missingRes.errors.some((e) => /nonexistent file/.test(e)), true);
      assert.equal(missingRes.errors.join('\n').includes('does-not-exist-secret.json'), false);

      // Directory junction (Windows) or symlink (POSIX) outside repo pointing into repo
      junctionLinkDir = path.join(extDir, 'link-to-repo-keys');
      try {
        fs.symlinkSync(
          repoKeyDir,
          junctionLinkDir,
          process.platform === 'win32' ? 'junction' : 'dir',
        );
        const viaLinkFile = path.join(junctionLinkDir, 'sa.json');
        const linkRes = runPreflight({
          argv: ['--env', 'staging', '--project', 'lifecare-stg-test'],
          env: { ...validEnv('lifecare-stg-test'), GOOGLE_APPLICATION_CREDENTIALS: viaLinkFile },
          rootDir: repoDir,
          _internalSkipBundleScan: true,
        });
        assert.equal(linkRes.ok, false);
        assert.equal(linkRes.errors.some((e) => /inside the repository directory/.test(e)), true);
        assert.equal(linkRes.errors.join('\n').includes('link-to-repo-keys'), false);
      } catch (err) {
        if (err?.code !== 'EPERM') {
          throw err;
        }
      }
    } finally {
      if (junctionLinkDir && fs.existsSync(junctionLinkDir)) {
        fs.rmSync(junctionLinkDir, { recursive: true, force: true });
      }
      fs.rmSync(repoDir, { recursive: true, force: true });
      fs.rmSync(extDir, { recursive: true, force: true });
    }
  });

  it('P7-3E Task 2: requires explicit "**" CSP covering all SPA routes and independently validates stricter /index.html rules', () => {
    const baseRc = { projects: { default: PRODUCTION_PROJECT_ID, staging: 'lifecare-stg-test' } };
    const baseFnEnv = 'ALLOWED_ORIGINS=https://app-lifecare-stg-test.web.app\nREQUIRE_APP_CHECK=true\nREQUIRE_EMAIL_VERIFICATION=true\n';

    // Only /index.html CSP -> rejected (client-routed SPA paths uncovered)
    const indexOnlyDir = makeTempProject({
      firebaseRc: baseRc,
      functionsEnv: baseFnEnv,
      headerGroups: [
        {
          source: '/index.html',
          headers: [
            {
              key: 'Content-Security-Policy',
              value: "default-src 'self'; connect-src 'self' https://asia-south1-lifecare-stg-test.cloudfunctions.net",
            },
          ],
        },
      ],
    });
    // Only /assets/** CSP -> rejected
    const assetsOnlyDir = makeTempProject({
      firebaseRc: baseRc,
      functionsEnv: baseFnEnv,
      headerGroups: [
        {
          source: '/assets/**',
          headers: [
            {
              key: 'Content-Security-Policy',
              value: "default-src 'self'; connect-src 'self' https://asia-south1-lifecare-stg-test.cloudfunctions.net",
            },
          ],
        },
      ],
    });
    // Valid "**" + valid stricter /index.html -> pass
    const bothValidDir = makeTempProject({
      firebaseRc: baseRc,
      functionsEnv: baseFnEnv,
      headerGroups: [
        {
          source: '**',
          headers: [
            {
              key: 'Content-Security-Policy',
              value: "default-src 'self'; connect-src 'self' https://asia-south1-lifecare-stg-test.cloudfunctions.net",
            },
          ],
        },
        {
          source: '/index.html',
          headers: [
            {
              key: 'Content-Security-Policy',
              value: "default-src 'self'; object-src 'none'; connect-src 'self' https://asia-south1-lifecare-stg-test.cloudfunctions.net",
            },
          ],
        },
      ],
    });
    // Valid "**" + invalid /index.html (missing connect-src) -> rejected
    const indexMissingConnectDir = makeTempProject({
      firebaseRc: baseRc,
      functionsEnv: baseFnEnv,
      headerGroups: [
        {
          source: '**',
          headers: [
            {
              key: 'Content-Security-Policy',
              value: "default-src 'self'; connect-src 'self' https://asia-south1-lifecare-stg-test.cloudfunctions.net",
            },
          ],
        },
        {
          source: '/index.html',
          headers: [{ key: 'Content-Security-Policy', value: "default-src 'self'" }],
        },
      ],
    });
    // Wrong API origin in "**" -> rejected
    const wrongOriginDir = makeTempProject({
      firebaseRc: baseRc,
      functionsEnv: baseFnEnv,
      cspConnectSrc: `'self' https://asia-south1-different-proj.cloudfunctions.net`,
    });
    // Duplicate connect-src in "**" -> rejected
    const dupConnectDir = makeTempProject({
      firebaseRc: baseRc,
      functionsEnv: baseFnEnv,
      csp: "default-src 'self'; connect-src 'self'; connect-src https://asia-south1-lifecare-stg-test.cloudfunctions.net",
    });

    try {
      const rIndexOnly = runPreflight({
        argv: ['--env', 'staging', '--project', 'lifecare-stg-test'],
        env: validEnv('lifecare-stg-test'),
        rootDir: indexOnlyDir,
        _internalSkipBundleScan: true,
      });
      assert.equal(rIndexOnly.ok, false);
      assert.equal(rIndexOnly.errors.some((e) => /covering all SPA routes \("\*\*"\)/.test(e)), true);

      const rAssetsOnly = runPreflight({
        argv: ['--env', 'staging', '--project', 'lifecare-stg-test'],
        env: validEnv('lifecare-stg-test'),
        rootDir: assetsOnlyDir,
        _internalSkipBundleScan: true,
      });
      assert.equal(rAssetsOnly.ok, false);
      assert.equal(rAssetsOnly.errors.some((e) => /covering all SPA routes \("\*\*"\)/.test(e)), true);

      const rBothValid = runPreflight({
        argv: ['--env', 'staging', '--project', 'lifecare-stg-test'],
        env: validEnv('lifecare-stg-test'),
        rootDir: bothValidDir,
        _internalSkipBundleScan: true,
      });
      assert.equal(rBothValid.ok, true, JSON.stringify(rBothValid.errors));

      const rIndexBad = runPreflight({
        argv: ['--env', 'staging', '--project', 'lifecare-stg-test'],
        env: validEnv('lifecare-stg-test'),
        rootDir: indexMissingConnectDir,
        _internalSkipBundleScan: true,
      });
      assert.equal(rIndexBad.ok, false);
      assert.equal(rIndexBad.errors.some((e) => /for "\/index\.html" is missing a connect-src/.test(e)), true);

      const rWrongOrigin = runPreflight({
        argv: ['--env', 'staging', '--project', 'lifecare-stg-test'],
        env: validEnv('lifecare-stg-test'),
        rootDir: wrongOriginDir,
        _internalSkipBundleScan: true,
      });
      assert.equal(rWrongOrigin.ok, false);
      assert.equal(rWrongOrigin.errors.some((e) => /for "\*\*" does not explicitly allow/.test(e)), true);

      const rDupConnect = runPreflight({
        argv: ['--env', 'staging', '--project', 'lifecare-stg-test'],
        env: validEnv('lifecare-stg-test'),
        rootDir: dupConnectDir,
        _internalSkipBundleScan: true,
      });
      assert.equal(rDupConnect.ok, false);
      assert.equal(rDupConnect.errors.some((e) => /duplicate connect-src/.test(e)), true);
    } finally {
      for (const d of [
        indexOnlyDir,
        assetsOnlyDir,
        bothValidDir,
        indexMissingConnectDir,
        wrongOriginDir,
        dupConnectDir,
      ]) {
        fs.rmSync(d, { recursive: true, force: true });
      }
    }
  });

  it('P7-3E final review: fails closed on duplicate "**"/route CSP rules, ambiguous catch-all sources, and weaker route overrides', () => {
    const baseRc = { projects: { default: PRODUCTION_PROJECT_ID, staging: 'lifecare-stg-test' } };
    const baseFnEnv = 'ALLOWED_ORIGINS=https://app-lifecare-stg-test.web.app\nREQUIRE_APP_CHECK=true\nREQUIRE_EMAIL_VERIFICATION=true\n';
    const strictRootCsp =
      "default-src 'self'; script-src 'self' https://www.google.com; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' https://asia-south1-lifecare-stg-test.cloudfunctions.net; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'";

    const makeCase = (headerGroups) =>
      makeTempProject({ firebaseRc: baseRc, functionsEnv: baseFnEnv, headerGroups });

    const dirs = {
      dupRootGroups: makeCase([
        { source: '**', headers: [{ key: 'Content-Security-Policy', value: strictRootCsp }] },
        { source: '**', headers: [{ key: 'Content-Security-Policy', value: strictRootCsp }] },
      ]),
      dupRootSameGroup: makeCase([
        {
          source: '**',
          headers: [
            { key: 'Content-Security-Policy', value: strictRootCsp },
            { key: 'content-security-policy', value: strictRootCsp },
          ],
        },
      ]),
      dupIndex: makeCase([
        { source: '**', headers: [{ key: 'Content-Security-Policy', value: strictRootCsp }] },
        { source: '/index.html', headers: [{ key: 'Content-Security-Policy', value: strictRootCsp }] },
        { source: '/index.html', headers: [{ key: 'Content-Security-Policy', value: strictRootCsp }] },
      ]),
      altCatchAll: makeCase([
        { source: '**', headers: [{ key: 'Content-Security-Policy', value: strictRootCsp }] },
        { source: '/**', headers: [{ key: 'Content-Security-Policy', value: strictRootCsp }] },
      ]),
      emptyCsp: makeCase([
        { source: '**', headers: [{ key: 'Content-Security-Policy', value: '   ' }] },
      ]),
      subRouteNoConnect: makeCase([
        { source: '**', headers: [{ key: 'Content-Security-Policy', value: strictRootCsp }] },
        {
          source: '/dashboard/**',
          headers: [
            {
              key: 'Content-Security-Policy',
              value: "default-src 'self'; script-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'",
            },
          ],
        },
      ]),
      subRouteWrongApi: makeCase([
        { source: '**', headers: [{ key: 'Content-Security-Policy', value: strictRootCsp }] },
        {
          source: '/dashboard/**',
          headers: [
            {
              key: 'Content-Security-Policy',
              value: "default-src 'self'; script-src 'self'; connect-src 'self' https://asia-south1-other-proj.cloudfunctions.net; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'",
            },
          ],
        },
      ]),
      subRouteDropsDirectives: makeCase([
        { source: '**', headers: [{ key: 'Content-Security-Policy', value: strictRootCsp }] },
        {
          source: '/dashboard/**',
          headers: [
            {
              key: 'Content-Security-Policy',
              value: "default-src 'self'; script-src 'self'; connect-src 'self' https://asia-south1-lifecare-stg-test.cloudfunctions.net",
            },
          ],
        },
      ]),
      subRouteUnsafeDirectives: makeCase([
        { source: '**', headers: [{ key: 'Content-Security-Policy', value: strictRootCsp }] },
        {
          source: '/admin/**',
          headers: [
            {
              key: 'Content-Security-Policy',
              value: `default-src *; script-src 'self' 'unsafe-inline' 'unsafe-eval'; img-src 'self' http://insecure.img; frame-src https://${PRODUCTION_PROJECT_ID}.web.app; connect-src 'self' https://asia-south1-lifecare-stg-test.cloudfunctions.net; object-src 'self'; base-uri 'self'; form-action 'self'; frame-ancestors 'self'`,
            },
          ],
        },
      ]),
      validStrictSubRoute: makeCase([
        { source: '**', headers: [{ key: 'Content-Security-Policy', value: strictRootCsp }] },
        {
          source: '/dashboard/**',
          headers: [
            {
              key: 'Content-Security-Policy',
              value: "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self' https://asia-south1-lifecare-stg-test.cloudfunctions.net; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'",
            },
          ],
        },
      ]),
    };

    try {
      const run = (dir) =>
        runPreflight({
          argv: ['--env', 'staging', '--project', 'lifecare-stg-test'],
          env: validEnv('lifecare-stg-test'),
          rootDir: dir,
          _internalSkipBundleScan: true,
        });

      const rDupGroups = run(dirs.dupRootGroups);
      assert.equal(rDupGroups.ok, false);
      assert.equal(rDupGroups.errors.some((e) => /duplicate or ambiguous Content-Security-Policy headers for "\*\*"/.test(e)), true);

      const rDupSame = run(dirs.dupRootSameGroup);
      assert.equal(rDupSame.ok, false);
      assert.equal(rDupSame.errors.some((e) => /duplicate or ambiguous Content-Security-Policy headers for "\*\*"/.test(e)), true);

      const rDupIdx = run(dirs.dupIndex);
      assert.equal(rDupIdx.ok, false);
      assert.equal(rDupIdx.errors.some((e) => /duplicate or ambiguous Content-Security-Policy headers for "\/index\.html"/.test(e)), true);

      const rAltCatch = run(dirs.altCatchAll);
      assert.equal(rAltCatch.ok, false);
      assert.equal(rAltCatch.errors.some((e) => /ambiguous catch-all Content-Security-Policy route \("\/\*\*"\)/.test(e)), true);

      const rEmpty = run(dirs.emptyCsp);
      assert.equal(rEmpty.ok, false);
      assert.equal(rEmpty.errors.some((e) => /for "\*\*" must not be empty/.test(e)), true);

      const rNoConn = run(dirs.subRouteNoConnect);
      assert.equal(rNoConn.ok, false);
      assert.equal(rNoConn.errors.some((e) => /for "\/dashboard\/\*\*" is missing a connect-src/.test(e)), true);

      const rWrongApi = run(dirs.subRouteWrongApi);
      assert.equal(rWrongApi.ok, false);
      assert.equal(rWrongApi.errors.some((e) => /for "\/dashboard\/\*\*" does not explicitly allow/.test(e)), true);

      const rDrop = run(dirs.subRouteDropsDirectives);
      assert.equal(rDrop.ok, false);
      assert.equal(rDrop.errors.some((e) => /weakens "\*\*" by omitting the object-src/.test(e)), true);
      assert.equal(rDrop.errors.some((e) => /weakens "\*\*" by omitting the frame-ancestors/.test(e)), true);

      const rUnsafe = run(dirs.subRouteUnsafeDirectives);
      assert.equal(rUnsafe.ok, false);
      assert.equal(rUnsafe.errors.some((e) => /default-src \(\/admin\/\*\*\) must not use wildcard/.test(e)), true);
      assert.equal(rUnsafe.errors.some((e) => /script-src \(\/admin\/\*\*\) must not allow 'unsafe-inline'/.test(e)), true);
      assert.equal(rUnsafe.errors.some((e) => /script-src \(\/admin\/\*\*\) must not allow 'unsafe-eval'/.test(e)), true);
      assert.equal(rUnsafe.errors.some((e) => /img-src \(\/admin\/\*\*\) must use https:\/\/ origins only/.test(e)), true);
      assert.equal(rUnsafe.errors.some((e) => /frame-src \(\/admin\/\*\*\) must not permit production/.test(e)), true);
      assert.equal(rUnsafe.errors.some((e) => /object-src \(\/admin\/\*\*\) must be 'none'/.test(e)), true);
      assert.equal(rUnsafe.errors.some((e) => /frame-ancestors \(\/admin\/\*\*\) must be 'none'/.test(e)), true);

      const rValid = run(dirs.validStrictSubRoute);
      assert.equal(rValid.ok, true, JSON.stringify(rValid.errors));
    } finally {
      for (const d of Object.values(dirs)) {
        fs.rmSync(d, { recursive: true, force: true });
      }
    }
  });

  it('P8-3 / P8-6: enforces bidirectional staging/prod isolation, Hosting targets, prod project number, placeholders, indexes, and Functions config', () => {
    const makeTargetedProject = ({ rc, hostingArr, fnIgnore = ['node_modules', 'test', 'scripts'], fnIndexJs = null, indexes = null, fnEnv = '' }) => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lifecare-p8-'));
      fs.mkdirSync(path.join(dir, 'functions'), { recursive: true });
      fs.writeFileSync(
        path.join(dir, 'firebase.json'),
        JSON.stringify({
          firestore: { rules: 'firestore.rules', indexes: 'firestore.indexes.json' },
          functions: [{ source: 'functions', ignore: fnIgnore }],
          hosting: hostingArr,
        }),
      );
      fs.writeFileSync(
        path.join(dir, 'firestore.indexes.json'),
        JSON.stringify(
          indexes || {
            indexes: [
              {
                collectionGroup: 'auditLogs',
                queryScope: 'COLLECTION',
                fields: [
                  { fieldPath: 'eventType', order: 'ASCENDING' },
                  { fieldPath: 'timestamp', order: 'DESCENDING' },
                ],
              },
            ],
          },
        ),
      );
      fs.writeFileSync(path.join(dir, '.firebaserc'), JSON.stringify(rc));
      if (fnIndexJs !== null) {
        fs.writeFileSync(path.join(dir, 'functions', 'index.js'), fnIndexJs);
      }
      if (fnEnv) {
        const proj = fnEnv.proj;
        fs.writeFileSync(path.join(dir, 'functions', `.env.${proj}`), fnEnv.body);
      }
      return dir;
    };

    const stgId = 'lifecare-stg-iso';
    const validTargetsHosting = [
      {
        target: 'staging',
        public: 'frontend/dist',
        rewrites: [{ source: '**', destination: '/index.html' }],
        headers: [
          {
            source: '**',
            headers: [
              {
                key: 'Content-Security-Policy',
                value: `default-src 'self'; connect-src 'self' https://asia-south1-${stgId}.cloudfunctions.net`,
              },
            ],
          },
        ],
      },
      {
        target: 'production',
        public: 'frontend/dist',
        rewrites: [{ source: '**', destination: '/index.html' }],
        headers: [
          {
            source: '**',
            headers: [
              {
                key: 'Content-Security-Policy',
                value: `default-src 'self'; connect-src 'self' https://asia-south1-${PRODUCTION_PROJECT_ID}.cloudfunctions.net`,
              },
            ],
          },
        ],
      },
    ];

    const validTargetedRc = {
      projects: { production: PRODUCTION_PROJECT_ID, staging: stgId },
      targets: {
        [stgId]: { hosting: { staging: [stgId] } },
        [PRODUCTION_PROJECT_ID]: { hosting: { production: [PRODUCTION_PROJECT_ID] } },
      },
    };

    const dirs = [
      // 0: valid isolated staging + production targeted config
      makeTargetedProject({
        rc: validTargetedRc,
        hostingArr: validTargetsHosting,
        fnIndexJs: "exports.api = onRequest({ region: 'asia-south1', cors: false }, app);",
        fnEnv: {
          proj: stgId,
          body: `ALLOWED_ORIGINS=https://${stgId}.web.app\nREQUIRE_APP_CHECK=true\nREQUIRE_EMAIL_VERIFICATION=true\n`,
        },
      }),
      // 1: valid production targeted config (separate env file)
      makeTargetedProject({
        rc: validTargetedRc,
        hostingArr: validTargetsHosting,
        fnIndexJs: "exports.api = onRequest({ region: 'asia-south1', cors: false }, app);",
        fnEnv: {
          proj: PRODUCTION_PROJECT_ID,
          body: `ALLOWED_ORIGINS=https://${PRODUCTION_PROJECT_ID}.web.app\nREQUIRE_APP_CHECK=true\nREQUIRE_EMAIL_VERIFICATION=true\n`,
        },
      }),
      // 2: missing staging target mapping in .firebaserc & shared site ID
      makeTargetedProject({
        rc: {
          projects: { production: PRODUCTION_PROJECT_ID, staging: stgId },
          targets: {
            [stgId]: { hosting: { staging: [PRODUCTION_PROJECT_ID] } },
            [PRODUCTION_PROJECT_ID]: { hosting: { production: [PRODUCTION_PROJECT_ID], staging: [stgId] } },
          },
        },
        hostingArr: validTargetsHosting,
        fnEnv: {
          proj: stgId,
          body: `ALLOWED_ORIGINS=https://${stgId}.web.app\nREQUIRE_APP_CHECK=true\nREQUIRE_EMAIL_VERIFICATION=true\n`,
        },
      }),
      // 3: bad indexes + bad functions/index.js + missing ignore + placeholder CSP
      makeTargetedProject({
        rc: {
          projects: { production: PRODUCTION_PROJECT_ID, staging: stgId },
          targets: { [stgId]: { hosting: { staging: [stgId] } } },
        },
        hostingArr: [
          {
            target: 'staging',
            public: 'frontend/dist',
            rewrites: [],
            headers: [
              {
                source: '**',
                headers: [
                  {
                    key: 'Content-Security-Policy',
                    value: "default-src 'self'; connect-src 'self' https://<STAGING_API_ORIGIN_PLACEHOLDER>",
                  },
                ],
              },
            ],
          },
        ],
        fnIgnore: ['scripts'],
        fnIndexJs: "// region: 'asia-south1', cors: false\nexports.api = onRequest({ region: 'us-central1', cors: true }, app);",
        indexes: { indexes: [{ collectionGroup: 'auditLogs', queryScope: 'INVALID', fields: [] }], fieldOverrides: 'bad' },
        fnEnv: {
          proj: stgId,
          body: `ALLOWED_ORIGINS=https://${stgId}.web.app\nREQUIRE_APP_CHECK=true\nREQUIRE_EMAIL_VERIFICATION=true\n`,
        },
      }),
      // 4: real repo check — must fail closed for BOTH staging and production (unconfigured targets & placeholder API)
    ];

    try {
      const okStg = runPreflight({
        argv: ['--env', 'staging', '--project', stgId],
        env: { ...validEnv(stgId, '987654321098'), ALLOWED_ORIGINS: `https://${stgId}.web.app` },
        rootDir: dirs[0],
        _internalSkipBundleScan: true,
      });
      assert.equal(okStg.ok, true, JSON.stringify(okStg.errors));

      const okProd = runPreflight({
        argv: ['--env', 'production', '--project', PRODUCTION_PROJECT_ID],
        env: {
          ...validEnv(PRODUCTION_PROJECT_ID, PRODUCTION_PROJECT_NUMBER),
          ALLOWED_ORIGINS: `https://${PRODUCTION_PROJECT_ID}.web.app`,
        },
        rootDir: dirs[1],
        _internalSkipBundleScan: true,
      });
      assert.equal(okProd.ok, true, JSON.stringify(okProd.errors));

      // Staging identifier rejected in production
      const stgInProd = runPreflight({
        argv: ['--env', 'production', '--project', PRODUCTION_PROJECT_ID],
        env: {
          ...validEnv(PRODUCTION_PROJECT_ID, PRODUCTION_PROJECT_NUMBER),
          ALLOWED_ORIGINS: `https://${stgId}.web.app`,
        },
        rootDir: dirs[1],
        _internalSkipBundleScan: true,
      });
      assert.equal(stgInProd.ok, false);
      assert.equal(stgInProd.errors.some((e) => /staging project identifier in production/.test(e)), true);

      // Wrong project number rejected in production
      const wrongProdNum = runPreflight({
        argv: ['--env', 'production', '--project', PRODUCTION_PROJECT_ID],
        env: {
          ...validEnv(PRODUCTION_PROJECT_ID, '987654321098'),
          ALLOWED_ORIGINS: `https://${PRODUCTION_PROJECT_ID}.web.app`,
        },
        rootDir: dirs[1],
        _internalSkipBundleScan: true,
      });
      assert.equal(wrongProdNum.ok, false);
      assert.equal(wrongProdNum.errors.some((e) => /must match the production project number/.test(e)), true);
      assert.equal(wrongProdNum.errors.some((e) => /VITE_FIREBASE_APP_ID project number must match/.test(e)), true);

      // Shared / production Hosting site ID rejected in staging target
      const badTarget = runPreflight({
        argv: ['--env', 'staging', '--project', stgId],
        env: { ...validEnv(stgId, '987654321098'), ALLOWED_ORIGINS: `https://${stgId}.web.app` },
        rootDir: dirs[2],
        _internalSkipBundleScan: true,
      });
      assert.equal(badTarget.ok, false);
      assert.equal(badTarget.errors.some((e) => /must not reference the production site ID/.test(e)), true);
      assert.equal(badTarget.errors.some((e) => /must not share the same site ID/.test(e)), true);
      assert.equal(badTarget.errors.some((e) => /hosting must not define a "staging" target/.test(e)), true);

      // Bad SPA rewrite, placeholder CSP, bad Functions config, and invalid indexes all rejected
      const badCfg = runPreflight({
        argv: ['--env', 'staging', '--project', stgId],
        env: { ...validEnv(stgId, '987654321098'), ALLOWED_ORIGINS: `https://${stgId}.web.app` },
        rootDir: dirs[3],
        _internalSkipBundleScan: true,
      });
      assert.equal(badCfg.ok, false);
      assert.equal(badCfg.errors.some((e) => /SPA rewrite/.test(e)), true);
      assert.equal(badCfg.errors.some((e) => /placeholder origin token/.test(e)), true);
      assert.equal(badCfg.errors.some((e) => /functions\.ignore must exclude "node_modules"/.test(e)), true);
      assert.equal(badCfg.errors.some((e) => /must pin Cloud Functions region to "asia-south1"/.test(e)), true);
      assert.equal(badCfg.errors.some((e) => /must set cors: false/.test(e)), true);
      assert.equal(badCfg.errors.some((e) => /invalid queryScope/.test(e)), true);
      assert.equal(badCfg.errors.some((e) => /fieldOverrides must be an array/.test(e)), true);

      // Real repository must fail closed for staging (no invented alias/site/API)
      const realStg = runPreflight({
        argv: ['--env', 'staging', '--project', 'lifecare-staging-fake'],
        env: validEnv('lifecare-staging-fake', '987654321098'),
        _internalSkipBundleScan: true,
      });
      assert.equal(realStg.ok, false);
      assert.equal(realStg.errors.some((e) => /Missing "staging" alias in \.firebaserc/.test(e)), true);
      assert.equal(realStg.errors.some((e) => /placeholder origin token/.test(e)), true);
    } finally {
      for (const d of dirs) {
        fs.rmSync(d, { recursive: true, force: true });
      }
    }
  });

  it('passes for explicit valid isolated staging AND valid production configurations', () => {
    const stgDir = makeTempProject({
      firebaseRc: { projects: { default: PRODUCTION_PROJECT_ID, staging: 'lifecare-stg-test' } },
      cspConnectSrc: `'self' https://asia-south1-lifecare-stg-test.cloudfunctions.net`,
      functionsEnv: 'ALLOWED_ORIGINS=https://app-lifecare-stg-test.web.app\nREQUIRE_APP_CHECK=true\nREQUIRE_EMAIL_VERIFICATION=true\n',
    });
    try {
      const stgRes = runPreflight({
        argv: ['--env', 'staging', '--project', 'lifecare-stg-test'],
        env: validEnv('lifecare-stg-test'),
        rootDir: stgDir,
        _internalSkipBundleScan: true,
      });
      assert.equal(stgRes.ok, true, JSON.stringify(stgRes.errors));
      assert.deepEqual(stgRes.errors, []);
    } finally {
      fs.rmSync(stgDir, { recursive: true, force: true });
    }

    const prodDir = makeTempProject({
      projectId: PRODUCTION_PROJECT_ID,
      firebaseRc: { projects: { default: PRODUCTION_PROJECT_ID } },
      cspConnectSrc: `'self' https://asia-south1-${PRODUCTION_PROJECT_ID}.cloudfunctions.net`,
      functionsEnv: `ALLOWED_ORIGINS=https://app-${PRODUCTION_PROJECT_ID}.web.app\nREQUIRE_APP_CHECK=true\nREQUIRE_EMAIL_VERIFICATION=true\n`,
    });
    try {
      const prodRes = runPreflight({
        argv: ['--env', 'production', '--project', PRODUCTION_PROJECT_ID],
        env: validEnv(PRODUCTION_PROJECT_ID, PRODUCTION_PROJECT_NUMBER),
        rootDir: prodDir,
        _internalSkipBundleScan: true,
      });
      assert.equal(prodRes.ok, true, JSON.stringify(prodRes.errors));
      assert.deepEqual(prodRes.errors, []);

      const wrongProdRes = runPreflight({
        argv: ['--env', 'production', '--project', 'lifecare-other-proj'],
        env: validEnv('lifecare-other-proj'),
        rootDir: prodDir,
        _internalSkipBundleScan: true,
      });
      assert.equal(wrongProdRes.ok, false);
      assert.equal(wrongProdRes.errors.some((e) => /Production preflight REFUSED/.test(e)), true);
    } finally {
      fs.rmSync(prodDir, { recursive: true, force: true });
    }
  });

  it('P7-3C CLI: enforces exact exit codes (invalid staging/prod -> nonzero, valid staging/prod -> 0)', () => {
    function runCli(tmpDir, args, env) {
      fs.mkdirSync(path.join(tmpDir, 'scripts'), { recursive: true });
      fs.copyFileSync(
        path.join(__dirname, 'preflight.js'),
        path.join(tmpDir, 'scripts', 'preflight.js'),
      );
      fs.copyFileSync(
        path.join(__dirname, 'bundle-scan.js'),
        path.join(tmpDir, 'scripts', 'bundle-scan.js'),
      );
      return cp.spawnSync(
        process.execPath,
        [path.join(tmpDir, 'scripts', 'preflight.js'), ...args],
        {
          cwd: tmpDir,
          env: { PATH: process.env.PATH, ...env },
          encoding: 'utf8',
        },
      );
    }

    const validStgDir = makeTempProject({
      firebaseRc: { projects: { default: PRODUCTION_PROJECT_ID, staging: 'lifecare-stg-test' } },
      functionsEnv: 'ALLOWED_ORIGINS=https://app-lifecare-stg-test.web.app\nREQUIRE_APP_CHECK=true\nREQUIRE_EMAIL_VERIFICATION=true\n',
      includeCleanDist: true,
    });
    const validProdDir = makeTempProject({
      projectId: PRODUCTION_PROJECT_ID,
      firebaseRc: { projects: { default: PRODUCTION_PROJECT_ID } },
      functionsEnv: `ALLOWED_ORIGINS=https://app-${PRODUCTION_PROJECT_ID}.web.app\nREQUIRE_APP_CHECK=true\nREQUIRE_EMAIL_VERIFICATION=true\n`,
      includeCleanDist: true,
      distJsContent: `console.log("${PRODUCTION_PROJECT_ID}","${PRODUCTION_PROJECT_NUMBER}");`,
    });
    try {
      const badStg = runCli(
        validStgDir,
        ['--env', 'staging', '--project', 'lifecare-stg-test'],
        { ...validEnv('lifecare-stg-test'), VITE_FIREBASE_AUTH_DOMAIN: `${PRODUCTION_PROJECT_ID}.firebaseapp.com` },
      );
      assert.notEqual(badStg.status, 0);

      const badProd = runCli(
        validProdDir,
        ['--env', 'production', '--project', PRODUCTION_PROJECT_ID],
        { ...validEnv(PRODUCTION_PROJECT_ID, PRODUCTION_PROJECT_NUMBER), REQUIRE_APP_CHECK: 'false' },
      );
      assert.notEqual(badProd.status, 0);

      const okStg = runCli(
        validStgDir,
        ['--env', 'staging', '--project', 'lifecare-stg-test'],
        validEnv('lifecare-stg-test'),
      );
      assert.equal(okStg.status, 0, okStg.stderr);

      const okProd = runCli(
        validProdDir,
        ['--env', 'production', '--project', PRODUCTION_PROJECT_ID],
        validEnv(PRODUCTION_PROJECT_ID, PRODUCTION_PROJECT_NUMBER),
      );
      assert.equal(okProd.status, 0, okProd.stderr);

      // P7-3D CLI checks: arbitrary Auth hostname & arbitrary Storage bucket exit nonzero
      const badHostCli = runCli(
        validStgDir,
        ['--env', 'staging', '--project', 'lifecare-stg-test'],
        {
          ...validEnv('lifecare-stg-test'),
          VITE_FIREBASE_AUTH_DOMAIN: 'arbitrary.unrelated.org',
          VITE_FIREBASE_STORAGE_BUCKET: 'arbitrary-bucket.org',
        },
      );
      assert.notEqual(badHostCli.status, 0);

      // P7-3D CLI check: valid ephemeral SA JSON via process.env exits 0; malformed email exits nonzero
      const cliCredDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lifecare-cli-cred-'));
      try {
        const goodCliCred = path.join(cliCredDir, 'staging-serviceAccountKey.json');
        const badCliCred = path.join(cliCredDir, 'bad-cli.json');
        fs.writeFileSync(
          goodCliCred,
          JSON.stringify({
            type: 'service_account',
            project_id: 'lifecare-stg-test',
            client_email: 'lifecare-sa@lifecare-stg-test.iam.gserviceaccount.com',
            private_key: getEphemeralTestPem(),
          }),
        );
        fs.writeFileSync(
          badCliCred,
          JSON.stringify({
            type: 'service_account',
            project_id: 'lifecare-stg-test',
            client_email: 'user@gmail.com',
            private_key: getEphemeralTestPem(),
          }),
        );
        const okGacCli = runCli(
          validStgDir,
          ['--env', 'staging', '--project', 'lifecare-stg-test'],
          { ...validEnv('lifecare-stg-test'), GOOGLE_APPLICATION_CREDENTIALS: goodCliCred },
        );
        assert.equal(okGacCli.status, 0, okGacCli.stderr);

        const badGacCli = runCli(
          validStgDir,
          ['--env', 'staging', '--project', 'lifecare-stg-test'],
          { ...validEnv('lifecare-stg-test'), GOOGLE_APPLICATION_CREDENTIALS: badCliCred },
        );
        assert.notEqual(badGacCli.status, 0);
      } finally {
        fs.rmSync(cliCredDir, { recursive: true, force: true });
      }
    } finally {
      fs.rmSync(validStgDir, { recursive: true, force: true });
      fs.rmSync(validProdDir, { recursive: true, force: true });
    }
  });

  it('L-2 / P7-3B / P7-3C E26: scanDistDirectory catches prod ID (case-insensitive), project number, opaque *.a.run.app, demo key, and emulator URLs', () => {
    const tmpDist = fs.mkdtempSync(path.join(os.tmpdir(), 'lifecare-dist-'));
    try {
      fs.mkdirSync(path.join(tmpDist, 'assets'), { recursive: true });
      fs.writeFileSync(path.join(tmpDist, 'index.html'), '<title>LIFECARE-B546D</title>');
      fs.writeFileSync(
        path.join(tmpDist, 'assets', 'app.js'),
        `const k="demo-lifecare-local-api-key";const n="${PRODUCTION_PROJECT_NUMBER}";const r="https://api-abc-uc.a.run.app";`,
      );
      fs.writeFileSync(path.join(tmpDist, 'assets', 'app.css'), '/* http://127.0.0.1:8080 */');
      const res = scanDistDirectory(tmpDist);
      assert.equal(res.filesScanned, 3);
      assert.equal(res.findings.some((f) => f.file === 'index.html' && f.rule === 'PROD_PROJECT_ID_LITERAL'), true);
      assert.equal(res.findings.some((f) => f.file === 'assets/app.js' && f.rule === 'PROD_PROJECT_NUMBER_LITERAL'), true);
      assert.equal(res.findings.some((f) => f.file === 'assets/app.js' && f.rule === 'OPAQUE_CLOUD_RUN_URL'), true);
      assert.equal(res.findings.some((f) => f.file === 'assets/app.js' && f.rule === 'DEMO_LOCAL_API_KEY'), true);
      assert.equal(res.findings.some((f) => f.file === 'assets/app.css' && f.rule === 'LOOPBACK_IPV4'), true);

      const prodAllowedRes = scanDistDirectory(tmpDist, { allowProdProjectId: true });
      assert.equal(prodAllowedRes.findings.some((f) => f.rule === 'PROD_PROJECT_ID_LITERAL'), false);
      assert.equal(prodAllowedRes.findings.some((f) => f.rule === 'PROD_PROJECT_NUMBER_LITERAL'), false);
      assert.equal(prodAllowedRes.findings.some((f) => f.rule === 'OPAQUE_CLOUD_RUN_URL'), true);
      assert.equal(prodAllowedRes.findings.some((f) => f.rule === 'DEMO_LOCAL_API_KEY'), true);
    } finally {
      fs.rmSync(tmpDist, { recursive: true, force: true });
    }
  });

  it('P7-2C: EMULATOR_API_PATH catches both us-central1/api and asia-south1/api without flagging deployed asia-south1 URLs', () => {
    const tmpDist = fs.mkdtempSync(path.join(os.tmpdir(), 'lifecare-dist-reg-'));
    try {
      fs.mkdirSync(path.join(tmpDist, 'assets'), { recursive: true });
      fs.writeFileSync(path.join(tmpDist, 'index.html'), '<title>LifeCare</title>');
      fs.writeFileSync(
        path.join(tmpDist, 'assets', 'prod.js'),
        'const url="https://asia-south1-lifecare-stg-test.cloudfunctions.net/api";',
      );
      const cleanRes = scanDistDirectory(tmpDist);
      assert.equal(cleanRes.findings.length, 0);

      fs.writeFileSync(
        path.join(tmpDist, 'assets', 'emu-asia.js'),
        'const url="/lifecare-stg-test/asia-south1/api";',
      );
      fs.writeFileSync(
        path.join(tmpDist, 'assets', 'emu-us.js'),
        'const url="/lifecare-stg-test/us-central1/api";',
      );
      const hitRes = scanDistDirectory(tmpDist);
      assert.equal(hitRes.findings.some((f) => f.file === 'assets/emu-asia.js' && f.rule === 'EMULATOR_API_PATH'), true);
      assert.equal(hitRes.findings.some((f) => f.file === 'assets/emu-us.js' && f.rule === 'EMULATOR_API_PATH'), true);
    } finally {
      fs.rmSync(tmpDist, { recursive: true, force: true });
    }
  });

  it('F-4: secret-scan rejects blanket .md and *.test.js exemptions while keeping explicit scanner/seed files', () => {
    assert.equal(isAllowedMatch('docs/ANY_DOC.md', 'SEED_CRED'), false);
    assert.equal(isAllowedMatch('frontend/src/foo.test.js', 'HARDCODED_SECRET'), false);
    assert.equal(isAllowedMatch('functions/test/foo.test.js', 'HARDCODED_SECRET'), false);
    assert.equal(isAllowedMatch('scripts/bundle-scan.js', 'SEED_CRED'), true);
    assert.equal(isAllowedMatch('scripts/secret-scan.js', 'PRIVATE_KEY'), true);
    assert.equal(isAllowedMatch('functions/scripts/seedEmulator.js', 'SEED_CRED'), true);
  });
});
