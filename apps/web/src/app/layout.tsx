import type { Metadata } from 'next';
import Link from 'next/link';
import './globals.css';

export const metadata: Metadata = {
  title: 'A11yScope — WCAG 2.2 AA, Keyboard & NVDA Accessibility Platform',
  description: 'Stateful accessibility auditing for authenticated web applications.',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen bg-slate-50 text-slate-900 antialiased">
        <a href="#main-content" className="skip-link">
          Skip to main content
        </a>
        <header className="border-b border-slate-200 bg-white">
          <div className="mx-auto flex max-w-7xl items-center justify-between px-6 py-4">
            <Link href="/" className="text-xl font-bold tracking-tight text-slate-900">
              A11y<span className="text-blue-700">Scope</span>
            </Link>
            <nav aria-label="Primary Navigation" className="flex items-center gap-6 text-sm font-medium">
              <Link href="/" className="text-slate-700 hover:text-blue-700">
                Scans &amp; Launcher
              </Link>
              <span className="rounded-full bg-blue-50 px-3 py-1 text-xs font-semibold text-blue-800">
                WCAG 2.2 AA + NVDA
              </span>
            </nav>
          </div>
        </header>
        <main id="main-content" className="mx-auto max-w-7xl px-6 py-8">
          {children}
        </main>
      </body>
    </html>
  );
}
