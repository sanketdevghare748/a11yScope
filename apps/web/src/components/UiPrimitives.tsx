'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { AlertTriangleIcon, CheckCircleIcon, InfoIcon, ShieldCheckIcon, XIcon } from './Icons';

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

export type FeedbackVariant = 'error' | 'warning' | 'success' | 'info';

export interface ToastItem {
  id: string;
  variant: FeedbackVariant;
  title?: string;
  message: string;
}

const ALERT_STYLES: Record<
  FeedbackVariant,
  { wrapper: string; iconWrap: string; title: string; dismiss: string; defaultTitle: string }
> = {
  error: {
    wrapper: 'border-red-200/90 bg-red-50/95 text-red-950',
    iconWrap: 'bg-red-100 text-red-600 ring-1 ring-red-200',
    title: 'text-red-900',
    dismiss: 'text-red-500 hover:bg-red-100 hover:text-red-800',
    defaultTitle: 'Action Required',
  },
  warning: {
    wrapper: 'border-amber-300/90 bg-amber-50/95 text-amber-950',
    iconWrap: 'bg-amber-100 text-orange-600 ring-1 ring-amber-300',
    title: 'text-amber-950',
    dismiss: 'text-amber-700 hover:bg-amber-100 hover:text-amber-950',
    defaultTitle: 'Heads Up',
  },
  success: {
    wrapper: 'border-emerald-200/90 bg-emerald-50/95 text-emerald-950',
    iconWrap: 'bg-emerald-100 text-emerald-600 ring-1 ring-emerald-200',
    title: 'text-emerald-900',
    dismiss: 'text-emerald-600 hover:bg-emerald-100 hover:text-emerald-900',
    defaultTitle: 'Completed',
  },
  info: {
    wrapper: 'border-orange-200/90 bg-orange-50/95 text-stone-900',
    iconWrap: 'bg-orange-100 text-orange-600 ring-1 ring-orange-200',
    title: 'text-stone-900',
    dismiss: 'text-stone-500 hover:bg-orange-100 hover:text-stone-900',
    defaultTitle: 'Notice',
  },
};

function FeedbackIcon({ variant }: { variant: FeedbackVariant }) {
  if (variant === 'error' || variant === 'warning') {
    return <AlertTriangleIcon className="h-4 w-4" />;
  }
  if (variant === 'success') {
    return <CheckCircleIcon className="h-4 w-4" />;
  }
  return <ShieldCheckIcon className="h-4 w-4" />;
}

export function AlertBanner({
  variant,
  title,
  message,
  onDismiss,
  compact = false,
  className = '',
}: {
  variant: FeedbackVariant;
  title?: string;
  message: string;
  onDismiss?: () => void;
  compact?: boolean;
  className?: string;
}) {
  const style = ALERT_STYLES[variant];
  const isUrgent = variant === 'error' || variant === 'warning';

  return (
    <div
      role={isUrgent ? 'alert' : 'status'}
      aria-live={variant === 'error' ? 'assertive' : 'polite'}
      className={`flex items-start justify-between gap-3 rounded-xl border ${
        compact ? 'px-3.5 py-2.5' : 'px-4 py-3'
      } shadow-[0_1px_2px_rgba(28,25,23,0.04)] ${style.wrapper} ${className}`}
    >
      <div className="flex min-w-0 items-start gap-3">
        <span className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ${style.iconWrap}`}>
          <FeedbackIcon variant={variant} />
        </span>
        <div className="min-w-0 text-xs leading-relaxed sm:text-[13px]">
          {title && <p className={`font-semibold ${style.title}`}>{title}</p>}
          <p className={title ? 'mt-0.5 opacity-90' : 'pt-1 font-medium'}>{message}</p>
        </div>
      </div>
      {onDismiss && (
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss notification"
          className={`shrink-0 rounded-lg p-1 transition-colors ${style.dismiss}`}
        >
          <XIcon className="h-4 w-4" />
        </button>
      )}
    </div>
  );
}

export function ToastStack({
  toasts,
  onDismiss,
}: {
  toasts: ToastItem[];
  onDismiss: (id: string) => void;
}) {
  if (toasts.length === 0) return null;

  return (
    <div
      aria-label="Notifications"
      className="pointer-events-none fixed bottom-5 right-5 z-50 flex w-full max-w-sm flex-col gap-2.5 px-4 sm:px-0"
    >
      {toasts.map((toast) => {
        const style = ALERT_STYLES[toast.variant];
        const isUrgent = toast.variant === 'error' || toast.variant === 'warning';
        return (
          <div
            key={toast.id}
            role={isUrgent ? 'alert' : 'status'}
            aria-live={toast.variant === 'error' ? 'assertive' : 'polite'}
            className={`pointer-events-auto flex items-start justify-between gap-3 rounded-xl border px-4 py-3 shadow-lg backdrop-blur-sm transition-all ${style.wrapper}`}
          >
            <div className="flex min-w-0 items-start gap-3">
              <span className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ${style.iconWrap}`}>
                <FeedbackIcon variant={toast.variant} />
              </span>
              <div className="min-w-0 text-xs leading-relaxed">
                <p className={`font-semibold ${style.title}`}>{toast.title || style.defaultTitle}</p>
                <p className="mt-0.5 opacity-90">{toast.message}</p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => onDismiss(toast.id)}
              aria-label="Dismiss notification"
              className={`shrink-0 rounded-lg p-1 transition-colors ${style.dismiss}`}
            >
              <XIcon className="h-3.5 w-3.5" />
            </button>
          </div>
        );
      })}
    </div>
  );
}

export function FieldError({ id, message }: { id: string; message?: string | null }) {
  if (!message) return null;
  return (
    <p id={id} role="alert" className="mt-1.5 flex items-center gap-1.5 text-xs font-medium text-red-600">
      <AlertTriangleIcon className="h-3.5 w-3.5 shrink-0" />
      <span>{message}</span>
    </p>
  );
}

export function validateHttpUrl(rawValue: string, fieldLabel = 'URL'): string | null {
  const trimmed = rawValue.trim();
  if (!trimmed) {
    return `Enter a valid ${fieldLabel} (for example, https://example.com).`;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return `${fieldLabel} must start with http:// or https://.`;
    }
    if (!parsed.hostname) {
      return `Enter a valid ${fieldLabel} hostname.`;
    }
    return null;
  } catch {
    return `Enter a full ${fieldLabel} starting with http:// or https://.`;
  }
}

export function InfoTooltip({
  label,
  title,
  description,
  points,
  align = 'left',
}: {
  label: string;
  title: string;
  description: string;
  points?: string[];
  align?: 'left' | 'right' | 'center';
}) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const panelId = useId();

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const alignClass =
    align === 'right'
      ? 'right-0'
      : align === 'center'
        ? 'left-1/2 -translate-x-1/2'
        : 'left-0';

  return (
    <div
      ref={wrapRef}
      className="relative inline-flex items-center"
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
    >
      <button
        type="button"
        aria-label={label}
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((v) => !v)}
        onFocus={() => setOpen(true)}
        onBlur={(e) => {
          if (!wrapRef.current?.contains(e.relatedTarget as Node)) {
            setOpen(false);
          }
        }}
        className={`inline-flex h-5 w-5 items-center justify-center rounded-full transition-colors ${
          open
            ? 'bg-orange-100 text-orange-700'
            : 'text-stone-400 hover:bg-amber-50 hover:text-orange-600'
        }`}
      >
        <InfoIcon className="h-3.5 w-3.5" />
      </button>

      {open && (
        <div
          id={panelId}
          role="dialog"
          aria-label={title}
          className={`absolute top-full z-40 mt-2 w-72 rounded-xl border border-stone-200/90 bg-white p-3.5 text-left shadow-xl ring-1 ring-stone-900/5 ${alignClass}`}
        >
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full bg-orange-500" aria-hidden="true" />
              <p className="text-xs font-semibold text-stone-900">{title}</p>
            </div>
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label="Close info popover"
              className="rounded p-0.5 text-stone-400 hover:bg-stone-100 hover:text-stone-700"
            >
              <XIcon className="h-3 w-3" />
            </button>
          </div>
          <p className="mt-1.5 text-[11px] leading-relaxed text-stone-600">{description}</p>
          {points && points.length > 0 && (
            <ul className="mt-2 space-y-1 border-t border-stone-100 pt-2 text-[11px] text-stone-600">
              {points.map((pt) => (
                <li key={pt} className="flex items-start gap-1.5">
                  <span className="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-amber-500" aria-hidden="true" />
                  <span>{pt}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
