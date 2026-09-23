import { useNavigate } from "react-router-dom";

import { CustodyChain, type CustodyStep } from "../components/CustodyChain";
import { BisectionDiagram, SeedDiagram } from "../components/landing/MechanismDiagrams";
import { SiteFooter } from "../components/landing/SiteFooter";
import { SiteHeader } from "../components/landing/SiteHeader";
import { ScaleValue } from "../components/ScaleValue";
import { Tag } from "../components/Tag";

const CONTRIBUTOR_STEPS: CustodyStep[] = [
  { key: "screened", label: "Screened", status: "done", detail: "Marginal contribution checked against the round's held-out validation set." },
  { key: "staked", label: "Staked & registered", status: "done", detail: "Collateral staked on-chain; dataset hash and IPFS reference committed." },
  { key: "seed", label: "Seed revealed", status: "done", detail: "Registration closes. A public, on-chain seed derives every Monte Carlo permutation." },
  { key: "computed", label: "Shapley value computed", status: "done", detail: "Value posted with a Merkle-committed evaluation trace anyone can re-check." },
  { key: "challenge", label: "Challenge window", status: "active", detail: "Any staked party can dispute the posted value through the bisection game." },
  { key: "claimed", label: "Reward claimed", status: "pending", detail: "Released once unchallenged, or once a dispute resolves." },
];

const DEMO_TAG_STEPS: CustodyStep[] = [
  { key: "screened", label: "Screened", status: "done" },
  { key: "staked", label: "Staked & registered", status: "done" },
  { key: "computed", label: "Computed", status: "done" },
  { key: "challenge", label: "Challenge window", status: "done" },
  { key: "claimed", label: "Claimed", status: "done" },
];

const PROTOCOL_FACTS: { label: string; value: string }[] = [
  { label: "Dispute resolution cost, as built", value: "~71,000 gas" },
  { label: "Dispute resolution target", value: "under ~96,000 gas" },
  { label: "Model class", value: "XGBoost, ≤150 trees, depth ≤6" },
  { label: "Target chain", value: "Polygon" },
];

export function Landing() {
  const navigate = useNavigate();

  return (
    <div className="min-h-screen bg-ground">
      <SiteHeader />

      {/* Hero */}
      <section className="mx-auto max-w-5xl px-6 py-16 sm:py-24">
        <div className="grid gap-12 lg:grid-cols-[1.1fr_0.9fr] lg:items-center">
          <div className="min-w-0">
            <h2 className="max-w-xl text-4xl font-semibold leading-[1.08] tracking-tight text-ink sm:text-5xl">
              Get paid what your data actually contributed to the model.
            </h2>
            <p className="mt-6 max-w-md text-base leading-relaxed text-ink-soft">
              OriginX scores every registered dataset by its measured Shapley contribution to a trained model,
              derived from a seed committed on-chain. The payout is either independently reproducible, or
              contestable down to a single verifiable computation.
            </p>
            <div className="mt-8 flex items-center gap-4">
              <button
                onClick={() => navigate("/app")}
                className="border border-tag bg-tag px-5 py-2.5 text-sm font-medium text-ground transition-opacity hover:opacity-90"
              >
                Open the portal
              </button>
              <a href="#how-it-works" className="text-sm font-medium text-ink underline underline-offset-2">
                See how it works
              </a>
            </div>
          </div>

          <div className="min-w-0">
            <p className="mb-2 text-[11px] font-medium uppercase tracking-wider text-ink-faint">
              Example instrument, illustrative values
            </p>
            <div className="border border-rule bg-ground-raised">
              <Tag
                tagNumber={42}
                title="Sepsis-risk model, round 42"
                steps={DEMO_TAG_STEPS}
                shapleyValue={0.0421}
                onSelect={() => navigate("/app")}
              />
            </div>
            <div className="mt-4 border border-rule bg-ground-raised p-4">
              <ScaleValue label="Shapley score" value={0.0421} min={-0.02} max={0.08} />
            </div>
          </div>
        </div>
      </section>

      {/* The problem */}
      <section className="border-t border-rule bg-ground-raised">
        <div className="mx-auto max-w-3xl px-6 py-16">
          <h3 className="text-sm font-semibold uppercase tracking-wide text-ink">The problem</h3>
          <p className="mt-4 text-base leading-relaxed text-ink-soft">
            High-stakes machine learning, in medical diagnosis, credit risk, rare-disease detection, stays
            chronically undertrained. Flat per-dataset fees pay junk and gold the same, so quantity beats quality.
            Contributors hand over proprietary data and lose control of it permanently, with no accountability and
            no way to check whether a promised reward was computed honestly.
          </p>
          <p className="mt-4 text-base leading-relaxed text-ink-soft">
            OriginX changes what gets measured, and who has to trust whom.
          </p>
        </div>
      </section>

      {/* How it works for contributors */}
      <section id="how-it-works" className="mx-auto max-w-3xl px-6 py-16">
        <h3 className="text-sm font-semibold uppercase tracking-wide text-ink">How it works for contributors</h3>
        <p className="mt-4 max-w-xl text-base leading-relaxed text-ink-soft">
          Registering a dataset is not a form submission. It is a chain of custody: every step is logged,
          timestamped, and disputable.
        </p>
        <div className="mt-10 border border-rule bg-ground-raised p-6">
          <CustodyChain steps={CONTRIBUTOR_STEPS} />
        </div>
      </section>

      {/* Mechanisms, for a technical audience */}
      <section id="mechanisms" className="border-t border-rule bg-ground-raised">
        <div className="mx-auto max-w-4xl px-6 py-16">
          <h3 className="text-sm font-semibold uppercase tracking-wide text-ink">
            The two mechanisms this depends on
          </h3>
          <p className="mt-4 max-w-2xl text-sm leading-relaxed text-ink-soft">
            Neither is a metaphor. Both are load-bearing parts of the protocol, built and tested against a live
            local chain.
          </p>

          <div className="mt-10 border border-rule bg-ground p-6">
            <h4 className="text-sm font-semibold text-ink">Committed-seed deterministic Shapley</h4>
            <p className="mt-2 max-w-2xl text-sm leading-relaxed text-ink-soft">
              Shapley value estimation normally samples random permutations, so two parties rerunning the same
              computation get different numbers by chance. OriginX derives every Monte Carlo permutation from a
              public seed committed on-chain after registration closes. Two independent parties computing the same
              round get byte-identical output, which is what makes "rerun it and compare" a real audit instead of a
              coin flip.
            </p>
            <div className="mt-6 overflow-x-auto">
              <div className="min-w-[640px]">
                <SeedDiagram />
              </div>
            </div>
          </div>

          <div className="mt-8 border border-rule bg-ground p-6">
            <h4 className="text-sm font-semibold text-ink">Two-level bisection dispute game</h4>
            <p className="mt-2 max-w-2xl text-sm leading-relaxed text-ink-soft">
              Verifying an expensive off-chain computation on-chain is normally either impossible or ruinously
              expensive. A contested Shapley valuation is narrowed through two rounds of bisection, first over the
              evaluation trace, then over one model's per-tree outputs, until exactly one disputed tree traversal
              gets replayed on-chain.
            </p>
            <div className="mt-6 overflow-x-auto">
              <div className="min-w-[640px]">
                <BisectionDiagram />
              </div>
            </div>
          </div>

          <div className="mt-8 border border-rule bg-ground">
            <dl>
              {PROTOCOL_FACTS.map((fact, i) => (
                <div
                  key={fact.label}
                  className={`flex items-center justify-between gap-4 px-5 py-3 ${i > 0 ? "border-t border-rule" : ""}`}
                >
                  <dt className="text-sm text-ink-soft">{fact.label}</dt>
                  <dd className="tabular text-sm font-medium text-ink">{fact.value}</dd>
                </div>
              ))}
            </dl>
          </div>
        </div>
      </section>

      {/* Close */}
      <section className="mx-auto max-w-3xl px-6 py-16 text-center">
        <h3 className="text-2xl font-semibold tracking-tight text-ink">Register a dataset, or watch one work.</h3>
        <p className="mx-auto mt-3 max-w-md text-sm leading-relaxed text-ink-soft">
          The portal is running against a live local deployment: real screening, real staking, a real Shapley
          computation.
        </p>
        <button
          onClick={() => navigate("/app")}
          className="mt-6 border border-tag bg-tag px-5 py-2.5 text-sm font-medium text-ground transition-opacity hover:opacity-90"
        >
          Open the portal
        </button>
      </section>

      <SiteFooter />
    </div>
  );
}
