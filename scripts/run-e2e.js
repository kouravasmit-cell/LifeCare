'use strict';

/**
 * Zero-cost multi-emulator E2E test runner (Auth + Firestore + Functions Gen 2).
 *
 * Guarantees:
 * - Strictly uses demo project ID "demo-lifecare-e2e" (zero production/staging access).
 * - Acquires an exclusive temp lockfile to prevent overlapping local E2E runs.
 * - Verifies emulator ports (9099, 8080, 5001) are free before launch.
 * - Delegates startup, readiness waiting, execution, and teardown to firebase emulators:exec.
 * - Propagates exact non-zero exit codes on any failure.
 */
const cp = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const E2E_PROJECT_ID = 'demo-lifecare-e2e';
const EMULATOR_PORTS = Object.freeze([
  { name: 'auth', host: '127.0.0.1', port: 9099 },
  { name: 'firestore', host: '127.0.0.1', port: 8080 },
  { name: 'functions', host: '127.0.0.1', port: 5001 },
]);
const LOCK_PATH = path.join(os.tmpdir(), 'lifecare-e2e.lock');
const REPO_ROOT = path.resolve(__dirname, '..');

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

function acquireLock() {
  try {
    const fd = fs.openSync(LOCK_PATH, 'wx');
    fs.writeFileSync(
      fd,
      JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }),
      'utf8',
    );
    fs.closeSync(fd);
    return;
  } catch (err) {
    if (err?.code !== 'EEXIST') {
      throw err;
    }
  }

  // Recover only if the previous lock holder process no longer exists.
  let existingPid = null;
  try {
    const parsed = JSON.parse(fs.readFileSync(LOCK_PATH, 'utf8'));
    existingPid = Number(parsed?.pid);
  } catch {
    existingPid = null;
  }

  if (existingPid && isPidAlive(existingPid)) {
    throw new Error(
      `Another LifeCare E2E run is already active (PID ${existingPid}). Wait for it to exit before retrying.`,
    );
  }

  try {
    fs.unlinkSync(LOCK_PATH);
  } catch {
    // Ignore race if lock was removed just before unlink.
  }

  const fd = fs.openSync(LOCK_PATH, 'wx');
  fs.writeFileSync(
    fd,
    JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }),
    'utf8',
  );
  fs.closeSync(fd);
}

function releaseLock() {
  try {
    const parsed = JSON.parse(fs.readFileSync(LOCK_PATH, 'utf8'));
    if (Number(parsed?.pid) !== process.pid) {
      return;
    }
  } catch {
    return;
  }
  try {
    fs.unlinkSync(LOCK_PATH);
  } catch {
    // Ignore cleanup errors on exit.
  }
}

function checkPortAvailable({ name, host, port }) {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', (err) => {
      if (err?.code === 'EADDRINUSE') {
        reject(
          new Error(
            `Emulator port ${host}:${port} (${name}) is already in use. Stop the existing process before running E2E tests.`,
          ),
        );
      } else {
        reject(err);
      }
    });
    server.once('listening', () => {
      server.close(() => resolve());
    });
    server.listen(port, host);
  });
}

function runFirebaseEmulators() {
  return new Promise((resolve) => {
    const env = {
      ...process.env,
      GCLOUD_PROJECT: E2E_PROJECT_ID,
      FIREBASE_PROJECT_ID: E2E_PROJECT_ID,
      LIFECARE_E2E_PROJECT_ID: E2E_PROJECT_ID,
      FUNCTIONS_EMULATOR_HOST: '127.0.0.1:5001',
      // Ensure stray operator credentials never leak into local emulator runs.
      GOOGLE_APPLICATION_CREDENTIALS: '',
    };

    const testCommand = 'node --test functions/test/e2e.test.js';
    const isWin = process.platform === 'win32';
    const command = isWin ? process.env.ComSpec || 'cmd.exe' : 'firebase';
    const args = isWin
      ? [
          '/d',
          '/s',
          '/c',
          `"firebase.cmd emulators:exec --only auth,firestore,functions --project ${E2E_PROJECT_ID} "${testCommand}""`,
        ]
      : [
          'emulators:exec',
          '--only',
          'auth,firestore,functions',
          '--project',
          E2E_PROJECT_ID,
          testCommand,
        ];

    const child = cp.spawn(command, args, {
      cwd: REPO_ROOT,
      env,
      stdio: 'inherit',
      shell: false,
      windowsVerbatimArguments: isWin,
    });

    const forwardSignal = (sig) => {
      if (!child.killed) {
        child.kill(sig);
      }
    };
    process.on('SIGINT', forwardSignal);
    process.on('SIGTERM', forwardSignal);

    child.on('error', (err) => {
      process.off('SIGINT', forwardSignal);
      process.off('SIGTERM', forwardSignal);
      console.error('Failed to launch Firebase CLI:', err.message);
      resolve(1);
    });

    child.on('close', (code) => {
      process.off('SIGINT', forwardSignal);
      process.off('SIGTERM', forwardSignal);
      resolve(typeof code === 'number' ? code : 1);
    });
  });
}

async function main() {
  if (!/^demo-/i.test(E2E_PROJECT_ID)) {
    throw new Error('E2E project ID must start with "demo-".');
  }
  acquireLock();
  process.on('exit', releaseLock);

  try {
    for (const target of EMULATOR_PORTS) {
      await checkPortAvailable(target);
    }
    console.log(
      `Starting LifeCare multi-emulator E2E suite (project: ${E2E_PROJECT_ID}, services: auth,firestore,functions)...`,
    );
    const exitCode = await runFirebaseEmulators();
    releaseLock();
    process.exit(exitCode);
  } catch (err) {
    console.error('E2E runner aborted:', err.message);
    releaseLock();
    process.exit(1);
  }
}

if (require.main === module) {
  main();
}
