const TOKEN_KEY = 'ops_token';

export const getToken = () => localStorage.getItem(TOKEN_KEY);
export const setToken = (t) => (t ? localStorage.setItem(TOKEN_KEY, t) : localStorage.removeItem(TOKEN_KEY));

export class ApiError extends Error {
  constructor(status, body) {
    super(body?.error || `Request failed (${status})`);
    this.status = status;
    this.body = body || {};
  }
}

async function request(method, path, body) {
  const headers = { 'Content-Type': 'application/json' };
  const token = getToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`/api${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && path !== '/auth/login') {
    setToken(null);
    window.dispatchEvent(new Event('ops:logout'));
  }
  // An admin reset this user's password: the app shows the "choose a new password" screen.
  if (res.status === 403 && data?.code === 'PASSWORD_CHANGE_REQUIRED') {
    window.dispatchEvent(new Event('ops:password-change'));
  }
  if (!res.ok) throw new ApiError(res.status, data);
  return data;
}

export const api = {
  login: (username, password) => request('POST', '/auth/login', { username, password }),
  me: () => request('GET', '/auth/me'),
  authOptions: () => request('GET', '/auth/options'),
  signup: (data) => request('POST', '/auth/signup', data),
  forgotPassword: (username) => request('POST', '/auth/forgot', { username }),
  changePassword: (currentPassword, newPassword) => request('POST', '/auth/change-password', { currentPassword, newPassword }),
  config: () => request('GET', '/meta/config'),
  agents: () => request('GET', '/meta/agents'),
  dashboard: () => request('GET', '/dashboard/summary'),
  ocrText: (image) => request('POST', '/ocr/text', { image }),
  lookupAwb: (awb) => request('GET', `/lookup/awb/${encodeURIComponent(awb)}`),
  crmOptions: () => request('GET', '/lookup/crm-options'),
  addCrmCustomer: (data) => request('POST', '/lookup/customer', data),
  listReports: (params = {}) => request('GET', `/reports?${new URLSearchParams(params)}`),
  getReport: (id) => request('GET', `/reports/${encodeURIComponent(id)}`),
  createReport: (data) => request('POST', '/reports', data),
  setSerialNumber: (id, serialNumber) => request('PATCH', `/reports/${encodeURIComponent(id)}/serial`, { serialNumber }),
  deleteReport: (id, deleteVideos) => request('DELETE', `/reports/${encodeURIComponent(id)}?deleteVideos=${deleteVideos ? '1' : '0'}`),
  setStatus: (id, status, notes) => request('PATCH', `/reports/${encodeURIComponent(id)}/status`, { status, notes }),
  saveIssue: (id, data) => request('PUT', `/reports/${encodeURIComponent(id)}/issue`, data),
  assign: (id, agentId) => request('PATCH', `/reports/${encodeURIComponent(id)}/assign`, { agentId }),
  recordLabelPrint: (id, size) => request('POST', `/reports/${encodeURIComponent(id)}/labels`, { size }),
  agentPerformance: (params = {}) => request('GET', `/dashboard/agents?${new URLSearchParams(params)}`),
  listUsers: () => request('GET', '/users'),
  createUser: (data) => request('POST', '/users', data),
  updateUser: (id, data) => request('PATCH', `/users/${encodeURIComponent(id)}`, data),
  resetUserPassword: (id) => request('POST', `/users/${encodeURIComponent(id)}/reset-password`),
  warehouseQueue: () => request('GET', '/warehouse/queue'),
  warehouseAgreement: (params = {}) => request('GET', `/warehouse/agreement?${new URLSearchParams(params)}`),
  warehouseWrong: (params = {}) => request('GET', `/warehouse/wrong?${new URLSearchParams(params)}`),
  checkHistory: (id) => request('GET', `/warehouse/${encodeURIComponent(id)}/check-history`),
  myTarget: () => request('GET', '/targets/me'),
  targets: () => request('GET', '/targets'),
  setTarget: (data) => request('PUT', '/targets', data),
  warehouseFindAwb: (awb) => request('GET', `/warehouse/awb/${encodeURIComponent(awb)}`),
  saveWarehouseCheck: (id, data) => request('PUT', `/warehouse/${encodeURIComponent(id)}/check`, data),
  adminAnalytics: (params = {}) => request('GET', `/admin/analytics?${new URLSearchParams(params)}`),
};
