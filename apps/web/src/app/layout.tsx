import type { Metadata } from 'next';
import Link from 'next/link';
import { ShieldCheckIcon } from '../components/Icons';
import './globals.css';

export const metadata: Metadata = {
  title: 'A11yScope Enterprise — WCAG 2.2 AA & Screen Reader Compliance Platform',
  description: 'Stateful accessibility auditing, keyboard focus mapping, and NVDA speech verification for authenticated web applications.',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen bg-slate-50/80 text-slate-900 antialiased selection:bg-blue-100 selection:text-blue-900">
        <a href="#main-content" className="skip-link">
          Skip to main content
        </a>

        <header className="sticky top-0 z-40 border-b border-slate-200/90 bg-white/95 backdrop-blur-md">
          <div className="mx-auto flex h-16 max-w-7xl items-center justify-between gap-4 px-4 sm:px-6 lg:px-8">
            <div className="flex items-center gap-6">
              <Link href="/" className="group flex items-center gap-2.5 focus-visible:rounded-lg">
                <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-blue-600 to-indigo-700 text-white shadow-sm shadow-blue-600/20 transition-transform group-hover:scale-[1.03]">
                  <ShieldCheckIcon className="h-5 w-5" />
                </span>
                <span className="flex flex-col">
                  <span className="text-base font-bold tracking-tight text-slate-900 leading-none">
                    A11y<span className="text-blue-700">Scope</span>
                  </span>
                  <span className="mt-0.5 text-[10px] font-semibold uppercase tracking-wider text-slate-500 leading-none">
                    Accessibility Cloud
                  </span>
                </span>
              </Link>

              <nav aria-label="Primary Navigation" className="hidden items-center gap-1 sm:flex">
                <Link
                  href="/"
                  className="rounded-lg px-3 py-1.5 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-100 hover:text-slate-950"
                >
                  Workspace &amp; Scans
                </Link>
              </nav>
            </div>

            <div className="flex items-center gap-3">
              <div className="hidden items-center gap-2 rounded-full border border-emerald-200 bg-emerald-50/80 px-3 py-1 text-xs font-medium text-emerald-800 md:flex">
                <span className="h-2 w-2 rounded-full bg-emerald-500" aria-hidden="true" />
                WCAG 2.2 AA · Virtual SR / NVDA
              </div>
              <div className="flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-semibold text-slate-700">
                <span className="h-2 w-2 rounded-full bg-blue-600" aria-hidden="true" />
                Default Workspace
              </div>
            </div>
          </div>
        </header>

        <main id="main-content" className="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8">
          {children}
        </main>

        <footer className="mt-16 border-t border-slate-200/80 bg-white/60 py-6">
          <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-2 px-4 text-xs text-slate-500 sm:px-6 lg:px-8">
            <span>A11yScope Compliance Engine — Automated DOM, Focus, Interactive State, AXTree &amp; Multimodal Audits</span>
            <span>Standards: W3C WCAG 2.2 Level A &amp; AA · VPAT 2.5</span>
          </div>
        </footer>
      </body>
    </html>
  );
}
