# Testing OriginX

Four ways to exercise this, from cheapest to most convincing. The first needs
nothing but the repo. The last puts a staked round in front of you in a browser.

Paths below are relative to the repo root. The Python commands assume the
virtualenv in `oracle/.venv`; substitute your own interpreter if you use one.

---

## 1. The automated suites

No chain, no services, nothing to set up.

```powershell
cd contracts; npm install; npx hardhat test
```

70 passing. Covers the registry, the marketplace's on-chain share derivation,
both dispute kinds, the timeout paths, and the keccak permutation mirrored
against its Solidity implementation.

```powershell
cd oracle; .\.venv\Scripts\python.exe -m pytest -q
```

75 passed, 3 skipped. The skips need optional heavy dependencies. Covers the
valuation, carry-forward, share apportionment, dataset encryption, and the API
including the screening quota and signature requirement.

```powershell
cd frontend; npx tsc -b; npx vite build
```

Typecheck and production build.

---

## 2. A whole round, end to end

This drives the real protocol against a real chain: screening, staking,
admission, the seed reveal, the valuation, the on-chain split, and the payout.
It asserts that the chain's derived split matches the oracle's and that every
token is claimable.

Open a terminal and leave a chain running:

```powershell
cd contracts; npx hardhat node --port 8545
```

In a second terminal:

```powershell
cd contracts; npx hardhat run scripts/deploy.js --network localhost
```

```powershell
cd oracle; .\.venv\Scripts\python.exe demo\e2e_round_demo.py
```

It ends with `ROUND COMPLETE` and prints the split in basis points. The two
self-checks that matter are that the shares sum to exactly 10000 and that the
contract's own apportionment agrees with the oracle's, to the wei.

Each run needs a fresh deployment, because a round id can only be opened once.
Re-run `deploy.js` before running it again.

---

## 3. The dispute game, including a caught lie

This is the part worth showing someone. Same chain as above, fresh deployment
each time.

```powershell
cd oracle; .\.venv\Scripts\python.exe demo\e2e_dispute_demo.py
```

The oracle is honest, the challenger is wrong, and the chain rules for the
oracle. Terminal step costs about 97,000 gas.

```powershell
cd oracle; .\.venv\Scripts\python.exe demo\e2e_dispute_demo.py --corrupt
```

The oracle commits a false prediction. Fifteen rounds of bisection narrow
36,864 steps to one, the chain replays that single decision tree, finds the
committed output does not match, and the challenger wins. About 97,500 gas.

```powershell
cd oracle; .\.venv\Scripts\python.exe demo\e2e_dispute_demo.py --corrupt-score
```

The oracle claims a false accuracy score instead. This one is caught earlier,
at the reveal, when the score is recomputed from the committed predictions.
About 271,000 gas, because the recomputation is the expensive branch.

The point of running all three: the chain reaches the right verdict in each
case, and the cost barely moves.

---

## 4. The browser walkthrough

Four terminals. Chain, oracle, frontend, and one to seed with.

```powershell
cd contracts; npx hardhat node --port 8545
```

```powershell
cd contracts; npx hardhat run scripts/deploy.js --network localhost
```

```powershell
cd oracle; $env:ORACLE_DATASET_KEY="dev-only-key"; .\.venv\Scripts\python.exe -m uvicorn main:app --port 8000
```

```powershell
cd frontend; npm install; npm run dev
```

Then seed a round with demo data:

```powershell
cd oracle; .\.venv\Scripts\python.exe demo\seed_demo_round.py
```

That commits a four-tree model and a validation set, opens the round on-chain,
screens a few generated datasets, stakes the ones that pass, and funds the
browser's dev wallet with 5000 TRT so a marketplace purchase has something to
spend. It stops short of admitting anyone, leaving the operator real work.

Pass `--contributors 4` for a larger set. The screening gate rejects weak or
redundant data, so expect one or two to be turned away; that is the gate
working, not a failure.

### The click path

Open `http://127.0.0.1:5173/`.

**The homepage.** Press "Challenge the result" in the specimen. Fifteen
halvings collapse 36,864 steps to one while the gas counter holds at zero,
then settles at 111,646. Those figures are the measured ones from
`oracle/eval/results/gas_benchmark.json`.

**The portal.** Open `/app` and connect the wallet. In development it falls
back to a published Hardhat key, so no extension is needed.

**Operator tab.** Work down the steps in order. Each one is a real
transaction:

1. Commit the model on-chain, so a dispute can bisect this round's trees
2. Admit the screened contributors, which fixes the set and its ordering
3. Close registration
4. Reveal the seed, which comes from a block mined after closing
5. Commit the validation set, which disputed scores are recomputed against
6. Run the valuation
7. Commit the payout totals
8. Publish the result, then lock and post the split, which the contract
   derives rather than accepts

Watch the split appear without the oracle ever naming it.

**Marketplace tab.** Buy the model with the TRT you were funded. The purchase
is a real transfer, and the receipt links to the committed evaluation trace.

**Dispute tab.** Two entry points. "Dispute a step" contests the computation
itself; "Dispute the split" contests a contributor's payout total. Play either
through to resolution. The planted lie ends with
`CAUGHT - Challenger wins: the chain contradicted the oracle`.

### Resetting

Re-run `deploy.js` and restart the oracle with an empty state directory
(`oracle/.state/`), then seed again. A round id cannot be reopened on the same
deployment.

---

## What each layer actually proves

| Layer | What it establishes |
|---|---|
| Contract tests | The on-chain rules hold, including both dispute kinds and the share arithmetic |
| Oracle tests | The valuation, encryption, and API guards behave |
| Round demo | The oracle and the chain agree on the split, end to end |
| Dispute demo | A lie is caught at bounded cost, whichever lie it is |
| Browser | A person can drive the whole thing without trusting the operator |

Two things none of this proves, by design, and both are stated on the
homepage: nothing verifies the committed model was trained on the registered
data, and the admission score behind the quality gate is attested by the
operator rather than checked. Both are checkable off-chain by anyone holding
the data.
