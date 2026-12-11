"""Stage a round for a hands-on walkthrough in the browser.

Commits a model and a validation set to the oracle, opens the round on-chain,
then screens and stakes a few contributors. It deliberately stops short of
admitting them, so the operator console has real work left to do.

Needs a running chain, a deployment, and a running oracle:

    npx hardhat node --port 8545                     (in contracts/)
    npx hardhat run scripts/deploy.js --network localhost
    uvicorn main:app --port 8000                     (in oracle/)

Then:

    python demo/seed_demo_round.py

A round id can only be opened once per deployment. Re-run deploy.js for a
clean slate, or pass --round-id with a number you have not used yet.
"""

import argparse
import json
import sys
from pathlib import Path

import httpx
import numpy as np
from eth_account import Account
from eth_account.messages import encode_defunct
from web3 import Web3
from xgboost import XGBClassifier

CONTRACTS = Path(__file__).resolve().parents[2] / "contracts"
# Hardhat's first account, published with the tool and funded on every local
# node. Never a key that controls anything beyond a throwaway chain.
OPERATOR_KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80"


def artifact_abi(name: str) -> list:
    """Mocks live in their own folder, so look there too."""
    root = CONTRACTS / "artifacts" / "contracts"
    for path in (root / f"{name}.sol" / f"{name}.json", *root.glob(f"**/{name}.sol/{name}.json")):
        if path.exists():
            return json.loads(path.read_text())["abi"]
    sys.exit(f"No compiled artifact for {name}. Run `npx hardhat compile` in contracts/.")


def operator_signature(action: str, round_id: int) -> str:
    message = f"OriginX operator\naction: {action}\nround: {round_id}"
    return Account.from_key(OPERATOR_KEY).sign_message(encode_defunct(text=message)).signature.hex()


def commit_model_and_validation(oracle: str, rng) -> int:
    """A small, honest XGBoost model: few enough trees to replay on-chain."""
    X = rng.normal(size=(120, 2))
    y = (X[:, 0] + X[:, 1] > 0).astype(int)
    model = XGBClassifier(n_estimators=4, max_depth=2, learning_rate=0.5).fit(X, y)
    trees = [json.loads(t) for t in model.get_booster().get_dump(dump_format="json")]

    r = httpx.post(
        f"{oracle}/oracle/commit-model",
        json={"trees": trees, "max_depth": 6, "operator_signature": operator_signature("commit-model", 0)},
        timeout=60,
    )
    r.raise_for_status()
    round_id = r.json()["round_id"]

    vX = rng.normal(size=(60, 2))
    vy = (vX[:, 0] + vX[:, 1] > 0).astype(int)
    r = httpx.post(
        f"{oracle}/oracle/rounds/{round_id}/commit-validation-set",
        json={
            "validation_X": vX.tolist(),
            "validation_y": vy.tolist(),
            "operator_signature": operator_signature("commit-validation-set", round_id),
        },
        timeout=60,
    )
    r.raise_for_status()
    return round_id


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--oracle", default="http://127.0.0.1:8000")
    p.add_argument("--rpc", default="http://127.0.0.1:8545")
    p.add_argument("--contributors", type=int, default=3, help="2 to 6; each gets noisier data than the last")
    p.add_argument("--reward", type=int, default=5000, help="TRT to fund the browser wallet with")
    args = p.parse_args()

    if not 2 <= args.contributors <= 6:
        sys.exit("--contributors must be between 2 and 6")

    w3 = Web3(Web3.HTTPProvider(args.rpc))
    if not w3.is_connected():
        sys.exit(f"No chain at {args.rpc}. Start one with `npx hardhat node --port 8545`.")

    deployment = CONTRACTS / "deployments" / "localhost.json"
    if not deployment.exists():
        sys.exit("No deployment found. Run `npx hardhat run scripts/deploy.js --network localhost`.")
    addresses = json.loads(deployment.read_text())

    try:
        httpx.get(f"{args.oracle}/oracle/rounds/1", timeout=5)
    except httpx.HTTPError:
        sys.exit(f"No oracle at {args.oracle}. Start it with `uvicorn main:app --port 8000` in oracle/.")

    registry = w3.eth.contract(address=addresses["ContributorRegistry"], abi=artifact_abi("ContributorRegistry"))
    token = w3.eth.contract(address=addresses["RewardToken"], abi=artifact_abi("TestToken"))
    operator = w3.eth.accounts[0]

    def send(call, sender, **tx):
        return w3.eth.wait_for_transaction_receipt(call.transact({"from": sender, **tx}))

    rng = np.random.default_rng(11)
    # The oracle assigns the round id; the chain has to use the same one.
    round_id = commit_model_and_validation(args.oracle, rng)
    print(f"oracle round {round_id}: model (4 trees) and validation set committed")

    try:
        send(registry.functions.openRound(round_id), operator)
    except Exception as exc:
        if "already exists" in str(exc):
            sys.exit(
                f"Round {round_id} is already open on this chain, but the oracle just created it fresh, so the "
                f"two are out of step. Redeploy the contracts and restart the oracle with an empty state."
            )
        raise
    print(f"chain round {round_id}: open for registration")

    # Each contributor's labels get noisier, so their measured contributions
    # genuinely differ rather than coming out of the valuation identical.
    for i in range(args.contributors):
        who = w3.eth.accounts[3 + i]
        X = rng.normal(size=(40, 2))
        y = (X[:, 0] + X[:, 1] + rng.normal(scale=i * 0.5, size=40) > 0).astype(int)
        dataset = {"X": X.tolist(), "y": y.tolist(), "address": who}

        challenge = httpx.post(
            f"{args.oracle}/oracle/rounds/{round_id}/screening-challenge", json=dataset, timeout=60
        ).json()
        signature = w3.eth.sign(who, text=challenge["message"]).hex()

        r = httpx.post(
            f"{args.oracle}/oracle/rounds/{round_id}/screen",
            json={"new_dataset": dataset, "threshold": 0.0, "signature": signature},
            timeout=120,
        )
        r.raise_for_status()
        body = r.json()
        if not body.get("approved"):
            print(f"  contributor {i} ({who[:10]}..) was screened out, which is a valid outcome")
            continue

        send(
            registry.functions.registerContributor(round_id, challenge["dataset_hash"], f"demo-cid-{i}"),
            who,
            value=w3.to_wei(0.1, "ether"),
        )
        print(f"  contributor {i} ({who[:10]}..) screened at {body['admission']['score'] / 1e6:.4f} and staked 0.1 ETH")

    # The browser's dev wallet is Hardhat account #1, which holds no reward
    # tokens by default, so a marketplace purchase would dead-end without this.
    buyer = w3.eth.accounts[1]
    send(token.functions.transfer(buyer, args.reward * 10**18), operator)
    print(f"funded the browser wallet {buyer[:10]}.. with {args.reward} TRT")

    print(
        f"\nReady. Open http://127.0.0.1:5173/app, pick round {round_id}, and go to the Operator tab.\n"
        f"The model is committed to the oracle but not yet on-chain, and the contributors are staked but\n"
        f"not admitted, so start at 'Commit model' and work down the steps in order."
    )


if __name__ == "__main__":
    main()
