export function getApiBaseUrl() {
  const configured = import.meta.env.VITE_API_BASE_URL;
  if (typeof configured === 'string' && configured.trim().length > 0) {
    return configured.trim().replace(/\/+$/, '');
  }

  // Local Functions emulator fallback is strictly dev-only so production bundles
  // never contain loopback emulator endpoints.
  if (import.meta.env.DEV) {
    return 'http://127.0.0.1:5001/lifecare-b546d/us-central1/api';
  }

  return '';
}

export async function apiRequest(user, path, { method = 'GET', body } = {}) {
  if (!user || typeof user.getIdToken !== 'function') {
    const error = new Error('Authentication is required.');
    error.code = 'unauthenticated';
    error.status = 401;
    throw error;
  }

  const baseUrl = getApiBaseUrl();
  if (!baseUrl) {
    const error = new Error(
      'The LifeCare secure backend API is not configured in this environment.',
    );
    error.code = 'api_unconfigured';
    error.status = 503;
    throw error;
  }

  const idToken = await user.getIdToken();
  const headers = {
    Authorization: `Bearer ${idToken}`,
  };

  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

  let payload;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }

  if (!response.ok) {
    const error = new Error(
      payload?.error?.message || 'Unable to complete the request. Please try again.',
    );
    error.status = response.status;
    error.code = payload?.error?.code || 'request_failed';
    error.correlationId = payload?.error?.correlationId || null;
    throw error;
  }

  return payload;
}
