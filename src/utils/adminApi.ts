import type { AdminActivityItem, AdminDocument, AdminOverview, AdminUser } from '../types.ts';
import { request, send } from './api.ts';

const qs = (q: string) => (q ? `?q=${encodeURIComponent(q)}` : '');

/** Admin-only endpoints (the server answers 403 for everyone else). */
export const adminApi = {
  overview: () => request<AdminOverview>('/api/admin/overview'),
  users: (q = '') => request<{ users: AdminUser[] }>(`/api/admin/users${qs(q)}`),
  updateUser: (id: string, patch: { role?: 'user' | 'admin'; disabled?: boolean }) =>
    request<{ ok: true }>(`/api/admin/users/${encodeURIComponent(id)}`, send('PATCH', patch)),
  deleteUser: (id: string) => request<{ ok: true }>(`/api/admin/users/${encodeURIComponent(id)}`, send('DELETE')),
  documents: (q = '') => request<{ documents: AdminDocument[] }>(`/api/admin/documents${qs(q)}`),
  deleteDocument: (id: string) => request<{ ok: true }>(`/api/admin/documents/${encodeURIComponent(id)}`, send('DELETE')),
  activity: (q = '') => request<{ items: AdminActivityItem[] }>(`/api/admin/activity${qs(q)}`),
};
