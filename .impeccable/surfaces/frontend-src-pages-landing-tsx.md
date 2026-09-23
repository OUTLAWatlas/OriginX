---
version: 1
slug: "frontend-src-pages-landing-tsx"
primary_target: "frontend/src/pages/Landing.tsx"
related_targets: []
---

## Surface

Public marketing/landing page for OriginX at `/`. Persuade mode. New route, separate from the contributor portal (which moves to `/app`). React 18 + Vite + Tailwind v4, extends the existing "Provenance Ledger" design system -- no new visual world.

## Job and audience

Dual: (1) data contributors deciding whether registering a dataset is worth the stake and the trust; (2) academic/technical reviewers evaluating whether the protocol's claims are real. Both arrive skeptical of another "AI-powered Web3 data marketplace" pitch.

## Outcome and proof

Contributor path ends at "Open the portal" (real, working link to `/app`). Technical path ends at a plain-language walkthrough of the two mechanisms with diagrams -- no paper/patent link, since neither is public yet (PRODUCT.md: don't fabricate claims of completion). Proof is real portal screenshots (the actual custody chain, a real Shapley value against its scale, a real claim receipt) plus mechanism diagrams -- never testimonials, logos, or counters, none of which exist honestly yet.

## Selected direction

THESIS: A marketplace that pays by verified quality has to prove its mechanisms, not assert value -- refuses the category default of a gradient hero, glassy feature cards, and fabricated social proof.

OWN-WORLD: Same Provenance Ledger system as the portal (DESIGN.md) -- archival-white ground, ink text, evidence-tag red rationed to real primary actions, custody-blue for in-progress, ledger-green for confirmed. IBM Plex Sans/Mono. Sharp corners except genuinely circular elements. No shadows, gradients, glass, dark mode, pill buttons. On this Persuade surface the accent may carry a headline underline/rule and the primary CTA, still rationed -- no new color introduced.

STORY: A skeptical visitor gets a specific, falsifiable claim first, then watches the real custody chain and a real measured value before being asked to act.

FIRST VIEWPORT: A specific headline (what the protocol pays for and how, not "revolutionize your data") beside one real screenshot of the custody chain -- not an illustration. One primary CTA. No carousel, no logo wall, no count-up numbers.

FORM: extends the established Provenance Ledger world -- precisely specified request, shaped directly, no visual-world roll.

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance.

## Scope and boundaries

New page(s): `/` (landing), `/privacy`, `/terms`. Existing portal moves from the app's single view to `/app` behind a minimal router (react-router-dom) -- the only structural change to existing code. Favicon added. Explicit anti-goals (user's hard constraints): no purple gradients, no pill-shaped buttons, no fake reviews/testimonials, no fake metrics/customer counters, no vague hero copy, no emoji icons, no em dashes, no over-the-top scroll animations, no cursor animations, no AI-slop photography, no AI-slop copy. Out of scope, handed back to the user as a checklist: custom domain purchase/DNS connection (real-world action only the user can take).

## States and ranges

Mostly static marketing content. Real screenshots captured from the live local stack (register list, tag detail with a computed Shapley value, a claim receipt). Privacy/terms are real drafted text appropriate to an academic research project handling on-chain public data -- flagged to the user as a starting draft, not lawyer-reviewed.

## Interaction and layout

Single long-scroll page, section rhythm varying density (dense mechanism diagrams, quiet section breaks), ending anchored by a real footer (contributor CTA, privacy/terms links, academic-project disclosure -- no invented social links, since none exist). Motion restrained to the existing system's native motion (the stamp-style entrance already in DESIGN.md, used sparingly) -- no scroll-triggered reveals beyond simple fade-in-on-view, no cursor-follow effects. Responsive to mobile, matching the portal's existing breakpoint discipline.

## Constraints and open decisions

Platform: web. No named accessibility standard beyond sensible defaults (matches the portal). Privacy/terms content is a draft for the user to have reviewed, not final legal text -- stated plainly on delivery.
