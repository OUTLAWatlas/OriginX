# OriginX: Verifiable Shapley-Proportional Payment for Data Marketplaces

**Working draft (M11).** Every number in the Evaluation section is produced by
`oracle/eval/run_all.py` and `contracts/scripts/bench-gas.js` and lives in
`oracle/eval/results/*.json`. Sections marked **[TEAM]** need the team's own
input and are deliberately not written here: the related-work survey needs a
real literature review, and the framing of the contribution is the authors' to
make.

---

## Abstract

Data marketplaces that pay a flat fee per dataset give contributors no reason to
supply their best data, and marketplaces that promise quality-proportional
payment give contributors no way to check that the promise was kept. We present
OriginX, a data marketplace in which a contributor's payment is their dataset's
Shapley value with respect to a trained model, and in which that valuation is
both reproducible by any third party and contestable on-chain.

Two mechanisms make this possible. First, every Monte Carlo permutation in the
truncated-Monte-Carlo Shapley estimator is derived from a seed committed on-chain
after registration closes, so two independent parties recomputing a round obtain
byte-identical output; we verify this holds across independent re-trainings on
real data. Second, a contested valuation is resolved by a two-level interactive
bisection that narrows the dispute from the full evaluation trace to a single
decision-tree traversal, which the chain then replays directly. We measure this
terminal step at 66,452 to 72,128 gas as the disputed computation grows from 8
to 36,864 trace steps and from 2 to 150 trees, a 4,608-fold increase in problem
size for an 8.5% increase in cost.

We also report a limitation that the mechanism does not address and that we
believe is under-acknowledged in this line of work: determinism delivers
reproducibility, not accuracy. At K=100 permutations the estimator's share
allocation still differs from exact Shapley by up to 442 basis points of the
reward pool. Every such run is honestly computed and perfectly reproducible, so
no fraud proof can distinguish them, and a protocol that conflates the two
guarantees will overstate what it protects.

## 1. Introduction

**[TEAM]** Motivation and framing. The content below is the technical substance
to build it from.

High-stakes machine learning domains remain chronically undertrained because the
data they need is not supplied. Three properties of existing data markets explain
why:

1. **Flat per-dataset pricing collapses quality into quantity.** When junk and
   gold earn the same fee, the rational contributor supplies volume.
2. **Contributors surrender control irreversibly.** Once data is handed over,
   there is no accountability for what it is used for or what it earned.
3. **Quality-proportional payment requires trusting the party computing it.**
   A marketplace that claims to pay by contribution is asking contributors to
   accept an unverifiable number.

The third is the one we attack. Shapley value is the standard answer to "what was
this contributor actually worth," with well-known axiomatic justification, and it
has been applied to data valuation before. The obstacle is not the measure but
its verifiability: computing it requires training many models, and a contributor
cannot repeat that work to check the result, nor can a blockchain execute it.

OriginX contributes:

- **A committed-seed estimator** that makes "recompute and compare" a decisive
  audit rather than a comparison of two random draws (section 4.1).
- **A two-level bisection dispute game** that resolves a contested valuation by
  replaying one tree traversal on-chain (section 4.2).
- **A two-part admission gate** separating a pool-independent quality measure
  from a redundancy check, motivated by a measured failure of the single-metric
  alternative (section 4.3).
- **An empirical account of what the protocol does and does not guarantee**,
  including a quantified gap between reproducibility and accuracy (section 7).

## 2. Related work

**[TEAM]** Needs a genuine literature review. The anchors we are confident of and
build directly on:

- Shapley (1953), the value itself.
- Ghorbani and Zou (2019), truncated Monte Carlo Shapley, which our estimator is
  a committed-seed variant of.
- Interactive fraud proofs by bisection, as deployed in optimistic rollups, which
  our dispute game adapts from general computation to tree-ensemble evaluation.

The survey should establish what is novel here against prior data-valuation work
and prior on-chain verification work separately, since the contribution sits at
their intersection.

## 3. Threat model

The operator computes valuations off-chain and is assumed potentially dishonest:
it may misreport a contributor's Shapley value in either direction. Contributors
are assumed potentially dishonest: they may submit redundant, noisy, or
adversarially constructed data. Buyers are assumed potentially dishonest: they may
dispute a valuation they in fact agree with, to recover a payment.

We assume the chain executes correctly and that the committed seed is not
predictable before registration closes. The current implementation derives the
seed from a future block hash, which a miner can bias; a production deployment
requires a verifiable random function, and we treat the present construction as a
documented placeholder rather than a solved problem.

We do not defend against an operator who computes honestly but imprecisely. This
is deliberate and is the subject of section 7.1.

## 4. Protocol

### 4.1 Committed-seed deterministic valuation

TMC-Shapley estimates contributor *i*'s value by sampling permutations and
averaging *i*'s marginal contribution to the coalition preceding it. Sampling is
what makes it tractable and also what makes it unverifiable: two honest parties
sample different permutations and report different numbers, so a discrepancy
between them carries no information.

OriginX derives every permutation from a single seed committed on-chain after
registration closes and revealed afterward. Given the seed, the round's
contributor set, and the model parameters, the permutation sequence is fully
determined, so any party can recompute the round and compare bit for bit. The
commitment ordering matters: committing after registration closes prevents a
contributor from tailoring a submission to a known seed, and revealing the seed
afterward is what makes independent recomputation possible at all.

The estimator additionally emits an **evaluation trace**: one entry per
(permutation, position) recording the coalition utility before and after that
contributor was added. The trace is committed as a Merkle root, and it is this
root that a dispute is opened against. Because the trace has exactly K x n
entries, the root also commits to K, so the number of permutations used cannot be
revised after the fact.

### 4.2 The two-level bisection dispute game

A challenger disputes a posted valuation by bonding against the evaluation trace
root. The game then proceeds in two levels.

**Level 1** bisects the trace. Challenger and operator alternately halve the
contested interval, each move proving the midpoint entry against the committed
root, until exactly one evaluation step remains in dispute. This isolates a
single model evaluation out of K x n.

**Level 2** bisects within that evaluation. The operator commits the per-tree
outputs of the ensemble for the disputed input, and the same halving repeats over
the tree index until exactly one tree is contested.

**Terminal step.** The operator submits that tree's serialized parameters, a
Merkle proof of its membership in the committed model, and its claimed output.
The chain traverses the tree itself and compares. Agreement resolves for the
operator; disagreement resolves for the challenger. The chain never executes the
Shapley computation, trains a model, or evaluates an ensemble: it executes one
tree traversal.

Disputes carry a kind, provider or buyer, which selects the remedy without
changing the mechanism. A provider disputes an undervaluation; a buyer disputes
having paid into an overvaluation. Both reduce to the identical question of
whether a claimed value is correct, so both use the identical proof.

**Remedy.** A successful provider dispute does *not* adjust the disputed
contributor's share. The game proves that one claimed traversal was wrong; it
never produces the correct Shapley value, because the correct value depends on
the whole computation rather than the isolated step. The round is therefore
invalidated and must be recomputed and re-posted. This is the only sound remedy:
patching the disputed share with a number nobody derived would present a guess as
a proof.

### 4.3 Admission: two gates, not one

A contribution is admitted to a round only if it clears two independent checks.

**Standalone quality** trains a model on the candidate alone and scores it
10 x AUC against the round's held-out validation set. It is independent of the
current pool by construction.

**Redundancy** is a leave-one-out screen: the marginal AUC of adding the
candidate to the already-accepted pool must exceed a small threshold. Its only
job is to reject near-duplicates.

Separating them is not fastidiousness; a single pool-relative metric
systematically rejects good data, as section 6.4 measures.

### 4.4 Payment

A round's Shapley values are converted to integer basis points by
largest-remainder apportionment and posted on-chain, where they lock permanently.
Buyers then purchase access at any time; each purchase is held briefly, during
which a buyer dispute may be raised against it, and on release divides among
contributors by the locked shares. A round with no buyers is not unresolved: it
is a settled split with no revenue yet.

This separation matters for a practical reason. If finalization required revenue,
a round nobody bought would never conclude and its contributors would never learn
what they had earned. Locking the proportions and letting the money arrive
afterward, indefinitely, removes that coupling.

## 5. Implementation

Smart contracts in Solidity (ModelRegistry, DisputeGame with an on-chain tree
traversal library, ContributorRegistry, ModelMarketplace), an oracle in Python
(FastAPI, XGBoost, web3.py), and a React frontend covering contributor
registration, the marketplace, and an interactive dispute walkthrough. Datasets
are stored on IPFS and referenced on-chain by content hash. The model class is
restricted to XGBoost ensembles of at most 150 trees and depth at most 6, a bound
enforced at model-commit time for on-chain gas safety rather than a modelling
preference.

## 6. Evaluation

All experiments run on three UCI datasets (Adult Income, Credit Card Default,
Bank Marketing), subsampled to 8,000 rows. Contributors are simulated by
partitioning a dataset into shards and flipping a controlled fraction of labels
in some of them, which supplies ground truth the valuation must recover.

### 6.1 Determinism holds under independent recomputation

Three independent runs, each rebuilding the utility function and retraining every
model from scratch as a verifier would, produced identical SHA-256 fingerprints
over the Shapley vector. A different committed seed produced a different
fingerprint. Reproducibility is therefore not an artifact of caching or shared
state within one process.

### 6.2 On-chain dispute cost is near-constant

| Trace steps | Trees | L1 rounds | L2 rounds | Terminal gas | Full round trip |
|---|---|---|---|---|---|
| 8 | 2 | 3 | 1 | 66,452 | 659,997 |
| 64 | 8 | 6 | 3 | 68,063 | 910,392 |
| 512 | 32 | 9 | 5 | 69,689 | 1,181,940 |
| 4,096 | 128 | 12 | 7 | 71,303 | 1,474,566 |
| 36,864 | 150 | 15 | 8 | 72,128 | 1,741,530 |

The terminal step is the claim: replaying one tree costs 66k to 72k gas across a
4,608-fold growth in trace length, since it is bounded by tree depth rather than
by the size of the disputed computation. Bisection rounds grow logarithmically,
3 to 15 at level one and 1 to 8 at level two. The final row is a realistic round:
K=256 permutations over 144 steps against the maximum permitted ensemble.

### 6.3 The valuation recovers data quality, above a noise floor

Contributors 0-2 clean; 3, 4, 5 corrupted at 15%, 30%, 50% label-flip rates.

| Dataset | Clean mean | Corrupted mean | Severity ordering | Worst clean beats best corrupted |
|---|---|---|---|---|
| Adult | 0.0805 | 0.0411 | yes | no |
| Credit Default | 0.0708 | 0.0146 | yes | yes |
| Bank Marketing | 0.0980 | 0.0293 | yes | no |

On all three datasets, clean contributors out-earn corrupted ones on average, the
ordering tracks corruption severity, and the 50%-corrupted contributor receives a
*negative* value: it is identified as actively harmful. But 15% corruption is not
reliably separable from ordinary shard-to-shard variation; on two of three
datasets the mildly corrupted contributor outscored some clean ones. The
valuation detects substantially degraded data, not slightly degraded data.

### 6.4 A pool-relative threshold rejects novel data

Marginal AUC of candidate types as the accepted pool grows:

| Pool size | Novel | Exact duplicate | Near duplicate | Label noise | Novel margin |
|---|---|---|---|---|---|
| 1 | +0.00647 | -0.00011 | -0.00245 | -0.07404 | +0.00658 |
| 2 | +0.01311 | +0.00092 | +0.00566 | -0.03039 | +0.00746 |
| 3 | +0.00813 | +0.00192 | +0.00759 | -0.01584 | +0.00054 |
| 4 | -0.00001 | -0.00692 | -0.00452 | -0.00462 | +0.00451 |

Novel data outranks every redundant candidate at every pool size, so the
*ordering* is reliable. The *margin* is not: it ranges from 0.0005 to 0.0074 and
does not decay monotonically. Once three shards of one distribution are pooled,
genuinely novel data scores about +0.0003 and a fixed 0.005 threshold rejects it.
This is the measurement behind section 4.3: redundancy is a dependable
duplicate-catcher and an undependable quality bar, so the quality bar belongs on
the pool-independent score.

### 6.5 Convergence, measured in the units that are paid

Averaged over five seeds per K, against exact Shapley (n=6, 64 utility
evaluations, 1.8s):

| K | Mean absolute error | Mean max share gap (bps) |
|---|---|---|
| 2 | 0.07935 | 3,252 |
| 5 | 0.03754 | 2,038 |
| 10 | 0.02400 | 1,286 |
| 25 | 0.01862 | 1,155 |
| 50 | 0.01545 | 744 |
| 100 | 0.00892 | 442 |

Error falls monotonically in K. We report the share gap alongside it because
basis points are what the protocol actually spends, and because exact rank
agreement is a misleading metric here: the top four exact values span 0.0854 to
0.0961, a spread narrower than the estimator's own error, so those contributors
are statistically tied and no sampling budget orders them stably.

## 7. Limitations

### 7.1 Reproducibility is not accuracy

This is the limitation we most want stated plainly, because the mechanism invites
the opposite reading. A committed seed guarantees that recomputation agrees. It
guarantees nothing about whether the agreed-upon number is close to the Shapley
value it estimates.

Section 6.5 quantifies the gap: at K=100 the worst contributor's share is 442
basis points from exact on average and 942 in the worst case observed, 4.4% to
9.4% of the reward pool. Two operators running the same round honestly at the
same K with different seeds produce splits that differ by that much, and because
both executed correctly, the dispute game cannot separate them. The fraud proof
establishes that a traversal ran as claimed; it is silent on whether the
estimator had converged.

The implementation now refuses to lock a split whose expected gap exceeds a
tolerance, estimating the gap as 4780/sqrt(K) (fitted to the measurements within
18%, consistent with the Monte Carlo rate). The default tolerance of 500 bps
requires K >= 92. This bounds the exposure; it does not eliminate it, and the
constant is calibrated on one configuration rather than derived.

### 7.2 The quality bar is not calibrated across tasks

The 8.0 auto-carry threshold on a 10 x AUC scale assumes comparability across
datasets, and section 6.3 shows it is not: clean contributors scored 8.58-8.74 on
Adult and 8.90-8.96 on Bank Marketing but only 7.53-7.60 on Credit Default. The
same honest data clears the bar on two tasks and fails on the third, because
AUC measures how learnable the task is, not how good the contributor is. The bar
should be set per round against that round's achievable AUC.

### 7.3 Further limitations

- Seed generation uses a future block hash as a placeholder for a VRF and is
  biasable by a miner.
- Datasets on IPFS are publicly retrievable by CID, so the system as built suits
  non-sensitive tabular data; sensitive data requires an encrypted-contribution
  extension that does not exist here.
- The admission gate is enforced by the oracle, not on-chain.
- A dispute that reaches an impossible state has no timeout resolution path.
- Evaluation uses simulated contributors derived by partitioning public datasets,
  not genuinely independent data holders.

## 8. Conclusion

**[TEAM]**

---

## Reproducing the results

```bash
cd oracle && python -m eval.run_all
cd contracts && npx hardhat run scripts/bench-gas.js --network hardhat
```

Results are written to `oracle/eval/results/*.json` and figures to
`oracle/eval/figures/` (PNG and PDF). Figures are generated from the saved JSON
rather than recomputed, so a figure cannot disagree with a number quoted here.

Figures available: `convergence.pdf` (error and share gap against K),
`gas.pdf` (terminal cost and bisection rounds), `quality_recovery.pdf`
(per-contributor values across the three datasets), `loo_separation.pdf`
(candidate types against pool saturation).
