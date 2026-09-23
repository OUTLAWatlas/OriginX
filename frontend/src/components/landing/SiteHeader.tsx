import { Link } from "react-router-dom";

interface SiteHeaderProps {
  nav?: boolean;
}

export function SiteHeader({ nav = true }: SiteHeaderProps) {
  return (
    <header className="flex flex-col gap-3 border-b border-rule px-6 py-4 sm:flex-row sm:items-center sm:justify-between">
      <Link to="/" className="min-w-0">
        <h1 className="text-sm font-semibold tracking-wide text-ink">OriginX</h1>
        <p className="truncate text-xs text-ink-faint">Provenance Ledger</p>
      </Link>

      {nav && (
        <nav className="flex flex-wrap items-center gap-x-6 gap-y-2 text-xs text-ink-soft">
          <a href="#how-it-works" className="hover:text-ink">
            How it works
          </a>
          <a href="#mechanisms" className="hover:text-ink">
            Protocol
          </a>
          <Link
            to="/app"
            className="rounded-sm border border-ink px-3 py-1.5 font-medium text-ink transition-colors hover:bg-ink hover:text-ground"
          >
            Open the portal
          </Link>
        </nav>
      )}
    </header>
  );
}
