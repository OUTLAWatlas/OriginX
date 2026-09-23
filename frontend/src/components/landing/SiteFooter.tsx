import { Link } from "react-router-dom";

export function SiteFooter() {
  return (
    <footer className="border-t border-rule px-6 py-10">
      <div className="mx-auto flex max-w-3xl flex-col gap-6">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <div className="text-sm font-semibold tracking-wide text-ink">OriginX</div>
            <div className="text-xs text-ink-faint">Provenance Ledger</div>
          </div>
          <nav className="flex flex-wrap gap-x-5 gap-y-2 text-xs text-ink-soft">
            <Link to="/app" className="hover:text-ink">
              Open the portal
            </Link>
            <Link to="/privacy" className="hover:text-ink">
              Privacy policy
            </Link>
            <Link to="/terms" className="hover:text-ink">
              Terms and conditions
            </Link>
          </nav>
        </div>
        <p className="max-w-2xl text-xs leading-relaxed text-ink-faint">
          OriginX is an academic research project in active development. Figures on this page describe the current
          implementation and its local/testnet deployment, not a production system. No real-world data has been
          processed and no rewards have been paid out.
        </p>
      </div>
    </footer>
  );
}
