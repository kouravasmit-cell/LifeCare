import { createElement } from 'react';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { ConfigErrorScreen } from '../components/auth/ConfigErrorScreen';
import {
  REQUIRED_FIREBASE_ENV_KEYS,
  resolveAppCheckSiteKey,
  resolveFirebaseConfig,
} from './firebaseConfig';

const SAMPLE_CONFIG_ENV = {
  VITE_FIREBASE_API_KEY: 'test-staging-api-key',
  VITE_FIREBASE_AUTH_DOMAIN: 'staging-lifecare.firebaseapp.com',
  VITE_FIREBASE_PROJECT_ID: 'staging-lifecare',
  VITE_FIREBASE_STORAGE_BUCKET: 'staging-lifecare.firebasestorage.app',
  VITE_FIREBASE_MESSAGING_SENDER_ID: '1234567890',
  VITE_FIREBASE_APP_ID: '1:1234567890:web:abcdef',
  VITE_FIREBASE_MEASUREMENT_ID: 'G-TEST1234',
};

const SAMPLE_DEV_DEFAULTS = {
  apiKey: 'local-dev-key',
  authDomain: 'local-dev.firebaseapp.com',
  projectId: 'local-dev',
  storageBucket: 'local-dev.firebasestorage.app',
  messagingSenderId: '000000000000',
  appId: '1:000000000000:web:local',
};

describe('resolveFirebaseConfig & ConfigErrorScreen (P6-1 / M-4 / L-3)', () => {
  it('throws loudly when devDefaults is null and any required VITE_FIREBASE_* variable is missing', () => {
    expect(() => resolveFirebaseConfig({}, null)).toThrow(
      /Missing required Firebase configuration variable\(s\)/,
    );

    for (const [, envKey] of REQUIRED_FIREBASE_ENV_KEYS) {
      const partial = { ...SAMPLE_CONFIG_ENV, [envKey]: '   ' };
      expect(() => resolveFirebaseConfig(partial, null)).toThrow(envKey);
    }
  });

  it('uses explicit staging/production values without falling back to lifecare-b546d', () => {
    const cfg = resolveFirebaseConfig(SAMPLE_CONFIG_ENV, null);
    expect(cfg).toEqual({
      apiKey: 'test-staging-api-key',
      authDomain: 'staging-lifecare.firebaseapp.com',
      projectId: 'staging-lifecare',
      storageBucket: 'staging-lifecare.firebasestorage.app',
      messagingSenderId: '1234567890',
      appId: '1:1234567890:web:abcdef',
      measurementId: 'G-TEST1234',
    });
    expect(cfg.projectId).not.toBe('lifecare-b546d');
  });

  it('uses caller-supplied devDefaults only when explicitly passed', () => {
    const devCfg = resolveFirebaseConfig({}, SAMPLE_DEV_DEFAULTS);
    expect(devCfg.apiKey).toBe('local-dev-key');
    expect(devCfg.projectId).toBe('local-dev');
    expect(devCfg.measurementId).toBeUndefined();
  });

  it('L-3 / F-2: renders distinct fail-closed ConfigErrorScreen copy for config, app_check, and init errors', () => {
    const configErr = Object.assign(
      new Error('Missing required Firebase configuration variable(s): VITE_FIREBASE_PROJECT_ID.'),
      { category: 'config' },
    );
    const { rerender } = render(
      createElement(ConfigErrorScreen, { error: configErr }),
    );
    expect(screen.getByRole('alert')).toHaveTextContent(/LifeCare Configuration Error/);
    expect(screen.getByRole('alert')).toHaveTextContent(/stopped safely without connecting to another project/);
    expect(screen.getByRole('alert')).toHaveTextContent(/VITE_FIREBASE_PROJECT_ID/);

    const appCheckErr = Object.assign(new Error('Invalid site key.'), {
      category: 'app_check',
    });
    rerender(createElement(ConfigErrorScreen, { error: appCheckErr }));
    expect(screen.getByRole('alert')).toHaveTextContent(/LifeCare App Verification Error/);
    expect(screen.getByRole('alert')).toHaveTextContent(/App Check/);

    const initErr = Object.assign(new Error('Firestore init failed.'), {
      category: 'init',
    });
    rerender(createElement(ConfigErrorScreen, { error: initErr }));
    expect(screen.getByRole('alert')).toHaveTextContent(/LifeCare Initialization Error/);
  });

  it('P7-2C: resolveAppCheckSiteKey fails closed when required and stays optional in dev', () => {
    expect(resolveAppCheckSiteKey({}, { requireSiteKey: false })).toBe('');
    expect(
      resolveAppCheckSiteKey(
        { VITE_RECAPTCHA_ENTERPRISE_SITE_KEY: '  synthetic-site-key  ' },
        { requireSiteKey: true },
      ),
    ).toBe('synthetic-site-key');
    expect(() => resolveAppCheckSiteKey({}, { requireSiteKey: true })).toThrow(
      /VITE_RECAPTCHA_ENTERPRISE_SITE_KEY/,
    );
    expect(() =>
      resolveAppCheckSiteKey(
        { VITE_RECAPTCHA_ENTERPRISE_SITE_KEY: '   ' },
        { requireSiteKey: true },
      ),
    ).toThrow(/VITE_RECAPTCHA_ENTERPRISE_SITE_KEY/);
  });
});
