import { useMemo, useState } from "react";
import type { Contract } from "ethers";
import { Link } from "react-router-dom";

import { ConnectWallet } from "./components/ConnectWallet";
import { Wordmark } from "./components/Wordmark";
import { contributorRegistry, disputeGame, merkleDistributor, modelMarketplace, rewardToken } from "./lib/contracts";
import { connectWallet, type ConnectedWallet } from "./lib/wallet";
import { DisputeGamePage } from "./pages/DisputeGame";
import { Marketplace } from "./pages/Marketplace";
import { OperatorConsole } from "./pages/OperatorConsole";
import { ContributorPortal } from "./pages/ContributorPortal";
import { TagDetail } from "./pages/TagDetail";

type View = "register" | "detail" | "market" | "dispute" | "operator";

export default function PortalApp() {
  const [wallet, setWallet] = useState<ConnectedWallet | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [connectError, setConnectError] = useState<string | null>(null);
  const [roundId, setRoundId] = useState(1);
  const [view, setView] = useState<View>("register");

  const registry: Contract | null = useMemo(() => (wallet ? contributorRegistry(wallet.signer) : null), [wallet]);
  const distributor: Contract | null = useMemo(() => (wallet ? merkleDistributor(wallet.signer) : null), [wallet]);
  const marketplace: Contract | null = useMemo(() => (wallet ? modelMarketplace(wallet.signer) : null), [wallet]);
  const token: Contract | null = useMemo(() => (wallet ? rewardToken(wallet.signer) : null), [wallet]);
  const game: Contract | null = useMemo(() => (wallet ? disputeGame(wallet.signer) : null), [wallet]);

  async function handleConnect() {
    setConnecting(true);
    setConnectError(null);
    try {
      setWallet(await connectWallet());
    } catch (err) {
      setConnectError(err instanceof Error ? err.message : "Could not connect wallet");
    } finally {
      setConnecting(false);
    }
  }

  return (
    <div className="min-h-screen bg-ground">
      <header className="flex flex-col gap-3 border-b border-rule px-6 py-4 sm:flex-row sm:items-center sm:justify-between">
        <Link to="/" className="min-w-0" aria-label="OriginX home">
          <Wordmark size="sm" subtitle={false} />
          <p className="mt-1 truncate text-[9px] font-medium uppercase tracking-[0.14em] text-ink-faint">
            Provenance Ledger: contributor portal
          </p>
        </Link>
        <div className="flex items-center gap-5">
          <nav className="flex items-center gap-1 text-xs">
            {([["register", "Register"], ["market", "Marketplace"], ["dispute", "Dispute"], ["operator", "Operator"]] as const).map(([key, label]) => (
              <button
                key={key}
                onClick={() => setView(key)}
                className={
                  (view === key || (key === "register" && view === "detail")
                    ? "border-ink bg-ink text-ground "
                    : "border-rule text-ink-soft hover:border-ink hover:text-ink ") +
                  "rounded-sm border px-2.5 py-1 font-medium transition-colors"
                }
              >
                {label}
              </button>
            ))}
          </nav>
          <label className="flex items-center gap-2 text-xs text-ink-faint">
            Round
            <input
              type="number"
              min={1}
              value={roundId}
              onChange={(e) => setRoundId(Math.max(1, Number(e.target.value) || 1))}
              className="tabular w-14 border border-rule bg-ground-raised px-1.5 py-1 text-ink"
            />
          </label>
          <ConnectWallet
            address={wallet?.address ?? null}
            isDevFallback={wallet?.isDevFallback ?? false}
            connecting={connecting}
            onConnect={handleConnect}
          />
        </div>
      </header>

      <main className="mx-auto max-w-2xl px-6 py-10">
        {connectError && <p className="mb-4 text-sm text-tag-ink">{connectError}</p>}

        {!wallet || !registry || !distributor || !marketplace || !token ? (
          <div className="border border-dashed border-rule-strong px-6 py-16 text-center">
            <p className="text-sm text-ink-soft">Connect a wallet to open or review your custody chain.</p>
          </div>
        ) : view === "operator" ? (
          <OperatorConsole
            roundId={roundId}
            signer={wallet.signer}
            address={wallet.address}
            onRoundIdChange={setRoundId}
          />
        ) : view === "dispute" ? (
          <DisputeGamePage roundId={roundId} signer={wallet.signer} address={wallet.address} />
        ) : view === "market" ? (
          <Marketplace
            roundId={roundId}
            address={wallet.address}
            marketplace={marketplace!}
            token={token!}
            game={game!}
          />
        ) : view === "register" ? (
          <ContributorPortal
            roundId={roundId}
            address={wallet.address}
            contributorRegistry={registry}
            onOpenTag={() => setView("detail")}
          />
        ) : (
          <TagDetail
            roundId={roundId}
            address={wallet.address}
            contributorRegistry={registry}
            onOpenMarket={() => setView("market")}
            onBack={() => setView("register")}
          />
        )}
      </main>
    </div>
  );
}
