import { useCallback, useEffect, useState } from "react";
import type { Contract } from "ethers";
import { formatEther, parseEther } from "ethers";

import { CopyField } from "../components/CopyField";
import { Stamp } from "../components/Stamp";
import { getRoundStatus, type RoundStatus } from "../lib/api";
import { shortAddress } from "../lib/format";
import {
  claim,
  disputePurchase,
  fetchChainNowMs,
  fetchClaimable,
  fetchMyPurchases,
  fetchRoundShares,
  purchaseAccess,
  settlePurchase,
  type Purchase,
  type RoundShares,
} from "../lib/marketplace";

interface MarketplaceProps {
  roundId: number;
  address: string;
  marketplace: Contract;
  token: Contract;
  /** The buyer's own wallet on the dispute game, for challenging a purchase. */
  game: Contract;
}

type Busy = null | "approving" | "purchasing" | "settling" | "claiming" | "disputing";

function countdown(ms: number, nowMs: number): string {
  const left = ms - nowMs;
  if (left <= 0) return "ready to settle";
  const hours = Math.floor(left / 3_600_000);
  const minutes = Math.floor((left % 3_600_000) / 60_000);
  return hours > 0 ? `${hours}h ${minutes}m remaining` : `${minutes}m remaining`;
}

export function Marketplace({ roundId, address, marketplace, token, game }: MarketplaceProps) {
  const [shares, setShares] = useState<RoundShares | null>(null);
  const [purchases, setPurchases] = useState<Purchase[]>([]);
  const [claimable, setClaimable] = useState<bigint>(0n);
  const [balance, setBalance] = useState<bigint>(0n);
  const [amount, setAmount] = useState("100");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<Busy>(null);
  const [error, setError] = useState<string | null>(null);
  const [roundMissing, setRoundMissing] = useState(false);
  const [chainNowMs, setChainNowMs] = useState(() => Date.now());
  const [round, setRound] = useState<RoundStatus | null>(null);
  const [oracleReachable, setOracleReachable] = useState(true);

  const refresh = useCallback(async () => {
    setError(null);
    try {
      // Same gate the portal uses: a round the oracle never heard of must not
      // render on-chain state as if it belonged to that round.
      // Everything this page shows -- the locked split, purchases, earnings --
      // is read from the chain. The oracle is needed only to open a dispute, so
      // an oracle that is asleep or unreachable costs the Dispute button and
      // nothing else.
      let status: RoundStatus | null = null;
      try {
        status = await getRoundStatus(roundId);
        setOracleReachable(true);
      } catch (err) {
        if (err instanceof Error && err.message.includes("not found")) throw new Error("__missing__");
        setOracleReachable(false);
      }
      setRoundMissing(false);
      setRound(status);
      const [s, p, c, b, now] = await Promise.all([
        fetchRoundShares(marketplace, roundId),
        fetchMyPurchases(marketplace, address),
        fetchClaimable(marketplace, address),
        token.balanceOf(address),
        fetchChainNowMs(marketplace),
      ]);
      setChainNowMs(now);
      setShares(s);
      setPurchases(p);
      setClaimable(c);
      setBalance(b);
    } catch (err) {
      if (err instanceof Error && err.message === "__missing__") setRoundMissing(true);
      else setError(err instanceof Error ? err.message : "Could not read the marketplace");
    } finally {
      setLoading(false);
    }
  }, [roundId, address, marketplace, token]);

  useEffect(() => {
    setLoading(true);
    refresh();
  }, [refresh]);

  async function run(label: Busy, fn: () => Promise<void>) {
    setBusy(label);
    setError(null);
    try {
      await fn();
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Transaction failed");
    } finally {
      setBusy(null);
    }
  }

  if (loading) return <p className="text-sm text-ink-faint">Reading the marketplace…</p>;

  if (roundMissing) {
    return (
      <p className="border border-rule bg-ground-raised px-4 py-6 text-sm text-ink-soft">
        No record for round {roundId}: the oracle has no round with this number, so there is nothing to buy.
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-8">
      <div className="flex items-baseline justify-between">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-ink">Marketplace</h2>
        <span className="tabular text-xs text-ink-faint">round {roundId}</span>
      </div>

      {error && (
        <div className="border border-tag-ink/30 bg-tag-soft/50 px-4 py-3">
          <p className="text-sm text-tag-ink">{error}</p>
        </div>
      )}

      {/* The locked split: what a purchase actually buys into. */}
      <section className="border border-rule bg-ground-raised p-6">
        <h3 className="text-sm font-semibold text-ink">This round&rsquo;s locked split</h3>
        {!shares?.locked ? (
          <p className="mt-2 text-sm text-ink-soft">
            Shares are not locked yet. Until the operator posts them, this round cannot be purchased: there is
            no agreed split to pay into.
          </p>
        ) : (
          <>
            <p className="mt-1 text-xs text-ink-soft">
              Permanent. Every purchase from here on divides by exactly these shares.
            </p>
            <ul className="mt-4 flex flex-col">
              {shares.contributors.map((c) => (
                <li
                  key={c.address}
                  className="flex items-center justify-between gap-4 border-t border-rule py-2.5 first:border-t-0"
                >
                  <span className="tabular text-xs text-ink-soft">{shortAddress(c.address)}</span>
                  <span className="flex items-center gap-3">
                    <span className="h-1.5 bg-tag" style={{ width: `${(c.bps / 10000) * 160}px` }} />
                    <span className="tabular w-20 text-right text-sm text-ink">
                      {(c.bps / 100).toFixed(2)}%
                    </span>
                  </span>
                </li>
              ))}
            </ul>
          </>
        )}
      </section>

      {/* Buy */}
      {shares?.locked && (
        <section className="border border-rule bg-ground-raised p-6">
          <h3 className="text-sm font-semibold text-ink">Purchase access</h3>
          <p className="mt-1 text-xs text-ink-soft">
            Payment is held for two days before it reaches contributors. During the hold you can dispute it; after
            it, anyone can settle it. Your balance: <span className="tabular">{formatEther(balance)} TRT</span>.
          </p>
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <label className="flex items-center gap-2 text-xs text-ink-faint">
              Amount
              <input
                type="number"
                min="0"
                step="1"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                className="tabular w-28 border border-rule bg-ground px-2 py-1.5 text-ink"
              />
              TRT
            </label>
            <button
              disabled={busy !== null || !amount || Number(amount) <= 0}
              onClick={() =>
                run("purchasing", () =>
                  purchaseAccess(marketplace, token, address, roundId, parseEther(amount), (step) => setBusy(step)),
                )
              }
              className="border border-tag bg-tag px-4 py-2 text-sm font-medium text-ground transition-opacity hover:opacity-90 disabled:opacity-50"
            >
              {busy === "approving" ? "Approving…" : busy === "purchasing" ? "Purchasing…" : "Purchase access"}
            </button>
          </div>
        </section>
      )}

      {/* Purchases in flight */}
      <section className="border border-rule bg-ground-raised p-6">
        <h3 className="text-sm font-semibold text-ink">Your purchases</h3>
        {!oracleReachable && (
          <p className="mt-2 text-xs leading-relaxed text-ink-faint">
            The oracle is not reachable, so a purchase cannot be disputed from here. Everything else on this
            page is read from the chain and is unaffected.
          </p>
        )}
        {purchases.length === 0 ? (
          <p className="mt-2 text-sm text-ink-soft">Nothing purchased from this marketplace yet.</p>
        ) : (
          <ul className="mt-4 flex flex-col">
            {purchases.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-rule py-3 first:border-t-0">
                <span className="tabular shrink-0 text-xs font-semibold text-tag">P-{String(p.id).padStart(5, "0")}</span>
                <span className="tabular shrink-0 text-sm text-ink">{formatEther(p.amount)} TRT</span>
                <span className="min-w-0 flex-1 text-xs text-ink-faint">
                  round {p.roundId} ·{" "}
                  {p.state === "held" ? countdown(p.releaseAtMs, chainNowMs) : p.state === "disputed" ? `disputed (#${p.disputeId})` : p.state}
                </span>
                {p.state === "held" && chainNowMs < p.releaseAtMs && (
                  <button
                    disabled={busy !== null || !round?.eval_trace_root}
                    title={
                      round?.eval_trace_root
                        ? "Opens a dispute over this round and holds the payment until it resolves"
                        : oracleReachable
                          ? "The oracle has published no trace for this round, so there is nothing to dispute"
                          : "Disputing needs the oracle, which is not reachable right now"
                    }
                    onClick={() =>
                      run("disputing", async () => {
                        await disputePurchase(game, marketplace, p, round!.eval_trace_root!, round!.n_steps!);
                      })
                    }
                    className="shrink-0 rounded-sm border border-rule px-3 py-1.5 text-xs font-medium text-ink-soft transition-colors hover:border-ink hover:text-ink disabled:opacity-40"
                  >
                    {busy === "disputing" ? "Opening…" : "Dispute"}
                  </button>
                )}
                {p.state === "held" && chainNowMs >= p.releaseAtMs && (
                  <button
                    disabled={busy !== null}
                    onClick={() => run("settling", () => settlePurchase(marketplace, p.id))}
                    className="shrink-0 rounded-sm border border-ink px-3 py-1.5 text-xs font-medium text-ink transition-colors hover:bg-ink hover:text-ground disabled:opacity-50"
                  >
                    {busy === "settling" ? "Settling…" : "Settle"}
                  </button>
                )}
                {p.state === "released" && <Stamp label="PAID" tone="ok" size={32} />}
                {p.state === "refunded" && <Stamp label="REFUND" tone="custody" size={32} />}
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* Contributor side of the same ledger */}
      <section className="border border-rule bg-ground-raised p-6">
        <h3 className="text-sm font-semibold text-ink">Your earnings</h3>
        <p className="mt-1 text-xs text-ink-soft">
          Accrued across every settled purchase, in every round you hold a share of. Claim whenever you like.
        </p>
        <div className="mt-4 flex flex-wrap items-center justify-between gap-4">
          <div>
            <div className="tabular text-2xl font-semibold text-ink">{formatEther(claimable)}</div>
            <div className="text-[11px] uppercase tracking-wider text-ink-faint">TRT claimable</div>
          </div>
          <button
            disabled={busy !== null || claimable === 0n}
            onClick={() => run("claiming", () => claim(marketplace))}
            className="border border-tag bg-tag px-4 py-2 text-sm font-medium text-ground transition-opacity hover:opacity-90 disabled:opacity-50"
          >
            {busy === "claiming" ? "Claiming…" : "Claim"}
          </button>
        </div>
      </section>

      <div className="border border-rule bg-ground-raised p-6">
        <h3 className="mb-2 text-sm font-semibold text-ink">Contract</h3>
        <CopyField label="ModelMarketplace" value={String(marketplace.target)} />
        <CopyField label="Your address" value={address} />
      </div>
    </div>
  );
}
