'use client';

import { useEffect } from 'react';
import { AlertTriangleIcon, XIcon } from './Icons';

const SEVERITY_BADGE_MAP: Record<string, string> = {
  critical: 'border-red-200 bg-red-50 text-red-800',
  serious: 'border-orange-200 bg-orange-50 text-orange-800',
  moderate: 'border-amber-200 bg-amber-50 text-amber-800',
  minor: 'border-stone-200 bg-stone-100 text-stone-700',
};

const SEVERITY_ACTIVE_MAP: Record<string, string> = {
  critical: 'border-red-600 bg-red-600 text-white shadow-xs',
  serious: 'border-orange-600 bg-orange-600 text-white shadow-xs',
  moderate: 'border-amber-500 bg-amber-500 text-stone-950 shadow-xs',
  minor: 'border-stone-700 bg-stone-700 text-white shadow-xs',
};

const ENGINE_LABEL_MAP: Record<string, string> = {
  E1_DOM: 'DOM Rules',
  E2_STATEFUL_KEYBOARD: 'Keyboard & Focus',
  E3_SCREEN_READER_NVDA: 'Screen Reader / NVDA',
  E4_MULTIMODAL_AI: 'Vision AI',
};

const SCAN_STATUS_MAP: Record<string, { label: string; badge: string; dot: string; pulse?: boolean }> = {
  completed: {
    label: 'Completed',
    badge: 'border-emerald-200 bg-emerald-50 text-emerald-800',
    dot: 'bg-emerald-600',
  },
  running: {
    label: 'Running',
    badge: 'border-orange-200 bg-orange-50 text-orange-800',
    dot: 'bg-orange-500',
    pulse: true,
  },
  queued: {
    label: 'Queued',
    badge: 'border-amber-200 bg-amber-50 text-amber-800',
    dot: 'bg-amber-500',
    pulse: true,
  },
  failed: {
    label: 'Failed',
    badge: 'border-red-200 bg-red-50 text-red-800',
    dot: 'bg-red-600',
  },
};

export function getSeverityBadgeClass(severity: string, active = false): string {
  if (active) {
    return SEVERITY_ACTIVE_MAP[severity] || 'border-stone-800 bg-stone-800 text-white shadow-xs';
  }
  return SEVERITY_BADGE_MAP[severity] || 'border-stone-200 bg-stone-100 text-stone-700';
}

export function getEngineDisplayName(engine: string): string {
  return ENGINE_LABEL_MAP[engine] || engine;
}

export function getScoreColors(score: number | null): { text: string; ring: string; badge: string; label: string } {
  if (score === null) {
    return { text: 'text-stone-400', ring: '#d6d3d1', badge: 'bg-stone-100 text-stone-600', label: 'Pending' };
  }
  if (score >= 85) {
    return { text: 'text-emerald-700', ring: '#16a34a', badge: 'bg-emerald-50 text-emerald-800 border border-emerald-200', label: 'Compliant' };
  }
  if (score >= 65) {
    return { text: 'text-amber-700', ring: '#d97706', badge: 'bg-amber-50 text-amber-800 border border-amber-200', label: 'Needs Work' };
  }
  return { text: 'text-red-700', ring: '#dc2626', badge: 'bg-red-50 text-red-800 border border-red-200', label: 'At Risk' };
}

export function SwitchToggle({
  id,
  checked,
  onChange,
  label,
}: {
  id: string;
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
}) {
  return (
    <button
      id={id}
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-5.5 w-10 shrink-0 items-center rounded-full p-0.5 transition-colors ${
        checked ? 'bg-orange-600' : 'bg-stone-300'
      }`}
    >
      <span
        aria-hidden="true"
        className={`inline-block h-4.5 w-4.5 rounded-full bg-white shadow-xs transition-transform ${
          checked ? 'translate-x-4.5' : 'translate-x-0'
        }`}
      />
    </button>
  );
}

export function ScanStatusBadge({ status }: { status: string }) {
  const meta = SCAN_STATUS_MAP[status] || {
    label: status,
    badge: 'border-stone-200 bg-stone-100 text-stone-700',
    dot: 'bg-stone-500',
  };
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium ${meta.badge}`}>
      <span className={`h-1.5 w-1.5 rounded-full ${meta.dot} ${meta.pulse ? 'animate-pulse' : ''}`} aria-hidden="true" />
      {meta.label}
    </span>
  );
}

export function ScoreRing({ score, size = 68 }: { score: number; size?: number }) {
  const strokeWidth = 6;
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;
  const clamped = Math.max(0, Math.min(100, score));
  const offset = circumference - (clamped / 100) * circumference;
  const colors = getScoreColors(clamped);

  return (
    <div className="relative inline-flex items-center justify-center" style={{ width: size, height: size }}>
      <svg width={size} height={size} className="-rotate-90" aria-hidden="true">
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke="#e7e5e4"
          strokeWidth={strokeWidth}
        />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke={colors.ring}
          strokeWidth={strokeWidth}
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={offset}
        />
      </svg>
      <span className={`absolute text-base font-bold tabular-nums ${colors.text}`}>
        {clamped}
      </span>
    </div>
  );
}

export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel = 'Delete Permanently',
  busy = false,
  onCancel,
  onConfirm,
}: {
  open: boolean;
  title: string;
  description: string;
  confirmLabel?: string;
  busy?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onCancel();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, busy, onCancel]);

  if (!open) return null;

  return (
    <div
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="confirm-dialog-title"
      aria-describedby="confirm-dialog-desc"
      className="fixed inset-0 z-50 flex items-center justify-center bg-stone-950/50 p-4 backdrop-blur-xs"
    >
      <div className="w-full max-w-md rounded-2xl border border-stone-200 bg-white p-6 shadow-xl">
        <div className="flex items-start gap-3.5">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-red-50 text-red-600 ring-1 ring-red-200">
            <AlertTriangleIcon className="h-5 w-5" />
          </span>
          <div className="flex-1">
            <h2 id="confirm-dialog-title" className="text-base font-semibold text-stone-900">
              {title}
            </h2>
            <p id="confirm-dialog-desc" className="mt-1 text-sm leading-relaxed text-stone-600">
              {description}
            </p>
          </div>
        </div>
        <div className="mt-6 flex justify-end gap-2.5">
          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            className="rounded-lg border border-stone-300 bg-white px-4 py-2 text-sm font-medium text-stone-700 hover:bg-stone-50 disabled:opacity-60"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={onConfirm}
            className="rounded-lg bg-red-600 px-4 py-2 text-sm font-semibold text-white hover:bg-red-700 disabled:opacity-60"
          >
            {busy ? 'Deleting...' : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

export function ImageLightbox({
  src,
  alt,
  caption,
  onClose,
}: {
  src: string | null;
  alt: string;
  caption?: string;
  onClose: () => void;
}) {
  useEffect(() => {
    if (!src) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [src, onClose]);

  if (!src) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={alt}
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center bg-stone-950/75 p-4 backdrop-blur-xs"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[92vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-stone-700 bg-stone-900 shadow-2xl"
      >
        <div className="flex items-center justify-between gap-3 border-b border-stone-800 px-4 py-3 text-stone-100">
          <p className="truncate text-sm font-medium">{caption || alt}</p>
          <div className="flex items-center gap-2">
            <a
              href={src}
              target="_blank"
              rel="noreferrer"
              className="rounded-lg border border-stone-700 px-3 py-1 text-xs font-medium text-stone-200 hover:bg-stone-800"
            >
              Open Raw Image
            </a>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close image viewer"
              className="rounded-lg border border-stone-700 p-1.5 text-stone-300 hover:bg-stone-800 hover:text-white"
            >
              <XIcon className="h-4 w-4" />
            </button>
          </div>
        </div>
        <div className="flex-1 overflow-auto bg-stone-950 p-4 text-center">
          <img src={src} alt={alt} className="mx-auto max-h-[78vh] w-auto rounded-lg border border-stone-800 object-contain" />
        </div>
      </div>
    </div>
  );
}
