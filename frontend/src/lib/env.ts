/**
 * Where this build points, and which keys it is allowed to hold.
 *
 * The portal used to hardcode Hardhat's test accounts. Those private keys are
 * published in Hardhat's own documentation, so on any public network sweeper
 * bots empty them within seconds of their being funded — and a production
 * bundle shipping them hands anyone who opens devtools the operator role.
 *
 * So: the Hardhat defaults apply in a dev build only. A production build gets
 * a key only if it was given one at build time, and the pages that need one
 * say so plainly instead of falling back to something drainable.
 */

const DEV_RPC_URL = "http://127.0.0.1:8545";

// Hardhat's well-known local test accounts. Public by design, never real funds.
const DEV_KEYS = {
  // Account #0, which deploy.js records as the operator.
  operator: "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
  oracle: "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
  // Account #1, the challenger: a dispute needs a second adversary.
  challenger: "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d",
} as const;

export type DemoRole = keyof typeof DEV_KEYS;

/** The chain this build talks to directly, for the pages that drive both sides. */
export const RPC_URL: string = import.meta.env.VITE_RPC_URL || DEV_RPC_URL;

/** The oracle's base URL. In dev, Vite proxies /api to port 8000. */
export const ORACLE_URL: string = import.meta.env.VITE_ORACLE_URL || "/api";

/**
 * The key this build may sign with as `role`, or null when it holds none.
 *
 * A caller that gets null must not proceed: it has no key, by design.
 */
export function demoKey(role: DemoRole): string | null {
  const supplied = import.meta.env[`VITE_${role.toUpperCase()}_KEY`];
  if (supplied) return supplied as string;
  return import.meta.env.DEV ? DEV_KEYS[role] : null;
}

/** Whether these keys are Hardhat's published ones rather than this build's own. */
export const USING_PUBLISHED_TEST_KEYS =
  import.meta.env.DEV && !import.meta.env.VITE_OPERATOR_KEY;
