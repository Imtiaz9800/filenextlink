/// <reference types="vite/client" />

function resolveApiBaseUrl(): string {
  const raw = (import.meta.env.VITE_API_BASE_URL || '').trim();
  if (!raw || raw.toLowerCase() === 'none') {
    return '';
  }
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString().replace(/\/$/, '');
    }
    return '';
  } catch {
    return '';
  }
}

export const API_BASE_URL = resolveApiBaseUrl();

export function apiUrl(path: string): string {
  if (!API_BASE_URL) {
    return path;
  }
  const normalized = path.startsWith('/') ? path : `/${path}`;
  return `${API_BASE_URL}${normalized}`;
}

export function resolveMediaUrl(url: string | null): string | null {
  if (!url) return null;
  if (url.startsWith('/api/') && API_BASE_URL) {
    return `${API_BASE_URL}${url}`;
  }
  return url;
}
