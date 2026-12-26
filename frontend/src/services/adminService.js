import { apiRequest } from './apiClient';

export function listVerificationRequests(user, status = '') {
  const params = new URLSearchParams();
  if (status) {
    params.set('status', status);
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

export function listAdminAuditLogs(user, eventType = '') {
  const params = new URLSearchParams();
  if (eventType) {
    params.set('eventType', eventType);
  }
  const qs = params.toString();
  return apiRequest(user, `/admin/audit-logs${qs ? `?${qs}` : ''}`);
}
