import { apiRequest } from './apiClient';

export function registerDoctorProfile(user, profileData) {
  return apiRequest(user, '/doctors/register', {
    method: 'POST',
    body: {
      fullName: profileData.fullName,
      phoneNumber: profileData.phoneNumber,
      registrationNumber: profileData.registrationNumber,
      issuingCouncil: profileData.issuingCouncil,
      specialization: profileData.specialization,
      clinicName: profileData.clinicName,
    },
  });
}

export function getMyDoctorProfile(user) {
  return apiRequest(user, '/doctors/me');
}

export function updateMyDoctorProfile(user, updates) {
  return apiRequest(user, '/doctors/me', {
    method: 'PATCH',
    body: updates,
  });
}

export function resubmitDoctorVerification(user, profileData) {
  return apiRequest(user, '/doctors/me/resubmit', {
    method: 'POST',
    body: {
      fullName: profileData.fullName,
      phoneNumber: profileData.phoneNumber,
      registrationNumber: profileData.registrationNumber,
      issuingCouncil: profileData.issuingCouncil,
      specialization: profileData.specialization,
      clinicName: profileData.clinicName,
    },
  });
}

export function listVerifiedDoctors(user, search = '', { limit, cursor } = {}) {
  const params = new URLSearchParams();
  if (search.trim()) {
    params.set('search', search.trim());
  }
  if (limit) {
    params.set('limit', String(limit));
  }
  if (cursor) {
    params.set('cursor', cursor);
  }
  const qs = params.toString();
  return apiRequest(user, `/doctors/verified${qs ? `?${qs}` : ''}`);
}

export function listAuthorizedPatients(user, { limit, cursor } = {}) {
  const params = new URLSearchParams();
  if (limit) {
    params.set('limit', String(limit));
  }
  if (cursor) {
    params.set('cursor', cursor);
  }
  const qs = params.toString();
  return apiRequest(user, `/doctor/patients${qs ? `?${qs}` : ''}`);
}

export function getAuthorizedPatientRecords(
  user,
  patientUid,
  consentId,
  { limit, cursor } = {},
) {
  const params = new URLSearchParams({ consentId });
  if (limit) {
    params.set('limit', String(limit));
  }
  if (cursor) {
    params.set('cursor', cursor);
  }
  return apiRequest(
    user,
    `/doctor/patients/${encodeURIComponent(patientUid)}/records?${params.toString()}`,
  );
}
