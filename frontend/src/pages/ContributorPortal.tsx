import { useEffect, useState } from "react";
import type { Contract } from "ethers";

import { RegisterDatasetForm } from "../components/RegisterDatasetForm";
import { Tag } from "../components/Tag";
import type { CustodyStep } from "../components/CustodyChain";
import { getRoundStatus } from "../lib/api";
import { fetchContributorInfo } from "../lib/onchain";

interface ContributorPortalProps {
  roundId: number;
  address: string;
  contributorRegistry: Contract;
  onOpenTag: () => void;
}

export function ContributorPortal({ roundId, address, contributorRegistry, onOpenTag }: ContributorPortalProps) {
  const [loading, setLoading] = useState(true);
  const [roundMissing, setRoundMissing] = useState(false);
  const [registered, setRegistered] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setRoundMissing(false);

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
        return fetchContributorInfo(contributorRegistry, roundId, address).then((info) => {
          if (!cancelled) {
            setRegistered(info.isRegistered);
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
  ];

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
        <div className="border border-rule">
          <Tag tagNumber={roundId} title={`Dataset instrument, round ${roundId}`} steps={listSteps} onSelect={onOpenTag} />
        </div>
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
