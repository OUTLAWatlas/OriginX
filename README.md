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

## Deploying a testnet demo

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

**Oracle → Render.** Keep the repository root as the service root so the
Oracle can read the deployment JSON and compiled contract artifacts. Use this
build command:

```text
python -m pip install -r oracle/requirements.txt && cd contracts && npm ci && npx hardhat compile
```

Attach a persistent disk mounted at `/var/data`, then set these service
variables:

| Variable | Value |
|---|---|
| `ORACLE_DEPLOYMENT` | `baseSepolia` |
| `ORACLE_RPC_URL` | `https://sepolia.base.org` |
| `ORACLE_ALLOWED_ORIGINS` | `https://<your-domain>` |
| `ORACLE_AUTH` | `1` |
| `ORACLE_STATE` | `/var/data/rounds.pkl` |
| `ORACLE_IPFS_PROVIDER` | `pinata` |
| `ORACLE_IPFS_API_TOKEN` | Pinata JWT, marked secret |
| `ORACLE_DATASET_KEY` | Random secret, marked secret |

Without a persistent disk, Oracle rounds disappear when the service restarts.

Dataset uploads are encrypted before pinning. For a hosted demo, configure
the Pinata JWT in Render's secret `ORACLE_IPFS_API_TOKEN`. Generate a unique
`ORACLE_DATASET_KEY` for this Oracle instance. Never put either secret in
Cloudflare build variables. The default local Kubo provider is for development
and cannot be reached from Render.

**Hosted synthetic demo.** Keep the Cloudflare build variables to
`VITE_RPC_URL=https://sepolia.base.org` and
`VITE_ORACLE_URL=https://<your-render-service>`. Do not set
`VITE_OPERATOR_KEY`: the Operator tab uses the connected MetaMask signer.
After Render and Cloudflare deploy the latest commit, connect the deployed
operator wallet on Base Sepolia, open `/app` → **Operator**, choose
**Prepare demo round**, and approve the signature request. This seeds only a
small synthetic model and validation set in the Oracle; it does not send a
transaction. Then follow the Operator steps, download the synthetic sample CSV
from **Register**, and register it with test ETH. Dataset upload requires the
Render IPFS settings above.

On Base Sepolia, blocks are mined normally and the published-result challenge
window cannot be skipped. The final lock step becomes available after that
window expires; local-chain shortcuts are intentionally not offered in the
hosted portal.

**Live disputes.** The Dispute tab uses MetaMask for each on-chain move. Use a
challenger account separate from the deployed operator account; the operator
must respond as the oracle. Switch the selected MetaMask account for each
turn, then click **Switch account** in the portal header to refresh it. Both
accounts need at least 0.01 Base Sepolia ETH for their bond, plus gas. Each
move refreshes the two-day response window; you do not need to wait between
moves while both parties are available.

### Keys

The portal asks MetaMask to sign operator and contributor actions. Never put a
private key in `VITE_*` variables: those values become public in the deployed
JavaScript bundle. Keep `ORACLE_DATASET_KEY` and `ORACLE_IPFS_API_TOKEN` only
in the Oracle service's secret environment, and use only non-sensitive
synthetic data for the demo.

## Not done

- Production data hosting, durable Oracle storage, and a production-grade key
  management policy are not configured by the synthetic testnet demo.
- The seed comes from a block hash, which a miner can grind by stalling. Anyone
  can re-arm it (`rearmSeed`), which makes grinding cost a block each time, but
  a VRF would be better and is not wired up.
