const MAX_SKEW_MS = 5 * 60_000;

export function clockSkewState(serverDate: string | null, now = Date.now()): "OK" | "OUT_OF_TOLERANCE" | "UNKNOWN" {
  const serverTime = serverDate ? Date.parse(serverDate) : Number.NaN;
  if (!Number.isFinite(serverTime)) return "UNKNOWN";
  return Math.abs(serverTime - now) <= MAX_SKEW_MS ? "OK" : "OUT_OF_TOLERANCE";
}
