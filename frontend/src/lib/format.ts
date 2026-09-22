export function formatTagNumber(n: number): string {
  return `T-${String(n).padStart(5, "0")}`;
}

export function shortAddress(addr: string): string {
  return `${addr.slice(0, 6)}…${addr.slice(-4)}`;
}

export function formatTimestamp(ms: number): string {
  return new Date(ms).toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function formatEth(wei: bigint): string {
  const s = (Number(wei) / 1e18).toFixed(4);
  return `${s} ETH`;
}
