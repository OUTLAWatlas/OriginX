# OriginX.

A data marketplace where every contributor's payout is a Shapley value that the
chain can check. The usual version of this is an oracle that announces numbers
and asks you to trust them. Here the oracle commits to its work first, and a
single contested number can be replayed on-chain for about 100k gas, however
large the computation behind it was.

- [PRODUCT.md](PRODUCT.md) — what it is and who it is for.
- [PROTOCOL.md](PROTOCOL.md) — the mechanism, in detail, including the dispute game.
- [DESIGN.md](DESIGN.md) — the interface.
- `paper/` — the write-up and the patent draft.

## Layout

| | |
|---|---|
| `contracts/` | Solidity (Hardhat): registries, the marketplace, the dispute game, on-chain tree replay. |
| `oracle/` | FastAPI service: screening, TMC-Shapley, the committed evaluation trace, dispute responses. |
| `frontend/` | React + Vite: contributor portal, marketplace, operator console, a playable dispute. |

## Running it

Three terminals. A local chain, the oracle, the UI.

```bash
cd contracts && npm install && npx hardhat node          # terminal 1
npx hardhat run scripts/deploy.js --network localhost     # writes frontend/src/contracts/addresses.json

cd oracle && pip install -r requirements.txt              # terminal 2
export ORACLE_DATASET_KEY=dev-only-secret                 # datasets are encrypted before pinning
uvicorn main:app --reload

cd frontend && npm install && npm run dev                 # terminal 3
```

The operator console drives a whole round from the browser: open it, commit the
model, admit the screened contributors, close registration, reveal the seed, run
the valuation, commit the payout totals, then lock the split. The Dispute page
plays either dispute out move by move against the real contracts.

IPFS pinning needs a local Kubo daemon (`ipfs daemon`); without one the upload
endpoint returns 503 and nothing else is affected.

## Tests

```bash
cd contracts && npx hardhat test                     # 70 tests
cd oracle && ORACLE_STATE="" python -m pytest -q     # 75 tests
cd frontend && npx tsc -b && npx vite build
```

The dispute demo runs the game end to end against a local chain, honest and
cheating:

```bash
cd oracle && python demo/e2e_dispute_demo.py                  # oracle wins
python demo/e2e_dispute_demo.py --corrupt                     # a false prediction, caught at the tree
python demo/e2e_dispute_demo.py --corrupt-score               # a false score, caught at the reveal
```

## What the chain can and cannot check

It can check, by replaying it:

- that a trace step belongs to the position the committed seed puts it in,
- the AUC a step claims, against the predictions committed with it,
- one prediction, by replaying one decision tree node by node,
- one contributor's payout total, against the trace steps it is the difference of,
- the split itself, which is derived on-chain from the committed totals rather
  than supplied by the operator.

It cannot check:

- **that the model is the one trained on the registered data.** A dispute proves
  the oracle computed honestly *with the model it committed*. Committing a
  different model is not catchable on-chain; it needs the data, which the chain
  does not have.
- **the admission score.** The quality bar is enforced on-chain, but on a score
  the operator attests to. The model and predictions behind it are committed, so
  the claim is on the record and checkable off-chain, by anyone holding the data.

## Deploying it for nothing

Free end to end, if each piece goes where its free tier is permanent.

**Contracts → Base Sepolia.** Deploying the system is 8,040,449 gas. On L1
Sepolia that is a sizeable slice of a day's faucet drip, and every dispute
costs another 2.3–3.3M; on an L2 the same gas is a rounding error, so one
faucet claim covers the deployment and hundreds of rounds. Use a faucet that
does not require a mainnet balance — Bware Labs, Chainstack or the Coinbase
Developer Platform. (Chainlink's asks for 0.001 ETH on mainnet.)

```bash
cd contracts
DEPLOYER_KEY=0x<a fresh key, not one of Hardhat's> \
  npx hardhat run scripts/deploy.js --network baseSepolia
```

**Portal → Cloudflare Workers (static assets).** Connect the repository to
Workers Builds and set:

| setting | value |
|---|---|
| root directory | `frontend` |
| build command | `npm run build` |
| deploy command | `npx wrangler deploy` |

`frontend/wrangler.jsonc` publishes `dist` and enables SPA fallback, so a
reloaded deep link resolves instead of 404ing. `public/_headers` sets framing
and cache rules. Node version comes from `.node-version`. Add `VITE_RPC_URL`
and `VITE_ORACLE_URL` as build-time environment variables in the Worker
settings. The portal is static and entirely client-rendered — there is no
server function, so this stays inside the free plan.

**Oracle → your own machine.** It is 193 MB resident at import (265 MB once
`shap` loads), which fits a 512 MB free tier such as Render's, but free tiers
sleep. The chain is the source of truth for everything already committed to
it, so the marketplace, the split, purchases and earnings all render with the
oracle switched off; it is needed only for screening a dataset and for playing
a dispute. Run it locally while demoing and point `VITE_ORACLE_URL` at it.

Set `ORACLE_ALLOWED_ORIGINS` to the portal's origin when you do, or the
browser blocks every call:

```bash
ORACLE_ALLOWED_ORIGINS=https://<your-project>.pages.dev uvicorn main:app
```

### Keys

A deployed build signs with a key only if it was given one at build time, in
`VITE_OPERATOR_KEY`, `VITE_ORACLE_KEY` or `VITE_CHALLENGER_KEY`; otherwise the
operator console and the dispute page say they hold none. This matters:
Hardhat's test accounts are published in its own documentation, so a bundle
carrying them hands the operator role to anyone who opens devtools, and
sweeper bots empty those addresses within seconds of their being funded on a
public network. Never deploy with a Hardhat key, and treat any key you do put
in a browser bundle as public.

## Not done

- Nothing is deployed publicly yet. The addresses in
  `frontend/src/contracts/addresses.json` are from a local chain.
- The seed comes from a block hash, which a miner can grind by stalling. Anyone
  can re-arm it (`rearmSeed`), which makes grinding cost a block each time, but
  a VRF would be better and is not wired up.
