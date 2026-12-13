import type { Metadata } from 'next';
import Link from 'next/link';
import { ShieldCheckIcon } from '../components/Icons';
import ThemeSwitcher from '../components/ThemeSwitcher';
import './globals.css';

export const metadata: Metadata = {
  title: 'A11yScope Enterprise — WCAG 2.2 AA, Keyboard & NVDA Accessibility Platform',
  description: 'Stateful accessibility auditing, keyboard focus mapping, and NVDA speech verification for authenticated web applications.',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" data-theme="indigo" suppressHydrationWarning>
      <body className="min-h-screen antialiased selection:bg-[var(--brand-soft)] selection:text-[var(--brand-text)]">
        <a href="#main-content" className="skip-link">
          Skip to main content
        </a>

        <header className="sticky top-0 z-40 border-b border-[var(--border-card)] bg-[var(--bg-header)] backdrop-blur-md">
          <div className="mx-auto flex h-16 max-w-7xl items-center justify-between gap-3 px-4 sm:px-6 lg:px-8">
            <div className="flex items-center gap-5">
              <Link href="/" className="group flex items-center gap-2.5 focus-visible:rounded-lg">
                <span
                  className="flex h-9 w-9 items-center justify-center rounded-xl text-white shadow-sm transition-transform group-hover:scale-105"
                  style={{ backgroundImage: 'var(--brand-gradient)' }}
                >
                  <ShieldCheckIcon className="h-5 w-5" />
                </span>
                <span className="flex flex-col">
                  <span className="text-base font-bold leading-none tracking-tight text-[var(--text-primary)]">
                    A11y<span style={{ color: 'var(--brand)' }}>Scope</span>
                  </span>
                  <span className="mt-0.5 text-[10px] font-semibold uppercase leading-none tracking-wider text-[var(--text-muted)]">
                    Compliance Cloud
                  </span>
                </span>
              </Link>

              <nav aria-label="Primary Navigation" className="hidden items-center gap-1 md:flex">
                <Link
                  href="/"
                  className="rounded-lg px-3 py-1.5 text-sm font-semibold text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                >
                  Workspace &amp; Scans
                </Link>
              </nav>
            </div>

            <div className="flex items-center gap-2.5">
              <div className="hidden items-center gap-2 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-3 py-1 text-xs font-semibold text-emerald-700 lg:flex">
                <span className="h-2 w-2 rounded-full bg-emerald-500" aria-hidden="true" />
                WCAG 2.2 AA · Virtual SR / NVDA
              </div>
              <ThemeSwitcher />
            </div>
          </div>
        </header>

        <main id="main-content" className="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8">
          {children}
        </main>

        <footer className="mt-16 border-t border-[var(--border-card)] bg-[var(--bg-header)] py-6">
          <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-2 px-4 text-xs text-[var(--text-muted)] sm:px-6 lg:px-8">
            <span>A11yScope Compliance Engine — Automated DOM, Focus, Interactive State, AXTree &amp; Multimodal Audits</span>
            <span>Standards: W3C WCAG 2.2 Level A &amp; AA · VPAT 2.5</span>
          </div>
        </footer>
      </body>
    </html>
  );
}
