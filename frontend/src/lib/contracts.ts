import { Contract, type ContractRunner } from "ethers";

import addresses from "../contracts/addresses.json";
import contributorRegistryAbi from "../contracts/ContributorRegistry.abi.json";
import disputeGameAbi from "../contracts/DisputeGame.abi.json";
import merkleDistributorAbi from "../contracts/MerkleDistributor.abi.json";
import modelMarketplaceAbi from "../contracts/ModelMarketplace.abi.json";
import testTokenAbi from "../contracts/TestToken.abi.json";

export const CHAIN_ID = addresses.chainId;
export const ADDRESSES = addresses;

export function contributorRegistry(runner: ContractRunner): Contract {
  return new Contract(addresses.ContributorRegistry, contributorRegistryAbi, runner);
}

export function disputeGame(runner: ContractRunner): Contract {
  return new Contract(addresses.DisputeGame, disputeGameAbi, runner);
}

export function merkleDistributor(runner: ContractRunner): Contract {
  return new Contract(addresses.MerkleDistributor, merkleDistributorAbi, runner);
}

export function modelMarketplace(runner: ContractRunner): Contract {
  return new Contract(addresses.ModelMarketplace, modelMarketplaceAbi, runner);
}

export function rewardToken(runner: ContractRunner): Contract {
  return new Contract(addresses.RewardToken, testTokenAbi, runner);
}
