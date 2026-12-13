'use client';

import { useEffect, useState } from 'react';
import { PaletteIcon } from './Icons';

export type SaaSTheme = 'indigo' | 'ocean' | 'emerald' | 'midnight';

const THEMES: Array<{ id: SaaSTheme; label: string; swatch: string }> = [
  { id: 'indigo', label: 'Indigo', swatch: '#4f46e5' },
  { id: 'ocean', label: 'Ocean', swatch: '#0284c7' },
  { id: 'emerald', label: 'Emerald', swatch: '#059669' },
  { id: 'midnight', label: 'Dark', swatch: '#1e293b' },
];

const STORAGE_KEY = 'a11yscope-theme';

export default function ThemeSwitcher() {
  const [theme, setTheme] = useState<SaaSTheme>('indigo');

  useEffect(() => {
    const saved = window.localStorage.getItem(STORAGE_KEY) as SaaSTheme | null;
    if (saved && THEMES.some((t) => t.id === saved)) {
      setTheme(saved);
      document.documentElement.dataset.theme = saved;
    } else {
      document.documentElement.dataset.theme = 'indigo';
    }
  }, []);

  function selectTheme(next: SaaSTheme) {
    setTheme(next);
    document.documentElement.dataset.theme = next;
    window.localStorage.setItem(STORAGE_KEY, next);
  }

  return (
    <div
      role="group"
      aria-label="Color Theme"
      className="flex items-center gap-1 rounded-xl border border-[var(--border-card)] bg-[var(--bg-subtle)] p-1 shadow-2xs"
    >
      <span className="hidden items-center gap-1 pl-1.5 pr-1 text-[11px] font-semibold text-[var(--text-muted)] md:inline-flex">
        <PaletteIcon className="h-3.5 w-3.5 text-[var(--brand)]" />
        Theme
      </span>
      {THEMES.map((t) => {
        const active = theme === t.id;
        return (
          <button
            key={t.id}
            type="button"
            aria-pressed={active}
            title={`Switch to ${t.label} theme`}
            onClick={() => selectTheme(t.id)}
            className={`inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-xs font-semibold transition-all ${
              active
                ? 'bg-[var(--bg-card)] text-[var(--text-primary)] shadow-xs ring-1 ring-[var(--brand)]'
                : 'text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
            }`}
          >
            <span
              className="h-2.5 w-2.5 rounded-full ring-1 ring-black/15"
              style={{ backgroundColor: t.swatch }}
              aria-hidden="true"
            />
            <span className="hidden sm:inline">{t.label}</span>
          </button>
        );
      })}
    </div>
  );
}
