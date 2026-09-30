import type { CaseObservation } from "./types";

export interface CaseIdentity {
  caseId: string;
  sourceKey: string;
  strategy: "official" | "synthetic";
}

function toHex(buffer: ArrayBuffer): string {
  return Array.from(new Uint8Array(buffer), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return toHex(digest);
}

export function syntheticIdentityMaterial(
  observation: Pick<CaseObservation, "acceptedAt" | "caseClass" | "caseType" | "locationNormalized">,
  sourceNamespace = "",
): string {
  return [
    ...(sourceNamespace ? [sourceNamespace] : []),
    observation.acceptedAt,
    observation.caseClass,
    observation.caseType ?? "",
    observation.locationNormalized,
  ].join("|");
}

export async function generateCaseIdentity(
  observation: Pick<
    CaseObservation,
    "sourceCaseId" | "acceptedAt" | "caseClass" | "caseType" | "locationNormalized"
  >,
  sourceNamespace = "",
): Promise<CaseIdentity> {
  const officialId = observation.sourceCaseId?.trim();
  if (officialId) {
    const sourceKey = `official:${sourceNamespace ? `${sourceNamespace}:` : ""}${officialId}`;
    const caseIdDigest = await sha256(sourceKey);
    return { caseId: `case_${caseIdDigest.slice(0, 32)}`, sourceKey, strategy: "official" };
  }

  // The synthetic source key already contains a full SHA-256 digest. Reuse
  // that digest for newly inserted case ids instead of hashing it a second
  // time. Existing rows remain discoverable by their unique source_key and
  // retain their original id, so this is backward-compatible while halving
  // Web Crypto work for the common no-official-id path.
  const digest = await sha256(syntheticIdentityMaterial(observation, sourceNamespace));
  return {
    caseId: `case_${digest.slice(0, 32)}`,
    sourceKey: `synthetic:${digest}`,
    strategy: "synthetic",
  };
}
