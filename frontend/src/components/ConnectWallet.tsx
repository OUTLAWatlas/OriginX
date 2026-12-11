import { shortAddress } from "../lib/format";

interface ConnectWalletProps {
  address: string | null;
  isDevFallback: boolean;
  connecting: boolean;
  onConnect: () => void;
}

export function ConnectWallet({ address, isDevFallback, connecting, onConnect }: ConnectWalletProps) {
  if (address) {
    return (
      <div className="flex items-center gap-2 text-xs">
        <span className="h-1.5 w-1.5 rounded-full bg-ok" aria-hidden="true" />
        <span className="tabular text-ink-soft">{shortAddress(address)}</span>
        {isDevFallback && (
          <span className="rounded-sm bg-custody-soft px-1.5 py-0.5 font-medium text-custody">dev signer</span>
        )}
        {!isDevFallback && (
          <button
            onClick={onConnect}
            disabled={connecting}
            className="rounded-sm border border-rule px-2 py-1 text-ink-soft transition-colors hover:border-ink hover:text-ink disabled:opacity-50"
          >
            {connecting ? "Connecting…" : "Switch account"}
          </button>
        )}
      </div>
    );
  }

  return (
    <button
      onClick={onConnect}
      disabled={connecting}
      className="rounded-sm border border-ink px-3 py-1.5 text-xs font-medium text-ink transition-colors hover:bg-ink hover:text-ground disabled:opacity-50"
    >
      {connecting ? "Connecting…" : "Connect wallet"}
    </button>
  );
}
