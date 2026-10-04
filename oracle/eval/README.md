# Evaluation (M10)

Every empirical claim the paper makes, as a runnable experiment on real UCI data
rather than the synthetic draws development used.

```bash
# from oracle/
python -m eval.run_all            # all experiments, then figures
python -m eval.run_all --figures  # redraw from saved results

# from contracts/ -- needs a chain, so it runs separately
npx hardhat run scripts/bench-gas.js --network hardhat
```

Results land in `results/*.json`, figures in `figures/` (PNG and PDF). Figures are
drawn *from* the JSON, never recomputed, so a figure cannot disagree with a number
the paper quotes.

## Datasets

Adult Income, Credit Card Default, and Bank Marketing, fetched from the UCI
repository and cached to `cache/*.csv`. Subsampled to 8,000 rows by default: the
estimator's behaviour is what is under study, not XGBoost's scaling. Contributors
are simulated by partitioning a dataset into shards and flipping a controlled
fraction of labels in some of them, which gives the evaluation a ground truth to
check the valuation against.

## What each experiment establishes

| Experiment | Claim under test |
|---|---|
| `convergence` | TMC-Shapley approaches exact Shapley as K grows |
| `determinism` | A committed seed makes the computation byte-identical to rerun |
| `quality_recovery` | The valuation actually tracks data quality |
| `loo_separation` | What the LOO pre-filter can and cannot separate |
| `gas_benchmark` | The dispute game resolves on-chain within the gas target |

## Findings, including the inconvenient ones

**Determinism holds exactly.** Three independent runs, each retraining every model
from scratch the way a verifier would, produced identical SHA-256 fingerprints over
the Shapley vector. A different seed produced a different one. This is the core of
Contribution 1 and it survives contact with real data.

**Gas stays flat and under target.** Replaying the single disputed tree on-chain
costs 66,452 gas at a trace of 8 steps and 72,128 gas at 36,864 steps with a
150-tree ensemble: the problem grows 4,608x and the terminal cost grows 8.5%, well
under the 96,000 target. Bisection rounds grow as log2 (3 to 15 at level one, 1 to
8 at level two), which is the property that makes this tractable at all.

**The valuation tracks corruption severity, but not mild corruption.** On all three
datasets, mean Shapley value for clean contributors beat corrupted ones, the 50%
label-flip contributor scored *negative* (it actively harms the model, correctly
identified), and values decreased monotonically with corruption severity. But a
15% flip rate was not reliably distinguishable from ordinary shard-to-shard
variation: on Adult and Bank Marketing the mildly-corrupted contributor outscored
some clean ones. Mild corruption lives inside the noise floor.

**Exact rank recovery is the wrong success metric.** Rank-match rate against exact
Shapley stays low even at K=100, which looks alarming until you notice the top four
exact values span 0.0854 to 0.0961, a spread narrower than the estimator's own
error. Those contributors are statistically tied and no amount of sampling orders
them stably. What the protocol actually spends is `shareBps`, so convergence is
also reported as the gap between approximated and exact basis points.

**K materially determines the payout, and the dispute game cannot catch it.** This
is the most consequential finding here. Averaged over five seeds at K=100, a
contributor's share still lands up to 442 basis points away from the exact-Shapley
share, with a worst case of 942 bps: between 4.4% and 9.4% of the entire reward
pool, decided by nothing but which seed was committed. Every one of those runs is
honestly computed and perfectly reproducible, so no bisection dispute can
distinguish them; the game proves a traversal was executed correctly, never that
the estimate was tight enough. Committed-seed determinism buys *reproducibility,
not accuracy*, and the two are easy to conflate.

K is at least not forgeable after the fact: the evaluation trace has K x n steps,
so the trace root commits to it. But the protocol currently sets no minimum K, and
at the K values a demo would plausibly use the resulting split is arbitrary within
several hundred bps. Either the round must commit to a K large enough that the
residual gap is below some stated tolerance, or the payout has to acknowledge a
confidence interval rather than presenting a point estimate as exact.

**A fixed LOO threshold does not transfer to real data.** Novel data outranked
every redundant candidate at every pool size tested, so the *ordering* is reliable.
But the margin is unstable (0.0005 to 0.0074 across pool sizes 1-4, not a monotonic
decay), and once three shards of one distribution are already pooled, genuinely
novel data scores around +0.0003 and a fixed 0.005 threshold rejects it. This is
direct evidence for the two-part gate in PROTOCOL.md s3: redundancy is a reliable
duplicate-catcher and a bad quality bar, which is why the quality bar sits on the
pool-independent standalone score instead.

**The 8.0 auto-carry bar is not calibrated across datasets.** Clean contributors
scored 8.58-8.74 on Adult and 8.90-8.96 on Bank Marketing, but only 7.53-7.59 on
Credit Default. The same honest, uncorrupted data clears the bar on two datasets
and fails it on the third, because a 10 x AUC scale is a statement about how
learnable the task is, not about how good the contributor was. The bar needs to be
set per round against that round's achievable AUC rather than fixed globally.
