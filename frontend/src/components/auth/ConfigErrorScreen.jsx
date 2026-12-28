const ERROR_COPY = {
  config: {
    heading: 'LifeCare Configuration Error',
    summary:
      'This deployment is missing required environment configuration and has stopped safely without connecting to another project.',
    guidance:
      'Contact the site administrator to provide valid Firebase environment variables before reloading.',
  },
  app_check: {
    heading: 'LifeCare App Verification Error',
    summary:
      'Application verification (App Check) failed to initialize and the app has stopped safely without connecting to backend services.',
    guidance:
      'Verify the reCAPTCHA Enterprise site key and domain configuration, then reload the page.',
  },
  init: {
    heading: 'LifeCare Initialization Error',
    summary:
      'Firebase services failed to initialize and the app has stopped safely without connecting to another project.',
    guidance:
      'Check the deployment environment configuration and browser connectivity, then reload the page.',
  },
};

export function ConfigErrorScreen({ error }) {
  const category =
    error?.category && Object.prototype.hasOwnProperty.call(ERROR_COPY, error.category)
      ? error.category
      : 'config';
  const copy = ERROR_COPY[category];

  return (
    <main className="auth-loading" role="alert" aria-live="assertive">
      <span className="brand-mark">+</span>
      <h1>{copy.heading}</h1>
      <p>{copy.summary}</p>
      {error?.message && <p>{error.message}</p>}
      <p>{copy.guidance}</p>
    </main>
  );
}

export default ConfigErrorScreen;
