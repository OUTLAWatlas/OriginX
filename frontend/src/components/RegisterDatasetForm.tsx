import { useRef, useState } from "react";
import type { Contract } from "ethers";
import { parseEther } from "ethers";

import { getScreeningChallenge, screenDataset, uploadDataset } from "../lib/api";
import type { Dataset } from "../lib/api";
import { csvToDataset } from "../lib/csv";
import { signScreening } from "../lib/sign";
import { Stamp } from "./Stamp";

type Stage =
  | { name: "idle" }
  | { name: "parsed"; dataset: Dataset; fileName: string }
  | { name: "screening"; dataset: Dataset; fileName: string }
  | { name: "rejected"; reason: string; marginal: number }
  | { name: "approved"; dataset: Dataset; fileName: string; marginalAuc: number }
  | { name: "confirming"; dataset: Dataset; fileName: string }
  | { name: "uploading"; dataset: Dataset; fileName: string }
  | { name: "ipfsFailed"; dataset: Dataset; fileName: string; message: string }
  | { name: "registering" }
  | { name: "registered"; ipfsCid: string }
  | { name: "error"; message: string };

interface RegisterDatasetFormProps {
  roundId: number;
  address: string;
  contributorRegistry: Contract;
  onRegistered: () => void;
}

function downloadSyntheticSample() {
  const rows = ["feature_a,feature_b,label"];
  for (let i = 0; i < 96; i++) {
    const featureA = ((i * 37) % 97) / 24 - 2;
    const featureB = ((i * 53) % 89) / 22 - 2;
    rows.push(`${featureA.toFixed(3)},${featureB.toFixed(3)},${Number(featureA + featureB > 0)}`);
  }
  const url = URL.createObjectURL(new Blob([rows.join("\n")], { type: "text/csv" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = "originx-synthetic-demo.csv";
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function RegisterDatasetForm({ roundId, address, contributorRegistry, onRegistered }: RegisterDatasetFormProps) {
  const [stage, setStage] = useState<Stage>({ name: "idle" });
  const fileInput = useRef<HTMLInputElement>(null);

  async function handleFile(file: File) {
    try {
      const text = await file.text();
      const dataset = csvToDataset(text);
      setStage({ name: "parsed", dataset, fileName: file.name });
    } catch (err) {
      setStage({ name: "error", message: err instanceof Error ? err.message : "Could not read that file" });
    }
  }

  async function runScreening() {
    if (stage.name !== "parsed") return;
    const { dataset, fileName } = stage;
    setStage({ name: "screening", dataset, fileName });
    try {
      // Screening writes to this address's ledger record, so the oracle will
      // not accept it without proof the address consented. The oracle states
      // the message rather than the client deriving it: the digest is over
      // Python's canonical JSON and reproducing those bytes here would be a
      // silent source of signature failures.
      // Carry the address: without it the oracle screens the data but records
      // nothing against the contributor, so nothing can ever carry forward.
      const attributed = { ...dataset, address };
      const challenge = await getScreeningChallenge(roundId, attributed);
      const signer = contributorRegistry.runner as unknown as Parameters<typeof signScreening>[0];
      const signature = await signScreening(signer, roundId, challenge.dataset_hash);
      const result = await screenDataset(roundId, attributed, 0.005, signature);
      if (result.approved) {
        setStage({ name: "approved", dataset, fileName, marginalAuc: result.marginal_auc });
      } else {
        setStage({
          name: "rejected",
          // Two separate gates, and saying the wrong one is worse than saying
          // nothing: a weak dataset is not a redundant one.
          reason: !result.quality_approved
            ? `Quality score ${result.quality_score.toFixed(3)} is below this round's bar of ${result.quality_bar.toFixed(3)} -- on its own, this dataset does not predict well enough.`
            : `Marginal contribution ${result.marginal_auc.toFixed(4)} is below the ${result.threshold} threshold -- this dataset looks redundant against what's already registered.`,
          marginal: result.marginal_auc,
        });
      }
    } catch (err) {
      setStage({ name: "error", message: err instanceof Error ? err.message : "Screening failed" });
    }
  }

  function proceedToConfirm() {
    if (stage.name !== "approved") return;
    setStage({ name: "confirming", dataset: stage.dataset, fileName: stage.fileName });
  }

  async function registerOnChain() {
    if (stage.name !== "confirming" && stage.name !== "ipfsFailed") return;
    const { dataset, fileName } = stage;
    setStage({ name: "uploading", dataset, fileName });

    let ipfsCid: string;
    let datasetHash: string;
    try {
      const uploaded = await uploadDataset(dataset);
      ipfsCid = uploaded.ipfs_cid;
      datasetHash = uploaded.dataset_hash;
    } catch (err) {
      // A failed pin must block registration, not substitute a placeholder
      // CID -- an on-chain commitment to a dataset nobody can retrieve is
      // worse than no registration at all.
      setStage({
        name: "ipfsFailed",
        dataset,
        fileName,
        message: err instanceof Error ? err.message : "The IPFS service could not pin this dataset.",
      });
      return;
    }

    try {
      setStage({ name: "registering" });
      const tx = await contributorRegistry.registerContributor(roundId, datasetHash, ipfsCid, {
        value: parseEther("0.01"),
      });
      await tx.wait();
      setStage({ name: "registered", ipfsCid });
      onRegistered();
    } catch (err) {
      setStage({ name: "error", message: err instanceof Error ? err.message : "Registration failed" });
    }
  }

  return (
    <div className="border border-rule bg-ground-raised p-6">
      <h2 className="text-sm font-semibold uppercase tracking-wide text-ink">Open a new instrument</h2>
      <p className="mt-1 text-xs text-ink-soft">
        Upload a CSV -- the last column is treated as the label. It's screened against the round's held-out
        validation set first; if registered, it's published at a public IPFS address and referenced on-chain, so
        only submit non-sensitive data.
      </p>
      <button
        type="button"
        onClick={downloadSyntheticSample}
        className="mt-2 text-xs font-medium text-ink underline underline-offset-2"
      >
        Download synthetic demo CSV
      </button>

      <div className="mt-5 flex flex-col gap-4">
        <input
          ref={fileInput}
          type="file"
          accept=".csv,text/csv"
          className="hidden"
          onChange={(e) => e.target.files?.[0] && handleFile(e.target.files[0])}
        />

        {stage.name === "idle" && (
          <button
            onClick={() => fileInput.current?.click()}
            className="border border-dashed border-rule-strong px-4 py-8 text-center text-sm text-ink-soft transition-colors hover:border-ink hover:text-ink"
          >
            Choose a CSV file
          </button>
        )}

        {stage.name === "parsed" && (
          <div className="flex items-center justify-between gap-4 border border-rule px-4 py-3">
            <div className="text-sm">
              <span className="font-medium text-ink">{stage.fileName}</span>
              <span className="tabular ml-2 text-ink-faint">
                {stage.dataset.X.length} rows · {stage.dataset.X[0]?.length ?? 0} features
              </span>
            </div>
            <button
              onClick={runScreening}
              className="shrink-0 border border-ink px-3 py-1.5 text-xs font-medium text-ink transition-colors hover:bg-ink hover:text-ground"
            >
              Screen dataset
            </button>
          </div>
        )}

        {stage.name === "screening" && <p className="text-sm text-ink-soft">Screening against the round's held-out validation set…</p>}

        {stage.name === "rejected" && (
          <div className="border border-tag-ink/30 bg-tag-soft/50 px-4 py-3">
            <p className="text-sm font-medium text-tag-ink">Not accepted</p>
            <p className="mt-1 text-xs text-ink-soft">{stage.reason}</p>
            <button
              onClick={() => setStage({ name: "idle" })}
              className="mt-3 text-xs font-medium text-ink underline underline-offset-2"
            >
              Try a different file
            </button>
          </div>
        )}

        {stage.name === "approved" && (
          <div className="flex items-center justify-between gap-4 border border-ok/30 bg-ok-soft/40 px-4 py-3">
            <div className="text-sm">
              <p className="font-medium text-ok">Approved</p>
              <p className="tabular mt-0.5 text-xs text-ink-soft">
                marginal contribution {stage.marginalAuc.toFixed(4)}
              </p>
            </div>
            <button
              onClick={proceedToConfirm}
              className="shrink-0 border border-ink px-3 py-1.5 text-xs font-medium text-ink transition-colors hover:bg-ink hover:text-ground"
            >
              Continue
            </button>
          </div>
        )}

        {stage.name === "confirming" && (
          <div className="border border-tag/30 bg-tag-soft/40 px-4 py-4">
            <p className="text-sm font-medium text-tag-ink">Confirm before staking</p>
            <p className="mt-1 text-xs text-ink-soft">
              This publishes <span className="font-medium text-ink">{stage.fileName}</span> at a public IPFS address
              and locks 0.01 ETH until 7 days after registration closes. Publishing can't be undone.
            </p>
            <div className="mt-3 flex items-center gap-3">
              <button
                onClick={registerOnChain}
                className="border border-tag bg-tag px-3 py-1.5 text-xs font-medium text-ground transition-opacity hover:opacity-90"
              >
                Stake 0.01 ETH &amp; publish
              </button>
              <button
                onClick={() => setStage({ name: "idle" })}
                className="text-xs font-medium text-ink underline underline-offset-2"
              >
                Cancel
              </button>
            </div>
          </div>
        )}

        {(stage.name === "uploading" || stage.name === "registering") && (
          <p className="text-sm text-ink-soft">
            {stage.name === "uploading" ? "Pinning dataset to IPFS…" : "Waiting for wallet confirmation…"}
          </p>
        )}

        {stage.name === "ipfsFailed" && (
          <div className="border border-tag-ink/30 bg-tag-soft/50 px-4 py-3">
            <p className="text-sm font-medium text-tag-ink">Couldn't pin this dataset to IPFS</p>
            <p className="mt-1 text-xs text-ink-soft">
              Registering without a retrievable copy would record a hash nobody can check against. Nothing was
              staked or written on-chain.
            </p>
            <p className="mt-1 text-xs text-tag-ink">{stage.message}</p>
            <div className="mt-3 flex items-center gap-3">
              <button
                onClick={registerOnChain}
                className="border border-ink px-3 py-1.5 text-xs font-medium text-ink transition-colors hover:bg-ink hover:text-ground"
              >
                Retry
              </button>
              <button
                onClick={() => setStage({ name: "idle" })}
                className="text-xs font-medium text-ink underline underline-offset-2"
              >
                Start over
              </button>
            </div>
          </div>
        )}

        {stage.name === "registered" && (
          <div className="flex items-center gap-4 border border-ok/30 bg-ok-soft/40 px-4 py-4">
            <Stamp label="LOGGED" tone="ok" size={48} />
            <div className="text-sm">
              <p className="font-medium text-ok">Instrument registered on-chain</p>
              <p className="mt-0.5 text-xs text-ink-faint">{stage.ipfsCid}</p>
            </div>
          </div>
        )}

        {stage.name === "error" && (
          <div className="border border-tag-ink/30 bg-tag-soft/50 px-4 py-3">
            <p className="text-sm font-medium text-tag-ink">{stage.message}</p>
            <button
              onClick={() => setStage({ name: "idle" })}
              className="mt-2 text-xs font-medium text-ink underline underline-offset-2"
            >
              Start over
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
