import { apiRequest } from './apiClient';

export function grantConsent(user, payload) {
  return apiRequest(user, '/consents', {
    method: 'POST',
    body: {
      doctorUid: payload.doctorUid,
      scopeType: payload.scopeType,
      allowedCategories: payload.allowedCategories,
      allowedRecordIds: payload.allowedRecordIds,
      expiresAt: payload.expiresAt,
    },
  });
}

export function listPatientConsents(user, { limit, cursor } = {}) {
  const params = new URLSearchParams();
  if (limit) {
    params.set('limit', String(limit));
  }
  if (cursor) {
    params.set('cursor', cursor);
  }
  const qs = params.toString();
  return apiRequest(user, `/consents/patient${qs ? `?${qs}` : ''}`);
}

export function revokeConsent(user, consentId) {
  return apiRequest(
    user,
    `/consents/${encodeURIComponent(consentId)}/revoke`,
    { method: 'POST' },
  );
}
