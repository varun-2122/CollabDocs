export const API_BASE_URL =
  (import.meta.env.VITE_API_URL as string | undefined)?.replace(/\/+$/, '') ||
  'http://localhost:1234';

export const WS_BASE_URL =
  (import.meta.env.VITE_WS_URL as string | undefined)?.replace(/\/+$/, '') ||
  'ws://localhost:1234';

export const GOOGLE_CLIENT_ID =
  (import.meta.env.VITE_GOOGLE_CLIENT_ID as string | undefined)?.trim() || '';

export function navigateToHash(hash: string): void {
  const normalized = hash.startsWith('#') ? hash : `#${hash}`;
  window.location.hash = hash === '' ? '' : normalized;
}

export function generateDocId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return 'doc-' + crypto.randomUUID().slice(0, 8);
  }
  return 'doc-' + Date.now().toString(36);
}
