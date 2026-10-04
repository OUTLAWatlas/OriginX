# Patent claim drafts (M12)

**Status: technical drafting input, not legal drafting.** These are written to
capture precisely what the system does and where its novelty sits, in a shape a
patent attorney can work from. Claim scope, statutory language, dependency
structure, and jurisdiction-specific requirements are an attorney's call, and
Indian Patent Office practice on computer-related inventions in particular
(Section 3(k) and the CRI guidelines) needs professional review before filing.

Everything claimed below is implemented and measured in this repository. Nothing
here describes an intended feature.

## Prior-art posture

The claims should be positioned against two distinct bodies of art, because the
contribution sits between them and is unremarkable within either alone:

- **Data valuation.** Shapley-based data valuation, including truncated Monte
  Carlo estimation, is established. Claiming Shapley valuation of data is not
  available and should not be attempted.
- **Interactive fraud proofs.** Bisection-based dispute resolution over
  off-chain computation is established in optimistic rollups. Claiming bisection
  as such is not available.

The defensible position is the specific combination and the specific adaptations:
seed commitment *ordered against the registration window* to make recomputation
decisive, and a bisection whose *second level descends into the internal
structure of a tree ensemble* so that the terminal on-chain step is a single tree
traversal of bounded cost. The attorney should also consider whether the
precision gate (claim 4) is separately claimable, since it addresses a failure
mode the fraud-proof art does not reach.

---

## Independent claim 1: committed-seed verifiable data valuation

A computer-implemented method for allocating payment among data contributors,
comprising:

1. receiving, during a registration window, a plurality of data contributions,
   each associated with a contributor identifier;
2. closing the registration window;
3. **after** closing the registration window, obtaining a seed value and
   recording a commitment to the seed value in a distributed ledger;
4. deriving, deterministically from the committed seed value, a sequence of
   permutations of the contributions;
5. computing for each contribution a marginal-contribution estimate by
   evaluating, for each permutation in the sequence, a utility of a model
   trained on the coalition of contributions preceding that contribution and a
   utility of the coalition including it;
6. generating an evaluation trace comprising one record per permutation position,
   each record encoding the contribution evaluated, the utility before, and the
   utility after;
7. recording a cryptographic accumulator over the evaluation trace in the
   distributed ledger; and
8. allocating payment among the contributor identifiers in proportion to the
   marginal-contribution estimates,

wherein the ordering of steps 2 and 3 prevents a contribution from being selected
with knowledge of the seed value, and wherein the deterministic derivation in
step 4 causes any party independently repeating steps 4 to 6 with the committed
seed value to obtain an identical evaluation trace.

**Note for the attorney.** The force of this claim is in the *ordering* and in
the *trace*, not in the valuation. Step 3-after-step-2 is what makes the seed
unexploitable; the trace in steps 6 and 7 is what makes claim 2 possible at all.
A draft that recites Shapley estimation without both is claiming known art.

## Independent claim 2: two-level bisection over a tree ensemble

A computer-implemented method for resolving a dispute concerning a
marginal-contribution estimate computed off-chain, comprising:

1. receiving, at a smart contract, a challenge referencing a cryptographic
   accumulator over an evaluation trace, the challenge accompanied by a bond;
2. receiving a matching bond from a responding party;
3. iteratively narrowing a contested interval over positions of the evaluation
   trace by receiving, for a midpoint position, a trace record and an inclusion
   proof verified against the accumulator, and reducing the interval to one side
   of the midpoint, until the interval identifies a single evaluation;
4. receiving a commitment to a plurality of per-tree outputs of a tree ensemble
   for an input associated with the single identified evaluation;
5. iteratively narrowing a second contested interval over indices of the tree
   ensemble, by receiving for a midpoint index a per-tree output and an inclusion
   proof verified against the commitment of step 4, until the second interval
   identifies a single tree;
6. receiving a serialized representation of the single identified tree, an
   inclusion proof of that tree against a previously committed model accumulator,
   and a claimed output;
7. executing, by the smart contract, a traversal of the serialized tree on the
   input to produce a computed output; and
8. resolving the dispute in favour of the challenging party when the computed
   output differs from the claimed output, and otherwise in favour of the
   responding party,

wherein the smart contract at no point trains a model or evaluates the ensemble
in full, and wherein the computational cost of step 7 is bounded by the depth of
a single tree independently of the number of positions in the evaluation trace.

**Note for the attorney.** The distinguishing feature against rollup bisection art
is steps 4 and 5: a second bisection *inside the model's structure*, which is what
reduces the terminal step from "evaluate an ensemble" to "traverse one tree."
Measured at 66,452 to 72,128 gas across a 4,608-fold growth in disputed trace
length (see PAPER.md section 6.2), which is the evidence for the "bounded by
depth independently of trace length" limitation.

## Independent claim 3: two-part admission gate

A computer-implemented method for admitting a data contribution to a valuation
round, comprising:

1. computing a first score by training a model on the candidate contribution
   alone and evaluating it against a held-out validation set, the first score
   being independent of other contributions already accepted;
2. computing a second score as the change in a utility measure when the candidate
   contribution is added to the set of already-accepted contributions;
3. admitting the candidate only when the first score satisfies a quality
   threshold **and** the second score satisfies a separate redundancy threshold;
4. recording, upon admission, the candidate's first score and the contribution in
   a persistent record associated with the contributor identifier; and
5. in a subsequent valuation round, including the recorded contribution
   automatically, without resubmission, when its recorded first score satisfies
   an auto-carry threshold,

wherein a contribution whose recorded first score fails the auto-carry threshold
is admitted to a subsequent round only upon resubmission satisfying both a
relative improvement over the recorded first score and the quality threshold.

**Note for the attorney.** Separating 1 and 2 is the inventive step, and it has
empirical support: a pool-relative measure alone rejects genuinely novel data
once the pool saturates (PAPER.md section 6.4, novel data at +0.0003 against a
0.005 threshold). That measurement is the argument that separating them is a
technical solution to a technical problem rather than an arbitrary design choice,
which may matter for Section 3(k).

## Independent claim 4: precision-gated settlement

A computer-implemented method for finalizing a payment allocation derived from a
sampling-based estimator, comprising:

1. determining a sample count used to produce the allocation, from the number of
   records in a committed evaluation trace and the number of contributions;
2. estimating a bound on the deviation between the allocation and an exact
   allocation, as a decreasing function of the sample count;
3. comparing the estimated bound against a tolerance;
4. refusing to record the allocation in a distributed ledger when the estimated
   bound exceeds the tolerance; and
5. recording, together with any allocation that is admitted, both the sample
   count and the estimated bound,

wherein the sample count in step 1 is not supplied by the party requesting
settlement but derived from the committed trace, and is therefore not revisable
after the estimate was produced.

**Note for the attorney.** This may be the most genuinely novel claim, and it is
also the least conventional. It addresses a failure that fraud proofs
structurally cannot catch: an honest, reproducible, under-converged computation.
Both the problem and the remedy are, as far as we are aware, unaddressed in the
verifiable-computation art, because that art assumes the fault is dishonesty. We
suggest it be drafted carefully rather than as an afterthought dependent claim.

---

## Dependent claims (sketch)

Against claim 1:
- 1a. wherein the seed value is derived from a block hash of a block not yet
  mined at the time the registration window closes.
- 1b. wherein the seed value is obtained from a verifiable random function.
- 1c. wherein the accumulator of step 7 is a Merkle root and each trace record is
  a leaf.
- 1d. wherein allocating payment comprises converting the estimates to integer
  shares by largest-remainder apportionment such that the shares sum to a fixed
  total.

Against claim 2:
- 2a. wherein the challenge carries a kind selected from a provider kind and a
  buyer kind, and the remedy on resolution is selected by that kind while the
  narrowing of steps 3 and 5 is identical for both.
- 2b. wherein resolution in favour of the challenging party invalidates the
  valuation round and prevents recording of the allocation, rather than adjusting
  an individual allocation.
- 2c. wherein each party's failure to act within a deadline resolves the dispute
  against that party.
- 2d. wherein the serialized tree representation encodes each node in a
  fixed-width record enabling traversal without decoding the full tree.

Against claim 3:
- 3a. wherein the first score is a monotonic function of area under the receiver
  operating characteristic curve.
- 3b. wherein the relative improvement requirement and the quality threshold are
  combined by taking whichever is the stricter bound.

Against claim 4:
- 4a. wherein the decreasing function is proportional to the inverse square root
  of the sample count.
- 4b. wherein the tolerance is expressible as a fraction of the total allocation.

---

## Claim-to-implementation map

For the attorney and for the specification's enablement requirement.

| Claim | Implementation |
|---|---|
| 1, steps 3-5 | `oracle/shapley/tmc_shapley.py` (`seed_to_int`, `get_permutation`, `tmc_shapley`) |
| 1, steps 6-7 | `oracle/main.py` (`run_shapley`), `oracle/merkle/eval_trace_tree.py` |
| 1, step 8 + 1d | `oracle/shapley/shares.py` (`compute_share_bps`) |
| 2, steps 1-3 | `contracts/contracts/DisputeGame.sol` (`initiateDispute`, `respondToDispute`, `bisectL1`) |
| 2, steps 4-5 | `DisputeGame.sol` (`commitL2`, `bisectL2`), `oracle/merkle/partial_sum_tree.py` |
| 2, steps 6-8 | `DisputeGame.sol` (`submitTreeProof`), `contracts/contracts/TreeTraversal.sol` |
| 2a | `DisputeGame.DisputeKind`; remedies in `oracle/main.py` (`lock_shares`) and `ModelMarketplace.settlePurchase` |
| 2b | `oracle/main.py` (`lock_shares`, provider-dispute refusal) |
| 2d | `oracle/shapley/tree_serializer.py` (8-byte node records) |
| 3 | `oracle/shapley/quality_gate.py`, `oracle/shapley/loo_filter.py`, `oracle/main.py` (`screen`) |
| 3, steps 4-5 | `oracle/store.py` (`ContributorRecord`, `contributors_at_or_above`) |
| 4 | `oracle/shapley/precision.py`, `oracle/main.py` (`lock_shares`) |

## Evidence for the specification

Measurements that support the claimed technical effects, all reproducible from
this repository:

- Terminal dispute cost 66,452 to 72,128 gas across 8 to 36,864 trace steps and
  2 to 150 trees (`oracle/eval/results/gas_benchmark.json`).
- Bisection rounds 3 to 15 (level one) and 1 to 8 (level two) over the same range,
  consistent with logarithmic growth.
- Byte-identical recomputation across independent re-trainings
  (`determinism.json`).
- Pool-relative screening rejecting novel data at +0.0003 once saturated
  (`loo_separation.json`), supporting claim 3.
- Share deviation of 442 bps at K=100 (`convergence.json`), supporting the
  problem claim 4 solves.
