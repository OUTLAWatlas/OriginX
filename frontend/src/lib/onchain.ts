import type { Contract } from "ethers";

export interface ContributorInfo {
  datasetHash: string;
  ipfsCID: string;
  stakedAmount: bigint;
  registeredAtBlock: bigint;
  isRegistered: boolean;
}

export async function fetchContributorInfo(
  registry: Contract,
  roundId: number,
  address: string,
): Promise<ContributorInfo> {
  const info = await registry.contributors(roundId, address);
  return {
    datasetHash: info.datasetHash,
    ipfsCID: info.ipfsCID,
    stakedAmount: info.stakedAmount,
    registeredAtBlock: info.registeredAtBlock,
    // not stakedAmount: that returns to zero once the stake is withdrawn
    isRegistered: info.registeredAtBlock > 0n,
  };
}

export interface RegistryStatus {
  roundExists: boolean;
  registrationOpen: boolean;
  seed: string;
}

export async function fetchRegistryStatus(registry: Contract, roundId: number): Promise<RegistryStatus> {
  const [roundExists, registrationOpen, seed] = await Promise.all([
    registry.roundExists(roundId),
    registry.registrationOpen(roundId),
    registry.seed(roundId),
  ]);
  return { roundExists, registrationOpen, seed };
}

// Only attach a timestamp to a custody step when one is genuinely available
// on-chain -- a fabricated timestamp on an append-only log is worse than no
// timestamp at all.
export async function fetchBlockTimestampMs(contract: Contract, blockNumber: number): Promise<number | undefined> {
  const provider = contract.runner?.provider;
  if (!provider) return undefined;
  const block = await provider.getBlock(blockNumber);
  return block ? block.timestamp * 1000 : undefined;
}
