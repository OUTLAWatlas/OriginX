import { useEffect, useState } from "react";
import { formatEther, type Contract } from "ethers";

import { RegisterDatasetForm } from "../components/RegisterDatasetForm";
import { Tag } from "../components/Tag";
import type { CustodyStep } from "../components/CustodyChain";
import { getRoundStatus } from "../lib/api";
import { fetchContributorInfo, withdrawStake, type ContributorInfo } from "../lib/onchain";

interface ContributorPortalProps {
  roundId: number;
  address: string;
  contributorRegistry: Contract;
  onOpenTag: () => void;
}

export function ContributorPortal({ roundId, address, contributorRegistry, onOpenTag }: ContributorPortalProps) {
  const [loading, setLoading] = useState(true);
  const [roundMissing, setRoundMissing] = useState(false);
  const [registrationMessage, setRegistrationMessage] = useState<string | null>(null);
  const [registered, setRegistered] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [stake, setStake] = useState<ContributorInfo | null>(null);
  const [withdrawing, setWithdrawing] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setRoundMissing(false);
    setRegistrationMessage(null);

    // Same gate as TagDetail: ContributorRegistry has no round concept of
    // its own, so a round the oracle has never heard of must not show a
    // registration tile built from unrelated on-chain state.
    getRoundStatus(roundId)
      .catch((err) => {
        if (err instanceof Error && err.message.includes("not found")) return "missing" as const;
        throw err;
      })
      .then((roundStatus) => {
        if (cancelled) return;
        if (roundStatus === "missing") {
          setRoundMissing(true);
          setLoading(false);
          return;
        }
        return Promise.all([
          contributorRegistry.roundExists(roundId) as Promise<boolean>,
          contributorRegistry.registrationOpen(roundId) as Promise<boolean>,
          fetchContributorInfo(contributorRegistry, roundId, address),
        ]).then(([exists, open, info]) => {
          if (!cancelled) {
            setRegistered(info.isRegistered);
            setStake(info);
            if (!exists) {
              setRegistrationMessage("This Oracle round has not been opened on-chain yet. Open it from the Operator tab first.");
            } else if (!info.isRegistered && !open) {
              setRegistrationMessage("Registration is closed for this round.");
            }
            setLoading(false);
          }
        });
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : "Could not read the custody register");
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [roundId, contributorRegistry, address, refreshKey]);

  const listSteps: CustodyStep[] = [
    { key: "screened", label: "Screened", status: "done" },
    { key: "staked", label: "Staked & registered", status: "done" },
    { key: "admitted", label: "Admitted on-chain", status: stake?.isAdmitted ? "done" : "pending" },
  ];

  const locked = stake?.withdrawableAtMs === null || (stake?.withdrawableAtMs ?? 0) > Date.now();

  return (
    <div>
      <div className="mb-6 flex items-baseline justify-between">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-ink">Register</h2>
        {/* plain "round N", not a formatTagNumber tag -- that format is reserved
            for instrument tags, so it doesn't mean two different things on one screen */}
        <span className="tabular text-xs text-ink-faint">round {roundId}</span>
      </div>

      {loading ? (
        <p className="text-sm text-ink-faint">Reading the custody register…</p>
      ) : roundMissing ? (
        <p className="border border-rule bg-ground-raised px-4 py-6 text-sm text-ink-soft">
          No record for round {roundId}: the oracle has no round with this number.
        </p>
      ) : error ? (
        <div className="border border-tag-ink/30 bg-tag-soft/50 px-4 py-6">
          <p className="text-sm text-tag-ink">Couldn't read the custody register: {error}</p>
          <button
            onClick={() => setRefreshKey((k) => k + 1)}
            className="mt-2 text-xs font-medium text-ink underline underline-offset-2"
          >
            Try again
          </button>
        </div>
      ) : registered ? (
        <div className="flex flex-col gap-4">
          <div className="border border-rule">
            <Tag tagNumber={roundId} title={`Dataset instrument, round ${roundId}`} steps={listSteps} onSelect={onOpenTag} />
          </div>

          {/* The stake is a bond against the data, not a fee: it comes back. */}
          <div className="border border-rule bg-ground-raised px-4 py-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="text-sm text-ink">
                  Stake:{" "}
                  <span className="tabular">{formatEther(stake?.stakedAmount ?? 0n)} ETH</span>
                </p>
                <p className="mt-0.5 text-xs leading-snug text-ink-soft">
                  {(stake?.stakedAmount ?? 0n) === 0n
                    ? "Already withdrawn. Your registration stands: it is what carry-forward rests on."
                    : stake?.withdrawableAtMs === null
                      ? "Locked until registration closes and the lock period passes."
                      : locked
                        ? `Unlocks ${new Date(stake!.withdrawableAtMs!).toLocaleString()}.`
                        : "The lock has passed; this returns your stake and keeps your registration."}
                </p>
              </div>
              <button
                disabled={withdrawing || locked || (stake?.stakedAmount ?? 0n) === 0n}
                onClick={async () => {
                  setWithdrawing(true);
                  setError(null);
                  try {
                    await withdrawStake(contributorRegistry, roundId);
                    setRefreshKey((k) => k + 1);
                  } catch (err) {
                    setError(err instanceof Error ? err.message : "Could not withdraw the stake");
                  } finally {
                    setWithdrawing(false);
                  }
                }}
                className="shrink-0 rounded-sm border border-ink px-3 py-1.5 text-xs font-medium text-ink transition-colors hover:bg-ink hover:text-ground disabled:opacity-40"
              >
                {withdrawing ? "Withdrawing…" : "Withdraw stake"}
              </button>
            </div>
          </div>
        </div>
      ) : registrationMessage ? (
        <p className="border border-rule bg-ground-raised px-4 py-6 text-sm text-ink-soft">{registrationMessage}</p>
      ) : (
        <RegisterDatasetForm
          roundId={roundId}
          address={address}
          contributorRegistry={contributorRegistry}
          onRegistered={() => setRefreshKey((k) => k + 1)}
        />
      )}
    </div>
  );
}
