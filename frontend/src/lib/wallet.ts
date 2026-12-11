import { BrowserProvider, JsonRpcProvider, Wallet, type Eip1193Provider } from "ethers";

import { CHAIN_ID } from "./contracts";
import { demoKey, RPC_URL } from "./env";

declare global {
  interface Window {
    ethereum?: Eip1193Provider;
  }
}

export interface ConnectedWallet {
  provider: BrowserProvider | JsonRpcProvider;
  signer: Awaited<ReturnType<BrowserProvider["getSigner"]>> | Wallet;
  address: string;
  isDevFallback: boolean;
}

export async function connectWallet(): Promise<ConnectedWallet> {
  if (window.ethereum) {
    const provider = new BrowserProvider(window.ethereum);
    await provider.send("eth_requestAccounts", []);
    // Otherwise every later call fails as a missing contract, which reads as a
    // broken deployment rather than the wrong network.
    const { chainId } = await provider.getNetwork();
    if (Number(chainId) !== Number(CHAIN_ID)) {
      throw new Error(
        `Wrong network: this portal is deployed on chain ${CHAIN_ID}, your wallet is on ${chainId}. Switch networks and reconnect.`,
      );
    }
    const signer = await provider.getSigner();
    return { provider, signer, address: await signer.getAddress(), isDevFallback: false };
  }

  // Only when no wallet extension is present, and only with a key this build
  // is allowed to hold -- see lib/env.ts.
  const fallback = demoKey("challenger");
  if (fallback) {
    // ethers caches RPC reads for 250ms, including the account nonce. Against a
    // local chain that mines instantly, two transactions sent back to back (an
    // ERC20 approve then the call that spends it) both get the cached nonce and
    // the second reverts as NONCE_EXPIRED. Nothing is gained by caching reads
    // from a node on localhost, so switch it off.
    const provider = new JsonRpcProvider(RPC_URL, undefined, { cacheTimeout: -1 });
    const signer = new Wallet(fallback, provider);
    return { provider, signer, address: await signer.getAddress(), isDevFallback: true };
  }

  throw new Error("No wallet found. Install MetaMask to use the contributor portal.");
}
