import type { Signer } from "ethers";

/**
 * What a contributor signs to submit a dataset for screening.
 *
 * Must match auth.contributor_message in the oracle byte for byte. The message
 * binds to the round and the dataset hash so one signature cannot be replayed
 * against a different round or different data.
 */
export function contributorMessage(roundId: number, datasetHash: string): string {
  return `OriginX screening\nround: ${roundId}\ndataset: ${datasetHash}`;
}

export function operatorMessage(action: string, roundId: number): string {
  return `OriginX operator\naction: ${action}\nround: ${roundId}`;
}

export function signScreening(signer: Signer, roundId: number, datasetHash: string): Promise<string> {
  return signer.signMessage(contributorMessage(roundId, datasetHash));
}

export function signOperatorAction(signer: Signer, action: string, roundId: number): Promise<string> {
  return signer.signMessage(operatorMessage(action, roundId));
}
