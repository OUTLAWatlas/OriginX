import { useNavigate } from "react-router-dom";

import { CustodyChain, type CustodyStep } from "../components/CustodyChain";
import { BisectionSpecimen } from "../components/landing/BisectionSpecimen";
import { GasLedger } from "../components/landing/GasLedger";
import { BisectionDiagram, SeedDiagram } from "../components/landing/MechanismDiagrams";
import { SiteFooter } from "../components/landing/SiteFooter";
import { SiteHeader } from "../components/landing/SiteHeader";

const CONTRIBUTOR_STEPS: CustodyStep[] = [
  {
    key: "screened",
    label: "Screened",
    status: "done",
    detail: "Measured on its own against the round's held-out validation set, then against what is already registered.",
  },
  {
    key: "staked",
    label: "Staked and registered",
    status: "done",
    detail: "Collateral staked on-chain, with the dataset hash and its storage reference committed beside it.",
  },
  {
    key: "admitted",
    label: "Admitted on-chain",
    status: "done",
    detail: "The contract enforces the quality bar and fixes the order every later count depends on.",
  },
  {
    key: "seed",
    label: "Seed revealed",
    status: "done",
    detail: "Registration closes, then a block nobody had yet mined decides every permutation the valuation uses.",
  },
  {
    key: "computed",
    label: "Contribution measured",
    status: "done",
    detail: "Each value posted with a committed trace of the computation behind it, step by step.",
  },
  {
    key: "challenge",
    label: "Challenge window",
    status: "active",
    detail: "Any staked party can contest a step, a payout total, or the split itself.",
  },
  {
    key: "claimed",
    label: "Paid",
    status: "pending",
    detail: "Released once unchallenged, in shares the contract derived rather than anyone chose.",
  },
];

const CHECKED = [
  "That a step of the computation belongs to the position the committed seed put it in",
  "The accuracy score a step claims, recomputed from the predictions committed with it",
  "A single prediction, by replaying one decision tree node by node",
  "A contributor's payout total, against the two committed steps it is the difference of",
  "The split itself, which the contract derives from the committed totals",
];

const UNCHECKED = [
  "That the committed model is the one trained on the registered data. Proving it needs the data, which the chain does not hold.",
  "The admission score behind the quality gate. The contract enforces the bar, but on a figure the operator attests to.",
];

export function Landing() {
  const navigate = useNavigate();

  return (
    <div className="min-h-screen bg-ground">
      <SiteHeader />

      {/* Hero */}
      <section className="mx-auto max-w-6xl px-6 pb-10 pt-16 sm:pt-24">
        <h2 className="max-w-4xl text-[clamp(2.5rem,6.4vw,4.75rem)] font-semibold leading-[1.04] tracking-[-0.03em] text-ink">
          One wrong number in 36,864.{" "}
          <span className="text-tag">Found in 15 questions.</span>
        </h2>
        <div className="mt-8 grid gap-x-16 gap-y-8 lg:grid-cols-[minmax(0,34rem)_auto] lg:items-end">
          <p className="text-base leading-relaxed text-ink-soft">
            OriginX pays data contributors by{" "}
            <span className="font-medium text-ink">what their data measurably added</span> to a trained model, not
            by a flat fee per upload. Every figure behind a payout is committed before it is claimed, and any one
            of them can be contested down to a single computation the chain runs itself.
          </p>
          <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
            <button
              onClick={() => navigate("/app")}
              className="border border-tag bg-tag px-5 py-2.5 text-sm font-medium text-ground transition-opacity hover:opacity-90"
            >
              Open the portal
            </button>
            <a href="#specimen" className="text-sm font-medium text-ink underline underline-offset-4">
              Watch a dispute settle
            </a>
          </div>
        </div>
      </section>

      {/* The one authored moment: the protocol, run at full scale. */}
      <section id="specimen" className="mx-auto max-w-6xl px-6 pb-20">
        <BisectionSpecimen />
      </section>

      {/* Why it has to work this way */}
      <section className="border-y border-rule bg-ground-raised">
        <div className="mx-auto grid max-w-6xl gap-x-16 gap-y-10 px-6 py-16 lg:grid-cols-[minmax(0,22rem)_minmax(0,34rem)]">
          <h3 className="text-2xl font-semibold leading-tight tracking-tight text-ink">
            Paying everyone the same rate is why the data never arrives.
          </h3>
          <div className="text-base leading-relaxed text-ink-soft">
            <p>
              Medical diagnosis, credit risk and rare-disease detection stay chronically undertrained because the
              institutions holding the useful data have no reason to part with it. A flat fee per dataset pays
              junk and gold alike, so volume beats quality. Control is surrendered permanently. And the figure
              that decides the reward is computed out of sight, by whoever runs the market.
            </p>
            <p className="mt-4">
              Shapley values answer the first half of that: they measure what a contribution actually added,
              rather than how large it was. The hard half is the second. A Shapley computation is far too
              expensive to run on-chain, so somebody has to run it elsewhere, and everybody else has to decide
              whether to believe them.
            </p>
          </div>
        </div>
      </section>

      {/* The measurement */}
      <section id="cost" className="mx-auto max-w-6xl px-6 py-16">
        <div className="max-w-2xl">
          <h3 className="text-2xl font-semibold leading-tight tracking-tight text-ink">
            The cost of checking does not grow with the thing being checked.
          </h3>
          <p className="mt-4 text-base leading-relaxed text-ink-soft">
            This is the result the protocol stands on, measured against a local chain rather than estimated. As
            the computation under dispute grows, the number of questions grows with its logarithm and the work
            the chain does stays where it was.
          </p>
        </div>
        <div className="mt-10">
          <GasLedger />
        </div>
      </section>

      {/* The honesty section */}
      <section className="border-y border-rule bg-ground-raised">
        <div className="mx-auto max-w-6xl px-6 py-16">
          <h3 className="max-w-2xl text-2xl font-semibold leading-tight tracking-tight text-ink">
            What the chain can prove, and what it cannot.
          </h3>
          <div className="mt-10 grid gap-x-16 gap-y-12 lg:grid-cols-2">
            <div>
              <h4 className="border-b border-rule pb-3 text-sm font-semibold uppercase tracking-wide text-ok">
                Settled on-chain
              </h4>
              <ul className="mt-1">
                {CHECKED.map((item) => (
                  <li key={item} className="flex gap-3 border-b border-rule py-3 text-sm leading-relaxed text-ink-soft">
                    <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-ok" aria-hidden="true" />
                    {item}
                  </li>
                ))}
              </ul>
            </div>
            <div>
              <h4 className="border-b border-rule pb-3 text-sm font-semibold uppercase tracking-wide text-ink-faint">
                Out of the chain's reach
              </h4>
              <ul className="mt-1">
                {UNCHECKED.map((item) => (
                  <li key={item} className="flex gap-3 border-b border-rule py-3 text-sm leading-relaxed text-ink-soft">
                    <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full border border-rule-strong" aria-hidden="true" />
                    {item}
                  </li>
                ))}
              </ul>
              <p className="mt-5 max-w-md text-sm leading-relaxed text-ink-faint">
                Both limits are checkable off-chain by anyone holding the data, because the model and predictions
                behind every claim are committed. Neither is hidden in the design.
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* The contributor's path */}
      <section id="how-it-works" className="mx-auto max-w-6xl px-6 py-16">
        <div className="grid gap-x-16 gap-y-10 lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]">
          <div>
            <h3 className="text-2xl font-semibold leading-tight tracking-tight text-ink">
              Registering a dataset is a chain of custody, not a form.
            </h3>
            <p className="mt-4 text-base leading-relaxed text-ink-soft">
              Every state a contribution passes through is an entry on a log that only ever grows, and every
              entry can be disputed by anyone with a stake.
            </p>
          </div>
          <div className="border border-rule bg-ground-raised p-6">
            <CustodyChain steps={CONTRIBUTOR_STEPS} />
          </div>
        </div>
      </section>

      {/* Mechanisms, for the technical reader */}
      <section id="mechanisms" className="border-y border-rule bg-ground-raised">
        <div className="mx-auto max-w-6xl px-6 py-16">
          <h3 className="max-w-2xl text-2xl font-semibold leading-tight tracking-tight text-ink">
            Two mechanisms carry all of this.
          </h3>
          <p className="mt-4 max-w-2xl text-base leading-relaxed text-ink-soft">
            Neither is a metaphor. Both are built, tested against a live chain, and load-bearing.
          </p>

          <div className="mt-10 border border-rule bg-ground p-6 sm:p-8">
            <h4 className="text-base font-semibold text-ink">A seed nobody chose</h4>
            <p className="mt-3 max-w-2xl text-sm leading-relaxed text-ink-soft">
              Estimating a Shapley value means sampling random orderings, so two parties running the same
              computation normally get different answers by chance, and no comparison between them means
              anything. Here every ordering is derived from a seed fixed by a block mined after registration
              closes. Two independent parties get identical output, which is what makes rerunning it an audit.
            </p>
            <div className="mt-7 overflow-x-auto">
              <div className="min-w-[640px]">
                <SeedDiagram />
              </div>
            </div>
          </div>

          <div className="mt-8 border border-rule bg-ground p-6 sm:p-8">
            <h4 className="text-base font-semibold text-ink">A dispute that narrows instead of repeating</h4>
            <p className="mt-3 max-w-2xl text-sm leading-relaxed text-ink-soft">
              Rather than re-executing the computation on-chain, which is impossible at this size, the two
              parties bisect their disagreement. First across the trace of the valuation, then across one
              model's trees, until a single traversal is left and the chain replays exactly that.
            </p>
            <div className="mt-7 overflow-x-auto">
              <div className="min-w-[640px]">
                <BisectionDiagram />
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Close */}
      <section className="mx-auto max-w-6xl px-6 py-20">
        <div className="max-w-2xl">
          <h3 className="text-[clamp(1.75rem,3.4vw,2.5rem)] font-semibold leading-[1.1] tracking-tight text-ink">
            Register a dataset, <span className="text-tag">or try to break one.</span>
          </h3>
          <p className="mt-4 text-base leading-relaxed text-ink-soft">
            The portal runs against a live deployment. Real screening, a real staked registration, a real
            valuation, and a dispute you can play from both sides until the chain decides it.
          </p>
          <button
            onClick={() => navigate("/app")}
            className="mt-8 border border-tag bg-tag px-5 py-2.5 text-sm font-medium text-ground transition-opacity hover:opacity-90"
          >
            Open the portal
          </button>
        </div>
      </section>

      <SiteFooter />
    </div>
  );
}
