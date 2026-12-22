import axios from 'axios';

// Accept VITE_API_URL (legacy) or VITE_API_BASE (newer). Auto-append
// `/api` so both `https://api.yourdomain.com` and the explicit
// `…/api` value work.
const _envBase = import.meta.env.VITE_API_URL || import.meta.env.VITE_API_BASE || 'http://localhost:5080/api';
const API_URL = _envBase.replace(/\/$/, '').endsWith('/api')
  ? _envBase.replace(/\/$/, '')
  : _envBase.replace(/\/$/, '') + '/api';

/**
 * A server-relative media path ('/brand/…', '/uploads/…') as a URL this page
 * can load. In production the console and the API share an origin, so it is
 * unchanged; in dev (console on its own port) it points at the API's origin.
 * Absolute and data: URLs pass through.
 */
export const mediaUrl = (src) => {
  if (!src || typeof src !== 'string' || !src.startsWith('/') || src.startsWith('//')) return src;
  return API_URL.replace(/\/api$/, '') + src;
};

export const api = axios.create({ 
  
  
  baseURL: API_URL,
  // baseURL: 'http://localhost:5080/api',
  
  headers: { 'Content-Type': 'application/json' } });

api.interceptors.request.use((config) => {
  const token = localStorage.getItem('admin_accessToken');
  if (token) config.headers.Authorization = `Bearer ${token}`;
  return config;
});

let isRefreshing = false;
let queue = [];
const processQueue = (err, token = null) => {
  queue.forEach((p) => (err ? p.reject(err) : p.resolve(token)));
  queue = [];
};

api.interceptors.response.use(
  (r) => r,
  async (error) => {
    const original = error.config;
    // The account must set its own password first (User.mustChangePassword):
    // the auth store swaps the console for the change-password form.
    if (error.response?.status === 403 && error.response.data?.error?.code === 'PASSWORD_CHANGE_REQUIRED') {
      try { window.dispatchEvent(new CustomEvent('admin:password-change-required')); } catch { /* non-browser */ }
      return Promise.reject(error);
    }
    if (error.response?.status === 401 && !original._retry) {
      const code = error.response.data?.error?.code;
      if (code === 'TOKEN_EXPIRED' || code === 'INVALID_TOKEN') {
        if (isRefreshing) {
          return new Promise((resolve, reject) => queue.push({ resolve, reject }))
            .then((token) => {
              original.headers.Authorization = `Bearer ${token}`;
              return api(original);
            });
        }
        original._retry = true;
        isRefreshing = true;
        try {
          const refreshToken = localStorage.getItem('admin_refreshToken');
          if (!refreshToken) throw new Error('no refresh');
          const { data } = await axios.post(`${API_URL}/auth/refresh`, { refreshToken });
          localStorage.setItem('admin_accessToken', data.data.accessToken);
          localStorage.setItem('admin_refreshToken', data.data.refreshToken);
          processQueue(null, data.data.accessToken);
          original.headers.Authorization = `Bearer ${data.data.accessToken}`;
          return api(original);
        } catch (e) {
          processQueue(e);
          localStorage.removeItem('admin_accessToken');
          localStorage.removeItem('admin_refreshToken');
          window.location.href = '/login';
          return Promise.reject(e);
        } finally {
          isRefreshing = false;
        }
      }
    }
    return Promise.reject(error);
  }
);

export const errorMessage = (err) =>
  err?.response?.data?.error?.message || err?.message || 'Request failed';
