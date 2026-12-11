# Protocol Design: Marketplace, Multi-Contributor Datasets, Two-Sided Disputes

This extends [PRODUCT.md](PRODUCT.md)'s system flow with the mechanics worked out for:
a real buyer-funded marketplace (not an operator-funded pool), datasets built from
many individual contributions instead of one owner each, rounds that don't need to
"wait" for buyers to conclude, and disputes that go both directions (provider *and*
buyer). It supersedes the informal flow description in PRODUCT.md §"System flow".

Everything here is implementable on top of what's already built (`ContributorRegistry`,
`ModelRegistry`, `DisputeGame`, `MerkleDistributor`, the oracle's TMC-Shapley + LOO
screen) — nothing requires a new fairness mechanism beyond Shapley, which stays the
one thing responsible for dividing money.

## 1. Roles

- **Contributor** — registers a contribution (a chunk of data — "a PR") toward a round's dataset.
- **Buyer** — pays to use a round's trained model. Funds a shared pool split among that round's contributors.
- **Operator** — commits the model + validation set, opens a round, triggers Shapley.
- **Challenger** — any staked party disputing a posted result. Split into two kinds (§7).

## 2. A "dataset" is just a label, not a valuation unit

Multiple people can contribute to what's displayed as one named dataset — like PRs
landing in a repo. But there is **no nested/hierarchical Shapley**. Every individual
contribution is its own player in that round's flat TMC-Shapley computation, valued
directly by its marginal effect on the trained model. This is strictly simpler than
valuing "the dataset" and then re-splitting internally, and it's more correct: it
measures each contribution's real effect on what actually matters (model performance),
not a proxy (effect on the dataset, which is itself only a proxy for model performance).

"Dataset name" is purely a grouping label the frontend/oracle use to show contributors
their collaborators; it has no on-chain meaning and doesn't change the Shapley math.

## 3. Admission: a two-part gate

A contribution must clear **both** checks to enter a round's Shapley computation.
They intentionally test different things — conflating them was the bug caught during
design (an order-biased single metric would unfairly reject great data that happens
to arrive after the pool is already strong):

1. **Standalone quality** — train/evaluate using *only this contribution* against the
   round's held-out validation set. `quality_score = 10 × AUC`. Order-independent:
   scores the data on its own merits, regardless of what else is in the pool yet.
   - AUC 0.5 (random) → score 5. AUC 0.8 → score 8. This is the number carry-forward
     and re-admission bars (§5) are measured against.
2. **Redundancy check** — the existing LOO screen (`oracle/shapley/loo_filter.py`),
   unchanged: marginal AUC of adding this contribution *on top of the currently
   accepted pool* must clear the existing small threshold (default `0.005`). Only job:
   reject near-duplicates. Deliberately lenient — it is not a quality bar.

Both oracle calls already mostly exist: (1) is a new standalone-eval function, a
strict subset of what `loo_screen` already computes (skip the "existing pool" side);
(2) is `loo_screen` as-is.

## 4. Locking a round: percentages, not payouts

A round "finalizing" means **its Shapley split is permanently locked**, independent of
whether any buyer has purchased anything yet:

```
registration closes → screening (§3) → seed reveal → oracle runs TMC-Shapley
  → posts each admitted contributor's shareBps (basis points, sums to 10000)
  → challenge window (provider disputes only, §7) → unchallenged/resolved
  → shareBps LOCKED forever for this round
```

A round with zero buyers is not "unresolved" — it's a fully settled listing with a
locked split and a $0 balance so far. Nothing about finalizing depends on revenue.

## 5. The marketplace: an accrual ledger, not a one-shot pool

Replaces `MerkleDistributor`'s single fixed-pool model (doesn't fit an open-ended buyer
stream) with a running per-contributor ledger:

- `purchaseAccess(roundId)` — buyer pays; funds enter a short hold (mirrors
  `DisputeGame.ROUND_DURATION`, 2 days) during which a **buyer dispute** (§7) can be
  raised against *that specific purchase*.
- If unchallenged, the purchase releases: for every contributor `c` in the round,
  `claimable[c] += payment × shareBps[roundId][c] / 10000`.
- If a buyer dispute resolves in the buyer's favor, that purchase refunds instead of
  releasing — no clawback of already-distributed funds, because nothing was
  distributed yet during the hold.
- Contributors `claim()` their accumulated balance whenever they like, across any
  number of rounds and any number of buyers, indefinitely.

Real cost tradeoff worth stating plainly: this is O(number of contributors) work per
purchase (every contributor's balance gets touched), versus `MerkleDistributor`'s O(1)
claim against a fixed root. It's the right tradeoff for an open-ended revenue stream —
a fixed Merkle root can't represent "money that hasn't arrived yet."

## 6. Carry-forward across rounds

Nobody re-uploads a file, ever — IPFS CIDs are permanent, reusable references, and a
contribution only needs to be *screened once*, not re-verified each round.

- **Locked quality score ≥ 8.0** → the contribution auto-carries into every future
  round's model. No action needed. (This is also the auto-carry bar, not a separate number.)
- **Below 8.0** → does not carry forward automatically. To get into a later round, the
  contributor re-submits and must clear the re-admission bar:
  `new_score ≥ max(old_score + 2.5, 8.0)` — i.e. a 25%-of-scale relative improvement
  over their own last attempt, *and* the same absolute bar everyone else needed to
  auto-carry. Whichever floor is stricter wins. (Someone at 5.0 needs 8.0, not 7.5,
  since 7.5 doesn't clear the absolute floor.)
- Every re-attempt still runs through the full two-part gate in §3 — the 8.0/2.5 rule
  governs standalone quality; the redundancy check applies independently as always.

This makes "dataset version 2" cheap to assemble: high-quality history carries forward
for free, only genuinely new or previously-rejected-but-improved contributions need
fresh evaluation. Compute per round stays bounded by that round's *new* submissions,
not the full cumulative history.

## 7. Disputes: two-sided, one mechanism

`DisputeGame`'s actual bisection machinery (Level 1 eval-trace bisection → Level 2
partial-sum bisection → one on-chain tree traversal) is unchanged and shared by both
kinds — it's already agnostic to *why* something is being disputed, only *whether a
specific claimed value is correct*. A `DisputeKind` tag branches the remedy:

| | **Provider dispute** | **Buyer dispute** | **Shares dispute** |
|---|---|---|---|
| Claim | "my locked score/share is too low" | "I paid for a share that was too high" | "this contributor's payout total is wrong" |
| Raised during | the round's challenge window, before `shareBps` locks (§4) | a purchase's hold window, before that purchase releases (§5) | the round's challenge window |
| What is bisected | the evaluation trace, then the model's trees | the same | the permutations, then one marginal |
| Terminal check | replay one tree on-chain | the same | one marginal against the two trace steps it is the difference of |
| Remedy on challenger win | the round is invalidated: shares cannot lock until it is recomputed and re-posted | that specific purchase refunds instead of releasing | the round is invalidated, as for a provider dispute |
| Remedy on oracle win | challenger's bond slashed (as today) | challenger's bond slashed (as today) | challenger's bond slashed |

No new verification logic — only new bookkeeping for which remedy a resolved dispute
triggers, applied by the oracle (provider case, before posting `shareBps`) or the
marketplace contract (buyer case, at purchase-release time).

**Why a won provider dispute invalidates rather than adjusts.** An earlier draft of
this document said a won provider dispute "bumps that contributor's payout." That is
not implementable, and the gap only became visible while building it. The bisection
game proves one specific claimed tree traversal was wrong; it never produces a
corrected Shapley value, because the correct value depends on the whole computation,
not the single step that was isolated. Patching the disputed contributor's share with
a number nobody derived would be a guess wearing a proof's clothes. So `lock-shares`
refuses the round outright: the posted result is proven untrustworthy, the oracle's
bond is already slashed on-chain by `DisputeGame`, and the operator must recompute and
re-post.

### What a dispute checks

Every trace step commits three things for its coalition: the model's Merkle root, the
model's prediction for each validation point, and the AUC of those predictions. The
validation set (input hashes and labels) is committed once on `ModelRegistry`.

1. **Bisect** the trace to one step.
2. **Reveal:** the oracle opens the step and the chain recomputes the AUC from the
   predictions. A score that does not follow loses here.
3. **Challenge a prediction:** the challenger picks a validation point. The oracle
   commits the model's running total after each tree, ending at the claimed prediction.
4. **Bisect** the trees and replay the one contested tree on-chain.

A step is bound to its place in the computation, not merely to the trace: `revealStep`
recomputes the round's permutation from the seed `ContributorRegistry` revealed, and
rejects a step whose contributor is not the one that permutation puts at that position,
or whose trace index is not `permutation * n + position`. The permutation is a keccak
Fisher-Yates shuffle, implemented identically in Solidity, Python and JavaScript, so
nobody has to be trusted for which coalitions were valued.

A **shares dispute** covers the step from trace scores to money. The operator commits
each contributor's summed marginal contribution to `ModelRegistry`, and
`ModelMarketplace.derivedShares` apportions those totals to basis points on-chain
(largest remainder, negatives clipped to zero) — the operator names no percentages at
all. To dispute one total, the oracle commits that contributor's running marginal after
each permutation, which must end at the committed total; the parties bisect to one
permutation; and `proveMarginal` checks that one marginal against the difference of two
committed trace steps' scores. It does **not** recompute those scores: a false score is
a provider dispute, which is why the terminal check stays cheap.

| Lie | Caught on-chain? |
|---|---|
| Score does not match the predictions | Yes, at the reveal |
| Prediction does not match the committed model | Yes, at the tree replay |
| Step is attributed to the wrong contributor or position | Yes, against the committed seed |
| A contributor's payout total does not follow from the trace | Yes, by `proveMarginal` |
| Shares do not follow from the totals | Cannot happen: the chain derives them |
| Model is not what training on that coalition gives | **No.** The chain cannot retrain |

Scores are integers on both sides (AUC x 1e6, floored; predictions are fixed-point
sums of tree outputs), and so are the marginal totals and the apportionment to basis
points — nothing that decides money is computed in floating point. The validation set
is capped at 256 points: the reveal costs about 0.9M gas at 100 points and 4.5M at 256.

## 8. Contract-level changes

- **New `ModelMarketplace.sol`**: `purchaseAccess`, `shareBps[roundId][contributor]`
  (write-once per round), `claimable[contributor]`, `claim()`, purchase hold +
  release/refund per §5.
- **`DisputeGame.sol`**: add `DisputeKind { PROVIDER, BUYER }` to `Dispute`; no change
  to the bisection state machine itself.
- **`MerkleDistributor.sol`**: superseded by `ModelMarketplace`'s ledger for new
  rounds; leave as-is for existing test coverage rather than deleting outright.
- **`ContributorRegistry.sol`**: no structural change — it already maps one address to
  one registered contribution per round; carry-forward (§6) is oracle/off-chain
  bookkeeping (which CIDs are already-locked ≥8.0) plus a cheap on-chain re-reference,
  not a new contract concept.

## 9. Oracle-level changes

- New standalone-quality eval function (§3.1) — subset of existing LOO code path.
- `lock-shares` (built): computes `shareBps` by largest-remainder apportionment so the
  posted shares sum to exactly 10000 (the contract reverts otherwise), and refuses to
  lock a round that lost a provider dispute. Reads dispute state from the chain itself
  rather than trusting the caller, the same way `/screen` refuses a client-supplied
  validation set.
- `contributor-set` + `run-shapley(use_registered_set=true)` (built): assembles a
  round's contributors server-side from the ledger, so a contribution at or above
  the auto-carry bar enters later rounds with no resubmission and no caller gets to
  name the contributor set by hand. The ledger stores each contribution's dataset
  alongside its score, since carrying one forward needs the data, not the number.
- New endpoints: record a buyer purchase and its hold-release/refund outcome; expose
  a contributor's cumulative claimable balance across rounds.

## 9b. Known limitation: K determines the payout

The evaluation (`oracle/eval/`) measured how far a TMC estimate lands from exact
Shapley in the units the protocol actually spends. At K=100 over five seeds, the
worst contributor share was still 442 bps from exact on average, 942 bps at worst:
4.4% to 9.4% of the pool moved by the choice of committed seed alone.

Every such run is honest and reproducible, so the bisection game cannot separate
them. It proves a traversal was executed as claimed; it says nothing about whether
the estimator had converged. Committed-seed determinism is a reproducibility
guarantee, not an accuracy one, and the paper should not let a reader conflate them.

K cannot be forged after the fact, since the evaluation trace is K x n steps and the
trace root commits to it.

**Now gated.** `lock-shares` derives K from the trace length and refuses to lock a
split whose expected share gap exceeds a tolerance (default 500 bps, requiring
K>=92). The estimate uses gap ~ 4780/sqrt(K), fitted on the evaluation data to
within 18% and matching the Monte Carlo rate theory predicts. The caller can raise
the tolerance to lock an imprecise split deliberately, and the response always
reports the K and the estimated gap, so an imprecise split is a disclosed choice
rather than an accident.

The constant was calibrated at n=6 on Adult Income and is a planning heuristic, not
a per-round guarantee: the real spread depends on how separated that round's
contributors are. A round needing a true guarantee has to measure its own spread by
rerunning under several seeds, at K extra trainings per seed.

## 9c. Rounds are now first-class on-chain

Both registries were originally single-instance: `ModelRegistry` held one model
for the lifetime of the deployment, and `ContributorRegistry` had one global
registration window with one registration per address, ever. The oracle's rounds
and the chain's could therefore only correspond for round one, a contributor
could never contribute twice, and the chain had no way to say "no such round",
which is what let the portal render unrelated state as though it belonged to a
round the user typed.

Both are now keyed by round id. `ContributorRegistry` has an explicit
`openRound`, so `NONE / OPEN / CLOSED` is a real state, and each round keeps its
own seed, contributor list and window. `ModelRegistry.requireModel(roundId)`
reverts rather than returning zeroes, which is what used to collapse the
level-two bisection interval to [0, 0). `DisputeGame` carries the round id a
dispute is about, checks the model is committed when the dispute opens rather
than failing halfway through, and `ModelMarketplace` binds a flagged dispute to
the purchased round by id as well as by trace root.

## 10. Explicitly out of scope for now

- A single dataset as a persistent entity with its own identity across rounds (the
  "real repo" model) — rejected in favor of round-scoped Shapley + carry-forward,
  which gets the same practical effect (good data doesn't need re-submission) without
  needing incremental/warm-start Shapley research.
- Recomputing the admission score on-chain. The quality bar itself is now enforced
  there: `admitContributor` refuses a score below `QUALITY_BAR` and records the
  one-step trace the score came from, so the model and predictions behind it are
  committed. But the chain compares a number the operator attests to, and cannot
  recompute it without the dataset. Checking it needs the data, off-chain.
- Proving the committed model is the one trained on the registered data. Every
  dispute above proves the oracle computed honestly *with the model it committed*.
- A VRF for the round seed. It comes from a block hash `SEED_DELAY_BLOCKS` after
  registration closes, and `rearmSeed` lets anyone re-arm it once that hash expires,
  so stalling to grind a seed costs a block each time and cannot kill the round.
