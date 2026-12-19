import type { Metadata } from 'next';
import Link from 'next/link';
import { ShieldCheckIcon } from '../components/Icons';
import './globals.css';

export const metadata: Metadata = {
  title: 'AccessFlow — WCAG 2.2 AA & Screen Reader Compliance Platform',
  description: 'Stateful accessibility auditing, keyboard focus mapping, and NVDA speech verification for authenticated web applications.',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen antialiased selection:bg-amber-200/70 selection:text-stone-950">
        <a href="#main-content" className="skip-link">
          Skip to main content
        </a>

        <header className="sticky top-0 z-40 border-b border-stone-200/90 bg-white/85 backdrop-blur-md">
          <div className="mx-auto flex h-16 max-w-7xl items-center justify-between gap-4 px-4 sm:px-6 lg:px-8">
            <div className="flex items-center gap-7">
              <Link href="/" className="group flex items-center gap-2.5 focus-visible:rounded-lg">
                <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-gradient-to-br from-orange-500 via-orange-600 to-amber-500 text-white shadow-sm shadow-orange-600/25 transition-transform group-hover:scale-105">
                  <ShieldCheckIcon className="h-4.5 w-4.5" />
                </span>
                <span className="text-[17px] font-bold tracking-tight text-stone-900">
                  Access<span className="text-orange-600">Flow</span>
                </span>
              </Link>

              <nav aria-label="Primary Navigation" className="hidden items-center gap-1 sm:flex">
                <Link
                  href="/"
                  className="rounded-lg px-3 py-1.5 text-sm font-medium text-stone-700 hover:bg-amber-50 hover:text-orange-700"
                >
                  Overview
                </Link>
                <Link
                  href="/#history-heading"
                  className="rounded-lg px-3 py-1.5 text-sm font-medium text-stone-600 hover:bg-amber-50 hover:text-orange-700"
                >
                  Audit History
                </Link>
              </nav>
            </div>

            <div className="flex items-center gap-3">
              <div className="hidden items-center gap-2 rounded-full border border-amber-200 bg-amber-50/90 px-3 py-1 text-xs font-medium text-amber-900 sm:flex">
                <span className="h-1.5 w-1.5 rounded-full bg-orange-500" aria-hidden="true" />
                WCAG 2.2 AA · Virtual SR &amp; NVDA
              </div>
            </div>
          </div>
        </header>

        <main id="main-content" className="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8">
          {children}
        </main>

        <footer className="mt-16 border-t border-stone-200/80 bg-white/60 py-6">
          <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-2 px-4 text-xs text-stone-500 sm:px-6 lg:px-8">
            <span>AccessFlow — Stateful DOM, Keyboard Focus, AXTree &amp; Multimodal Accessibility Auditing</span>
            <span>W3C WCAG 2.2 Level A &amp; AA · VPAT 2.5</span>
          </div>
        </footer>
      </body>
    </html>
  );
}
