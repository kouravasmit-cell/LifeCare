'use strict';

const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_DIST_DIR = path.resolve(__dirname, '..', 'frontend', 'dist');
const DEFAULT_ASSETS_DIR = path.join(DEFAULT_DIST_DIR, 'assets');

const FORBIDDEN_PATTERNS = [
  { name: 'LOOPBACK_IPV4', re: /127\.0\.0\.1/ },
  { name: 'LOCALHOST_FUNCTIONS_EMULATOR', re: /localhost:5001/i },
  { name: 'LOCALHOST_FIRESTORE_EMULATOR', re: /localhost:8080/i },
  { name: 'LOCALHOST_AUTH_EMULATOR', re: /localhost:9099/i },
  { name: 'EMULATOR_API_PATH', re: /\/(?:us-central1|asia-south1)\/api\b/ },
  { name: 'PRIVATE_KEY_HEADER', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { name: 'LOCAL_SEED_ADMIN_PASSWORD', re: /LocalAdminOnly/ },
  { name: 'LOCAL_SEED_DOCTOR_PASSWORD', re: /LocalDoctorOnly/ },
  { name: 'APPCHECK_DEBUG_LITERAL', re: /FIREBASE_APPCHECK_DEBUG_TOKEN\s*=\s*['"][^'"]+['"]/ },
  { name: 'SERVICE_ACCOUNT_REF', re: /serviceAccountKey/i },
  { name: 'DEMO_LOCAL_API_KEY', re: /demo-lifecare-local-api-key/ },
  { name: 'OPAQUE_CLOUD_RUN_URL', re: /\.a\.run\.app\b/i },
  { name: 'PROD_PROJECT_ID_LITERAL', re: /lifecare-b546d/i },
  { name: 'PROD_PROJECT_NUMBER_LITERAL', re: /585872778176/ },
];

function scanFiles(targets, { allowProdProjectId = false } = {}) {
  const findings = [];
  for (const { label, fullPath } of targets) {
    const content = fs.readFileSync(fullPath, 'utf8');
    for (const pattern of FORBIDDEN_PATTERNS) {
      if (
        allowProdProjectId &&
        (pattern.name === 'PROD_PROJECT_ID_LITERAL' ||
          pattern.name === 'PROD_PROJECT_NUMBER_LITERAL')
      ) {
        continue;
      }
      if (pattern.re.test(content)) {
        findings.push({ file: label, rule: pattern.name });
      }
    }
  }
  return { filesScanned: targets.length, findings };
}

function scanBundleDirectory(assetsDir = DEFAULT_ASSETS_DIR, options = {}) {
  if (!fs.existsSync(assetsDir)) {
    throw new Error(
      `Bundle directory does not exist: ${assetsDir}. Run frontend build first.`,
    );
  }
  const targets = fs
    .readdirSync(assetsDir)
    .filter((name) => name.endsWith('.js') || name.endsWith('.css'))
    .map((name) => ({ label: name, fullPath: path.join(assetsDir, name) }));
  return scanFiles(targets, options);
}

function scanDistDirectory(distDir = DEFAULT_DIST_DIR, options = {}) {
  if (!fs.existsSync(distDir)) {
    throw new Error(
      `Dist directory does not exist: ${distDir}. Run frontend build first.`,
    );
  }
  const targets = [];
  const indexHtml = path.join(distDir, 'index.html');
  if (!fs.existsSync(indexHtml)) {
    throw new Error(`Missing built entry file: ${indexHtml}.`);
  }
  targets.push({ label: 'index.html', fullPath: indexHtml });

  const assetsDir = path.join(distDir, 'assets');
  if (!fs.existsSync(assetsDir)) {
    throw new Error(`Bundle directory does not exist: ${assetsDir}.`);
  }
  for (const name of fs.readdirSync(assetsDir)) {
    if (name.endsWith('.js') || name.endsWith('.css')) {
      targets.push({
        label: `assets/${name}`,
        fullPath: path.join(assetsDir, name),
      });
    }
  }
  return scanFiles(targets, options);
}

if (require.main === module) {
  const targetDir = process.argv[2]
    ? path.resolve(process.argv[2])
    : DEFAULT_DIST_DIR;
  try {
    const hasIndex = fs.existsSync(path.join(targetDir, 'index.html'));
    const { filesScanned, findings } = hasIndex
      ? scanDistDirectory(targetDir)
      : scanBundleDirectory(targetDir);
    if (findings.length > 0) {
      for (const hit of findings) {
        console.error(`FORBIDDEN HIT: ${hit.file} (${hit.rule})`);
      }
      console.error(
        `Bundle scan FAILED: ${filesScanned} files scanned, ${findings.length} finding(s).`,
      );
      process.exit(1);
    }
    console.log(
      `Bundle scan PASSED: ${filesScanned} files scanned, 0 findings.`,
    );
  } catch (error) {
    console.error('Bundle scan ERROR:', error.message);
    process.exit(1);
  }
}

module.exports = {
  FORBIDDEN_PATTERNS,
  scanBundleDirectory,
  scanDistDirectory,
};
