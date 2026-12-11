import type { Contract } from "ethers";

import { BUYER_DISPUTE, initiateDispute } from "./dispute";

export type PurchaseState = "held" | "disputed" | "released" | "refunded";

// Mirrors ModelMarketplace.PurchaseState.
const PURCHASE_STATES: PurchaseState[] = ["held", "disputed", "released", "refunded"];

export interface Purchase {
  id: number;
  roundId: number;
  buyer: string;
  amount: bigint;
  releaseAtMs: number;
  disputeId: number;
  state: PurchaseState;
}

export interface RoundShares {
  locked: boolean;
  contributors: { address: string; bps: number }[];
}

export async function fetchRoundShares(marketplace: Contract, roundId: number): Promise<RoundShares> {
  const locked: boolean = await marketplace.roundLocked(roundId);
  if (!locked) return { locked: false, contributors: [] };

  // The contract exposes roundContributors as an indexed array getter, so walk
  // it until it reverts rather than guessing a length.
  const contributors: { address: string; bps: number }[] = [];
  for (let i = 0; ; i++) {
    try {
      const address: string = await marketplace.roundContributors(roundId, i);
      const bps: bigint = await marketplace.shareBps(roundId, address);
      contributors.push({ address, bps: Number(bps) });
    } catch {
      break;
    }
  }
  return { locked: true, contributors };
}

export async function fetchPurchase(marketplace: Contract, purchaseId: number): Promise<Purchase | null> {
  const p = await marketplace.purchases(purchaseId);
  if (p.amount === 0n) return null;
  return {
    id: purchaseId,
    roundId: Number(p.roundId),
    buyer: p.buyer,
    amount: p.amount,
    releaseAtMs: Number(p.releaseAt) * 1000,
    disputeId: Number(p.disputeId),
    state: PURCHASE_STATES[Number(p.state)],
  };
}

/** Every purchase this address made, newest first. */
export async function fetchMyPurchases(marketplace: Contract, address: string): Promise<Purchase[]> {
  const count: bigint = await marketplace.purchaseCount();
  const mine: Purchase[] = [];
  for (let i = Number(count); i >= 1; i--) {
    const p = await fetchPurchase(marketplace, i);
    if (p && p.buyer.toLowerCase() === address.toLowerCase()) mine.push(p);
  }
  return mine;
}

export function fetchClaimable(marketplace: Contract, address: string): Promise<bigint> {
  return marketplace.claimable(address);
}

/**
 * The chain's own clock, in ms.
 *
 * Hold deadlines are block timestamps, so a countdown has to be measured
 * against block time rather than the browser's. The two drift apart on any
 * chain whose time has been advanced, and a UI that reads one against the
 * other reports a deadline that is simply wrong.
 */
export async function fetchChainNowMs(marketplace: Contract): Promise<number> {
  const block = await marketplace.runner?.provider?.getBlock("latest");
  return block ? block.timestamp * 1000 : Date.now();
}

/**
 * Purchasing is two transactions: an ERC20 approve, then the purchase itself.
 * Surfaced as two steps rather than hidden, because the wallet will prompt
 * twice and a UI that claims one action is lying about what the user signs.
 */
export async function purchaseAccess(
  marketplace: Contract,
  token: Contract,
  buyer: string,
  roundId: number,
  amount: bigint,
  onStep?: (step: "approving" | "purchasing") => void,
): Promise<void> {
  const marketplaceAddress = await marketplace.getAddress();
  const allowance: bigint = await token.allowance(buyer, marketplaceAddress);

  // Skip the approve when the existing allowance already covers it: a wasted
  // transaction is also a second wallet prompt the buyer has to understand.
  if (allowance < amount) {
    onStep?.("approving");
    await (await token.approve(marketplaceAddress, amount)).wait();
  }
  onStep?.("purchasing");
  await (await marketplace.purchaseAccess(roundId, amount)).wait();
}

export async function settlePurchase(marketplace: Contract, purchaseId: number): Promise<void> {
  await (await marketplace.settlePurchase(purchaseId)).wait();
}

/**
 * The buyer's own challenge: open a dispute over the round this purchase paid
 * for, then pin it to the purchase so the money stays held until it resolves.
 * Winning refunds them; losing forfeits the bond and releases the payment.
 */
export async function disputePurchase(
  game: Contract,
  marketplace: Contract,
  p: Purchase,
  evalTraceRoot: string,
  totalSteps: number,
): Promise<number> {
  const disputeId = await initiateDispute(game, p.roundId, evalTraceRoot, totalSteps, BUYER_DISPUTE);
  await (await marketplace.flagPurchaseDispute(p.id, disputeId)).wait();
  return disputeId;
}

export async function claim(marketplace: Contract): Promise<void> {
  await (await marketplace.claim()).wait();
}
