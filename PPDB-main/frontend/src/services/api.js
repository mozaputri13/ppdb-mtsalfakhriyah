// Same-origin API client. Authentication is held in HttpOnly cookies; CSRF is double-submit.
const API_BASE = '/api';
const UNSAFE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

function readCookie(name) {
  const prefix = `${name}=`;
  const item = document.cookie.split('; ').find((cookie) => cookie.startsWith(prefix));
  return item ? decodeURIComponent(item.slice(prefix.length)) : '';
}

export async function request(endpoint, options = {}) {
  const method = (options.method || 'GET').toUpperCase();
  const headers = { ...options.headers };
  if (!(options.body instanceof FormData) && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
  if (UNSAFE_METHODS.has(method)) {
    const csrf = readCookie('ppdb_csrf');
    if (csrf) headers['X-CSRF-Token'] = csrf;
  }

  const res = await fetch(`${API_BASE}${endpoint}`, { ...options, method, headers, credentials: 'same-origin' });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}: Gagal memproses permintaan.`);
  return data;
}

async function download(endpoint, filename, errorMessage) {
  const res = await fetch(`${API_BASE}${endpoint}`, { credentials: 'same-origin' });
  if (!res.ok) throw new Error(errorMessage);
  const url = URL.createObjectURL(await res.blob());
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

export const api = {
  loginStudent: (nisn, password) => request('/auth/student/login', { method: 'POST', body: JSON.stringify({ nisn, password }) }),
  loginAdmin: (email, password, otp) => request('/auth/admin/login', { method: 'POST', body: JSON.stringify({ email, password, otp }) }),
  register: (nisn, nama, email, password) => request('/auth/register', { method: 'POST', body: JSON.stringify({ nisn, nama, email, password }) }),
  getMe: () => request('/auth/me'),
  logout: () => request('/auth/logout', { method: 'POST' }),

  getStudentRegistration: () => request('/student/registration'),
  saveStudentRegistration: (formData) => request('/student/registration', { method: 'PUT', body: JSON.stringify(formData) }),
  submitRegistration: () => request('/student/submit', { method: 'POST' }),
  uploadDocument: (documentType, file) => {
    const formData = new FormData();
    formData.append('documentType', documentType);
    formData.append('file', file);
    return request('/student/upload', { method: 'POST', body: formData });
  },

  getAdminMetrics: () => request('/admin/metrics'),
  getAdminApplicants: (params = {}) => request(`/admin/applicants?${new URLSearchParams(params)}`),
  getAdminApplicantDetail: (id) => request(`/admin/applicants/${id}`),
  verifyApplicant: (id) => request(`/admin/applicants/${id}/verify`, { method: 'PUT' }),
  requestRevision: (id, note) => request(`/admin/applicants/${id}/revision`, { method: 'PUT', body: JSON.stringify({ note }) }),
  rejectApplicant: (id) => request(`/admin/applicants/${id}/reject`, { method: 'PUT' }),
  setSelectionDecision: (id, decision) => request(`/admin/selection/${id}`, { method: 'PUT', body: JSON.stringify({ decision }) }),
  togglePublishAnnouncement: () => request('/admin/announcement/publish', { method: 'POST' }),
  getReportsSummary: () => request('/admin/reports/summary'),
  getOfficialDecree: () => request('/admin/reports/official-decree'),
  downloadExportCsv: () => download('/admin/reports/export-csv', 'Rekap_Pendaftar_PPDB.csv', 'Gagal mengunduh rekapitulasi data pendaftar.'),

  openPdfReport: async () => {
    const reportWindow = window.open('', '_blank');
    if (!reportWindow) throw new Error('Izinkan pop-up untuk membuka laporan.');
    try {
      const res = await fetch(`${API_BASE}/admin/reports/export-pdf`, { credentials: 'same-origin' });
      if (!res.ok) throw new Error('Gagal membuka laporan resmi. Silakan masuk kembali.');
      const reportUrl = URL.createObjectURL(await res.blob());
      reportWindow.location.replace(reportUrl);
      window.setTimeout(() => URL.revokeObjectURL(reportUrl), 60_000);
    } catch (error) {
      reportWindow.close();
      throw error;
    }
  },
  getPublicInfo: () => request('/public/info'),
  getPublicAnnouncement: () => request('/public/announcement')
};
