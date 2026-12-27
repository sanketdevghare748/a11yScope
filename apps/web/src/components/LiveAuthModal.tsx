'use client';

import { useEffect, useRef, useState } from 'react';
import { getApiUrl } from '../lib/api-url';
import {
  SESSION_RESET_EVENT,
  ensureSession,
  sessionFetch,
  withSessionQuery,
} from '../lib/session-client';
import { GlobeIcon, LockIcon, ShieldCheckIcon, XIcon } from './Icons';
import { AlertBanner, FieldError, validateHttpUrl } from './UiPrimitives';

interface LiveAuthModalProps {
  isOpen: boolean;
  defaultUrl: string;
  onClose: () => void;
  onCaptured: (profile: { id: string; name: string; roleLabel: string; authMode: string }) => void;
}

export default function LiveAuthModal({ isOpen, defaultUrl, onClose, onCaptured }: LiveAuthModalProps) {
  const [name, setName] = useState('');
  const [roleLabel, setRoleLabel] = useState('');
  const [loginUrl, setLoginUrl] = useState(defaultUrl || '');
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [frameSrc, setFrameSrc] = useState<string | null>(null);
  const [currentUrl, setCurrentUrl] = useState<string>('');
  const [quickText, setQuickText] = useState('');
  const [busy, setBusy] = useState(false);
  const [streamConnected, setStreamConnected] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [urlError, setUrlError] = useState<string | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const urlInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (isOpen && defaultUrl && !loginUrl) {
      setLoginUrl(defaultUrl);
    }
    if (isOpen && !sessionId) {
      setTimeout(() => urlInputRef.current?.focus(), 30);
    }
  }, [isOpen, defaultUrl, loginUrl, sessionId]);

  useEffect(() => {
    const onReset = () => {
      setSessionId(null);
      setFrameSrc(null);
      setErrorMsg(null);
      setUrlError(null);
      setStreamConnected(false);
    };
    window.addEventListener(SESSION_RESET_EVENT, onReset);
    return () => window.removeEventListener(SESSION_RESET_EVENT, onReset);
  }, []);

  useEffect(() => {
    if (!sessionId) return;
    let cancelled = false;
    let ws: WebSocket | null = null;

    void ensureSession().then((sess) => {
      if (cancelled) return;
      const wsBase = getApiUrl().replace(/^http/, 'ws');
      ws = new WebSocket(withSessionQuery(`${wsBase}/ws/live-auth/${sessionId}`, sess.token));
      wsRef.current = ws;

      ws.onopen = () => setStreamConnected(true);
      ws.onclose = () => setStreamConnected(false);
      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(ev.data) as { type: string; data?: string; url?: string; message?: string };
          if (msg.type === 'frame' && msg.data) {
            setFrameSrc(`data:image/jpeg;base64,${msg.data}`);
            if (msg.url) setCurrentUrl(msg.url);
          } else if (msg.type === 'error') {
            setErrorMsg(msg.message || 'Live browser stream error');
          }
        } catch {
          // Ignore malformed messages
        }
      };
    });

    return () => {
      cancelled = true;
      setStreamConnected(false);
      ws?.close();
      wsRef.current = null;
    };
  }, [sessionId]);

  async function handleClose() {
    if (sessionId) {
      await sessionFetch(`/api/live-auth/sessions/${sessionId}`, { method: 'DELETE' }).catch(() => {});
    }
    setSessionId(null);
    setFrameSrc(null);
    setErrorMsg(null);
    setUrlError(null);
    setStreamConnected(false);
    onClose();
  }

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) {
        void handleClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  async function startSession(e: React.FormEvent) {
    e.preventDefault();
    const validationError = validateHttpUrl(loginUrl, 'Target App Login URL');
    if (validationError) {
      setUrlError(validationError);
      urlInputRef.current?.focus();
      return;
    }
    setUrlError(null);
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await sessionFetch('/api/live-auth/sessions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          loginUrl: loginUrl.trim(),
          name: name.trim() || new URL(loginUrl.trim()).hostname,
          roleLabel: roleLabel.trim() || 'Authenticated User',
        }),
      });
      if (!res.ok) {
        const errBody = (await res.json().catch(() => null)) as { error?: string } | null;
        throw new Error(errBody?.error || `HTTP ${res.status}`);
      }
      const data = (await res.json()) as { sessionId: string; currentUrl: string };
      setSessionId(data.sessionId);
      setCurrentUrl(data.currentUrl);
    } catch (err) {
      setErrorMsg(`Failed to start live browser: ${(err as Error).message}`);
    } finally {
      setBusy(false);
    }
  }

  async function captureSession() {
    if (!sessionId) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await sessionFetch(`/api/live-auth/sessions/${sessionId}/capture`, {
        method: 'POST',
      });
      if (!res.ok) {
        const errBody = (await res.json().catch(() => null)) as { error?: string } | null;
        throw new Error(errBody?.error || `HTTP ${res.status}`);
      }
      const data = (await res.json()) as {
        profile: { id: string; name: string; roleLabel: string; authMode: string };
      };
      setSessionId(null);
      setFrameSrc(null);
      onCaptured(data.profile);
      onClose();
    } catch (err) {
      setErrorMsg(`Capture failed: ${(err as Error).message}`);
    } finally {
      setBusy(false);
    }
  }

  function handleCanvasClick(e: React.MouseEvent<HTMLImageElement>) {
    if (!imgRef.current || !wsRef.current) return;
    const rect = imgRef.current.getBoundingClientRect();
    const scaleX = 1280 / rect.width;
    const scaleY = 800 / rect.height;
    const x = Math.round((e.clientX - rect.left) * scaleX);
    const y = Math.round((e.clientY - rect.top) * scaleY);
    wsRef.current.send(JSON.stringify({ type: 'click', x, y }));
    imgRef.current.focus();
  }

  function handleCanvasKeyDown(e: React.KeyboardEvent<HTMLImageElement>) {
    if (!wsRef.current) return;
    if (e.key === 'Tab' || e.key === 'Enter' || e.key === 'Backspace' || e.key === 'Escape' || e.key.startsWith('Arrow')) {
      e.preventDefault();
      wsRef.current.send(JSON.stringify({ type: 'key', key: e.key }));
    } else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      wsRef.current.send(JSON.stringify({ type: 'type', text: e.key }));
    }
  }

  function handleCanvasWheel(e: React.WheelEvent<HTMLImageElement>) {
    if (!wsRef.current) return;
    wsRef.current.send(JSON.stringify({ type: 'wheel', deltaY: e.deltaY }));
  }

  function sendQuickText() {
    if (!wsRef.current || !quickText) return;
    wsRef.current.send(JSON.stringify({ type: 'type', text: quickText }));
    setQuickText('');
  }

  if (!isOpen) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="live-auth-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-stone-950/55 p-4 backdrop-blur-xs"
    >
      <div className="flex max-h-[92vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-stone-200 bg-white shadow-2xl">
        <div className="flex items-center justify-between gap-4 border-b border-stone-200 bg-stone-50/70 px-6 py-4">
          <div className="flex items-center gap-3">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-orange-500 to-amber-500 text-white shadow-xs">
              <ShieldCheckIcon className="h-5 w-5" />
            </span>
            <div>
              <h2 id="live-auth-title" className="text-base font-semibold text-stone-900">
                Cloud Browser Login
              </h2>
              <p className="text-xs text-stone-500">
                Sign into any SSO, Okta, Google, or MFA-protected application inside an isolated browser container.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleClose}
            aria-label="Close live login dialog"
            className="inline-flex items-center gap-1.5 rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-xs font-medium text-stone-700 hover:bg-stone-100"
          >
            <XIcon className="h-3.5 w-3.5" />
            Close
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-6">
          {errorMsg && (
            <AlertBanner
              variant="error"
              title="Live Browser Session Error"
              message={errorMsg}
              onDismiss={() => setErrorMsg(null)}
              className="mb-4"
            />
          )}

          {!sessionId ? (
            <form noValidate onSubmit={startSession} className="space-y-5">
              <div>
                <label htmlFor="live-login-url" className="block text-xs font-medium text-stone-700">
                  Target App Login URL
                </label>
                <div className="relative mt-1.5">
                  <GlobeIcon className={`pointer-events-none absolute left-3 top-2.5 h-4 w-4 ${urlError ? 'text-red-500' : 'text-stone-400'}`} />
                  <input
                    ref={urlInputRef}
                    id="live-login-url"
                    type="text"
                    inputMode="url"
                    aria-invalid={Boolean(urlError)}
                    aria-describedby={urlError ? 'live-login-url-error' : undefined}
                    value={loginUrl}
                    onChange={(e) => {
                      setLoginUrl(e.target.value);
                      if (urlError) setUrlError(null);
                    }}
                    placeholder="https://app.yourcompany.com/login"
                    className={`w-full rounded-xl border py-2 pl-9 pr-3 text-sm text-stone-900 placeholder:text-stone-400 ${
                      urlError
                        ? 'border-red-400 bg-red-50/40 focus:border-red-500'
                        : 'border-stone-300 bg-white focus:border-orange-500'
                    }`}
                  />
                </div>
                <FieldError id="live-login-url-error" message={urlError} />
              </div>

              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <div>
                  <label htmlFor="live-profile-name" className="block text-xs font-medium text-stone-700">
                    Session Profile Name
                  </label>
                  <input
                    id="live-profile-name"
                    type="text"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="e.g. Production SaaS Portal"
                    className="mt-1.5 w-full rounded-xl border border-stone-300 bg-white px-3 py-2 text-sm text-stone-900 placeholder:text-stone-400 focus:border-orange-500"
                  />
                </div>
                <div>
                  <label htmlFor="live-role-label" className="block text-xs font-medium text-stone-700">
                    Role Label
                  </label>
                  <input
                    id="live-role-label"
                    type="text"
                    value={roleLabel}
                    onChange={(e) => setRoleLabel(e.target.value)}
                    placeholder="e.g. Admin / QA Reviewer"
                    className="mt-1.5 w-full rounded-xl border border-stone-300 bg-white px-3 py-2 text-sm text-stone-900 placeholder:text-stone-400 focus:border-orange-500"
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-200/80 bg-amber-50/60 px-4 py-3 text-xs text-stone-700">
                <span className="flex items-center gap-2">
                  <LockIcon className="h-4 w-4 text-orange-600" />
                  Cookies are encrypted with AES-256-GCM; temporary browser closes automatically after capture.
                </span>
                <button
                  type="submit"
                  disabled={busy}
                  className="rounded-xl bg-gradient-to-r from-orange-600 to-amber-500 px-5 py-2.5 text-sm font-semibold text-white shadow-xs hover:from-orange-700 hover:to-amber-600 disabled:opacity-60"
                >
                  {busy ? 'Launching Browser...' : 'Launch Interactive Browser'}
                </button>
              </div>
            </form>
          ) : (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-stone-200 bg-stone-50 px-3 py-2">
                <div className="flex min-w-0 flex-1 items-center gap-2">
                  <span
                    className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                      streamConnected ? 'bg-emerald-50 text-emerald-800 ring-1 ring-emerald-200' : 'bg-amber-50 text-amber-800 ring-1 ring-amber-200'
                    }`}
                  >
                    <span className={`h-1.5 w-1.5 rounded-full ${streamConnected ? 'bg-emerald-600' : 'bg-amber-500 animate-pulse'}`} />
                    {streamConnected ? 'Live' : 'Connecting'}
                  </span>
                  <div className="flex min-w-0 flex-1 items-center gap-1.5 rounded-lg border border-stone-200 bg-white px-2.5 py-1 text-xs text-stone-700">
                    <LockIcon className="h-3.5 w-3.5 shrink-0 text-orange-600" />
                    <span className="truncate font-mono">{currentUrl || loginUrl}</span>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <div className="flex items-center overflow-hidden rounded-lg border border-stone-300 bg-white">
                    <input
                      type="text"
                      aria-label="Send text to focused remote input"
                      value={quickText}
                      onChange={(e) => setQuickText(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          sendQuickText();
                        }
                      }}
                      placeholder="Paste password / OTP..."
                      className="w-44 bg-transparent px-2.5 py-1.5 text-xs text-stone-900 focus:outline-none sm:w-52"
                    />
                    <button
                      type="button"
                      onClick={sendQuickText}
                      className="bg-stone-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-stone-800"
                    >
                      Send
                    </button>
                  </div>
                  <button
                    type="button"
                    onClick={captureSession}
                    disabled={busy}
                    className="rounded-lg bg-orange-600 px-3.5 py-1.5 text-xs font-semibold text-white shadow-xs hover:bg-orange-700 disabled:opacity-60"
                  >
                    {busy ? 'Encrypting Session...' : 'Save Session'}
                  </button>
                </div>
              </div>

              <div className="overflow-hidden rounded-xl border border-stone-300 bg-stone-950 shadow-inner">
                {frameSrc ? (
                  <img
                    ref={imgRef}
                    src={frameSrc}
                    tabIndex={0}
                    alt="Interactive cloud login browser stream — click inside to focus and type"
                    onClick={handleCanvasClick}
                    onKeyDown={handleCanvasKeyDown}
                    onWheel={handleCanvasWheel}
                    className="h-auto w-full cursor-pointer select-none"
                  />
                ) : (
                  <div className="flex h-80 flex-col items-center justify-center gap-2 text-sm text-stone-300">
                    <div className="h-6 w-6 animate-spin rounded-full border-2 border-stone-700 border-t-orange-400" />
                    <span>Connecting to isolated Chromium stream...</span>
                  </div>
                )}
              </div>

              <p className="text-xs text-stone-500">
                Click inside the remote viewport above to type directly, or paste credentials/OTP into the quick-send field before clicking <strong>Save Session</strong>.
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
