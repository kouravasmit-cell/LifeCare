'use strict';

const cp = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const PATTERNS = [
  ['PRIVATE_KEY', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ['GOOGLE_API_KEY', /AIza[0-9A-Za-z_-]{35}/],
  ['GITHUB_PAT', /ghp_[0-9A-Za-z]{36}/],
  ['AWS_KEY', /AKIA[0-9A-Z]{16}/],
  ['BEARER_JWT', /eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\./],
  ['SEED_CRED', /LocalAdminOnly|LocalDoctorOnly/],
  ['APPCHECK_DEBUG_LITERAL', /FIREBASE_APPCHECK_DEBUG_TOKEN\s*=\s*['"][^'"]+['"]/],
  ['HARDCODED_SECRET', /(?:password|passwd|secret)\s*[:=]\s*['"][^'"]{10,}['"]/i],
];

// Strict explicit allowlist (no blanket *.md or *.test.* exemptions).
const ALLOWED_MATCHES = Object.freeze({
  SEED_CRED: new Set([
    'scripts/bundle-scan.js',
    'scripts/secret-scan.js',
    'functions/scripts/seedEmulator.js',
  ]),
  PRIVATE_KEY: new Set([
    'scripts/bundle-scan.js',
    'scripts/secret-scan.js',
  ]),
  APPCHECK_DEBUG_LITERAL: new Set([
    'scripts/bundle-scan.js',
  ]),
  HARDCODED_SECRET: new Set([
    'functions/scripts/seedEmulator.js',
  ]),
});

function collectTrackedAndUntrackedFiles(rootDir) {
  const out = cp.execSync('git ls-files --cached --others --exclude-standard', {
    cwd: rootDir,
    encoding: 'utf8',
  });
  return [...new Set(out.split(/\r?\n/).map((line) => line.trim()).filter(Boolean))];
}

function isAllowedMatch(relPath, ruleName) {
  const normalized = String(relPath || '').replace(/\\/g, '/');
  const allowedSet = ALLOWED_MATCHES[ruleName];
  return Boolean(allowedSet && allowedSet.has(normalized));
}

function main() {
  const rootDir = path.resolve(__dirname, '..');
  const files = collectTrackedAndUntrackedFiles(rootDir);
  let hits = 0;

  for (const relPath of files) {
    const fullPath = path.join(rootDir, relPath);
    if (!fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) continue;
    if (/\.(png|jpg|jpeg|gif|ico|svg|woff2?)$/i.test(relPath)) {
      continue;
    }
    const content = fs.readFileSync(fullPath, 'utf8');
    for (const [ruleName, re] of PATTERNS) {
      if (re.test(content) && !isAllowedMatch(relPath, ruleName)) {
        // Never print matched secret values — only file path and rule name.
        console.error(`SECRET SCAN HIT: ${relPath} (${ruleName})`);
        hits += 1;
      }
    }
  }

  console.log(`Secret scan completed: ${files.length} files scanned, ${hits} unexpected hit(s).`);
  if (hits > 0) {
    process.exit(1);
  }
}

if (require.main === module) {
  main();
}

module.exports = {
  ALLOWED_MATCHES,
  PATTERNS,
  isAllowedMatch,
};
