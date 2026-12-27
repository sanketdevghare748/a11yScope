import type { Metadata } from 'next';
import Link from 'next/link';
import { AxLoomIcon } from '../components/Icons';
import SessionControls from '../components/SessionControls';
import './globals.css';

export const metadata: Metadata = {
  title: 'AxLoom — WCAG 2.2 AA, Keyboard & Screen Reader Compliance Platform',
  description: 'Stateful accessibility auditing weaving DOM rules, keyboard focus maps, AXTree speech verification, and multimodal vision AI for authenticated web apps.',
};

const APP_VERSION = process.env.NEXT_PUBLIC_APP_VERSION || '0.1.0';
const APP_COMMIT = process.env.NEXT_PUBLIC_APP_COMMIT || '';
const VERSION_LABEL = APP_COMMIT && APP_COMMIT !== 'local' ? `v${APP_VERSION} (${APP_COMMIT})` : `v${APP_VERSION}`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen antialiased selection:bg-amber-200/70 selection:text-stone-950">
        <a href="#main-content" className="skip-link">
          Skip to main content
        </a>

        <header className="sticky top-0 z-40 border-b border-stone-200/90 bg-white/88 backdrop-blur-md">
          <div className="mx-auto flex h-16 max-w-7xl items-center justify-between gap-4 px-4 sm:px-6 lg:px-8">
            <div className="flex items-center gap-7">
              <Link href="/" className="group flex items-center gap-2.5 focus-visible:rounded-lg">
                <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-gradient-to-br from-orange-700 via-orange-600 to-amber-500 text-white shadow-sm shadow-orange-700/25 ring-1 ring-orange-800/15 transition-transform group-hover:scale-105">
                  <AxLoomIcon className="h-4.5 w-4.5" />
                </span>
                <span className="text-[17px] font-bold tracking-tight text-stone-900">
                  Ax<span className="text-orange-600">Loom</span>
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

            <div className="flex items-center gap-2.5 sm:gap-3">
              <div className="hidden items-center gap-2 rounded-full border border-amber-200 bg-amber-50/90 px-3 py-1 text-xs font-medium text-amber-900 lg:flex">
                <span className="h-1.5 w-1.5 rounded-full bg-orange-500" aria-hidden="true" />
                WCAG 2.2 AA · Virtual SR &amp; NVDA
              </div>
              <SessionControls />
            </div>
          </div>
        </header>

        <main id="main-content" className="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8">
          {children}
        </main>

        <footer className="mt-16 border-t border-stone-200/80 bg-white/75 py-6">
          <div className="mx-auto flex max-w-7xl flex-col items-start justify-between gap-3 px-4 text-xs text-stone-500 sm:flex-row sm:items-center sm:px-6 lg:px-8">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-semibold text-stone-900">
                Ax<span className="text-orange-600">Loom</span>
              </span>
              <span className="text-stone-300" aria-hidden="true">·</span>
              <span>Stateful DOM, Keyboard Focus, AXTree &amp; Multimodal Accessibility Auditing</span>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <span
                title={`Deployed build: ${VERSION_LABEL}`}
                className="rounded-full border border-stone-200 bg-stone-50 px-2.5 py-0.5 font-mono text-[11px] font-medium text-stone-700"
              >
                {VERSION_LABEL}
              </span>
              <span className="rounded-full border border-stone-200 bg-stone-50 px-2.5 py-0.5 text-[11px] font-medium text-stone-600">
                W3C WCAG 2.2 AA · VPAT 2.5
              </span>
              <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-200 bg-amber-50/90 px-3 py-0.5 text-[11px] font-medium text-amber-950">
                Developed by{' '}
                <a
                  href="https://github.com/sanketdevghare748/a11yScope"
                  target="_blank"
                  rel="noreferrer"
                  className="font-semibold text-orange-700 hover:underline"
                >
                  Sanket Devghare
                </a>
              </span>
            </div>
          </div>
        </footer>
      </body>
    </html>
  );
}
