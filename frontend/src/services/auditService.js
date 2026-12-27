import { apiRequest } from './apiClient';

export function listMyAuditLogs(user, limit = 50, cursor = '') {
  const params = new URLSearchParams({ limit: String(limit) });
  if (cursor) {
    params.set('cursor', cursor);
  }
  return apiRequest(user, `/audit/me?${params.toString()}`);
}
