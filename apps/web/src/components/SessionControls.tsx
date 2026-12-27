'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  SESSION_RESET_EVENT,
  endCurrentSession,
  ensureSession,
  getStoredSessionMeta,
} from '../lib/session-client';
import { LockIcon, TrashIcon } from './Icons';
import { ConfirmDialog, InfoTooltip } from './UiPrimitives';

function formatRemaining(expiresAtIso: string | null): string {
  if (!expiresAtIso) return 'Active';
  const diffMs = new Date(expiresAtIso).getTime() - Date.now();
  if (diffMs <= 0) return 'Expired';
  const mins = Math.max(1, Math.ceil(diffMs / 60_000));
  if (mins >= 60) {
    const hrs = Math.floor(mins / 60);
    const rem = mins % 60;
    return rem > 0 ? `${hrs}h ${rem}m` : `${hrs}h`;
  }
  return `${mins}m`;
}

export default function SessionControls() {
  const router = useRouter();
  const [expiresAt, setExpiresAt] = useState<string | null>(null);
  const [remaining, setRemaining] = useState<string>('Session');
  const [confirmEnd, setConfirmEnd] = useState(false);
  const [ending, setEnding] = useState(false);

  useEffect(() => {
    let active = true;
    const syncMeta = () => {
      const meta = getStoredSessionMeta();
      if (meta?.expiresAt) {
        setExpiresAt(meta.expiresAt);
        setRemaining(formatRemaining(meta.expiresAt));
      }
    };

    void ensureSession()
      .then((info) => {
        if (!active) return;
        setExpiresAt(info.expiresAt);
        setRemaining(formatRemaining(info.expiresAt));
      })
      .catch(() => {});

    const onUpdate = () => syncMeta();
    const onReset = () => syncMeta();
    window.addEventListener('accessflow:session-updated', onUpdate);
    window.addEventListener(SESSION_RESET_EVENT, onReset);

    const timer = setInterval(() => {
      syncMeta();
    }, 30_000);

    return () => {
      active = false;
      clearInterval(timer);
      window.removeEventListener('accessflow:session-updated', onUpdate);
      window.removeEventListener(SESSION_RESET_EVENT, onReset);
    };
  }, []);

  useEffect(() => {
    setRemaining(formatRemaining(expiresAt));
  }, [expiresAt]);

  async function handleConfirmEndSession() {
    setEnding(true);
    try {
      await endCurrentSession();
      setConfirmEnd(false);
      router.push('/');
    } finally {
      setEnding(false);
    }
  }

  return (
    <>
      <div className="flex items-center gap-2">
        <div className="inline-flex items-center gap-1.5 rounded-full border border-stone-200 bg-stone-50 px-2.5 py-1 text-xs font-medium text-stone-700">
          <LockIcon className="h-3.5 w-3.5 text-orange-600" />
          <span className="hidden md:inline">Private Tab Session</span>
          <span className="text-stone-400 hidden md:inline">·</span>
          <span className="tabular-nums text-stone-900">{remaining}</span>
          <InfoTooltip
            align="right"
            label="About Private Tab Session"
            title="Zero-Login Ephemeral Session"
            description="Your reports, screenshots, stored login credentials, Live Login sessions, and Playwright JSON exist only for this browser tab."
            points={[
              'Strict Isolation: other users and tabs cannot view your scans or credentials',
              'Auto-Purge: closing this tab or reaching the idle timeout wipes reports & secrets',
              'Manual Reset: click End Session anytime to destroy all data immediately',
            ]}
          />
        </div>

        <button
          type="button"
          onClick={() => setConfirmEnd(true)}
          title="End session and permanently wipe reports and credentials"
          className="inline-flex items-center gap-1.5 rounded-full border border-red-200 bg-red-50/90 px-3 py-1 text-xs font-semibold text-red-700 transition-colors hover:bg-red-600 hover:text-white"
        >
          <TrashIcon className="h-3 w-3" />
          <span>End Session</span>
        </button>
      </div>

      <ConfirmDialog
        open={confirmEnd}
        title="End session and wipe all data?"
        description="This immediately deletes all audit reports, screenshots, stored credentials, and Playwright session data created in this tab."
        confirmLabel="Wipe & Start Fresh"
        busy={ending}
        onCancel={() => setConfirmEnd(false)}
        onConfirm={() => {
          void handleConfirmEndSession();
        }}
      />
    </>
  );
}
