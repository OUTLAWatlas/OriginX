---
name: OriginX
description: Provenance Ledger — a chain-of-custody visual system for a verifiable data marketplace
colors:
  ground: "#f4f3ef"
  ground-raised: "#ffffff"
  ink: "#16140f"
  ink-soft: "#57534a"
  ink-faint: "#96917f"
  rule: "#d9d5c9"
  rule-strong: "#b7b19d"
  tag: "#9a2b1e"
  tag-soft: "#f2e3df"
  tag-ink: "#5c150c"
  custody: "#2b3a5c"
  custody-soft: "#e4e8f0"
  ok: "#2f5c3f"
  ok-soft: "#e2ece3"
typography:
  body:
    fontFamily: "IBM Plex Sans, ui-sans-serif, system-ui, sans-serif"
    fontSize: "14px"
    fontWeight: 400
    lineHeight: 1.5
  label:
    fontFamily: "IBM Plex Sans, ui-sans-serif, system-ui, sans-serif"
    fontSize: "11px"
    fontWeight: 500
    letterSpacing: "0.06em"
  measure:
    fontFamily: "IBM Plex Mono, ui-monospace, monospace"
    fontSize: "13px"
    fontWeight: 400
    fontFeature: "tabular-nums"
rounded:
  none: "0px"
  sm: "2px"
  full: "9999px"
spacing:
  xs: "4px"
  sm: "8px"
  md: "16px"
  lg: "24px"
components:
  button-primary:
    backgroundColor: "{colors.tag}"
    textColor: "{colors.ground}"
    rounded: "{rounded.none}"
    padding: "8px 16px"
  button-primary-hover:
    backgroundColor: "{colors.tag}"
  button-secondary:
    backgroundColor: "{colors.ground}"
    textColor: "{colors.ink}"
    rounded: "{rounded.sm}"
    padding: "6px 12px"
  button-secondary-hover:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.ground}"
---

# Design System: OriginX — Provenance Ledger

## Overview

**Creative North Star: "The Evidence Register"**

OriginX pays data contributors proportionally to their data's verified contribution, and the entire visual system exists to make that verification legible rather than asserted. The world is a courtroom chain-of-custody register, not a Web3 dashboard: every dataset a contributor registers is a sequentially-numbered instrument whose subsequent state changes are hand-off entries in an append-only log, each one stamped rather than merely labeled. The system refuses the category default of glassy cards on a dark gradient with glowing accent borders — there is no glass, no gradient, no glow, and no dark mode anywhere in this build. Ground is cool and archival, never warm cream or parchment; the single accent color is rationed to the tag itself and to active custody events, never spent on decoration.

**Key Characteristics:**
- Flat, bordered instrument cards on a cool archival-white ground — no shadows anywhere in the system
- One disciplined accent (evidence-tag red) reserved for the tag number, the ink stamp, and the primary custody action
- Every measured value (a Shapley score, a marginal AUC, a gas cost) renders against a fixed calibrated tick scale, never as a bare number
- Sharp rectangular corners everywhere except genuinely circular objects (status dots, the punch-hole motif, the stamp ring)
- Tabular monospace figures for every number that represents a measurement, count, address, or timestamp

## Colors

Two ink tones on one archival ground, with a single accent rationed to custody events.

### Primary
- **Evidence-Tag Red** (`#9a2b1e`): the tag number on every instrument, the primary "stake & register" action, the ink-stamp mark, and the active state of a custody-chain node. Never used decoratively — if it's on screen, something is being staked, signed, or has just completed.
- **Evidence-Tag Red, Soft** (`#f2e3df`): the background wash behind a rejected-screening or error state, paired with `tag-ink` text.
- **Tag Ink** (`#5c150c`): body text on the soft-red wash (rejection reasons, error copy).

### Secondary
- **Custody Blue** (`#2b3a5c`): the "in progress / awaiting" state — an active custody-chain node, the registration-open indicator. Signals "this is happening now," distinct from the red "this just completed" signal.
- **Custody Blue, Soft** (`#e4e8f0`): reserved background wash for custody-blue content; not yet used in a shipped component but part of the system for future "active" surfaces.

### Tertiary
- **Ledger Green** (`#2f5c3f`): confirmation states outside the custody-red vocabulary — the connected-wallet indicator dot, a positive SHAP contribution, the "CLOSED" stamp on a fully claimed instrument.
- **Ledger Green, Soft** (`#e2ece3`): background wash for a successful/approved state (LOO approval, the registered confirmation panel).

### Neutral
- **Archival White** (`#f4f3ef`): the page ground. Cool, not cream — the direction contract explicitly refused the warm-parchment default.
- **Instrument White** (`#ffffff`): raised surfaces (cards, form panels) sit one step lighter than the ground, the only elevation cue in a system with no shadows.
- **Ink** (`#16140f`): primary text.
- **Ink, Soft** (`#57534a`): secondary text (descriptions, detail lines under a custody-chain label).
- **Ink, Faint** (`#96917f`): tertiary text (step labels, scale endpoints, placeholder copy).
- **Rule** (`#d9d5c9`): dividers, card borders, the custody-chain connecting line.
- **Rule, Strong** (`#b7b19d`): pending-state node borders, the major tick marks on a calibrated scale.

### Named Rules
**The Rationed Red Rule.** Evidence-Tag Red appears only on the tag number, the primary stake/register action, a completed custody-chain node, and the ink stamp. If a second unrelated element on the same screen wants red, that is a sign the element should be custody-blue (in progress) or ledger-green (confirmed) instead.

## Typography

**Body Font:** IBM Plex Sans (with ui-sans-serif, system-ui fallback)
**Measure Font:** IBM Plex Mono (with ui-monospace fallback)

**Character:** A workhorse grotesk carries every sentence a contributor reads; a technical monospace carries every number they need to trust. The pairing is deliberately undecorated — Operate-mode surfaces earn their credibility from precision, not from a display face with a point of view.

### Hierarchy
- **Title** (600 weight, 14px, tracked wide): section headers ("REGISTER", "OPEN A NEW INSTRUMENT") — uppercase, letter-spaced, never a large display size.
- **Body** (400 weight, 14px, 1.5 line-height): all prose, descriptions, custody-chain detail lines.
- **Label** (500 weight, 11px, 0.06em tracking, uppercase): field labels, scale labels ("YOUR SHAPLEY SCORE").
- **Measure** (400-500 weight, 13px, tabular-nums, monospace): tag numbers, addresses, timestamps, stake amounts, Shapley scores, gas figures — anything that represents a measured or counted quantity.

### Named Rules
**The Tabular Measure Rule.** Any number that is counted, measured, or addresses a specific on-chain entity renders in IBM Plex Mono with tabular figures. A number that is prose (a sentence mentioning "three datasets") does not.

## Layout

Single-column, max-width content well (`max-w-2xl`, ~672px) centered under a full-width header bar. The register is a vertical list of bordered rows; drilling into an instrument replaces the list with a single-column detail page (a back-link, not a modal or drawer — the custody-chain narrative reads top to bottom like a case file). The header collapses from a single row to a stacked column below the `sm` breakpoint (640px) so the wordmark, round selector, and wallet status never compress into unreadable wrapped text.

## Elevation & Depth

Flat by construction — there are no shadows anywhere in this system. Depth is conveyed by two devices instead: a one-step lightness shift (raised instrument-white surfaces on the archival-white ground) and 1px rules (`--color-rule`) that separate regions. This is a deliberate refusal of the ambient-shadow-card look the category defaults to.

### Named Rules
**The No-Shadow Rule.** Elevation is background-lightness and border, never `box-shadow`. A component that wants to "lift off the page" gets a border and a lighter fill, not a blur.

## Shapes

Sharp rectangular corners everywhere, with radius spent only on things that are actually round: status dots and custody-chain nodes (`rounded-full`), the tag's punch-hole motif (`rounded-full`), and the stamp ring (drawn, not radius-based). Two small chrome elements — the wallet-connect button and the "dev signer" badge — use a 2px radius as the system's only non-zero, non-full radius step. Cards, form panels, the primary CTA, and every input are square-cornered.

### Named Rules
**The Round-Means-Real Rule.** Border-radius above 0 is reserved for elements that represent a genuinely circular physical object (a dot, a hole, a seal) or the two smallest interactive chrome elements. A card, panel, or primary button never rounds its corners.

## Components

### Buttons
- **Shape:** sharp corners (0px) for the primary action; 2px radius for secondary/utility actions (connect wallet).
- **Primary** (`button-primary`): Evidence-Tag Red fill, archival-white text, used exactly once per screen for the one custody-advancing action ("Stake 0.01 ETH & register", "Claim reward").
- **Secondary** (`button-secondary`): outlined in ink, fills to solid ink on hover — used for "Screen dataset," "Connect wallet."
- **Text action:** underlined ink text at 12px for reversible/low-stakes actions ("Try a different file," "← Register").

### Custody Chain (signature component)
A vertical timeline: a 10px node per step (filled red = done, hollow blue with a pulse = active, hollow gray = pending) connected by a 1px rule, with the step label and an optional detail line beside each node. This is the system's signature device — it appears compressed as a row of dots in the register list and expanded as the full vertical log on an instrument's detail page.

### Stamp (signature component)
A hand-struck ink mark: two concentric circles and a centered monospace word, rendered as SVG with a `feTurbulence`/`feDisplacementMap` filter so the ring reads as struck rather than drawn, rotated -7°, playing a single scale-and-settle entrance animation once on mount. Used only at genuine completion moments (a fully claimed instrument), never as decoration.

### Scale Value (signature component)
Every measured quantity (Shapley score, gas cost) renders as a label, a tabular numeric value, and a small tick-strip graticule beneath it with the value's position marked in Evidence-Tag Red and the scale's min/max labeled at the ends. A bare number without its scale never ships in this system.

### Cards / Panels
- **Corner style:** sharp (0px radius).
- **Background:** instrument-white on the archival-white page ground.
- **Border:** 1px `--color-rule`.
- **Internal padding:** 24px (`lg` step).

### Inputs / Fields
- **Style:** 1px rule border, instrument-white fill, sharp corners, tabular-mono for numeric fields (the round-number input).
- **Focus:** 2px Evidence-Tag Red outline with 2px offset (`:focus-visible`), applied globally, not per-component.

## Do's and Don'ts

### Do:
- **Do** render every measured value against its calibrated scale (Scale Value component), never as a bare number.
- **Do** reserve Evidence-Tag Red for the tag number, the primary custody action, completed custody-chain nodes, and the stamp.
- **Do** use tabular IBM Plex Mono for tag numbers, addresses, timestamps, and any counted/measured quantity.
- **Do** keep corners sharp; round only genuinely circular elements.

### Don't:
- **Don't** add a shadow, glass/blur effect, or gradient anywhere — the system is flat and opaque by explicit refusal of the Web3-dashboard default.
- **Don't** use dark mode or a neon/glowing accent — the world is a daylit paper register, not a terminal.
- **Don't** spend the red accent decoratively; a second unrelated red element on a screen is a sign it should be custody-blue or ledger-green instead.
- **Don't** show a Shapley value, gas cost, or other measured quantity without its scale strip.
