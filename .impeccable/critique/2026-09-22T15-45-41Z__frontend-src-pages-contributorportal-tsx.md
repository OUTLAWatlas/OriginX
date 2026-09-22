---
target: contributor portal
total_score: 18
max_score: 40
na_heuristics: 
p0_count: 2
p1_count: 2
target_identity: "file:F:\\projects\\dataprovenance\\frontend\\src\\pages\\ContributorPortal.tsx"
target_fingerprint: "sha256:ce1c2dae581d7e3012f1a1dda64b5da9c32e7da6e75285d31f54d951d35ca097"
target_path: "F:\\projects\\dataprovenance\\frontend\\src\\pages\\ContributorPortal.tsx"
timestamp: 2026-09-22T15-45-41Z
slug: frontend-src-pages-contributorportal-tsx
---
# Critique: OriginX Contributor Portal

## Design Health Score

| # | Heuristic | Score | Key Issue |
|---|---|---|---|
| 1 | Visibility of System Status | 2/4 | Custody chain renders a non-monotonic, contradictory timeline |
| 2 | Match System / Real World | 3/4 | Raw feature indices, "base units", placeholder IPFS string leak into copy |
| 3 | User Control and Freedom | 1/4 | No router, refresh loses state, no second registration |
| 4 | Consistency and Standards | 3/4 | Token discipline holds, but system's own rules broken in same tree that defines them |
| 5 | Error Prevention | 1/4 | Irreversible stake behind one unconfirmed click; column-picker unwired |
| 6 | Recognition Rather Than Recall | 2/4 | No round list, filename discarded, unlabeled scale max |
| 7 | Flexibility and Efficiency | 1/4 | No deep links, no copy-to-clipboard, no export |
| 8 | Aesthetic and Minimalist Design | 3/4 | No actual overflow (detector-confirmed); mostly-empty first viewport |
| 9 | Error Recovery | 1/4 | No catch on claim tx or contributor-info fetch |
| 10 | Help and Documentation | 1/4 | Nothing explains Shapley, seed, stake fate, or disputes |

**Total: 18/40 — Poor.**

## Design Specificity Verdict
World is genuinely authored (custody-chain vocabulary, struck-ink stamp, custody-meaning color semantics) but specific to the idea of provenance, not this system's actual differentiators (committed seed, Merkle root, eval-trace root, dispute game all unbuilt/unrendered). Static scan clean (0 findings); URL scan found a real low-contrast failure (2.84:1 vs 4.5:1 required) on ink-faint across 14 instances. Overlay unavailable (live-server not a command in this Impeccable build); URL-scan mode substituted successfully.

## Overall Impression
Real craft (Stamp component, token discipline) undercut by a structural bug: the custody chain fabricates/contradicts state because it stitches three unreconciled sources with no round-scoping or monotonicity check. Typing an unused round number renders a fully-stamped fake "closed" record.

## What's Working
1. Screening-before-staking sequence with honest, specific rejection copy.
2. Material discipline (no shadow/gradient/dark-mode, tabular everywhere, system-level focus rings) holds in actual code.
3. Stamp component uses a real SVG displacement filter, not a static asset.

## Priority Issues
[P0] Custody chain fabricates/contradicts records (round 7 renders a fake closed instrument) — fix: scope to roundId, force monotonicity, explicit 404 state.
[P0] Misleading privacy copy + swallowed IPFS failure reported as success — fix: honest copy, explicit confirm step, never treat failed pin as success.
[P1] No receipt at payout — claim panel unmounts on success, no timestamps anywhere — fix: terminal receipt panel, real timestamps.
[P1] Product's actual differentiators (seed/Merkle root/eval-trace root/dispute) unbuilt — fix: verify panel + dispute affordance.
[P2] Calibrated scale mis-calibrated (unlabeled per-round max, silent clamp on negative values) and its own no-bare-number rule broken by the SHAP list — fix: fix domain, explicit overflow marker, route SHAP through ScaleValue.

Also flagged: contrast failures, heading hierarchy skip, no aria-live, focus destroyed on navigation, Tag.shapleyValue unwired.

## Persona Red Flags
Jordan: bare disconnected-state first viewport, undefined "instrument" term, misleading privacy line, journey ends on unmappable feature indices.
Riley: fake round-7 record, Back exits app, unhandled claim rejection, infinite hang on backend failure, CSV comma-quoting corrupts columns.
Sam: CLOSED stamp aria-hidden with no text equivalent, color-only custody status, confirmed contrast failures, no aria-live anywhere.

## Minor Observations
Decorative red on row hover, unaligned punch-hole motif, T-00007 meaning both round and instrument, inconsistent button padding, sub-44px mobile tap targets.

## Questions to Consider
- Would surfacing the seed/Merkle root/eval-trace root as the largest page elements make the rest of the chrome unnecessary?
- What does the register look like for a rejected/slashed contributor, not just a successful one?
- Is relative standing (% of pool) a feature to show plainly, or is the current unlabeled half-scale hiding a decision not yet made?
