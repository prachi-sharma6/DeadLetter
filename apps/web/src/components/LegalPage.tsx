import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { useClientConfig } from '../lib/client-config';
import { Logo } from './Logo';

export const SOURCE = 'https://github.com/prachi-sharma6/DeadLetter';
/** The date the current wording took effect; change it whenever the text changes. */
export const LEGAL_UPDATED = '22 December 2026';

/** How to reach the operator: the configured support email, otherwise the project's public issue tracker. */
export function Contact() {
  const config = useClientConfig();
  const email = config.data?.supportEmail;
  return email ? (
    <a className="link" href={`mailto:${email}`}>
      {email}
    </a>
  ) : (
    <a className="link" href={`${SOURCE}/issues`} target="_blank" rel="noreferrer">
      the project's GitHub issues page
    </a>
  );
}

export function LegalSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-xl font-semibold">{title}</h2>
      {children}
    </section>
  );
}

/** Shared frame of the public Privacy Policy and Terms of Service pages. */
export function LegalPage({ title, intro, children }: { title: string; intro: ReactNode; children: ReactNode }) {
  return (
    <div className="min-h-full">
      <header className="border-b border-line bg-panel">
        <div className="mx-auto flex h-16 max-w-3xl items-center justify-between gap-6 px-6">
          <Link to="/" className="text-lg">
            <Logo />
          </Link>
          <nav aria-label="Legal" className="flex gap-5 text-sm font-medium">
            <Link className="text-muted hover:text-fg" to="/privacy">
              Privacy
            </Link>
            <Link className="text-muted hover:text-fg" to="/terms">
              Terms
            </Link>
          </nav>
        </div>
      </header>
      <main className="mx-auto flex max-w-3xl flex-col gap-8 px-6 py-12 text-[15px] leading-relaxed [&_li]:ml-5 [&_li]:list-disc [&_ul]:flex [&_ul]:flex-col [&_ul]:gap-1.5">
        <div className="flex flex-col gap-3">
          <h1 className="text-3xl font-bold sm:text-4xl">{title}</h1>
          <p className="text-sm text-muted">Last updated: {LEGAL_UPDATED}</p>
          <div className="text-muted">{intro}</div>
        </div>
        {children}
      </main>
      <footer className="border-t border-line bg-panel">
        <div className="mx-auto flex max-w-3xl flex-wrap gap-x-6 gap-y-2 px-6 py-6 text-sm text-muted">
          <span>© {new Date().getFullYear()} DeadLetter</span>
          <Link className="hover:text-fg" to="/privacy">
            Privacy Policy
          </Link>
          <Link className="hover:text-fg" to="/terms">
            Terms of Service
          </Link>
          <a className="hover:text-fg" href={SOURCE} target="_blank" rel="noreferrer">
            Source code
          </a>
        </div>
      </footer>
    </div>
  );
}
