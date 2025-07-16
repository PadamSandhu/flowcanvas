import type { Metadata } from 'next';
import Link from 'next/link';
import type { ReactNode } from 'react';
import './globals.css';

export const metadata: Metadata = {
  title: 'FlowCanvas — Visual DAG Workflow Runner',
  description:
    'Deterministic DAG orchestration with human-in-the-loop approval gates, Zod step contracts, and replay fixtures.'
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <div className="studio-shell">
          <header className="studio-header">
            <Link href="/" className="brand">
              <span className="brand-mark">FC</span>
              <span>flowcanvas</span>
            </Link>
            <nav className="studio-nav" aria-label="Studio navigation">
              <Link href="/" className="nav-link">
                Workflows &amp; Runs
              </Link>
              <Link href="/approvals" className="nav-link">
                Approval Gates
              </Link>
            </nav>
          </header>
          <main className="studio-main">{children}</main>
        </div>
      </body>
    </html>
  );
}
