'use client';

import { useEffect, useRef, useState } from 'react';
import { getApiUrl } from '../lib/api-url';

const API_URL = getApiUrl();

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
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);

  useEffect(() => {
    if (isOpen && defaultUrl && !loginUrl) {
      setLoginUrl(defaultUrl);
    }
  }, [isOpen, defaultUrl, loginUrl]);

  useEffect(() => {
    if (!sessionId) return;
    const wsBase = API_URL.replace(/^http/, 'ws');
    const ws = new WebSocket(`${wsBase}/ws/live-auth/${sessionId}`);
    wsRef.current = ws;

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
      ws.close();
      wsRef.current = null;
    };
  }, [sessionId]);

  async function handleClose() {
    if (sessionId) {
      await fetch(`${API_URL}/api/live-auth/sessions/${sessionId}`, { method: 'DELETE' }).catch(() => {});
    }
    setSessionId(null);
    setFrameSrc(null);
    setErrorMsg(null);
    onClose();
  }

  async function startSession(e: React.FormEvent) {
    e.preventDefault();
    if (!loginUrl.trim()) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await fetch(`${API_URL}/api/live-auth/sessions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          loginUrl: loginUrl.trim(),
          name: name.trim() || new URL(loginUrl.trim()).hostname,
          roleLabel: roleLabel.trim() || 'Authenticated User',
        }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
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
      const res = await fetch(`${API_URL}/api/live-auth/sessions/${sessionId}/capture`, {
        method: 'POST',
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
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
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-4"
    >
      <div className="flex max-h-[92vh] w-full max-w-5xl flex-col overflow-hidden rounded-xl bg-white shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
          <div>
            <h2 id="live-auth-title" className="text-lg font-bold text-slate-900">
              Live Cloud Login Browser (No Extension / No CLI)
            </h2>
            <p className="text-xs text-slate-600">
              Sign into your app (including SSO or OTP/MFA) inside the live browser below, then click Capture Session.
            </p>
          </div>
          <button
            type="button"
            onClick={handleClose}
            className="rounded border border-slate-300 px-3 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-100"
          >
            Close
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5">
          {errorMsg && (
            <div role="alert" className="mb-3 rounded border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">
              {errorMsg}
            </div>
          )}

          {!sessionId ? (
            <form onSubmit={startSession} className="space-y-4">
              <div>
                <label htmlFor="live-login-url" className="block text-xs font-semibold text-slate-800">
                  App Login URL
                </label>
                <input
                  id="live-login-url"
                  type="url"
                  required
                  value={loginUrl}
                  onChange={(e) => setLoginUrl(e.target.value)}
                  placeholder="https://app.yourcompany.com/login"
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <div>
                  <label htmlFor="live-profile-name" className="block text-xs font-semibold text-slate-800">
                    Profile Name
                  </label>
                  <input
                    id="live-profile-name"
                    type="text"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="e.g. Production SaaS Portal"
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label htmlFor="live-role-label" className="block text-xs font-semibold text-slate-800">
                    Role Label
                  </label>
                  <input
                    id="live-role-label"
                    type="text"
                    value={roleLabel}
                    onChange={(e) => setRoleLabel(e.target.value)}
                    placeholder="e.g. Admin / QA Tester"
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
              </div>
              <button
                type="submit"
                disabled={busy}
                className="rounded-lg bg-blue-700 px-5 py-2.5 text-sm font-semibold text-white hover:bg-blue-800 disabled:opacity-60"
              >
                {busy ? 'Launching Cloud Browser...' : 'Open Live Login Browser'}
              </button>
            </form>
          ) : (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-slate-100 px-3 py-2 text-xs">
                <span className="truncate font-mono text-slate-700">Current URL: {currentUrl}</span>
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={quickText}
                    onChange={(e) => setQuickText(e.target.value)}
                    placeholder="Paste text / password to focused field..."
                    className="w-60 rounded border border-slate-300 bg-white px-2 py-1 text-xs"
                  />
                  <button
                    type="button"
                    onClick={sendQuickText}
                    className="rounded bg-slate-800 px-2.5 py-1 text-xs font-semibold text-white"
                  >
                    Send Text
                  </button>
                  <button
                    type="button"
                    onClick={captureSession}
                    disabled={busy}
                    className="rounded bg-emerald-700 px-3 py-1 text-xs font-semibold text-white hover:bg-emerald-800"
                  >
                    {busy ? 'Encrypting...' : "I'm Logged In — Capture & Save Session"}
                  </button>
                </div>
              </div>

              <div className="overflow-hidden rounded-lg border border-slate-300 bg-slate-900">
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
                  <div className="flex h-80 items-center justify-center text-sm text-slate-300">
                    Connecting to live Playwright screencast...
                  </div>
                )}
              </div>
              <p className="text-[11px] text-slate-500">
                Tip: Click inside the browser view above and type normally (or use &ldquo;Send Text&rdquo; for pasting long passwords/OTPs).
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
