import { BrowserProvider, JsonRpcProvider, Wallet, type Eip1193Provider } from "ethers";

declare global {
  interface Window {
    ethereum?: Eip1193Provider;
  }
}

const DEV_RPC_URL = "http://127.0.0.1:8545";
// Hardhat's well-known local-only test account #1 -- public by design, never
// holds real funds. Used only when no wallet extension is present and only
// in dev builds, so this environment can exercise the flow end-to-end.
const DEV_FALLBACK_KEY = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d";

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
    const signer = await provider.getSigner();
    return { provider, signer, address: await signer.getAddress(), isDevFallback: false };
  }

  if (import.meta.env.DEV) {
    // ethers caches RPC reads for 250ms, including the account nonce. Against a
    // local chain that mines instantly, two transactions sent back to back (an
    // ERC20 approve then the call that spends it) both get the cached nonce and
    // the second reverts as NONCE_EXPIRED. Nothing is gained by caching reads
    // from a node on localhost, so switch it off.
    const provider = new JsonRpcProvider(DEV_RPC_URL, undefined, { cacheTimeout: -1 });
    const signer = new Wallet(DEV_FALLBACK_KEY, provider);
    return { provider, signer, address: await signer.getAddress(), isDevFallback: true };
  }

  throw new Error("No wallet found. Install MetaMask to use the contributor portal.");
}
