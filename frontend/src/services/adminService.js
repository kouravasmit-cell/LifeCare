import { apiRequest } from './apiClient';

export function listVerificationRequests(user, status = '', { limit, cursor } = {}) {
  const params = new URLSearchParams();
  if (status) {
    params.set('status', status);
  }
  if (limit) {
    params.set('limit', String(limit));
  }
  if (cursor) {
    params.set('cursor', cursor);
  }
  const qs = params.toString();
  return apiRequest(user, `/admin/verification-requests${qs ? `?${qs}` : ''}`);
}

export function decideDoctorVerification(
  user,
  doctorUid,
  { decision, reason = '', verificationMethod = '', evidenceReference = '' },
) {
  const body = { decision, reason };
  if (decision === 'verified') {
    body.verificationMethod = verificationMethod;
    body.evidenceReference = evidenceReference;
  }
  return apiRequest(
    user,
    `/admin/doctors/${encodeURIComponent(doctorUid)}/decision`,
    {
      method: 'POST',
      body,
    },
  );
}

export function syncDoctorAuthState(user, doctorUid) {
  return apiRequest(
    user,
    `/admin/doctors/${encodeURIComponent(doctorUid)}/sync-auth`,
    {
      method: 'POST',
    },
  );
}

export function listAdminAuditLogs(user, eventType = '', { limit, cursor } = {}) {
  const params = new URLSearchParams();
  if (eventType) {
    params.set('eventType', eventType);
  }
  if (limit) {
    params.set('limit', String(limit));
  }
  if (cursor) {
    params.set('cursor', cursor);
  }
  const qs = params.toString();
  return apiRequest(user, `/admin/audit-logs${qs ? `?${qs}` : ''}`);
}
