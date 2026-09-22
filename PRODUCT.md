# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Stack

Frontend (not yet built, M9 pending): React 18 + Vite + Tailwind CSS + ethers.js v6, confirmed by the user over the original spec's proposal.

Already implemented: Solidity contracts (Hardhat, OpenZeppelin, Solidity ^0.8.20) in `contracts/`; oracle backend (Python 3.11, FastAPI, XGBoost, web3.py) in `oracle/`.

## Users

Primary: **data contributors** — hospitals, financial institutions, independent researchers with proprietary tabular datasets, deciding whether to register a dataset and stake collateral in exchange for a reward proportional to its verified contribution. Their trust in the reward computation is the thing the whole system is built to earn.

Other roles the system also serves, on different surfaces: the **operator** (commits the model + validation set, triggers the Shapley computation round), **challengers** (any staked party who can dispute a posted result), and **public auditors** (read-only round history, leaderboards, dispute outcomes).

## Product Purpose

OriginX is a decentralized marketplace that pays data contributors proportionally to their data's Shapley value — the game-theoretic measure of a contributor's actual marginal impact on a trained model's performance — instead of a flat per-dataset fee. It exists because high-stakes ML domains (medical diagnosis, credit risk, rare-disease detection) stay chronically undertrained: contributors won't share proprietary data when compensation isn't proportional to real value, when quantity beats quality under flat-fee markets, when they permanently lose control of the data with no accountability, and when there's no trustless way to verify the reward computation was performed honestly.

Success means a contributor can register a dataset, and trust the resulting reward, without trusting the operator — because the computation is either independently reproducible or disputable on-chain.

## Positioning

Two mechanisms distinguish this from any other data-valuation or data-market scheme:

1. **Committed-seed deterministic TMC-Shapley** — Monte Carlo permutation sampling is derived from a public seed committed on-chain after registration closes, instead of unseeded randomness. Two independent parties rerunning the same computation get byte-identical output, which is what makes "just rerun it and compare" a meaningful audit instead of a coin flip.
2. **Two-level bisection dispute game** — a contested Shapley valuation is narrowed, on-chain, down to a single disputed XGBoost tree traversal (~71k gas as built, under the ~96k target) instead of re-executing the full computation on-chain. This is what makes on-chain verification of an expensive ML valuation tractable at all.

## Operating Context

This is a semester-length (~15 week) academic research and IP project built by a 3-4 person team, with two deliverables beyond the running system: an IEEE/ACM conference paper (primary target ACM FAccT, secondary ACM CCS) and an Indian patent filing (IPO e-filing; claims center on the committed-seed protocol, the two-level bisection dispute mechanism, and the LOO pre-filter).

System flow: operator commits a model + validation set → contributors stake MATIC/ETH and register datasets (screened by an LOO pre-filter) → registration closes and a public seed is generated → the oracle runs committed-seed TMC-Shapley off-chain and posts Merkle-committed results plus a bond on-chain → a challenge window opens during which any party can dispute via the bisection game → unchallenged results finalize and contributors claim ERC-20 rewards through a Merkle distributor.

## Capabilities and Constraints

- Model class is constrained to XGBoost ensembles with `max_depth <= 6` and `<= 150` trees — a hard on-chain gas-safety bound enforced at model-commit time, not a modeling preference.
- Datasets live on IPFS, referenced on-chain by CID plus a keccak256 hash; raw data is publicly fetchable by CID, so the system is currently scoped to non-sensitive tabular datasets — real hospital/bank data would need an encrypted-upload extension that doesn't exist yet.
- Target chain: Polygon (testnet for development/demo).
- Seed generation currently uses a future blockhash as a documented placeholder for Chainlink VRF — acceptable for local/testnet demos, not for a real-stake deployment (a miner can bias a blockhash-derived seed).
- LOO screening exists as a standalone endpoint but isn't yet enforced inside the on-chain registration flow (the contract-level signature check is deferred).
- No real IPFS daemon, Postgres, or Redis in the current dev environment — the oracle uses in-memory round state and a direct daemon HTTP client that fails loud (not silently) when that infrastructure isn't present.
- Development and testing so far run at small scale (e.g. 3-5 simulated contributors, K=6-300 Monte Carlo rounds) with synthetic data, not the UCI datasets the paper's real evaluation will need.

## Brand Commitments

Name: **OriginX**. No visual identity, logo, or voice established yet.

## Evidence on Hand

No real-world datasets, testimonials, or case studies exist yet. All development and testing use synthetic tabular data generated in Python. The planned real evaluation data (not yet pulled in) is the UCI ML Repository — Adult Income, Credit Card Default, Bank Marketing — plus synthetic datasets matching target-domain statistics. Do not fabricate contributor testimonials, case studies, or production usage claims.

## Product Principles

1. **Verifiability over trust** — every number the oracle posts must be independently reproducible or disputable on-chain; nothing is accepted on the operator's word alone.
2. **Determinism is a security property, not a nicety** — committed-seed generation exists specifically so "rerun it and compare" is meaningful.
3. **Cut compute, not correctness** — the bisection dispute game exists to make verification of an expensive off-chain computation tractable without trusting a shortcut. Contributor-facing simplifications (a debug UI before four portals, in-memory state before Postgres) are fine; protocol-level verification shortcuts are not.
4. **Small-sample rigor** — real ML noise at small n has already produced misleadingly-flaky test results during development; every empirical claim the paper makes needs a sample size where signal reliably dominates noise, not a seed that happened to pass once.
5. **One deliverable, three audiences** — the running system, the paper, and the patent are a single deliverable. Architecture decisions get made with all three (code correctness, reviewers, patent examiners) in view at once.

## Accessibility & Inclusion

Not yet established — no frontend exists yet (M9 pending). Revisit once the contributor portal is built.
