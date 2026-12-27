'use client';

import { getApiUrl } from './api-url';

export const SESSION_HEADER = 'x-accessflow-session';
const SESSION_TOKEN_KEY = 'accessflow_session_token';
const SESSION_META_KEY = 'accessflow_session_meta';
export const INLINE_AUTH_STORAGE_KEY = 'accessflow_inline_storage_state';
export const SESSION_RESET_EVENT = 'accessflow:session-reset';

export interface SessionInfo {
  token: string;
  expiresAt: string;
  ttlMinutes: number;
  restored: boolean;
}

let inflightSessionPromise: Promise<SessionInfo> | null = null;
let beaconRegistered = false;

export function getStoredSessionToken(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.sessionStorage.getItem(SESSION_TOKEN_KEY);
  } catch {
    return null;
  }
}

export function getStoredSessionMeta(): { expiresAt: string; ttlMinutes: number } | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.sessionStorage.getItem(SESSION_META_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as { expiresAt: string; ttlMinutes: number };
  } catch {
    return null;
  }
}

function saveSession(info: SessionInfo) {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.setItem(SESSION_TOKEN_KEY, info.token);
    window.sessionStorage.setItem(
      SESSION_META_KEY,
      JSON.stringify({ expiresAt: info.expiresAt, ttlMinutes: info.ttlMinutes }),
    );
  } catch {
    // Ignore storage quota errors
  }
}

export function clearLocalSessionData(reason: 'expired' | 'manual') {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.removeItem(SESSION_TOKEN_KEY);
    window.sessionStorage.removeItem(SESSION_META_KEY);
    window.sessionStorage.removeItem(INLINE_AUTH_STORAGE_KEY);
  } catch {
    // Ignore
  }
  window.dispatchEvent(new CustomEvent(SESSION_RESET_EVENT, { detail: { reason } }));
}

export function registerSessionLifecycleBeacon() {
  if (typeof window === 'undefined' || beaconRegistered) return;
  beaconRegistered = true;

  window.addEventListener('pagehide', () => {
    const token = getStoredSessionToken();
    if (!token || typeof navigator.sendBeacon !== 'function') return;
    const payload = new Blob([JSON.stringify({ token })], { type: 'application/json' });
    navigator.sendBeacon(`${getApiUrl()}/api/session/closing`, payload);
  });
}

async function requestSessionFromServer(existingToken: string | null): Promise<SessionInfo> {
  const headers: Record<string, string> = {};
  if (existingToken) {
    headers[SESSION_HEADER] = existingToken;
  }
  const res = await fetch(`${getApiUrl()}/api/session`, {
    method: 'POST',
    headers,
  });
  if (!res.ok) {
    throw new Error(`Session initialization failed (HTTP ${res.status})`);
  }
  const data = (await res.json()) as SessionInfo;
  saveSession(data);
  if (existingToken && !data.restored) {
    try {
      window.sessionStorage.removeItem(INLINE_AUTH_STORAGE_KEY);
    } catch {
      // Ignore
    }
    window.dispatchEvent(new CustomEvent(SESSION_RESET_EVENT, { detail: { reason: 'expired' } }));
  }
  window.dispatchEvent(new CustomEvent('accessflow:session-updated', { detail: data }));
  return data;
}

export async function ensureSession(forceRefresh = false): Promise<SessionInfo> {
  registerSessionLifecycleBeacon();
  if (!forceRefresh && inflightSessionPromise) {
    return inflightSessionPromise;
  }

  const existingToken = forceRefresh ? null : getStoredSessionToken();
  const promise = requestSessionFromServer(existingToken).finally(() => {
    inflightSessionPromise = null;
  });
  inflightSessionPromise = promise;
  return promise;
}

export async function sessionFetch(inputPath: string, init: RequestInit = {}): Promise<Response> {
  const session = await ensureSession();
  const headers = new Headers(init.headers);
  headers.set(SESSION_HEADER, session.token);

  const url = inputPath.startsWith('http') ? inputPath : `${getApiUrl()}${inputPath}`;
  const res = await fetch(url, { ...init, headers });

  if (res.status === 401) {
    clearLocalSessionData('expired');
    const fresh = await ensureSession(true);
    const retryHeaders = new Headers(init.headers);
    retryHeaders.set(SESSION_HEADER, fresh.token);
    return fetch(url, { ...init, headers: retryHeaders });
  }

  return res;
}

export async function endCurrentSession(): Promise<void> {
  const token = getStoredSessionToken();
  if (token) {
    await fetch(`${getApiUrl()}/api/session`, {
      method: 'DELETE',
      headers: { [SESSION_HEADER]: token },
    }).catch(() => {});
  }
  clearLocalSessionData('manual');
  await ensureSession(true);
}

export function withSessionQuery(rawUrl: string, token?: string | null): string {
  const activeToken = token ?? getStoredSessionToken();
  if (!activeToken) return rawUrl;
  const sep = rawUrl.includes('?') ? '&' : '?';
  return `${rawUrl}${sep}st=${encodeURIComponent(activeToken)}`;
}
