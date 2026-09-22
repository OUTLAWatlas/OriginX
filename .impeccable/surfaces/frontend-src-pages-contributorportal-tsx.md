---
version: 1
slug: "frontend-src-pages-contributorportal-tsx"
primary_target: "frontend/src/pages/ContributorPortal.tsx"
related_targets: []
---

## Surface

Contributor portal — the primary user-facing surface for data contributors registering datasets and tracking verified rewards. Operate mode. React 18 + Vite + Tailwind v4 + ethers.js v6, wired to the live local stack (Hardhat node + FastAPI oracle + MetaMask).

## Job and audience

Data contributors (hospitals, financial institutions, independent researchers) deciding whether to register a proprietary dataset and stake collateral, in exchange for a reward proportional to its verified marginal contribution.

## Outcome and proof

Register a dataset, watch it move through screening/staking/computation/challenge window, claim the resulting reward. Success = trusting the payout without trusting the operator's word, because every step is logged, timestamped, and disputable.

## Direction contract

THESIS: registering a dataset is a chain-of-custody event, not a form submission — a sequentially-numbered evidence tag whose every subsequent step (screened, staked, registered, computing, challenge window, recorded) is a signed, timestamped hand-off entry in an append-only chain. Refuses the generic Web3-dashboard default of glassy cards on a dark gradient with no sense of sequence or custody.

OWN-WORLD: cool archival-white ground (never warm cream/parchment), near-black ink, one disciplined accent — deep evidence-tag red (#9A2B1E family) reserved for the tag/stamp and active hand-off moments only; muted ink-blue (#2B3A5C family) for "in custody / held" states. Workhorse grotesk (IBM Plex Sans) for body/UI text, IBM Plex Mono with tabular figures for tag numbers, timestamps, stake amounts, and every measured value. RAISE (borrowed from the Signal Bench/oscilloscope challenger): every measured value — Shapley score, marginal AUC, gas cost — renders against a small fixed calibrated scale/tick strip beside it, never a bare number.

STORY: a contributor arrives uncertain whether to trust the system; the first viewport proves the custody chain is real and disputable rather than claiming it is.

FIRST VIEWPORT: a register — a vertical list of the contributor's dataset tags, each with its tag number, a compact custody-chain progress strip, and its live Shapley value/reward once available (against the calibrated scale). "Register a new dataset" sits fixed at the top, tag-shaped, not a generic button.

FORM: courtroom chain-of-custody / evidence-tag world, IMPECCABLE'S PICK card, seed key ac8caab6.

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance.

## Scope and boundaries

Full surface, all states. Wired to the real stack: live ethers.js contract calls, live oracle HTTP calls, MetaMask, tested against the local Hardhat node + oracle server. Untouched: contract ABIs, oracle API contracts, protocol logic.

## States and ranges

Dataset lifecycle: upload (CSV parsed client-side) → LOO screening (pending/approved/rejected-with-reason) → stake + on-chain registration (wallet signature) → awaiting round close → seed revealed → Shapley computing → round complete (value shown) → challenge window open (countdown) → recorded → reward claimable → claimed. Also: wallet-not-connected, wrong-network, tx-pending/failed, empty register. Realistic range: a handful of datasets across a few rounds, not hundreds.

## Interaction and layout

Register (list) → tag detail (single dataset's full custody chain, one page). Wallet connect gates the register. Each custody-chain step stamps into place with a brief ink-impression animation on completion. Responsive: register collapses to single-column tags on narrow widths.

## Constraints and open decisions

Platform: web. No named accessibility standard yet — apply sensible defaults. Open: exact folio/tag numbering scheme; whether SHAP report and reward-claim live on the tag-detail page or split (resolved during build: same page, since the lifecycle is one continuous chain).
