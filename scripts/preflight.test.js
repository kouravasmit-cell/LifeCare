'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { PRODUCTION_PROJECT_ID, runPreflight } = require('./preflight');
const { scanDistDirectory } = require('./bundle-scan');
const { isAllowedMatch } = require('./secret-scan');

function validEnv(projectId) {
  return {
    VITE_FIREBASE_API_KEY: 'synthetic-api-key-value',
    VITE_FIREBASE_AUTH_DOMAIN: `${projectId}.firebaseapp.com`,
    VITE_FIREBASE_PROJECT_ID: projectId,
    VITE_FIREBASE_STORAGE_BUCKET: `${projectId}.firebasestorage.app`,
    VITE_FIREBASE_MESSAGING_SENDER_ID: '123456789012',
    VITE_FIREBASE_APP_ID: '1:123456789012:web:abc123def456',
    VITE_API_BASE_URL: `https://asia-south1-${projectId}.cloudfunctions.net/api`,
    VITE_RECAPTCHA_ENTERPRISE_SITE_KEY: 'synthetic-site-key-value',
    ALLOWED_ORIGINS: `https://app-${projectId}.web.app`,
    REQUIRE_APP_CHECK: 'true',
    REQUIRE_EMAIL_VERIFICATION: 'true',
  };
}

function makeTempProject({ firebaseRc = null, functionsEnv = null, projectId = 'lifecare-stg-test' } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lifecare-pf-'));
  fs.mkdirSync(path.join(dir, 'functions'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'firebase.json'),
    JSON.stringify({
      firestore: { rules: 'firestore.rules', indexes: 'firestore.indexes.json' },
      functions: [{ source: 'functions', ignore: ['scripts'] }],
      hosting: { public: 'frontend/dist' },
    }),
  );
  fs.writeFileSync(
    path.join(dir, 'firestore.indexes.json'),
    JSON.stringify({ indexes: [{ collectionGroup: 'auditLogs', fields: [] }] }),
  );
  if (firebaseRc) {
    fs.writeFileSync(path.join(dir, '.firebaserc'), JSON.stringify(firebaseRc));
  }
  if (functionsEnv !== null) {
    fs.writeFileSync(path.join(dir, 'functions', `.env.${projectId}`), functionsEnv);
  }
  return dir;
}

describe('deployment preflight & bundle scan (P6-3 / M-1 / L-2 / L-6)', () => {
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
      env: validEnv(PRODUCTION_PROJECT_ID),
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

  it('passes for explicit valid non-production staging configuration (including matching .firebaserc and functions/.env)', () => {
    const dir = makeTempProject({
      firebaseRc: { projects: { default: PRODUCTION_PROJECT_ID, staging: 'lifecare-stg-test' } },
      functionsEnv: 'ALLOWED_ORIGINS=https://app-lifecare-stg-test.web.app\nREQUIRE_APP_CHECK=true\nREQUIRE_EMAIL_VERIFICATION=true\n',
    });
    try {
      const res = runPreflight({
        argv: ['--env', 'staging', '--project', 'lifecare-stg-test'],
        env: validEnv('lifecare-stg-test'),
        rootDir: dir,
        _internalSkipBundleScan: true,
      });
      assert.equal(res.ok, true);
      assert.deepEqual(res.errors, []);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('L-2: scanDistDirectory scans index.html, JS, and CSS and detects prod project ID, demo key, and emulator URLs', () => {
    const tmpDist = fs.mkdtempSync(path.join(os.tmpdir(), 'lifecare-dist-'));
    try {
      fs.mkdirSync(path.join(tmpDist, 'assets'), { recursive: true });
      fs.writeFileSync(path.join(tmpDist, 'index.html'), '<title>lifecare-b546d</title>');
      fs.writeFileSync(path.join(tmpDist, 'assets', 'app.js'), 'const k="demo-lifecare-local-api-key";');
      fs.writeFileSync(path.join(tmpDist, 'assets', 'app.css'), '/* http://127.0.0.1:8080 */');
      const res = scanDistDirectory(tmpDist);
      assert.equal(res.filesScanned, 3);
      assert.equal(res.findings.some((f) => f.file === 'index.html' && f.rule === 'PROD_PROJECT_ID_LITERAL'), true);
      assert.equal(res.findings.some((f) => f.file === 'assets/app.js' && f.rule === 'DEMO_LOCAL_API_KEY'), true);
      assert.equal(res.findings.some((f) => f.file === 'assets/app.css' && f.rule === 'LOOPBACK_IPV4'), true);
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
      assert.equal(
        hitRes.findings.some((f) => f.file === 'assets/emu-asia.js' && f.rule === 'EMULATOR_API_PATH'),
        true,
      );
      assert.equal(
        hitRes.findings.some((f) => f.file === 'assets/emu-us.js' && f.rule === 'EMULATOR_API_PATH'),
        true,
      );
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
