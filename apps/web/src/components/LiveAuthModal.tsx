'use client';

import { useEffect, useRef, useState } from 'react';
import { getApiUrl } from '../lib/api-url';
import { GlobeIcon, LockIcon, ShieldCheckIcon, XIcon } from './Icons';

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
    if (!sessionId) return;
    const wsBase = getApiUrl().replace(/^http/, 'ws');
    const ws = new WebSocket(`${wsBase}/ws/live-auth/${sessionId}`);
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

    return () => {
      setStreamConnected(false);
      ws.close();
      wsRef.current = null;
    };
  }, [sessionId]);

  async function handleClose() {
    if (sessionId) {
      await fetch(`${getApiUrl()}/api/live-auth/sessions/${sessionId}`, { method: 'DELETE' }).catch(() => {});
    }
    setSessionId(null);
    setFrameSrc(null);
    setErrorMsg(null);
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
    if (!loginUrl.trim()) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await fetch(`${getApiUrl()}/api/live-auth/sessions`, {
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
      const res = await fetch(`${getApiUrl()}/api/live-auth/sessions/${sessionId}/capture`, {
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
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-4 backdrop-blur-xs"
    >
      <div className="flex max-h-[92vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-[var(--border-card)] bg-[var(--bg-card)] shadow-2xl">
        <div className="flex items-center justify-between gap-4 border-b border-[var(--border-card)] bg-[var(--bg-subtle)] px-6 py-4">
          <div className="flex items-center gap-3">
            <span
              className="flex h-10 w-10 items-center justify-center rounded-xl text-white shadow-xs"
              style={{ backgroundImage: 'var(--brand-gradient)' }}
            >
              <ShieldCheckIcon className="h-5 w-5" />
            </span>
            <div>
              <h2 id="live-auth-title" className="text-base font-bold text-[var(--text-primary)]">
                Interactive Cloud Login Vault
              </h2>
              <p className="text-xs text-[var(--text-secondary)]">
                Sign into any SSO, Okta, Google, or MFA-protected app inside an isolated Chromium container—zero browser extension required.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleClose}
            aria-label="Close live login dialog"
            className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--border-input)] bg-[var(--bg-card)] px-3 py-1.5 text-xs font-semibold text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <XIcon className="h-3.5 w-3.5" />
            Close
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-6">
          {errorMsg && (
            <div role="alert" className="mb-4 rounded-xl border border-rose-300 bg-rose-100 px-4 py-3 text-xs font-semibold text-rose-900">
              {errorMsg}
            </div>
          )}

          {!sessionId ? (
            <form onSubmit={startSession} className="space-y-5">
              <div>
                <label htmlFor="live-login-url" className="block text-xs font-semibold text-[var(--text-primary)]">
                  Target App Login URL
                </label>
                <div className="relative mt-1.5">
                  <GlobeIcon className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-[var(--text-muted)]" />
                  <input
                    ref={urlInputRef}
                    id="live-login-url"
                    type="url"
                    required
                    value={loginUrl}
                    onChange={(e) => setLoginUrl(e.target.value)}
                    placeholder="https://app.yourcompany.com/login"
                    className="w-full rounded-xl border border-[var(--border-input)] bg-[var(--bg-input)] py-2 pl-9 pr-3 text-sm text-[var(--text-primary)] shadow-xs"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <div>
                  <label htmlFor="live-profile-name" className="block text-xs font-semibold text-[var(--text-primary)]">
                    Session Profile Name
                  </label>
                  <input
                    id="live-profile-name"
                    type="text"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="e.g. Production SaaS Portal"
                    className="mt-1.5 w-full rounded-xl border border-[var(--border-input)] bg-[var(--bg-input)] px-3 py-2 text-sm text-[var(--text-primary)] shadow-xs"
                  />
                </div>
                <div>
                  <label htmlFor="live-role-label" className="block text-xs font-semibold text-[var(--text-primary)]">
                    Role Label
                  </label>
                  <input
                    id="live-role-label"
                    type="text"
                    value={roleLabel}
                    onChange={(e) => setRoleLabel(e.target.value)}
                    placeholder="e.g. Admin / QA Reviewer"
                    className="mt-1.5 w-full rounded-xl border border-[var(--border-input)] bg-[var(--bg-input)] px-3 py-2 text-sm text-[var(--text-primary)] shadow-xs"
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--border-card)] bg-[var(--bg-subtle)] px-4 py-3 text-xs text-[var(--text-secondary)]">
                <span className="flex items-center gap-2">
                  <LockIcon className="h-4 w-4 text-emerald-600" />
                  Cookies &amp; tokens are encrypted with AES-256-GCM; temporary browser auto-closes after capture (or 5m timeout).
                </span>
                <button
                  type="submit"
                  disabled={busy}
                  style={{ backgroundImage: 'var(--brand-gradient)' }}
                  className="rounded-xl px-5 py-2.5 text-sm font-semibold text-white shadow-sm hover:opacity-95 disabled:opacity-60"
                >
                  {busy ? 'Launching Cloud Browser...' : 'Launch Interactive Browser'}
                </button>
              </div>
            </form>
          ) : (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--border-card)] bg-[var(--bg-subtle)] px-3 py-2">
                <div className="flex min-w-0 flex-1 items-center gap-2">
                  <span
                    className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                      streamConnected ? 'bg-emerald-100 text-emerald-900' : 'bg-amber-100 text-amber-900'
                    }`}
                  >
                    <span className={`h-1.5 w-1.5 rounded-full ${streamConnected ? 'bg-emerald-600' : 'bg-amber-600 animate-pulse'}`} />
                    {streamConnected ? 'Live' : 'Connecting'}
                  </span>
                  <div className="flex min-w-0 flex-1 items-center gap-1.5 rounded-lg border border-[var(--border-input)] bg-[var(--bg-input)] px-2.5 py-1 text-xs text-[var(--text-secondary)]">
                    <LockIcon className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
                    <span className="truncate font-mono">{currentUrl || loginUrl}</span>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <div className="flex items-center overflow-hidden rounded-lg border border-[var(--border-input)] bg-[var(--bg-input)]">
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
                      className="w-44 bg-transparent px-2.5 py-1.5 text-xs text-[var(--text-primary)] focus:outline-none sm:w-52"
                    />
                    <button
                      type="button"
                      onClick={sendQuickText}
                      style={{ backgroundColor: 'var(--brand)' }}
                      className="px-3 py-1.5 text-xs font-semibold text-white hover:opacity-90"
                    >
                      Send
                    </button>
                  </div>
                  <button
                    type="button"
                    onClick={captureSession}
                    disabled={busy}
                    className="rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white shadow-xs hover:bg-emerald-700 disabled:opacity-60"
                  >
                    {busy ? 'Encrypting Session...' : 'Save Authenticated Session'}
                  </button>
                </div>
              </div>

              <div className="overflow-hidden rounded-xl border border-[var(--border-card)] bg-slate-950 shadow-inner">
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
                  <div className="flex h-80 flex-col items-center justify-center gap-2 text-sm text-slate-300">
                    <div className="h-6 w-6 animate-spin rounded-full border-2 border-slate-600 border-t-indigo-400" />
                    <span>Connecting to isolated Chromium stream...</span>
                  </div>
                )}
              </div>

              <p className="text-xs text-[var(--text-muted)]">
                Click inside the remote viewport above to type directly, or paste credentials/OTP into the quick-send field before clicking <strong>Save Authenticated Session</strong>.
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
