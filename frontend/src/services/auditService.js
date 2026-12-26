import { apiRequest } from './apiClient';

export function listMyAuditLogs(user, limit = 50) {
  const params = new URLSearchParams({ limit: String(limit) });
  return apiRequest(user, `/audit/me?${params.toString()}`);
}
